import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { EmittedFinding, ReferenceOutcome } from "./EvaluationRecords.ts";

const emitted = {
  findingId: "f1",
  type: "production_defect",
  claim: "A different member can renew the loan.",
  path: "src/loans.js",
  lineStart: 20,
  lineEnd: 29,
  evidenceState: null,
  requirementIds: [],
  executedObservationIds: [],
};

describe("EvaluationRecords", () => {
  it("emitted_finding_rejects_reversed_lines", () => {
    expect(Schema.decodeUnknownSync(EmittedFinding)(emitted).lineEnd).toBe(29);
    expect(() =>
      Schema.decodeUnknownSync(EmittedFinding)({ ...emitted, lineStart: 9, lineEnd: 3 }),
    ).toThrow();
  });

  it("reference_outcome_defaults_expected_limits_for_phase_one_files", () => {
    const decoded = Schema.decodeUnknownSync(ReferenceOutcome)({
      caseId: "C02",
      expectedFindings: [],
      absentFindings: [
        {
          type: "production_defect",
          requirementIds: ["R1"],
          explanation: "No defect exists in this case.",
          evidenceStates: ["Reproduced regression"],
        },
      ],
    });
    expect(decoded.expectedLimits).toEqual([]);
    expect(decoded.absentFindings[0]!.evidenceStates).toEqual(["Reproduced regression"]);
  });
});
