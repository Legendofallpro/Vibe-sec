import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as F from "./freshness.ts";
import * as S from "./specialist.ts";

const decodePatch = Schema.decodeUnknownSync(S.TestInterventionPatch);
const decodeVariant = Schema.decodeUnknownSync(S.ManagedTestVariant);
const decodeAssessment = Schema.decodeUnknownSync(S.ProtectionAssessment);
const decodeView = Schema.decodeUnknownSync(F.FindingView);
const digest = "a".repeat(64);

it("test intervention contracts keep the fixed production digest and test-only paths", () => {
  const patch = {
    version: 1,
    productionDigest: digest,
    changes: [{ path: "test/app.test.ts", text: "expect(cancel()).toBe(true);" }],
  };
  expect(decodePatch(patch)).toEqual(patch);
  expect(decodeVariant({ ...patch, snapshotId: "snapshot-1" })).toEqual({
    ...patch,
    snapshotId: "snapshot-1",
  });
  expect(() => decodePatch({ ...patch, productionDigest: "not-a-digest" })).toThrow();
  expect(() => decodePatch({ ...patch, changes: [] })).toThrow();
});

it("finding views carry an optional specialist assessment", () => {
  const protection = {
    kind: "protection_only",
    scenario: "The consolidated test no longer checks the exact threshold.",
    requirementIds: ["R1"],
    observationIds: ["observation-1"],
    interventionArtifactIds: ["test-intervention-1"],
    limitations: ["One small observed comparison is not a minimality proof."],
  };
  expect(decodeAssessment(protection)).toEqual(protection);
  const view = {
    id: "finding-1",
    relatedFindingIds: [],
    revisions: [],
    dismissed: false,
    applicability: "current",
    currentObservationIds: [],
    currentDecision: null,
    protection,
  };
  expect(decodeView(view)).toEqual(view);
  expect(() => decodeAssessment({ ...protection, kind: "regression" })).toThrow();
});
