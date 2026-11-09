import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Context, Deferred, Effect, Layer, Scope, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { TestClock } from "effect/testing";
import { runMigrations } from "../../persistence/Migrations.ts";
import * as Snapshots from "../SnapshotService.ts";
import * as MonitorService from "./MonitorService.ts";
import * as InputWatcher from "./InputWatcher.ts";
import * as ReviewScheduler from "./ReviewScheduler.ts";
import * as WorkSelector from "./WorkSelector.ts";

const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeWorkId = Schema.decodeUnknownSync(C.MonitorWorkId);
const decodeMonitor = Schema.decodeUnknownSync(C.MonitorRecord);
const admin = Schema.decodeUnknownSync(C.ReviewPrincipal)({
  id: "owner",
  repositories: ["repo"],
  scopes: ["create", "cancel", "read"],
});
const reader = Schema.decodeUnknownSync(C.ReviewPrincipal)({
  id: "reader",
  repositories: ["repo"],
  scopes: ["read"],
});
const config = Schema.decodeUnknownSync(C.MonitorConfig)({
  repositoryId: "repo",
  baseRef: "main",
  profileId: "profile",
  profileVersion: 1,
  requirements: [],
  exclusions: [],
});
const digest = (value: string) => value.padEnd(64, "0").slice(0, 64);

interface DispatchRecord {
  readonly work: ReviewScheduler.ScheduledWork;
  readonly job: C.ReviewJob;
  readonly done: Deferred.Deferred<void>;
}

interface Options {
  readonly filename?: string;
  readonly capture?: (attempt: number) => Effect.Effect<C.SourceSnapshot, C.ReviewError>;
}

const setup = (options: Options = {}) =>
  Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const database = yield* Layer.buildWithScope(
      NodeSqliteClient.layer({ filename: options.filename ?? ":memory:" }),
      scope,
    );
    const sql = Context.get(database, SqlClient.SqlClient);
    yield* runMigrations().pipe(Effect.provideService(SqlClient.SqlClient, sql));

    let captures = 0;
    const dispatches = new Map<string, DispatchRecord>();
    const cancels: Array<{ readonly job: C.ReviewJob; readonly reason: string }> = [];
    const snapshotFor = (attempt: number) =>
      decodeSnapshot({
        id: `snapshot-${attempt}`,
        repositoryId: "repo",
        baseCommit: attempt === 1 ? "old-base" : "new-base",
        headCommit: null,
        files: [{ path: "app.ts", digest: digest(`app-${attempt}`), mode: 0o100644, kind: "file" }],
        requirementsDigest: digest("requirements"),
        configDigest: digest("config"),
        root: `/fixture/snapshot-${attempt}`,
      });
    const snapshotService = Layer.succeed(Snapshots.SnapshotService, {
      capture: (repositoryId) =>
        Effect.gen(function* () {
          captures++;
          const snapshot =
            options.capture !== undefined
              ? yield* options.capture(captures)
              : snapshotFor(captures);
          yield* sql`INSERT OR IGNORE INTO review_snapshots (id, repository_id, body) VALUES (${snapshot.id}, ${repositoryId}, ${JSON.stringify(snapshot)})`.pipe(
            Effect.mapError(
              () =>
                new C.ReviewError({
                  code: "MONITOR_TEST",
                  message: "The snapshot fixture could not be stored.",
                  field: null,
                  retry: "none",
                }),
            ),
          );
          return { baseSnapshot: snapshot, snapshot };
        }),
    });
    const dispatch = Layer.succeed(ReviewScheduler.ReviewDispatch, {
      start: (work) =>
        Effect.gen(function* () {
          const done = yield* Deferred.make<void>();
          const job = decodeJob({
            id: `review-${work.id}`,
            state: "queued",
            input: work.input,
            snapshotId: `snapshot-${captures}`,
            baseSnapshotId: `snapshot-${captures}`,
            profile: {
              id: "profile",
              version: 1,
              routes: {
                discovery: {
                  connectionId: "connection",
                  model: "model",
                  options: {},
                  fallback: null,
                },
                investigation: {
                  connectionId: "connection",
                  model: "model",
                  options: {},
                  fallback: null,
                },
                challenge: {
                  connectionId: "connection",
                  model: "model",
                  options: {},
                  fallback: null,
                },
                reporting: {
                  connectionId: "connection",
                  model: "model",
                  options: {},
                  fallback: null,
                },
              },
              limits: MonitorService.AUTOMATIC_LIMITS,
            },
            cancellationReason: null,
          });
          dispatches.set(work.id, { work, job, done });
          return { job, done: Deferred.await(done) };
        }),
      cancel: (job, _principal, reason) =>
        Effect.sync(() => {
          cancels.push({ job, reason });
        }),
    });
    const monitorLayer = MonitorService.layer.pipe(
      Layer.provideMerge(ReviewScheduler.layer),
      Layer.provide(dispatch),
      Layer.provide(
        Layer.succeed(MonitorService.MonitorRoots, { get: () => Effect.succeed(null) }),
      ),
      Layer.provide(InputWatcher.layer),
      Layer.provide(WorkSelector.layer),
      Layer.provide(snapshotService),
      Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
    );
    const build = Effect.gen(function* () {
      const context = yield* Layer.buildWithScope(Layer.fresh(monitorLayer), scope);
      return {
        monitor: Context.get(context, MonitorService.MonitorService),
        scheduler: Context.get(context, ReviewScheduler.ReviewScheduler),
      };
    });
    const built = yield* build;
    return {
      ...built,
      build,
      sql,
      dispatches,
      cancels,
      get captures() {
        return captures;
      },
    };
  });

const settle = Effect.gen(function* () {
  yield* TestClock.adjust("750 millis");
  yield* Effect.yieldNow;
  yield* Effect.yieldNow;
});

describe("MonitorService", () => {
  it.effect("saves_within_750ms_coalesce", () =>
    Effect.gen(function* () {
      const rig = yield* setup();
      const record = yield* rig.monitor.create(config, admin);
      yield* rig.monitor.observe(record.id, "files");
      yield* TestClock.adjust("500 millis");
      yield* rig.monitor.observe(record.id, "files");
      expect(rig.dispatches.size).toBe(0);
      yield* settle;
      expect(rig.dispatches.size).toBe(1);
      const [work] = [...rig.dispatches.values()];
      expect(work!.work.input.mode).toBe("automatic");
      expect(work!.work.input.limits?.modelRequests).toBe(6);
    }),
  );

  it.effect("five_seconds_triggers_capture_attempt", () =>
    Effect.gen(function* () {
      const rig = yield* setup();
      const record = yield* rig.monitor.create(config, admin);
      for (let elapsed = 0; elapsed < 5_000; elapsed += 500) {
        yield* rig.monitor.observe(record.id, "files");
        yield* TestClock.adjust("500 millis");
        yield* Effect.yieldNow;
        if (elapsed < 4_500) expect(rig.dispatches.size).toBe(0);
      }
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(rig.captures).toBeGreaterThanOrEqual(1);
      expect(rig.dispatches.size).toBe(1);
    }),
  );

  it.effect("unstable_capture_dispatches_nothing", () =>
    Effect.gen(function* () {
      const rig = yield* setup({
        capture: () =>
          Effect.fail(
            new C.ReviewError({
              code: "UNSTABLE_INPUT",
              message: "Saved input changed during capture.",
              field: null,
              retry: "safe",
            }),
          ),
      });
      const record = yield* rig.monitor.create(config, admin);
      yield* rig.monitor.observe(record.id, "files");
      yield* settle;
      expect(rig.dispatches.size).toBe(0);
      expect(rig.cancels).toEqual([]);
      const rows = yield* rig.sql<{ state: string }>`SELECT state FROM review_monitor_work`;
      expect(rows).toEqual([{ state: "interrupted" }]);
    }),
  );

  it.effect("superseded_work_is_cancelled", () =>
    Effect.gen(function* () {
      const rig = yield* setup();
      const record = yield* rig.monitor.create(config, admin);
      yield* rig.monitor.observe(record.id, "files");
      yield* settle;
      expect(rig.dispatches.size).toBe(1);
      const first = [...rig.dispatches.values()][0]!;
      // Detailed work is independent of automatic supersession.
      const detailed: ReviewScheduler.ScheduledWork = {
        ...first.work,
        id: decodeWorkId("detailed-work"),
        mode: "detailed",
      };
      yield* rig.scheduler.enqueue(detailed);
      yield* rig.monitor.observe(record.id, "base");
      yield* settle;
      expect(rig.cancels).toEqual([{ job: first.job, reason: "superseded" }]);
      expect(rig.dispatches.size).toBe(3);
      expect(rig.cancels.some(({ job }) => String(job.id) === "detailed-work")).toBe(false);
    }),
  );

  it.effect("restart_pauses_monitors", () =>
    Effect.gen(function* () {
      const rig = yield* setup();
      const created = yield* rig.monitor.create(config, admin);
      expect(created.state).toBe("enabled");
      const restarted = yield* rig.build;
      const recovered = yield* restarted.monitor.inspect(created.id, reader);
      expect(recovered.state).toBe("paused");
      expect(rig.dispatches.size).toBe(0);
      yield* restarted.monitor.resume(created.id, admin);
      yield* settle;
      expect(rig.dispatches.size).toBe(1);
    }),
  );

  it.effect("monitor administration requires create and cancel scopes", () =>
    Effect.gen(function* () {
      const rig = yield* setup();
      const denied = yield* Effect.flip(rig.monitor.create(config, reader));
      expect(denied.code).toBe("FORBIDDEN");
      const created = yield* rig.monitor.create(config, admin);
      const deniedPause = yield* Effect.flip(rig.monitor.pause(created.id, reader));
      expect(deniedPause.code).toBe("FORBIDDEN");
      expect((yield* rig.monitor.inspect(created.id, reader)).id).toBe(created.id);
      expect(decodeMonitor(yield* rig.monitor.pause(created.id, admin)).state).toBe("paused");
    }),
  );
});
