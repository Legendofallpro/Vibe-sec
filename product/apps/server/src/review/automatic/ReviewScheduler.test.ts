import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Context, Deferred, Effect, Layer, Scope, Schema } from "effect";
import * as ReviewScheduler from "./ReviewScheduler.ts";

const workId = Schema.decodeUnknownSync(C.MonitorWorkId);
const monitorId = Schema.decodeUnknownSync(C.MonitorId);
const jobId = Schema.decodeUnknownSync(C.ReviewId);
const principal = Schema.decodeUnknownSync(C.ReviewPrincipal)({
  id: "owner",
  repositories: ["repo-a", "repo-b"],
  scopes: ["create", "cancel", "read"],
});
const profile = Schema.decodeUnknownSync(C.ReviewProfile)({
  id: "profile",
  version: 1,
  routes: Object.fromEntries(
    ["discovery", "investigation", "challenge", "reporting"].map((role) => [
      role,
      { connectionId: "connection", model: "model", options: {}, fallback: null },
    ]),
  ) as C.ReviewProfile["routes"],
  limits: {
    jobMs: 90_000,
    taskMs: 90_000,
    checkMs: 60_000,
    preparationMs: 90_000,
    modelRequests: 6,
    interventionsPerCandidate: 8,
  },
});

const setup = () =>
  Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const starts: Array<ReviewScheduler.ScheduledWork> = [];
    const cancels: Array<{ readonly id: C.ReviewId; readonly reason: string }> = [];
    const dispatch = Layer.succeed(ReviewScheduler.ReviewDispatch, {
      start: (work) =>
        Effect.gen(function* () {
          starts.push(work);
          const done = yield* Deferred.make<void>();
          return {
            job: {
              id: jobId(`review-${work.id}`),
              state: "queued",
              input: work.input,
              snapshotId: "snapshot",
              baseSnapshotId: "snapshot",
              profile,
              cancellationReason: null,
            } as C.ReviewJob,
            done: Deferred.await(done),
          };
        }),
      cancel: (job, _principal, reason) =>
        Effect.sync(() => {
          cancels.push({ id: job.id, reason });
        }),
    });
    const context = yield* Layer.buildWithScope(
      Layer.fresh(ReviewScheduler.layer.pipe(Layer.provide(dispatch))),
      scope,
    );
    const work = (id: string, mode: C.ReviewMode, repositoryId: string) =>
      ({
        id: workId(id),
        monitorId: monitorId("monitor"),
        repositoryId,
        mode,
        baseRef: "main",
        input: {
          repositoryId,
          mode,
          input: { kind: "saved", baseRef: "main" },
          profileId: profile.id,
          profileVersion: profile.version,
          requirements: [],
          exclusions: [],
          limits: null,
          targetProfileId: null,
        },
        principal,
      }) satisfies ReviewScheduler.ScheduledWork;
    return {
      scheduler: Context.get(context, ReviewScheduler.ReviewScheduler),
      starts,
      cancels,
      work,
    };
  });

const ids = (jobs: ReadonlyArray<C.ReviewJob>) => jobs.map((job) => String(job.id)).sort();

describe("ReviewScheduler", () => {
  it.effect("detailed_queue_keeps_reserved_slot", () =>
    Effect.gen(function* () {
      const rig = yield* setup();
      yield* rig.scheduler.enqueue(rig.work("auto-a", "automatic", "repo-a"));
      yield* rig.scheduler.enqueue(rig.work("auto-b", "automatic", "repo-b"));
      expect(ids(yield* rig.scheduler.active())).toEqual(["review-auto-a", "review-auto-b"]);
      yield* rig.scheduler.enqueue(rig.work("auto-c", "automatic", "repo-c"));
      yield* rig.scheduler.enqueue(rig.work("detailed", "detailed", "repo-d"));
      expect((yield* rig.scheduler.waiting()).map((work) => String(work.id))).toEqual([
        "auto-c",
        "detailed",
      ]);
      yield* rig.scheduler.complete(workId("auto-a"));
      // The freed slot goes to the waiting detailed job, not the earlier automatic one.
      expect(ids(yield* rig.scheduler.active())).toEqual(["review-auto-b", "review-detailed"]);
      expect((yield* rig.scheduler.waiting()).map((work) => String(work.id))).toEqual(["auto-c"]);
      yield* rig.scheduler.complete(workId("detailed"));
      expect(ids(yield* rig.scheduler.active())).toEqual(["review-auto-b", "review-auto-c"]);
    }),
  );

  it.effect("cancel_monitor_leaves_detailed_work_running", () =>
    Effect.gen(function* () {
      const rig = yield* setup();
      yield* rig.scheduler.enqueue(rig.work("auto", "automatic", "repo-a"));
      yield* rig.scheduler.enqueue(rig.work("detailed", "detailed", "repo-a"));
      yield* rig.scheduler.cancelMonitor(monitorId("monitor"), "monitor-paused");
      expect(rig.cancels).toEqual([{ id: jobId("review-auto"), reason: "monitor-paused" }]);
      expect(ids(yield* rig.scheduler.active())).toEqual(["review-detailed"]);
    }),
  );
});
