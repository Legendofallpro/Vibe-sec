import { Effect, Schema, SchemaParser, SchemaTransformation } from "effect";
import * as Review from "./contracts.ts";
import { AuthSessionId, NonNegativeInt, PositiveInt, ProjectId } from "../baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "../providerInstance.ts";

/** Opaque local identities never select a pathname or a wildcard grant. */
export const ReviewConfigurationId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$/),
);
const t3ProviderConnectionShape = Schema.Struct({
  id: Review.ConnectionId.check(Schema.makeFilter(Schema.is(ReviewConfigurationId))),
  identity: ReviewConfigurationId,
  label: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
    Schema.isPattern(/^[^\r\n\0/\\]+$/),
  ),
  kind: Schema.Literal("t3-provider"),
  nativeContract: Review.NativeContract,
  providerInstanceId: ProviderInstanceId,
  bindingIdentity: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  reviewProfileId: ReviewConfigurationId,
  bridgeVersion: Schema.Literal("t3-review-bridge-v1"),
});
/** Owner intent selects an existing instance; the server resolves its private binding. */
export const T3ProviderReviewConnectionCommand = Schema.Struct({
  kind: t3ProviderConnectionShape.fields.kind,
  nativeContract: t3ProviderConnectionShape.fields.nativeContract,
  providerInstanceId: t3ProviderConnectionShape.fields.providerInstanceId,
  reviewProfileId: t3ProviderConnectionShape.fields.reviewProfileId,
  label: t3ProviderConnectionShape.fields.label,
});
/** Backend immutable selection. Saving it does not qualify a runtime. */
export const T3ProviderConnectionConfiguration = Schema.Unknown.pipe(
  Schema.decodeTo(
    t3ProviderConnectionShape,
    SchemaTransformation.transformEffect<typeof t3ProviderConnectionShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(t3ProviderConnectionShape, {
        onExcessProperty: "error",
      }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type T3ProviderConnectionConfiguration = typeof T3ProviderConnectionConfiguration.Type;
export const ReviewDocumentPath = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.makeFilter(
    (value) =>
      value.length > 0 &&
      !/[\\:\0]/.test(value) &&
      value
        .split("/")
        .every(
          (part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git",
        ),
  ),
);
const exactModel = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.makeFilter((value) => value.trim() === value && !/[\r\n\0]/.test(value)),
);
const route = Schema.Struct({
  connectionId: ReviewConfigurationId.pipe(Schema.brand("ConnectionId")),
  model: exactModel,
  options: Review.JsonObject.check(Schema.makeFilter((value) => Object.keys(value).length === 0)),
  nativeContract: Schema.optionalKey(Review.NativeContract),
});
export const SavedReviewRoute = Schema.Struct({ ...route.fields, fallback: Schema.NullOr(route) });
const bounded = (maximum: number) => PositiveInt.check(Schema.isLessThanOrEqualTo(maximum));
export const SavedReviewLimits = Schema.Struct({
  jobMs: bounded(1200000),
  taskMs: bounded(420000),
  checkMs: bounded(60000),
  preparationMs: bounded(300000),
  modelRequests: bounded(24),
  interventionsPerCandidate: bounded(8),
});
export const SavedReviewProfile = Schema.Struct({
  automaticTestProtection: Review.ReviewProfile.fields.automaticTestProtection,
  securityMethod: Review.ReviewProfile.fields.securityMethod,
  id: ReviewConfigurationId.pipe(Schema.brand("ProfileId")),
  version: PositiveInt,
  routes: Schema.Struct({
    discovery: SavedReviewRoute,
    investigation: SavedReviewRoute,
    challenge: SavedReviewRoute,
    reporting: SavedReviewRoute,
  }),
  limits: SavedReviewLimits,
});
export type SavedReviewProfile = typeof SavedReviewProfile.Type;
export const ReviewProfileEdit = Schema.Struct({
  automaticTestProtection: Review.ReviewProfile.fields.automaticTestProtection,
  securityMethod: Review.ReviewProfile.fields.securityMethod,
  id: SavedReviewProfile.fields.id,
  expectedVersion: NonNegativeInt,
  routes: SavedReviewProfile.fields.routes,
  limits: SavedReviewLimits,
  executionId: ReviewConfigurationId,
});
export type ReviewProfileEdit = typeof ReviewProfileEdit.Type;
export const ReviewCaptureSettings = Schema.Struct({
  settlingMs: Schema.Literal(750),
  maximumCoalescingMs: Schema.Literal(5000),
  retries: Schema.Literal(3),
});
export type ReviewCaptureSettings = typeof ReviewCaptureSettings.Type;
/** Original bounded capture facts remain readable; only ReviewCaptureSettings may select new capture. */
export const RetainedReviewCaptureSettings = Schema.Struct({
  settlingMs: bounded(750),
  maximumCoalescingMs: bounded(5000),
  retries: bounded(3),
});
export type RetainedReviewCaptureSettings = typeof RetainedReviewCaptureSettings.Type;
export const ReviewRepositoryRegistration = Schema.Struct({
  projectId: ProjectId,
  untrackedPaths: Schema.Array(ReviewDocumentPath).check(Schema.isMaxLength(1024)),
  capture: ReviewCaptureSettings,
});
export type ReviewRepositoryRegistration = typeof ReviewRepositoryRegistration.Type;
export const ReviewSourceEdit = Schema.Struct({
  repositoryId: ReviewConfigurationId,
  sourceId: ReviewConfigurationId,
  expectedVersion: NonNegativeInt,
  path: ReviewDocumentPath,
});
export type ReviewSourceEdit = typeof ReviewSourceEdit.Type;
export const ReviewOperation = Schema.Literals(["create", "read", "cancel", "evidence"]);
export type ReviewOperation = typeof ReviewOperation.Type;
export const ReviewGrant = Schema.Struct({
  repositoryId: ReviewConfigurationId,
  operations: Schema.Array(ReviewOperation).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
});
export type ReviewGrant = typeof ReviewGrant.Type;
export const ReviewGrants = Schema.Array(ReviewGrant).check(Schema.isMaxLength(128));
export const ReviewTokenInput = Schema.Struct({
  label: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(128),
    Schema.isPattern(/^[^\r\n\0/\\]+$/),
  ),
  ttlMs: bounded(2678400000),
  grants: ReviewGrants,
});
export type ReviewTokenInput = typeof ReviewTokenInput.Type;
export const ReviewAvailability = Schema.Struct({
  status: Schema.Literals(["configured", "limited", "retired"]),
  code: ReviewConfigurationId,
  message: Schema.String,
});
export type ReviewAvailability = typeof ReviewAvailability.Type;
/** Owner-requested service routing, distinct from any reported serving provider. */
export const OpenRouterRouting = Schema.Union([
  Schema.Struct({ selection: Schema.Literal("router-selected") }),
  Schema.Struct({
    selection: Schema.Literal("only"),
    providerSlug: Schema.String.check(
      Schema.isMaxLength(256),
      Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_./-]*$/),
      Schema.makeFilter((value) =>
        value.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
      ),
    ),
  }),
]);
export type OpenRouterRouting = typeof OpenRouterRouting.Type;
const publicNativeConnection = Schema.Union([
  Schema.Struct({ contract: Schema.Literal("fixed-policy-v1") }),
  Schema.Struct({
    contract: Review.NativeContract,
    providerInstanceId: ProviderInstanceId,
    reviewProfileId: Schema.optionalKey(ReviewConfigurationId),
    configuration: ReviewAvailability,
    credential: Schema.Struct({
      mechanism: Schema.Literal("native"),
      status: Schema.Literal("unknown"),
    }),
    compatibility: Schema.Array(Review.NativeCompatibilitySummary),
  }),
]);
export const PublicReviewConnection = Schema.Struct({
  id: SavedReviewRoute.fields.connectionId,
  kind: Schema.Literals([
    "t3-provider",
    "claude-native",
    "openai-responses",
    "anthropic-messages",
    "chat-completions",
  ]),
  dialect: Schema.optionalKey(
    Schema.Literals(["openai-strict", "deepseek-nonthinking-json-v1", "openrouter-strict-v1"]),
  ),
  routing: Schema.optionalKey(OpenRouterRouting),
  label: ReviewTokenInput.fields.label,
  retired: Schema.Boolean,
  availability: ReviewAvailability,
  native: Schema.optionalKey(publicNativeConnection),
});
export type PublicReviewConnection = typeof PublicReviewConnection.Type;
/** Read-only original references; retirement never makes them selectable again. */
export const PublicRetainedReviewConnection = Schema.Struct({
  id: PublicReviewConnection.fields.id,
  kind: PublicReviewConnection.fields.kind,
  dialect: PublicReviewConnection.fields.dialect,
  routing: Schema.optionalKey(OpenRouterRouting),
});
export type PublicRetainedReviewConnection = typeof PublicRetainedReviewConnection.Type;
export const PublicReviewRepository = Schema.Struct({
  id: ReviewConfigurationId,
  projectId: ProjectId,
  version: PositiveInt,
  untrackedPaths: ReviewRepositoryRegistration.fields.untrackedPaths,
  capture: RetainedReviewCaptureSettings,
  retired: Schema.Boolean,
  availability: ReviewAvailability,
});
export type PublicReviewRepository = typeof PublicReviewRepository.Type;
export const PublicReviewProfile = Schema.Struct({
  profile: SavedReviewProfile,
  executionId: ReviewConfigurationId,
  retired: Schema.Boolean,
});
export const PublicReviewSource = Schema.Struct({
  repositoryId: ReviewConfigurationId,
  sourceId: ReviewConfigurationId,
  version: PositiveInt,
  path: ReviewDocumentPath,
  retired: Schema.Boolean,
});
export const PublicReviewSettings = Schema.Struct({
  connections: Schema.Array(PublicReviewConnection),
  retainedConnections: Schema.optionalKey(Schema.Array(PublicRetainedReviewConnection)),
  repositories: Schema.Array(PublicReviewRepository),
  profiles: Schema.Array(PublicReviewProfile),
  sources: Schema.Array(PublicReviewSource),
  storage: ReviewAvailability,
  execution: Schema.Array(
    Schema.Struct({
      id: ReviewConfigurationId,
      retired: Schema.Boolean,
      availability: ReviewAvailability,
    }),
  ),
  nativeInstances: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        providerInstanceId: ProviderInstanceId,
        driver: ProviderDriverKind,
        availability: ReviewAvailability,
      }),
    ),
  ),
});
export type PublicReviewSettings = typeof PublicReviewSettings.Type;
/** Token plaintext is returned only by issuance and is never persisted in review configuration. */
export const IssuedReviewToken = Schema.Struct({
  sessionId: AuthSessionId,
  token: Schema.String,
  expiresAt: Schema.String,
});
export type IssuedReviewToken = typeof IssuedReviewToken.Type;
