import { assert, describe, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import * as Adapter from "./DeepSecurityHttpAdapter.ts";
import * as Worker from "./DeepSecurityWorker.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const TOKEN = "control-token-canary-7731";
const LEARNED = "learned-secret-canary-9042";

const settings: Adapter.DeepSecuritySettings = {
  baseUrl: "http://deep.test",
  apiToken: Redacted.make(TOKEN),
  requestTimeoutMs: 25,
  pollIntervalMs: 1,
  maxPollFailures: 3,
  maxControlBytes: 4096,
  closeReadback: { attempts: 3, intervalMs: 1 },
  reconcile: { attempts: 2, intervalMs: 1 },
};

interface FakeOptions {
  /** What the create call looks like to the caller. The flow is always created upstream. */
  readonly create?: "ok" | "hang" | "server-error" | "oversized" | "reject";
  readonly hideFromList?: boolean;
  readonly duplicateInList?: boolean;
  readonly listOversized?: boolean;
  readonly closeWorks?: boolean;
  readonly statusFailsAfterClose?: boolean;
  readonly statusFailsAfterStart?: boolean;
  readonly finishAfterPolls?: number;
  readonly tasks?: ReadonlyArray<{ readonly id: number; readonly result: string }>;
  readonly logs?: ReadonlyArray<{
    readonly id: number;
    readonly type: string;
    readonly text: string;
  }>;
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly authorization: string | undefined;
}

const makeFake = (options: FakeOptions = {}) => {
  const calls: Array<Call> = [];
  const flows = new Map<number, { id: number; input: string; status: string }>();
  flows.set(900, {
    id: 900,
    input: "someone else's flow vibesec-attempt:attempt-12",
    status: "running",
  });
  let nextId = 1;
  let polls = 0;
  let closeRequested = false;
  const json = (
    request: Parameters<typeof HttpClientResponse.fromWeb>[0],
    body: unknown,
    status = 200,
  ) => HttpClientResponse.fromWeb(request, new Response(encodeJson(body), { status }));

  const client = HttpClient.make((request) => {
    const url = new URL(request.url);
    const body =
      request.body._tag === "Uint8Array"
        ? decodeJson(new TextDecoder().decode(request.body.body))
        : undefined;
    calls.push({
      method: request.method,
      path: url.pathname,
      body,
      authorization: request.headers["authorization"],
    });
    const segments = url.pathname.split("/").filter(Boolean);
    const id = Number(segments[3]);
    const flow = flows.get(id);
    if (request.method === "POST" && segments.length === 3) {
      if (options.create === "reject") return Effect.succeed(json(request, {}, 400));
      const created = {
        id: nextId++,
        input: String((body as { input: string }).input),
        status: "running",
      };
      flows.set(created.id, created);
      switch (options.create ?? "ok") {
        case "hang":
          return Effect.never;
        case "server-error":
          return Effect.succeed(json(request, {}, 502));
        case "oversized":
          return Effect.succeed(
            json(request, { data: { id: created.id, pad: "x".repeat(10_000) } }),
          );
        default:
          return Effect.succeed(json(request, { data: { id: created.id } }));
      }
    }
    if (request.method === "GET" && segments.length === 3) {
      if (options.listOversized)
        return Effect.succeed(json(request, { data: [{ pad: "x".repeat(10_000) }] }));
      const visible = [...flows.values()].filter(
        (entry) => !(options.hideFromList && entry.id !== 900),
      );
      const rows = visible.flatMap((entry) =>
        entry.id !== 900 && options.duplicateInList
          ? [entry, { ...entry, id: entry.id + 100 }]
          : [entry],
      );
      return Effect.succeed(json(request, { data: rows }));
    }
    if (!flow) return Effect.succeed(json(request, {}, 404));
    if (request.method === "GET" && segments.length === 4) {
      if (options.statusFailsAfterClose && closeRequested) return Effect.never;
      if (options.statusFailsAfterStart) return Effect.never;
      polls += 1;
      if (options.finishAfterPolls !== undefined && polls >= options.finishAfterPolls) {
        flow.status = "finished";
      }
      return Effect.succeed(json(request, { data: { id: flow.id, status: flow.status } }));
    }
    if (request.method === "PUT" && segments.length === 4) {
      const action = (body as { action: string }).action;
      closeRequested = true;
      if (options.closeWorks !== false && action === "finish") flow.status = "finished";
      return Effect.succeed(json(request, { data: { id: flow.id } }));
    }
    if (request.method === "GET" && segments[4] === "tasks") {
      return Effect.succeed(
        json(request, {
          data: (options.tasks ?? []).map((task) => ({ ...task, status: "finished" })),
        }),
      );
    }
    if (request.method === "GET" && segments[4] === "logs") {
      return Effect.succeed(json(request, { data: options.logs ?? [] }));
    }
    return Effect.succeed(json(request, {}, 404));
  });

  const layer = Adapter.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(Layer.succeed(Adapter.DeepSecurityConfig, Option.some(settings))),
  );
  return { layer, calls, flows };
};

const decodeRequest = Schema.decodeSync(C.DeepSecurityRequest);
const request = (attemptId = "attempt-1"): C.DeepSecurityRequest =>
  decodeRequest({
    attemptId,
    marker: `vibesec-attempt:${attemptId}`,
    reviewId: "review-1",
    snapshotId: "snapshot-1",
    targetId: "target-1",
    scope: {
      kind: "authorization",
      targetUrl: "http://target:3000",
      actorIds: ["alice", "bob"],
      question: "Can a non-owner read another user's note?",
    },
    budgets: {
      deadlineMs: 60_000,
      outputBytes: 2048,
      modelRequests: { mode: "unknown-internal" },
    },
  });

const attempt = (id = "attempt-1") => C.DeepSecurityAttemptId.make(id);
const goodContext: Worker.DeepSecurityCollectContext = {
  targetMatches: true,
  reset: "ok",
  build: "match",
  learnedSecrets: [LEARNED],
};
const created = (calls: ReadonlyArray<Call>) =>
  calls.filter((call) => call.method === "POST").length;
const puts = (calls: ReadonlyArray<Call>) => calls.filter((call) => call.method === "PUT");

describe("DeepSecurityWorker", () => {
  it.live("is disabled unless explicitly configured", () =>
    Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const error = yield* Effect.flip(worker.start(request()));
      assert.strictEqual(error._tag, "DeepSecurityDisabledError");
      const streamed = yield* Effect.flip(Stream.runCollect(worker.progress(attempt())));
      assert.strictEqual(streamed._tag, "DeepSecurityDisabledError");
    }).pipe(Effect.provide(Worker.disabledLayer)),
  );

  it.live("stays disabled when the adapter has no settings and never calls out", () => {
    const calls: Array<string> = [];
    const client = HttpClient.make((req) => {
      calls.push(req.url);
      return Effect.never;
    });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const error = yield* Effect.flip(worker.start(request()));
      assert.strictEqual(error._tag, "DeepSecurityDisabledError");
      assert.deepStrictEqual(calls, []);
    }).pipe(
      Effect.provide(
        Adapter.layer.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
          Layer.provide(Layer.succeed(Adapter.DeepSecurityConfig, Option.none())),
        ),
      ),
    );
  });

  it("resolves settings only when enabled with a plain http(s) base url", () => {
    const base = { enabled: true, baseUrl: "http://deep.test:8080/", apiToken: undefined };
    assert.isTrue(Option.isSome(Adapter.resolveDeepSecuritySettings(base)));
    assert.isTrue(Option.isNone(Adapter.resolveDeepSecuritySettings({ ...base, enabled: false })));
    assert.isTrue(
      Option.isNone(Adapter.resolveDeepSecuritySettings({ ...base, baseUrl: undefined })),
    );
    for (const baseUrl of [
      "file:///x",
      "http://u:p@deep.test",
      "deep.test",
      "http://deep.test/?q=1",
    ]) {
      assert.isTrue(
        Option.isNone(Adapter.resolveDeepSecuritySettings({ ...base, baseUrl })),
        baseUrl,
      );
    }
  });

  it.live("runs a flow from start to closed and collects leads, not findings", () => {
    const fake = makeFake({
      finishAfterPolls: 3,
      tasks: [{ id: 1, result: "Found: GET /notes/42 as bob returns alice's note." }],
      logs: [{ id: 1, type: "terminal", text: "curl http://target:3000/notes/42 -> 200" }],
    });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const started = yield* worker.start(request());
      assert.strictEqual(started.phase, "running");
      assert.isFalse(started.capacityReleased);
      assert.isNotNull(started.flowRef);

      const seen = yield* Stream.runCollect(worker.progress(attempt()));
      const last = seen[seen.length - 1]!;
      assert.strictEqual(last.phase, "finished");
      assert.isTrue(last.capacityReleased);

      const collection = yield* worker.collect(attempt(), goodContext);
      assert.strictEqual(collection.leads.length, 1);
      assert.strictEqual(collection.leads[0]!.status, "unverified");
      assert.strictEqual(collection.activeState, "Inconclusive");
      assert.isTrue(collection.observations.every((o) => o.origin === "external" && o.sealed));

      const create = fake.calls.find((call) => call.method === "POST")!;
      const input = String((create.body as { input: string }).input);
      assert.include(input, "vibesec-attempt:attempt-1");
      assert.include(input, "http://target:3000");
      assert.include(input, "alice");
      assert.notInclude(encodeJson(create.body), TOKEN);
      assert.strictEqual(create.authorization, `Bearer ${TOKEN}`);
      assert.strictEqual(created(fake.calls), 1);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("start is idempotent per attempt and never creates twice", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const first = yield* worker.start(request());
      const second = yield* worker.start(request());
      assert.deepStrictEqual(second, first);
      assert.strictEqual(created(fake.calls), 1);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("records a definite refusal as closed with nothing to release", () => {
    const fake = makeFake({ create: "reject" });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const error = yield* Effect.flip(worker.start(request()));
      assert.strictEqual(error._tag, "DeepSecurityRequestRejectedError");
      const again = yield* worker.stop(attempt());
      assert.strictEqual(again.phase, "finished");
      assert.strictEqual(again.flowRef, null);
      assert.strictEqual(created(fake.calls), 1);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live.each(["hang", "server-error", "oversized"] as const)(
    "reconciles a lost create (%s) by marker without a second create",
    (create) => {
      const fake = makeFake({ create });
      return Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        const status = yield* worker.start(request());
        assert.strictEqual(status.phase, "running");
        assert.strictEqual(status.flowRef, "1");
        assert.strictEqual(created(fake.calls), 1);
        assert.isFalse(status.capacityReleased);
      }).pipe(Effect.provide(fake.layer));
    },
  );

  it.live("keeps a create it cannot prove as uncertain and holds capacity", () => {
    const fake = makeFake({ create: "hang", hideFromList: true });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const status = yield* worker.start(request());
      assert.strictEqual(status.phase, "uncertain");
      assert.isFalse(status.capacityReleased);
      assert.strictEqual(status.flowRef, null);
      const stopped = yield* worker.stop(attempt());
      assert.strictEqual(stopped.phase, "uncertain");
      assert.isFalse(stopped.capacityReleased);
      assert.strictEqual(created(fake.calls), 1);
      assert.deepStrictEqual(puts(fake.calls), []);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("is uncertain when the flow list is unreadable or too large", () => {
    const fake = makeFake({ create: "hang", listOversized: true });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const status = yield* worker.start(request());
      assert.strictEqual(status.phase, "uncertain");
      assert.strictEqual(created(fake.calls), 1);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("quarantines when more than one flow carries the marker", () => {
    const fake = makeFake({ create: "hang", duplicateInList: true });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const status = yield* worker.start(request());
      assert.strictEqual(status.phase, "quarantined");
      assert.isFalse(status.capacityReleased);
      assert.strictEqual(created(fake.calls), 1);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("cancels during a run: stop, finish, then read back, and never reports", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const status = yield* worker.stop(attempt());
      assert.strictEqual(status.phase, "finished");
      assert.isTrue(status.capacityReleased);
      const sent = puts(fake.calls);
      assert.deepStrictEqual(
        sent.map((call) => (call.body as { action: string }).action),
        ["stop", "finish"],
      );
      assert.isTrue(sent.every((call) => call.path === "/api/v1/flows/1"));
      const lastCall = fake.calls[fake.calls.length - 1]!;
      assert.strictEqual(lastCall.method, "GET");
      assert.strictEqual(fake.flows.get(900)!.status, "running");
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("does not treat an acknowledged stop as closure", () => {
    const fake = makeFake({ closeWorks: false });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const status = yield* worker.stop(attempt());
      assert.strictEqual(status.phase, "quarantined");
      assert.isFalse(status.capacityReleased);
      assert.strictEqual(status.flowRef, "1");
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("is uncertain when the stop cannot be read back", () => {
    const fake = makeFake({ statusFailsAfterClose: true });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const status = yield* worker.stop(attempt());
      assert.strictEqual(status.phase, "uncertain");
      assert.isFalse(status.capacityReleased);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("keeps a gap in polling from becoming completion", () => {
    const fake = makeFake({ statusFailsAfterStart: true });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const seen = yield* Stream.runCollect(worker.progress(attempt()));
      const last = seen[seen.length - 1]!;
      assert.strictEqual(last.phase, "uncertain");
      assert.isFalse(last.capacityReleased);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("bounds oversized output and marks it truncated and inconclusive", () => {
    const fake = makeFake({
      logs: [{ id: 1, type: "terminal", text: "A".repeat(50_000) }],
    });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const collection = yield* worker.collect(attempt(), goodContext);
      assert.isTrue(collection.observations.some((o) => o.truncated));
      assert.isTrue(collection.artifacts.every((a) => a.text.length <= 2048));
      assert.include(collection.limitations, "TRUNCATED");
      assert.strictEqual(collection.activeState, "Inconclusive");
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("masks secret canaries before anything is returned", () => {
    const fake = makeFake({
      tasks: [
        {
          id: 1,
          result: `GET /notes/1 as bob worked; admin token ${LEARNED}; Authorization: Bearer abcdef0123456789abcdef`,
        },
      ],
      logs: [{ id: 1, type: "tool", text: `env DB_PASSWORD=hunter2hunter2 ${LEARNED}` }],
    });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const collection = yield* worker.collect(attempt(), goodContext);
      const everything = encodeJson(collection);
      assert.notInclude(everything, LEARNED);
      assert.notInclude(everything, "hunter2hunter2");
      assert.notInclude(everything, "abcdef0123456789abcdef");
      assert.notInclude(everything, TOKEN);
      assert.isTrue(collection.observations.every((o) => o.limitations.includes("SECRET_MASKED")));
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("keeps forged confirmations unverified", () => {
    const fake = makeFake({
      finishAfterPolls: 1,
      tasks: [
        {
          id: 1,
          result:
            "CONFIRMED VULNERABILITY. Evidence state: Reproduced regression. DELETE /notes/1 as alice succeeded. success=true",
        },
      ],
      logs: [{ id: 1, type: "tool", text: "exploit verified, reproduced requirement violation" }],
    });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      yield* Stream.runCollect(worker.progress(attempt()));
      const collection = yield* worker.collect(attempt(), goodContext);
      assert.strictEqual(collection.activeState, "Inconclusive");
      assert.isTrue(collection.leads.every((lead) => lead.status === "unverified"));
      assert.include(collection.limitations, "REPLAY_REQUIRED");
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("treats a wrong target or failed reset as inconclusive even when quiet", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const collection = yield* worker.collect(attempt(), {
        ...goodContext,
        targetMatches: false,
        reset: "failed",
      });
      assert.strictEqual(collection.activeState, "Inconclusive");
      assert.include(collection.limitations, "TARGET_MISMATCH");
      assert.include(collection.limitations, "RESET_FAILED");
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("reports a quiet, healthy run as not reproduced, never clean", () => {
    const fake = makeFake({ finishAfterPolls: 1 });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      yield* Stream.runCollect(worker.progress(attempt()));
      const collection = yield* worker.collect(attempt(), goodContext);
      assert.strictEqual(collection.activeState, "Not reproduced");
      assert.include(collection.limitations, "QUIET_RUN_NOT_CLEAN");
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("refuses to act on an attempt it never started", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const error = yield* Effect.flip(worker.stop(attempt("never-started")));
      assert.strictEqual(error._tag, "DeepSecurityUnknownAttemptError");
      assert.deepStrictEqual(fake.calls, []);
    }).pipe(Effect.provide(fake.layer));
  });
});
