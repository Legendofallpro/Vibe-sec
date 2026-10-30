import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import { ReviewError } from "../../../../packages/contracts/src/review/contracts.ts";
import { Context, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Reviews from "./ReviewStore.ts";
import * as Projection from "./ReviewCapabilityProjection.ts";
import * as Result from "./worker/VitestResult.ts";

const error = (code = "CAPABILITY_STORAGE") =>
  new ReviewError({
    code,
    message: "Retained capability evidence is unavailable.",
    field: null,
    retry: "none",
  });
export class ReviewCapabilityStore extends Context.Service<
  ReviewCapabilityStore,
  {
    readonly bindAttempt: (binding: C.AttemptCapabilityBinding) => Effect.Effect<void, ReviewError>;
    readonly getAttemptBinding: (
      attemptId: string,
    ) => Effect.Effect<C.AttemptCapabilityBinding | null, ReviewError>;
    readonly appendEvidence: (record: C.CapabilityRecord) => Effect.Effect<void, ReviewError>;
    readonly listForKey: (
      keyDigest: string,
    ) => Effect.Effect<ReadonlyArray<C.CapabilityRecord>, ReviewError>;
  }
>()("t3/review/ReviewCapabilityStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const reviews = yield* Reviews.ReviewStore;
  const decode = Schema.decodeUnknownEffect(C.CapabilityRecord);
  const mapError = (cause: unknown) => (cause instanceof ReviewError ? cause : error());
  const agreement = Effect.fnUntraced(function* (record: C.CapabilityRecord) {
    const saved = yield* configuration.getConnection(record.key.connectionId);
    if (
      !saved ||
      Result.canonicalJson(yield* Key.deriveKey(saved.value, record.key.model, record.key.role)) !==
        Result.canonicalJson(record.key)
    )
      return yield* error("CAPABILITY_INVALID");
    const declared = Key.declaration(saved.value).advertised;
    if (
      !record.advertised.every((name) => declared.includes(name)) ||
      !record.observed.every((name) => record.advertised.includes(name))
    )
      return yield* error("CAPABILITY_INVALID");
  });
  const appendEvidence = Effect.fn("ReviewCapabilityStore.appendEvidence")(function* (
    input: C.CapabilityRecord,
  ) {
    const record = yield* decode(input).pipe(Effect.mapError(() => error("CAPABILITY_INVALID")));
    if (record.source === "live") return yield* error("CAPABILITY_LIVE_UNAVAILABLE");
    yield* agreement(record);
    const body = Result.canonicalJson(record);
    const digest = Key.keyDigest(record.key);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const existing = yield* sql<{
          body: string;
          key_digest: string;
        }>`SELECT body, key_digest FROM review_connection_capabilities WHERE id = ${record.id}`;
        if (existing[0]) {
          if (existing[0].body !== body || existing[0].key_digest !== digest)
            return yield* error("CAPABILITY_CONFLICT");
          return;
        }
        yield* sql`INSERT INTO review_connection_capabilities (id, key_digest, body) VALUES (${record.id}, ${digest}, ${body})`;
      }),
    );
  }, Effect.mapError(mapError));
  const listForKey = Effect.fn("ReviewCapabilityStore.listForKey")(function* (digest: string) {
    if (!/^[a-f0-9]{64}$/.test(digest)) return yield* error("CAPABILITY_INVALID");
    const rows = yield* sql<{
      id: string;
      key_digest: string;
      body: string;
    }>`SELECT id, key_digest, body FROM review_connection_capabilities WHERE key_digest = ${digest} ORDER BY id LIMIT 513`;
    if (rows.length > 512) return yield* error("CAPABILITY_LIMIT");
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        if (Buffer.byteLength(row.body) > 65536) return yield* error();
        const raw = yield* Effect.try({
          try: () => JSON.parse(row.body) as unknown,
          catch: () => error(),
        });
        const record = yield* decode(raw).pipe(Effect.mapError(() => error()));
        if (row.id !== record.id || row.key_digest !== Key.keyDigest(record.key))
          return yield* error();
        yield* agreement(record).pipe(Effect.mapError(() => error()));
        return record;
      }),
    );
  }, Effect.mapError(mapError));
  const decodeBinding = Schema.decodeUnknownEffect(C.AttemptCapabilityBinding);
  const equal = (left: unknown, right: unknown) =>
    Result.canonicalJson(left) === Result.canonicalJson(right);
  // Historical association checks immutable producing values, never today's adapter/declaration.
  const bindingAuthority = Effect.fnUntraced(function* (binding: C.AttemptCapabilityBinding) {
    const job = yield* reviews.get(binding.reviewId);
    const task = (yield* reviews.listTasks(binding.reviewId)).find(
      (task) => task.id === binding.taskId,
    );
    const attempt = (yield* reviews.listAttempts(binding.reviewId)).find(
      (attempt) => attempt.id === binding.attemptId,
    );
    if (
      !job ||
      !task ||
      !attempt ||
      attempt.taskId !== task.id ||
      task.snapshotId !== job.snapshotId ||
      binding.requestDigest !== attempt.requestDigest ||
      binding.requestDigest !== Result.digest(Result.canonicalJson(task))
    )
      return yield* error("CAPABILITY_BINDING_INVALID");
    const profile = yield* configuration.getProfile(job.input.profileId, job.input.profileVersion);
    if (!profile || !equal(profile.value.profile, job.profile))
      return yield* error("CAPABILITY_BINDING_INVALID");
    const route = profile.value.profile.routes[task.role];
    const fallback = route.fallback ? { ...route.fallback, fallback: null } : null;
    if (!equal(task.route, route) && !equal(task.route, fallback))
      return yield* error("CAPABILITY_BINDING_INVALID");
    const saved = yield* configuration.getConnection(task.route.connectionId);
    const primary = yield* configuration.getConnection(route.connectionId);
    const secondary = route.fallback
      ? yield* configuration.getConnection(route.fallback.connectionId)
      : null;
    if (
      !saved ||
      !primary ||
      (route.fallback && !secondary) ||
      !Configuration.routeContractsMatch(route, primary.value, secondary?.value ?? null)
    )
      return yield* error("CAPABILITY_BINDING_INVALID");
    const value = saved.value;
    const { id: _id, identity: _identity, label: _label, ...policy } = value;
    const key = binding.key;
    if (
      key.connectionId !== value.id ||
      key.configurationIdentity !== value.identity ||
      key.model !== task.route.model ||
      key.role !== task.role ||
      key.optionsDigest !== Result.digest(Result.canonicalJson(task.route.options)) ||
      key.endpointDigest !== ("endpoint" in value ? Result.digest(value.endpoint) : null) ||
      key.routingDigest !==
        (value.kind === "chat-completions" && value.dialect === "openrouter-strict-v1"
          ? Result.digest(Result.canonicalJson(value.routing))
          : null) ||
      key.runtimePolicyDigest !==
        (value.kind === "claude-native" || value.kind === "t3-provider"
          ? Result.digest(Result.canonicalJson(policy))
          : null)
    )
      return yield* error("CAPABILITY_BINDING_INVALID");
    return { task, attempt, connection: value };
  });
  const readBinding = Effect.fnUntraced(function* (attemptId: string) {
    const rows = yield* sql<{
      attempt_id: string;
      task_id: string;
      review_id: string;
      key_digest: string;
      body: string;
    }>`SELECT attempt_id, task_id, review_id, key_digest, body FROM review_attempt_capabilities WHERE attempt_id = ${attemptId}`;
    const row = rows[0];
    if (!row) return null;
    if (Buffer.byteLength(row.body) > 1048576) return yield* error();
    const raw = yield* Effect.try({
      try: () => JSON.parse(row.body) as unknown,
      catch: () => error(),
    });
    const binding = yield* decodeBinding(raw).pipe(Effect.mapError(() => error()));
    if (
      row.attempt_id !== binding.attemptId ||
      row.task_id !== binding.taskId ||
      row.review_id !== binding.reviewId ||
      row.key_digest !== binding.keyDigest ||
      binding.keyDigest !== Key.keyDigest(binding.key)
    )
      return yield* error();
    yield* bindingAuthority(binding).pipe(Effect.mapError(() => error()));
    return binding;
  });
  const getAttemptBinding = Effect.fn("ReviewCapabilityStore.getAttemptBinding")(
    function* (attemptId: string) {
      return yield* readBinding(attemptId);
    },
    Effect.mapError(() => error()),
  );
  const bindAttempt = Effect.fn("ReviewCapabilityStore.bindAttempt")(function* (
    input: C.AttemptCapabilityBinding,
  ) {
    const binding = yield* decodeBinding(input).pipe(
      Effect.mapError(() => error("CAPABILITY_BINDING_INVALID")),
    );
    if (binding.keyDigest !== Key.keyDigest(binding.key))
      return yield* error("CAPABILITY_BINDING_INVALID");
    const body = Result.canonicalJson(binding);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const existing = yield* readBinding(binding.attemptId);
        if (existing) {
          if (!equal(existing, binding)) return yield* error("CAPABILITY_CONFLICT");
          return;
        }
        const original = yield* bindingAuthority(binding);
        if (
          original.attempt.state !== "planned" ||
          !equal(
            binding.key,
            yield* Key.deriveKey(
              original.connection,
              original.task.route.model,
              original.task.role,
            ),
          )
        )
          return yield* error("CAPABILITY_BINDING_INVALID");
        if (
          (yield* reviews.events(binding.reviewId)).some(
            (event) =>
              (event.type === "task.dispatch" || event.type === "model.request-reserved") &&
              (event.payload.taskId === binding.taskId ||
                event.payload.attemptId === binding.attemptId),
          )
        )
          return yield* error("CAPABILITY_BINDING_INVALID");
        // Read precisely the captured provenance, so a concurrent later append cannot relabel it.
        const records = yield* Effect.forEach(binding.inspection.recordIds, (id) =>
          Effect.gen(function* () {
            const rows = yield* sql<{
              id: string;
              key_digest: string;
              body: string;
            }>`SELECT id, key_digest, body FROM review_connection_capabilities WHERE id = ${id}`;
            const row = rows[0];
            if (!row || Buffer.byteLength(row.body) > 65536)
              return yield* error("CAPABILITY_BINDING_INVALID");
            const raw = yield* Effect.try({
              try: () => JSON.parse(row.body) as unknown,
              catch: () => error("CAPABILITY_BINDING_INVALID"),
            });
            const record = yield* decode(raw).pipe(
              Effect.mapError(() => error("CAPABILITY_BINDING_INVALID")),
            );
            if (
              row.id !== record.id ||
              row.key_digest !== binding.keyDigest ||
              !equal(record.key, binding.key)
            )
              return yield* error("CAPABILITY_BINDING_INVALID");
            yield* agreement(record);
            return record;
          }),
        );
        if (
          !equal(
            binding.inspection,
            Projection.project(binding.key, Key.declaration(original.connection), records),
          )
        )
          return yield* error("CAPABILITY_BINDING_INVALID");
        yield* sql`INSERT INTO review_attempt_capabilities (attempt_id, task_id, review_id, key_digest, body) VALUES (${binding.attemptId}, ${binding.taskId}, ${binding.reviewId}, ${binding.keyDigest}, ${body})`;
      }),
    );
  }, Effect.mapError(mapError));
  return ReviewCapabilityStore.of({ appendEvidence, listForKey, bindAttempt, getAttemptBinding });
});
export const layer = Layer.effect(ReviewCapabilityStore, make);
