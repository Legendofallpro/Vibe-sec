import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Contracts from "./contracts.ts";

describe("review wire boundaries", () => {
  it("optional_semantic_judgment_is_closed_and_cannot_supply_an_evidence_state", () => {
    const challenge = { role: "challenge", findingId: "finding", objections: [] };
    expect(Schema.decodeUnknownSync(Contracts.RoleArtifact)(challenge)).toEqual(challenge);
    const semanticAssessment = {
      interpretation: "supports_claim",
      claim: "Null is returned.",
      conditions: "Empty input",
      expected: "An array",
      explanation: "The named assertion compares the result with an empty array.",
      requirementIds: ["array"],
      sourceArtifactIds: ["source"],
      checks: [
        {
          observationId: "observation",
          resultArtifactId: "result",
          file: "/job/check.test.ts",
          name: "returns an array",
          assertion: "expect(empty()).toEqual([])",
          inputs: "Empty input",
          setup: "A fresh empty collection",
        },
      ],
    };
    expect(
      Schema.decodeUnknownSync(Contracts.RoleArtifact)({ ...challenge, semanticAssessment }),
    ).toMatchObject({ semanticAssessment: { interpretation: "supports_claim" } });
    const control = {
      ...semanticAssessment.checks[0],
      expected: "A known example satisfies the obligation",
      expectationSourceArtifactIds: ["source"],
    };
    expect(
      Schema.decodeUnknownSync(Contracts.RoleArtifact)({
        ...challenge,
        semanticAssessment: {
          ...semanticAssessment,
          controls: {
            positive: control,
            negative: { ...control, name: "known violation is detected" },
          },
        },
      }),
    ).toMatchObject({
      semanticAssessment: { controls: { positive: { expected: control.expected } } },
    });
    for (const invalid of [
      { ...semanticAssessment, evidenceState: "Reproduced regression" },
      { ...semanticAssessment, interpretation: "Reproduced regression" },
      { ...semanticAssessment, checks: [{ ...semanticAssessment.checks[0], assertion: "" }] },
    ]) {
      expect(() =>
        Schema.decodeUnknownSync(Contracts.RoleArtifact)({
          ...challenge,
          semanticAssessment: invalid,
        }),
      ).toThrow();
    }
  });
  it("optional_impact_judgment_preserves_legacy_output_and_rejects_evidence_labels", () => {
    const investigation = {
      role: "investigation",
      findingId: "finding",
      requirementIds: [],
      sourceArtifactIds: [],
      checkRequests: [],
      assumptions: [],
      conflicts: [],
    };
    expect(Schema.decodeUnknownSync(Contracts.RoleArtifact)(investigation)).toEqual(investigation);
    expect(
      Schema.decodeUnknownSync(Contracts.RoleArtifact)({
        ...investigation,
        impactAssessment: { impact: "Allows private records to be read.", severity: "high" },
      }),
    ).toMatchObject({ impactAssessment: { severity: "high" } });
    for (const impactAssessment of [
      { impact: "", severity: "high" },
      { impact: "Risk", severity: "unknown" },
      { impact: "Risk", severity: "high", evidenceState: "Reproduced regression" },
    ])
      expect(() =>
        Schema.decodeUnknownSync(Contracts.RoleArtifact)({ ...investigation, impactAssessment }),
      ).toThrow();
    expect(
      Schema.decodeUnknownSync(Contracts.FindingDecision)({
        findingId: "finding",
        type: "production_defect",
        severity: "unknown",
        evidenceState: "Inconclusive",
        requirementIds: [],
        observationIds: [],
        limitations: [],
      }).severity,
    ).toBe("unknown");
  });
  it("rejects empty identifiers and nonpositive limits", () => {
    expect(() => Schema.decodeUnknownSync(Contracts.ReviewId)("")).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(Contracts.ReviewLimits)({
        jobMs: 1,
        taskMs: 1,
        checkMs: 0,
        preparationMs: 1,
        modelRequests: 1,
        interventionsPerCandidate: 1,
      }),
    ).toThrow();
  });
  it("rejects worker observations submitted as model artifacts", () => {
    expect(() =>
      Schema.decodeUnknownSync(Contracts.RoleArtifact)({
        role: "investigation",
        findingId: "finding",
        requirementIds: [],
        sourceArtifactIds: [],
        checkRequests: [],
        assumptions: [],
        conflicts: [],
        observations: [{ outcome: "completed" }],
      }),
    ).toThrow();
  });
  it("rejects unknown evidence states", () => {
    expect(() =>
      Schema.decodeUnknownSync(Contracts.FindingDecision)({
        findingId: "finding",
        type: "production_defect",
        severity: "high",
        evidenceState: "executed",
        requirementIds: [],
        observationIds: [],
        limitations: [],
      }),
    ).toThrow();
  });
  it("public snapshots omit backend roots", () => {
    const result = Schema.decodeUnknownSync(Contracts.PublicSourceSnapshot)({
      id: "snapshot",
      repositoryId: "repo",
      baseCommit: "base",
      headCommit: null,
      files: [],
      requirementsDigest: "requirements",
      configDigest: "config",
      root: "/private/backend",
    });
    expect(result).not.toHaveProperty("root");
  });
});
