import { DateTime, Effect, Option, Schema, SchemaParser, SchemaTransformation } from "effect";
import * as Review from "./contracts.ts";
import * as Configuration from "./configuration.ts";

const isT3ProviderReviewModel = Schema.is(Review.T3ProviderReviewModel);
const sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  Schema.makeFilter((value) => {
    const parsed = DateTime.make(value);
    return Option.isSome(parsed) && DateTime.formatIso(parsed.value) === value;
  }),
);
const distinct = Schema.makeFilter<ReadonlyArray<unknown>>(
  (values) => new Set(values).size === values.length,
);

/** Backend-only identity of the exact saved selection, never a credential or runtime probe. */
const capabilityKeyShape = Schema.Struct({
  connectionId: Review.ConnectionId.check(
    Schema.makeFilter(Schema.is(Configuration.ReviewConfigurationId)),
  ),
  configurationIdentity: Configuration.ReviewConfigurationId,
  protocol: Schema.Literals(["responses", "messages", "chat-completions", "native"]),
  dialect: Configuration.ReviewConfigurationId,
  endpointDigest: Schema.NullOr(sha256),
  optionsDigest: sha256,
  routingDigest: Schema.NullOr(sha256),
  adapterVersion: Configuration.ReviewConfigurationId,
  runtimePolicyDigest: Schema.NullOr(sha256),
  mode: Configuration.ReviewConfigurationId,
  model: Configuration.SavedReviewRoute.fields.model,
  role: Review.ReviewRole,
}).check(
  Schema.makeFilter(
    (value) =>
      (value.dialect !== "t3-provider-v1" && value.adapterVersion !== "t3-review-bridge-v1") ||
      (value.protocol === "native" &&
        value.dialect === "t3-provider-v1" &&
        value.adapterVersion === "t3-review-bridge-v1" &&
        value.mode === "native-trusted-host-v1" &&
        value.endpointDigest === null &&
        value.routingDigest === null &&
        value.runtimePolicyDigest !== null &&
        isT3ProviderReviewModel(value.model)),
  ),
);
export const CapabilityKey = Schema.Unknown.pipe(
  Schema.decodeTo(
    capabilityKeyShape,
    SchemaTransformation.transformEffect<typeof capabilityKeyShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(capabilityKeyShape, { onExcessProperty: "error" }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type CapabilityKey = typeof CapabilityKey.Type;
export const CapabilityName = Schema.Literals([
  "four-review-tools-v1",
  "local-schema-validation-v1",
  "registered-evidence-validation-v1",
  "bounded-local-task-v1",
  "per-http-request-accounting-v1",
  "native-dispatch-accounting-v1",
]);
export type CapabilityName = typeof CapabilityName.Type;
export const CapabilityLimitation = Schema.Literals([
  "live-support-unverified",
  "remote-stop-unknown",
  "provider-retention-unknown",
  "billing-unknown",
  "native-runtime-unverified",
  "native-internal-requests-unknown",
  "native-runtime-disabled",
  "capability-evidence-incomplete",
]);
export type CapabilityLimitation = typeof CapabilityLimitation.Type;
const names = Schema.Array(CapabilityName).check(Schema.isMaxLength(16), distinct);
const limitations = Schema.Array(CapabilityLimitation).check(Schema.isMaxLength(16), distinct);
const capabilityRecordShape = Schema.Struct({
  id: Configuration.ReviewConfigurationId,
  key: CapabilityKey,
  recordedAt: timestamp,
  source: Schema.Literals(["documentation", "synthetic", "live"]),
  outcome: Schema.Literals(["declared", "passed", "failed", "unsupported"]),
  advertised: names,
  observed: names,
  limitations,
  evidenceArtifactIds: Schema.Array(Review.ArtifactId).check(Schema.isMaxLength(128), distinct),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.source !== "documentation" ||
        (value.outcome === "declared" &&
          value.observed.length === 0 &&
          value.evidenceArtifactIds.length === 0)) &&
      (value.source !== "live" ||
        (value.outcome !== "declared" &&
          (value.outcome !== "passed" || value.evidenceArtifactIds.length > 0))) &&
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= 65536,
  ),
);
export const CapabilityRecord = Schema.Unknown.pipe(
  Schema.decodeTo(
    capabilityRecordShape,
    SchemaTransformation.transformEffect<typeof capabilityRecordShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(capabilityRecordShape, {
        onExcessProperty: "error",
      }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type CapabilityRecord = typeof CapabilityRecord.Type;
const publicInspectionShape = Schema.Struct({
  keyDigest: sha256,
  status: Schema.Literals(["unverified", "validated", "unsupported", "failed"]),
  advertised: names,
  observed: names,
  checkedAt: Schema.NullOr(timestamp),
  recordIds: Schema.Array(Configuration.ReviewConfigurationId).check(
    Schema.isMaxLength(512),
    distinct,
  ),
  limitations,
  records: Schema.Array(
    Schema.Struct({
      id: Configuration.ReviewConfigurationId,
      source: capabilityRecordShape.fields.source,
      outcome: capabilityRecordShape.fields.outcome,
      recordedAt: timestamp,
    }),
  ).check(Schema.isMaxLength(512)),
});
export const PublicCapabilityInspection = Schema.Unknown.pipe(
  Schema.decodeTo(
    publicInspectionShape,
    SchemaTransformation.transformEffect<typeof publicInspectionShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(publicInspectionShape, {
        onExcessProperty: "error",
      }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type PublicCapabilityInspection = typeof PublicCapabilityInspection.Type;
const inspectionQueryShape = Schema.Struct({
  model: Configuration.SavedReviewRoute.fields.model,
  role: Review.ReviewRole,
});
export const CapabilityInspectionQuery = Schema.Unknown.pipe(
  Schema.decodeTo(
    inspectionQueryShape,
    SchemaTransformation.transformEffect<typeof inspectionQueryShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(inspectionQueryShape, { onExcessProperty: "error" }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type CapabilityInspectionQuery = typeof CapabilityInspectionQuery.Type;

const attemptBindingShape = Schema.Struct({
  attemptId: Configuration.ReviewConfigurationId,
  taskId: Review.TaskId.check(Schema.makeFilter(Schema.is(Configuration.ReviewConfigurationId))),
  reviewId: Review.ReviewId.check(
    Schema.makeFilter(Schema.is(Configuration.ReviewConfigurationId)),
  ),
  requestDigest: sha256,
  key: CapabilityKey,
  keyDigest: sha256,
  recordedAt: timestamp,
  inspection: PublicCapabilityInspection,
}).check(
  Schema.makeFilter(
    (value) =>
      value.keyDigest === value.inspection.keyDigest &&
      value.inspection.recordIds.length === value.inspection.records.length &&
      value.inspection.recordIds.every((id, index) => id === value.inspection.records[index]?.id) &&
      new TextEncoder().encode(JSON.stringify(value)).byteLength <= 1048576,
  ),
);
/** Immutable backend history. Public reports select only the safe inspection and capture time. */
export const AttemptCapabilityBinding = Schema.Unknown.pipe(
  Schema.decodeTo(
    attemptBindingShape,
    SchemaTransformation.transformEffect<typeof attemptBindingShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(attemptBindingShape, { onExcessProperty: "error" }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type AttemptCapabilityBinding = typeof AttemptCapabilityBinding.Type;
