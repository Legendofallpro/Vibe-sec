import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Semaphore } from "effect";
import * as Engine from "../AutomatedReviewService.ts";

export interface ScheduledWork {
  readonly id: C.MonitorWorkId;
  readonly monitorId: C.MonitorId;
  readonly repositoryId: string;
  readonly mode: C.ReviewMode;
  readonly baseRef: string;
  readonly input: C.CreateReviewInput;
  readonly principal: C.ReviewPrincipal;
  readonly onStarted?: (job: C.ReviewJob) => Effect.Effect<void, C.ReviewError>;
}

export interface StartedWork {
  readonly job: C.ReviewJob;
  /** Completes when the dispatched review reaches a terminal recorded state. */
  readonly done: Effect.Effect<void, C.ReviewError>;
}

/** Transport-free port: the scheduler never starts provider work itself. */
export class ReviewDispatch extends Context.Service<
  ReviewDispatch,
  {
    readonly start: (work: ScheduledWork) => Effect.Effect<StartedWork, C.ReviewError>;
    readonly cancel: (
      job: C.ReviewJob,
      principal: C.ReviewPrincipal,
      reason: string,
    ) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/automatic/ReviewDispatch") {}

/**
 * Fair two-slot queue. Detailed work is ordered first, and while detailed work waits an automatic
 * job may occupy at most one slot so the other stays reserved for that detailed job.
 */
export class ReviewScheduler extends Context.Service<
  ReviewScheduler,
  {
    readonly enqueue: (work: ScheduledWork) => Effect.Effect<void, C.ReviewError>;
    readonly complete: (id: C.MonitorWorkId) => Effect.Effect<void, C.ReviewError>;
    readonly cancel: (id: C.MonitorWorkId, reason: string) => Effect.Effect<void, C.ReviewError>;
    readonly cancelMonitor: (
      monitorId: C.MonitorId,
      reason: string,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly active: () => Effect.Effect<ReadonlyArray<C.ReviewJob>>;
    readonly waiting: () => Effect.Effect<ReadonlyArray<ScheduledWork>>;
  }
>()("t3/review/automatic/ReviewScheduler") {}

const CAPACITY = 2;

export const layer = Layer.effect(
  ReviewScheduler,
  Effect.gen(function* () {
    const dispatch = yield* ReviewDispatch;
    const scope = yield* Effect.scope;
    const gate = yield* Semaphore.make(1);
    const waiting = new Map<
      C.MonitorWorkId,
      { readonly work: ScheduledWork; readonly at: number }
    >();
    const running = new Map<
      C.MonitorWorkId,
      { readonly work: ScheduledWork; readonly job: C.ReviewJob }
    >();
    let sequence = 0;

    const pump = (): Effect.Effect<void, C.ReviewError> =>
      Effect.suspend(() =>
        Effect.gen(function* () {
          while (running.size < CAPACITY) {
            const ordered = [...waiting.values()].sort(
              (left, right) =>
                Number(right.work.mode === "detailed") - Number(left.work.mode === "detailed") ||
                left.at - right.at,
            );
            const chosen = ordered.find(
              ({ work }) =>
                ![...running.values()].some(
                  (entry) =>
                    entry.work.repositoryId === work.repositoryId && entry.work.mode === work.mode,
                ),
            );
            if (!chosen) break;
            if (
              chosen.work.mode === "automatic" &&
              ordered.some(({ work }) => work.mode === "detailed") &&
              running.size >= 1
            )
              break;
            waiting.delete(chosen.work.id);
            const started = yield* dispatch.start(chosen.work).pipe(Effect.result);
            if (started._tag === "Failure") continue;
            running.set(chosen.work.id, { work: chosen.work, job: started.success.job });
            if (chosen.work.onStarted)
              yield* chosen.work.onStarted(started.success.job).pipe(Effect.ignore);
            yield* Effect.forkIn(
              started.success.done.pipe(
                Effect.ensuring(
                  gate
                    .withPermit(
                      Effect.gen(function* () {
                        running.delete(chosen.work.id);
                        yield* pump();
                      }),
                    )
                    .pipe(Effect.ignore),
                ),
                Effect.ignore,
              ),
              scope,
            );
          }
        }),
      );

    const enqueue = (work: ScheduledWork) =>
      gate.withPermit(
        Effect.gen(function* () {
          if (waiting.has(work.id) || running.has(work.id)) return;
          waiting.set(work.id, { work, at: sequence++ });
          yield* pump();
        }),
      );

    const complete = (id: C.MonitorWorkId) =>
      gate.withPermit(
        Effect.gen(function* () {
          running.delete(id);
          yield* pump();
        }),
      );

    const cancel = (id: C.MonitorWorkId, reason: string) =>
      gate.withPermit(
        Effect.gen(function* () {
          const queued = waiting.get(id);
          if (queued) {
            waiting.delete(id);
            return;
          }
          const active = running.get(id);
          if (!active) return;
          running.delete(id);
          yield* dispatch.cancel(active.job, active.work.principal, reason).pipe(Effect.ignore);
          yield* pump();
        }),
      );

    const cancelMonitor = (monitorId: C.MonitorId, reason: string) =>
      gate.withPermit(
        Effect.gen(function* () {
          const ids = [
            ...[...waiting.values()]
              .filter(({ work }) => work.monitorId === monitorId && work.mode === "automatic")
              .map(({ work }) => work.id),
            ...[...running.values()]
              .filter(({ work }) => work.monitorId === monitorId && work.mode === "automatic")
              .map(({ work }) => work.id),
          ];
          for (const id of ids) {
            const queued = waiting.get(id);
            if (queued) {
              waiting.delete(id);
              continue;
            }
            const active = running.get(id);
            if (!active) continue;
            running.delete(id);
            yield* dispatch.cancel(active.job, active.work.principal, reason).pipe(Effect.ignore);
          }
          yield* pump();
        }),
      );

    return ReviewScheduler.of({
      enqueue,
      complete,
      cancel,
      cancelMonitor,
      active: () => Effect.sync(() => [...running.values()].map((entry) => entry.job)),
      waiting: () => Effect.sync(() => [...waiting.values()].map((entry) => entry.work)),
    });
  }),
);

/** Production adapter: accepted reviews still pass through the engine's own durable queue. */
export const automatedReviewDispatchLayer = Layer.effect(
  ReviewDispatch,
  Effect.gen(function* () {
    const reviews = yield* Engine.AutomatedReviewService;
    const terminal = (state: C.ReviewState) => !["queued", "running", "cancelling"].includes(state);
    const waitFor = (id: C.ReviewId, principal: C.ReviewPrincipal) =>
      Effect.gen(function* () {
        for (;;) {
          const job = yield* reviews.inspect(id, principal).pipe(Effect.result);
          if (job._tag === "Failure" || terminal(job.success.state)) return;
          yield* Effect.sleep("1 second");
        }
      });
    return ReviewDispatch.of({
      start: (work) =>
        Effect.gen(function* () {
          const job = yield* reviews.create(work.input, work.principal, `monitor:${work.id}`);
          yield* reviews.dispatchPending();
          return { job, done: waitFor(job.id, work.principal) };
        }),
      cancel: (job, principal, reason) =>
        reviews.cancel(job.id, principal, reason).pipe(Effect.asVoid),
    });
  }),
);
