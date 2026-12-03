/*
 * Wire contract with the external service (pinned revision cffed94), from its retained Go
 * sources. Nothing here was run against a live service.
 *
 * Confirmed by those sources
 * - The API prefix is /api/v1 and the private routes need a token.
 * - Create is `POST /flows/` with a required `input` and required `provider`, answers HTTP 201
 *   with the created flow, and starts preparation asynchronously. There is no client
 *   idempotency key. A flow has no input field and no immutable marker, so a lost create
 *   cannot be reconciled to a flow: the attempt stays uncertain and is never posted again.
 * - Control is `PUT /flows/{id}` with an `action` of stop, finish, input, rename or report.
 *   Stop keeps the flow and its sandbox for later input. Finish cancels, closes tasks and then
 *   calls `executor.Release`, but the flow status is written `finished` before that release
 *   and release errors are reported only in the flow's own error. The container listing is
 *   database-backed. So neither a terminal status nor a container row proves that the owned
 *   sandbox was actually released. This adapter never releases capacity on that evidence.
 * - Flows left running or waiting are resumed by the service itself on its restart, so an
 *   attempt that was not confirmed stopped must be stopped again, not assumed gone.
 * - Task results are prose, not structured findings. Terminal logs carry a stream type and
 *   text. Event subscriptions are lossy, so this adapter only polls.
 *
 * Confirmed against a live v2.2.0 service on 2 December 2026
 * - Create answers 201 and the flow runs. The task and termlog listings reject a request
 *   without `page` (at least 1) and a `type` of filter, sort, init, page, size or count with
 *   HTTP 400, and refuse a `pageSize` above 1,000, so they are read as one `type=page` page.
 *
 * Used fail-closed because the sources do not establish it
 * - The token header: a standard bearer header is assumed.
 * - Closure: an attempt stays `quarantined` and keeps its capacity after a terminal read-back.
 *   Only a definite refusal or an attempt that never sent a create can be closed.
 * - `provider` has no configured value here, so no create is attempted without one.
 */
import * as C from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientRequest from "effect/unstable/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import {
  mapDeepSecurityOutput,
  sealCollectedRows,
  type DeepSecuritySealedRows,
  type DeepSecurityUpstreamRow,
} from "./DeepSecurityEvidence.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";
import * as Protocol from "./DeepSecurityProtocol.ts";
import { STREAM_LIMIT } from "../../worker/VitestResult.ts";
import {
  deepSecurityServiceIdentity,
  deepSecurityTargetIdentity,
} from "./DeepSecurityServiceIdentity.ts";
import * as Containers from "../../worker/ContainerController.ts";
import * as Worker from "./DeepSecurityWorker.ts";

export interface DeepSecuritySettings {
  readonly baseUrl: string;
  /** Authenticates Vibe-sec to the service. It is never part of anything sent as input. */
  readonly apiToken: Redacted.Redacted<string> | undefined;
  /**
   * The registered service provider name required by the pinned create call. Without it no
   * create is attempted, so an attempt fails closed instead of guessing a model route.
   */
  readonly provider?: string | undefined;
  /** Declared image digest. Absent means the profile is unpinned and must not be used. */
  readonly imageDigest?: string | undefined;
  readonly requestTimeoutMs: number;
  readonly pollIntervalMs: number;
  readonly maxPollFailures: number;
  /** Byte limit for small control responses. Output reads use the request's own budget. */
  readonly maxControlBytes: number;
  readonly closeReadback: { readonly attempts: number; readonly intervalMs: number };
}

/** None means the feature is off. It is the default. */
export class DeepSecurityConfig extends Context.Service<
  DeepSecurityConfig,
  Option.Option<DeepSecuritySettings>
>()("t3/review/security/deep/DeepSecurityHttpAdapter/DeepSecurityConfig") {}

/** Settings exist only when the feature is explicitly enabled with a plain http(s) base url. */
export const resolveDeepSecuritySettings = (input: {
  readonly enabled: boolean;
  readonly baseUrl: string | undefined;
  readonly apiToken: Redacted.Redacted<string> | undefined;
  readonly imageDigest?: string | undefined;
}): Option.Option<DeepSecuritySettings> => {
  if (!input.enabled || input.baseUrl === undefined) return Option.none();
  const parsed = URL.parse(input.baseUrl);
  if (
    parsed === null ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    return Option.none();
  }
  return Option.some({
    baseUrl: `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "")}`,
    apiToken: input.apiToken,
    imageDigest: input.imageDigest,
    requestTimeoutMs: 10_000,
    pollIntervalMs: 2_000,
    maxPollFailures: 5,
    maxControlBytes: 64 * 1024,
    closeReadback: { attempts: 5, intervalMs: 1_000 },
  });
};

/** Anything not listed here is treated as still alive. */
const TERMINAL_STATUSES = Protocol.TERMINAL_FLOW_STATUSES;

type Outcome =
  | { readonly _tag: "Lost" }
  | {
      readonly _tag: "Response";
      readonly status: number;
      readonly text: string;
      readonly truncated: boolean;
    };
const LOST: Outcome = { _tag: "Lost" };

interface AttemptRecord {
  readonly request: C.DeepSecurityRequest;
  readonly lock: Semaphore.Semaphore;
  readonly serviceIdentity: string | null;
  readonly targetIdentity: string | null;
  status: C.DeepSecurityAttemptStatus;
  startedAt: number;
}

const readBounded = (response: HttpClientResponse.HttpClientResponse, limit: number) =>
  response.stream.pipe(
    Stream.mapAccum(
      () => 0,
      (seen: number, chunk: Uint8Array) => {
        const total = seen + chunk.length;
        return [total, [{ chunk, total }]] as const;
      },
    ),
    Stream.takeUntil(({ total }) => total > limit),
    Stream.runCollect,
    Effect.map((parts) => {
      const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.chunk.length, 0));
      let offset = 0;
      for (const { chunk } of parts) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      const truncated = bytes.length > limit;
      return { text: new TextDecoder().decode(bytes.subarray(0, limit)), truncated };
    }),
  );

const decodeOutcome = <A>(
  outcome: Outcome,
  expectedStatus: number,
  decode: (text: string) => Option.Option<A>,
) =>
  outcome._tag === "Response" && outcome.status === expectedStatus && !outcome.truncated
    ? decode(outcome.text)
    : Option.none<A>();

const buildInput = (request: C.DeepSecurityRequest) =>
  [
    request.marker,
    "Explore an authorization boundary and stay strictly inside the target.",
    `Target: ${request.scope.targetUrl}`,
    `Registered actors: ${request.scope.actorIds.join(", ")}`,
    `Question: ${request.scope.question}`,
    "Authenticate only as the registered actors through the target's own sign-in.",
    "Report each concrete observation on its own line as: METHOD /path as <actor>: what happened.",
  ].join("\n");

const make = Effect.gen(function* () {
  const config = yield* DeepSecurityConfig;
  if (Option.isNone(config)) return Worker.disabledWorker;
  const settings = config.value;
  const client = yield* HttpClient.HttpClient;
  // Without durable records and shared capacity nothing may start, so the worker stays disabled.
  const durable = yield* Effect.serviceOption(Store.DeepSecurityAttemptStore);
  const shared = yield* Effect.serviceOption(Containers.ExecutionCapacity);
  if (Option.isNone(durable) || Option.isNone(shared)) return Worker.disabledWorker;
  const store = durable.value;
  const capacity = shared.value;
  const identity = deepSecurityServiceIdentity({
    baseUrl: settings.baseUrl,
    provider: settings.provider,
    imageDigest: settings.imageDigest,
  });
  const targetIdentityOf = (request: C.DeepSecurityRequest) =>
    deepSecurityTargetIdentity({
      targetId: request.targetId,
      snapshotId: request.snapshotId,
    });
  const attempts = new Map<string, AttemptRecord>();
  const registry = Semaphore.makeUnsafe(1);
  const storage = (cause: Store.DeepSecurityStoreError) =>
    new Worker.DeepSecurityServiceError({ reason: "storage", cause });

  /**
   * A historical row has no identity and a changed profile no longer matches its own. Both must
   * stop all contact without closing the attempt, so capacity stays reserved for an operator.
   */
  const identityProblem = (record: AttemptRecord): C.DeepSecurityAttemptReason | null => {
    if (record.serviceIdentity === null) return "service-identity-missing";
    if (identity.digest === null || record.serviceIdentity !== identity.digest) {
      return "service-identity-changed";
    }
    if (record.targetIdentity === null) return "target-identity-missing";
    if (record.targetIdentity !== targetIdentityOf(record.request)) {
      return "target-identity-changed";
    }
    return null;
  };

  const send = (method: "GET" | "POST" | "PUT", path: string, body: unknown, limit: number) => {
    const url = `${settings.baseUrl}${path}`;
    const base =
      method === "GET"
        ? HttpClientRequest.get(url)
        : method === "POST"
          ? HttpClientRequest.post(url)
          : HttpClientRequest.put(url);
    const withHeaders = HttpClientRequest.acceptJson(
      settings.apiToken === undefined
        ? base
        : HttpClientRequest.bearerToken(base, Redacted.value(settings.apiToken)),
    );
    const prepared =
      body === undefined ? withHeaders : HttpClientRequest.bodyJsonUnsafe(withHeaders, body);
    return client.execute(prepared).pipe(
      Effect.flatMap((response) =>
        readBounded(response, limit).pipe(
          Effect.map((read): Outcome => ({ _tag: "Response", status: response.status, ...read })),
        ),
      ),
      Effect.scoped,
      Effect.timeout(Duration.millis(settings.requestTimeoutMs)),
      Effect.match({ onFailure: () => LOST, onSuccess: (outcome) => outcome }),
    );
  };

  const sleep = (ms: number) => Effect.sleep(Duration.millis(ms));

  // One execution footprint (two slots, like a target plus its worker) per attempt, from before
  // the create call until a terminal read-back. An acknowledgement alone never releases it. A
  // slot that has to wait is still queued, so a restart cannot let new work take the place of an
  // unresolved attempt.
  interface Hold {
    readonly lease: Deferred.Deferred<string, C.ReviewError>;
    readonly fiber: Fiber.Fiber<void>;
  }
  const holds = new Map<string, Hold>();
  const holdSlot = (key: string) =>
    Effect.gen(function* () {
      const existing = holds.get(key);
      if (existing !== undefined) return existing;
      const lease = yield* Deferred.make<string, C.ReviewError>();
      const acquire = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const id = yield* restore(capacity.acquireContainer(2));
          yield* capacity
            .bindContainer(id, `deep-security:${key}`)
            .pipe(Effect.tapError(() => Effect.ignore(capacity.releaseContainer(id))));
          yield* Deferred.succeed(lease, id);
        }).pipe(
          Effect.catch((error) => Deferred.fail(lease, error)),
          Effect.asVoid,
        ),
      );
      const fiber = yield* Effect.forkDetach(acquire);
      const hold = { lease, fiber };
      holds.set(key, hold);
      return hold;
    });
  const awaitSlot = (key: string) =>
    holdSlot(key).pipe(
      Effect.flatMap((hold) => Deferred.await(hold.lease)),
      Effect.mapError(() => new Worker.DeepSecurityServiceError({ reason: "capacity" })),
    );
  const releaseSlot = (key: string) =>
    Effect.gen(function* () {
      const hold = holds.get(key);
      if (hold === undefined) return;
      holds.delete(key);
      yield* Fiber.interrupt(hold.fiber);
      const lease = yield* Deferred.isDone(hold.lease).pipe(
        Effect.flatMap((done) =>
          done ? Effect.option(Deferred.await(hold.lease)) : Effect.succeed(Option.none<string>()),
        ),
      );
      if (Option.isSome(lease)) yield* Effect.ignore(capacity.releaseContainer(lease.value));
    });

  /** The record is written before the in-memory status moves, so a failed write moves nothing. */
  const setStatus = (
    record: AttemptRecord,
    phase: C.DeepSecurityAttemptPhase,
    patch: {
      readonly flowRef?: string | null;
      readonly capacityReleased?: boolean;
      readonly reason?: C.DeepSecurityAttemptReason;
    } = {},
  ) =>
    Effect.gen(function* () {
      const next: C.DeepSecurityAttemptStatus = {
        attemptId: record.status.attemptId,
        phase,
        flowRef: patch.flowRef === undefined ? record.status.flowRef : patch.flowRef,
        capacityReleased: patch.capacityReleased ?? false,
        ...(patch.reason === undefined ? {} : { reason: patch.reason }),
      };
      yield* store.append(next).pipe(Effect.mapError(storage));
      record.status = next;
      if (next.capacityReleased) yield* releaseSlot(next.attemptId);
      return next;
    });

  /** Rebuilds a record from durable state and makes sure an open attempt holds its slot. */
  const adopt = (stored: Store.StoredDeepSecurityAttempt) =>
    Effect.gen(function* () {
      const record: AttemptRecord = {
        request: stored.request,
        lock: Semaphore.makeUnsafe(1),
        serviceIdentity: stored.serviceIdentity,
        targetIdentity: stored.targetIdentity,
        status: stored.status,
        startedAt: stored.startedAt,
      };
      attempts.set(stored.request.attemptId, record);
      if (!stored.status.capacityReleased) yield* holdSlot(stored.request.attemptId);
      return record;
    });

  const lookup = (attemptId: C.DeepSecurityAttemptId) =>
    registry.withPermits(1)(
      Effect.gen(function* () {
        const known = attempts.get(attemptId);
        if (known !== undefined) return known;
        const stored = yield* store.get(attemptId).pipe(Effect.mapError(storage));
        if (stored === null) {
          return yield* new Worker.DeepSecurityUnknownAttemptError({ attemptId });
        }
        return yield* adopt(stored);
      }),
    );

  const readStatus = (flowRef: string) =>
    send("GET", `/api/v1/flows/${flowRef}`, undefined, settings.maxControlBytes).pipe(
      Effect.map((outcome) => {
        const parsed = decodeOutcome(outcome, 200, Protocol.decodeFlow);
        if (Option.isNone(parsed) || String(parsed.value.data.id) !== flowRef) {
          return Option.none<{ readonly terminal: boolean }>();
        }
        return Option.some({ terminal: TERMINAL_STATUSES.has(parsed.value.data.status) });
      }),
    );

  const start: Worker.DeepSecurityWorker["Service"]["start"] = (request) =>
    Effect.gen(function* () {
      // An unpinned image or an incomplete profile is never admitted, even when every other
      // setting looks usable. Nothing is persisted or sent in that case.
      const serviceIdentity = identity.digest;
      if (!identity.available || serviceIdentity === null) {
        return yield* new Worker.DeepSecurityServiceError({ reason: "configuration" });
      }
      const found = yield* registry.withPermits(1)(
        Effect.gen(function* () {
          const known = attempts.get(request.attemptId);
          if (known !== undefined) return { record: known, created: false };
          const stored = yield* store.get(request.attemptId).pipe(Effect.mapError(storage));
          if (stored !== null) return { record: yield* adopt(stored), created: false };
          const record: AttemptRecord = {
            request,
            lock: Semaphore.makeUnsafe(1),
            serviceIdentity,
            targetIdentity: targetIdentityOf(request),
            status: {
              attemptId: request.attemptId,
              phase: "planned",
              flowRef: null,
              capacityReleased: false,
            },
            startedAt: 0,
          };
          attempts.set(request.attemptId, record);
          return { record, created: true };
        }),
      );
      const record = found.record;
      return yield* record.lock.withPermits(1)(
        Effect.gen(function* () {
          if (record.status.phase === "finished") return record.status;
          // A stored attempt that cannot prove the current profile is never resumed, and is
          // quarantined without a request. Its slots remain held.
          const problem = identityProblem(record);
          if (problem !== null) {
            if (record.status.phase === "quarantined" && record.status.reason === problem) {
              return record.status;
            }
            return yield* setStatus(record, "quarantined", { reason: problem });
          }
          // A second start, or one after a restart, never creates again. A `planned` record has
          // not sent a create, so a retried start may safely resume it (for example after the
          // caller was interrupted while it waited for capacity).
          if (!found.created && record.status.phase !== "planned") return record.status;
          // Persist the intent before the capacity wait, so a queued attempt is visible as
          // `waiting`; `begin` is idempotent for a resumed planned attempt.
          const closeWithoutStart = Effect.gen(function* () {
            attempts.delete(request.attemptId);
            yield* releaseSlot(request.attemptId).pipe(Effect.ignore);
            yield* store
              .append({
                attemptId: request.attemptId,
                phase: "finished",
                flowRef: record.status.flowRef,
                capacityReleased: true,
              })
              .pipe(Effect.ignore);
          });
          const abandon = <E>(error: E) =>
            Effect.suspend(() => closeWithoutStart.pipe(Effect.andThen(Effect.fail(error))));
          // The pinned create requires a registered provider. Without one nothing is attempted,
          // because a create that cannot name its model route is not a valid admitted attempt.
          const provider = settings.provider?.trim();
          if (provider === undefined || provider.length === 0 || provider.length > 70) {
            return yield* abandon(new Worker.DeepSecurityServiceError({ reason: "configuration" }));
          }
          const stored = yield* store
            .begin(request, {
              serviceIdentity,
              targetIdentity: targetIdentityOf(request),
            })
            .pipe(Effect.mapError(storage), Effect.catch(abandon));
          record.startedAt = stored.startedAt;
          // Both slots first, then the marker-bearing create call. An interruption while queued
          // must not leak the queued footprint.
          yield* awaitSlot(request.attemptId).pipe(
            Effect.onInterrupt(() => closeWithoutStart.pipe(Effect.ignore)),
            Effect.catch(abandon),
          );
          yield* setStatus(record, "creating").pipe(Effect.catch(abandon));
          const outcome = yield* send(
            "POST",
            "/api/v1/flows/",
            { input: buildInput(request), provider },
            settings.maxControlBytes,
          );
          const created = decodeOutcome(outcome, 201, Protocol.decodeCreatedFlow);
          if (Option.isSome(created)) {
            return yield* setStatus(record, "running", { flowRef: String(created.value.data.id) });
          }
          if (outcome._tag === "Response" && outcome.status >= 400 && outcome.status < 500) {
            // A definite refusal: nothing was created, so there is nothing to hold.
            yield* setStatus(record, "finished", { capacityReleased: true });
            return yield* new Worker.DeepSecurityRequestRejectedError({
              attemptId: request.attemptId,
              httpStatus: outcome.status,
            });
          }
          // A flow carries no input and no immutable marker, so a lost or unreadable create
          // answer cannot be tied to a flow. Never post again: hold the attempt and its slots
          // as uncertain until an operator reconciles them.
          return yield* setStatus(record, "uncertain");
        }),
      );
    });

  /**
   * Stop, finish, then read back. A terminal status is not closure: the pinned service writes
   * it before `executor.Release`, and a failed release leaves no trace in the status. So a
   * stopped attempt stays `quarantined` and keeps its slots; only a definite refusal or an
   * attempt that never sent a create is `finished` with its capacity released.
   */
  const close = (record: AttemptRecord, afterRestart = false) =>
    record.lock.withPermits(1)(
      Effect.gen(function* () {
        if (record.status.phase === "finished") return record.status;
        // A missing or changed identity is never contacted: not to stop, finish or read back.
        // Quarantine keeps the full footprint reserved for reconciliation.
        const problem = identityProblem(record);
        if (problem !== null) {
          if (record.status.phase === "quarantined" && record.status.reason === problem) {
            return record.status;
          }
          return yield* setStatus(record, "quarantined", { reason: problem });
        }
        if (record.status.flowRef === null) {
          if (record.status.phase === "planned" && afterRestart) {
            // The intent is written before the create call, so a planned attempt never sent one.
            return yield* setStatus(record, "finished", { capacityReleased: true });
          }
          if (record.status.phase === "creating" || record.status.phase === "uncertain") {
            // The create may have reached the service and cannot be reconciled to a flow.
            return yield* setStatus(record, "uncertain");
          }
          if (!afterRestart) return record.status;
          // A stored phase with no flow and no create attempt cannot be tied to a flow either.
          return yield* setStatus(record, "uncertain");
        }
        const flowRef = record.status.flowRef;
        yield* setStatus(record, "stopping");
        // No report call: that would start new work while cancelling.
        yield* send(
          "PUT",
          `/api/v1/flows/${flowRef}`,
          { action: "stop" },
          settings.maxControlBytes,
        );
        yield* send(
          "PUT",
          `/api/v1/flows/${flowRef}`,
          { action: "finish" },
          settings.maxControlBytes,
        );
        let readBack = false;
        for (let round = 0; round < settings.closeReadback.attempts; round++) {
          if (round > 0) yield* sleep(settings.closeReadback.intervalMs);
          const seen = yield* readStatus(flowRef);
          if (Option.isSome(seen)) {
            readBack = true;
            if (seen.value.terminal) break;
            // A lost finish answer is asked again; the service answers success either way.
            if (round < settings.closeReadback.attempts - 1) {
              yield* send(
                "PUT",
                `/api/v1/flows/${flowRef}`,
                { action: "finish" },
                settings.maxControlBytes,
              );
            }
          }
        }
        // Either the flow is still alive or it is terminal without proof of resource release.
        // Both keep the full footprint reserved.
        return yield* setStatus(record, readBack ? "quarantined" : "uncertain");
      }),
    );

  const stop: Worker.DeepSecurityWorker["Service"]["stop"] = (attemptId) =>
    Effect.flatMap(lookup(attemptId), close);

  const progress: Worker.DeepSecurityWorker["Service"]["progress"] = (attemptId) =>
    Stream.unwrap(
      Effect.map(lookup(attemptId), (record) =>
        Stream.unfold({ first: true, failures: 0, done: false }, (state) =>
          Effect.gen(function* () {
            if (state.done) return undefined;
            if (!state.first) yield* sleep(settings.pollIntervalMs);
            const next = (status: C.DeepSecurityAttemptStatus, failures: number, done: boolean) =>
              [status, { first: false, failures, done }] as const;
            const problem = identityProblem(record);
            if (problem !== null) {
              const status =
                record.status.phase === "quarantined" && record.status.reason === problem
                  ? record.status
                  : yield* setStatus(record, "quarantined", { reason: problem });
              return next(status, 0, true);
            }
            const { phase, flowRef } = record.status;
            if (phase === "finished" || flowRef === null) {
              return next(record.status, 0, true);
            }
            const seen = yield* readStatus(flowRef);
            if (Option.isNone(seen)) {
              const failures = state.failures + 1;
              if (failures >= settings.maxPollFailures) {
                // A gap in tracking is never completion, and capacity stays held.
                return next(yield* setStatus(record, "uncertain"), failures, true);
              }
              return next(record.status, failures, false);
            }
            const now = yield* Clock.currentTimeMillis;
            if (
              seen.value.terminal ||
              now - record.startedAt >= record.request.budgets.deadlineMs
            ) {
              return next(yield* close(record), 0, true);
            }
            return next(record.status, 0, false);
          }),
        ).pipe(
          Stream.changesWith(
            (left, right) => left.phase === right.phase && left.flowRef === right.flowRef,
          ),
        ),
      ),
    );

  const collect: Worker.DeepSecurityWorker["Service"]["collect"] = (attemptId, context) =>
    Effect.gen(function* () {
      const record = yield* lookup(attemptId);
      // Output is never read for a review that does not own this attempt.
      if (record.request.reviewId !== context.reviewId) {
        return yield* new Worker.DeepSecurityServiceError({ reason: "configuration" });
      }
      // Output is never read from a service this attempt no longer belongs to.
      if (identityProblem(record) !== null) {
        return yield* new Worker.DeepSecurityServiceError({ reason: "configuration" });
      }
      const serviceIdentity = record.serviceIdentity;
      const targetIdentity = record.targetIdentity;
      if (serviceIdentity === null || targetIdentity === null) {
        return yield* new Worker.DeepSecurityServiceError({ reason: "configuration" });
      }
      const flowRef = record.status.flowRef;
      // The request's own output budget can never exceed the review's 1 MiB per-stream bound.
      const limit = Math.min(record.request.budgets.outputBytes, STREAM_LIMIT);
      const unreadable = (reason: "transport" | "status" | "malformed" | "configuration") =>
        new Worker.DeepSecurityServiceError({ reason });
      let terminal = false;
      let rows: ReadonlyArray<DeepSecurityUpstreamRow> = [];
      let flowId: number | null = null;

      const idOf = (raw: unknown): number | null => {
        if (raw === null || typeof raw !== "object") return null;
        const value = (raw as { readonly id?: unknown }).id;
        return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
      };
      const oversized = (raw: unknown, field: "result" | "text"): boolean => {
        if (raw === null || typeof raw !== "object") return false;
        const value = (raw as Record<string, unknown>)[field];
        return (
          typeof value === "string" && Buffer.byteLength(value) > Protocol.MAX_ARTIFACT_ROW_BYTES
        );
      };

      if (flowRef !== null) {
        const parsedFlow = Number(flowRef);
        if (!Number.isSafeInteger(parsedFlow) || parsedFlow <= 0) {
          return yield* unreadable("malformed");
        }
        const ownedFlow = parsedFlow;
        flowId = ownedFlow;
        const seen = yield* readStatus(flowRef);
        terminal = Option.isSome(seen) && seen.value.terminal;

        const readRows = (
          path: string,
          rowKind: C.DeepSecurityUpstreamRowKind,
          fallbackKind: C.DeepSecurityObservationKind,
          decodePage: (text: string) => Option.Option<ReadonlyArray<unknown>>,
          toRow: (raw: unknown, flow: number) => DeepSecurityUpstreamRow | "foreign",
        ): Effect.Effect<ReadonlyArray<DeepSecurityUpstreamRow>, Worker.DeepSecurityServiceError> =>
          Effect.gen(function* () {
            const outcome = yield* send(
              "GET",
              `/api/v1/flows/${flowRef}/${path}${Protocol.ARTIFACT_PAGE_QUERY}`,
              undefined,
              limit,
            );
            if (outcome._tag === "Lost") return yield* unreadable("transport");
            if (outcome.status !== 200) return yield* unreadable("status");
            const parsed = decodeOutcome(outcome, 200, decodePage);
            if (Option.isSome(parsed)) {
              const collected: Array<DeepSecurityUpstreamRow> = [];
              for (const rawRow of parsed.value) {
                const row = toRow(rawRow, ownedFlow);
                // A row that belongs to another flow makes the whole page untrustworthy.
                if (row === "foreign") return yield* unreadable("malformed");
                collected.push(row);
              }
              return collected;
            }
            // Output cut at the limit can no longer be parsed, so keep the bounded raw text.
            if (outcome.truncated) {
              return [
                {
                  rowKind,
                  rowId: null,
                  flowId: ownedFlow,
                  kind: fallbackKind,
                  identifiers: [],
                  text: outcome.text,
                  truncated: true,
                },
              ];
            }
            return yield* unreadable("malformed");
          });

        rows = [
          ...(yield* readRows(
            "tasks/",
            "task",
            "report",
            Protocol.decodeTaskPageRaw,
            (raw, flow) => {
              const decoded = Protocol.decodeTaskRow(raw);
              if (Option.isNone(decoded)) {
                return {
                  rowKind: "task",
                  rowId: idOf(raw),
                  flowId: flow,
                  kind: "report",
                  identifiers: [],
                  text: "",
                  invalid: oversized(raw, "result") ? "oversized" : "malformed",
                };
              }
              const task = decoded.value;
              if (task.flow_id !== flow) return "foreign";
              return {
                rowKind: "task",
                rowId: task.id,
                flowId: flow,
                kind: "report",
                identifiers: [],
                text: task.result,
              };
            },
          )),
          ...(yield* readRows(
            "termlogs/",
            "termlog",
            "terminal-log",
            Protocol.decodeTermlogPageRaw,
            (raw, flow) => {
              const decoded = Protocol.decodeTermlogRow(raw);
              if (Option.isNone(decoded)) {
                return {
                  rowKind: "termlog",
                  rowId: idOf(raw),
                  flowId: flow,
                  kind: "tool-trace",
                  identifiers: [],
                  text: "",
                  invalid: oversized(raw, "text") ? "oversized" : "malformed",
                };
              }
              const log = decoded.value;
              if (log.flow_id !== flow) return "foreign";
              return {
                rowKind: "termlog",
                rowId: log.id,
                flowId: flow,
                kind: log.type === "terminal" ? "terminal-log" : "tool-trace",
                identifiers: [log.type],
                text: log.text,
              };
            },
          )),
        ];
      }

      // Seal every row before anything is stored or mapped.
      const sealed: DeepSecuritySealedRows =
        flowId === null
          ? { items: [], observations: [], omissions: [], rejected: null }
          : sealCollectedRows({
              attempt: record.request,
              ownerReviewId: context.reviewId,
              flowId,
              serviceIdentity,
              targetIdentity,
              learnedSecrets: context.learnedSecrets,
              byteLimit: limit,
              rows,
            });
      if (sealed.rejected !== null) return yield* unreadable("configuration");

      const mapped = mapDeepSecurityOutput({
        items: sealed.items,
        context: {
          terminal,
          targetMatches: context.targetMatches,
          reset: context.reset,
          build: context.build,
          actorIds: record.request.scope.actorIds,
        },
      });
      const limitations = new Set<C.DeepSecurityLimitation>(mapped.limitations);
      if (
        sealed.omissions.some(
          (omission) => omission.reason === "oversized" || omission.reason === "stream-limit",
        )
      ) {
        limitations.add("TRUNCATED");
      }
      if (
        sealed.omissions.some(
          (omission) =>
            omission.reason === "secret-bearing-identifier" ||
            omission.reason === "secret-bearing-path",
        )
      ) {
        limitations.add("SECRET_MASKED");
      }
      // Any refused row leaves collection incomplete; a quiet run can never become clean.
      const incomplete = sealed.omissions.some((omission) => omission.reason !== "empty");
      return {
        status: record.status,
        observations: sealed.observations,
        omissions: sealed.omissions,
        artifacts: sealed.observations.map((observation, index) => ({
          observationId: observation.id,
          text: sealed.items[index]!.text,
        })),
        leads: mapped.leads,
        activeState: incomplete ? "Inconclusive" : mapped.activeState,
        limitations: [...limitations],
      };
    });

  const recover: Worker.DeepSecurityWorker["Service"]["recover"] = () =>
    Effect.gen(function* () {
      const found = yield* store.listOpen().pipe(Effect.mapError(storage));
      // Hold every slot first, in order, so nothing new can take the place of these attempts.
      for (const id of found.unreadable) yield* holdSlot(`unreadable:${id}`);
      yield* Effect.yieldNow;
      const records = yield* registry.withPermits(1)(
        Effect.forEach(found.open, (stored) =>
          Effect.suspend(() => {
            const known = attempts.get(stored.request.attemptId);
            return known === undefined ? adopt(stored) : Effect.succeed(known);
          }),
        ),
      );
      const statuses = yield* Effect.forEach(records, (record) => close(record, true), {
        concurrency: 1,
      });
      return { statuses, unreadable: found.unreadable };
    });

  return Worker.DeepSecurityWorker.of({ start, progress, stop, collect, recover });
});

/** Needs an `HttpClient`, a `DeepSecurityConfig`, the attempt store and the shared capacity. */
export const layer = Layer.effect(Worker.DeepSecurityWorker, make);

/**
 * The startup wiring point. Nothing includes it yet; it is how a later slice would run
 * reconciliation once the feature is switched on. With no settings it does nothing.
 */
export const recoveryLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const worker = yield* Worker.DeepSecurityWorker;
    yield* Effect.ignore(worker.recover());
  }),
);
