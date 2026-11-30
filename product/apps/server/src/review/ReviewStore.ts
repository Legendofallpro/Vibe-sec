import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as C from "@t3tools/contracts";
import * as Result from "./worker/VitestResult.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as CapabilityKey from "./ReviewCapabilityKey.ts";

export const ReviewReceipt = Schema.Struct({
  principalId: Schema.String,
  key: Schema.String,
  requestDigest: Schema.String,
  reviewId: C.ReviewId,
});
export type ReviewReceipt = typeof ReviewReceipt.Type;
/** Content is owned by the store; public consumers receive artifact IDs, never host paths. */
export const StoredArtifact = Schema.Struct({
  id: C.ArtifactId,
  reviewId: Schema.NullOr(C.ReviewId),
  snapshotId: C.SnapshotId,
  kind: Schema.String,
  content: C.JsonObject,
  digest: Schema.String,
});
export type StoredArtifact = typeof StoredArtifact.Type;
const decodeDiagnosticLeads = Schema.decodeUnknownEffect(
  Schema.Struct({
    observationId: C.ObservationId,
    leads: Schema.Array(C.DiagnosticLead).check(Schema.isMinLength(1)),
  }),
  { onExcessProperty: "error" },
);
const decodeDiagnosticObservation = Schema.decodeUnknownEffect(C.DiagnosticObservation, {
  onExcessProperty: "error",
});
const nativePrivatePath = Schema.String.check(
  Schema.makeFilter(
    (value) => value.startsWith("/") && !/[\r\n\0]/.test(value) && Buffer.byteLength(value) <= 4096,
  ),
);
const nativeFileNumber = Schema.Number.check(
  Schema.makeFilter(
    (value) => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER,
  ),
);
/** Engine-owned measured filesystem facts. Never copy this object into an event or public DTO. */
const nativePrivateFactsShape = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  configuredExecutable: nativePrivatePath,
  resolvedExecutable: nativePrivatePath,
  device: Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/)),
  inode: Schema.String.check(Schema.isPattern(/^[0-9]{1,20}$/)),
  sizeBytes: nativeFileNumber.check(Schema.makeFilter(Number.isSafeInteger)),
  mtimeMs: nativeFileNumber,
}).check(Schema.makeFilter((value) => Buffer.byteLength(JSON.stringify(value)) <= 16 * 1024));
export const NativePrivateFacts = Schema.Unknown.pipe(
  Schema.decodeTo(
    nativePrivateFactsShape,
    SchemaTransformation.transformEffect<typeof nativePrivateFactsShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(nativePrivateFactsShape, {
        onExcessProperty: "error",
      }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type NativePrivateFacts = typeof NativePrivateFacts.Type;
export const StoredAttempt = Schema.Struct({
  id: Schema.String.check(Schema.isNonEmpty()),
  taskId: C.TaskId,
  state: Schema.Literals(["planned", "running", "completed", "failed", "cancelled", "uncertain"]),
  requestDigest: Schema.String,
  remoteStop: Schema.Literals(["confirmed", "unknown"]),
  native: Schema.optionalKey(C.NativeExecutionFacts),
  providerReview: Schema.optionalKey(C.T3ProviderExecutionFacts),
  nativePrivate: Schema.optionalKey(NativePrivateFacts),
});
export type StoredAttempt = typeof StoredAttempt.Type;
/**
 * Closed monotonic facts reported by the trusted native transport. Only `prepared` carries the
 * bounded private filesystem projection; it is stored in the attempt body, never in an event.
 */
const isNativeIdentifier = Schema.is(C.NativeSafeIdentifier);
const nativeDigest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const nativeObservedModel = Schema.NullOr(
  Schema.Union([C.NativeSafeIdentifier, Schema.Literal("unknown")]),
);
export const NativeProgress = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("prepared"),
    descriptorId: C.NativeSafeIdentifier,
    compatibilityEvidenceId: C.NativeSafeIdentifier,
    measuredExecutableDigest: nativeDigest,
    checkedAt: Schema.String,
    private: NativePrivateFacts,
  }),
  Schema.Struct({ phase: Schema.Literal("spawn-attempted"), reservationSequence: C.PositiveInt }),
  Schema.Struct({
    phase: Schema.Literal("initialized"),
    initialization: Schema.Literals(["accepted", "rejected"]),
    observedRuntimeVersion: Schema.NullOr(C.NativeRuntimeVersion),
    actualModel: nativeObservedModel,
    cwdMatched: Schema.NullOr(Schema.Boolean),
    inventoryMatched: Schema.NullOr(Schema.Boolean),
    mcpSource: Schema.NullOr(Schema.Literal("dynamic")),
  }),
  Schema.Struct({
    phase: Schema.Literal("terminal"),
    terminal: Schema.Literals([
      "normal",
      "aborted",
      "refused",
      "limit",
      "api-error",
      "transport-error",
    ]),
    /** A later unsafe reported model only downgrades the summary to unknown; it never substitutes one. */
    reportedModelUnsafe: Schema.Boolean,
  }),
  Schema.Struct({
    phase: Schema.Literal("disposed"),
    childExited: Schema.Boolean,
    endpointClosed: Schema.Boolean,
    toolsSettled: Schema.Boolean,
    streamsClosed: Schema.Boolean,
    disposalDeadlineExceeded: Schema.Boolean,
  }),
]);
export type NativeProgress = typeof NativeProgress.Type;
const t3Qualification = Schema.Struct({
  runtimeVersion: C.T3ProviderRuntimeVersion,
  model: C.T3ProviderReviewModel,
  role: C.ReviewRole,
  profileId: C.ReviewConfigurationId,
  evidenceId: C.ReviewConfigurationId,
});
/** Server-owned facts only; a provider cannot report a bridge tool listener's admission or drain. */
export const T3ProviderProgress = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal("prepared"),
    driver: C.ProviderDriverKind,
    bindingIdentity: nativeDigest,
    reviewProfileId: C.ReviewConfigurationId,
    bridgeVersion: Schema.Literal("t3-review-bridge-v1"),
    inventoryDigest: nativeDigest,
  }),
  Schema.Struct({ phase: Schema.Literal("dispatch-reserved"), reservationSequence: C.PositiveInt }),
  Schema.Struct({
    phase: Schema.Literal("initialized"),
    policy: Schema.Literals(["accepted", "unsupported"]),
    observedRuntimeVersion: Schema.NullOr(C.T3ProviderRuntimeVersion),
    actualModel: Schema.Union([C.T3ProviderReviewModel, Schema.Literal("unknown")]),
    profileId: C.ReviewConfigurationId,
    inventoryDigest: nativeDigest,
    qualification: Schema.NullOr(t3Qualification),
  }),
  Schema.Struct({
    phase: Schema.Literal("terminal"),
    reason: Schema.Literals(["completed", "failed", "cancelled", "unknown"]),
    inputTokens: Schema.NullOr(C.NonNegativeInt.check(Schema.makeFilter(Number.isSafeInteger))),
    outputTokens: Schema.NullOr(C.NonNegativeInt.check(Schema.makeFilter(Number.isSafeInteger))),
  }),
  Schema.Struct({
    phase: Schema.Literal("closed"),
    ownedSession: Schema.Literals(["stopped", "unknown"]),
    pendingOwnedWork: Schema.Literals(["none", "unknown"]),
    remoteStop: Schema.Literal("unknown"),
    descendants: Schema.Literal("unknown"),
    toolAdmission: Schema.Literals(["closed", "unknown"]),
    toolsDrained: Schema.Literals(["drained", "unknown"]),
  }),
]);
export type T3ProviderProgress = typeof T3ProviderProgress.Type;
const t3PhaseRank = {
  prepared: 0,
  "dispatch-reserved": 1,
  initialized: 2,
  terminal: 3,
  closed: 4,
} as const;
const decodeT3Progress = Schema.decodeUnknownEffect(T3ProviderProgress, {
  onExcessProperty: "error",
});
const decodeT3Facts = Schema.decodeUnknownEffect(C.T3ProviderExecutionFacts);
const decodeNativeProgress = Schema.decodeUnknownEffect(NativeProgress, {
  onExcessProperty: "error",
});
/** The immutable producing connection facts that identify every native fact of one attempt. */
export interface NativeFactsBinding {
  readonly identity: C.NativeSafeIdentifier;
  readonly providerInstanceId: C.ProviderInstanceId;
  readonly providerBindingIdentity: C.NativeSafeIdentifier;
  readonly expectedRuntimeVersion: C.NativeRuntimeVersion;
  readonly executableDigest: string;
}
const nativeLimitations: ReadonlyArray<C.NativeLimitationCode> = [
  "TRUSTED_HOST_POLICY",
  "CLI_HOST_ACCESS",
  "NATIVE_INTERNAL_REQUESTS_UNKNOWN",
  "NATIVE_COST_UNKNOWN",
  "DESCENDANT_STOP_UNKNOWN",
  "REMOTE_STOP_UNKNOWN",
];
const nativeConflict = (message: string) =>
  new C.ReviewError({ code: "conflict", message, field: null, retry: "none" });
const parseNativeFacts = Schema.decodeUnknownEffect(C.NativeExecutionFacts);
const decodeNativeFacts = (value: unknown) =>
  parseNativeFacts(value).pipe(
    Effect.mapError(() => nativeConflict("Native facts are not a valid closed observation.")),
  );
/** Every native observation starts unobserved; null and false never mean success. */
export const initialNativeFacts = (
  binding: NativeFactsBinding,
  taskId: C.TaskId,
  attemptId: string,
) =>
  decodeNativeFacts({
    schemaVersion: 1,
    contract: "native-trusted-host-v1",
    inventoryContract: "review-four-operational-v1",
    launchBuilderVersion: "review-native-trusted-host-launch-v1",
    taskId,
    attemptId,
    connectionIdentity: binding.identity,
    providerInstanceId: binding.providerInstanceId,
    providerBindingIdentity: binding.providerBindingIdentity,
    descriptorId: null,
    compatibilityEvidenceId: null,
    expectedRuntimeVersion: binding.expectedRuntimeVersion,
    expectedExecutableDigest: binding.executableDigest,
    measuredExecutableDigest: null,
    observedRuntimeVersion: null,
    actualModel: null,
    checkedAt: null,
    reservationSequence: null,
    spawn: "not-attempted",
    initialization: "not-observed",
    cwdMatched: null,
    inventoryMatched: null,
    mcpSource: null,
    terminal: "not-observed",
    localStop: "not-started",
    childExited: false,
    endpointClosed: false,
    toolsSettled: false,
    streamsClosed: false,
    disposalDeadlineExceeded: false,
    descendantStop: "unknown",
    limitations: nativeLimitations,
  });
/** Pure transition shared by the store and the transport; ordering across calls belongs to the store. */
export const applyNativeProgress = (facts: C.NativeExecutionFacts, progress: NativeProgress) => {
  const prepared = facts.descriptorId !== null;
  const spawned = facts.spawn === "attempted";
  switch (progress.phase) {
    case "prepared":
      if (prepared) return Effect.fail(nativeConflict("Native preparation was already recorded."));
      return decodeNativeFacts({
        ...facts,
        descriptorId: progress.descriptorId,
        compatibilityEvidenceId: progress.compatibilityEvidenceId,
        measuredExecutableDigest: progress.measuredExecutableDigest,
        checkedAt: progress.checkedAt,
      });
    case "spawn-attempted":
      if (!prepared || spawned)
        return Effect.fail(nativeConflict("Native spawn intent needs one preparation."));
      return decodeNativeFacts({
        ...facts,
        spawn: "attempted",
        reservationSequence: progress.reservationSequence,
        localStop: "unknown",
      });
    case "initialized":
      if (!spawned || facts.initialization !== "not-observed")
        return Effect.fail(nativeConflict("Native initialization needs one spawned attempt."));
      if (
        progress.initialization === "accepted" &&
        (progress.observedRuntimeVersion !== facts.expectedRuntimeVersion ||
          progress.actualModel === null ||
          progress.actualModel === "unknown" ||
          progress.cwdMatched !== true ||
          progress.inventoryMatched !== true ||
          progress.mcpSource !== "dynamic")
      )
        return Effect.fail(nativeConflict("Accepted initialization lacks its required facts."));
      return decodeNativeFacts({
        ...facts,
        initialization: progress.initialization,
        observedRuntimeVersion: progress.observedRuntimeVersion,
        actualModel: progress.actualModel,
        cwdMatched: progress.cwdMatched,
        inventoryMatched: progress.inventoryMatched,
        mcpSource: progress.mcpSource,
      });
    case "terminal":
      if (
        facts.terminal !== "not-observed" ||
        !prepared ||
        (!spawned && progress.terminal !== "transport-error") ||
        (progress.terminal === "normal" && facts.initialization !== "accepted")
      )
        return Effect.fail(nativeConflict("The native terminal state is not observable here."));
      return decodeNativeFacts({
        ...facts,
        terminal: progress.terminal,
        actualModel: progress.reportedModelUnsafe ? "unknown" : facts.actualModel,
      });
    case "disposed": {
      if (!prepared) return Effect.fail(nativeConflict("Native disposal needs a preparation."));
      const confirmed =
        progress.childExited &&
        progress.endpointClosed &&
        progress.toolsSettled &&
        progress.streamsClosed;
      return decodeNativeFacts({
        ...facts,
        childExited: progress.childExited,
        endpointClosed: progress.endpointClosed,
        toolsSettled: progress.toolsSettled,
        streamsClosed: progress.streamsClosed,
        disposalDeadlineExceeded: progress.disposalDeadlineExceeded,
        localStop: !spawned ? "not-started" : confirmed ? "confirmed-owned-resources" : "unknown",
      });
    }
  }
};
const nativePhaseRank = {
  prepared: 0,
  "spawn-attempted": 1,
  initialized: 2,
  terminal: 3,
  disposed: 4,
} as const;
const publicNativeProgress = (progress: NativeProgress) => {
  if (progress.phase !== "prepared") return progress;
  const { private: _private, ...visible } = progress;
  return visible;
};
/** Only the safe selection facts of the immutable producing connection are needed here. */
const TrustedBindingRow = Schema.Struct({
  id: C.ConnectionId,
  kind: Schema.Literal("claude-native"),
  nativeContract: C.NativeContract,
  identity: C.NativeSafeIdentifier,
  providerInstanceId: C.ProviderInstanceId,
  providerBindingIdentity: C.NativeSafeIdentifier,
  executableDigest: nativeDigest,
  expectedRuntimeVersion: C.NativeRuntimeVersion,
});
export const DispatchIntent = Schema.Struct({
  reviewId: C.ReviewId,
  sequence: Schema.Int,
  state: Schema.Literals(["pending", "running", "completed", "interrupted"]),
});
export type DispatchIntent = typeof DispatchIntent.Type;
export const TaskFocus = Schema.Struct({
  version: Schema.Literal(1),
  taskId: C.TaskId,
  reviewId: C.ReviewId,
  findingIds: Schema.Array(C.FindingId).check(Schema.isMaxLength(64)),
});
export type TaskFocus = typeof TaskFocus.Type;
export interface BackendEvent {
  readonly type: string;
  readonly payload: C.JsonObject;
  readonly at: string;
  /** Information is recorded as completed; only explicit dispatch intent can be claimed. */
  readonly handler: "information" | "dispatch";
  readonly intentId?: string;
}
export interface RequestReservation {
  readonly requestCount: number;
  readonly event: C.ReviewEvent;
}
/** One accepted ceiling is shared by accounting, dispatch and public reports. */
/**
 * Diagnostic observations are reused across reviews of the same snapshot, so their retained
 * artifacts are scoped to the review; an observation-only id collided on a second review.
 */
export const diagnosticArtifactId = (
  kind: "observation" | "leads" | "coverage",
  reviewId: string,
  observationId: string,
) => `diagnostic-${kind}-${reviewId}-${observationId}`;

export const effectiveLimits = (job: Pick<C.ReviewJob, "input" | "profile">): C.ReviewLimits => {
  const limits = job.profile.limits;
  const requested = job.input.limits ?? limits;
  const jobMs = Math.min(
    limits.jobMs,
    requested.jobMs,
    job.input.mode === "automatic" ? 90000 : 1200000,
  );
  return {
    jobMs,
    taskMs: Math.min(limits.taskMs, requested.taskMs, 420000, jobMs),
    checkMs: Math.min(limits.checkMs, requested.checkMs, 60000, jobMs),
    preparationMs: Math.min(limits.preparationMs, requested.preparationMs, 300000, jobMs),
    modelRequests: Math.min(
      limits.modelRequests,
      requested.modelRequests,
      job.input.mode === "automatic" ? 6 : 24,
    ),
    interventionsPerCandidate: Math.min(
      limits.interventionsPerCandidate,
      requested.interventionsPerCandidate,
      8,
    ),
  };
};

export class ReviewStore extends Context.Service<
  ReviewStore,
  {
    /** Local persistence only; synchronous input authority is checked at the transaction decision. */
    readonly withInputRetention: <A>(
      operation: Effect.Effect<A, C.ReviewError>,
      assertActive: () => void,
    ) => Effect.Effect<A, C.ReviewError>;
    readonly accept: (
      job: C.ReviewJob,
      principalId: string,
      key: string,
      requestDigest: string,
    ) => Effect.Effect<C.ReviewJob, C.ReviewError>;
    readonly findReceipt: (
      principalId: string,
      key: string,
    ) => Effect.Effect<ReviewReceipt | null, C.ReviewError>;
    readonly append: (event: C.ReviewEvent) => Effect.Effect<boolean, C.ReviewError>;
    readonly appendNext: (
      id: C.ReviewId,
      event: BackendEvent,
    ) => Effect.Effect<C.ReviewEvent, C.ReviewError>;
    readonly reserveRequest: (
      task: C.RoleTask,
      kind:
        | "responses-request"
        | "messages-request"
        | "chat-completions-request"
        | "native-dispatch",
    ) => Effect.Effect<RequestReservation, C.ReviewError>;
    /** Empty-focus scanner completion cannot confer candidate or evidence authority. */
    readonly validateScannerTriage: (
      task: C.RoleTask,
      candidateIds: ReadonlyArray<C.FindingId>,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly registerCheckIntent: (
      task: C.RoleTask,
      request: C.CheckRequest,
    ) => Effect.Effect<C.ReviewEvent, C.ReviewError>;
    readonly get: (id: C.ReviewId) => Effect.Effect<C.ReviewJob | null, C.ReviewError>;
    /** Most recent completed review for a repository; reuse never guesses from list ordering. */
    readonly findPreviousCompletedReview: (
      repositoryId: string,
      excludeReviewId: C.ReviewId,
    ) => Effect.Effect<C.ReviewJob | null, C.ReviewError>;
    readonly updateJob: (
      id: C.ReviewId,
      changes: { readonly state?: C.ReviewState; readonly cancellationReason?: string | null },
    ) => Effect.Effect<C.ReviewJob, C.ReviewError>;
    readonly recoverInterrupted: () => Effect.Effect<void, C.ReviewError>;
    readonly putSnapshot: (snapshot: C.SourceSnapshot) => Effect.Effect<void, C.ReviewError>;
    readonly getSnapshot: (
      id: C.SnapshotId,
    ) => Effect.Effect<C.SourceSnapshot | null, C.ReviewError>;
    readonly putArtifact: (artifact: StoredArtifact) => Effect.Effect<void, C.ReviewError>;
    readonly getArtifact: (id: C.ArtifactId) => Effect.Effect<StoredArtifact | null, C.ReviewError>;
    readonly putTask: (task: C.RoleTask) => Effect.Effect<void, C.ReviewError>;
    readonly listTasks: (id: C.ReviewId) => Effect.Effect<ReadonlyArray<C.RoleTask>, C.ReviewError>;
    readonly putAttempt: (attempt: StoredAttempt) => Effect.Effect<void, C.ReviewError>;
    /** Atomically accept a standard result against current admission and original deadlines. */
    readonly completeDirectTask: (
      task: C.RoleTask,
      attemptId: string,
      output: C.RunnerResult,
    ) => Effect.Effect<"completed" | "cancelled" | "expired", C.ReviewError>;
    /** Atomically accept an owned trusted result against current admission and original deadlines. */
    readonly completeNativeTask: (
      task: C.RoleTask,
      attemptId: string,
      output: C.RunnerResult,
    ) => Effect.Effect<"completed" | "cancelled" | "expired", C.ReviewError>;
    /** Accept T3 completion only from the original monotonic provider facts and retained authority. */
    readonly completeT3ProviderTask: (
      task: C.RoleTask,
      attemptId: string,
      output: C.RunnerResult,
    ) => Effect.Effect<"completed" | "cancelled" | "expired", C.ReviewError>;
    /** Backend-only: the trusted native transport reports monotonic observed facts. */
    readonly recordNativeProgress: (
      taskId: C.TaskId,
      attemptId: string,
      fact: NativeProgress,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly recordT3ProviderProgress: (
      taskId: C.TaskId,
      attemptId: string,
      fact: T3ProviderProgress,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly listAttempts: (
      id: C.ReviewId,
    ) => Effect.Effect<ReadonlyArray<StoredAttempt>, C.ReviewError>;
    readonly listNativeCompatibility: (
      connectionIds: readonly C.ConnectionId[],
    ) => Effect.Effect<readonly C.NativeCompatibilitySummary[], C.ReviewError>;
    readonly listDispatches: (
      id: C.ReviewId,
    ) => Effect.Effect<ReadonlyArray<DispatchIntent>, C.ReviewError>;
    readonly claimDispatch: (
      id: C.ReviewId,
      sequence: number,
    ) => Effect.Effect<boolean, C.ReviewError>;
    readonly completeDispatch: (
      id: C.ReviewId,
      sequence: number,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly putCandidate: (
      id: C.ReviewId,
      candidate: C.Candidate,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly listCandidates: (
      id: C.ReviewId,
    ) => Effect.Effect<ReadonlyArray<C.Candidate>, C.ReviewError>;
    readonly putDecision: (
      id: C.ReviewId,
      decision: C.FindingDecision,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly listDecisions: (
      id: C.ReviewId,
    ) => Effect.Effect<ReadonlyArray<C.FindingDecision>, C.ReviewError>;
    readonly putObservation: (
      id: C.ReviewId,
      observation: C.CheckObservation,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly listObservations: (
      id: C.ReviewId,
    ) => Effect.Effect<ReadonlyArray<C.CheckObservation>, C.ReviewError>;
    readonly events: (id: C.ReviewId) => Effect.Effect<ReadonlyArray<C.ReviewEvent>, C.ReviewError>;
    readonly listJobs: (options?: {
      readonly repositoryIds?: ReadonlyArray<string>;
      readonly cursor?: string | null;
      readonly limit?: number;
    }) => Effect.Effect<C.ReviewPageResult, C.ReviewError>;
  }
>()("t3/review/ReviewStore") {}

const error = (code: string, message: string, field: string | null = null) =>
  new C.ReviewError({ code, message, field, retry: "none" });
const mapError = (cause: unknown) =>
  cause instanceof C.ReviewError ? cause : error("persistence", "Review persistence failed.");
// Stable object ordering makes retries independent of JSON property insertion order.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) => {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
    }
    return item;
  });
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => error("invalid", "Invalid review record.")),
  );
const parse = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  body: string,
) =>
  Effect.try({
    try: () => JSON.parse(body) as unknown,
    catch: () => error("persistence", "Invalid persisted review record."),
  }).pipe(Effect.flatMap((value) => decode(schema, value)));
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);

/** A server-owned absolute cutoff may tighten, but never extend, the original duration. */
export const taskDeadline = (
  task: C.RoleTask,
  dispatch: C.ReviewEvent,
  maximumTaskMs: number,
): number => {
  const relative = Date.parse(dispatch.at) + Math.min(task.remaining.taskMs, maximumTaskMs);
  if (!("deadline" in dispatch.payload)) return relative;
  const bound = dispatch.payload.deadline;
  return typeof bound === "number" && Number.isSafeInteger(bound) && bound > 0
    ? Math.min(relative, bound)
    : Number.NaN;
};
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // SQLite ignores this pragma inside a transaction. Configure it on acquisition.
  yield* sql`PRAGMA foreign_keys = ON`;
  const transaction = <A, E>(effect: Effect.Effect<A, E>) =>
    sql.withTransaction(effect).pipe(Effect.mapError(mapError));
  const read = Effect.fnUntraced(function* <
    S extends Schema.Top & { readonly DecodingServices: never },
  >(table: string, id: string, schema: S) {
    const rows = yield* sql<{ body: string }>`SELECT body FROM ${sql(table)} WHERE id = ${id}`;
    return rows[0] ? yield* parse(schema, rows[0].body) : null;
  });
  const immutable = Effect.fnUntraced(function* (
    table: string,
    keyColumn: string,
    id: string,
    body: string,
    insert: Effect.Effect<unknown, unknown>,
  ) {
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM ${sql(table)} WHERE ${sql(keyColumn)} = ${id}`;
    if (rows[0]) {
      if (rows[0].body !== body)
        return yield* error("conflict", "Immutable review record already exists.");
      return;
    }
    yield* insert;
  });
  const get = (id: C.ReviewId) =>
    read("review_jobs", id, C.ReviewJob).pipe(Effect.mapError(mapError));
  const findPreviousCompletedReview = Effect.fn("ReviewStore.findPreviousCompletedReview")(
    function* (repositoryId: string, excludeReviewId: C.ReviewId) {
      const rows = yield* sql<{
        body: string;
      }>`SELECT body FROM review_jobs WHERE repository_id = ${repositoryId} AND state = 'completed' AND id <> ${excludeReviewId} ORDER BY rowid DESC LIMIT 1`;
      return rows[0] ? yield* parse(C.ReviewJob, rows[0].body) : null;
    },
    Effect.mapError(mapError),
  );
  const requireJob = Effect.fnUntraced(function* (id: C.ReviewId) {
    const job = yield* get(id);
    if (!job) return yield* error("not_found", "Review does not exist.");
    return job;
  });
  const allowedSnapshot = Effect.fnUntraced(function* (job: C.ReviewJob, snapshotId: C.SnapshotId) {
    if (snapshotId !== job.snapshotId && snapshotId !== job.baseSnapshotId)
      return yield* error("ownership", "Snapshot does not belong to this review.", "snapshotId");
    const snapshot = yield* read("review_snapshots", snapshotId, C.SourceSnapshot);
    if (!snapshot || snapshot.repositoryId !== job.input.repositoryId)
      return yield* error("ownership", "Snapshot repository does not match review.", "snapshotId");
  });
  const requireArtifacts = Effect.fnUntraced(function* (
    reviewId: C.ReviewId,
    ids: ReadonlyArray<C.ArtifactId>,
    snapshotId?: C.SnapshotId,
  ) {
    for (const id of ids) {
      const artifact = yield* read("review_artifacts", id, StoredArtifact);
      if (
        !artifact ||
        (artifact.reviewId !== reviewId &&
          !(artifact.reviewId === null && artifact.kind === "source")) ||
        (snapshotId !== undefined && artifact.snapshotId !== snapshotId)
      )
        return yield* error(
          "ownership",
          "Artifact does not belong to this evidence context.",
          "artifactId",
        );
      yield* allowedSnapshot(yield* requireJob(reviewId), artifact.snapshotId);
    }
  });
  const findReceipt = Effect.fn("ReviewStore.findReceipt")(function* (
    principalId: string,
    key: string,
  ) {
    const rows = yield* sql<{
      principalId: string;
      key: string;
      requestDigest: string;
      reviewId: string;
    }>`SELECT principal_id AS principalId, idempotency_key AS key, request_digest AS requestDigest, review_id AS reviewId FROM review_receipts WHERE principal_id = ${principalId} AND idempotency_key = ${key}`;
    return rows[0] ? yield* decode(ReviewReceipt, rows[0]) : null;
  }, Effect.mapError(mapError));
  const appendRaw = Effect.fnUntraced(function* (
    input: C.ReviewEvent,
    dispatchState: "pending" | "completed" = "pending",
  ) {
    const event = yield* decode(C.ReviewEvent, input);
    yield* requireJob(event.reviewId);
    const body = canonical(event);
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${event.reviewId} AND sequence = ${event.sequence}`;
    if (rows[0]) {
      if (rows[0].body !== body)
        return yield* error(
          "conflict",
          "Event sequence already has different content.",
          "sequence",
        );
      return false;
    }
    yield* sql`INSERT INTO review_events (review_id, sequence, body) VALUES (${event.reviewId}, ${event.sequence}, ${body})`;
    yield* sql`INSERT INTO review_dispatches (review_id, sequence, state) VALUES (${event.reviewId}, ${event.sequence}, ${dispatchState})`;
    return true;
  });
  const appendNextRaw = Effect.fnUntraced(function* (id: C.ReviewId, input: BackendEvent) {
    yield* requireJob(id);
    if (
      !input.type.trim() ||
      !["information", "dispatch"].includes(input.handler) ||
      "handler" in input.payload ||
      "intentId" in input.payload ||
      (input.intentId !== undefined && !input.intentId.trim())
    )
      return yield* error("invalid", "Backend event intent is invalid.");
    const payload = {
      ...input.payload,
      handler: input.handler,
      ...(input.intentId === undefined ? {} : { intentId: input.intentId }),
    };
    if (input.intentId !== undefined) {
      const existing = yield* sql<{
        body: string;
      }>`SELECT body FROM review_events WHERE review_id = ${id} AND json_extract(body, '$.payload.intentId') = ${input.intentId}`;
      if (existing[0]) {
        const event = yield* parse(C.ReviewEvent, existing[0].body);
        if (event.type !== input.type || canonical(event.payload) !== canonical(payload))
          return yield* error("conflict", "Backend intent already has different content.");
        return event;
      }
    }
    const rows = yield* sql<{
      sequence: number;
    }>`SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence FROM review_events WHERE review_id = ${id}`;
    const event = yield* decode(C.ReviewEvent, {
      reviewId: id,
      sequence: rows[0]!.sequence,
      type: input.type,
      payload,
      at: input.at,
    });
    yield* appendRaw(event, input.handler === "dispatch" ? "pending" : "completed");
    return event;
  });
  const appendNext = Effect.fn("ReviewStore.appendNext")(appendNextRaw, transaction);
  const requireTaskDeadline = Effect.fnUntraced(function* (job: C.ReviewJob, task: C.RoleTask) {
    const limits = effectiveLimits(job);
    const accepted = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND sequence = 1`;
    const acceptedAt = accepted[0]
      ? Date.parse((yield* parse(C.ReviewEvent, accepted[0].body)).at)
      : Number.NaN;
    if (!Number.isFinite(acceptedAt) || Date.now() >= acceptedAt + limits.jobMs)
      return yield* error("TIME_LIMIT", "The accepted review deadline is exhausted.");
    const taskIntent = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'task.dispatch' AND json_extract(body, '$.payload.taskId') = ${task.id}`;
    if (taskIntent[0]) {
      const started = yield* parse(C.ReviewEvent, taskIntent[0].body);
      const deadline = taskDeadline(task, started, limits.taskMs);
      if (!Number.isFinite(deadline) || Date.now() >= deadline)
        return yield* error("TIME_LIMIT", "The registered task deadline is exhausted.");
    }
    return limits;
  });
  // Scanner leads can justify investigation dispatch, never a finding or a candidate assessment.
  const requireScannerLead = Effect.fnUntraced(function* (task: C.RoleTask) {
    const denied = () =>
      error("TASK_DENIED", "The scanner investigation has no retained lead authority.");
    const registered = yield* read("review_tasks", task.id, C.RoleTask);
    if (!registered || canonical(registered) !== canonical(task)) return yield* denied();
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${task.reviewId} AND json_extract(body, '$.type') IN ('diagnostic.leads', 'diagnostic.retained')`;
    const events = yield* Effect.forEach(rows, (row) => parse(C.ReviewEvent, row.body));
    for (const id of task.contextArtifactIds) {
      const artifact = yield* read("review_artifacts", id, StoredArtifact);
      if (artifact?.kind !== "diagnostic-leads") continue;
      if (
        artifact.reviewId !== task.reviewId ||
        artifact.snapshotId !== task.snapshotId ||
        artifact.digest !== Result.digest(Result.canonicalJson(artifact.content))
      )
        return yield* denied();
      const leads = yield* decodeDiagnosticLeads(artifact.content).pipe(Effect.mapError(denied));
      const retainedId = diagnosticArtifactId("observation", task.reviewId, leads.observationId);
      const retained = yield* read("review_artifacts", retainedId, StoredArtifact);
      if (
        !retained ||
        retained.kind !== "diagnostic-observation" ||
        retained.reviewId !== task.reviewId ||
        retained.snapshotId !== task.snapshotId ||
        retained.digest !== Result.digest(Result.canonicalJson(retained.content)) ||
        id !== diagnosticArtifactId("leads", task.reviewId, leads.observationId)
      )
        return yield* denied();
      const observation = yield* decodeDiagnosticObservation(retained.content).pipe(
        Effect.mapError(denied),
      );
      if (
        observation.id !== leads.observationId ||
        observation.request.snapshotId !== task.snapshotId ||
        !["completed", "partial"].includes(observation.outcome) ||
        canonical(leads.leads) !==
          canonical(observation.alerts.map((alert) => ({ kind: "scanner-lead", alert })))
      )
        return yield* denied();
      const leadEvent = events.find(
        (event) =>
          event.reviewId === task.reviewId &&
          event.type === "diagnostic.leads" &&
          event.payload.artifactId === id &&
          event.payload.observationId === observation.id &&
          event.payload.outcome === observation.outcome &&
          event.payload.handler === "information",
      );
      const retainedEvent = events.find(
        (event) =>
          event.reviewId === task.reviewId &&
          event.type === "diagnostic.retained" &&
          event.payload.artifactId === retainedId &&
          event.payload.tool === observation.request.tool &&
          event.payload.snapshotId === observation.request.snapshotId &&
          event.payload.configurationDigest === observation.request.configurationDigest &&
          event.payload.advisoryDigest === observation.request.advisoryDigest &&
          event.payload.handler === "information",
      );
      if (!leadEvent || !retainedEvent || leadEvent.sequence >= retainedEvent.sequence)
        return yield* denied();
      for (const alert of observation.alerts) {
        const raw = yield* read("review_artifacts", alert.rawArtifactId, StoredArtifact);
        if (
          !observation.artifactIds.includes(alert.rawArtifactId) ||
          !raw ||
          raw.kind !== "diagnostic-raw" ||
          (raw.reviewId !== null && raw.reviewId !== task.reviewId) ||
          raw.snapshotId !== task.snapshotId ||
          raw.digest !== Result.digest(Result.canonicalJson(raw.content))
        )
          return yield* denied();
      }
      return;
    }
    return yield* denied();
  });
  const requireRegisteredFocus = Effect.fnUntraced(function* (task: C.RoleTask) {
    const saved = yield* read("review_artifacts", `task-focus-${task.id}`, StoredArtifact);
    if (
      !saved ||
      saved.kind !== "task-focus" ||
      saved.reviewId !== task.reviewId ||
      saved.snapshotId !== task.snapshotId
    )
      return yield* error("TASK_DENIED", "The candidate focus is not registered for this task.");
    const focus = yield* decode(TaskFocus, saved.content);
    if (
      focus.taskId !== task.id ||
      focus.reviewId !== task.reviewId ||
      new Set(focus.findingIds).size !== focus.findingIds.length ||
      saved.digest !== Result.digest(Result.canonicalJson(focus)) ||
      (task.role === "discovery" && focus.findingIds.length !== 0) ||
      (task.role === "challenge" && focus.findingIds.length !== 1) ||
      (task.role === "investigation" && focus.findingIds.length > 1)
    )
      return yield* error("TASK_DENIED", "The role focus is not an exact registered binding.");
    if (task.role === "investigation" && focus.findingIds.length === 0)
      yield* requireScannerLead(task);
    for (const id of focus.findingIds) {
      const owners = yield* sql<{
        review_id: string;
      }>`SELECT review_id FROM review_candidates WHERE id = ${id}`;
      if (owners[0]?.review_id !== task.reviewId)
        return yield* error("ownership", "The focused candidate belongs to another review.");
    }
    return focus;
  });
  const validateScannerTriage = Effect.fnUntraced(function* (
    task: C.RoleTask,
    candidateIds: ReadonlyArray<C.FindingId>,
  ) {
    const denied = () => error("TASK_DENIED", "The scanner completion is not bound to this task.");
    if (task.role !== "investigation") return yield* denied();
    const focus = yield* requireRegisteredFocus(task);
    if (
      focus.findingIds.length !== 0 ||
      candidateIds.length > 64 ||
      new Set(candidateIds).size !== candidateIds.length
    )
      return yield* denied();
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${task.reviewId} AND json_extract(body, '$.type') = 'candidate.submitted'`;
    const events = yield* Effect.forEach(rows, (row) => parse(C.ReviewEvent, row.body));
    for (const id of candidateIds) {
      const owners = yield* sql<{
        review_id: string;
        body: string;
      }>`SELECT review_id, body FROM review_candidates WHERE id = ${id}`;
      if (owners[0]?.review_id !== task.reviewId) return yield* denied();
      const candidate = yield* parse(C.Candidate, owners[0].body);
      if (
        !events.some(
          (event) =>
            event.payload.handler === "information" &&
            event.payload.taskId === task.id &&
            event.payload.snapshotId === task.snapshotId &&
            event.payload.findingId === id &&
            event.payload.candidateDigest === Result.digest(Result.canonicalJson(candidate)),
        )
      )
        return yield* denied();
    }
  });
  const requireAssessmentFocus = Effect.fnUntraced(function* (task: C.RoleTask) {
    const focus = yield* requireRegisteredFocus(task);
    if (!["investigation", "challenge"].includes(task.role) || focus.findingIds.length !== 1)
      return yield* error("TASK_DENIED", "The task does not have an exact assessment focus.");
    return focus.findingIds[0]!;
  });
  const reserveRequest = Effect.fn("ReviewStore.reserveRequest")(function* (
    input: C.RoleTask,
    kind: "responses-request" | "messages-request" | "chat-completions-request" | "native-dispatch",
  ) {
    const task = yield* decode(C.RoleTask, input);
    const job = yield* requireJob(task.reviewId);
    const saved = yield* read("review_tasks", task.id, C.RoleTask);
    if (
      !saved ||
      canonical(saved) !== canonical(task) ||
      !["queued", "running"].includes(job.state) ||
      job.cancellationReason !== null ||
      ![
        "responses-request",
        "messages-request",
        "chat-completions-request",
        "native-dispatch",
      ].includes(kind)
    )
      return yield* error("TASK_DENIED", "The request is not an active registered task.");
    const focus = yield* requireRegisteredFocus(task);
    const limits = yield* requireTaskDeadline(job, task);
    const limit = limits.modelRequests;
    if (task.remaining.modelRequests > limit)
      return yield* error("TASK_DENIED", "The task exceeds the accepted request limit.");
    if (["investigation", "challenge"].includes(task.role) && focus.findingIds.length === 1) {
      const findingId = yield* requireAssessmentFocus(task);
      const prior = yield* sql<{
        body: string;
      }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'model.request-reserved'`;
      let candidateRequests = 0;
      for (const row of prior) {
        const event = yield* parse(C.ReviewEvent, row.body);
        const producer =
          typeof event.payload.taskId === "string"
            ? yield* read("review_tasks", event.payload.taskId, C.RoleTask)
            : null;
        if (!producer || producer.reviewId !== job.id)
          return yield* error("TASK_DENIED", "A prior request has no registered review producer.");
        if (["investigation", "challenge"].includes(producer.role)) {
          const priorFocus = yield* requireRegisteredFocus(producer);
          if (priorFocus.findingIds[0] === findingId) candidateRequests++;
        }
      }
      const interventions = Math.min(
        limits.interventionsPerCandidate,
        task.remaining.interventionsPerCandidate,
      );
      if (candidateRequests >= interventions)
        return yield* error(
          "INTERVENTION_LIMIT",
          "The focused specialist request limit is exhausted.",
        );
    }
    const rows = yield* sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'model.request-reserved'`;
    const requestCount = rows[0]!.count + 1;
    if (requestCount > limit)
      return yield* error("REQUEST_LIMIT", "The review model request limit is exhausted.");
    const event = yield* appendNextRaw(job.id, {
      type: "model.request-reserved",
      handler: "information",
      at: new Date().toISOString(),
      payload: { taskId: task.id, kind, requestCount },
    });
    return { requestCount, event };
  }, transaction);
  const registerCheckIntent = Effect.fn("ReviewStore.registerCheckIntent")(function* (
    input: C.RoleTask,
    raw: C.CheckRequest,
  ) {
    const task = yield* decode(C.RoleTask, input);
    const request = yield* decode(C.CheckRequest, raw);
    const job = yield* requireJob(task.reviewId);
    const saved = yield* read("review_tasks", task.id, C.RoleTask);
    if (
      !saved ||
      canonical(saved) !== canonical(task) ||
      !["investigation", "challenge"].includes(task.role) ||
      job.cancellationReason !== null ||
      !["queued", "running"].includes(job.state) ||
      request.taskId !== task.id ||
      request.profile !== "vitest" ||
      request.targetId !== null
    )
      return yield* error("TASK_DENIED", "The check is not an active focused assessment.");
    const findingId = yield* requireAssessmentFocus(task);
    const owner = yield* sql<{
      review_id: string;
    }>`SELECT review_id FROM review_candidates WHERE id = ${findingId}`;
    if (owner[0]?.review_id !== job.id)
      return yield* error("ownership", "The focused candidate belongs to another review.");
    const requestId = decodeArtifactId(`check-request-${request.checkId}`);
    const registration = yield* read("review_artifacts", requestId, StoredArtifact);
    if (
      !registration ||
      registration.kind !== "check-request" ||
      registration.reviewId !== job.id ||
      registration.snapshotId !== request.snapshotId ||
      canonical(registration.content) !== canonical(request)
    )
      return yield* error("ownership", "The check request is not registered for this producer.");
    yield* allowedSnapshot(job, request.snapshotId);
    yield* requireArtifacts(
      job.id,
      [
        request.sourceArtifactId,
        ...(request.variantArtifactId ? [request.variantArtifactId] : []),
        ...(request.productionVariantArtifactId ? [request.productionVariantArtifactId] : []),
      ],
      request.snapshotId,
    );
    const existing = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.payload.intentId') = ${`check:${request.checkId}`}`;
    if (existing[0]) {
      const event = yield* parse(C.ReviewEvent, existing[0].body);
      if (
        event.type !== "check.requested" ||
        event.payload.taskId !== task.id ||
        event.payload.requestArtifactId !== requestId ||
        !Array.isArray(event.payload.findingIds) ||
        event.payload.findingIds[0] !== findingId
      )
        return yield* error("conflict", "The check intent already has different ownership.");
      return event;
    }
    const limits = yield* requireTaskDeadline(job, task);
    const count = yield* sql<{
      count: number;
    }>`SELECT COUNT(*) AS count FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'check.requested' AND json_extract(body, '$.payload.findingIds[0]') = ${findingId}`;
    const limit = Math.min(
      limits.interventionsPerCandidate,
      task.remaining.interventionsPerCandidate,
    );
    if (count[0]!.count >= limit)
      return yield* error("INTERVENTION_LIMIT", "The candidate intervention limit is exhausted.");
    return yield* appendNextRaw(job.id, {
      type: "check.requested",
      handler: "dispatch",
      intentId: `check:${request.checkId}`,
      at: new Date().toISOString(),
      payload: {
        taskId: task.id,
        checkId: request.checkId,
        requestArtifactId: requestId,
        findingIds: [findingId],
      },
    });
  }, transaction);
  const accept = Effect.fn("ReviewStore.accept")(function* (
    input: C.ReviewJob,
    principalId: string,
    key: string,
    requestDigest: string,
  ) {
    if (!principalId.trim() || !key.trim() || !requestDigest.trim())
      return yield* error("invalid", "Receipt identity is required.");
    const receipt = yield* findReceipt(principalId, key);
    if (receipt) {
      if (receipt.requestDigest !== requestDigest)
        return yield* error(
          "conflict",
          "Idempotency key has a different request.",
          "idempotencyKey",
        );
      return yield* requireJob(receipt.reviewId);
    }
    const job = yield* decode(C.ReviewJob, input);
    if (job.state !== "queued" || job.cancellationReason !== null)
      return yield* error("invalid", "Accepted reviews must start queued.", "state");
    yield* allowedSnapshot(job, job.snapshotId);
    yield* allowedSnapshot(job, job.baseSnapshotId);
    yield* sql`INSERT INTO review_jobs (id, repository_id, snapshot_id, base_snapshot_id, state, body) VALUES (${job.id}, ${job.input.repositoryId}, ${job.snapshotId}, ${job.baseSnapshotId}, ${job.state}, ${canonical(job)})`;
    yield* sql`INSERT INTO review_receipts (principal_id, idempotency_key, request_digest, review_id) VALUES (${principalId}, ${key}, ${requestDigest}, ${job.id})`;
    yield* appendRaw({
      reviewId: job.id,
      sequence: 1,
      type: "review.accepted",
      payload: {},
      at: new Date().toISOString(),
    });
    return job;
  }, transaction);
  const updateJob = Effect.fn("ReviewStore.updateJob")(function* (
    id: C.ReviewId,
    changes: { readonly state?: C.ReviewState; readonly cancellationReason?: string | null },
  ) {
    const original = yield* requireJob(id);
    const job = yield* decode(C.ReviewJob, {
      ...original,
      state: changes.state ?? original.state,
      cancellationReason:
        changes.cancellationReason === undefined
          ? original.cancellationReason
          : changes.cancellationReason,
    });
    yield* sql`UPDATE review_jobs SET state = ${job.state}, body = ${canonical(job)} WHERE id = ${id}`;
    return job;
  }, transaction);
  const putSnapshot = Effect.fn("ReviewStore.putSnapshot")(function* (input: C.SourceSnapshot) {
    const snapshot = yield* decode(C.SourceSnapshot, input);
    yield* immutable(
      "review_snapshots",
      "id",
      snapshot.id,
      canonical(snapshot),
      sql`INSERT INTO review_snapshots (id, repository_id, body) VALUES (${snapshot.id}, ${snapshot.repositoryId}, ${canonical(snapshot)})`,
    );
  }, transaction);
  const putArtifact = Effect.fn("ReviewStore.putArtifact")(function* (input: StoredArtifact) {
    const artifact = yield* decode(StoredArtifact, input);
    if (artifact.reviewId === null) {
      // Sealed source and raw diagnostic bytes are content-addressed facts about one snapshot.
      // They are shared by every review of that snapshot; only review-owned records carry an id.
      if (artifact.kind !== "source" && artifact.kind !== "diagnostic-raw")
        return yield* error(
          "ownership",
          "Only source and raw diagnostic artifacts may be review-neutral.",
          "reviewId",
        );
      if (!(yield* read("review_snapshots", artifact.snapshotId, C.SourceSnapshot)))
        return yield* error(
          "not_found",
          "Source artifact snapshot is not registered.",
          "snapshotId",
        );
    } else {
      yield* allowedSnapshot(yield* requireJob(artifact.reviewId), artifact.snapshotId);
    }
    yield* immutable(
      "review_artifacts",
      "id",
      artifact.id,
      canonical(artifact),
      sql`INSERT INTO review_artifacts (id, review_id, snapshot_id, body) VALUES (${artifact.id}, ${artifact.reviewId}, ${artifact.snapshotId}, ${canonical(artifact)})`,
    );
  }, transaction);
  const putTask = Effect.fn("ReviewStore.putTask")(function* (input: C.RoleTask) {
    const task = yield* decode(C.RoleTask, input);
    yield* allowedSnapshot(yield* requireJob(task.reviewId), task.snapshotId);
    yield* requireArtifacts(task.reviewId, task.contextArtifactIds);
    yield* immutable(
      "review_tasks",
      "id",
      task.id,
      canonical(task),
      sql`INSERT INTO review_tasks (id, review_id, snapshot_id, body) VALUES (${task.id}, ${task.reviewId}, ${task.snapshotId}, ${canonical(task)})`,
    );
  }, transaction);
  const putAttempt = Effect.fn("ReviewStore.putAttempt")(function* (input: StoredAttempt) {
    const attempt = yield* decode(StoredAttempt, input);
    const task = yield* read("review_tasks", attempt.taskId, C.RoleTask);
    if (!task) return yield* error("not_found", "Attempt task does not exist.");
    const existing = yield* read("review_attempts", attempt.id, StoredAttempt);
    // Native facts have one writer, recordNativeProgress; ordinary attempt-state writes omit them.
    if (
      (attempt.native !== undefined && canonical(attempt.native) !== canonical(existing?.native)) ||
      (attempt.nativePrivate !== undefined &&
        canonical(attempt.nativePrivate) !== canonical(existing?.nativePrivate)) ||
      (attempt.providerReview !== undefined &&
        canonical(attempt.providerReview) !== canonical(existing?.providerReview)) ||
      (existing?.providerReview !== undefined && attempt.remoteStop !== "unknown")
    )
      return yield* error("conflict", "Observed native facts cannot be replaced.");
    const merged: StoredAttempt = {
      ...attempt,
      ...(existing?.native === undefined ? {} : { native: existing.native }),
      ...(existing?.nativePrivate === undefined ? {} : { nativePrivate: existing.nativePrivate }),
      ...(existing?.providerReview === undefined
        ? {}
        : { providerReview: existing.providerReview }),
    };
    if (
      existing &&
      (existing.taskId !== merged.taskId ||
        existing.requestDigest !== merged.requestDigest ||
        (existing.state === "uncertain" && canonical(existing) !== canonical(merged)))
    )
      return yield* error("conflict", "Attempt identity or uncertain outcome cannot be replaced.");
    yield* sql`INSERT INTO review_attempts (id, task_id, state, remote_stop, body) VALUES (${merged.id}, ${merged.taskId}, ${merged.state}, ${merged.remoteStop}, ${canonical(merged)}) ON CONFLICT(id) DO UPDATE SET state = excluded.state, remote_stop = excluded.remote_stop, body = excluded.body`;
  }, transaction);
  const completeDirectTask = Effect.fn("ReviewStore.completeDirectTask")(function* (
    input: C.RoleTask,
    attemptId: string,
    result: C.RunnerResult,
  ) {
    const task = yield* decode(C.RoleTask, input);
    const output = yield* decode(C.RunnerResult, result);
    const saved = yield* read("review_tasks", task.id, C.RoleTask);
    const attempt = yield* read("review_attempts", attemptId, StoredAttempt);
    const job = yield* requireJob(task.reviewId);
    const route = job.profile.routes[task.role];
    if (
      !saved ||
      canonical(saved) !== canonical(task) ||
      task.snapshotId !== job.snapshotId ||
      !attempt ||
      attempt.state !== "running" ||
      attempt.taskId !== task.id ||
      attempt.requestDigest !== Result.digest(Result.canonicalJson(saved)) ||
      task.route.nativeContract === "native-trusted-host-v1" ||
      (canonical(task.route) !== canonical(route) &&
        canonical(task.route) !==
          canonical(route.fallback ? { ...route.fallback, fallback: null } : null)) ||
      output.status !== "completed" ||
      output.artifact === null ||
      output.artifact.role !== task.role ||
      output.actualConnectionId !== task.route.connectionId ||
      output.remoteStop !== "confirmed" ||
      output.native !== undefined
    )
      return yield* error("ownership", "The direct completion is not the original running result.");
    const dispatches = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'task.dispatch' AND json_extract(body, '$.payload.taskId') = ${task.id}`;
    const dispatch =
      dispatches.length === 1 ? yield* parse(C.ReviewEvent, dispatches[0]!.body) : null;
    const acceptedRows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND sequence = 1`;
    const accepted = acceptedRows[0] ? yield* parse(C.ReviewEvent, acceptedRows[0].body) : null;
    if (
      !dispatch ||
      dispatch.payload.attemptId !== attempt.id ||
      dispatch.payload.handler !== "dispatch" ||
      !Number.isFinite(Date.parse(dispatch.at)) ||
      !accepted ||
      accepted.type !== "review.accepted" ||
      !Number.isFinite(Date.parse(accepted.at))
    )
      return yield* error("ownership", "The direct completion has no original accepted dispatch.");
    // Acquire the SQL transaction before checking authority: validation and writes can queue.
    let admission: "completed" | "cancelled" | "expired" = "completed";
    if (job.cancellationReason !== null || job.state === "cancelling" || job.state === "cancelled")
      admission = "cancelled";
    else {
      if (job.state !== "running")
        return yield* error("TASK_DENIED", "The review no longer admits direct completion.");
      const deadline = yield* requireTaskDeadline(job, saved).pipe(
        Effect.mapError(mapError),
        Effect.result,
      );
      if (deadline._tag === "Failure") {
        if (deadline.failure.code !== "TIME_LIMIT") return yield* deadline.failure;
        admission = "expired";
      }
    }
    const metadata = {
      requestedConnectionId: task.route.connectionId,
      requestedModel: task.route.model,
      actualConnectionId: output.actualConnectionId,
      actualModel: output.actualModel,
      usage: output.usage,
      remoteStop: output.remoteStop,
    };
    if (admission !== "completed") {
      yield* sql`UPDATE review_attempts SET state = 'cancelled', remote_stop = ${output.remoteStop}, body = ${canonical({ ...attempt, state: "cancelled", remoteStop: output.remoteStop })} WHERE id = ${attempt.id}`;
      yield* appendNextRaw(job.id, {
        type: "task.limited",
        handler: "information",
        at: new Date().toISOString(),
        payload: {
          taskId: task.id,
          role: task.role,
          code: admission === "cancelled" ? "CANCELLED" : "TIME_LIMIT",
          ...metadata,
        },
      });
      return admission;
    }
    const artifact = yield* decode(StoredArtifact, {
      id: `role-output-${task.id}`,
      reviewId: job.id,
      snapshotId: task.snapshotId,
      kind: "role-artifact",
      content: output.artifact,
      digest: Result.digest(Result.canonicalJson(output.artifact)),
    });
    yield* allowedSnapshot(job, artifact.snapshotId);
    yield* immutable(
      "review_artifacts",
      "id",
      artifact.id,
      canonical(artifact),
      sql`INSERT INTO review_artifacts (id, review_id, snapshot_id, body) VALUES (${artifact.id}, ${artifact.reviewId}, ${artifact.snapshotId}, ${canonical(artifact)})`,
    );
    yield* sql`UPDATE review_attempts SET state = 'completed', remote_stop = ${output.remoteStop}, body = ${canonical({ ...attempt, state: "completed", remoteStop: output.remoteStop })} WHERE id = ${attempt.id}`;
    yield* appendNextRaw(job.id, {
      type: "task.completed",
      handler: "information",
      at: new Date().toISOString(),
      payload: { taskId: task.id, role: task.role, artifactId: artifact.id, ...metadata },
    });
    return admission;
  }, transaction);
  const settlementEvents = (task: C.RoleTask) =>
    sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${task.reviewId} AND (sequence = 1 OR json_extract(body, '$.payload.taskId') = ${task.id}) ORDER BY sequence`.pipe(
      Effect.flatMap((rows) => Effect.forEach(rows, (row) => parse(C.ReviewEvent, row.body))),
    );
  // Claude and T3 keep separate fact validation, then share one serialized admission and commit.
  const settleTrustedTask = Effect.fnUntraced(function* (
    task: C.RoleTask,
    saved: C.RoleTask,
    attempt: StoredAttempt,
    job: C.ReviewJob,
    output: C.RunnerResult,
    facts: { readonly native?: C.NativeExecutionFacts },
    events: ReadonlyArray<C.ReviewEvent>,
  ) {
    const dispatches = events.filter((event) => event.type === "task.dispatch");
    const dispatch = dispatches.length === 1 ? dispatches[0] : undefined;
    const accepted = events.find((event) => event.sequence === 1);
    if (
      !dispatch ||
      dispatch.payload.attemptId !== attempt.id ||
      dispatch.payload.handler !== "dispatch" ||
      !Number.isFinite(Date.parse(dispatch.at)) ||
      !accepted ||
      accepted.type !== "review.accepted" ||
      !Number.isFinite(Date.parse(accepted.at))
    )
      return yield* error(
        "ownership",
        "The native completion has no original accepted dispatch deadline.",
      );
    // This transaction serializes against updateJob: admission and all accepted output share a commit.
    let admission: "completed" | "cancelled" | "expired" = "completed";
    if (job.cancellationReason !== null || job.state === "cancelling" || job.state === "cancelled")
      admission = "cancelled";
    else {
      if (job.state !== "running")
        return yield* error("TASK_DENIED", "The review no longer admits native completion.");
      const deadline = yield* requireTaskDeadline(job, saved).pipe(
        Effect.mapError(mapError),
        Effect.result,
      );
      if (deadline._tag === "Failure") {
        if (deadline.failure.code !== "TIME_LIMIT") return yield* deadline.failure;
        admission = "expired";
      }
    }
    if (admission !== "completed") {
      yield* sql`UPDATE review_attempts SET state = 'cancelled', remote_stop = 'unknown', body = ${canonical({ ...attempt, state: "cancelled", remoteStop: "unknown" })} WHERE id = ${attempt.id}`;
      yield* appendNextRaw(job.id, {
        type: "task.limited",
        handler: "information",
        at: new Date().toISOString(),
        payload: {
          taskId: task.id,
          role: task.role,
          code: admission === "cancelled" ? "CANCELLED" : "TIME_LIMIT",
          ...facts,
          remoteStop: "unknown",
        },
      });
      return admission;
    }
    const artifact = yield* decode(StoredArtifact, {
      id: `role-output-${task.id}`,
      reviewId: job.id,
      snapshotId: task.snapshotId,
      kind: "role-artifact",
      content: output.artifact,
      digest: Result.digest(Result.canonicalJson(output.artifact)),
    });
    yield* allowedSnapshot(job, artifact.snapshotId);
    yield* immutable(
      "review_artifacts",
      "id",
      artifact.id,
      canonical(artifact),
      sql`INSERT INTO review_artifacts (id, review_id, snapshot_id, body) VALUES (${artifact.id}, ${artifact.reviewId}, ${artifact.snapshotId}, ${canonical(artifact)})`,
    );
    yield* sql`UPDATE review_attempts SET state = 'completed', remote_stop = 'unknown', body = ${canonical({ ...attempt, state: "completed", remoteStop: "unknown" })} WHERE id = ${attempt.id}`;
    yield* appendNextRaw(job.id, {
      type: "task.completed",
      handler: "information",
      at: new Date().toISOString(),
      payload: {
        taskId: task.id,
        role: task.role,
        artifactId: artifact.id,
        ...facts,
        requestedConnectionId: task.route.connectionId,
        requestedModel: task.route.model,
        actualConnectionId: output.actualConnectionId,
        actualModel: output.actualModel,
        usage: output.usage,
        remoteStop: "unknown",
      },
    });
    return admission;
  }, Effect.mapError(mapError));
  const completeNativeTask = Effect.fn("ReviewStore.completeNativeTask")(function* (
    input: C.RoleTask,
    attemptId: string,
    result: C.RunnerResult,
  ) {
    const task = yield* decode(C.RoleTask, input);
    const output = yield* decode(C.RunnerResult, result);
    const saved = yield* read("review_tasks", task.id, C.RoleTask);
    const attempt = yield* read("review_attempts", attemptId, StoredAttempt);
    const job = yield* requireJob(task.reviewId);
    const route = job.profile.routes[task.role];
    if (
      !saved ||
      canonical(saved) !== canonical(task) ||
      task.snapshotId !== job.snapshotId ||
      !attempt ||
      attempt.state !== "running" ||
      attempt.taskId !== task.id ||
      attempt.requestDigest !== Result.digest(Result.canonicalJson(saved)) ||
      task.route.nativeContract !== "native-trusted-host-v1" ||
      (canonical(task.route) !== canonical(route) &&
        canonical(task.route) !==
          canonical(route.fallback ? { ...route.fallback, fallback: null } : null))
    )
      return yield* error("ownership", "The native completion is not the original running task.");
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_configuration_connections WHERE id = ${task.route.connectionId}`;
    if (!rows[0])
      return yield* error("ownership", "The producing native connection is unavailable.");
    const connection = yield* parse(TrustedBindingRow, rows[0].body);
    const original = yield* initialNativeFacts(connection, task.id, attempt.id);
    const native = attempt.native;
    if (
      !native ||
      !attempt.nativePrivate ||
      native.contract !== task.route.nativeContract ||
      native.taskId !== task.id ||
      native.attemptId !== attempt.id ||
      native.connectionIdentity !== original.connectionIdentity ||
      native.providerInstanceId !== original.providerInstanceId ||
      native.providerBindingIdentity !== original.providerBindingIdentity ||
      native.expectedRuntimeVersion !== original.expectedRuntimeVersion ||
      native.expectedExecutableDigest !== original.expectedExecutableDigest ||
      native.measuredExecutableDigest !== original.expectedExecutableDigest ||
      native.descriptorId === null ||
      native.compatibilityEvidenceId === null ||
      native.spawn !== "attempted" ||
      native.reservationSequence === null ||
      native.initialization !== "accepted" ||
      native.observedRuntimeVersion !== native.expectedRuntimeVersion ||
      native.cwdMatched !== true ||
      native.inventoryMatched !== true ||
      native.mcpSource !== "dynamic" ||
      native.actualModel === null ||
      native.actualModel === "unknown" ||
      native.terminal !== "normal" ||
      native.localStop !== "confirmed-owned-resources" ||
      !native.childExited ||
      !native.endpointClosed ||
      !native.toolsSettled ||
      !native.streamsClosed ||
      native.disposalDeadlineExceeded ||
      output.status !== "completed" ||
      output.artifact === null ||
      output.artifact.role !== task.role ||
      output.actualConnectionId !== task.route.connectionId ||
      output.actualModel !== native.actualModel ||
      output.remoteStop !== "unknown" ||
      canonical(output.native) !== canonical(native)
    )
      return yield* error(
        "ownership",
        "The native completion does not match the owned producing facts.",
      );
    return yield* settleTrustedTask(
      task,
      saved,
      attempt,
      job,
      output,
      { native },
      yield* settlementEvents(task),
    );
  }, transaction);
  const completeT3ProviderTask = Effect.fn("ReviewStore.completeT3ProviderTask")(function* (
    input: C.RoleTask,
    attemptId: string,
    result: C.RunnerResult,
  ) {
    const task = yield* decode(C.RoleTask, input);
    const output = yield* decode(C.RunnerResult, result);
    const saved = yield* read("review_tasks", task.id, C.RoleTask);
    const attempt = yield* read("review_attempts", attemptId, StoredAttempt);
    const job = yield* requireJob(task.reviewId);
    const route = job.profile.routes[task.role];
    if (
      !saved ||
      canonical(saved) !== canonical(task) ||
      task.snapshotId !== job.snapshotId ||
      !attempt ||
      attempt.state !== "running" ||
      attempt.taskId !== task.id ||
      attempt.requestDigest !== Result.digest(Result.canonicalJson(saved)) ||
      task.route.nativeContract !== "native-trusted-host-v1" ||
      (canonical(task.route) !== canonical(route) &&
        canonical(task.route) !==
          canonical(route.fallback ? { ...route.fallback, fallback: null } : null))
    )
      return yield* error("ownership", "The provider completion is not the original running task.");
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_configuration_connections WHERE id = ${task.route.connectionId}`;
    if (!rows[0])
      return yield* error("ownership", "The producing provider connection is unavailable.");
    const connection = yield* parse(C.T3ProviderConnectionConfiguration, rows[0].body);
    const profiles = yield* sql<{
      body: string;
    }>`SELECT body FROM review_configuration_profile_versions WHERE id = ${job.input.profileId} AND version = ${job.input.profileVersion}`;
    const profile = profiles[0]
      ? yield* parse(Configuration.ProfileConfiguration, profiles[0].body)
      : null;
    const key = yield* CapabilityKey.deriveKey(connection, task.route.model, task.role);
    const bindings = yield* sql<{
      body: string;
      key_digest: string;
      task_id: string;
      review_id: string;
    }>`SELECT body, key_digest, task_id, review_id FROM review_attempt_capabilities WHERE attempt_id = ${attempt.id}`;
    const binding = bindings[0] ? yield* parse(C.AttemptCapabilityBinding, bindings[0].body) : null;
    if (
      !profile ||
      canonical(profile.profile) !== canonical(job.profile) ||
      !binding ||
      bindings[0]!.task_id !== task.id ||
      bindings[0]!.review_id !== job.id ||
      bindings[0]!.key_digest !== CapabilityKey.keyDigest(key) ||
      binding.attemptId !== attempt.id ||
      binding.taskId !== task.id ||
      binding.reviewId !== job.id ||
      binding.requestDigest !== attempt.requestDigest ||
      binding.keyDigest !== CapabilityKey.keyDigest(key) ||
      canonical(binding.key) !== canonical(key)
    )
      return yield* error(
        "ownership",
        "The provider completion lost its saved profile or capability authority.",
      );
    const facts = attempt.providerReview;
    const usage = facts
      ? {
          controllableDispatches: facts.dispatchCount,
          nativeInternalRequests: facts.internalRequests,
          nativeCost: facts.cost,
          inputTokens: facts.inputTokens,
          outputTokens: facts.outputTokens,
        }
      : null;
    if (
      !facts ||
      attempt.native !== undefined ||
      attempt.nativePrivate !== undefined ||
      facts.contract !== task.route.nativeContract ||
      facts.taskId !== task.id ||
      facts.attemptId !== attempt.id ||
      facts.connectionId !== connection.id ||
      facts.connectionIdentity !== connection.identity ||
      facts.providerInstanceId !== connection.providerInstanceId ||
      facts.bindingIdentity !== connection.bindingIdentity ||
      facts.reviewProfileId !== connection.reviewProfileId ||
      facts.bridgeVersion !== connection.bridgeVersion ||
      facts.dispatchCount !== 1 ||
      facts.reservationSequence === null ||
      facts.initialization !== "accepted" ||
      facts.observedRuntimeVersion === null ||
      facts.qualificationEvidenceId === null ||
      facts.actualModel !== task.route.model ||
      facts.actualModel === "unknown" ||
      facts.terminal !== "completed" ||
      facts.ownedSession !== "stopped" ||
      facts.pendingOwnedWork !== "none" ||
      facts.toolAdmission !== "closed" ||
      facts.toolsDrained !== "drained" ||
      output.status !== "completed" ||
      output.artifact === null ||
      output.artifact.role !== task.role ||
      output.native !== undefined ||
      output.actualConnectionId !== connection.id ||
      output.actualModel !== facts.actualModel ||
      output.remoteStop !== "unknown" ||
      canonical(output.providerReview) !== canonical(facts) ||
      canonical(output.usage) !== canonical(usage)
    )
      return yield* error(
        "ownership",
        "The provider completion does not match its owned producing facts.",
      );
    const events = yield* settlementEvents(task);
    const reservations = events.filter((event) => event.type === "model.request-reserved");
    const progress = events.filter((event) => event.type === "provider-review.progress");
    if (
      reservations.length !== 1 ||
      reservations[0]!.sequence !== facts.reservationSequence ||
      reservations[0]!.payload.kind !== "native-dispatch" ||
      progress.length !== 5 ||
      progress.some(
        (event) => event.payload.attemptId !== attempt.id || event.payload.late === true,
      ) ||
      canonical(progress.map((event) => event.payload.phase)) !==
        canonical(["prepared", "dispatch-reserved", "initialized", "terminal", "closed"]) ||
      canonical(progress[4]!.payload.providerReview) !== canonical(facts)
    )
      return yield* error(
        "ownership",
        "The provider completion lacks its original monotonic progress.",
      );
    const prepared = yield* decodeT3Progress(progress[0]!.payload.progress);
    const reserved = yield* decodeT3Progress(progress[1]!.payload.progress);
    const initialized = yield* decodeT3Progress(progress[2]!.payload.progress);
    const terminal = yield* decodeT3Progress(progress[3]!.payload.progress);
    const closed = yield* decodeT3Progress(progress[4]!.payload.progress);
    if (
      prepared.phase !== "prepared" ||
      prepared.driver !== facts.driver ||
      prepared.bindingIdentity !== connection.bindingIdentity ||
      prepared.reviewProfileId !== connection.reviewProfileId ||
      prepared.bridgeVersion !== connection.bridgeVersion ||
      reserved.phase !== "dispatch-reserved" ||
      reserved.reservationSequence !== facts.reservationSequence ||
      initialized.phase !== "initialized" ||
      initialized.policy !== "accepted" ||
      initialized.profileId !== connection.reviewProfileId ||
      initialized.actualModel !== task.route.model ||
      initialized.observedRuntimeVersion !== facts.observedRuntimeVersion ||
      initialized.inventoryDigest !== prepared.inventoryDigest ||
      initialized.qualification === null ||
      initialized.qualification.runtimeVersion !== facts.observedRuntimeVersion ||
      initialized.qualification.model !== task.route.model ||
      initialized.qualification.role !== task.role ||
      initialized.qualification.profileId !== connection.reviewProfileId ||
      initialized.qualification.evidenceId !== facts.qualificationEvidenceId ||
      terminal.phase !== "terminal" ||
      terminal.reason !== "completed" ||
      terminal.inputTokens !== facts.inputTokens ||
      terminal.outputTokens !== facts.outputTokens ||
      closed.phase !== "closed" ||
      closed.ownedSession !== "stopped" ||
      closed.pendingOwnedWork !== "none" ||
      closed.toolAdmission !== "closed" ||
      closed.toolsDrained !== "drained"
    )
      return yield* error(
        "ownership",
        "The provider completion lacks exact qualification or owned closure.",
      );
    return yield* settleTrustedTask(task, saved, attempt, job, output, {}, events);
  }, transaction);
  const recordNativeProgress = Effect.fn("ReviewStore.recordNativeProgress")(function* (
    taskId: C.TaskId,
    attemptId: string,
    input: NativeProgress,
  ) {
    const progress = yield* decodeNativeProgress(input).pipe(
      Effect.mapError(() => error("invalid", "Invalid native progress.")),
    );
    const task = yield* read("review_tasks", taskId, C.RoleTask);
    const attempt = yield* read("review_attempts", attemptId, StoredAttempt);
    if (
      !task ||
      !attempt ||
      attempt.taskId !== task.id ||
      attempt.requestDigest !== Result.digest(Result.canonicalJson(task))
    )
      return yield* error("ownership", "The native attempt is not registered for this task.");
    const job = yield* requireJob(task.reviewId);
    const route = job.profile.routes[task.role];
    if (
      task.route.nativeContract !== "native-trusted-host-v1" ||
      (canonical(task.route) !== canonical(route) &&
        canonical(task.route) !==
          canonical(route.fallback ? { ...route.fallback, fallback: null } : null))
    )
      return yield* error("ownership", "The task does not use the saved trusted native route.");
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_configuration_connections WHERE id = ${task.route.connectionId}`;
    if (!rows[0])
      return yield* error("ownership", "The producing native connection is unavailable.");
    const connection = yield* parse(TrustedBindingRow, rows[0].body);
    if (connection.nativeContract !== task.route.nativeContract)
      return yield* error("ownership", "The producing connection contract differs from the route.");
    const history = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'native.progress' AND json_extract(body, '$.payload.attemptId') = ${attempt.id} ORDER BY sequence`;
    const recorded = yield* Effect.forEach(history, (row) => parse(C.ReviewEvent, row.body));
    const visible = canonical(publicNativeProgress(progress));
    const matching = (late: boolean) =>
      recorded.find(
        (event) => event.payload.phase === progress.phase && (event.payload.late === true) === late,
      );
    const same = matching(false);
    if (
      same &&
      canonical(same.payload.progress) === visible &&
      (progress.phase !== "prepared" ||
        canonical(attempt.nativePrivate) === canonical(progress.private))
    )
      return;
    // A disposal acknowledgement after a settled, uncertain or already-expired outcome is evidence,
    // appended beside the immutable attempt rather than rewriting it.
    const late =
      progress.phase === "disposed" &&
      (attempt.state !== "running" ||
        (same !== undefined && attempt.native?.disposalDeadlineExceeded === true));
    if (same && !late)
      return yield* nativeConflict("A different native fact is already recorded for this phase.");
    if (late) {
      const previous = matching(true);
      if (previous) {
        if (canonical(previous.payload.progress) === visible) return;
        return yield* nativeConflict("A different late disposal acknowledgement is recorded.");
      }
    } else {
      if (
        recorded.some(
          (event) =>
            event.payload.late !== true &&
            nativePhaseRank[event.payload.phase as keyof typeof nativePhaseRank] >
              nativePhaseRank[progress.phase],
        )
      )
        return yield* nativeConflict("Native progress cannot move backward.");
      if (attempt.state !== "running")
        return yield* error("TASK_DENIED", "The native attempt is not running.");
      if (
        (progress.phase === "prepared" || progress.phase === "spawn-attempted") &&
        (!["queued", "running"].includes(job.state) || job.cancellationReason !== null)
      )
        return yield* error("TASK_DENIED", "The review no longer admits native launch.");
    }
    if (
      progress.phase === "prepared" &&
      progress.measuredExecutableDigest !== connection.executableDigest
    )
      return yield* nativeConflict("The measured executable differs from the saved connection.");
    if (progress.phase === "spawn-attempted") {
      const reservations = yield* sql<{
        body: string;
      }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'model.request-reserved' AND json_extract(body, '$.payload.taskId') = ${task.id}`;
      const events = yield* Effect.forEach(reservations, (row) => parse(C.ReviewEvent, row.body));
      if (
        events.length !== 1 ||
        events[0]!.sequence !== progress.reservationSequence ||
        events[0]!.payload.kind !== "native-dispatch"
      )
        return yield* nativeConflict("The spawn does not bind this task's one native reservation.");
    }
    const current = attempt.native ?? (yield* initialNativeFacts(connection, task.id, attempt.id));
    if (progress.phase !== "prepared" && attempt.native === undefined)
      return yield* nativeConflict("Native progress needs a recorded preparation.");
    const next = yield* applyNativeProgress(current, progress);
    if (!late)
      yield* sql`UPDATE review_attempts SET body = ${canonical({
        ...attempt,
        native: next,
        ...(progress.phase === "prepared" ? { nativePrivate: progress.private } : {}),
      })} WHERE id = ${attempt.id}`;
    yield* appendNextRaw(job.id, {
      type: "native.progress",
      handler: "information",
      intentId: `native:${attempt.id}:${progress.phase}${late ? ":late" : ""}`,
      at: new Date().toISOString(),
      payload: yield* decode(C.JsonObject, {
        taskId: task.id,
        attemptId: attempt.id,
        phase: progress.phase,
        ...(late ? { late: true } : {}),
        progress: publicNativeProgress(progress),
        native: next,
      }),
    });
  }, transaction);
  const recordT3ProviderProgress = Effect.fn("ReviewStore.recordT3ProviderProgress")(function* (
    taskId: C.TaskId,
    attemptId: string,
    input: T3ProviderProgress,
  ) {
    const progress = yield* decodeT3Progress(input).pipe(
      Effect.mapError(() => error("invalid", "Invalid provider review progress.")),
    );
    const task = yield* read("review_tasks", taskId, C.RoleTask);
    const attempt = yield* read("review_attempts", attemptId, StoredAttempt);
    if (
      !task ||
      !attempt ||
      attempt.taskId !== task.id ||
      attempt.requestDigest !== Result.digest(Result.canonicalJson(task)) ||
      attempt.native !== undefined
    )
      return yield* error(
        "ownership",
        "The provider review attempt is not registered for this task.",
      );
    const job = yield* requireJob(task.reviewId);
    const route = job.profile.routes[task.role];
    if (
      task.snapshotId !== job.snapshotId ||
      task.route.nativeContract !== "native-trusted-host-v1" ||
      (canonical(task.route) !== canonical(route) &&
        canonical(task.route) !==
          canonical(route.fallback ? { ...route.fallback, fallback: null } : null))
    )
      return yield* error(
        "ownership",
        "The task does not use its original saved provider review route.",
      );
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_configuration_connections WHERE id = ${task.route.connectionId}`;
    if (!rows[0])
      return yield* error("ownership", "The producing provider review connection is unavailable.");
    const connection = yield* parse(C.T3ProviderConnectionConfiguration, rows[0].body);
    const history = yield* sql<{
      body: string;
    }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'provider-review.progress' AND json_extract(body, '$.payload.attemptId') = ${attempt.id} ORDER BY sequence`;
    const recorded = yield* Effect.forEach(history, (row) => parse(C.ReviewEvent, row.body));
    const previous = recorded.find(
      (event) => event.payload.phase === progress.phase && event.payload.late !== true,
    );
    if (previous && canonical(previous.payload.progress) === canonical(progress)) return;
    const late = progress.phase === "closed" && attempt.state !== "running";
    if (previous && !late)
      return yield* nativeConflict(
        "A different provider review fact is already recorded for this phase.",
      );
    if (late) {
      const acknowledgement = recorded.find(
        (event) => event.payload.phase === "closed" && event.payload.late === true,
      );
      if (acknowledgement) {
        if (canonical(acknowledgement.payload.progress) === canonical(progress)) return;
        return yield* nativeConflict("A different late provider review closure is recorded.");
      }
    } else {
      if (attempt.state !== "running")
        return yield* error("TASK_DENIED", "The provider review attempt is not running.");
      if (
        recorded.some(
          (event) =>
            event.payload.late !== true &&
            t3PhaseRank[event.payload.phase as keyof typeof t3PhaseRank] >
              t3PhaseRank[progress.phase],
        )
      )
        return yield* nativeConflict("Provider review progress cannot move backward.");
      if (
        (progress.phase === "prepared" || progress.phase === "dispatch-reserved") &&
        (!["queued", "running"].includes(job.state) || job.cancellationReason !== null)
      )
        return yield* error("TASK_DENIED", "The review no longer admits provider dispatch.");
    }
    const current = attempt.providerReview;
    if (
      current !== undefined &&
      (current.taskId !== task.id ||
        current.attemptId !== attempt.id ||
        current.connectionId !== connection.id ||
        current.connectionIdentity !== connection.identity ||
        current.providerInstanceId !== connection.providerInstanceId ||
        current.bindingIdentity !== connection.bindingIdentity ||
        current.reviewProfileId !== connection.reviewProfileId ||
        current.bridgeVersion !== connection.bridgeVersion)
    )
      return yield* nativeConflict(
        "The provider review facts differ from the original connection.",
      );
    if (progress.phase !== "prepared" && current === undefined)
      return yield* nativeConflict("Provider review progress needs a preparation.");
    let changes: Partial<C.T3ProviderExecutionFacts> = {};
    switch (progress.phase) {
      case "prepared":
        if (
          current !== undefined ||
          progress.bindingIdentity !== connection.bindingIdentity ||
          progress.reviewProfileId !== connection.reviewProfileId ||
          progress.bridgeVersion !== connection.bridgeVersion
        )
          return yield* nativeConflict(
            "The prepared provider binding differs from the saved connection.",
          );
        changes = { driver: progress.driver };
        break;
      case "dispatch-reserved": {
        if (current!.dispatchCount !== 0)
          return yield* nativeConflict("The provider review already has a dispatch reservation.");
        const reservations = yield* sql<{
          body: string;
        }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND json_extract(body, '$.type') = 'model.request-reserved' AND json_extract(body, '$.payload.taskId') = ${task.id}`;
        const events = yield* Effect.forEach(reservations, (row) => parse(C.ReviewEvent, row.body));
        if (
          events.length !== 1 ||
          events[0]!.sequence !== progress.reservationSequence ||
          events[0]!.payload.kind !== "native-dispatch"
        )
          return yield* nativeConflict(
            "The provider dispatch does not bind this task's one native reservation.",
          );
        changes = { dispatchCount: 1, reservationSequence: progress.reservationSequence };
        break;
      }
      case "initialized": {
        if (current!.dispatchCount !== 1 || current!.initialization !== "not-observed")
          return yield* nativeConflict("Provider initialization needs one reserved dispatch.");
        const preparation = recorded.find((event) => event.payload.phase === "prepared");
        const prepared =
          preparation === undefined
            ? undefined
            : yield* decodeT3Progress(preparation.payload.progress).pipe(
                Effect.mapError(() => nativeConflict("The provider preparation is unavailable.")),
              );
        const qualified = progress.qualification;
        if (
          progress.profileId !== connection.reviewProfileId ||
          prepared?.phase !== "prepared" ||
          progress.inventoryDigest !== prepared.inventoryDigest ||
          (progress.policy === "accepted" &&
            (qualified === null ||
              qualified.runtimeVersion !== progress.observedRuntimeVersion ||
              qualified.model !== progress.actualModel ||
              qualified.model !== task.route.model ||
              qualified.role !== task.role ||
              qualified.profileId !== connection.reviewProfileId))
        )
          return yield* nativeConflict(
            "Provider initialization lacks its exact qualified model, role, profile and inventory.",
          );
        changes = {
          initialization: progress.policy,
          observedRuntimeVersion: progress.observedRuntimeVersion,
          actualModel: progress.actualModel === task.route.model ? progress.actualModel : "unknown",
          qualificationEvidenceId: progress.policy === "accepted" ? qualified!.evidenceId : null,
        };
        break;
      }
      case "terminal":
        if (
          current!.terminal !== "not-observed" ||
          (progress.reason === "completed" && current!.initialization !== "accepted")
        )
          return yield* nativeConflict("The provider terminal state is not observable here.");
        changes = {
          terminal: progress.reason,
          inputTokens: progress.inputTokens,
          outputTokens: progress.outputTokens,
        };
        break;
      case "closed": {
        const { phase: _phase, ...closure } = progress;
        changes = closure;
        break;
      }
    }
    const next = yield* decodeT3Facts({
      schemaVersion: 1,
      contract: connection.nativeContract,
      taskId: task.id,
      attemptId: attempt.id,
      connectionId: connection.id,
      connectionIdentity: connection.identity,
      providerInstanceId: connection.providerInstanceId,
      bindingIdentity: connection.bindingIdentity,
      reviewProfileId: connection.reviewProfileId,
      bridgeVersion: connection.bridgeVersion,
      actualModel: "unknown",
      observedRuntimeVersion: null,
      qualificationEvidenceId: null,
      dispatchCount: 0,
      reservationSequence: null,
      initialization: "not-observed",
      terminal: "not-observed",
      internalRequests: "unknown",
      cost: "unknown",
      inputTokens: null,
      outputTokens: null,
      ownedSession: "unknown",
      pendingOwnedWork: "unknown",
      remoteStop: "unknown",
      descendants: "unknown",
      toolAdmission: "unknown",
      toolsDrained: "unknown",
      limitations: nativeLimitations,
      ...current,
      ...changes,
    }).pipe(
      Effect.mapError(() =>
        nativeConflict("Provider review facts are not a valid closed observation."),
      ),
    );
    if (!late)
      yield* sql`UPDATE review_attempts SET body = ${canonical({ ...attempt, providerReview: next })} WHERE id = ${attempt.id}`;
    yield* appendNextRaw(job.id, {
      type: "provider-review.progress",
      handler: "information",
      intentId: `provider-review:${attempt.id}:${progress.phase}${late ? ":late" : ""}`,
      at: DateTime.formatIso(yield* DateTime.now),
      payload: yield* decode(C.JsonObject, {
        taskId: task.id,
        attemptId: attempt.id,
        phase: progress.phase,
        ...(late ? { late: true } : {}),
        progress,
        providerReview: next,
      }),
    });
  }, transaction);
  const ordered = Effect.fnUntraced(function* <
    S extends Schema.Top & { readonly DecodingServices: never },
  >(table: string, id: C.ReviewId, schema: S, key = "id") {
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM ${sql(table)} WHERE review_id = ${id} ORDER BY ${sql(key)}`;
    return yield* Effect.forEach(rows, (row) => parse(schema, row.body));
  });
  const putCandidate = Effect.fn("ReviewStore.putCandidate")(function* (
    id: C.ReviewId,
    input: C.Candidate,
  ) {
    const candidate = yield* decode(C.Candidate, input);
    yield* requireJob(id);
    yield* requireArtifacts(id, candidate.sourceArtifactIds);
    yield* immutable(
      "review_candidates",
      "id",
      candidate.id,
      canonical(candidate),
      sql`INSERT INTO review_candidates (id, review_id, body) VALUES (${candidate.id}, ${id}, ${canonical(candidate)})`,
    );
    const owner = yield* sql<{
      review_id: string;
    }>`SELECT review_id FROM review_candidates WHERE id = ${candidate.id}`;
    if (owner[0]?.review_id !== id)
      return yield* error("ownership", "Candidate belongs to another review.");
  }, transaction);
  const putObservation = Effect.fn("ReviewStore.putObservation")(function* (
    id: C.ReviewId,
    input: C.CheckObservation,
  ) {
    const observation = yield* decode(C.CheckObservation, input);
    const job = yield* requireJob(id);
    const task = yield* read("review_tasks", observation.request.taskId, C.RoleTask);
    if (!task || task.reviewId !== id)
      return yield* error("ownership", "Observation task belongs to another review.", "taskId");
    yield* allowedSnapshot(job, observation.request.snapshotId);
    if (
      observation.request.snapshotId !== task.snapshotId &&
      observation.request.snapshotId !== job.baseSnapshotId
    )
      return yield* error(
        "ownership",
        "Observation snapshot does not apply to task.",
        "snapshotId",
      );
    yield* requireArtifacts(
      id,
      [
        observation.request.sourceArtifactId,
        ...(observation.request.variantArtifactId ? [observation.request.variantArtifactId] : []),
        ...(observation.resultArtifactId ? [observation.resultArtifactId] : []),
      ],
      observation.request.snapshotId,
    );
    yield* immutable(
      "review_observations",
      "id",
      observation.id,
      canonical(observation),
      sql`INSERT INTO review_observations (id, review_id, task_id, snapshot_id, body) VALUES (${observation.id}, ${id}, ${task.id}, ${observation.request.snapshotId}, ${canonical(observation)})`,
    );
  }, transaction);
  const putDecision = Effect.fn("ReviewStore.putDecision")(function* (
    id: C.ReviewId,
    input: C.FindingDecision,
  ) {
    const decision = yield* decode(C.FindingDecision, input);
    const job = yield* requireJob(id);
    const candidates = yield* sql<{
      review_id: string;
    }>`SELECT review_id FROM review_candidates WHERE id = ${decision.findingId}`;
    if (candidates[0]?.review_id !== id)
      return yield* error(
        "ownership",
        "Decision candidate belongs to another review.",
        "findingId",
      );
    for (const observationId of decision.observationIds) {
      const rows = yield* sql<{
        review_id: string;
        snapshot_id: string;
      }>`SELECT review_id, snapshot_id FROM review_observations WHERE id = ${observationId}`;
      const row = rows[0];
      if (
        !row ||
        row.review_id !== id ||
        (row.snapshot_id !== job.snapshotId && row.snapshot_id !== job.baseSnapshotId)
      )
        return yield* error(
          "ownership",
          "Decision observation does not apply to this review.",
          "observationIds",
        );
    }
    yield* immutable(
      "review_decisions",
      "finding_id",
      decision.findingId,
      canonical(decision),
      sql`INSERT INTO review_decisions (finding_id, review_id, body) VALUES (${decision.findingId}, ${id}, ${canonical(decision)})`,
    );
  }, transaction);
  const listAttempts = Effect.fn("ReviewStore.listAttempts")(function* (id: C.ReviewId) {
    const rows = yield* sql<{
      body: string;
    }>`SELECT a.body FROM review_attempts a JOIN review_tasks t ON t.id = a.task_id WHERE t.review_id = ${id} ORDER BY a.id`;
    return yield* Effect.forEach(rows, (row) => parse(StoredAttempt, row.body));
  }, Effect.mapError(mapError));
  const listNativeCompatibility = Effect.fn("ReviewStore.listNativeCompatibility")(function* (
    connectionIds: readonly C.ConnectionId[],
  ) {
    if (connectionIds.length === 0) return [];
    // Rank original attempts, not late lifecycle events. Bound the public status projection even
    // when a connection has accumulated many historical model/role combinations.
    const rows = yield* sql<{
      connectionId: string;
      role: string;
      requestedModel: string;
      taskId: string;
      attemptId: string;
      state: string;
      native: string | null;
      connection: string;
      terminal: string | null;
    }>`WITH observations AS (
      SELECT json_extract(t.body, '$.route.connectionId') AS connectionId,
        json_extract(t.body, '$.role') AS role, json_extract(t.body, '$.route.model') AS requestedModel,
        t.id AS taskId, a.id AS attemptId, a.state AS state, json_extract(a.body, '$.native') AS native,
        c.body AS connection,
        (SELECT e.body FROM review_events e WHERE e.review_id = t.review_id
          AND json_extract(e.body, '$.payload.taskId') = t.id
          AND json_extract(e.body, '$.type') IN ('task.completed', 'task.limited')
          ORDER BY e.sequence DESC LIMIT 1) AS terminal,
        row_number() OVER (PARTITION BY json_extract(t.body, '$.route.connectionId'), json_extract(t.body, '$.route.model'), json_extract(t.body, '$.role') ORDER BY a.rowid DESC) AS position,
        a.rowid AS observationOrder
      FROM review_attempts a JOIN review_tasks t ON t.id = a.task_id
        JOIN review_configuration_connections c ON c.id = json_extract(t.body, '$.route.connectionId')
      WHERE json_extract(t.body, '$.route.nativeContract') = 'native-trusted-host-v1'
        AND json_extract(c.body, '$.nativeContract') = 'native-trusted-host-v1'
        AND c.id IN (SELECT value FROM json_each(${JSON.stringify(connectionIds)}))
    ) SELECT connectionId, role, requestedModel, taskId, attemptId, state, native, connection, terminal
      FROM observations WHERE position = 1 ORDER BY observationOrder DESC LIMIT 512`;
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const connection = yield* parse(TrustedBindingRow, row.connection);
        const native =
          row.native === null ? null : yield* parse(C.NativeExecutionFacts, row.native);
        const terminal = row.terminal === null ? null : yield* parse(C.ReviewEvent, row.terminal);
        if (
          native &&
          (native.taskId !== row.taskId ||
            native.attemptId !== row.attemptId ||
            native.connectionIdentity !== connection.identity ||
            native.providerInstanceId !== connection.providerInstanceId ||
            native.providerBindingIdentity !== connection.providerBindingIdentity ||
            native.expectedRuntimeVersion !== connection.expectedRuntimeVersion ||
            native.expectedExecutableDigest !== connection.executableDigest)
        )
          return yield* nativeConflict(
            "The retained compatibility observation differs from its producing binding.",
          );
        const compatible =
          row.state === "completed" &&
          native?.initialization === "accepted" &&
          native.spawn === "attempted" &&
          native.reservationSequence !== null &&
          native.descriptorId !== null &&
          native.compatibilityEvidenceId !== null &&
          native.measuredExecutableDigest === connection.executableDigest &&
          native.observedRuntimeVersion === native.expectedRuntimeVersion &&
          native.cwdMatched === true &&
          native.inventoryMatched === true &&
          native.mcpSource === "dynamic" &&
          native.terminal === "normal" &&
          native.localStop === "confirmed-owned-resources" &&
          native.childExited &&
          native.endpointClosed &&
          native.toolsSettled &&
          native.streamsClosed &&
          !native.disposalDeadlineExceeded &&
          native.actualModel !== null &&
          native.actualModel !== "unknown";
        return yield* decode(C.NativeCompatibilitySummary, {
          connectionId: row.connectionId,
          role: row.role,
          requestedModel: isNativeIdentifier(row.requestedModel) ? row.requestedModel : "unknown",
          checkedAt: native?.checkedAt ?? terminal?.at ?? null,
          state: compatible
            ? "compatible-at-last-attempt"
            : terminal?.payload.code === "NATIVE_UNAVAILABLE" && native?.spawn !== "attempted"
              ? "unsupported"
              : ["failed", "cancelled", "uncertain"].includes(row.state)
                ? "failed"
                : "unverified",
          native,
        });
      }),
    );
  }, Effect.mapError(mapError));
  const listDispatches = Effect.fn("ReviewStore.listDispatches")(function* (id: C.ReviewId) {
    const rows = yield* sql<{
      reviewId: string;
      sequence: number;
      state: string;
    }>`SELECT review_id AS reviewId, sequence, state FROM review_dispatches WHERE review_id = ${id} ORDER BY sequence`;
    return yield* Effect.forEach(rows, (row) => decode(DispatchIntent, row));
  }, Effect.mapError(mapError));
  const recoverInterrupted = Effect.fn("ReviewStore.recoverInterrupted")(function* () {
    const attempts = yield* sql<{
      body: string;
    }>`SELECT body FROM review_attempts WHERE state = 'running'`;
    for (const row of attempts) {
      const attempt = yield* parse(StoredAttempt, row.body);
      const uncertain = { ...attempt, state: "uncertain" as const, remoteStop: "unknown" as const };
      yield* sql`UPDATE review_attempts SET state = 'uncertain', remote_stop = 'unknown', body = ${canonical(uncertain)} WHERE id = ${attempt.id}`;
    }
    const jobs = yield* sql<{
      body: string;
    }>`SELECT body FROM review_jobs WHERE state IN ('queued','running','cancelling')`;
    for (const row of jobs) {
      const job = yield* parse(C.ReviewJob, row.body);
      yield* sql`UPDATE review_jobs SET state = 'interrupted', body = ${canonical({ ...job, state: "interrupted" })} WHERE id = ${job.id}`;
      yield* sql`UPDATE review_dispatches SET state = 'interrupted' WHERE review_id = ${job.id} AND state IN ('pending','running')`;
    }
  }, transaction);
  const claimDispatch = Effect.fn("ReviewStore.claimDispatch")(function* (
    id: C.ReviewId,
    sequence: number,
  ) {
    const rows =
      yield* sql`UPDATE review_dispatches SET state = 'running' WHERE review_id = ${id} AND sequence = ${sequence} AND state = 'pending' AND EXISTS (SELECT 1 FROM review_jobs WHERE id = ${id} AND state IN ('queued','running')) RETURNING sequence`;
    return rows.length === 1;
  }, transaction);
  const completeDispatch = Effect.fn("ReviewStore.completeDispatch")(function* (
    id: C.ReviewId,
    sequence: number,
  ) {
    yield* sql`UPDATE review_dispatches SET state = 'completed' WHERE review_id = ${id} AND sequence = ${sequence} AND state = 'running'`;
  }, transaction);
  const listJobs = Effect.fn("ReviewStore.listJobs")(function* (
    options: {
      readonly repositoryIds?: ReadonlyArray<string>;
      readonly cursor?: string | null;
      readonly limit?: number;
    } = {},
  ) {
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200)
      return yield* error("invalid", "Page size must be between 1 and 200.", "limit");
    if (options.repositoryIds?.length === 0) return { jobs: [], nextCursor: null };
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_jobs WHERE id > ${options.cursor ?? ""} ${options.repositoryIds ? sql`AND ${sql.in("repository_id", options.repositoryIds)}` : sql``} ORDER BY id LIMIT ${limit + 1}`;
    const jobs = yield* Effect.forEach(rows.slice(0, limit), (row) => parse(C.ReviewJob, row.body));
    return { jobs, nextCursor: rows.length > limit ? jobs[jobs.length - 1]!.id : null };
  }, Effect.mapError(mapError));
  return ReviewStore.of({
    withInputRetention: (operation, assertActive) =>
      transaction(
        Effect.gen(function* () {
          const guard = Effect.try({
            try: assertActive,
            catch: () =>
              error("INPUT_STOP_UNAVAILABLE", "The task input no longer admits retained output."),
          });
          yield* guard;
          const value = yield* operation;
          yield* guard;
          return value;
        }),
      ),
    accept,
    findReceipt,
    get,
    findPreviousCompletedReview,
    updateJob,
    recoverInterrupted,
    putSnapshot,
    putArtifact,
    putTask,
    putAttempt,
    recordNativeProgress,
    recordT3ProviderProgress,
    completeDirectTask,
    completeNativeTask,
    completeT3ProviderTask,
    putCandidate,
    putObservation,
    putDecision,
    listAttempts,
    listNativeCompatibility,
    listDispatches,
    claimDispatch,
    completeDispatch,
    listJobs,
    append: (event) => transaction(appendRaw(event)),
    appendNext,
    reserveRequest,
    validateScannerTriage: (task, ids) =>
      validateScannerTriage(task, ids).pipe(Effect.mapError(mapError)),
    registerCheckIntent,
    getSnapshot: (id) =>
      read("review_snapshots", id, C.SourceSnapshot).pipe(Effect.mapError(mapError)),
    getArtifact: (id) =>
      read("review_artifacts", id, StoredArtifact).pipe(Effect.mapError(mapError)),
    listTasks: (id) => ordered("review_tasks", id, C.RoleTask).pipe(Effect.mapError(mapError)),
    listCandidates: (id) =>
      ordered("review_candidates", id, C.Candidate).pipe(Effect.mapError(mapError)),
    listObservations: (id) =>
      ordered("review_observations", id, C.CheckObservation).pipe(Effect.mapError(mapError)),
    listDecisions: (id) =>
      ordered("review_decisions", id, C.FindingDecision, "finding_id").pipe(
        Effect.mapError(mapError),
      ),
    events: (id) =>
      ordered("review_events", id, C.ReviewEvent, "sequence").pipe(Effect.mapError(mapError)),
  });
});
export const layer = Layer.effect(ReviewStore, make);
