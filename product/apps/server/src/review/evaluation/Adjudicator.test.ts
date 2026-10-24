import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { adjudicate } from "./Adjudicator.ts";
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
