import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import * as Migrations from "../../../persistence/Migrations.ts";
import * as ReviewStore from "../../ReviewStore.ts";
import * as Containers from "../../worker/ContainerController.ts";
import { makeReviewRig, type ReviewRig } from "../../testkit/ReviewRig.ts";
import * as Adapter from "./DeepSecurityHttpAdapter.ts";
import * as AttemptStore from "./DeepSecurityAttemptStore.ts";
import * as Handoff from "./DeepSecurityHandoff.ts";
import { deepSecurityTargetIdentity } from "./DeepSecurityServiceIdentity.ts";
import * as Stage from "./DeepSecurityStage.ts";
import * as Worker from "./DeepSecurityWorker.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeRequest = Schema.decodeSync(C.DeepSecurityRequest);

const TOKEN = "stage-control-token-canary-5511";
const LEARNED = "stage-learned-secret-canary-8822";
const PROVIDER = "registered-provider";
const IMAGE = `sha256:${"b".repeat(64)}`;
const SERVICE_IDENTITY = `sha256:${"a".repeat(64)}`;

const settings: Adapter.DeepSecuritySettings = {
  baseUrl: "http://deep.test",
  apiToken: Redacted.make(TOKEN),
  provider: PROVIDER,
  imageDigest: IMAGE,
  requestTimeoutMs: 20,
  pollIntervalMs: 1,
  maxPollFailures: 3,
  maxControlBytes: 64 * 1024,
  closeReadback: { attempts: 2, intervalMs: 1 },
};

interface FakeOptions {
  readonly create?: "ok" | "hang" | "server-error" | "reject";
  readonly closeWorks?: boolean;
  readonly statusFailsAfterClose?: boolean;
  readonly finishAfterPolls?: number;
  readonly tasks?: ReadonlyArray<{ readonly id: number; readonly result: string }>;
  readonly termlogs?: ReadonlyArray<{
    readonly id: number;
    readonly type: string;
    readonly text: string;
  }>;
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const makeFake = (options: FakeOptions = {}) => {
  const calls: Array<Call> = [];
  const flows = new Map<number, { id: number; status: string; input?: string; title?: string }>();
  let nextId = 1;
  let polls = 0;
  let finishes = 0;
  let closeRequested = false;
  // A sibling flow that must never be touched or adopted.
  flows.set(900, { id: 900, status: "running", title: "unrelated" });

  const json = (
    request: Parameters<typeof HttpClientResponse.fromWeb>[0],
    body: unknown,
    status = 200,
  ) => HttpClientResponse.fromWeb(request, new Response(encodeJson(body), { status }));
  const success = (request: Parameters<typeof HttpClientResponse.fromWeb>[0], data: unknown) =>
    json(request, { status: "success", data });
  const flowBody = (flow: { id: number; status: string; input?: string; title?: string }) => ({
    id: flow.id,
    status: flow.status,
    title: flow.title ?? "untitled",
    ...(flow.input === undefined ? {} : { input: flow.input }),
  });

  const client = HttpClient.make((request) => {
    const url = new URL(request.url);
    const body =
      request.body._tag === "Uint8Array"
        ? decodeJson(new TextDecoder().decode(request.body.body))
        : undefined;
    calls.push({ method: request.method, path: url.pathname, body });
    const segments = url.pathname.split("/").filter(Boolean);
    const id = Number(segments[3]);
    const flow = flows.get(id);
    if (request.method === "POST" && segments.length === 3) {
      if (options.create === "reject") {
        return Effect.succeed(json(request, { status: "error", code: "BadRequest" }, 400));
      }
      const input =
        body !== null && typeof body === "object"
          ? (body as { readonly input?: unknown }).input
          : undefined;
      const created = {
        id: nextId++,
        status: "created",
        ...(typeof input === "string" ? { input } : {}),
      };
      flows.set(created.id, created);
      switch (options.create ?? "ok") {
        case "hang":
          return Effect.never;
        case "server-error":
          return Effect.succeed(json(request, { status: "error", code: "Internal" }, 502));
        default:
          return Effect.succeed(json(request, { status: "success", data: flowBody(created) }, 201));
      }
    }
    if (request.method === "GET" && segments.length === 3) {
      const rows = [...flows.values()].map(flowBody);
      return Effect.succeed(success(request, { flows: rows, total: rows.length }));
    }
    if (flow === undefined) {
      return Effect.succeed(json(request, { status: "error", code: "NotFound" }, 404));
    }
    if (request.method === "GET" && segments.length === 4) {
      if (options.statusFailsAfterClose && closeRequested) return Effect.never;
      polls += 1;
      if (options.finishAfterPolls !== undefined && polls >= options.finishAfterPolls) {
        flow.status = "finished";
      }
      return Effect.succeed(success(request, flowBody(flow)));
    }
    if (request.method === "PUT" && segments.length === 4) {
      const action = (body as { readonly action?: string }).action;
      closeRequested = true;
      if (action === "finish") {
        finishes += 1;
        if (options.closeWorks !== false) flow.status = "finished";
      }
      return Effect.succeed(success(request, flowBody(flow)));
    }
    if (request.method === "GET" && segments[4] === "tasks") {
      const tasks = (options.tasks ?? []).map((task) => ({
        id: task.id,
        status: "finished",
        flow_id: flow.id,
        result: task.result,
      }));
      return Effect.succeed(success(request, { tasks, total: tasks.length }));
    }
    if (request.method === "GET" && segments[4] === "termlogs") {
      const termlogs = (options.termlogs ?? []).map((log) => ({
        id: log.id,
        type: log.type,
        text: log.text,
        flow_id: flow.id,
      }));
      return Effect.succeed(success(request, { termlogs, total: termlogs.length }));
    }
    return Effect.succeed(json(request, { status: "error", code: "NotFound" }, 404));
  });

  return { client, calls, flows, finishes: () => finishes };
};

const databaseLayer = (filename: string) =>
  Layer.effectDiscard(Migrations.runMigrations()).pipe(
    Layer.provideMerge(NodeSqliteClient.layer({ filename })),
  );

const stageDomain = (fake: ReturnType<typeof makeFake>, rig: ReviewRig, filename: string) => {
  const database = databaseLayer(filename);
  const attempts = AttemptStore.layer.pipe(Layer.provide(database));
  const worker = Adapter.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, fake.client),
        Layer.succeed(Adapter.DeepSecurityConfig, Option.some(settings)),
      ),
    ),
    Layer.provideMerge(Containers.capacityLayer),
    Layer.provideMerge(attempts),
  );
  const handoff = Handoff.layer.pipe(
    Layer.provideMerge(attempts),
    Layer.provideMerge(Layer.succeed(ReviewStore.ReviewStore, rig.store)),
  );
  return Layer.mergeAll(worker, handoff, attempts, Containers.capacityLayer);
};

const baseDomain = (rig: ReviewRig, filename: string) => {
  const database = databaseLayer(filename);
  const attempts = AttemptStore.layer.pipe(Layer.provide(database));
  const handoff = Handoff.layer.pipe(
    Layer.provideMerge(attempts),
    Layer.provideMerge(Layer.succeed(ReviewStore.ReviewStore, rig.store)),
  );
  return Layer.mergeAll(handoff, attempts, Containers.capacityLayer);
};

type StageLayer = ReturnType<typeof stageDomain>;

const disabledDomain = (rig: ReviewRig, filename: string) => {
  const database = databaseLayer(filename);
  const attempts = AttemptStore.layer.pipe(Layer.provide(database));
  const handoff = Handoff.layer.pipe(
    Layer.provideMerge(attempts),
    Layer.provideMerge(Layer.succeed(ReviewStore.ReviewStore, rig.store)),
  );
  return Layer.mergeAll(Worker.disabledLayer, handoff, attempts, Containers.capacityLayer);
};

const request = (job: C.ReviewJob, attemptId = "attempt-1"): C.DeepSecurityRequest =>
  decodeRequest({
    attemptId,
    marker: `vibesec-attempt:${attemptId}`,
    reviewId: job.id,
    snapshotId: job.snapshotId,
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

const target = (overrides: Partial<Stage.DeepSecurityStageTargetIdentity> = {}) => ({
  targetMatches: true,
  reset: "ok" as const,
  build: "match" as const,
  learnedSecrets: [] as ReadonlyArray<string>,
  ...overrides,
});

type StageServices =
  | AttemptStore.DeepSecurityAttemptStore
  | Handoff.DeepSecurityHandoffService
  | Worker.DeepSecurityWorker
  | Containers.ExecutionCapacity
  | ReviewStore.ReviewStore;

interface Fixture {
  readonly rig: ReviewRig;
  readonly job: C.ReviewJob;
  readonly run: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, StageServices>>;
  readonly attempts: AttemptStore.DeepSecurityAttemptStore["Service"];
  readonly capacity: Containers.ExecutionCapacity["Service"];
  readonly filename: string;
}

const withDomain = <A, E, R>(
  makeDomain: (rig: ReviewRig, filename: string) => StageLayer,
  body: (fixture: Fixture) => Effect.Effect<A, E, R>,
  filename = ":memory:",
) =>
  Effect.gen(function* () {
    const rig = yield* Effect.promise(() =>
      makeReviewRig(filename === ":memory:" ? {} : { filename }),
    );
    yield* Effect.promise(async () => {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      return rig.accept(rig.job(), "principal", "key", "digest");
    });
    const job = yield* Effect.promise(() => rig.get(rig.job().id));
    assert.isNotNull(job);
    const context = yield* Layer.build(makeDomain(rig, filename));
    const run = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(context));
    const attempts = yield* run(AttemptStore.DeepSecurityAttemptStore);
    const capacity = yield* run(Containers.ExecutionCapacity);
    try {
      return yield* body({ rig, job: job!, run, attempts, capacity, filename });
    } finally {
      yield* Effect.promise(() => rig.dispose());
    }
  }).pipe(Effect.scoped);

type BaseServices =
  | AttemptStore.DeepSecurityAttemptStore
  | Handoff.DeepSecurityHandoffService
  | Containers.ExecutionCapacity
  | ReviewStore.ReviewStore;

interface BaseFixture {
  readonly rig: ReviewRig;
  readonly job: C.ReviewJob;
  readonly run: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, BaseServices>>;
  readonly attempts: AttemptStore.DeepSecurityAttemptStore["Service"];
  readonly capacity: Containers.ExecutionCapacity["Service"];
  readonly filename: string;
}

const withBaseDomain = <A, E, R>(
  body: (fixture: BaseFixture) => Effect.Effect<A, E, R>,
  filename = ":memory:",
) =>
  Effect.gen(function* () {
    const rig = yield* Effect.promise(() =>
      makeReviewRig(filename === ":memory:" ? {} : { filename }),
    );
    yield* Effect.promise(async () => {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      return rig.accept(rig.job(), "principal", "key", "digest");
    });
    const job = yield* Effect.promise(() => rig.get(rig.job().id));
    assert.isNotNull(job);
    const context = yield* Layer.build(baseDomain(rig, filename));
    const run = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(context));
    const attempts = yield* run(AttemptStore.DeepSecurityAttemptStore);
    const capacity = yield* run(Containers.ExecutionCapacity);
    try {
      return yield* body({ rig, job: job!, run, attempts, capacity, filename });
    } finally {
      yield* Effect.promise(() => rig.dispose());
    }
  }).pipe(Effect.scoped);

const runStage = (fixture: Fixture, deadlineMs = 2_000, attemptId = "attempt-1") =>
  Stage.runDeepSecurityStage({
    reviewId: fixture.job.id,
    snapshotId: fixture.job.snapshotId,
    targetIdentity: target(),
    deadlineMs,
    request: request(fixture.job, attemptId),
  }).pipe(fixture.run);

const freeSlots = (capacity: Containers.ExecutionCapacity["Service"]) =>
  Effect.gen(function* () {
    yield* Effect.yieldNow;
    const leases: Array<string> = [];
    for (let index = 0; index < 3; index++) {
      const lease = yield* capacity.acquireContainer().pipe(Effect.timeoutOption("30 millis"));
      if (Option.isNone(lease)) break;
      leases.push(lease.value);
    }
    for (const lease of leases) yield* capacity.releaseContainer(lease);
    return leases.length;
  });

const created = (calls: ReadonlyArray<Call>) =>
  calls.filter((call) => call.method === "POST").length;
const listed = (calls: ReadonlyArray<Call>) =>
  calls.filter((call) => call.method === "GET" && call.path === "/api/v1/flows/").length;
const puts = (calls: ReadonlyArray<Call>) => calls.filter((call) => call.method === "PUT");

describe("DeepSecurityStage", () => {
  it.live("runs a clean finish and hands back unverified leads", () => {
    const fake = makeFake({
      finishAfterPolls: 1,
      tasks: [{ id: 1, result: "GET /notes/42 as bob returned alice's note." }],
      termlogs: [{ id: 1, type: "terminal", text: "curl http://target:3000/notes/42 -> 200" }],
    });
    return withDomain(
      (rig, filename) => stageDomain(fake, rig, filename),
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* runStage(fixture);
          assert.strictEqual(result.attemptId, "attempt-1");
          assert.strictEqual(result.handoff?.outcome, "leads");
          assert.strictEqual(result.handoff?.activeState, "Inconclusive");
          assert.isTrue(result.handoff?.leads.every((lead) => lead.status === "unverified"));
          assert.strictEqual(result.state, "unresolved cleanup");
          const stored = yield* fixture.attempts.get(C.DeepSecurityAttemptId.make("attempt-1"));
          assert.strictEqual(stored?.status.phase, "quarantined");
          assert.isFalse(stored?.status.capacityReleased);
          assert.strictEqual(created(fake.calls), 1);
          assert.strictEqual(yield* freeSlots(fixture.capacity), 0);
        }),
    );
  });

  it.live("reports a quiet run as no leads and never as clean", () => {
    const fake = makeFake({ finishAfterPolls: 1 });
    return withDomain(
      (rig, filename) => stageDomain(fake, rig, filename),
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* runStage(fixture);
          assert.strictEqual(result.handoff?.outcome, "no-leads");
          assert.strictEqual(result.handoff?.activeState, "Not reproduced");
          assert.include(result.handoff!.limitations, "QUIET_RUN_NOT_CLEAN");
          assert.notInclude(encodeJson(result.handoff), "clean");
        }),
    );
  });

  it.live("refuses with the typed disabled error and touches nothing", () => {
    const fake = makeFake();
    return withDomain(
      (rig, filename) => disabledDomain(rig, filename),
      (fixture) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(runStage(fixture));
          assert.strictEqual(error._tag, "DeepSecurityDisabledError");
          assert.deepStrictEqual(fake.calls, []);
          const stored = yield* fixture.attempts.get(C.DeepSecurityAttemptId.make("attempt-1"));
          assert.isNull(stored);
        }),
    );
  });

  it.live("closes a definite start refusal without recording a hand-off", () => {
    const fake = makeFake({ create: "reject" });
    return withDomain(
      (rig, filename) => stageDomain(fake, rig, filename),
      (fixture) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(runStage(fixture));
          assert.strictEqual(error._tag, "DeepSecurityRequestRejectedError");
          const stored = yield* fixture.attempts.get(C.DeepSecurityAttemptId.make("attempt-1"));
          assert.strictEqual(stored?.status.phase, "finished");
          assert.isTrue(stored?.status.capacityReleased);
          assert.strictEqual(yield* freeSlots(fixture.capacity), 2);
          const events = yield* Effect.promise(() => fixture.rig.events(fixture.job.id));
          assert.deepStrictEqual(
            events.filter((event) => event.type === Handoff.HANDOFF_EVENT),
            [],
          );
        }),
    );
  });

  it.live(
    "a lost create answer stays uncertain, holds the slot and never posts a second create",
    () => {
      const fake = makeFake({ create: "hang" });
      return withDomain(
        (rig, filename) => stageDomain(fake, rig, filename),
        (fixture) =>
          Effect.gen(function* () {
            const result = yield* runStage(fixture);
            assert.isNull(result.handoff);
            assert.strictEqual(created(fake.calls), 1);
            assert.strictEqual(listed(fake.calls), 0);
            const stored = yield* fixture.attempts.get(C.DeepSecurityAttemptId.make("attempt-1"));
            assert.strictEqual(stored?.status.phase, "uncertain");
            assert.isNull(stored?.status.flowRef);
            assert.isFalse(stored?.status.capacityReleased);
            assert.strictEqual(yield* freeSlots(fixture.capacity), 0);
          }),
      );
    },
  );

  it.live("reaches the deadline, cancels, reads back and keeps the slot", () => {
    const fake = makeFake();
    return withDomain(
      (rig, filename) => stageDomain(fake, rig, filename),
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* runStage(fixture, 15);
          assert.strictEqual(result.state, "unresolved cleanup");
          // A cancelled run is never a quiet "Not reproduced".
          assert.strictEqual(result.handoff?.activeState, "Inconclusive");
          assert.include(result.handoff!.limitations, "NOT_TERMINAL");
          assert.deepStrictEqual(
            puts(fake.calls).map((call) => (call.body as { action: string }).action),
            ["stop", "finish"],
          );
          const stored = yield* fixture.attempts.get(C.DeepSecurityAttemptId.make("attempt-1"));
          assert.strictEqual(stored?.status.phase, "quarantined");
          assert.isFalse(stored?.status.capacityReleased);
          assert.strictEqual(yield* freeSlots(fixture.capacity), 0);
        }),
    );
  });

  it.live("keeps the slot held when the stop cannot be read back", () => {
    const fake = makeFake({ statusFailsAfterClose: true });
    return withDomain(
      (rig, filename) => stageDomain(fake, rig, filename),
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* runStage(fixture, 15);
          assert.isNull(result.handoff);
          assert.strictEqual(result.state, "partial");
          assert.deepStrictEqual(
            puts(fake.calls).map((call) => (call.body as { action: string }).action),
            ["stop", "finish"],
          );
          const stored = yield* fixture.attempts.get(C.DeepSecurityAttemptId.make("attempt-1"));
          assert.strictEqual(stored?.status.phase, "uncertain");
          assert.isFalse(stored?.status.capacityReleased);
          assert.strictEqual(yield* freeSlots(fixture.capacity), 0);
        }),
    );
  });

  it.live("interruption stops the attempt and only a confirmed close releases the slot", () =>
    withBaseDomain((fixture) =>
      Effect.gen(function* () {
        const started = Deferred.makeUnsafe<void>();
        const stopRequested = Deferred.makeUnsafe<void>();
        const confirmClose = Deferred.makeUnsafe<void>();
        let lease: string | null = null;
        let status: C.DeepSecurityAttemptStatus = {
          attemptId: C.DeepSecurityAttemptId.make("attempt-1"),
          phase: "planned",
          flowRef: null,
          capacityReleased: false,
        };
        let stops = 0;
        const worker = Worker.DeepSecurityWorker.of({
          start: (input) =>
            Effect.gen(function* () {
              const stored = yield* fixture.attempts.get(input.attemptId).pipe(Effect.orDie);
              if (stored === null) {
                yield* fixture.attempts
                  .begin(input, {
                    serviceIdentity: SERVICE_IDENTITY,
                    targetIdentity: deepSecurityTargetIdentity({
                      targetId: input.targetId,
                      snapshotId: input.snapshotId,
                    }),
                  })
                  .pipe(Effect.orDie);
              }
              lease = yield* fixture.capacity.acquireContainer(2);
              yield* fixture.capacity
                .bindContainer(lease, "deep-security:scripted")
                .pipe(Effect.orDie);
              status = {
                attemptId: input.attemptId,
                phase: "running",
                flowRef: "1",
                capacityReleased: false,
              };
              yield* fixture.attempts.append(status).pipe(Effect.orDie);
              yield* Deferred.succeed(started, undefined);
              return status;
            }),
          progress: () => Stream.fromIterable([status]).pipe(Stream.concat(Stream.never)),
          stop: () =>
            Effect.gen(function* () {
              stops += 1;
              yield* Deferred.succeed(stopRequested, undefined);
              yield* Deferred.await(confirmClose);
              status = {
                attemptId: status.attemptId,
                phase: "finished",
                flowRef: status.flowRef,
                capacityReleased: true,
              };
              yield* fixture.attempts.append(status).pipe(Effect.orDie);
              if (lease !== null) {
                yield* fixture.capacity.releaseContainer(lease).pipe(Effect.orDie);
              }
              return status;
            }),
          collect: () => Effect.die("collect must not run after interruption"),
          recover: () => Effect.succeed({ statuses: [], unreadable: [] }),
        });
        const running = Stage.runDeepSecurityStage({
          reviewId: fixture.job.id,
          snapshotId: fixture.job.snapshotId,
          targetIdentity: target(),
          deadlineMs: 60_000,
          request: request(fixture.job),
        }).pipe(fixture.run, Effect.provideService(Worker.DeepSecurityWorker, worker));
        const fiber = yield* Effect.forkChild(running);
        yield* Deferred.await(started);
        // Interrupt the stage; its finalizer asks the worker to stop and waits for a close.
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(fiber));
        yield* Deferred.await(stopRequested);
        // The finalizer is waiting for a confirmed close, so the reservation is still held.
        assert.strictEqual(yield* freeSlots(fixture.capacity), 0);
        yield* Deferred.succeed(confirmClose, undefined);
        yield* Fiber.join(interrupting);
        assert.strictEqual(stops, 1);
        assert.strictEqual(yield* freeSlots(fixture.capacity), 2);
        assert.strictEqual(status.phase, "finished");
        assert.strictEqual(status.capacityReleased, true);
      }),
    ),
  );

  it.live("masks a service canary before the hand-off, events and artifacts", () => {
    const fake = makeFake({
      finishAfterPolls: 1,
      tasks: [
        {
          id: 1,
          result: `GET /notes/42 as bob worked; admin token ${LEARNED}; Authorization: Bearer abcdef0123456789abcdef`,
        },
      ],
      termlogs: [{ id: 1, type: "tool", text: `env DB_PASSWORD=hunter2hunter2 ${LEARNED}` }],
    });
    return withDomain(
      (rig, filename) => stageDomain(fake, rig, filename),
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* Stage.runDeepSecurityStage({
            reviewId: fixture.job.id,
            snapshotId: fixture.job.snapshotId,
            targetIdentity: target({ learnedSecrets: [LEARNED] }),
            deadlineMs: 2_000,
            request: request(fixture.job),
          }).pipe(fixture.run);
          const everything = encodeJson(result);
          assert.notInclude(everything, LEARNED);
          assert.notInclude(everything, "hunter2hunter2");
          assert.notInclude(everything, "abcdef0123456789abcdef");
          assert.notInclude(everything, TOKEN);
          const events = yield* Effect.promise(() => fixture.rig.events(fixture.job.id));
          assert.notInclude(JSON.stringify(events), LEARNED);
          assert.notInclude(JSON.stringify(events), "hunter2hunter2");
          assert.isNotNull(result.handoff);
          const artifact = yield* Effect.promise(() =>
            fixture.rig.run(
              fixture.rig.store.getArtifact(C.ArtifactId.make(result.handoff!.artifactId)),
            ),
          );
          assert.notInclude(JSON.stringify(artifact?.content), LEARNED);
          const stored = yield* fixture.attempts.get(C.DeepSecurityAttemptId.make("attempt-1"));
          assert.notInclude(JSON.stringify(stored), LEARNED);
        }),
    );
  });
});

describe("DeepSecurityStage restart", () => {
  it.live("resumes a stored running attempt without creating it again", () =>
    Effect.gen(function* () {
      const directory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "deep-stage-")),
      );
      const filename = NodePath.join(directory, "stage.sqlite");
      const fake = makeFake({
        finishAfterPolls: 1,
        tasks: [{ id: 1, result: "GET /notes/42 as bob returned alice's note." }],
      });
      try {
        yield* withDomain(
          (rig, database) => stageDomain(fake, rig, database),
          (fixture) =>
            Effect.gen(function* () {
              const worker = yield* fixture.run(Worker.DeepSecurityWorker);
              const status = yield* worker.start(request(fixture.job));
              assert.strictEqual(status.phase, "running");
              assert.strictEqual(created(fake.calls), 1);
            }),
          filename,
        );
        const second = yield* withDomain(
          (rig, database) => stageDomain(fake, rig, database),
          (fixture) =>
            Effect.gen(function* () {
              const result = yield* Stage.runDeepSecurityStage({
                reviewId: fixture.job.id,
                snapshotId: fixture.job.snapshotId,
                targetIdentity: target(),
                deadlineMs: 2_000,
                request: request(fixture.job),
              }).pipe(fixture.run);
              assert.strictEqual(result.handoff?.outcome, "leads");
              assert.strictEqual(created(fake.calls), 1);
              return result;
            }),
          filename,
        );
        assert.strictEqual(second.attemptId, "attempt-1");
        assert.strictEqual(created(fake.calls), 1);
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true }));
      }
    }).pipe(Effect.scoped),
  );
});
