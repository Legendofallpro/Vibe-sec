import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as F from "./freshness.ts";
import * as C from "./contracts.ts";

const decodeView = Schema.decodeUnknownSync(F.FindingView);
const decodeNotification = Schema.decodeUnknownSync(F.FindingNotification);
const decodeCandidate = Schema.decodeUnknownSync(C.Candidate);

it("finding views retain revision provenance and dismissal independently", () => {
  const decision = {
    findingId: "candidate-1",
    type: "production_defect",
    severity: "high",
    evidenceState: "Supported by source evidence",
    requirementIds: [],
    observationIds: ["observation-1"],
    limitations: [],
  };
  const revision = {
    reviewId: "review-1",
    snapshotId: "snapshot-1",
    decision,
    observationIds: ["observation-1"],
    reason: "Restored after a mistaken disproof",
  };
  const view = {
    id: "finding-1",
    relatedFindingIds: ["finding-2"],
    revisions: [revision],
    dismissed: true,
    applicability: "historical",
    currentObservationIds: [],
    currentDecision: null,
  };
  expect(decodeView(view)).toEqual(view);
  expect(() => decodeView({ ...view, applicability: "resolved" })).toThrow();
});
it("notification contracts accept only known evidence states", () => {
  const notification = {
    applicability: "current",
    dismissed: false,
    severity: "high",
    evidenceState: "Reproduced regression",
    evidenceDigest: "normalized-content",
  };
  expect(decodeNotification(notification)).toEqual(notification);
  expect(() => decodeNotification({ ...notification, evidenceState: "Resolved" })).toThrow();
});
it("semantic location is optional for older candidates and must be nonempty when recorded", () => {
  const candidate = {
    id: "candidate-1",
    type: "production_defect",
    claim: "Claim",
    conditions: "Conditions",
    expected: "Expectation",
    path: "src.ts",
    line: 1,
    requirementIds: [],
    sourceArtifactIds: [],
  };
  expect(decodeCandidate(candidate)).toEqual(candidate);
  expect(decodeCandidate({ ...candidate, semanticLocation: "parse/input" }).semanticLocation).toBe(
    "parse/input",
  );
  expect(() => decodeCandidate({ ...candidate, semanticLocation: "" })).toThrow();
});
