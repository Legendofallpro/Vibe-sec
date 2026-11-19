import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as SchemaParser from "effect/SchemaParser";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "../providerInstance.ts";

export const JsonObject = Schema.JsonObject;
export type JsonObject = typeof JsonObject.Type;
export const ReviewId = TrimmedNonEmptyString.pipe(Schema.brand("ReviewId"));
export type ReviewId = typeof ReviewId.Type;
export const TaskId = TrimmedNonEmptyString.pipe(Schema.brand("TaskId"));
export type TaskId = typeof TaskId.Type;
export const SnapshotId = TrimmedNonEmptyString.pipe(Schema.brand("SnapshotId"));
export type SnapshotId = typeof SnapshotId.Type;
export const FindingId = TrimmedNonEmptyString.pipe(Schema.brand("FindingId"));
export type FindingId = typeof FindingId.Type;
export const ObservationId = TrimmedNonEmptyString.pipe(Schema.brand("ObservationId"));
export type ObservationId = typeof ObservationId.Type;
export const ArtifactId = TrimmedNonEmptyString.pipe(Schema.brand("ArtifactId"));
export type ArtifactId = typeof ArtifactId.Type;
export const ConnectionId = TrimmedNonEmptyString.pipe(Schema.brand("ConnectionId"));
export type ConnectionId = typeof ConnectionId.Type;
export const ProfileId = TrimmedNonEmptyString.pipe(Schema.brand("ProfileId"));
export type ProfileId = typeof ProfileId.Type;
export const MonitorId = TrimmedNonEmptyString.pipe(Schema.brand("MonitorId"));
export type MonitorId = typeof MonitorId.Type;
export const TargetId = TrimmedNonEmptyString.pipe(Schema.brand("TargetId"));
export type TargetId = typeof TargetId.Type;

export const ReviewRole = Schema.Literals(["discovery", "investigation", "challenge", "reporting"]);
export const ReviewMode = Schema.Literals(["automatic", "detailed"]);
export const ReviewState = Schema.Literals([
  "queued",
  "running",
  "cancelling",
  "completed",
  "partial",
  "cancelled",
  "failed",
  "interrupted",
]);
/** A partial review is either complete work with disclosed coverage gaps or unfinished work. */
export const PartialReasonKind = Schema.Literals(["coverage_gaps_only", "work_incomplete"]);
export type PartialReasonKind = typeof PartialReasonKind.Type;
export const PartialReason = Schema.Struct({
  kind: PartialReasonKind,
  /** Recorded limitation codes behind the summary, in first-recorded order. */
  codes: Schema.Array(Schema.String),
});
export type PartialReason = typeof PartialReason.Type;
export const partialReasonText = (reason: PartialReason): string =>
  reason.kind === "coverage_gaps_only"
    ? "Partial: all review steps finished; coverage gaps disclosed below."
    : `Partial: some review work did not finish${reason.codes.length ? ` (codes: ${reason.codes.join(", ")})` : ""}.`;
export const ReviewInput = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("committed"),
    baseRef: Schema.String,
    headRef: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("saved"), baseRef: Schema.String }),
]);
export const RequirementRef = Schema.Struct({
  id: Schema.String,
  source: Schema.String,
  revision: Schema.String,
  digest: Schema.String,
  text: Schema.String,
});
export const ReviewLimits = Schema.Struct({
  jobMs: PositiveInt,
  taskMs: PositiveInt,
  checkMs: PositiveInt,
  preparationMs: PositiveInt,
  modelRequests: PositiveInt,
  interventionsPerCandidate: PositiveInt,
});
export const NativeContract = Schema.Literal("native-trusted-host-v1");
export const NativeSafeIdentifier = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/),
).pipe(Schema.brand("NativeSafeIdentifier"));
export type NativeSafeIdentifier = typeof NativeSafeIdentifier.Type;
const isNativeSafeIdentifier = Schema.is(NativeSafeIdentifier);
export const NativeRuntimeVersion = Schema.String.check(
  Schema.isPattern(/^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}$/),
).pipe(Schema.brand("NativeRuntimeVersion"));
export type NativeRuntimeVersion = typeof NativeRuntimeVersion.Type;
const nativeDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const nativeTimestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  Schema.makeFilter((value) => {
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
  }),
);
export const NativeLimitationCode = Schema.Literals([
  "TRUSTED_HOST_POLICY",
  "CLI_HOST_ACCESS",
  "NATIVE_INTERNAL_REQUESTS_UNKNOWN",
  "NATIVE_COST_UNKNOWN",
  "DESCENDANT_STOP_UNKNOWN",
  "REMOTE_STOP_UNKNOWN",
]);
export type NativeLimitationCode = typeof NativeLimitationCode.Type;
/** Preserve OpenRouter's literal :free suffix; valid route syntax does not imply qualification. */
export const T3ProviderReviewModel = Schema.String.check(
  Schema.isPattern(
    /^(?:[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*|openrouter\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*:free)$/,
  ),
  Schema.makeFilter((value) => new TextEncoder().encode(value).byteLength <= 512),
);
export const T3ProviderRuntimeVersion = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,255}$/),
);
const providerReviewIdentifier = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$/),
);
const providerReviewTokenCount = Schema.NullOr(
  NonNegativeInt.check(Schema.makeFilter(Number.isSafeInteger)),
);
const t3ProviderExecutionFactsShape = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  contract: NativeContract,
  taskId: TaskId.check(Schema.makeFilter(Schema.is(providerReviewIdentifier))),
  attemptId: providerReviewIdentifier,
  connectionId: ConnectionId.check(Schema.makeFilter(Schema.is(providerReviewIdentifier))),
  connectionIdentity: providerReviewIdentifier,
  providerInstanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  bindingIdentity: nativeDigest,
  reviewProfileId: providerReviewIdentifier,
  bridgeVersion: Schema.Literal("t3-review-bridge-v1"),
  actualModel: Schema.Union([T3ProviderReviewModel, Schema.Literal("unknown")]),
  observedRuntimeVersion: Schema.NullOr(T3ProviderRuntimeVersion),
  qualificationEvidenceId: Schema.NullOr(providerReviewIdentifier),
  dispatchCount: Schema.Literals([0, 1]),
  reservationSequence: Schema.NullOr(PositiveInt),
  initialization: Schema.Literals(["not-observed", "accepted", "unsupported"]),
  terminal: Schema.Literals(["not-observed", "completed", "failed", "cancelled", "unknown"]),
  internalRequests: Schema.Literal("unknown"),
  cost: Schema.Literal("unknown"),
  inputTokens: providerReviewTokenCount,
  outputTokens: providerReviewTokenCount,
  ownedSession: Schema.Literals(["stopped", "unknown"]),
  pendingOwnedWork: Schema.Literals(["none", "unknown"]),
  remoteStop: Schema.Literal("unknown"),
  descendants: Schema.Literal("unknown"),
  toolAdmission: Schema.Literals(["closed", "unknown"]),
  toolsDrained: Schema.Literals(["drained", "unknown"]),
  limitations: Schema.Array(NativeLimitationCode).check(Schema.isMaxLength(6)),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.dispatchCount === 0
        ? value.reservationSequence === null
        : value.reservationSequence !== null) &&
      (value.initialization !== "accepted" ||
        (value.dispatchCount === 1 &&
          value.actualModel !== "unknown" &&
          value.observedRuntimeVersion !== null &&
          value.qualificationEvidenceId !== null)),
  ),
);
/** T3 observations never borrow historical Claude executable or process measurements. */
export const T3ProviderExecutionFacts = Schema.Unknown.pipe(
  Schema.decodeTo(
    t3ProviderExecutionFactsShape,
    SchemaTransformation.transformEffect<typeof t3ProviderExecutionFactsShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(t3ProviderExecutionFactsShape, {
        onExcessProperty: "error",
      }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type T3ProviderExecutionFacts = typeof T3ProviderExecutionFacts.Type;
const nativeExecutionFactsShape = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  contract: NativeContract,
  inventoryContract: Schema.Literal("review-four-operational-v1"),
  launchBuilderVersion: Schema.Literal("review-native-trusted-host-launch-v1"),
  taskId: TaskId.check(Schema.makeFilter(isNativeSafeIdentifier)),
  attemptId: NativeSafeIdentifier,
  connectionIdentity: NativeSafeIdentifier,
  providerInstanceId: ProviderInstanceId,
  providerBindingIdentity: NativeSafeIdentifier,
  descriptorId: Schema.NullOr(NativeSafeIdentifier),
  compatibilityEvidenceId: Schema.NullOr(NativeSafeIdentifier),
  expectedRuntimeVersion: NativeRuntimeVersion,
  expectedExecutableDigest: nativeDigest,
  measuredExecutableDigest: Schema.NullOr(nativeDigest),
  observedRuntimeVersion: Schema.NullOr(NativeRuntimeVersion),
  actualModel: Schema.NullOr(Schema.Union([NativeSafeIdentifier, Schema.Literal("unknown")])),
  checkedAt: Schema.NullOr(nativeTimestamp),
  reservationSequence: Schema.NullOr(PositiveInt),
  spawn: Schema.Literals(["not-attempted", "attempted"]),
  initialization: Schema.Literals(["not-observed", "accepted", "rejected"]),
  cwdMatched: Schema.NullOr(Schema.Boolean),
  inventoryMatched: Schema.NullOr(Schema.Boolean),
  mcpSource: Schema.NullOr(Schema.Literal("dynamic")),
  terminal: Schema.Literals([
    "not-observed",
    "normal",
    "aborted",
    "refused",
    "limit",
    "api-error",
    "transport-error",
  ]),
  localStop: Schema.Literals(["not-started", "confirmed-owned-resources", "unknown"]),
  childExited: Schema.Boolean,
  endpointClosed: Schema.Boolean,
  toolsSettled: Schema.Boolean,
  streamsClosed: Schema.Boolean,
  disposalDeadlineExceeded: Schema.Boolean,
  descendantStop: Schema.Literal("unknown"),
  limitations: Schema.Array(NativeLimitationCode).check(Schema.isMaxLength(6)),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.spawn !== "attempted" || value.localStop !== "not-started") &&
      (value.localStop !== "confirmed-owned-resources" ||
        (value.childExited && value.endpointClosed && value.toolsSettled && value.streamsClosed)),
  ),
);
export const NativeExecutionFacts = Schema.Unknown.pipe(
  Schema.decodeTo(
    nativeExecutionFactsShape,
    SchemaTransformation.transformEffect<typeof nativeExecutionFactsShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(nativeExecutionFactsShape, {
        onExcessProperty: "error",
      }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type NativeExecutionFacts = typeof NativeExecutionFacts.Type;
export const NativeCompatibilitySummary = Schema.Struct({
  connectionId: ConnectionId.check(Schema.makeFilter(isNativeSafeIdentifier)),
  role: ReviewRole,
  requestedModel: Schema.Union([NativeSafeIdentifier, Schema.Literal("unknown")]),
  checkedAt: Schema.NullOr(nativeTimestamp),
  state: Schema.Literals(["unverified", "unsupported", "compatible-at-last-attempt", "failed"]),
  native: Schema.NullOr(NativeExecutionFacts),
});
export type NativeCompatibilitySummary = typeof NativeCompatibilitySummary.Type;
export const RouteAssignmentWithoutFallback = Schema.Struct({
  connectionId: ConnectionId,
  model: Schema.String,
  options: JsonObject,
  nativeContract: Schema.optionalKey(NativeContract),
});
export const RouteAssignment = Schema.Struct({
  ...RouteAssignmentWithoutFallback.fields,
  fallback: Schema.NullOr(RouteAssignmentWithoutFallback),
});
export const SecurityMethod = Schema.Literals(["current", "adapted"]);
export const ReviewProfile = Schema.Struct({
  /** Legacy profiles enable automatic test-protection investigation when this is absent. */
  automaticTestProtection: Schema.optionalKey(Schema.Boolean),
  securityMethod: SecurityMethod.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("current" as const)),
  ),
  id: ProfileId,
  version: PositiveInt,
  routes: Schema.Struct({
    discovery: RouteAssignment,
    investigation: RouteAssignment,
    challenge: RouteAssignment,
    reporting: RouteAssignment,
  }),
  limits: ReviewLimits,
});
export const CreateReviewInput = Schema.Struct({
  repositoryId: Schema.String,
  mode: ReviewMode,
  input: ReviewInput,
  profileId: ProfileId,
  profileVersion: PositiveInt,
  requirements: Schema.Array(RequirementRef),
  exclusions: Schema.Array(Schema.String),
  limits: Schema.NullOr(ReviewLimits),
  targetProfileId: Schema.NullOr(Schema.String),
  nativeContractIntent: Schema.optionalKey(NativeContract),
});
export const ReviewPrincipal = Schema.Struct({
  id: Schema.String,
  repositories: Schema.Array(Schema.String),
  scopes: Schema.Array(Schema.Literals(["create", "read", "cancel", "evidence"])),
});
export const SnapshotFile = Schema.Struct({
  path: Schema.String,
  digest: Schema.String,
  mode: NonNegativeInt,
  kind: Schema.Literals(["file", "symlink"]),
});
export const PublicSourceSnapshot = Schema.Struct({
  id: SnapshotId,
  repositoryId: Schema.String,
  baseCommit: Schema.String,
  headCommit: Schema.NullOr(Schema.String),
  files: Schema.Array(SnapshotFile),
  requirementsDigest: Schema.String,
  configDigest: Schema.String,
});
/** Backend storage only. Public snapshot responses use PublicSourceSnapshot. */
export const SourceSnapshot = Schema.Struct({
  ...PublicSourceSnapshot.fields,
  root: Schema.String,
});
export class ReviewError extends Schema.TaggedError<ReviewError>()("ReviewError", {
  code: Schema.String,
  message: Schema.String,
  field: Schema.NullOr(Schema.String),
  retry: Schema.Literals(["none", "safe", "uncertain"]),
}) {}
export const ReviewEvent = Schema.Struct({
  reviewId: ReviewId,
  sequence: PositiveInt,
  type: Schema.String,
  payload: JsonObject,
  at: Schema.String,
});
export const ReviewJob = Schema.Struct({
  id: ReviewId,
  state: ReviewState,
  /** Present only while `state` is `partial`; derived from recorded events, never stored. */
  partialReason: Schema.optionalKey(PartialReason),
  input: CreateReviewInput,
  snapshotId: SnapshotId,
  baseSnapshotId: SnapshotId,
  profile: ReviewProfile,
  cancellationReason: Schema.NullOr(Schema.String),
});
export const FindingType = Schema.Literals([
  "production_defect",
  "test_protection_loss",
  "requirement_conflict",
]);
export const Candidate = Schema.Struct({
  id: FindingId,
  type: FindingType,
  claim: Schema.String,
  conditions: Schema.String,
  expected: Schema.String,
  path: Schema.String,
  line: PositiveInt,
  /** Stable symbol or semantic anchor; absence permits related links, never an exact cross-run match. */
  semanticLocation: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isNonEmpty()))),
  requirementIds: Schema.Array(Schema.String),
  sourceArtifactIds: Schema.Array(ArtifactId),
});
/** Model-proposed checks never carry backend-derived production variants. */
export const ModelCheckRequest = Schema.Struct({
  taskId: TaskId,
  snapshotId: SnapshotId,
  checkId: Schema.String,
  sourceArtifactId: ArtifactId,
  variantArtifactId: Schema.NullOr(ArtifactId),
  assertionRequirementIds: Schema.Array(Schema.String),
  profile: Schema.Literals(["vitest", "http-access"]),
  targetId: Schema.NullOr(TargetId),
});
export const CheckRequest = Schema.Struct({
  ...ModelCheckRequest.fields,
  /** Optional backend-derived production variant; absent on legacy and model-authored checks. */
  productionVariantArtifactId: Schema.optionalKey(Schema.NullOr(ArtifactId)),
});
export const CheckObservation = Schema.Struct({
  id: ObservationId,
  request: CheckRequest,
  outcome: Schema.Literals(["completed", "setup_failed", "timeout", "cancelled", "interrupted"]),
  exitCode: Schema.NullOr(Schema.Int),
  resultArtifactId: Schema.NullOr(ArtifactId),
  environmentDigest: Schema.String,
  truncated: Schema.Boolean,
});
export const RoleTask = Schema.Struct({
  id: TaskId,
  reviewId: ReviewId,
  role: ReviewRole,
  snapshotId: SnapshotId,
  route: RouteAssignment,
  remaining: ReviewLimits,
  contextArtifactIds: Schema.Array(ArtifactId),
  /** Engine-recorded focus, echoed to the runner for role instructions. Validation reads the artifact. */
  focusedFindingIds: Schema.optionalKey(Schema.Array(FindingId).check(Schema.isMaxLength(64))),
  /** The fixed validator reason from a rejected attempt. Engine text only, never model output. */
  repairReason: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8192)),
  ),
});
const judgmentText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8192));
export const SemanticCheck = Schema.Struct({
  observationId: ObservationId,
  resultArtifactId: ArtifactId,
  file: judgmentText,
  name: judgmentText,
  assertion: judgmentText,
  inputs: judgmentText,
  setup: judgmentText,
});
export type SemanticCheck = typeof SemanticCheck.Type;
export const SemanticControl = Schema.Struct({
  ...SemanticCheck.fields,
  expected: judgmentText,
  expectationSourceArtifactIds: Schema.Array(ArtifactId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
  ),
});
export type SemanticControl = typeof SemanticControl.Type;
/** A fallible interpretation with source/case locators, never an execution or evidence-state authority. */
export const SemanticAssessment = Schema.Struct({
  interpretation: Schema.Literals(["supports_claim", "specific_disproof", "unresolved"]),
  claim: judgmentText,
  conditions: judgmentText,
  expected: judgmentText,
  explanation: judgmentText,
  requirementIds: Schema.Array(Schema.String).check(Schema.isMaxLength(64)),
  sourceArtifactIds: Schema.Array(ArtifactId).check(Schema.isMaxLength(64)),
  checks: Schema.Array(SemanticCheck).check(Schema.isMaxLength(64)),
  controls: Schema.optional(
    Schema.Struct({ positive: SemanticControl, negative: SemanticControl }),
  ),
});
export type SemanticAssessment = typeof SemanticAssessment.Type;
/** A challenge may restate the claim only within the boundary its recorded checks executed. */
export const NarrowedClaim = Schema.Struct({
  text: judgmentText,
  observationIds: Schema.Array(ObservationId).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  resolvesObjections: Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
  ),
});
export type NarrowedClaim = typeof NarrowedClaim.Type;
export const ChallengeObjection = Schema.Struct({
  claim: Schema.String,
  artifactIds: Schema.Array(ArtifactId),
  observationIds: Schema.Array(ObservationId),
  /** Scope objections are about claim wording; absent means material, which always blocks. */
  classification: Schema.optionalKey(Schema.Literals(["scope", "material"])),
});
export type ChallengeObjection = typeof ChallengeObjection.Type;
// Strict model output prevents worker evidence being accepted as extra model fields.
const roleArtifactShape = Schema.Union([
  Schema.Struct({
    role: Schema.Literal("discovery"),
    candidates: Schema.Array(Candidate),
    reviewedPaths: Schema.Array(Schema.String),
    unreviewedPaths: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    role: Schema.Literal("investigation"),
    findingId: FindingId,
    requirementIds: Schema.Array(Schema.String),
    sourceArtifactIds: Schema.Array(ArtifactId),
    checkRequests: Schema.Array(ModelCheckRequest),
    assumptions: Schema.Array(Schema.String),
    conflicts: Schema.Array(Schema.String),
    impactAssessment: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          impact: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8192)),
          severity: Schema.Literals(["critical", "high", "medium", "low", "info"]),
        }),
      ),
    ),
  }),
  Schema.Struct({
    role: Schema.Literal("investigation"),
    mode: Schema.Literal("scanner-triage"),
    candidateIds: Schema.Array(FindingId).check(Schema.isMaxLength(64)),
  }),
  Schema.Struct({
    role: Schema.Literal("challenge"),
    findingId: FindingId,
    semanticAssessment: Schema.optionalKey(Schema.NullOr(SemanticAssessment)),
    narrowedClaim: Schema.optionalKey(Schema.NullOr(NarrowedClaim)),
    objections: Schema.Array(ChallengeObjection),
  }),
  Schema.Struct({
    role: Schema.Literal("reporting"),
    narrative: Schema.String,
    findingIds: Schema.Array(FindingId),
    observationIds: Schema.Array(ObservationId),
  }),
]);
export const RoleArtifact = Schema.Unknown.pipe(
  Schema.decodeTo(
    roleArtifactShape,
    SchemaTransformation.transformEffect<typeof roleArtifactShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(roleArtifactShape, { onExcessProperty: "error" }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
const runnerResultShape = Schema.Struct({
  status: Schema.Literals(["completed", "failed", "cancelled", "uncertain"]),
  artifact: Schema.NullOr(RoleArtifact),
  actualConnectionId: ConnectionId,
  actualModel: Schema.String,
  usage: Schema.NullOr(JsonObject),
  remoteStop: Schema.Literals(["confirmed", "unknown"]),
  native: Schema.optionalKey(NativeExecutionFacts),
  providerReview: Schema.optionalKey(T3ProviderExecutionFacts),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.native === undefined ||
        (isNativeSafeIdentifier(value.actualModel) &&
          isNativeSafeIdentifier(value.actualConnectionId))) &&
      (value.native?.spawn !== "attempted" || value.remoteStop === "unknown") &&
      (value.providerReview === undefined ||
        (value.native === undefined &&
          value.remoteStop === "unknown" &&
          value.actualConnectionId === value.providerReview.connectionId &&
          value.actualModel === value.providerReview.actualModel)),
  ),
);
export const RunnerResult = Schema.Unknown.pipe(
  Schema.decodeTo(
    runnerResultShape,
    SchemaTransformation.transformEffect<typeof runnerResultShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(runnerResultShape, { onExcessProperty: "error" }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export const EvidenceState = Schema.Literals([
  "Supported by source evidence",
  "Reproduced regression",
  "Reproduced requirement violation",
  "Observed loss of test protection",
  "Contradicted",
  "Not reproduced",
  "Inconclusive",
]);
export const FindingDecision = Schema.Struct({
  findingId: FindingId,
  type: FindingType,
  severity: Schema.Literals(["critical", "high", "medium", "low", "info", "unknown"]),
  evidenceState: EvidenceState,
  requirementIds: Schema.Array(Schema.String),
  observationIds: Schema.Array(ObservationId),
  limitations: Schema.Array(Schema.String),
  /** Present only when the challenge narrowed an overstated claim to the cited executed checks. */
  narrowedClaim: Schema.optionalKey(
    Schema.Struct({
      text: judgmentText,
      observationIds: Schema.Array(ObservationId).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(64),
      ),
    }),
  ),
});
export const ReviewPageResult = Schema.Struct({
  jobs: Schema.Array(ReviewJob),
  nextCursor: Schema.NullOr(Schema.String),
});
export const SourceLock = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  importPath: Schema.Literal("product"),
  upstream: Schema.Struct({
    repository: Schema.String,
    revision: Schema.String,
    archiveSha256: Schema.String,
    baseManifestSha256: Schema.String,
  }),
});
export type ReviewRole = typeof ReviewRole.Type;
export type ReviewMode = typeof ReviewMode.Type;
export type ReviewState = typeof ReviewState.Type;
export type ReviewInput = typeof ReviewInput.Type;
export type RequirementRef = typeof RequirementRef.Type;
export type ReviewLimits = typeof ReviewLimits.Type;
export type RouteAssignmentWithoutFallback = typeof RouteAssignmentWithoutFallback.Type;
export type RouteAssignment = typeof RouteAssignment.Type;
export type ReviewProfile = typeof ReviewProfile.Type;
export type CreateReviewInput = typeof CreateReviewInput.Type;
export type ReviewPrincipal = typeof ReviewPrincipal.Type;
export type SnapshotFile = typeof SnapshotFile.Type;
export type PublicSourceSnapshot = typeof PublicSourceSnapshot.Type;
export type SourceSnapshot = typeof SourceSnapshot.Type;
export type ReviewEvent = typeof ReviewEvent.Type;
export type ReviewJob = typeof ReviewJob.Type;
export type FindingType = typeof FindingType.Type;
export type Candidate = typeof Candidate.Type;
export type ModelCheckRequest = typeof ModelCheckRequest.Type;
export type CheckRequest = typeof CheckRequest.Type;
export type CheckObservation = typeof CheckObservation.Type;
export type RoleTask = typeof RoleTask.Type;
export type RoleArtifact = typeof RoleArtifact.Type;
export type RunnerResult = typeof RunnerResult.Type;
export type EvidenceState = typeof EvidenceState.Type;
export type FindingDecision = typeof FindingDecision.Type;
export type ReviewPageResult = typeof ReviewPageResult.Type;
export type SourceLock = typeof SourceLock.Type;
