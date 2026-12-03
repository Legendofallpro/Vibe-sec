import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrations from "../../../persistence/Migrations.ts";
import * as Containers from "../../worker/ContainerController.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";
import * as Adapter from "./DeepSecurityHttpAdapter.ts";
import * as Identity from "./DeepSecurityServiceIdentity.ts";
import * as Worker from "./DeepSecurityWorker.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const TOKEN = "control-token-canary-7731";
const LEARNED = "learned-secret-canary-9042";
const PROVIDER = "registered-provider";
const IMAGE = `sha256:${"b".repeat(64)}`;

const settings: Adapter.DeepSecuritySettings = {
  baseUrl: "http://deep.test",
  apiToken: Redacted.make(TOKEN),
  provider: PROVIDER,
  imageDigest: IMAGE,
  requestTimeoutMs: 25,
  pollIntervalMs: 1,
  maxPollFailures: 3,
  maxControlBytes: 4096,
  closeReadback: { attempts: 3, intervalMs: 1 },
};

const memorySql = (filename = ":memory:") =>
  Layer.effectDiscard(Migrations.runMigrations()).pipe(
    Layer.provideMerge(NodeSqliteClient.layer({ filename })),
  );

interface FakeOptions {
  /** What the create call looks like to the caller. A flow is created upstream either way. */
  readonly create?:
    | "ok"
    | "hang"
    | "server-error"
    | "oversized"
    | "reject"
    | "http-200"
    | "malformed";
  /** Removes the provider from the adapter settings, so a create must not be sent. */
  readonly withoutProvider?: boolean;
  /** Removes the declared image digest, which must make the profile unavailable. */
  readonly withoutImage?: boolean;
  /** A second worker over the same database can present a different endpoint. */
  readonly baseUrl?: string;
  readonly closeWorks?: boolean;
  /** How many finish calls are acknowledged without effect before one works. */
  readonly ignoreFinishes?: number;
  readonly statusFailsAfterClose?: boolean;
  readonly statusFailsAfterStart?: boolean;
  readonly finishAfterPolls?: number;
  /** Forces the status field of every flow read, including an unknown word. */
  readonly statusOverride?: string;
  readonly tasks?: ReadonlyArray<{ readonly id: number; readonly result: string }>;
  readonly termlogs?: ReadonlyArray<{
    readonly id: number;
    readonly type: string;
    readonly text: string;
  }>;
  /** Makes an artifact row claim another flow, which must fail the whole page. */
  readonly artifactFlowId?: number;
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly body: unknown;
  readonly authorization: string | undefined;
}

const makeFake = (options: FakeOptions = {}) => {
  const calls: Array<Call> = [];
  const flows = new Map<number, { id: number; status: string }>();
  // A sibling flow that must never be touched by this adapter.
  flows.set(900, { id: 900, status: "running" });
  let nextId = 1;
  let polls = 0;
  let finishes = 0;
  /** Runs when a create call arrives, before any answer. */
  const probe: { run: Effect.Effect<void> | undefined } = { run: undefined };
  let closeRequested = false;
  const json = (
    request: Parameters<typeof HttpClientResponse.fromWeb>[0],
    body: unknown,
    status = 200,
  ) => HttpClientResponse.fromWeb(request, new Response(encodeJson(body), { status }));
  const success = (request: Parameters<typeof HttpClientResponse.fromWeb>[0], data: unknown) =>
    json(request, { status: "success", data });
  const flowBody = (flow: { id: number; status: string }) => ({
    id: flow.id,
    status: options.statusOverride ?? flow.status,
    title: "untitled",
  });

  const client = HttpClient.make((request) => {
    const url = new URL(request.url);
    const body =
      request.body._tag === "Uint8Array"
        ? decodeJson(new TextDecoder().decode(request.body.body))
        : undefined;
    calls.push({
      method: request.method,
      path: url.pathname,
      query: url.search,
      body,
      authorization: request.headers["authorization"],
    });
    const segments = url.pathname.split("/").filter(Boolean);
    const id = Number(segments[3]);
    const flow = flows.get(id);
    if (request.method === "POST" && segments.length === 3) {
      if (options.create === "reject") {
        return Effect.succeed(json(request, { status: "error", code: "BadRequest" }, 400));
      }
      const created = {
        id: nextId++,
        status: "created",
      };
      flows.set(created.id, created);
      if (probe.run !== undefined) return probe.run.pipe(Effect.andThen(respond()));
      return respond();
      function respond() {
        switch (options.create ?? "ok") {
          case "hang":
            return Effect.never;
          case "server-error":
            return Effect.succeed(json(request, { status: "error", code: "Internal" }, 502));
          case "oversized":
            return Effect.succeed(
              json(
                request,
                {
                  status: "success",
                  data: { ...flowBody(created), pad: "x".repeat(10_000) },
                },
                201,
              ),
            );
          case "http-200":
            return Effect.succeed(json(request, { status: "success", data: flowBody(created) }));
          case "malformed":
            return Effect.succeed(
              json(request, { status: "success", data: { id: "seven", status: "created" } }, 201),
            );
          default:
            return Effect.succeed(
              json(request, { status: "success", data: flowBody(created) }, 201),
            );
        }
      }
    }
    if (request.method === "GET" && segments.length === 3) {
      // The pinned paginated list. The adapter must never use it to claim ownership.
      const rows = [...flows.values()].map((entry) => flowBody(entry));
      return Effect.succeed(success(request, { flows: rows, total: rows.length }));
    }
    if (!flow) return Effect.succeed(json(request, { status: "error", code: "NotFound" }, 404));
    if (request.method === "GET" && segments.length === 4) {
      if (options.statusFailsAfterClose && closeRequested) return Effect.never;
      if (options.statusFailsAfterStart) return Effect.never;
      polls += 1;
      if (options.finishAfterPolls !== undefined && polls >= options.finishAfterPolls) {
        flow.status = "finished";
      }
      return Effect.succeed(success(request, flowBody(flow)));
    }
    if (request.method === "PUT" && segments.length === 4) {
      const action = (body as { action: string }).action;
      closeRequested = true;
      if (action === "finish") {
        finishes += 1;
        if (options.closeWorks !== false && finishes > (options.ignoreFinishes ?? 0)) {
          flow.status = "finished";
        }
      }
      return Effect.succeed(success(request, flowBody(flow)));
    }
    // Like the live service, the listings refuse a request that does not page.
    if (
      request.method === "GET" &&
      (segments[4] === "tasks" || segments[4] === "termlogs") &&
      (url.searchParams.get("type") !== "page" ||
        Number(url.searchParams.get("page")) < 1 ||
        Number(url.searchParams.get("pageSize")) > 1_000)
    ) {
      return Effect.succeed(json(request, { status: "error", code: "InvalidRequest" }, 400));
    }
    if (request.method === "GET" && segments[4] === "tasks") {
      const tasks = (options.tasks ?? []).map((task) => ({
        id: task.id,
        status: "finished",
        flow_id: options.artifactFlowId ?? flow.id,
        result: task.result,
      }));
      return Effect.succeed(success(request, { tasks, total: tasks.length }));
    }
    if (request.method === "GET" && segments[4] === "termlogs") {
      const termlogs = (options.termlogs ?? []).map((log) => ({
        id: log.id,
        type: log.type,
        text: log.text,
        flow_id: options.artifactFlowId ?? flow.id,
      }));
      return Effect.succeed(success(request, { termlogs, total: termlogs.length }));
    }
    return Effect.succeed(json(request, { status: "error", code: "NotFound" }, 404));
  });

  /** A fresh worker process over the given database; its memory and capacity start empty. */
  const layerOver = (sql: ReturnType<typeof memorySql>) =>
    Adapter.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, client),
          Layer.succeed(
            Adapter.DeepSecurityConfig,
            Option.some({
              ...settings,
              baseUrl: options.baseUrl ?? settings.baseUrl,
              provider: options.withoutProvider ? undefined : settings.provider,
              imageDigest: options.withoutImage ? undefined : settings.imageDigest,
            }),
          ),
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(Containers.capacityLayer)),
      Layer.provideMerge(Store.layer),
      Layer.provideMerge(sql),
    );
  return { layer: layerOver(memorySql()), layerOver, calls, flows, probe };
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
const serviceIdentity = (baseUrl = settings.baseUrl) => {
  const identity = Identity.deepSecurityServiceIdentity({
    baseUrl,
    provider: settings.provider,
    imageDigest: settings.imageDigest,
  });
  assert.isNotNull(identity.digest);
  return identity.digest!;
};
const boundIdentity = (request: C.DeepSecurityRequest): Store.DeepSecurityAttemptIdentity => ({
  serviceIdentity: serviceIdentity(),
  targetIdentity: Identity.deepSecurityTargetIdentity(request),
});
const goodContext: Worker.DeepSecurityCollectContext = {
  reviewId: C.ReviewId.make("review-1"),
  targetMatches: true,
  reset: "ok",
  build: "match",
  learnedSecrets: [LEARNED],
};
const created = (calls: ReadonlyArray<Call>) =>
  calls.filter((call) => call.method === "POST").length;
const puts = (calls: ReadonlyArray<Call>) => calls.filter((call) => call.method === "PUT");
const listed = (calls: ReadonlyArray<Call>) =>
  calls.filter((call) => call.method === "GET" && call.path === "/api/v1/flows/").length;
const artifactPaths = (calls: ReadonlyArray<Call>) =>
  calls
    .filter((call) => call.method === "GET" && call.path.includes("/termlogs/"))
    .map((call) => call.path);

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

  it.live(
    "creates with the pinned 201 envelope, collects leads, and never pretends closure",
    () => {
      const fake = makeFake({
        finishAfterPolls: 3,
        tasks: [{ id: 1, result: "Found: GET /notes/42 as bob returns alice's note." }],
        termlogs: [{ id: 1, type: "terminal", text: "curl http://target:3000/notes/42 -> 200" }],
      });
      return Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        const started = yield* worker.start(request());
        assert.strictEqual(started.phase, "running");
        assert.isFalse(started.capacityReleased);
        assert.strictEqual(started.flowRef, "1");

        const seen = yield* Stream.runCollect(worker.progress(attempt()));
        const last = seen[seen.length - 1]!;
        // The flow finished, but the pinned API writes that status before releasing resources.
        assert.strictEqual(last.phase, "quarantined");
        assert.isFalse(last.capacityReleased);

        const collection = yield* worker.collect(attempt(), goodContext);
        assert.strictEqual(collection.leads.length, 1);
        assert.strictEqual(collection.leads[0]!.status, "unverified");
        assert.strictEqual(collection.activeState, "Inconclusive");
        assert.isTrue(collection.observations.every((o) => o.origin === "external" && o.sealed));
        const [taskObservation, terminalObservation] = collection.observations;
        assert.strictEqual(taskObservation?.attemptId, "attempt-1");
        assert.strictEqual(taskObservation?.flowId, 1);
        assert.strictEqual(taskObservation?.rowKind, "task");
        assert.strictEqual(taskObservation?.rowId, 1);
        assert.strictEqual(taskObservation?.captureOrigin, "pentagi-api");
        assert.strictEqual(taskObservation?.serviceIdentity, serviceIdentity());
        assert.strictEqual(
          taskObservation?.targetIdentity,
          boundIdentity(request()).targetIdentity,
        );
        assert.strictEqual(taskObservation?.kind, "report");
        assert.strictEqual(
          taskObservation?.text,
          "Found: GET /notes/42 as bob returns alice's note.",
        );
        assert.strictEqual(terminalObservation?.flowId, 1);
        assert.strictEqual(terminalObservation?.rowKind, "termlog");
        assert.strictEqual(terminalObservation?.rowId, 1);
        assert.strictEqual(terminalObservation?.kind, "terminal-log");
        assert.strictEqual(terminalObservation?.text, "curl http://target:3000/notes/42 -> 200");
        assert.deepStrictEqual(collection.omissions, []);

        const create = fake.calls.find((call) => call.method === "POST")!;
        const body = create.body as { input: string; provider: string };
        assert.include(body.input, "vibesec-attempt:attempt-1");
        assert.include(body.input, "http://target:3000");
        assert.include(body.input, "alice");
        assert.strictEqual(body.provider, PROVIDER);
        assert.notInclude(encodeJson(create.body), TOKEN);
        assert.strictEqual(create.authorization, `Bearer ${TOKEN}`);
        assert.strictEqual(created(fake.calls), 1);
        assert.strictEqual(listed(fake.calls), 0);
        // Artifacts use the pinned named, trailing-slash paths.
        assert.isTrue(
          fake.calls.some((call) => call.path === "/api/v1/flows/1/tasks/"),
          "tasks path",
        );
        assert.deepStrictEqual(artifactPaths(fake.calls), ["/api/v1/flows/1/termlogs/"]);
        assert.isTrue(
          fake.calls
            .filter((call) => /\/(tasks|termlogs)\/$/.test(call.path))
            .every((call) => call.query === "?page=1&pageSize=1000&type=page"),
          "listings are paged",
        );
      }).pipe(Effect.provide(fake.layer));
    },
  );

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

  it.live("fails closed without a configured provider and sends nothing", () => {
    const fake = makeFake({ withoutProvider: true });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const error = yield* Effect.flip(worker.start(request()));
      assert.strictEqual(error._tag, "DeepSecurityServiceError");
      if (error._tag === "DeepSecurityServiceError") {
        assert.strictEqual(error.reason, "configuration");
      }
      assert.deepStrictEqual(fake.calls, []);
      assert.strictEqual(yield* freeSlots, 2);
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
      assert.strictEqual(yield* freeSlots, 2);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live.each(["hang", "server-error", "oversized", "http-200", "malformed"] as const)(
    "keeps an unprovable create (%s) uncertain, with its footprint and no retry",
    (create) => {
      const fake = makeFake({ create });
      return Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        const status = yield* worker.start(request());
        assert.strictEqual(status.phase, "uncertain");
        assert.strictEqual(status.flowRef, null);
        assert.isFalse(status.capacityReleased);
        assert.strictEqual(created(fake.calls), 1);
        // A flow has no input and no marker, so listing cannot prove ownership.
        assert.strictEqual(listed(fake.calls), 0);
        const stopped = yield* worker.stop(attempt());
        assert.strictEqual(stopped.phase, "uncertain");
        assert.isFalse(stopped.capacityReleased);
        assert.deepStrictEqual(puts(fake.calls), []);
      }).pipe(Effect.provide(fake.layer));
    },
  );

  it.live("cancels with stop and finish, reads back, and never reports", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const status = yield* worker.stop(attempt());
      assert.strictEqual(status.phase, "quarantined");
      assert.isFalse(status.capacityReleased);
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

  it.live("does not treat an unknown status word as terminal", () => {
    const fake = makeFake({ statusOverride: "paused" });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const seen = yield* Stream.runCollect(worker.progress(attempt()));
      const last = seen[seen.length - 1]!;
      assert.strictEqual(last.phase, "uncertain");
      assert.isFalse(last.capacityReleased);
      assert.deepStrictEqual(puts(fake.calls), []);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("bounds oversized output and marks it truncated and inconclusive", () => {
    const fake = makeFake({
      termlogs: [{ id: 1, type: "terminal", text: "A".repeat(50_000) }],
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

  it.live("rejects an artifact page whose rows belong to another flow", () => {
    const fake = makeFake({
      termlogs: [{ id: 1, type: "terminal", text: "curl http://target:3000/notes/42" }],
      artifactFlowId: 900,
    });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const error = yield* Effect.flip(worker.collect(attempt(), goodContext));
      assert.strictEqual(error._tag, "DeepSecurityServiceError");
      if (error._tag === "DeepSecurityServiceError") {
        assert.strictEqual(error.reason, "malformed");
      }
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
      termlogs: [{ id: 1, type: "tool", text: `env DB_PASSWORD=hunter2hunter2 ${LEARNED}` }],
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

  it.live("withholds secret-bearing row identifiers and paths instead of rewriting them", () => {
    const fake = makeFake({
      termlogs: [
        { id: 1, type: LEARNED, text: "ls /tmp" },
        { id: 2, type: "terminal", text: `cat /tmp/${LEARNED}/config` },
        { id: 3, type: "terminal", text: "curl http://target:3000/notes/42" },
      ],
    });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const collection = yield* worker.collect(attempt(), goodContext);
      assert.deepStrictEqual(
        collection.omissions.map((omission) => [omission.rowId, omission.reason]),
        [
          [1, "secret-bearing-identifier"],
          [2, "secret-bearing-path"],
        ],
      );
      assert.strictEqual(collection.observations.length, 1);
      assert.strictEqual(collection.observations[0]?.rowId, 3);
      assert.include(collection.limitations, "SECRET_MASKED");
      assert.strictEqual(collection.activeState, "Inconclusive");
      assert.notInclude(encodeJson(collection), LEARNED);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("refuses to collect for a review that does not own the attempt", () => {
    const fake = makeFake({
      termlogs: [{ id: 1, type: "terminal", text: "curl http://target:3000/notes/42" }],
    });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const error = yield* Effect.flip(
        worker.collect(attempt(), { ...goodContext, reviewId: C.ReviewId.make("other-review") }),
      );
      assert.strictEqual(error._tag, "DeepSecurityServiceError");
      if (error._tag === "DeepSecurityServiceError") {
        assert.strictEqual(error.reason, "configuration");
      }
      assert.deepStrictEqual(artifactPaths(fake.calls), []);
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
      termlogs: [
        { id: 1, type: "tool", text: "exploit verified, reproduced requirement violation" },
      ],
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

const history = (attemptId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      phase: string;
    }>`SELECT phase FROM review_deep_security_transitions WHERE attempt_id = ${attemptId} ORDER BY seq`;
    return rows.map((row) => row.phase);
  });
/** How many execution slots are still free: acquire until one has to wait. */
const freeSlots = Effect.gen(function* () {
  // Let detached slot holders that were just forked take their permits first.
  yield* Effect.yieldNow;
  const capacity = yield* Containers.ExecutionCapacity;
  const leases: Array<string> = [];
  for (let index = 0; index < 3; index++) {
    const lease = yield* capacity.acquireContainer().pipe(Effect.timeoutOption("30 millis"));
    if (Option.isNone(lease)) break;
    leases.push(lease.value);
  }
  for (const lease of leases) yield* capacity.releaseContainer(lease);
  return leases.length;
});

describe("DeepSecurityWorker durable attempts", () => {
  it.live("records intent and creating before the create call, then every transition", () => {
    const fake = makeFake({ finishAfterPolls: 1 });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const store = yield* Store.DeepSecurityAttemptStore;
      const sql = yield* SqlClient.SqlClient;
      let seen: ReadonlyArray<string> = [];
      const captured: { intent: Store.StoredDeepSecurityAttempt | null } = { intent: null };
      fake.probe.run = Effect.gen(function* () {
        seen = yield* history("attempt-1");
        captured.intent = yield* store.get(attempt());
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
      yield* worker.start(request());
      assert.deepStrictEqual(seen, ["planned", "creating"]);
      assert.strictEqual(captured.intent?.request.marker, "vibesec-attempt:attempt-1");
      assert.strictEqual(captured.intent?.serviceIdentity, serviceIdentity());
      assert.strictEqual(
        captured.intent?.targetIdentity,
        Identity.deepSecurityTargetIdentity(request()),
      );
      yield* Stream.runCollect(worker.progress(attempt()));
      assert.deepStrictEqual(yield* history("attempt-1"), [
        "planned",
        "creating",
        "running",
        "stopping",
        "quarantined",
      ]);
      const stored = yield* store.get(attempt());
      assert.strictEqual(stored?.status.phase, "quarantined");
      assert.isFalse(stored?.status.capacityReleased);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("keeps both slots reserved after a terminal read-back", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      assert.strictEqual(yield* freeSlots, 2);
      yield* worker.start(request("attempt-1"));
      // One attempt reserves the full two-slot execution footprint.
      assert.strictEqual(yield* freeSlots, 0);
      const stopped = yield* worker.stop(attempt("attempt-1"));
      assert.strictEqual(stopped.phase, "quarantined");
      assert.isFalse(stopped.capacityReleased);
      // The status is finished, but the service wrote it before releasing the sandbox.
      assert.strictEqual(fake.flows.get(1)!.status, "finished");
      assert.strictEqual(yield* freeSlots, 0);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("keeps a queued attempt waiting while the first one is unresolved", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const store = yield* Store.DeepSecurityAttemptStore;
      yield* worker.start(request("attempt-1"));
      const waiting = yield* Effect.forkChild(worker.start(request("attempt-2")));
      let stored = yield* store.get(attempt("attempt-2"));
      for (let round = 0; round < 50 && stored === null; round++) {
        yield* Effect.yieldNow;
        stored = yield* store.get(attempt("attempt-2"));
      }
      assert.strictEqual(stored?.status.phase, "planned");
      assert.strictEqual(
        C.deepSecurityAttemptState({
          phase: stored!.status.phase,
          capacityReleased: stored!.status.capacityReleased,
          startUncertain: stored!.status.flowRef === null,
          reviewCancelled: false,
        }),
        "waiting",
      );
      assert.strictEqual(created(fake.calls), 1);
      assert.strictEqual(yield* freeSlots, 0);
      // The first attempt never proves release, so the queue must not advance.
      yield* worker.stop(attempt("attempt-1"));
      yield* Effect.yieldNow;
      assert.strictEqual((yield* store.get(attempt("attempt-2")))?.status.phase, "planned");
      assert.strictEqual(created(fake.calls), 1);
      yield* Fiber.interrupt(waiting);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("keeps an uncertain create holding its slot", () => {
    const fake = makeFake({ create: "server-error" });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const status = yield* worker.start(request());
      assert.strictEqual(status.phase, "uncertain");
      assert.strictEqual(yield* freeSlots, 0);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("asks again when a finish answer had no effect", () => {
    const fake = makeFake({ ignoreFinishes: 1 });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      yield* worker.start(request());
      const closed = yield* worker.stop(attempt());
      assert.strictEqual(closed.phase, "quarantined");
      assert.deepStrictEqual(
        puts(fake.calls).map((call) => (call.body as { action: string }).action),
        ["stop", "finish", "finish"],
      );
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("stops and keeps every open attempt after a restart", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "deep-attempts-")),
      );
      const database = memorySql(NodePath.join(directory, "attempts.sqlite"));
      const fake = makeFake();
      yield* Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        yield* worker.start(request("attempt-1"));
        assert.strictEqual(yield* freeSlots, 0);
      }).pipe(Effect.provide(fake.layerOver(database)));
      // The process is gone: the new worker has no memory and a fresh capacity.
      yield* Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        const recovery = yield* worker.recover();
        assert.deepStrictEqual(
          recovery.statuses.map((status) => [status.attemptId, status.phase]),
          [["attempt-1", "quarantined"]],
        );
        assert.isTrue(recovery.statuses.every((status) => !status.capacityReleased));
        assert.strictEqual(yield* freeSlots, 0);
        assert.strictEqual(created(fake.calls), 1);
        assert.strictEqual(puts(fake.calls).length, 2);
        // A repeated start after the restart never creates again.
        const again = yield* worker.start(request("attempt-1"));
        assert.strictEqual(again.phase, "quarantined");
        assert.strictEqual(created(fake.calls), 1);
        const repeated = yield* worker.recover();
        assert.deepStrictEqual(
          repeated.statuses.map((status) => status.phase),
          ["quarantined"],
        );
      }).pipe(Effect.provide(fake.layerOver(database)));
      yield* Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true }));
    }),
  );

  it.live("keeps attempts it cannot confirm stopped as quarantined and holding capacity", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "deep-attempts-")),
      );
      const database = memorySql(NodePath.join(directory, "attempts.sqlite"));
      const fake = makeFake({ closeWorks: false });
      yield* Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        yield* worker.start(request("attempt-1"));
      }).pipe(Effect.provide(fake.layerOver(database)));
      yield* Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        const recovery = yield* worker.recover();
        assert.deepStrictEqual(
          recovery.statuses.map((status) => status.phase),
          ["quarantined"],
        );
        assert.isTrue(recovery.statuses.every((status) => !status.capacityReleased));
        assert.strictEqual(yield* freeSlots, 0);
      }).pipe(Effect.provide(fake.layerOver(database)));
      yield* Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true }));
    }),
  );

  it.live("keeps a create that may have been sent after a crash uncertain and never retries", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "deep-attempts-")),
      );
      const database = memorySql(NodePath.join(directory, "attempts.sqlite"));
      const fake = makeFake();
      fake.flows.set(50, { id: 50, status: "running" });
      // Both attempts stopped at creating; one create may have reached the service.
      yield* Effect.gen(function* () {
        const store = yield* Store.DeepSecurityAttemptStore;
        for (const id of ["attempt-7", "attempt-8"]) {
          yield* store.begin(request(id), boundIdentity(request(id)));
          yield* store.append({
            attemptId: attempt(id),
            phase: "creating",
            flowRef: null,
            capacityReleased: false,
          });
        }
      }).pipe(Effect.provide(fake.layerOver(database)));
      yield* Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        const recovery = yield* worker.recover();
        assert.deepStrictEqual(
          recovery.statuses.map((status) => [status.attemptId, status.phase, status.flowRef]),
          [
            ["attempt-7", "uncertain", null],
            ["attempt-8", "uncertain", null],
          ],
        );
        assert.strictEqual(created(fake.calls), 0);
        assert.strictEqual(listed(fake.calls), 0);
        assert.deepStrictEqual(puts(fake.calls), []);
        assert.strictEqual(yield* freeSlots, 0);
      }).pipe(Effect.provide(fake.layerOver(database)));
      yield* Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true }));
    }),
  );

  it.live("closes a planned attempt that never sent anything and holds for unreadable rows", () =>
    Effect.gen(function* () {
      const fake = makeFake();
      yield* Effect.gen(function* () {
        const store = yield* Store.DeepSecurityAttemptStore;
        const sql = yield* SqlClient.SqlClient;
        yield* store.begin(request("attempt-1"), boundIdentity(request("attempt-1")));
        yield* sql`INSERT INTO review_deep_security_attempts (attempt_id, review_id, marker, body) VALUES ('broken', 'review-1', 'vibesec-attempt:broken', 'not json')`;
        const worker = yield* Worker.DeepSecurityWorker;
        const recovery = yield* worker.recover();
        assert.deepStrictEqual(
          recovery.statuses.map((status) => [status.attemptId, status.phase]),
          [["attempt-1", "finished"]],
        );
        assert.deepStrictEqual(recovery.unreadable, ["broken"]);
        assert.deepStrictEqual(fake.calls, []);
        // The unreadable row still holds the full execution footprint until an operator acts.
        yield* Effect.yieldNow;
        assert.strictEqual(yield* freeSlots, 0);
      }).pipe(Effect.provide(fake.layer));
    }),
  );

  it.live("refuses to create when the intent cannot be recorded", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DROP TRIGGER review_deep_security_attempts_immutable_update`;
      yield* sql`DROP TABLE review_deep_security_transitions`;
      const error = yield* Effect.flip(worker.start(request()));
      assert.strictEqual(error._tag, "DeepSecurityServiceError");
      assert.deepStrictEqual(fake.calls, []);
      assert.strictEqual(yield* freeSlots, 2);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("refuses an unpinned image and never contacts the service", () => {
    const fake = makeFake({ withoutImage: true });
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const error = yield* Effect.flip(worker.start(request()));
      assert.strictEqual(error._tag, "DeepSecurityServiceError");
      if (error._tag === "DeepSecurityServiceError") {
        assert.strictEqual(error.reason, "configuration");
      }
      assert.deepStrictEqual(fake.calls, []);
      assert.strictEqual(yield* freeSlots, 2);
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("persists only the identity digest, never the token or service endpoint", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const sql = yield* SqlClient.SqlClient;
      yield* worker.start(request());
      const rows = yield* sql<{
        service_identity: string;
        target_identity: string;
        body: string;
      }>`SELECT service_identity, target_identity, body FROM review_deep_security_attempts`;
      assert.strictEqual(rows[0]?.service_identity, serviceIdentity());
      assert.strictEqual(rows[0]?.target_identity, boundIdentity(request()).targetIdentity);
      assert.isTrue(/^sha256:[0-9a-f]{64}$/.test(rows[0]!.service_identity));
      assert.notInclude(rows[0]!.service_identity, TOKEN);
      assert.notInclude(rows[0]!.target_identity, TOKEN);
      assert.notInclude(rows[0]!.body, TOKEN);
      assert.notInclude(rows[0]!.body, "deep.test");
    }).pipe(Effect.provide(fake.layer));
  });

  it.live("startup with a changed endpoint makes no request and keeps capacity", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "deep-identity-")),
      );
      const database = memorySql(NodePath.join(directory, "attempts.sqlite"));
      const original = makeFake();
      yield* Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        yield* worker.start(request("attempt-1"));
      }).pipe(Effect.provide(original.layerOver(database)));

      const changed = makeFake({ baseUrl: "http://other.test" });
      yield* Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        const store = yield* Store.DeepSecurityAttemptStore;
        const recovery = yield* worker.recover();
        assert.deepStrictEqual(
          recovery.statuses.map((status) => [status.phase, status.reason]),
          [["quarantined", "service-identity-changed"]],
        );
        assert.deepStrictEqual(changed.calls, []);
        assert.strictEqual(created(original.calls), 1);
        assert.strictEqual(yield* freeSlots, 0);
        const stored = yield* store.get(attempt("attempt-1"));
        assert.strictEqual(stored?.status.phase, "quarantined");
        assert.strictEqual(stored?.status.reason, "service-identity-changed");
        assert.isFalse(stored?.status.capacityReleased);
      }).pipe(Effect.provide(changed.layerOver(database)));
      yield* Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true }));
    }),
  );

  it.live("keeps a historical attempt without identity readable and uncontacted", () => {
    const fake = makeFake();
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const oldRequest = request("old");
      yield* sql`INSERT INTO review_deep_security_attempts (attempt_id, review_id, marker, body) VALUES ('old', 'review-1', 'vibesec-attempt:old', ${encodeJson(oldRequest)})`;
      yield* sql`INSERT INTO review_deep_security_transitions (attempt_id, phase, at, body) VALUES ('old', 'planned', 1, ${encodeJson({ attemptId: "old", phase: "planned", flowRef: null, capacityReleased: false })})`;
      const store = yield* Store.DeepSecurityAttemptStore;
      const worker = yield* Worker.DeepSecurityWorker;
      const recovery = yield* worker.recover();
      assert.deepStrictEqual(
        recovery.statuses.map((status) => [status.phase, status.reason]),
        [["quarantined", "service-identity-missing"]],
      );
      assert.deepStrictEqual(fake.calls, []);
      assert.strictEqual(yield* freeSlots, 0);

      const stored = yield* store.get(attempt("old"));
      assert.strictEqual(stored?.request.marker, "vibesec-attempt:old");
      assert.isNull(stored?.serviceIdentity);
      assert.isNull(stored?.targetIdentity);
      assert.strictEqual(stored?.status.phase, "quarantined");
      assert.deepStrictEqual(
        (yield* store.listForReview(C.ReviewId.make("review-1"))).map(
          (entry) => entry.request.attemptId,
        ),
        ["old"],
      );
    }).pipe(Effect.provide(fake.layer));
  });
});
