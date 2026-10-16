import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as SchemaParser from "effect/SchemaParser";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";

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
export const RouteAssignmentWithoutFallback = Schema.Struct({
  connectionId: ConnectionId,
  model: Schema.String,
  options: JsonObject,
});
export const RouteAssignment = Schema.Struct({
  ...RouteAssignmentWithoutFallback.fields,
  fallback: Schema.NullOr(RouteAssignmentWithoutFallback),
});
export const ReviewProfile = Schema.Struct({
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
  requirementIds: Schema.Array(Schema.String),
  sourceArtifactIds: Schema.Array(ArtifactId),
});
export const CheckRequest = Schema.Struct({
  taskId: TaskId,
  snapshotId: SnapshotId,
  checkId: Schema.String,
  sourceArtifactId: ArtifactId,
  variantArtifactId: Schema.NullOr(ArtifactId),
  assertionRequirementIds: Schema.Array(Schema.String),
  profile: Schema.Literals(["vitest", "http-access"]),
  targetId: Schema.NullOr(TargetId),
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
    checkRequests: Schema.Array(CheckRequest),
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
    role: Schema.Literal("challenge"),
    findingId: FindingId,
    semanticAssessment: Schema.optionalKey(Schema.NullOr(SemanticAssessment)),
    objections: Schema.Array(
      Schema.Struct({
        claim: Schema.String,
        artifactIds: Schema.Array(ArtifactId),
        observationIds: Schema.Array(ObservationId),
      }),
    ),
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
});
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
export type CheckRequest = typeof CheckRequest.Type;
export type CheckObservation = typeof CheckObservation.Type;
export type RoleTask = typeof RoleTask.Type;
export type RoleArtifact = typeof RoleArtifact.Type;
export type RunnerResult = typeof RunnerResult.Type;
export type EvidenceState = typeof EvidenceState.Type;
export type FindingDecision = typeof FindingDecision.Type;
export type ReviewPageResult = typeof ReviewPageResult.Type;
export type SourceLock = typeof SourceLock.Type;
