import * as C from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import {
  isDeepSecurityServiceIdentityDigest,
  isDeepSecurityTargetIdentity,
} from "./DeepSecurityServiceIdentity.ts";

export class DeepSecurityStoreError extends Schema.TaggedError<DeepSecurityStoreError>()(
  "DeepSecurityStoreError",
  { reason: Schema.Literals(["storage", "malformed", "conflict", "closed", "unknown"]) },
) {
  override get message(): string {
    return `Deep security attempt records are unavailable (${this.reason}).`;
  }
}

/** The immutable service and target identity written with the attempt intent. */
export interface DeepSecurityAttemptIdentity {
  readonly serviceIdentity: string;
  readonly targetIdentity: string;
}

export interface StoredDeepSecurityAttempt {
  readonly request: C.DeepSecurityRequest;
  readonly status: C.DeepSecurityAttemptStatus;
  /** When the attempt was first recorded. */
  readonly startedAt: number;
  /** Null for historical rows written before identities were recorded. */
  readonly serviceIdentity: string | null;
  readonly targetIdentity: string | null;
}

export interface OpenDeepSecurityAttempts {
  readonly open: ReadonlyArray<StoredDeepSecurityAttempt>;
  /** Rows that cannot be trusted. The caller must keep holding capacity for each of them. */
  readonly unreadable: ReadonlyArray<string>;
}

/**
 * Durable attempt records. The intent is written once; every status change is appended.
 * Anything that does not decode, or does not agree with its own row, fails closed.
 */
export class DeepSecurityAttemptStore extends Context.Service<
  DeepSecurityAttemptStore,
  {
    /** Records the intent, its service identity and a `planned` status before anything external. */
    readonly begin: (
      request: C.DeepSecurityRequest,
      identity: DeepSecurityAttemptIdentity,
    ) => Effect.Effect<StoredDeepSecurityAttempt, DeepSecurityStoreError>;
    /** Appends a status. A finished attempt accepts nothing more. */
    readonly append: (
      status: C.DeepSecurityAttemptStatus,
    ) => Effect.Effect<void, DeepSecurityStoreError>;
    readonly get: (
      attemptId: C.DeepSecurityAttemptId,
    ) => Effect.Effect<StoredDeepSecurityAttempt | null, DeepSecurityStoreError>;
    readonly listOpen: () => Effect.Effect<OpenDeepSecurityAttempts, DeepSecurityStoreError>;
    /** Every attempt recorded for one review, finished or not, oldest first. */
    readonly listForReview: (
      reviewId: C.ReviewId,
    ) => Effect.Effect<ReadonlyArray<StoredDeepSecurityAttempt>, DeepSecurityStoreError>;
  }
>()("t3/review/security/deep/DeepSecurityAttemptStore") {}

const MAX_BODY_BYTES = 64 * 1024;
const isStoreError = Schema.is(DeepSecurityStoreError);
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeRequest = Schema.decodeUnknownOption(Schema.fromJsonString(C.DeepSecurityRequest));
const decodeAppendedStatus = Schema.decodeUnknownEffect(C.DeepSecurityAttemptStatus);
const decodeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(C.DeepSecurityAttemptStatus));

interface AttemptRow {
  readonly attempt_id: string;
  readonly review_id: string;
  readonly marker: string;
  readonly body: string;
  readonly service_identity: string | null;
  readonly target_identity: string | null;
}
interface TransitionRow {
  readonly seq: number;
  readonly attempt_id: string;
  readonly phase: string;
  readonly at: number;
  readonly body: string;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fail = (reason: DeepSecurityStoreError["reason"]) => new DeepSecurityStoreError({ reason });
  const mapError = (cause: unknown) => (isStoreError(cause) ? cause : fail("storage"));

  /** Returns null when the stored rows are not trustworthy. */
  const assemble = (
    attempt: AttemptRow,
    transitions: ReadonlyArray<TransitionRow>,
  ): StoredDeepSecurityAttempt | null => {
    if (Buffer.byteLength(attempt.body) > MAX_BODY_BYTES) return null;
    const request = decodeRequest(attempt.body);
    if (request._tag !== "Some") return null;
    const value = request.value;
    if (
      value.attemptId !== attempt.attempt_id ||
      value.marker !== attempt.marker ||
      value.reviewId !== attempt.review_id ||
      (attempt.service_identity !== null &&
        !isDeepSecurityServiceIdentityDigest(attempt.service_identity)) ||
      (attempt.target_identity !== null && !isDeepSecurityTargetIdentity(attempt.target_identity))
    ) {
      return null;
    }
    const first = transitions[0];
    let last: C.DeepSecurityAttemptStatus | null = null;
    for (const row of transitions) {
      if (Buffer.byteLength(row.body) > MAX_BODY_BYTES) return null;
      const status = decodeStatus(row.body);
      if (
        status._tag !== "Some" ||
        status.value.attemptId !== attempt.attempt_id ||
        status.value.phase !== row.phase ||
        row.attempt_id !== attempt.attempt_id ||
        (last === null ? status.value.phase !== "planned" : last.phase === "finished")
      ) {
        return null;
      }
      last = status.value;
    }
    if (first === undefined || last === null) return null;
    return {
      request: value,
      status: last,
      startedAt: first.at,
      serviceIdentity: attempt.service_identity,
      targetIdentity: attempt.target_identity,
    };
  };

  const load = (attemptId: string) =>
    Effect.gen(function* () {
      const attempts =
        yield* sql<AttemptRow>`SELECT attempt_id, review_id, marker, body, service_identity, target_identity FROM review_deep_security_attempts WHERE attempt_id = ${attemptId}`;
      if (attempts[0] === undefined) return null;
      const transitions =
        yield* sql<TransitionRow>`SELECT seq, attempt_id, phase, at, body FROM review_deep_security_transitions WHERE attempt_id = ${attemptId} ORDER BY seq`;
      const assembled = assemble(attempts[0], transitions);
      return assembled === null ? yield* fail("malformed") : assembled;
    });

  const begin: DeepSecurityAttemptStore["Service"]["begin"] = (request, identity) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          if (
            !isDeepSecurityServiceIdentityDigest(identity.serviceIdentity) ||
            !isDeepSecurityTargetIdentity(identity.targetIdentity)
          ) {
            return yield* fail("malformed");
          }
          const body = encode(request);
          const existing =
            yield* sql<AttemptRow>`SELECT attempt_id, review_id, marker, body, service_identity, target_identity FROM review_deep_security_attempts WHERE attempt_id = ${request.attemptId}`;
          if (existing[0] !== undefined) {
            if (
              existing[0].body !== body ||
              existing[0].service_identity !== identity.serviceIdentity ||
              existing[0].target_identity !== identity.targetIdentity
            ) {
              return yield* fail("conflict");
            }
            const stored = yield* load(request.attemptId);
            return stored ?? (yield* fail("malformed"));
          }
          const now = yield* Clock.currentTimeMillis;
          const status: C.DeepSecurityAttemptStatus = {
            attemptId: request.attemptId,
            phase: "planned",
            flowRef: null,
            capacityReleased: false,
          };
          yield* sql`INSERT INTO review_deep_security_attempts (attempt_id, review_id, marker, body, service_identity, target_identity) VALUES (${request.attemptId}, ${request.reviewId}, ${request.marker}, ${body}, ${identity.serviceIdentity}, ${identity.targetIdentity})`;
          yield* sql`INSERT INTO review_deep_security_transitions (attempt_id, phase, at, body) VALUES (${request.attemptId}, ${status.phase}, ${now}, ${encode(status)})`;
          return {
            request,
            status,
            startedAt: now,
            serviceIdentity: identity.serviceIdentity,
            targetIdentity: identity.targetIdentity,
          };
        }),
      )
      .pipe(Effect.mapError(mapError));

  const append: DeepSecurityAttemptStore["Service"]["append"] = (input) =>
    Effect.gen(function* () {
      const status = yield* decodeAppendedStatus(input).pipe(
        Effect.mapError(() => fail("malformed")),
      );
      const now = yield* Clock.currentTimeMillis;
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const stored = yield* load(status.attemptId);
          if (stored === null) return yield* fail("unknown");
          if (stored.status.phase === "finished") return yield* fail("closed");
          yield* sql`INSERT INTO review_deep_security_transitions (attempt_id, phase, at, body) VALUES (${status.attemptId}, ${status.phase}, ${now}, ${encode(status)})`;
        }),
      );
    }).pipe(Effect.mapError(mapError));

  const get: DeepSecurityAttemptStore["Service"]["get"] = (attemptId) =>
    load(attemptId).pipe(Effect.mapError(mapError));

  const listOpen: DeepSecurityAttemptStore["Service"]["listOpen"] = () =>
    Effect.gen(function* () {
      const attempts =
        yield* sql<AttemptRow>`SELECT attempt_id, review_id, marker, body, service_identity, target_identity FROM review_deep_security_attempts ORDER BY attempt_id`;
      const transitions =
        yield* sql<TransitionRow>`SELECT seq, attempt_id, phase, at, body FROM review_deep_security_transitions ORDER BY seq`;
      const byAttempt = new Map<string, Array<TransitionRow>>();
      for (const row of transitions) {
        byAttempt.set(row.attempt_id, [...(byAttempt.get(row.attempt_id) ?? []), row]);
      }
      const known = new Set(attempts.map((row) => row.attempt_id));
      const open: Array<StoredDeepSecurityAttempt> = [];
      const unreadable: Array<string> = [];
      for (const row of attempts) {
        const assembled = assemble(row, byAttempt.get(row.attempt_id) ?? []);
        if (assembled === null) unreadable.push(row.attempt_id);
        else if (assembled.status.phase !== "finished" || !assembled.status.capacityReleased)
          open.push(assembled);
      }
      // History without an intent row cannot be trusted either.
      for (const id of byAttempt.keys()) if (!known.has(id)) unreadable.push(id);
      return { open, unreadable };
    }).pipe(Effect.mapError(mapError));

  const listForReview: DeepSecurityAttemptStore["Service"]["listForReview"] = (reviewId) =>
    Effect.gen(function* () {
      const attempts =
        yield* sql<AttemptRow>`SELECT attempt_id, review_id, marker, body, service_identity, target_identity FROM review_deep_security_attempts WHERE review_id = ${reviewId} ORDER BY rowid`;
      const found: Array<StoredDeepSecurityAttempt> = [];
      for (const row of attempts) {
        // A row that cannot be trusted fails the whole read rather than being skipped.
        const stored = yield* load(row.attempt_id);
        if (stored === null) return yield* fail("malformed");
        found.push(stored);
      }
      return found;
    }).pipe(Effect.mapError(mapError));

  return DeepSecurityAttemptStore.of({ begin, append, get, listOpen, listForReview });
});

export const layer = Layer.effect(DeepSecurityAttemptStore, make);
