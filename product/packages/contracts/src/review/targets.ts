import * as Schema from "effect/Schema";
import { JsonObject, SnapshotId, TargetId, ObservationId } from "./contracts.ts";
const name = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));
export const TargetPath = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.isPattern(/^\/(?!\/)[A-Za-z0-9_./~-]*$/),
  Schema.makeFilter((path) => !path.split("/").some((part) => part === "." || part === "..")),
);
export const AccessRule = Schema.Struct({
  actorId: name,
  resourceId: name,
  method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: TargetPath,
  expectedStatus: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })),
  /** Exact UTF-8 body equality; null asserts status only. */
  bodyCondition: Schema.NullOr(Schema.String.check(Schema.isMaxLength(65536))),
});
export type AccessRule = typeof AccessRule.Type;
export const TargetProfile = Schema.Struct({
  id: name,
  startCommandId: name,
  readinessPath: TargetPath,
  resetCommandId: name,
  accountRefs: Schema.Array(name),
  rules: Schema.Array(AccessRule),
});
export type TargetProfile = typeof TargetProfile.Type;
/** Backend only. Never include this object in a public review response. */
export const TargetInstance = Schema.Struct({
  id: TargetId,
  snapshotId: SnapshotId,
  buildDigest: digest,
  configDigest: digest,
  seedDigest: digest,
  endpoint: Schema.String,
  resetStatus: Schema.Literals(["ok", "failed", "unknown"]),
  buildStatus: Schema.Literals(["match", "mismatch", "unknown"]),
});
export type TargetInstance = typeof TargetInstance.Type;
export const AccessRuleExchange = Schema.Struct({
  rule: AccessRule,
  status: Schema.Int,
  body: Schema.String,
  passed: Schema.Boolean,
  requestHeaders: Schema.Record(Schema.String, Schema.String),
});
export const AccessRuleObservation = Schema.Struct({
  id: ObservationId,
  targetId: TargetId,
  snapshotId: SnapshotId,
  buildDigest: digest,
  configDigest: digest,
  seedDigest: digest,
  origin: Schema.Literal("managed"),
  startedAt: Schema.Number,
  finishedAt: Schema.Number,
  environment: Schema.NullOr(JsonObject),
  commandIds: Schema.Array(Schema.String),
  outcome: Schema.Literals(["completed", "setup_failed", "cancelled", "timeout"]),
  resetStatus: TargetInstance.fields.resetStatus,
  buildStatus: TargetInstance.fields.buildStatus,
  activeReproductionAccepted: Schema.Boolean,
  reviewState: Schema.Literals(["complete", "partial"]),
  exchanges: Schema.Array(AccessRuleExchange),
  limitations: Schema.Array(Schema.String),
});
export type AccessRuleObservation = typeof AccessRuleObservation.Type;
