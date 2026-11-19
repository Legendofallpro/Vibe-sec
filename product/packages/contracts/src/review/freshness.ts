import { Schema } from "effect";
import { FindingDecision, FindingId, ObservationId, ReviewId, SnapshotId } from "./contracts.ts";
import { ProtectionAssessment } from "./specialist.ts";

export const FindingApplicability = Schema.Literals(["current", "historical", "unknown"]);
export type FindingApplicability = typeof FindingApplicability.Type;
export const FindingRevision = Schema.Struct({
  reviewId: ReviewId,
  snapshotId: SnapshotId,
  decision: FindingDecision,
  observationIds: Schema.Array(ObservationId),
  reason: Schema.NullOr(Schema.String),
});
export type FindingRevision = typeof FindingRevision.Type;
/** Exact runtime and command recorded with the check that produced a reproduced finding. */
export const ReproducingTestRuntime = Schema.Struct({
  command: Schema.NullOr(Schema.Array(Schema.String)),
  nodeVersion: Schema.NullOr(Schema.String),
  vitestVersion: Schema.NullOr(Schema.String),
  imageId: Schema.NullOr(Schema.String),
  architecture: Schema.NullOr(Schema.String),
});
export type ReproducingTestRuntime = typeof ReproducingTestRuntime.Type;
export const ReproducingTestOutcome = Schema.Struct({
  observationId: ObservationId,
  snapshotId: SnapshotId,
  testName: Schema.String,
  status: Schema.Literals(["passed", "failed"]),
  exitCode: Schema.NullOr(Schema.Int),
  failureMessages: Schema.Array(Schema.String),
});
export type ReproducingTestOutcome = typeof ReproducingTestOutcome.Type;
/**
 * The recorded check a reproduced decision cites: the same test source run on the changed and
 * base snapshots. Missing or withheld pieces stay visible in `missing`; they are never filled in
 * from model prose or a new execution.
 */
export const ReproducingTest = Schema.Struct({
  testPath: Schema.NullOr(Schema.String),
  testSource: Schema.NullOr(Schema.String),
  runtime: Schema.NullOr(ReproducingTestRuntime),
  onChange: Schema.NullOr(ReproducingTestOutcome),
  onBase: Schema.NullOr(ReproducingTestOutcome),
  missing: Schema.Array(Schema.String),
});
export type ReproducingTest = typeof ReproducingTest.Type;
/**
 * A recorded decision as returned by a review's detailed findings read. Reproduced decisions also
 * carry the recorded test; older servers omit it.
 */
export const ReviewFinding = Schema.Struct({
  ...FindingDecision.fields,
  reproducingTest: Schema.optionalKey(ReproducingTest),
});
export type ReviewFinding = typeof ReviewFinding.Type;
export const FindingView = Schema.Struct({
  id: FindingId,
  relatedFindingIds: Schema.Array(FindingId),
  revisions: Schema.Array(FindingRevision),
  dismissed: Schema.Boolean,
  applicability: FindingApplicability,
  currentObservationIds: Schema.Array(ObservationId),
  currentDecision: Schema.NullOr(FindingDecision),
  /** Specialist protection evidence is optional for older servers and non-specialist findings. */
  protection: Schema.optionalKey(ProtectionAssessment),
  /** Present only for reproduced decisions; older servers omit it. */
  reproducingTest: Schema.optionalKey(ReproducingTest),
});
export type FindingView = typeof FindingView.Type;
/** evidenceDigest describes normalized supporting content, excluding run/observation IDs. */
export const FindingNotification = Schema.Struct({
  applicability: FindingApplicability,
  dismissed: Schema.Boolean,
  severity: FindingDecision.fields.severity,
  evidenceState: FindingDecision.fields.evidenceState,
  evidenceDigest: Schema.NullOr(Schema.String),
});
export type FindingNotification = typeof FindingNotification.Type;
