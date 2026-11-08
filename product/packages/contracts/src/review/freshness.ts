import { Schema } from "effect";
import { FindingDecision, FindingId, ObservationId, ReviewId, SnapshotId } from "./contracts.ts";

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
export const FindingView = Schema.Struct({
  id: FindingId,
  relatedFindingIds: Schema.Array(FindingId),
  revisions: Schema.Array(FindingRevision),
  dismissed: Schema.Boolean,
  applicability: FindingApplicability,
  currentObservationIds: Schema.Array(ObservationId),
  currentDecision: Schema.NullOr(FindingDecision),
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
