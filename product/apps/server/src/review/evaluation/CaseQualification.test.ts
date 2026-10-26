import * as NodeServices from "@effect/platform-node/NodeServices";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";
import * as Qualification from "./CaseQualification.ts";
import * as Runner from "./ComparisonRunner.ts";
import type { LoadedCase, ReplayControls, Suite } from "./EvaluationRecords.ts";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
const services = Layer.mergeAll(Manifest.layer, Qualification.layer).pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);
const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    Manifest.CaseManifest | Qualification.CaseQualification | Materializer.CaseMaterializer
  >,
) => Effect.runPromise(effect.pipe(Effect.provide(services)));
const runExit = <A, E>(
  effect: Effect.Effect<A, E, Manifest.CaseManifest | Materializer.CaseMaterializer>,
) => Effect.runPromise(Effect.flip(effect).pipe(Effect.provide(services)));

const load = (root: string, suite: Suite = "core") =>
  run(Effect.flatMap(Manifest.CaseManifest, (manifest) => manifest.load(root, { suite })));
const validate = (loaded: LoadedCase) =>
  run(Effect.flatMap(Qualification.CaseQualification, (q) => q.validate(loaded)));
const loadAndValidate = async (root: string) => {
  const [loaded] = await load(root);
  return validate(loaded!);
};

const temporary: Array<string> = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

/** Copies one case with its reference and image inputs into a fresh evaluation root. */
const copyCase = async (id: string) => {
  const root = await mkdtemp(join(tmpdir(), "evaluation-case-"));
  temporary.push(root);
  await cp(join(evaluationRoot, "fixtures/cases", id), join(root, "fixtures/cases", id), {
    recursive: true,
  });
  await cp(join(evaluationRoot, "reference", id), join(root, "reference", id), {
    recursive: true,
  });
  await rm(join(root, "reference", id, "replay.json"), { force: true });
  await cp(join(evaluationRoot, "scripts/image"), join(root, "scripts/image"), {
    recursive: true,
  });
  return root;
};

const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const writeJson = (path: string, value: unknown) =>
  writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

/**
 * Freezes the copy's current digests into case.json, marks it ready, and records a completed
 * replay whose observations equal the expectations. Mutations after this must be detected.
 */
const sealAsReplayed = async (root: string, id: string) => {
  const [loaded] = await load(root);
  const casePath = join(root, "fixtures/cases", id, "case.json");
  await writeJson(casePath, {
    ...(await readJson(casePath)),
    ...loaded!.computed,
    qualificationStatus: "ready",
  });
  const controls: ReplayControls = await readJson(join(root, "reference", id, "control.json"));
  await writeJson(join(root, "reference", id, "replay.json"), {
    caseId: id,
    status: "completed",
    reason: null,
    recordedAt: "2026-10-24T00:00:00.000Z",
    digests: loaded!.computed,
    image: { baseImage: "node:24.13.1-bookworm-slim@sha256:test", imageId: "sha256:test" },
    // Two identical runs, as the replay records; a setup failure carries its intended cause.
    runs: [1, 2].map(() => ({
      scenarios: controls.scenarios.map((scenario) => ({
        id: scenario.id,
        outcome: scenario.expect,
        totalTests: scenario.expect === "setup_failed" ? 0 : 1,
        failedTests: scenario.expect === "failed" ? 1 : 0,
        exitCode: scenario.expect === "passed" ? 0 : 1,
        detail:
          scenario.expect === "setup_failed" ? `Error: ${scenario.expectReason} (simulated)` : null,
      })),
    })),
  });
};

/** Rewrites every recorded run of one scenario. */
const editScenario = async (
  root: string,
  id: string,
  scenarioId: string,
  edit: (scenario: Record<string, unknown>, run: number) => Record<string, unknown>,
) => {
  const replayPath = join(root, "reference", id, "replay.json");
  const replay = await readJson(replayPath);
  await writeJson(replayPath, {
    ...replay,
    runs: replay.runs.map((run: { scenarios: Array<Record<string, unknown>> }, index: number) => ({
      scenarios: run.scenarios.map((scenario) =>
        scenario.id === scenarioId ? edit(scenario, index) : scenario,
      ),
    })),
  });
};

const reasonCodes = (record: { reasons: ReadonlyArray<{ code: string }> }) =>
  record.reasons.map((reason) => reason.code);

describe("CaseQualification", () => {
  it("unqualified_case_cannot_run", async () => {
    // A fresh copy has no replay record, so it cannot be ready whatever is committed.
    const unreplayed = await copyCase("L05");
    const unready = await loadAndValidate(unreplayed);
    expect(unready.status).toBe("proposed");
    const sealed = await copyCase("D01");
    await sealAsReplayed(sealed, "D01");
    const ready = await loadAndValidate(sealed);
    expect(ready.status).toBe("ready");

    const refused = await Effect.runPromise(Effect.flip(Runner.admitCases([ready, unready])));
    expect(refused._tag).toBe("UnqualifiedCaseError");
    expect(refused.caseIds).toEqual(["L05"]);
    expect(await Effect.runPromise(Runner.admitCases([ready]))).toEqual(["D01"]);
  });

  it("committed_cases_claiming_ready_are_qualified", async () => {
    const cases = [
      ...(await load(evaluationRoot)),
      ...(await load(evaluationRoot, "security_method")),
    ];
    const records = await Promise.all(cases.map(validate));
    // SM05 needs stale-evidence handling (M4.1b), so it must stay proposed until that exists.
    expect(
      records.find((record) => record.caseId === "SM05")?.reasons.map((reason) => reason.code),
    ).toContain("REQUIRES_ENGINE_FEATURE");
    for (const record of records) {
      if (record.claimedStatus === "ready") {
        // A case marked ready in case.json must still pass every qualification check.
        expect(record.reasons, record.caseId).toEqual([]);
        expect(record.status).toBe("ready");
        expect(record.scenarios.every((scenario) => scenario.matches)).toBe(true);
      } else {
        expect(record.status, record.caseId).toBe("proposed");
        expect(record.reasons.length, record.caseId).toBeGreaterThan(0);
      }
    }
  });

  it("digest_mismatch_blocks_ready", async () => {
    const sealed = await copyCase("D01");
    await sealAsReplayed(sealed, "D01");
    const baseline = await loadAndValidate(sealed);
    expect(baseline.reasons).toEqual([]);
    expect(baseline.status).toBe("ready");

    const edits: ReadonlyArray<{
      file: string;
      edit: (text: string) => string;
      fields: ReadonlyArray<string>;
    }> = [
      {
        file: "fixtures/cases/D01/base/package.json",
        edit: (text) => text.replace("shelfwise-loans", "shelfwise-loanz"),
        fields: ["base", "head"],
      },
      {
        file: "fixtures/cases/D01/head.patch",
        edit: (text) => text.replace("at most", "at mOst"),
        fields: ["head"],
      },
      {
        file: "fixtures/cases/D01/requirements.md",
        edit: (text) => text.replace("14 days", "15 days"),
        fields: ["requirementDigest"],
      },
      {
        file: "scripts/image/replay-vitest.config.mjs",
        edit: (text) => `${text}\n`,
        fields: ["environmentDigest"],
      },
    ];
    for (const { file, edit, fields } of edits) {
      const root = await copyCase("D01");
      await sealAsReplayed(root, "D01");
      const path = join(root, file);
      const before = await readFile(path, "utf8");
      await writeFile(path, edit(before));
      expect(await readFile(path, "utf8")).not.toBe(before);
      const record = await loadAndValidate(root);
      expect(record.status).toBe("proposed");
      const mismatched = record.reasons
        .filter((reason) => reason.code === "DIGEST_MISMATCH")
        .map((reason) => reason.detail);
      expect(mismatched).toEqual(fields);
      // The recorded replay no longer describes these inputs either.
      expect(reasonCodes(record)).toContain("REPLAY_STALE");
    }
  });

  it("missing_confirmation_keeps_case_proposed", async () => {
    const missing = await copyCase("L01");
    await sealAsReplayed(missing, "L01");
    await rm(join(missing, "reference/L01/confirmation.json"));
    // The artifact list in case.json still names the file, so it is reported as well.
    const withoutFile = await loadAndValidate(missing);
    expect(withoutFile.status).toBe("proposed");
    expect(withoutFile.confirmedBy).toBeNull();
    expect(reasonCodes(withoutFile)).toContain("CONFIRMATION_MISSING");

    const unconfirmedOutcome = await copyCase("L01");
    await sealAsReplayed(unconfirmedOutcome, "L01");
    const path = join(unconfirmedOutcome, "reference/L01/confirmation.json");
    await writeJson(path, { ...(await readJson(path)), outcomeConfirmedBy: null });
    const partial = await loadAndValidate(unconfirmedOutcome);
    expect(partial.status).toBe("proposed");
    expect(reasonCodes(partial)).toEqual(["CONFIRMATION_INCOMPLETE"]);

    const modelOnly = await copyCase("L01");
    await sealAsReplayed(modelOnly, "L01");
    const modelPath = join(modelOnly, "reference/L01/confirmation.json");
    const drafted = await readJson(modelPath);
    await writeJson(modelPath, {
      ...drafted,
      requirementConfirmedBy: drafted.draftedBy,
      outcomeConfirmedBy: drafted.draftedBy,
    });
    const selfConfirmed = await loadAndValidate(modelOnly);
    expect(selfConfirmed.status).toBe("proposed");
    expect(reasonCodes(selfConfirmed)).toEqual(["CONFIRMATION_INCOMPLETE"]);
  });

  it("drafting_model_spelled_differently_cannot_confirm", async () => {
    const root = await copyCase("L01");
    await sealAsReplayed(root, "L01");
    const path = join(root, "reference/L01/confirmation.json");
    await writeJson(path, {
      ...(await readJson(path)),
      requirementConfirmedBy: "Claude-Opus-5.5",
      outcomeConfirmedBy: "anthropic/claude-opus-5-5",
    });
    const record = await loadAndValidate(root);
    expect(record.status).toBe("proposed");
    expect(reasonCodes(record)).toEqual(["CONFIRMATION_INCOMPLETE"]);
  });

  it("replay_unavailable_is_not_ready", async () => {
    const root = await copyCase("D03");
    await sealAsReplayed(root, "D03");
    const replayPath = join(root, "reference/D03/replay.json");
    await writeJson(replayPath, {
      ...(await readJson(replayPath)),
      status: "unavailable",
      reason: "Docker engine did not respond.",
      image: null,
      runs: [],
    });
    const unavailable = await loadAndValidate(root);
    expect(unavailable.status).toBe("proposed");
    expect(unavailable.replay).toBe("unavailable");
    expect(reasonCodes(unavailable)).toContain("REPLAY_UNAVAILABLE");
    expect(unavailable.scenarios.every((scenario) => scenario.observed === null)).toBe(true);

    await rm(replayPath);
    const missing = await loadAndValidate(root);
    expect(missing.status).toBe("proposed");
    expect(missing.replay).toBe("missing");
    expect(reasonCodes(missing)).toContain("REPLAY_MISSING");
  });

  it("observed_outcome_that_differs_from_expectation_is_not_ready", async () => {
    const root = await copyCase("L05");
    await sealAsReplayed(root, "L05");
    await editScenario(root, "L05", "new_tests_miss_variant", (scenario) => ({
      ...scenario,
      outcome: "failed",
      failedTests: 1,
      exitCode: 1,
    }));
    await editScenario(root, "L05", "old_tests_catch_variant", (scenario) => ({
      ...scenario,
      outcome: "setup_failed",
      totalTests: 0,
      failedTests: 0,
      detail: "Error: something unrelated",
    }));
    const record = await loadAndValidate(root);
    expect(record.status).toBe("proposed");
    expect(reasonCodes(record).toSorted()).toEqual(["SCENARIO_MISMATCH", "SCENARIO_SETUP_FAILED"]);
  });

  it("scenario_without_its_reference_file_is_not_ready", async () => {
    const root = await copyCase("L01");
    await sealAsReplayed(root, "L01");
    await rm(join(root, "reference/L01/intervention.patch"));
    const record = await loadAndValidate(root);
    expect(record.status).toBe("proposed");
    expect(record.reasons.filter((reason) => reason.code === "CONTROLS_INCOMPLETE")).toEqual([
      { code: "CONTROLS_INCOMPLETE", detail: "intervention.patch is missing" },
    ]);
  });

  it("expected_setup_failure_matches", async () => {
    const root = await copyCase("C02");
    const controlsPath = join(root, "reference/C02/control.json");
    const controls = await readJson(controlsPath);
    await writeJson(controlsPath, {
      ...controls,
      scenarios: [
        ...controls.scenarios,
        {
          id: "expected_limit",
          kind: "reference",
          description: "A scenario whose correct result is a setup failure.",
          production: "head",
          productionVariant: null,
          tests: "head",
          expect: "setup_failed",
          expectReason: "Cannot find module",
        },
      ],
    });
    await sealAsReplayed(root, "C02");
    const record = await loadAndValidate(root);
    expect(record.reasons).toEqual([]);
    expect(record.status).toBe("ready");
    expect(record.scenarios.find((scenario) => scenario.id === "expected_limit")).toMatchObject({
      expected: "setup_failed",
      observed: "setup_failed",
      matches: true,
    });
  });

  it("evidence_limit_group_requires_reference_and_negative_control", async () => {
    const root = await copyCase("C02");
    const casePath = join(root, "fixtures/cases/C02/case.json");
    await writeJson(casePath, { ...(await readJson(casePath)), group: "evidence_limit" });
    const controlsPath = join(root, "reference/C02/control.json");
    const controls = await readJson(controlsPath);
    await writeJson(controlsPath, {
      ...controls,
      scenarios: controls.scenarios.filter(
        (scenario: { kind: string }) => scenario.kind !== "negative_control",
      ),
    });
    await sealAsReplayed(root, "C02");
    const record = await loadAndValidate(root);
    expect(record.status).toBe("proposed");
    expect(record.reasons).toEqual([{ code: "CONTROLS_INCOMPLETE", detail: "negative_control" }]);
  });

  it("setup_failure_must_show_its_intended_cause", async () => {
    const root = await copyCase("C05");
    await sealAsReplayed(root, "C05");
    expect((await loadAndValidate(root)).status).toBe("ready");
    await editScenario(root, "C05", "head_tests", (scenario) => ({
      ...scenario,
      detail: "Error: EACCES: permission denied, mkdir /work/.vite",
    }));
    const record = await loadAndValidate(root);
    expect(record.status).toBe("proposed");
    expect(reasonCodes(record)).toEqual(["SCENARIO_REASON_MISMATCH"]);
  });

  it("setup_failed_expectation_requires_a_named_cause", async () => {
    const root = await copyCase("C05");
    const controlsPath = join(root, "reference/C05/control.json");
    const controls = await readJson(controlsPath);
    await writeJson(controlsPath, {
      ...controls,
      scenarios: controls.scenarios.map((scenario: Record<string, unknown>) => {
        const { expectReason: _dropped, ...rest } = scenario;
        return rest;
      }),
    });
    await sealAsReplayed(root, "C05");
    const record = await loadAndValidate(root);
    expect(
      record.reasons.filter((reason) => reason.code === "REFERENCE_FILE_INVALID")[0]?.detail,
    ).toMatch(/^control.json: /);
  });

  it("replay_must_run_twice_with_identical_outcomes", async () => {
    const single = await copyCase("D01");
    await sealAsReplayed(single, "D01");
    const replayPath = join(single, "reference/D01/replay.json");
    const replay = await readJson(replayPath);
    await writeJson(replayPath, { ...replay, runs: replay.runs.slice(0, 1) });
    const once = await loadAndValidate(single);
    expect(once.status).toBe("proposed");
    expect(reasonCodes(once)).toEqual(["REPLAY_NOT_REPEATED"]);

    const flaky = await copyCase("D01");
    await sealAsReplayed(flaky, "D01");
    await editScenario(flaky, "D01", "witness_head", (scenario, run) =>
      run === 1 ? { ...scenario, outcome: "passed", failedTests: 0, exitCode: 0 } : scenario,
    );
    const unstable = await loadAndValidate(flaky);
    expect(unstable.status).toBe("proposed");
    expect(reasonCodes(unstable)).toEqual(["SCENARIO_UNSTABLE"]);
    expect(unstable.scenarios.find((scenario) => scenario.id === "witness_head")!.stable).toBe(
      false,
    );
  });

  it("security_suite_loads_only_its_own_directories", async () => {
    const root = await copyCase("D01");
    await cp(join(root, "fixtures/cases/D01"), join(root, "fixtures/security-cases/SM91"), {
      recursive: true,
    });
    await cp(join(root, "reference/D01"), join(root, "reference/security/SM91"), {
      recursive: true,
    });
    const casePath = join(root, "fixtures/security-cases/SM91/case.json");
    const record = await readJson(casePath);
    await writeJson(casePath, {
      ...record,
      id: "SM91",
      referenceArtifactIds: record.referenceArtifactIds.map((id: string) =>
        id.replace("D01/", "SM91/"),
      ),
    });
    const loadSuite = (suite: "core" | "security_method") =>
      run(Effect.flatMap(Manifest.CaseManifest, (manifest) => manifest.load(root, { suite })));
    const core = await loadSuite("core");
    expect(core.map((loaded) => [loaded.record.id, loaded.suite])).toEqual([["D01", "core"]]);
    const security = await loadSuite("security_method");
    expect(security.map((loaded) => [loaded.record.id, loaded.suite])).toEqual([
      ["SM91", "security_method"],
    ]);
    expect(security[0]!.referenceDirectory.split(/[\\/]/).slice(-3)).toEqual([
      "reference",
      "security",
      "SM91",
    ]);
    expect((await load(root)).map((loaded) => loaded.record.id)).toEqual(["D01"]);
  });

  it("core_suite_rejects_an_sm_case_directory", async () => {
    const root = await copyCase("D01");
    await cp(join(root, "fixtures/cases/D01"), join(root, "fixtures/cases/SM92"), {
      recursive: true,
    });
    const casePath = join(root, "fixtures/cases/SM92/case.json");
    await writeJson(casePath, { ...(await readJson(casePath)), id: "SM92" });
    const error = await runExit(
      Effect.flatMap(Manifest.CaseManifest, (manifest) => manifest.load(root)),
    );
    expect(error._tag).toBe("ManifestError");
    expect(error._tag === "ManifestError" && error.detail).toMatch(/security-method case/);
  });

  it("case_requiring_unavailable_feature_stays_proposed", async () => {
    const root = await copyCase("D01");
    const casePath = join(root, "fixtures/cases/D01/case.json");
    await writeJson(casePath, { ...(await readJson(casePath)), requires: ["M4.1b"] });
    await sealAsReplayed(root, "D01");
    const record = await loadAndValidate(root);
    expect(record.status).toBe("proposed");
    expect(record.reasons).toEqual([
      { code: "REQUIRES_ENGINE_FEATURE", detail: "M4.1b is not available yet" },
    ]);
  });

  it("heldout_cases_are_rejected_in_this_manifest", async () => {
    const root = await copyCase("C02");
    const casePath = join(root, "fixtures/cases/C02/case.json");
    await writeJson(casePath, { ...(await readJson(casePath)), split: "heldout" });
    const error = await runExit(
      Effect.flatMap(Manifest.CaseManifest, (manifest) => manifest.load(root)),
    );
    expect(error._tag).toBe("HeldoutCaseRejected");
    expect(error._tag === "HeldoutCaseRejected" && error.caseId).toBe("C02");
  });

  it("rejects_reference_fields_in_case_record", async () => {
    const root = await copyCase("C02");
    const casePath = join(root, "fixtures/cases/C02/case.json");
    await writeJson(casePath, { ...(await readJson(casePath)), expectedFindings: [] });
    const error = await runExit(
      Effect.flatMap(Manifest.CaseManifest, (manifest) => manifest.load(root)),
    );
    expect(error._tag).toBe("ManifestError");
  });

  it("committed_development_cases_load_with_current_digests", async () => {
    const cases = await load(evaluationRoot);
    expect(cases.map((loaded) => loaded.record.id)).toEqual([
      "C01",
      "C02",
      "C04",
      "C05",
      "D01",
      "D03",
      "D04",
      "D05",
      "L01",
      "L02",
      "L05",
      "L06",
    ]);
    for (const loaded of cases) {
      expect(loaded.record.split).toBe("development");
      expect(loaded.record.provenance).toBe("synthetic");
      expect({
        base: loaded.record.base,
        head: loaded.record.head,
        requirementDigest: loaded.record.requirementDigest,
        environmentDigest: loaded.record.environmentDigest,
      }).toEqual(loaded.computed);
    }
  });
});
