import * as NodeServices from "@effect/platform-node/NodeServices";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type * as C from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";
import type { LoadedCase, QualificationRecord } from "./EvaluationRecords.ts";
import * as Plan from "./SecurityComparisonPlan.ts";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);
const loadSecurityCases = () =>
  Effect.runPromise(
    Effect.flatMap(Manifest.CaseManifest, (manifest) =>
      manifest.load(evaluationRoot, { suite: "security_method" }),
    ).pipe(Effect.provide(services)),
  );

const route = { provider: "codex", model: "gpt-test", options: {}, fallback: null };
const baseProfile = {
  id: "security-eval",
  version: 3,
  routes: { discovery: route, investigation: route, challenge: route, reporting: route },
  limits: {
    jobMs: 600_000,
    taskMs: 120_000,
    checkMs: 30_000,
    preparationMs: 60_000,
    modelRequests: 20,
    interventionsPerCandidate: 4,
  },
} as unknown as C.ReviewProfile;

/** A qualification record as CaseQualification would return it for a ready case. */
const ready = (caseId: string): QualificationRecord => ({
  caseId,
  status: "ready",
  claimedStatus: "ready",
  replay: "completed",
  scenarios: [],
  confirmedBy: "muhammedrahil416",
  reasons: [],
});
const awaitingM41b = (caseId: string): QualificationRecord => ({
  ...ready(caseId),
  status: "proposed",
  claimedStatus: "proposed",
  reasons: [{ code: "REQUIRES_ENGINE_FEATURE", detail: "M4.1b is not available yet" }],
});
const build = (cases: ReadonlyArray<LoadedCase>, records: ReadonlyArray<QualificationRecord>) =>
  Effect.runPromise(
    Plan.buildSecurityComparisonPlan({
      baseProfile,
      cases,
      records,
      promptDigest: `sha256:${"a".repeat(64)}`,
    }),
  );
const refusal = (cases: ReadonlyArray<LoadedCase>, records: ReadonlyArray<QualificationRecord>) =>
  Effect.runPromise(
    Effect.flip(
      Plan.buildSecurityComparisonPlan({
        baseProfile,
        cases,
        records,
        promptDigest: `sha256:${"a".repeat(64)}`,
      }),
    ),
  );
/** Every security case except SM05, which waits for M4.1b. */
const runnable = async () =>
  (await loadSecurityCases()).filter((loaded) => loaded.record.id !== "SM05");

describe("SecurityComparisonPlan", () => {
  it("security_systems_receive_identical_inputs_and_budget", async () => {
    const cases = await runnable();
    const plan = await build(
      cases,
      cases.map((loaded) => ready(loaded.record.id)),
    );
    expect(plan.runs.map((run) => [run.system, run.securityMethod])).toEqual([
      ["reviewer", "current"],
      ["reviewer", "adapted"],
      ["agent", null],
    ]);
    const [first, ...others] = plan.runs;
    for (const run of others) expect(run.cases).toEqual(first!.cases);
    expect(first!.cases.map((entry) => entry.caseId)).toEqual(
      cases.map((loaded) => loaded.record.id),
    );
    for (const entry of first!.cases) {
      const loaded = cases.find((candidate) => candidate.record.id === entry.caseId)!;
      expect(entry.inputs).toEqual(loaded.computed);
    }
    const budget = (caseId: string) =>
      first!.cases.find((entry) => entry.caseId === caseId)!.budget;
    expect(budget("SM01")).toEqual(baseProfile.limits);
    // SM08 runs on the automatic-mode limits for every system, so no system gets more time.
    // No per-task limit may exceed the job limit it sits inside.
    expect(budget("SM08")).toEqual({
      ...baseProfile.limits,
      jobMs: 90_000,
      modelRequests: 6,
      taskMs: 90_000,
    });
  });

  it("security_method_setting_is_the_only_profile_difference", async () => {
    const cases = await runnable();
    const plan = await build(
      cases,
      cases.map((loaded) => ready(loaded.record.id)),
    );
    const [current, adapted, agent] = plan.runs;
    expect(current!.profile).toEqual({ ...baseProfile, securityMethod: "current" });
    expect(adapted!.profile).toEqual({ ...baseProfile, securityMethod: "adapted" });
    const { securityMethod: _current, ...currentRest } = current!.profile!;
    const { securityMethod: _adapted, ...adaptedRest } = adapted!.profile!;
    expect(currentRest).toEqual(adaptedRest);
    expect([agent!.profile, agent!.promptDigest]).toEqual([null, `sha256:${"a".repeat(64)}`]);
    expect([current!.promptDigest, adapted!.promptDigest]).toEqual([null, null]);
  });

  it("reference_labels_are_not_visible_to_any_security_system", async () => {
    const cases = await runnable();
    const plan = JSON.stringify(
      await build(
        cases,
        cases.map((loaded) => ready(loaded.record.id)),
      ),
    );
    expect(plan).not.toMatch(/reference|ordinary|evidence_limit|"control"|synthetic/i);
    for (const loaded of cases) {
      const directory = join(evaluationRoot, "reference", "security", loaded.record.id);
      for (const file of await readdir(directory)) {
        if (!file.endsWith(".json")) continue;
        const visit = (value: unknown): void => {
          if (typeof value === "string" && value.length >= 12)
            expect(plan.includes(value), `${loaded.record.id}/${file}: ${value}`).toBe(false);
          else if (Array.isArray(value)) value.forEach(visit);
          else if (value && typeof value === "object")
            for (const [key, field] of Object.entries(value))
              // Digests of review inputs are what the plan is made of.
              if (!["base", "head", "requirementDigest", "environmentDigest"].includes(key))
                visit(field);
        };
        visit(JSON.parse(await readFile(join(directory, file), "utf8")));
      }
    }
  });

  it("stale_evidence_case_is_refused_until_m4_1b_ready", async () => {
    const cases = await loadSecurityCases();
    const records = cases.map((loaded) =>
      loaded.record.id === "SM05" ? awaitingM41b("SM05") : ready(loaded.record.id),
    );
    const refused = await refusal(cases, records);
    expect(refused._tag).toBe("PlanRefusedError");
    expect(refused.caseIds).toEqual(["SM05"]);
    // Claiming ready is not enough while the plan's own feature list lacks M4.1b.
    const claimed = await refusal(
      cases,
      cases.map((loaded) => ready(loaded.record.id)),
    );
    expect(claimed.caseIds).toEqual(["SM05"]);
    // A case without a fresh qualification record is refused, never silently dropped.
    const missing = await refusal(
      cases,
      records.filter((record) => record.caseId !== "SM02" && record.caseId !== "SM05"),
    );
    expect(missing.caseIds).toEqual(["SM02", "SM05"]);
  });

  it("refuses_an_empty_or_duplicated_case_list", async () => {
    expect((await refusal([], [])).reasons).toEqual(["the plan has no cases"]);
    const sm01 = (await runnable()).filter((loaded) => loaded.record.id === "SM01");
    const twice = await refusal([...sm01, ...sm01], [ready("SM01")]);
    expect([twice.caseIds, twice.reasons]).toEqual([["SM01"], ["SM01 is listed twice"]]);
  });

  it("refuses_core_cases", async () => {
    const core = await Effect.runPromise(
      Effect.flatMap(Manifest.CaseManifest, (manifest) => manifest.load(evaluationRoot)).pipe(
        Effect.provide(services),
      ),
    );
    const d01 = core.filter((loaded) => loaded.record.id === "D01");
    expect((await refusal(d01, [ready("D01")])).caseIds).toEqual(["D01"]);
  });
});
