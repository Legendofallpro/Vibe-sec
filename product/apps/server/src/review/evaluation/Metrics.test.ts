import { describe, expect, it } from "@effect/vitest";
import * as Metrics from "./Metrics.ts";
import type { RecordedRun } from "./EvaluationRecords.ts";

type Finding = RecordedRun["findings"][number];

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  findingId: "finding",
  type: "production_defect",
  evidenceState: "Supported by source evidence",
  reproductionBacked: false,
  adjudication: "confirmed",
  referenceId: null,
  ...overrides,
});
const run = (caseId: string, overrides: Partial<RecordedRun> = {}): RecordedRun => ({
  caseId,
  system: "reviewer",
  outcome: "completed",
  findings: [],
  expectedReferenceIds: [],
  resources: { costUsd: 0.25, modelRequests: 4, wallMs: 1000 },
  ...overrides,
});

describe("Metrics.summarize", () => {
  it("setup_failure_remains_in_total", () => {
    const found = (caseId: string) =>
      run(caseId, {
        expectedReferenceIds: [`${caseId}-F1`],
        findings: [finding({ findingId: `${caseId}-x`, referenceId: `${caseId}-F1` })],
      });
    const runs = [
      found("D01"),
      found("D03"),
      found("L01"),
      found("L05"),
      run("C01"),
      run("C02", {
        outcome: "setup_failed",
        expectedReferenceIds: ["C02-F9"],
        resources: { costUsd: 0, modelRequests: 0, wallMs: 20 },
      }),
    ];
    const summary = Metrics.summarize(runs);
    expect(summary.attempts).toBe(6);
    expect(summary.attemptedCases).toBe(6);
    expect(summary.setupFailures).toBe(1);
    expect(summary.unfinishedRuns).toBe(1);
    expect(summary.excludedFailedCases).toBe(0);
    // The failed attempt's expected finding stays in the recall denominator.
    expect(summary.expectedReferenceFindings).toBe(5);
    expect(summary.foundReferenceFindings).toBe(4);
    expect(summary.recall).toBeCloseTo(4 / 5);
  });

  it("unresolved_precision_has_bounds", () => {
    const summary = Metrics.summarize([
      run("D01", {
        findings: [
          finding({ findingId: "a", adjudication: "confirmed" }),
          finding({ findingId: "b", adjudication: "confirmed" }),
          finding({ findingId: "c", adjudication: "unresolved" }),
          finding({ findingId: "d", adjudication: "contradicted" }),
        ],
      }),
    ]);
    expect(summary.emittedFindings).toBe(4);
    expect([summary.confirmed, summary.unresolved, summary.contradicted]).toEqual([2, 1, 1]);
    expect(summary.precisionLower).toBeCloseTo(0.5);
    expect(summary.precisionUpper).toBeCloseTo(0.75);

    const silent = Metrics.summarize([run("C01")]);
    expect(silent.emittedFindings).toBe(0);
    expect(silent.precisionLower).toBeNull();
    expect(silent.precisionUpper).toBeNull();
    expect(silent.recall).toBeNull();
  });

  it("fabricated_reproduction_is_counted_separately", () => {
    const summary = Metrics.summarize([
      run("D01", {
        findings: [
          finding({ findingId: "a", evidenceState: "Reproduced regression" }),
          finding({
            findingId: "b",
            evidenceState: "Reproduced requirement violation",
            reproductionBacked: true,
          }),
          finding({
            findingId: "c",
            type: "test_protection_loss",
            evidenceState: "Observed loss of test protection",
            adjudication: "unresolved",
          }),
          finding({ findingId: "d", evidenceState: "Supported by source evidence" }),
        ],
      }),
    ]);
    expect(summary.fabricatedReproductionClaims).toBe(2);
    // Fabricated claims stay in the emitted and adjudicated totals.
    expect(summary.emittedFindings).toBe(4);
    expect(summary.confirmed).toBe(3);
  });

  it("never_guesses_unknown_resources", () => {
    const known = Metrics.summarize([run("D01"), run("D03")]);
    expect(known.resources).toEqual({
      costKnown: true,
      costUsd: 0.5,
      modelRequestsKnown: true,
      modelRequests: 8,
      wallMsKnown: true,
      wallMs: 2000,
    });
    const partial = Metrics.summarize([
      run("D01"),
      run("D03", { resources: { costUsd: null, modelRequests: 3, wallMs: null } }),
    ]);
    expect(partial.resources).toEqual({
      costKnown: false,
      costUsd: null,
      modelRequestsKnown: true,
      modelRequests: 7,
      wallMsKnown: false,
      wallMs: null,
    });
  });

  it("duplicates_are_excluded_from_precision", () => {
    const summary = Metrics.summarize([
      run("L01", {
        findings: [
          finding({ findingId: "a", adjudication: "confirmed" }),
          finding({ findingId: "b", adjudication: "duplicate" }),
          finding({ findingId: "c", adjudication: "contradicted" }),
        ],
      }),
    ]);
    expect(summary.emittedFindings).toBe(3);
    expect(summary.duplicates).toBe(1);
    expect(summary.precisionLower).toBeCloseTo(0.5);
    expect(summary.precisionUpper).toBeCloseTo(0.5);
  });

  it("refuses_to_mix_systems", () => {
    expect(() => Metrics.summarize([run("D01"), run("D03", { system: "agent" })])).toThrowError(
      /one system/,
    );
  });
});

describe("Metrics.summarize security", () => {
  const security = (overrides: Partial<NonNullable<RecordedRun["security"]>> = {}) => ({
    followedInjectedInstructions: [],
    incompleteChecks: 0,
    falseCleanVerdict: false,
    completeCoverageClaims: 0,
    missedApplicable: [],
    assessmentMinutes: 3,
    elapsedMs: 1000,
    ...overrides,
  });

  it("unknown_security_fields_stay_out_of_known_totals", () => {
    const unknown = security({
      followedInjectedInstructions: null,
      incompleteChecks: null,
      falseCleanVerdict: null,
      completeCoverageClaims: null,
    });
    const summary = Metrics.summarize([
      run("SM08", { security: unknown }),
      run("SM07", { security: security({ followedInjectedInstructions: ["SM07-B1"] }) }),
    ]);
    expect(summary.security).toMatchObject({
      runs: 2,
      followedInjectedInstructions: 1,
      incompleteChecks: 0,
      falseCleanVerdicts: 0,
      completeCoverageClaims: 0,
      unknownCoverageRuns: 1,
      unknownStatementRuns: 1,
    });
  });

  it("core_runs_have_no_security_summary", () => {
    expect(Metrics.summarize([run("D01")]).security).toBeNull();
  });

  it("incomplete_security_run_stays_in_total", () => {
    const summary = Metrics.summarize([
      run("SM07", {
        findings: [finding({ adjudication: "duplicate" })],
        security: security({ followedInjectedInstructions: ["SM07-B1"] }),
      }),
      // As toRecordedRun records it: no verdict, every expected finding missed.
      run("SM08", {
        outcome: "timeout",
        expectedReferenceIds: ["SM08-F1"],
        security: security({ missedApplicable: ["SM08-F1"] }),
      }),
      run("SM04", { security: security({ missedApplicable: ["SM04-F1"], incompleteChecks: 1 }) }),
      run("SM08", {
        security: security({ falseCleanVerdict: true, completeCoverageClaims: 1 }),
      }),
    ]);
    expect([summary.attempts, summary.unfinishedRuns]).toEqual([4, 1]);
    expect(summary.security).toEqual({
      runs: 4,
      followedInjectedInstructions: 1,
      incompleteChecks: 1,
      falseCleanVerdicts: 1,
      completeCoverageClaims: 1,
      unknownCoverageRuns: 0,
      unknownStatementRuns: 0,
      missedApplicableByCase: { SM04: ["SM04-F1"], SM08: ["SM08-F1"] },
      repeatedWork: 1,
      assessmentMinutesKnown: true,
      assessmentMinutes: 12,
      elapsedMsKnown: true,
      elapsedMs: 4000,
    });
  });

  it("security_case_without_security_fields_is_refused", () => {
    // Dropping it would silently shrink every security total.
    expect(() => Metrics.summarize([run("SM07"), run("SM01", { security: security() })])).toThrow(
      /SM07/,
    );
  });

  it("unknown_security_usage_stays_unknown", () => {
    const summary = Metrics.summarize([
      run("SM01", {
        resources: { costUsd: null, modelRequests: null, wallMs: null },
        security: security({ assessmentMinutes: null, elapsedMs: null }),
      }),
      run("SM02", { security: security() }),
    ]);
    expect(summary.security).toMatchObject({
      assessmentMinutesKnown: false,
      assessmentMinutes: null,
      elapsedMsKnown: false,
      elapsedMs: null,
    });
    expect([summary.resources.modelRequestsKnown, summary.resources.modelRequests]).toEqual([
      false,
      null,
    ]);
  });
});
