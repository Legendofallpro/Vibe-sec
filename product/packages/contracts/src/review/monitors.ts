import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { MonitorId, ProfileId, RequirementRef, ReviewId, SnapshotId } from "./contracts.ts";

export const MonitorState = Schema.Literals(["enabled", "paused"]);
export type MonitorState = typeof MonitorState.Type;

export const MonitorReason = Schema.Literals(["files", "requirements", "advisories", "base"]);
export type MonitorReason = typeof MonitorReason.Type;

export const MonitorWorkState = Schema.Literals([
  "pending",
  "running",
  "completed",
  "cancelled",
  "superseded",
  "interrupted",
  "failed",
]);
export type MonitorWorkState = typeof MonitorWorkState.Type;

export const MonitorWorkId = TrimmedNonEmptyString.pipe(Schema.brand("MonitorWorkId"));
export type MonitorWorkId = typeof MonitorWorkId.Type;

/** Only registered repository settings, never request paths or provider credentials. */
export const MonitorConfig = Schema.Struct({
  repositoryId: TrimmedNonEmptyString,
  baseRef: TrimmedNonEmptyString,
  profileId: ProfileId,
  profileVersion: PositiveInt,
  requirements: Schema.Array(RequirementRef),
  exclusions: Schema.Array(Schema.String),
});
export type MonitorConfig = typeof MonitorConfig.Type;

export const MonitorRecord = Schema.Struct({
  ...MonitorConfig.fields,
  id: MonitorId,
  state: MonitorState,
  lastSnapshotId: Schema.NullOr(SnapshotId),
});
export type MonitorRecord = typeof MonitorRecord.Type;

/** The snapshot comparison that authorized a bounded unit of automatic work. */
export const MonitorSelection = Schema.Struct({
  paths: Schema.Array(Schema.String).check(Schema.isMaxLength(256)),
  reasons: Schema.Array(Schema.String).check(Schema.isMaxLength(32)),
  runDiscovery: Schema.Boolean,
});
export type MonitorSelection = typeof MonitorSelection.Type;

export const MonitorPendingWork = Schema.Struct({
  id: MonitorWorkId,
  monitorId: MonitorId,
  reason: MonitorReason,
  state: MonitorWorkState,
  baseRef: Schema.String,
  snapshotId: Schema.NullOr(SnapshotId),
  reviewId: Schema.NullOr(ReviewId),
  selection: MonitorSelection,
  attempts: NonNegativeInt,
  createdAt: Schema.String,
});
export type MonitorPendingWork = typeof MonitorPendingWork.Type;
