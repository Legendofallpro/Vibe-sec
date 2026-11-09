/*
 * Wire contract with the external service (pinned revision cffed94), from a read-only source
 * analysis. Nothing here was run against a live service.
 *
 * Confirmed by that analysis
 * - The API prefix is /api/v1 and the private routes need a token.
 * - Create is POST /flows/ with `input` (plus optional `provider`) and returns a created flow.
 *   Creation is asynchronous: an id is not proof the service finished preparing, and a failed
 *   preparation later shows as a failed flow. There is no client idempotency key, so a lost
 *   answer is reconciled by finding the marker, never by posting again.
 * - Control is PUT /flows/{id} with an `action` of stop, finish, input, rename or report.
 *   Stop keeps the flow and its sandbox for later input; finish cancels, closes tasks and
 *   releases the container, but can report success when a container removal failed. So a
 *   success answer is only an acknowledgement and closure needs a read-back. This adapter
 *   never sends `report`, because that starts new work.
 * - Flows left running or waiting are resumed by the service itself on its restart, so an
 *   attempt that was not confirmed closed must be stopped again, not assumed gone.
 * - Task results are prose (success, result, message), not structured findings. Terminal logs
 *   carry a stream type and text. Event subscriptions are lossy, so this adapter only polls.
 *
 * Not confirmed, so the safest reading is used
 * - The response envelope (`{ data: ... }`), the full status vocabulary, the exact list, task
 *   and log read paths, list paging and the flow field that keeps the first input. Only
 *   "finished" and "failed" count as terminal; every other word, including "waiting", is alive.
 *   A malformed or truncated read is never a terminal state.
 * - The token header. A standard bearer header is assumed.
 * - Whether a flow list is complete. A list with no match is `uncertain`, not "nothing exists".
 * - Whether `provider` is required. It is only sent when configured; a refusal is definite.
 * - Container read-back: the service has a container listing, but its path and shape were not
 *   confirmed, so closure rests on the flow reaching a terminal status after stop and finish.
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
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientRequest from "effect/unstable/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import {
  mapDeepSecurityOutput,
  sealObservations,
  type CollectedItem,
} from "./DeepSecurityEvidence.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";
import { maskSecrets } from "./DeepSecurityMasking.ts";
import * as Containers from "../../worker/ContainerController.ts";
import * as Worker from "./DeepSecurityWorker.ts";

export interface DeepSecuritySettings {
  readonly baseUrl: string;
  /** Authenticates Vibe-sec to the service. It is never part of anything sent as input. */
  readonly apiToken: Redacted.Redacted<string> | undefined;
  /** Optional model provider name for the service. Omitted from the create call when unset. */
  readonly provider?: string | undefined;
  readonly requestTimeoutMs: number;
  readonly pollIntervalMs: number;
  readonly maxPollFailures: number;
  /** Byte limit for small control responses. Output reads use the request's own budget. */
  readonly maxControlBytes: number;
  readonly closeReadback: { readonly attempts: number; readonly intervalMs: number };
  readonly reconcile: { readonly attempts: number; readonly intervalMs: number };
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
    requestTimeoutMs: 10_000,
    pollIntervalMs: 2_000,
    maxPollFailures: 5,
    maxControlBytes: 64 * 1024,
    closeReadback: { attempts: 5, intervalMs: 1_000 },
    reconcile: { attempts: 3, intervalMs: 1_000 },
  });
};

// Wire shapes for an external autonomous security-testing service over its HTTP API.
const Created = Schema.Struct({ data: Schema.Struct({ id: Schema.Int }) });
const FlowStatus = Schema.Struct({
  data: Schema.Struct({ id: Schema.Int, status: Schema.String }),
});
const FlowList = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      title: Schema.optional(Schema.NullOr(Schema.String)),
      input: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const TaskList = Schema.Struct({
  data: Schema.Array(Schema.Struct({ result: Schema.optional(Schema.NullOr(Schema.String)) })),
});
const LogList = Schema.Struct({
  data: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.String })),
});

/** Anything not listed here is treated as still alive. */
const TERMINAL_STATUSES = new Set(["finished", "failed"]);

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

const parse = <A>(schema: Schema.Decoder<A>, outcome: Outcome) =>
  outcome._tag !== "Response" || outcome.status !== 200 || outcome.truncated
    ? Option.none<A>()
    : Schema.decodeUnknownOption(Schema.fromJsonString(schema))(outcome.text);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
  const attempts = new Map<string, AttemptRecord>();
  const registry = Semaphore.makeUnsafe(1);
  const storage = (cause: Store.DeepSecurityStoreError) =>
    new Worker.DeepSecurityServiceError({ reason: "storage", cause });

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
    patch: { readonly flowRef?: string | null; readonly capacityReleased?: boolean } = {},
  ) =>
    Effect.gen(function* () {
      const next: C.DeepSecurityAttemptStatus = {
        attemptId: record.status.attemptId,
        phase,
        flowRef: patch.flowRef === undefined ? record.status.flowRef : patch.flowRef,
        capacityReleased: patch.capacityReleased ?? false,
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

  /** Looks for exactly one flow carrying the marker. It never creates anything. */
  const reconcile = (record: AttemptRecord) =>
    Effect.gen(function* () {
      const marker = new RegExp(`${escapeRegExp(record.request.marker)}(?![A-Za-z0-9_-])`);
      for (let round = 0; round < settings.reconcile.attempts; round++) {
        if (round > 0) yield* sleep(settings.reconcile.intervalMs);
        const listed = parse(
          FlowList,
          yield* send("GET", "/api/v1/flows/", undefined, settings.maxControlBytes),
        );
        if (Option.isNone(listed)) continue;
        const matches = listed.value.data.filter(
          (row) => marker.test(row.input ?? "") || marker.test(row.title ?? ""),
        );
        if (matches.length > 1) return yield* setStatus(record, "quarantined");
        if (matches[0] !== undefined) {
          return yield* setStatus(record, "running", { flowRef: String(matches[0].id) });
        }
      }
      // Zero matches is not proof that a late create will never appear.
      return yield* setStatus(record, "uncertain");
    });

  const readStatus = (flowRef: string) =>
    send("GET", `/api/v1/flows/${flowRef}`, undefined, settings.maxControlBytes).pipe(
      Effect.map((outcome) => {
        const parsed = parse(FlowStatus, outcome);
        if (Option.isNone(parsed) || String(parsed.value.data.id) !== flowRef) {
          return Option.none<{ readonly terminal: boolean }>();
        }
        return Option.some({ terminal: TERMINAL_STATUSES.has(parsed.value.data.status) });
      }),
    );

  const start: Worker.DeepSecurityWorker["Service"]["start"] = (request) =>
    Effect.gen(function* () {
      const found = yield* registry.withPermits(1)(
        Effect.gen(function* () {
          const known = attempts.get(request.attemptId);
          if (known !== undefined) return { record: known, created: false };
          const stored = yield* store.get(request.attemptId).pipe(Effect.mapError(storage));
          if (stored !== null) return { record: yield* adopt(stored), created: false };
          const record: AttemptRecord = {
            request,
            lock: Semaphore.makeUnsafe(1),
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
          const stored = yield* store
            .begin(request)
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
            {
              input: buildInput(request),
              ...(settings.provider === undefined ? {} : { provider: settings.provider }),
            },
            settings.maxControlBytes,
          );
          const created = parse(Created, outcome);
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
          return yield* reconcile(record);
        }),
      );
    });

  /** Stop, finish, then read back. Only a terminal read-back closes the attempt. */
  const close = (record: AttemptRecord, afterRestart = false) =>
    record.lock.withPermits(1)(
      Effect.gen(function* () {
        if (record.status.phase === "finished") return record.status;
        if (record.status.flowRef === null) {
          if (record.status.phase === "planned" && afterRestart) {
            // The intent is written before the create call, so a planned attempt never sent one.
            return yield* setStatus(record, "finished", { capacityReleased: true });
          }
          if (
            !afterRestart &&
            (record.status.phase === "planned" || record.status.phase === "creating")
          ) {
            return record.status;
          }
          const reconciled = yield* reconcile(record);
          if (reconciled.flowRef === null) return reconciled;
        }
        const flowRef = record.status.flowRef!;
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
        let alive = false;
        for (let round = 0; round < settings.closeReadback.attempts; round++) {
          if (round > 0) yield* sleep(settings.closeReadback.intervalMs);
          const seen = yield* readStatus(flowRef);
          if (Option.isSome(seen)) {
            if (seen.value.terminal) {
              return yield* setStatus(record, "finished", { capacityReleased: true });
            }
            alive = true;
            // A lost finish answer is asked again; the service answers success either way.
            if (round < settings.closeReadback.attempts - 1) {
              yield* send(
                "PUT",
                `/api/v1/flows/${flowRef}`,
                { action: "finish" },
                settings.maxControlBytes,
              );
            }
          } else {
            alive = false;
          }
        }
        return yield* setStatus(record, alive ? "quarantined" : "uncertain");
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
      const flowRef = record.status.flowRef;
      const limit = record.request.budgets.outputBytes;
      const unreadable = (reason: "transport" | "status" | "malformed") =>
        new Worker.DeepSecurityServiceError({ reason });
      const raw: Array<CollectedItem> = [];
      let terminal = false;
      if (flowRef !== null) {
        const seen = yield* readStatus(flowRef);
        terminal = Option.isSome(seen) && seen.value.terminal;
        const stream = <A>(
          path: string,
          schema: Schema.Decoder<A>,
          fallback: CollectedItem["kind"],
          items: (data: A) => ReadonlyArray<CollectedItem>,
        ) =>
          Effect.gen(function* () {
            const outcome = yield* send(
              "GET",
              `/api/v1/flows/${flowRef}/${path}`,
              undefined,
              limit,
            );
            if (outcome._tag === "Lost") return yield* unreadable("transport");
            if (outcome.status !== 200) return yield* unreadable("status");
            const parsed = parse(schema, outcome);
            if (Option.isSome(parsed)) return items(parsed.value);
            // Output cut at the limit can no longer be parsed, so keep the bounded raw text.
            if (outcome.truncated) {
              return [{ kind: fallback, text: outcome.text, truncated: true }];
            }
            return yield* unreadable("malformed");
          });
        raw.push(
          ...(yield* stream("tasks", TaskList, "report", (data) =>
            data.data.flatMap((task) =>
              task.result ? [{ kind: "report" as const, text: task.result, truncated: false }] : [],
            ),
          )),
          ...(yield* stream("logs", LogList, "terminal-log", (data) =>
            data.data.map((log) => ({
              kind: log.type === "terminal" ? ("terminal-log" as const) : ("tool-trace" as const),
              text: log.text,
              truncated: false,
            })),
          )),
        );
      }
      // Seal before anything is stored or mapped.
      const items = raw.map((item): CollectedItem => {
        const sealed = maskSecrets(item.text, context.learnedSecrets);
        return { ...item, text: sealed.text, masked: sealed.masked };
      });
      const mapped = mapDeepSecurityOutput({
        items,
        context: {
          terminal,
          targetMatches: context.targetMatches,
          reset: context.reset,
          build: context.build,
          actorIds: record.request.scope.actorIds,
        },
      });
      const observations = sealObservations({
        attemptId: record.request.attemptId,
        snapshotId: record.request.snapshotId,
        targetId: record.request.targetId,
        items,
      });
      return {
        status: record.status,
        observations,
        artifacts: observations.map((observation, index) => ({
          observationId: observation.id,
          text: items[index]!.text,
        })),
        leads: mapped.leads,
        activeState: mapped.activeState,
        limitations: mapped.limitations,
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
