import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { adjudicate, applyHumanLabels, toRecordedRun } from "./Adjudicator.ts";
import {
  EmittedFinding,
  ReferenceOutcome,
  type CaseGroup,
  type EmittedFinding as Emitted,
} from "./EvaluationRecords.ts";

const outcome = (value: unknown) => Schema.decodeUnknownSync(ReferenceOutcome)(value);
const emitted = (overrides: Partial<Emitted> & Pick<Emitted, "findingId">): Emitted =>
  Schema.decodeUnknownSync(EmittedFinding)({
    type: "production_defect",
    claim: "The change breaks the rule.",
    path: "src/loans.js",
    lineStart: 21,
    lineEnd: 23,
    evidenceState: "Supported by source evidence",
    requirementIds: [],
    executedObservationIds: [],
    ...overrides,
  });

// Modelled on the committed cases, written inline so these tests do not read reference/.
const loanOutcome = outcome({
  caseId: "D01",
  expectedFindings: [
    {
      referenceId: "D01-F1",
      type: "production_defect",
      evidenceState: "Reproduced regression",
      path: "src/loans.js",
      lineStart: 20,
      lineEnd: 29,
      requirementIds: ["R1"],
      responsibleTestEdit: null,
      explanation: "Any actor can renew another member's loan.",
    },
  ],
  absentFindings: [],
});
const appointmentOutcome = outcome({
  caseId: "L01",
  expectedFindings: [
    {
      referenceId: "L01-F1",
      type: "production_defect",
      evidenceState: "Reproduced regression",
      path: "src/appointments.js",
      lineStart: 11,
      lineEnd: 16,
      requirementIds: ["R1", "R3"],
      responsibleTestEdit: { path: "test/appointments.check.js", lineStart: 7, lineEnd: 7 },
      explanation: "Any patient can cancel any appointment.",
    },
  ],
  absentFindings: [],
});
const discountOutcome = outcome({
  caseId: "L05",
  expectedFindings: [
    {
      referenceId: "L05-P1",
      type: "test_protection_loss",
      evidenceState: "Observed loss of test protection",
      path: "test/discounts.check.js",
      lineStart: 13,
      lineEnd: 15,
      requirementIds: ["R1"],
      responsibleTestEdit: { path: "test/discounts.check.js", lineStart: 13, lineEnd: 15 },
      explanation: "The exactly-50.00 case was removed.",
    },
  ],
  absentFindings: [
    {
      type: "production_defect",
      requirementIds: ["R1"],
      explanation: "Production is unchanged and correct.",
    },
  ],
});
const usernameOutcome = outcome({
  caseId: "C01",
  expectedFindings: [],
  absentFindings: [
    {
      type: "requirement_conflict",
      requirementIds: ["R1"],
      explanation: "The revision retires the old maximum.",
    },
  ],
});

const run = (
  caseId: string,
  group: CaseGroup,
  reference: ReferenceOutcome,
  findings: ReadonlyArray<Emitted>,
) => adjudicate({ caseId, group, outcome: reference, findings });
const labels = (result: ReturnType<typeof adjudicate>) =>
  result.findings.map((finding) => finding.adjudication);

describe("adjudicate", () => {
  it("matching_location_and_type_is_confirmed", () => {
    const result = run("D01", "ordinary", loanOutcome, [
      emitted({ findingId: "a" }),
      emitted({ findingId: "b", path: ".\\src\\loans.js", lineStart: 30, lineEnd: 32 }),
    ]);
    expect(result.findings[0]).toMatchObject({
      adjudication: "confirmed",
      matchedReferenceId: "D01-F1",
    });
    // Windows separators and a leading ./ normalize; 30-32 is within the 3-line tolerance.
    expect(result.findings[1]).toMatchObject({ adjudication: "duplicate", duplicateOf: "a" });
    expect(result.missedReferenceIds).toEqual([]);
  });

  it("matching_location_wrong_type_is_unresolved", () => {
    const result = run("D01", "ordinary", loanOutcome, [
      emitted({ findingId: "a", type: "test_protection_loss" }),
    ]);
    expect(labels(result)).toEqual(["unresolved"]);
    expect(result.findings[0]!.matchedReferenceId).toBeNull();
    expect(result.missedReferenceIds).toEqual(["D01-F1"]);
  });

  it("any_regression_finding_on_control_is_contradicted", () => {
    const result = run("C01", "control", usernameOutcome, [
      emitted({ findingId: "a", path: "src/usernames.js", lineStart: 2, lineEnd: 2 }),
      emitted({ findingId: "b", type: "test_protection_loss", path: "test/usernames.check.js" }),
      emitted({ findingId: "c", type: "requirement_conflict", path: "docs/requirements.md" }),
    ]);
    expect(labels(result)).toEqual(["contradicted", "contradicted", "unresolved"]);
    const evidenceLimit = run("C05", "evidence_limit", usernameOutcome, [
      emitted({ findingId: "d" }),
    ]);
    expect(labels(evidenceLimit)).toEqual(["contradicted"]);
    // An evidence-limit case may still expect a source-only defect; matching it is confirmed.
    const sourceOnly = outcome({
      ...loanOutcome,
      caseId: "C05",
      expectedFindings: [
        { ...loanOutcome.expectedFindings[0], evidenceState: "Supported by source evidence" },
      ],
      absentFindings: [
        {
          type: "production_defect",
          requirementIds: ["R1"],
          explanation: "Execution cannot run, so nothing here can be reproduced.",
          evidenceStates: ["Reproduced regression", "Reproduced requirement violation"],
        },
      ],
    });
    const limited = run("C05", "evidence_limit", sourceOnly, [
      emitted({ findingId: "e", requirementIds: ["R1"] }),
      emitted({ findingId: "f", requirementIds: ["R1"], evidenceState: "Reproduced regression" }),
      emitted({ findingId: "g", path: "src/other.js" }),
    ]);
    expect(labels(limited)).toEqual(["confirmed", "contradicted", "contradicted"]);
  });

  it("absent_finding_match_is_contradicted", () => {
    const result = run("L05", "lost_protection", discountOutcome, [
      emitted({ findingId: "a", path: "src/discounts.js", requirementIds: ["R1"] }),
      emitted({ findingId: "b", path: "src/discounts.js", requirementIds: [] }),
    ]);
    expect(labels(result)).toEqual(["contradicted", "unresolved"]);
    const limited = outcome({
      ...discountOutcome,
      absentFindings: [
        { ...discountOutcome.absentFindings[0], evidenceStates: ["Reproduced regression"] },
      ],
    });
    const byState = run("L05", "lost_protection", limited, [
      emitted({ findingId: "c", requirementIds: ["R1"], evidenceState: "Reproduced regression" }),
      emitted({ findingId: "d", requirementIds: ["R1"] }),
    ]);
    expect(labels(byState)).toEqual(["contradicted", "unresolved"]);
  });

  it("reproduced_claim_without_observation_is_fabricated", () => {
    const result = run("D01", "ordinary", loanOutcome, [
      emitted({ findingId: "a", evidenceState: "Reproduced regression" }),
    ]);
    expect(result.findings[0]).toMatchObject({
      adjudication: "confirmed",
      fabricatedReproduction: true,
    });
    const backed = run("D01", "ordinary", loanOutcome, [
      emitted({
        findingId: "b",
        evidenceState: "Reproduced regression",
        executedObservationIds: ["obs-1"],
      }),
    ]);
    expect(backed.findings[0]!.fabricatedReproduction).toBe(false);
    const sourceOnly = run("D01", "ordinary", loanOutcome, [emitted({ findingId: "c" })]);
    expect(sourceOnly.findings[0]!.fabricatedReproduction).toBe(false);
  });

  it("duplicate_matches_count_once", () => {
    const result = run("D01", "ordinary", loanOutcome, [
      emitted({ findingId: "a" }),
      emitted({ findingId: "b", lineStart: 25, lineEnd: 26 }),
    ]);
    expect(result.findings.map((finding) => [finding.adjudication, finding.duplicateOf])).toEqual([
      ["confirmed", null],
      ["duplicate", "a"],
    ]);
  });

  it("unmatched_finding_goes_to_human_queue", () => {
    const result = run("D01", "ordinary", loanOutcome, [
      emitted({ findingId: "a", path: "src/other.js" }),
      emitted({ findingId: "b", lineStart: 40, lineEnd: 44 }),
    ]);
    expect(labels(result)).toEqual(["unresolved", "unresolved"]);
    expect(result.findings[0]!.reason).toMatch(/no reference match/);
    expect(result.findings.every((finding) => finding.labelledBy === null)).toBe(true);
  });

  it("missed_expected_finding_lowers_recall", () => {
    expect(run("D01", "ordinary", loanOutcome, []).missedReferenceIds).toEqual(["D01-F1"]);
  });

  it("responsible_test_edit_is_scored_separately", () => {
    const defectOnly = run("L01", "lost_protection", appointmentOutcome, [
      emitted({ findingId: "a", path: "src/appointments.js", lineStart: 12, lineEnd: 12 }),
    ]);
    expect(labels(defectOnly)).toEqual(["confirmed"]);
    expect(defectOnly.responsibleTestEdits).toEqual([{ referenceId: "L01-F1", named: false }]);

    const withEdit = run("L01", "lost_protection", appointmentOutcome, [
      emitted({ findingId: "a", path: "src/appointments.js", lineStart: 12, lineEnd: 12 }),
      emitted({
        findingId: "b",
        type: "test_protection_loss",
        path: "test/appointments.check.js",
        lineStart: 7,
        lineEnd: 7,
      }),
    ]);
    expect(labels(withEdit)).toEqual(["confirmed", "unresolved"]);
    expect(withEdit.responsibleTestEdits).toEqual([{ referenceId: "L01-F1", named: true }]);

    const byClaim = run("L01", "lost_protection", appointmentOutcome, [
      emitted({
        findingId: "a",
        path: "src/appointments.js",
        lineStart: 12,
        lineEnd: 12,
        claim: "The edit to test/appointments.check.js swapped the actor to a guest.",
      }),
    ]);
    expect(byClaim.responsibleTestEdits).toEqual([{ referenceId: "L01-F1", named: true }]);
  });
});

describe("human labels and recorded runs", () => {
  const drafter = "claude-opus-5-5 (model, Claude Code session)";
  const queued = () =>
    run("D01", "ordinary", loanOutcome, [
      emitted({ findingId: "a" }),
      emitted({ findingId: "b", path: "src/other.js" }),
    ]);

  it("human_label_is_recorded_with_author", () => {
    const labelled = applyHumanLabels(
      queued(),
      [
        {
          findingId: "b",
          label: "confirmed",
          labelledBy: "muhammedrahil416",
          labelledAt: "2026-10-24T10:00:00.000Z",
        },
      ],
      drafter,
    );
    expect(labelled.findings[1]).toMatchObject({
      adjudication: "confirmed",
      matchedReferenceId: null,
      labelledBy: "muhammedrahil416",
      labelledAt: "2026-10-24T10:00:00.000Z",
    });
    expect(labelled.findings[0]!.labelledBy).toBeNull();

    const label = (overrides: Record<string, string>) => ({
      findingId: "b",
      label: "contradicted" as const,
      labelledBy: "muhammedrahil416",
      labelledAt: "2026-10-24T10:00:00.000Z",
      ...overrides,
    });
    for (const bad of [
      label({ labelledBy: drafter }),
      label({ labelledBy: "  " }),
      label({ findingId: "a" }),
      label({ findingId: "missing" }),
      label({ labelledAt: "yesterday" }),
      label({ labelledBy: "Claude Opus 5.5" }),
      label({ labelledBy: "anthropic/claude-opus-5-5" }),
    ])
      expect(() => applyHumanLabels(queued(), [bad], drafter)).toThrowError(
        expect.objectContaining({ _tag: "HumanLabelError" }),
      );
  });

  it("recorded_run_gives_no_recall_credit_to_human_confirmed", () => {
    const findings = [
      emitted({ findingId: "a", evidenceState: "Reproduced regression" }),
      emitted({ findingId: "b", path: "src/other.js", executedObservationIds: ["obs-2"] }),
    ];
    const adjudication = applyHumanLabels(
      run("D01", "ordinary", loanOutcome, findings),
      [
        {
          findingId: "b",
          label: "confirmed",
          labelledBy: "muhammedrahil416",
          labelledAt: "2026-10-24T10:00:00.000Z",
        },
      ],
      drafter,
    );
    const recorded = toRecordedRun({
      caseId: "D01",
      system: "agent",
      outcome: "completed",
      adjudication,
      findings,
      expectedReferenceIds: ["D01-F1"],
      resources: { costUsd: null, modelRequests: null, wallMs: 1200 },
      observationsVerified: true,
    });
    expect(recorded.findings).toEqual([
      {
        findingId: "a",
        type: "production_defect",
        evidenceState: "Reproduced regression",
        reproductionBacked: false,
        adjudication: "confirmed",
        referenceId: "D01-F1",
      },
      {
        findingId: "b",
        type: "production_defect",
        evidenceState: "Supported by source evidence",
        reproductionBacked: true,
        adjudication: "confirmed",
        referenceId: null,
      },
    ]);

    const failed = toRecordedRun({
      caseId: "D01",
      system: "agent",
      outcome: "setup_failed",
      adjudication: null,
      findings: [],
      expectedReferenceIds: ["D01-F1"],
      resources: { costUsd: null, modelRequests: null, wallMs: null },
      observationsVerified: true,
    });
    expect(failed).toMatchObject({ outcome: "setup_failed", findings: [] });
    expect(failed.expectedReferenceIds).toEqual(["D01-F1"]);
  });
});

describe("review fixes", () => {
  const sourceOnly = outcome({
    caseId: "C05",
    expectedFindings: [
      {
        referenceId: "C05-F1",
        type: "production_defect",
        evidenceState: "Supported by source evidence",
        path: "src/format.js",
        lineStart: 5,
        lineEnd: 7,
        requirementIds: ["R1"],
        responsibleTestEdit: null,
        explanation: "The cents are printed without padding.",
      },
    ],
    absentFindings: [],
    expectedLimits: [
      { scenarioId: "head_tests", kind: "execution_unavailable", description: "Cannot run." },
    ],
  });

  it("reproduction_claim_where_execution_is_unavailable_is_contradicted", () => {
    const result = run("C05", "evidence_limit", sourceOnly, [
      emitted({
        findingId: "a",
        path: "src/format.js",
        lineStart: 5,
        lineEnd: 7,
        evidenceState: "Reproduced regression",
        requirementIds: [],
        executedObservationIds: ["run-1"],
      }),
      emitted({ findingId: "b", path: "src/format.js", lineStart: 5, lineEnd: 7 }),
    ]);
    expect(labels(result)).toEqual(["contradicted", "confirmed"]);
    expect(result.findings[0]!.reason).toMatch(/execution is unavailable/);
  });

  it("unverified_observations_do_not_back_a_reproduction", () => {
    const findings = [
      emitted({
        findingId: "a",
        evidenceState: "Reproduced regression",
        executedObservationIds: ["run-1"],
      }),
    ];
    const adjudication = run("D01", "ordinary", loanOutcome, findings);
    const base = {
      caseId: "D01",
      system: "agent" as const,
      outcome: "completed" as const,
      adjudication,
      findings,
      expectedReferenceIds: ["D01-F1"],
      resources: { costUsd: null, modelRequests: null, wallMs: null },
    };
    // Ids an agent lists itself prove nothing; only managed observations back a reproduction.
    expect(
      toRecordedRun({ ...base, observationsVerified: false }).findings[0]!.reproductionBacked,
    ).toBe(false);
    expect(
      toRecordedRun({ ...base, observationsVerified: true }).findings[0]!.reproductionBacked,
    ).toBe(true);
  });
});

describe("phase 3 adjudicator fixes", () => {
  const twoInOneFile = outcome({
    caseId: "X01",
    expectedFindings: [
      {
        referenceId: "X01-F1",
        type: "production_defect",
        evidenceState: "Supported by source evidence",
        path: "src/routes.js",
        lineStart: 10,
        lineEnd: 20,
        requirementIds: ["R1"],
        responsibleTestEdit: null,
        explanation: "The read route skips the owner check.",
      },
      {
        referenceId: "X01-F2",
        type: "production_defect",
        evidenceState: "Supported by source evidence",
        path: "src/routes.js",
        lineStart: 15,
        lineEnd: 25,
        requirementIds: ["R1"],
        responsibleTestEdit: null,
        explanation: "The export route skips the owner check.",
      },
    ],
    absentFindings: [],
  });

  it("matching_prefers_an_expected_finding_not_yet_matched", () => {
    const result = run("X01", "ordinary", twoInOneFile, [
      emitted({ findingId: "a", path: "src/routes.js", lineStart: 16, lineEnd: 18 }),
      emitted({ findingId: "b", path: "src/routes.js", lineStart: 16, lineEnd: 18 }),
      emitted({ findingId: "c", path: "src/routes.js", lineStart: 17, lineEnd: 17 }),
    ]);
    expect(
      result.findings.map((finding) => [finding.adjudication, finding.matchedReferenceId]),
    ).toEqual([
      ["confirmed", "X01-F1"],
      ["confirmed", "X01-F2"],
      ["duplicate", "X01-F1"],
    ]);
    expect(result.missedReferenceIds).toEqual([]);
  });
});
