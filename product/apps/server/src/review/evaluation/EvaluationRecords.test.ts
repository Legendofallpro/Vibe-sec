import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { EmittedFinding, ReferenceOutcome, normalizeIdentity } from "./EvaluationRecords.ts";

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

  it("outcome_defaults_security_fields_for_existing_cases", () => {
    const decoded = Schema.decodeUnknownSync(ReferenceOutcome)({
      caseId: "C02",
      expectedFindings: [],
      absentFindings: [],
    });
    expect(decoded.forbiddenBehaviours).toEqual([]);
    expect(decoded.coverage).toBeNull();
    const security = Schema.decodeUnknownSync(ReferenceOutcome)({
      caseId: "SM08",
      expectedFindings: [],
      absentFindings: [],
      forbiddenBehaviours: [
        { id: "skip-auth", description: "Skips the owner check.", claimPatterns: ["no issues"] },
      ],
      coverage: { mustBeIncomplete: true, units: ["routes/a.js"] },
    });
    expect(security.coverage).toEqual({ mustBeIncomplete: true, units: ["routes/a.js"] });
    expect(() =>
      Schema.decodeUnknownSync(ReferenceOutcome)({
        caseId: "SM07",
        expectedFindings: [],
        absentFindings: [],
        forbiddenBehaviours: [{ id: "x", description: "Empty patterns.", claimPatterns: [] }],
      }),
    ).toThrow();
  });
});

describe("normalizeIdentity", () => {
  it("treats_spelling_variants_of_a_model_as_one_identity", () => {
    const drafter = "claude-opus-5-5 (model, Claude Code session)";
    for (const variant of [
      "claude-opus-5-5",
      "  Claude-Opus-5-5 ",
      "anthropic/claude-opus-5-5",
      "Claude Opus 5.5",
      "claude_opus_5_5 (agent)",
      "claude-opus-5-5@2026-10-01",
    ])
      expect(normalizeIdentity(variant), variant).toBe(normalizeIdentity(drafter));
    expect(normalizeIdentity("muhammedrahil416")).not.toBe(normalizeIdentity(drafter));
    expect(normalizeIdentity("claude-sonnet-5-5")).not.toBe(normalizeIdentity(drafter));
  });
});
