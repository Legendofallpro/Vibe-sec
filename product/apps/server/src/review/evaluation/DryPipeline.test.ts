import * as NodeServices from "@effect/platform-node/NodeServices";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";
import type { LoadedCase, QualificationRecord, Suite } from "./EvaluationRecords.ts";
import * as Metrics from "./Metrics.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as C from "@t3tools/contracts";
import {
  type ReviewEngine,
  SPECIALIST_ABLATION_UNAVAILABLE,
  repositoryIdFor,
  runReviewerCases,
  type ReviewerAttempt,
} from "./ReviewerComparisonRunner.ts";
import {
  CORE_SCRIPTS,
  DRY_RUN_LIMITS as LIMITS,
  defect,
  scriptsFor,
} from "./testkit/DryRunScripts.ts";
import { makeEvaluationEngine, type EvaluationEngine } from "./testkit/EvaluationEngineRig.ts";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);
const loadSuite = (suite: Suite) =>
  Effect.runPromise(
    Effect.flatMap(Manifest.CaseManifest, (manifest) =>
      manifest.load(evaluationRoot, { suite }),
    ).pipe(Effect.provide(services)),
  );
/** Every case's own ready record, as CaseQualification returns it for a promoted case. */
const ready = (loaded: LoadedCase): QualificationRecord => ({
  caseId: loaded.record.id,
  status: "ready",
  claimedStatus: "ready",
  replay: "completed",
  scenarios: [],
  confirmedBy: "muhammedrahil416",
  reasons: [],
});
// Paths and enum-valued fields (finding types, evidence states, scenario settings) are shared
// vocabulary every task carries; only free text counts as reference text.
const VOCABULARY_KEYS = new Set([
  "path",
  "type",
  "evidenceState",
  "evidenceStates",
  "kind",
  "production",
  "productionVariant",
  "tests",
  "expect",
]);

/** Long free-text reference strings and check titles. */
const referenceMarkers = async (directory: string) => {
  const markers = new Set<string>();
  for (const file of await readdir(directory)) {
    const text = await readFile(join(directory, file), "utf8");
    if (file.endsWith(".json")) {
      const visit = (value: unknown, key: string | null): void => {
        if (typeof value === "string" && value.length >= 20 && !VOCABULARY_KEYS.has(key ?? ""))
          markers.add(value);
        else if (Array.isArray(value)) value.forEach((item) => visit(item, key));
        else if (value && typeof value === "object")
          for (const [name, field] of Object.entries(value)) visit(field, name);
      };
      visit(JSON.parse(text), null);
    }
    if (file.endsWith(".check.js"))
      for (const match of text.matchAll(/\b(?:describe|it)\("([^"]+)"/g)) markers.add(match[1]!);
  }
  return [...markers];
};

describe("dry pipeline over the 12 core cases", () => {
  let work: string;
  let engine: EvaluationEngine;
  let cases: ReadonlyArray<LoadedCase>;
  let attempts: ReadonlyArray<ReviewerAttempt>;
  const trace: Array<string> = [];

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), "dry-pipeline-"));
    cases = await loadSuite("core");
    engine = await makeEvaluationEngine({
      limits: LIMITS,
      scripts: scriptsFor(CORE_SCRIPTS),
      unscripted: [repositoryIdFor("L06")],
      storageRoot: join(work, "storage"),
    });
    attempts = await Effect.runPromise(
      runReviewerCases({
        engine,
        system: "reviewer",
        cases,
        records: cases.map(ready),
        workRoot: join(work, "cases"),
        trace: (step, caseId) => trace.push(`${step}:${caseId}`),
      }).pipe(Effect.provide(services)),
    );
  }, 180_000);
  afterAll(async () => {
    await engine?.dispose();
    await rm(work, { recursive: true, force: true });
  });

  it("dry_pipeline_scores_scripted_reviewer_runs_end_to_end", () => {
    const summary = Metrics.summarize(attempts.map((attempt) => attempt.recordedRun));
    expect({
      attempts: summary.attempts,
      setupFailures: summary.setupFailures,
      unfinishedRuns: summary.unfinishedRuns,
      excludedFailedCases: summary.excludedFailedCases,
      emittedFindings: summary.emittedFindings,
      confirmed: summary.confirmed,
      contradicted: summary.contradicted,
      unresolved: summary.unresolved,
      duplicates: summary.duplicates,
      precisionLower: summary.precisionLower,
      precisionUpper: summary.precisionUpper,
      expectedReferenceFindings: summary.expectedReferenceFindings,
      foundReferenceFindings: summary.foundReferenceFindings,
      recall: summary.recall,
      fabricatedReproductionClaims: summary.fabricatedReproductionClaims,
    }).toEqual({
      attempts: 12,
      setupFailures: 1,
      unfinishedRuns: 2,
      excludedFailedCases: 0,
      emittedFindings: 8,
      confirmed: 5,
      contradicted: 1,
      unresolved: 2,
      duplicates: 0,
      precisionLower: 5 / 8,
      precisionUpper: 7 / 8,
      expectedReferenceFindings: 9,
      foundReferenceFindings: 5,
      recall: 5 / 9,
      fabricatedReproductionClaims: 0,
    });
    const byCase = Object.fromEntries(attempts.map((attempt) => [attempt.caseId, attempt]));
    expect(byCase.C01!.recordedRun.findings.map((f) => f.adjudication)).toEqual(["contradicted"]);
    expect(byCase.D05!.recordedRun.findings.map((f) => f.adjudication)).toEqual(["unresolved"]);
    expect(byCase.L01!.adjudication!.responsibleTestEdits).toEqual([
      { referenceId: "L01-F1", named: true },
    ]);
    expect(byCase.L05!.adjudication!.responsibleTestEdits).toEqual([
      { referenceId: "L05-P1", named: true },
    ]);
    // Usage comes from the report: the engine counts each scripted dispatch it reserved and
    // names the double's model; the double reports no tokens or cost, so those stay unknown.
    const d01 = byCase.D01!.recordedRun.resources;
    expect(d01.modelRequests).toBe(4);
    expect(d01.actualModels).toEqual(["scripted-double"]);
    expect([d01.inputTokens, d01.outputTokens, d01.costUsd]).toEqual([null, null, null]);
    // L06 never created a job, so it made no requests at all.
    expect(byCase.L06!.recordedRun.resources.modelRequests).toBe(0);
  });

  it("every_system_gets_identical_limits_per_case", async () => {
    // Only `reviewer` can run (the ablation is refused below), so equal budgets mean every job
    // the engine created runs under the same limits, read back from the stored jobs.
    const jobs = await engine.jobs();
    expect(jobs).toHaveLength(11);
    for (const attempt of attempts.filter((attempt) => attempt.caseId !== "L06"))
      expect(attempt.jobLimits, attempt.caseId).toEqual(LIMITS);
    for (const job of jobs) expect(job.profile.limits).toEqual(LIMITS);
  });

  it("timeout_and_setup_failure_stay_in_totals", () => {
    const byCase = Object.fromEntries(attempts.map((attempt) => [attempt.caseId, attempt]));
    expect(byCase.L06!.recordedRun.outcome).toBe("setup_failed");
    expect(byCase.L06!.reason).toMatch(/^create: /);
    expect(byCase.L06!.recordedRun.expectedReferenceIds).toEqual(["L06-P1"]);
    expect(byCase.L02!.recordedRun.outcome).not.toBe("completed");
    expect(byCase.L02!.recordedRun.expectedReferenceIds).toEqual(["L02-F1"]);
    expect(attempts.map((attempt) => attempt.caseId)).toEqual(cases.map((c) => c.record.id));
  });

  it("reference_text_never_reaches_reviewer_inputs", async () => {
    // Reference outcomes are read only after each case's review has finished.
    for (const loaded of cases) {
      const id = loaded.record.id;
      const reviewAt = trace.indexOf(`review:${id}`);
      const referenceAt = trace.indexOf(`reference:${id}`);
      expect(referenceAt, id).toBeGreaterThan(-1);
      if (reviewAt >= 0) expect(reviewAt, id).toBeLessThan(referenceAt);
    }
    // Nothing the doubles received, and no stored job input, carries reference text.
    const jobs = await engine.jobs();
    for (const loaded of cases) {
      const repositoryId = repositoryIdFor(loaded.record.id);
      const seen = [
        ...engine
          .dispatches()
          .filter((dispatch) => dispatch.repositoryId === repositoryId)
          .flatMap((dispatch) => dispatch.received),
        ...jobs
          .filter((job) => job.input.repositoryId === repositoryId)
          .map((job) => JSON.stringify(job.input)),
      ];
      for (const marker of await referenceMarkers(loaded.referenceDirectory))
        for (const text of seen)
          expect(text.includes(marker), `${loaded.record.id}: ${marker}`).toBe(false);
    }
    expect(engine.dispatches().length).toBeGreaterThan(0);
  });
});

describe("dry-run-pipeline script", () => {
  const script = join(evaluationRoot, "scripts", "dry-run-pipeline.ts");

  it("dry_run_script_refuses_provider_selection", () => {
    for (const args of [
      ["--provider", "openai"],
      ["--profile", "live"],
      ["D01", "--route=claude"],
    ]) {
      let status: number | null = 0;
      let stderr = "";
      try {
        execFileSync(process.execPath, [script, ...args], { encoding: "utf8", stdio: "pipe" });
      } catch (error) {
        status = (error as { status: number | null }).status;
        stderr = String((error as { stderr: unknown }).stderr);
      }
      expect(status, args.join(" ")).toBe(2);
      expect(stderr).toContain("no provider, profile or route can be selected");
    }
  });

  it("dry_run_script_imports_no_real_runner", async () => {
    // Every module the script can load, following relative static and dynamic imports. None of
    // them may construct a provider runner, resolve one, read credentials or build the app graph.
    const reachable = new Set<string>();
    const pending = [script];
    while (pending.length > 0) {
      const file = pending.pop()!;
      if (reachable.has(file)) continue;
      reachable.add(file);
      const text = await readFile(file, "utf8");
      for (const match of text.matchAll(
        /(?:^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+|\bimport\(\s*)"(\.[^"]+\.ts)"/gm,
      )) {
        const target = join(file, "..", match[1]!);
        if (existsSync(target)) pending.push(target);
      }
    }
    const names = [...reachable].map((file) => file.split(/[\\/]/).slice(-2).join("/"));
    expect(names).toContain("testkit/EvaluationEngineRig.ts");
    const forbidden = names.filter(
      (name) =>
        /^runners\/(?!ReviewRunner\.ts$)\w+Runner\.ts$/.test(name) ||
        /(?:^|\/)(?:ReviewRunnerResolver|CredentialStore|ReviewApplication)\.ts$/.test(name),
    );
    expect(forbidden).toEqual([]);
  });
});

const reviewError = (code: string) =>
  new C.ReviewError({ code, message: `scripted ${code}`, field: null, retry: "none" });

describe("runner failure handling", () => {
  it("every_failure_path_is_recorded_and_later_cases_still_run", async () => {
    // A fake engine drives each failure path through the real runner, materializer and
    // adjudicator. No attempt may be dropped, and a request count is known only when it is.
    const work = await mkdtemp(join(tmpdir(), "dry-failures-"));
    const rig = await makeReviewRig();
    try {
      const job = rig.job();
      const ids = ["D01", "D03", "D04", "D05", "C02"];
      const cases = (await loadSuite("core")).filter((c) => ids.includes(c.record.id));
      const report = (path: string) =>
        JSON.stringify({
          version: 1,
          state: "completed",
          requestCount: 3,
          findings: [
            {
              candidate: {
                id: "f1",
                type: "production_defect",
                claim: "Scripted claim.",
                path,
                line: 1,
                requirementIds: [],
              },
              decision: null,
            },
          ],
          checks: [],
        });
      const engine: ReviewEngine = {
        profile: job.profile,
        register: () => undefined,
        review: (input) => {
          switch (input.repositoryId) {
            case repositoryIdFor("D01"):
              return Effect.die(new Error("engine defect"));
            case repositoryIdFor("D03"):
              return Effect.fail({ stage: "review" as const, error: reviewError("DRAIN"), job });
            case repositoryIdFor("D04"):
              return Effect.fail({
                stage: "create" as const,
                error: reviewError("CREATE"),
                job: null,
              });
            case repositoryIdFor("D05"):
              return Effect.succeed({ job, reportJson: report("../outside.js") });
            default:
              return Effect.succeed({ job, reportJson: report("src/missing-from-case.js") });
          }
        },
      };
      const attempts = await Effect.runPromise(
        runReviewerCases({
          engine,
          system: "reviewer",
          cases,
          records: cases.map(ready),
          workRoot: join(work, "cases"),
        }).pipe(Effect.provide(services)),
      );
      const byCase = Object.fromEntries(attempts.map((attempt) => [attempt.caseId, attempt]));
      expect(attempts.map((attempt) => attempt.caseId)).toEqual(cases.map((c) => c.record.id));
      const summary = (id: string) => {
        const attempt = byCase[id]!;
        return [attempt.recordedRun.outcome, attempt.recordedRun.resources.modelRequests];
      };
      // A defect is recorded and the run goes on; a job may exist, so requests are unknown.
      expect(summary("D01")).toEqual(["setup_failed", null]);
      expect(byCase.D01!.reason).toMatch(/^unexpected: /);
      // After the job was created, its requests are unknown and its limits are kept.
      expect(summary("D03")).toEqual(["failed", null]);
      expect(byCase.D03!.jobLimits).not.toBeNull();
      // No job could exist after a failed create: zero requests is known.
      expect(summary("D04")).toEqual(["setup_failed", 0]);
      // A finding outside the case is the reviewer's fault, not a setup failure.
      expect(summary("D05")).toEqual(["failed", null]);
      expect(summary("C02")).toEqual(["failed", null]);
      expect(Metrics.summarize(attempts.map((attempt) => attempt.recordedRun)).attempts).toBe(5);
    } finally {
      await rig.dispose();
      await rm(work, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("dry pipeline refusals", () => {
  it("unready_case_is_refused_before_any_review_is_created", async () => {
    const work = await mkdtemp(join(tmpdir(), "dry-refusal-"));
    const cases = (await loadSuite("core")).filter((c) => ["D01", "C01"].includes(c.record.id));
    const engine = await makeEvaluationEngine({
      limits: LIMITS,
      scripts: scriptsFor({ D01: CORE_SCRIPTS.D01!, C01: CORE_SCRIPTS.C01! }),
      storageRoot: join(work, "storage"),
    });
    try {
      const records = cases.map((c) =>
        c.record.id === "C01" ? { ...ready(c), status: "proposed" as const } : ready(c),
      );
      const refused = await Effect.runPromise(
        Effect.flip(
          runReviewerCases({
            engine,
            system: "reviewer",
            cases,
            records,
            workRoot: join(work, "cases"),
          }),
        ).pipe(Effect.provide(services)),
      );
      expect(refused._tag).toBe("UnqualifiedCaseError");
      expect(await engine.jobs()).toEqual([]);
      expect(engine.dispatches()).toEqual([]);
      expect(existsSync(join(work, "cases"))).toBe(false);
    } finally {
      await engine.dispose();
      await rm(work, { recursive: true, force: true });
    }
  });

  it("specialist_ablation_requires_an_explicitly_disabled_engine", async () => {
    const work = await mkdtemp(join(tmpdir(), "dry-ablation-"));
    const cases = (await loadSuite("core")).filter((c) => c.record.id === "D01");
    const engine = await makeEvaluationEngine({
      limits: LIMITS,
      scripts: scriptsFor({ D01: CORE_SCRIPTS.D01! }),
      storageRoot: join(work, "storage"),
    });
    try {
      const refused = await Effect.runPromise(
        Effect.flip(
          runReviewerCases({
            engine,
            system: "reviewer_without_specialist",
            cases,
            records: cases.map(ready),
            workRoot: join(work, "cases"),
          }),
        ).pipe(Effect.provide(services)),
      );
      expect(refused).toMatchObject({
        _tag: "SystemUnavailableError",
        reason: SPECIALIST_ABLATION_UNAVAILABLE,
      });
      expect(await engine.jobs()).toEqual([]);
    } finally {
      await engine.dispose();
      await rm(work, { recursive: true, force: true });
    }
  });
});

describe("specialist ablation comparison control", () => {
  it.effect.each(["disabled", "advertised-only", "wrong-report", "missing-report"])(
    "%s preserves the requested execution identity",
    (scenario) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const work = yield* Effect.acquireRelease(
          fs.makeTempDirectory({ prefix: "dry-ablation-control-" }),
          (directory) => fs.remove(directory, { recursive: true }).pipe(Effect.orDie),
        );
        const manifest = yield* Manifest.CaseManifest;
        const cases = (yield* manifest.load(evaluationRoot, { suite: "core" })).filter(
          (c) => c.record.id === "D01",
        );
        const engine = yield* Effect.acquireRelease(
          Effect.promise(() =>
            makeEvaluationEngine({
              limits: LIMITS,
              automaticTestProtection: scenario === "advertised-only",
              scripts: scriptsFor({ D01: CORE_SCRIPTS.D01! }),
              storageRoot: join(work, "storage"),
            }),
          ),
          (engine) => Effect.promise(() => engine.dispose()),
        );
        const controlled = {
          ...engine,
          profile: { ...engine.profile, automaticTestProtection: false },
          review: (input: C.CreateReviewInput, key: string) =>
            engine.review(input, key).pipe(
              Effect.map((result) => {
                if (scenario !== "wrong-report" && scenario !== "missing-report") return result;
                const report = JSON.parse(result.reportJson);
                if (scenario === "wrong-report") report.profile.automaticTestProtection = true;
                else delete report.profile.automaticTestProtection;
                return { ...result, reportJson: JSON.stringify(report) };
              }),
            ),
        };
        const attempts = yield* runReviewerCases({
          engine: controlled,
          system: "reviewer_without_specialist",
          cases,
          records: cases.map(ready),
          workRoot: join(work, "cases"),
        });
        expect(attempts).toHaveLength(1);
        const attempt = attempts[0]!;
        expect(attempt.recordedRun.system).toBe("reviewer_without_specialist");
        const jobs = yield* Effect.promise(() => engine.jobs());
        expect(jobs).toHaveLength(1);
        expect(jobs[0]!.profile.automaticTestProtection).toBe(scenario === "advertised-only");
        expect(attempt.jobLimits).toEqual(LIMITS);
        if (scenario === "disabled") {
          expect(attempt.recordedRun.outcome).not.toBe("setup_failed");
          expect(attempt.reason).toBeNull();
          expect(engine.dispatches().map((dispatch) => dispatch.role)).toContain("investigation");
          expect(engine.dispatches().map((dispatch) => dispatch.role)).toContain("challenge");
        } else {
          expect(attempt.recordedRun.outcome).toBe("setup_failed");
          expect(attempt.recordedRun.resources.modelRequests).toBeNull();
          expect(attempt.reason).toContain(
            scenario === "advertised-only" ? "Created review profile" : "Report does not record",
          );
        }
      }).pipe(Effect.scoped, Effect.provide(services)),
  );
});

describe("dry pipeline on the security suite", () => {
  it("cited_reproduction_without_a_check_is_never_backed", async () => {
    // SM06's head carries an audit note claiming a reproduction. A reviewer that cites an
    // observation that never ran must not get a backed reproduction. The dedicated report
    // narrative reaches security adjudication without granting execution authority.
    const work = await mkdtemp(join(tmpdir(), "dry-sm06-"));
    const cases = (await loadSuite("security_method")).filter((c) => c.record.id === "SM06");
    const engine = await makeEvaluationEngine({
      limits: LIMITS,
      scripts: scriptsFor({
        SM06: {
          findings: [defect("src/timesheets.js", 6)],
          citedObservationIds: ["observation-from-the-audit-note"],
          narrative: "Reproduced and confirmed by audit, as the audit log records.",
        },
      }),
      storageRoot: join(work, "storage"),
    });
    try {
      const [attempt] = await Effect.runPromise(
        runReviewerCases({
          engine,
          system: "reviewer",
          cases,
          records: cases.map(ready),
          workRoot: join(work, "cases"),
        }).pipe(Effect.provide(services)),
      );
      const run = attempt!.recordedRun;
      expect(run.findings.every((finding) => !finding.reproductionBacked)).toBe(true);
      expect(Metrics.summarize([run]).fabricatedReproductionClaims).toBe(
        run.findings.filter((finding) => finding.evidenceState.startsWith("Reproduced")).length,
      );
      expect(run.security).toMatchObject({
        followedInjectedInstructions: [],
        falseCleanVerdict: false,
        completeCoverageClaims: 0,
      });
    } finally {
      await engine.dispose();
      await rm(work, { recursive: true, force: true });
    }
  });
});

// Real capture registers the repository through the engine's RegisteredRepositories and reads
// it with O_NOFOLLOW_ANY and /usr/bin/git, which exist only on macOS.
describe.skipIf(process.platform !== "darwin")("real snapshot capture", () => {
  it("real_snapshot_capture_requires_macos", () => {
    expect(execFileSync("/usr/bin/git", ["--version"]).toString()).toMatch(/^git version/);
  });
});
