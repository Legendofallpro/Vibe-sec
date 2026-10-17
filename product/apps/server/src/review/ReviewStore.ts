import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as C from "@t3tools/contracts";
import * as Result from "./worker/VitestResult.ts";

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
  nativePrivate: Schema.optionalKey(NativePrivateFacts),
});
export type StoredAttempt = typeof StoredAttempt.Type;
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
export const effectiveLimits = (job: Pick<C.ReviewJob, "input" | "profile">): C.ReviewLimits => {
  const limits = job.profile.limits;
  const requested = job.input.limits ?? limits;
  const jobMs = Math.min(
    limits.jobMs,
    requested.jobMs,
    job.input.mode === "automatic" ? 90000 : 900000,
  );
  return {
    jobMs,
    taskMs: Math.min(limits.taskMs, requested.taskMs, 300000, jobMs),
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
    readonly registerCheckIntent: (
      task: C.RoleTask,
      request: C.CheckRequest,
    ) => Effect.Effect<C.ReviewEvent, C.ReviewError>;
    readonly get: (id: C.ReviewId) => Effect.Effect<C.ReviewJob | null, C.ReviewError>;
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
    readonly listAttempts: (
      id: C.ReviewId,
    ) => Effect.Effect<ReadonlyArray<StoredAttempt>, C.ReviewError>;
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
      const deadline = Date.parse(started.at) + Math.min(task.remaining.taskMs, limits.taskMs);
      if (!Number.isFinite(deadline) || Date.now() >= deadline)
        return yield* error("TIME_LIMIT", "The registered task deadline is exhausted.");
    }
    return limits;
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
      (["investigation", "challenge"].includes(task.role) && focus.findingIds.length !== 1)
    )
      return yield* error("TASK_DENIED", "The role focus is not an exact registered binding.");
    for (const id of focus.findingIds) {
      const owners = yield* sql<{
        review_id: string;
      }>`SELECT review_id FROM review_candidates WHERE id = ${id}`;
      if (owners[0]?.review_id !== task.reviewId)
        return yield* error("ownership", "The focused candidate belongs to another review.");
    }
    return focus;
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
    yield* requireRegisteredFocus(task);
    const limits = yield* requireTaskDeadline(job, task);
    const limit = limits.modelRequests;
    if (task.remaining.modelRequests > limit)
      return yield* error("TASK_DENIED", "The task exceeds the accepted request limit.");
    if (["investigation", "challenge"].includes(task.role)) {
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
        if (
          producer &&
          ["investigation", "challenge"].includes(producer.role) &&
          producer.reviewId === job.id &&
          (yield* requireAssessmentFocus(producer)) === findingId
        )
          candidateRequests++;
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
    const requestId = Schema.decodeUnknownSync(C.ArtifactId)(`check-request-${request.checkId}`);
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
      [request.sourceArtifactId, ...(request.variantArtifactId ? [request.variantArtifactId] : [])],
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
      if (artifact.kind !== "source")
        return yield* error(
          "ownership",
          "Only source artifacts may precede review acceptance.",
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
    if (
      existing &&
      (existing.taskId !== attempt.taskId ||
        existing.requestDigest !== attempt.requestDigest ||
        (existing.state === "uncertain" && canonical(existing) !== canonical(attempt)))
    )
      return yield* error("conflict", "Attempt identity or uncertain outcome cannot be replaced.");
    yield* sql`INSERT INTO review_attempts (id, task_id, state, remote_stop, body) VALUES (${attempt.id}, ${attempt.taskId}, ${attempt.state}, ${attempt.remoteStop}, ${canonical(attempt)}) ON CONFLICT(id) DO UPDATE SET state = excluded.state, remote_stop = excluded.remote_stop, body = excluded.body`;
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
    accept,
    findReceipt,
    get,
    updateJob,
    recoverInterrupted,
    putSnapshot,
    putArtifact,
    putTask,
    putAttempt,
    putCandidate,
    putObservation,
    putDecision,
    listAttempts,
    listDispatches,
    claimDispatch,
    completeDispatch,
    listJobs,
    append: (event) => transaction(appendRaw(event)),
    appendNext,
    reserveRequest,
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
