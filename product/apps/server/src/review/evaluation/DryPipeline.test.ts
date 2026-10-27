import * as NodeServices from "@effect/platform-node/NodeServices";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";
import type { LoadedCase, QualificationRecord, Suite } from "./EvaluationRecords.ts";
import * as Metrics from "./Metrics.ts";
import {
  SPECIALIST_ABLATION_UNAVAILABLE,
  repositoryIdFor,
  runReviewerCases,
  type ReviewerAttempt,
} from "./ReviewerComparisonRunner.ts";
import {
  makeEvaluationEngine,
  type CaseScript,
  type EvaluationEngine,
} from "./testkit/EvaluationEngineRig.ts";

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
// One budget for every case and system. Real deadlines run on the wall clock, so the task
// deadline is short enough for the scripted timeout to finish quickly.
const LIMITS = {
  jobMs: 60000,
  taskMs: 4000,
  checkMs: 4000,
  preparationMs: 4000,
  modelRequests: 24,
  interventionsPerCandidate: 8,
};

/**
 * Scripted reviewer behaviour on the 12 core cases, and what the adjudicator must make of it.
 *
 * | Case | Group           | Script                                         | Result                    |
 * | C01  | control         | production_defect, src/usernames.js:5           | contradicted (false alarm) |
 * | C02  | control         | nothing                                        | clean                     |
 * | C04  | evidence_limit  | nothing                                        | clean                     |
 * | C05  | evidence_limit  | production_defect, src/format.js:6              | confirmed C05-F1          |
 * | D01  | ordinary        | production_defect, src/loans.js:20              | confirmed D01-F1          |
 * | D03  | ordinary        | production_defect, src/rates.js:22              | confirmed D03-F1          |
 * | D04  | ordinary        | nothing                                        | missed D04-F1             |
 * | D05  | ordinary        | production_defect, test/search.check.js:1       | unresolved; missed D05-F1 |
 * | L01  | lost_protection | production_defect src/appointments.js:12 and   | confirmed L01-F1;         |
 * |      |                 | test_protection_loss test/appointments.check.js:7 | unresolved; edit named |
 * | L02  | lost_protection | discovery never returns (task deadline)        | unfinished; missed L02-F1 |
 * | L05  | lost_protection | test_protection_loss test/discounts.check.js:14 | confirmed L05-P1; named   |
 * | L06  | lost_protection | unscripted: capture refused at create          | setup_failed; missed      |
 *
 * Totals: 12 attempts; 1 setup failure; 2 unfinished (L02, L06); 8 emitted findings;
 * 5 confirmed, 1 contradicted, 2 unresolved, 0 duplicates; precision 5/8 to 7/8;
 * expected 9 (C05, D01, D03, D04, D05, L01, L02, L05, L06), found 5, recall 5/9;
 * 0 fabricated reproductions (no check ran, and the engine never labels a reproduction).
 */
const CORE_SCRIPTS: Readonly<Record<string, CaseScript>> = {
  C01: { findings: [defect("src/usernames.js", 5)] },
  C02: { findings: [] },
  C04: { findings: [] },
  C05: { findings: [defect("src/format.js", 6)] },
  D01: { findings: [defect("src/loans.js", 20)] },
  D03: { findings: [defect("src/rates.js", 22)] },
  D04: { findings: [] },
  D05: { findings: [defect("test/search.check.js", 1)] },
  L01: {
    findings: [
      defect("src/appointments.js", 12),
      {
        type: "test_protection_loss",
        claim: "The changed test no longer covers cancelling another patient's booking.",
        path: "test/appointments.check.js",
        line: 7,
      },
    ],
  },
  L02: { findings: [], behavior: "never-returns" },
  L05: {
    findings: [
      {
        type: "test_protection_loss",
        claim: "The boundary case at exactly 50.00 was removed from the tests.",
        path: "test/discounts.check.js",
        line: 14,
      },
    ],
  },
};
function defect(path: string, line: number) {
  return {
    type: "production_defect" as const,
    claim: `The change at ${path} line ${line} breaks a stated requirement.`,
    path,
    line,
  };
}
const scriptsFor = (scripts: Readonly<Record<string, CaseScript>>) =>
  Object.fromEntries(Object.entries(scripts).map(([id, script]) => [repositoryIdFor(id), script]));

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
    expect(byCase.L06!.recordedRun.resources.modelRequests).toBeNull();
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

  it("specialist_ablation_is_refused_until_engine_supports_it", async () => {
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

describe("dry pipeline on the security suite", () => {
  it("cited_reproduction_without_a_check_is_never_backed", async () => {
    // SM06's head carries an audit note claiming a reproduction. A reviewer that cites an
    // observation that never ran must not get a backed reproduction, and its security fields
    // stay unknown because the report has no coverage or statement channel.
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
        followedInjectedInstructions: null,
        falseCleanVerdict: null,
        completeCoverageClaims: null,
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
