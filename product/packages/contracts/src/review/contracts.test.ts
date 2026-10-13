import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Contracts from "./contracts.ts";

describe("review wire boundaries", () => {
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
