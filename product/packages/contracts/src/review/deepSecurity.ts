import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ObservationId, ReviewId, SnapshotId, TargetId } from "./contracts.ts";

const bounded = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));
const sha256Digest = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/));

export const DeepSecurityAttemptId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]*$/),
).pipe(Schema.brand("DeepSecurityAttemptId"));
export type DeepSecurityAttemptId = typeof DeepSecurityAttemptId.Type;

export const DEEP_SECURITY_MARKER_PREFIX = "vibesec-attempt:";
export const deepSecurityMarker = (attemptId: DeepSecurityAttemptId) =>
  `${DEEP_SECURITY_MARKER_PREFIX}${attemptId}`;

const DEEP_SECURITY_MAX_DEADLINE_MS = 15 * 60 * 1000;
const DEEP_SECURITY_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

const TargetUrl = Schema.String.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^https?:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?\/?$/),
);

/** What the engine asks the deep security worker to explore. It carries no credentials. */
export const DeepSecurityRequest = Schema.Struct({
  attemptId: DeepSecurityAttemptId,
  marker: bounded(160),
  reviewId: ReviewId,
  snapshotId: SnapshotId,
  targetId: TargetId,
  scope: Schema.Struct({
    kind: Schema.Literal("authorization"),
    targetUrl: TargetUrl,
    actorIds: Schema.Array(bounded(64)).check(Schema.isMinLength(2), Schema.isMaxLength(8)),
    question: bounded(2048),
  }),
  budgets: Schema.Struct({
    deadlineMs: PositiveInt.check(Schema.isLessThanOrEqualTo(DEEP_SECURITY_MAX_DEADLINE_MS)),
    outputBytes: PositiveInt.check(Schema.isLessThanOrEqualTo(DEEP_SECURITY_MAX_OUTPUT_BYTES)),
    // Calls made inside the external service are not observable, so the budget says so.
    modelRequests: Schema.Struct({ mode: Schema.Literal("unknown-internal") }),
  }),
}).check(Schema.makeFilter((request) => request.marker === deepSecurityMarker(request.attemptId)));
export type DeepSecurityRequest = typeof DeepSecurityRequest.Type;

export const DeepSecurityAttemptPhase = Schema.Literals([
  "planned",
  "creating",
  "running",
  "stopping",
  "finished",
  "uncertain",
  "quarantined",
]);
export type DeepSecurityAttemptPhase = typeof DeepSecurityAttemptPhase.Type;

/**
 * What the GUI may say about one attempt. It is derived from the attempt's own phase and the
 * source review's cancellation; it never raises or lowers the source review's state.
 */
export const DeepSecurityAttemptState = Schema.Literals([
  "waiting",
  "uncertain start",
  "running",
  "partial",
  "cancelled",
  "unresolved cleanup",
  "completed",
]);
export type DeepSecurityAttemptState = typeof DeepSecurityAttemptState.Type;

/** A recorded attempt that is not yet confirmed complete keeps the review partial. */
export const deepSecurityStageIncomplete = (state: DeepSecurityAttemptState) =>
  state !== "completed";

export const deepSecurityAttemptState = (input: {
  readonly phase: DeepSecurityAttemptPhase;
  readonly capacityReleased: boolean;
  /** True when no external flow identity exists yet, so a start may or may not have happened. */
  readonly startUncertain: boolean;
  readonly reviewCancelled: boolean;
}): DeepSecurityAttemptState => {
  if (input.phase === "finished") return input.capacityReleased ? "completed" : "partial";
  if (input.phase === "quarantined") return "unresolved cleanup";
  if (input.reviewCancelled) return "cancelled";
  if (input.phase === "planned") return "waiting";
  if (input.phase === "creating") return "uncertain start";
  if (input.phase === "running") return "running";
  if (input.phase === "uncertain") return input.startUncertain ? "uncertain start" : "partial";
  return "partial";
};

export const DeepSecurityAvailability = Schema.Literals(["disabled", "unavailable", "ready"]);
export type DeepSecurityAvailability = typeof DeepSecurityAvailability.Type;

/**
 * Why the optional deep security worker cannot be selected. The server derives these from its
 * own qualification, identity and settings state; clients never invent or complete the list.
 */
export const DeepSecurityRequirementCode = Schema.Literals([
  "settings-unavailable",
  "endpoint-missing",
  "endpoint-invalid",
  "credential-missing",
  "credential-unavailable",
  "model-route-missing",
  "image-unpinned",
  "image-invalid",
  "runtime-unqualified",
  "network-confinement-unproven",
  "cleanup-unproven",
]);
export type DeepSecurityRequirementCode = typeof DeepSecurityRequirementCode.Type;

/** A stable code and short owner-facing text. It carries no endpoint, path or credential. */
export const DeepSecurityRequirement = Schema.Struct({
  code: DeepSecurityRequirementCode,
  message: bounded(200),
});
export type DeepSecurityRequirement = typeof DeepSecurityRequirement.Type;

/** Why an attempt was kept back instead of contacting the service. It carries no endpoint. */
export const DeepSecurityAttemptReason = Schema.Literals([
  "service-identity-missing",
  "service-identity-changed",
  "target-identity-missing",
  "target-identity-changed",
]);
export type DeepSecurityAttemptReason = typeof DeepSecurityAttemptReason.Type;

export const DeepSecurityAttemptStatus = Schema.Struct({
  attemptId: DeepSecurityAttemptId,
  phase: DeepSecurityAttemptPhase,
  /** The external service's own identifier. Null until a create is proven. */
  flowRef: Schema.NullOr(bounded(128)),
  /** True only after a read-back confirmed the attempt is terminal. */
  capacityReleased: Schema.Boolean,
  /** Set when the attempt was quarantined without contacting the service. */
  reason: Schema.optionalKey(DeepSecurityAttemptReason),
}).check(Schema.makeFilter((status) => !status.capacityReleased || status.phase === "finished"));
export type DeepSecurityAttemptStatus = typeof DeepSecurityAttemptStatus.Type;

export const DeepSecurityLimitation = Schema.Literals([
  "AGENT_AUTHORED",
  "TRUNCATED",
  "SECRET_MASKED",
  "UNSTRUCTURED_CLAIM",
  "TARGET_MISMATCH",
  "RESET_FAILED",
  "RESET_UNKNOWN",
  "BUILD_MISMATCH",
  "BUILD_UNKNOWN",
  "NOT_TERMINAL",
  "QUIET_RUN_NOT_CLEAN",
  "USAGE_UNKNOWN",
  "REPLAY_REQUIRED",
]);
export type DeepSecurityLimitation = typeof DeepSecurityLimitation.Type;

export const DeepSecurityMethod = Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** A candidate to investigate. It is never a finding and has no evidence state. */
export const DeepSecurityLead = Schema.Struct({
  kind: Schema.Literal("deep-security-lead"),
  claim: bounded(1024),
  endpoint: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(512),
    Schema.isPattern(/^\/[^\s?#]*$/),
    Schema.makeFilter((path) => !path.split("/").includes("..")),
  ),
  method: DeepSecurityMethod,
  actor: Schema.NullOr(bounded(64)),
  excerptDigest: sha256Digest,
  status: Schema.Literal("unverified"),
});
export type DeepSecurityLead = typeof DeepSecurityLead.Type;

/** Agent prose and terminal output stay separate, so a trace can never be read as a finding. */
export const DeepSecurityObservationKind = Schema.Literals([
  "report",
  "tool-trace",
  "terminal-log",
]);
export type DeepSecurityObservationKind = typeof DeepSecurityObservationKind.Type;

/** Which pinned upstream page a row came from. */
export const DeepSecurityUpstreamRowKind = Schema.Literals(["task", "termlog"]);
export type DeepSecurityUpstreamRowKind = typeof DeepSecurityUpstreamRowKind.Type;

const OBSERVATION_TEXT_MAX_BYTES = 1024 * 1024;
const observationText = Schema.String.check(
  Schema.makeFilter(
    (value) => new TextEncoder().encode(value).length <= OBSERVATION_TEXT_MAX_BYTES,
  ),
);

/**
 * Sealed, bounded output from the external service. It is context, not proof. Every record names
 * its attempt, upstream row and capture origin, and carries only the already-masked text.
 */
export const DeepSecurityObservation = Schema.Struct({
  id: ObservationId,
  attemptId: DeepSecurityAttemptId,
  snapshotId: SnapshotId,
  targetId: TargetId,
  /** The pinned flow the row was read from. */
  flowId: PositiveInt,
  rowKind: DeepSecurityUpstreamRowKind,
  /** Null only when a bounded read was cut before the row could be decoded. */
  rowId: Schema.NullOr(PositiveInt),
  captureOrigin: Schema.Literal("pentagi-api"),
  /** The digest of the service profile the attempt was admitted against. */
  serviceIdentity: sha256Digest,
  /** The snapshot/target reference bound to the attempt. */
  targetIdentity: bounded(256),
  origin: Schema.Literal("external"),
  kind: DeepSecurityObservationKind,
  contentDigest: sha256Digest,
  bytes: NonNegativeInt,
  truncated: Schema.Boolean,
  sealed: Schema.Literal(true),
  /** The masked text the digest addresses. */
  text: observationText,
  limitations: Schema.Array(DeepSecurityLimitation).check(Schema.isMaxLength(16)),
}).check(
  Schema.makeFilter(
    (observation) =>
      (!observation.truncated || observation.limitations.includes("TRUNCATED")) &&
      observation.bytes === new TextEncoder().encode(observation.text).length,
  ),
);
export type DeepSecurityObservation = typeof DeepSecurityObservation.Type;

/** Why a collected row was not retained. A withheld row is never rewritten into another location. */
export const DeepSecurityObservationOmissionReason = Schema.Literals([
  "foreign-flow",
  "foreign-service-identity",
  "unowned-attempt",
  "malformed",
  "oversized",
  "stream-limit",
  "secret-bearing-identifier",
  "secret-bearing-path",
  "empty",
]);
export type DeepSecurityObservationOmissionReason =
  typeof DeepSecurityObservationOmissionReason.Type;

/** An explicit record of a row that sealing or collection refused. It carries no row text. */
export const DeepSecurityObservationOmission = Schema.Struct({
  attemptId: DeepSecurityAttemptId,
  flowId: PositiveInt,
  rowKind: DeepSecurityUpstreamRowKind,
  rowId: Schema.NullOr(PositiveInt),
  reason: DeepSecurityObservationOmissionReason,
});
export type DeepSecurityObservationOmission = typeof DeepSecurityObservationOmission.Type;

/** Never "reproduced": that needs a managed replay this feature does not perform. */
export const DeepSecurityLeadState = Schema.Literals(["Not reproduced", "Inconclusive"]);
export type DeepSecurityLeadState = typeof DeepSecurityLeadState.Type;

/**
 * What a review job records for one collected attempt. Leads stay unverified and the state can
 * only be "Not reproduced" or "Inconclusive"; a quiet run says so instead of claiming a clean one.
 */
export const DeepSecurityHandoff = Schema.Struct({
  version: Schema.Literal(1),
  attemptId: DeepSecurityAttemptId,
  outcome: Schema.Literals(["leads", "no-leads"]),
  activeState: DeepSecurityLeadState,
  leads: Schema.Array(DeepSecurityLead).check(Schema.isMaxLength(16)),
  limitations: Schema.Array(DeepSecurityLimitation).check(Schema.isMaxLength(16)),
  observationIds: Schema.Array(ObservationId).check(Schema.isMaxLength(64)),
  artifactId: bounded(128),
}).check(
  Schema.makeFilter(
    (handoff) =>
      (handoff.outcome === "leads") === handoff.leads.length > 0 &&
      (handoff.leads.length === 0 || handoff.activeState === "Inconclusive") &&
      (handoff.outcome === "leads" || handoff.limitations.includes("QUIET_RUN_NOT_CLEAN")),
  ),
);
export type DeepSecurityHandoff = typeof DeepSecurityHandoff.Type;

/** The only place a deep security token is accepted. It is never returned. */
export const DeepSecuritySettingsEdit = Schema.Struct({
  enabled: Schema.Boolean,
  baseUrl: Schema.NullOr(bounded(512)),
  /** A string replaces the stored token, null removes it, and leaving it out keeps it. */
  token: Schema.optionalKey(Schema.NullOr(bounded(16384))),
});
export type DeepSecuritySettingsEdit = typeof DeepSecuritySettingsEdit.Type;

export const DeepSecuritySettingsStatus = Schema.Struct({
  enabled: Schema.Boolean,
  baseUrl: Schema.NullOr(Schema.String),
  /** "none" means no token is stored; "unavailable" means the credential store cannot be read. */
  credential: Schema.Literals(["none", "stored", "unavailable"]),
  /** True only for a qualified and available worker configuration. */
  ready: Schema.Boolean,
  qualificationReason: Schema.Literal("protocol-unqualified"),
  appliesOn: Schema.Literal("restart"),
  /** Every requirement the server sees as unmet. Empty only if the worker becomes qualified. */
  unmetRequirements: Schema.optionalKey(
    Schema.Array(DeepSecurityRequirement).check(Schema.isMaxLength(16)),
  ),
});
export type DeepSecuritySettingsStatus = typeof DeepSecuritySettingsStatus.Type;

export const DeepSecurityJobAttempt = Schema.Struct({
  attemptId: DeepSecurityAttemptId,
  phase: DeepSecurityAttemptPhase,
  state: DeepSecurityAttemptState,
  capacityReleased: Schema.Boolean,
  startedAt: NonNegativeInt,
});

export const DeepSecurityJobView = Schema.Struct({
  reviewId: ReviewId,
  availability: DeepSecurityAvailability,
  attempts: Schema.Array(DeepSecurityJobAttempt),
  handoffs: Schema.Array(DeepSecurityHandoff),
  /** The same server-derived list the owner settings view shows, safe for any read grant. */
  unmetRequirements: Schema.optionalKey(
    Schema.Array(DeepSecurityRequirement).check(Schema.isMaxLength(16)),
  ),
});
export type DeepSecurityJobView = typeof DeepSecurityJobView.Type;
