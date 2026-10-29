import * as C from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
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
import { maskSecrets } from "./DeepSecurityMasking.ts";
import * as Worker from "./DeepSecurityWorker.ts";

export interface DeepSecuritySettings {
  readonly baseUrl: string;
  /** Authenticates Vibe-sec to the service. It is never part of anything sent as input. */
  readonly apiToken: Redacted.Redacted<string> | undefined;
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
  const attempts = new Map<string, AttemptRecord>();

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
  const setStatus = (
    record: AttemptRecord,
    phase: C.DeepSecurityAttemptPhase,
    patch: { readonly flowRef?: string | null; readonly capacityReleased?: boolean } = {},
  ) =>
    Effect.sync(() => {
      record.status = {
        attemptId: record.status.attemptId,
        phase,
        flowRef: patch.flowRef === undefined ? record.status.flowRef : patch.flowRef,
        capacityReleased: patch.capacityReleased ?? false,
      };
      return record.status;
    });

  const lookup = (attemptId: C.DeepSecurityAttemptId) =>
    Effect.suspend(() => {
      const record = attempts.get(attemptId);
      return record === undefined
        ? Effect.fail(new Worker.DeepSecurityUnknownAttemptError({ attemptId }))
        : Effect.succeed(record);
    });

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
      const existing = attempts.get(request.attemptId);
      const record: AttemptRecord = existing ?? {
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
      if (existing === undefined) attempts.set(request.attemptId, record);
      return yield* record.lock.withPermits(1)(
        Effect.gen(function* () {
          if (existing !== undefined) return record.status;
          record.startedAt = yield* Clock.currentTimeMillis;
          yield* setStatus(record, "creating");
          const outcome = yield* send(
            "POST",
            "/api/v1/flows/",
            { input: buildInput(request) },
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
  const close = (record: AttemptRecord) =>
    record.lock.withPermits(1)(
      Effect.gen(function* () {
        if (record.status.phase === "finished") return record.status;
        if (record.status.flowRef === null) {
          if (record.status.phase === "planned" || record.status.phase === "creating") {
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

  return Worker.DeepSecurityWorker.of({ start, progress, stop, collect });
});

/** Needs an `HttpClient` and a `DeepSecurityConfig`. With no settings it behaves as disabled. */
export const layer = Layer.effect(Worker.DeepSecurityWorker, make);
