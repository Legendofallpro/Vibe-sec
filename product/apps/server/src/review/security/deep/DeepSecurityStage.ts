/*
 * One deep security attempt as a review stage. The engine opts in, hands over a snapshot and a
 * target, and gets back a hand-off of unverified leads. Nothing here can raise a finding's
 * evidence state; the leads are only ever "Not reproduced" or "Inconclusive".
 *
 * Running the stage
 *
 * 1. Reject a request whose review or snapshot does not match the caller's identity. A target
 *    identity that does not match is a fact for collection, not a reason to skip the run.
 * 2. Ask the worker to start the attempt. The worker persists the intent (and its service and
 *    target identity) before it waits for capacity or sends anything to the service.
 * 3. If the create answer was lost, the attempt stays uncertain and holds its capacity slot. A
 *    flow carries no field that proves ownership (the adapter's header explains why), so the
 *    stage never lists flows to adopt one and never posts a second create.
 * 4. Follow the attempt until it ends or the stage deadline passes. A deadline cancels through
 *    stop and finish, then reads back. An interruption does the same in an uninterruptible
 *    finalizer, so a slot is never dropped just because the caller went away.
 * 5. Collect only when an owned flow exists. Rows are sealed, masked, bounded and mapped by the
 *    existing evidence code before the hand-off records them.
 * 6. Return the durable attempt state and the hand-off. Capacity is released only when the
 *    worker itself confirms a close; a terminal read-back that cannot prove resource release
 *    stays quarantined and keeps its slot. A stage that never got a flow returns no hand-off.
 */
import * as C from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { deepSecurityTargetIdentity } from "./DeepSecurityServiceIdentity.ts";
import * as AttemptStore from "./DeepSecurityAttemptStore.ts";
import * as Handoff from "./DeepSecurityHandoff.ts";
import * as Worker from "./DeepSecurityWorker.ts";

/** Facts the target service established about the instance the worker explored. */
export interface DeepSecurityStageTargetIdentity {
  /** Optional, and must agree with the request when present. */
  readonly targetId?: C.TargetId;
  /** Optional, and must agree with the request when present. */
  readonly snapshotId?: C.SnapshotId;
  /** False for any run that could not be tied to the admitted target. */
  readonly targetMatches?: boolean;
  readonly reset?: "ok" | "failed" | "unknown";
  readonly build?: "match" | "mismatch" | "unknown";
  /** Secrets learned by the review, masked out before any row is retained. */
  readonly learnedSecrets?: ReadonlyArray<string>;
}

export interface DeepSecurityStageInput {
  readonly reviewId: C.ReviewId;
  readonly snapshotId: C.SnapshotId;
  /** The target identity record, or its canonical reference string. */
  readonly targetIdentity: DeepSecurityStageTargetIdentity | string;
  /** The stage's own remaining time. The request budget can only shorten it, never extend it. */
  readonly deadlineMs: number;
  readonly request: C.DeepSecurityRequest;
}

export interface DeepSecurityStageResult {
  readonly attemptId: C.DeepSecurityAttemptId;
  /** The durable attempt state. A missing or unresolved close is never "completed". */
  readonly state: C.DeepSecurityAttemptState;
  /** Null when the attempt never reached an owned flow, so there is nothing to hand over. */
  readonly handoff: C.DeepSecurityHandoff | null;
}

const configuration = () => new Worker.DeepSecurityServiceError({ reason: "configuration" });

const storage = () => new Worker.DeepSecurityServiceError({ reason: "storage" });

const targetFacts = (
  input: DeepSecurityStageInput,
): {
  readonly targetMatches: boolean;
  readonly reset: "ok" | "failed" | "unknown";
  readonly build: "match" | "mismatch" | "unknown";
  readonly learnedSecrets: ReadonlyArray<string>;
} => {
  const { request } = input;
  if (typeof input.targetIdentity === "string") {
    return {
      targetMatches:
        input.targetIdentity ===
        deepSecurityTargetIdentity({ targetId: request.targetId, snapshotId: request.snapshotId }),
      reset: "unknown",
      build: "unknown",
      learnedSecrets: [],
    };
  }
  const identity = input.targetIdentity;
  const agrees =
    (identity.targetId === undefined || identity.targetId === request.targetId) &&
    (identity.snapshotId === undefined || identity.snapshotId === request.snapshotId);
  return {
    targetMatches: agrees && identity.targetMatches !== false,
    reset: identity.reset ?? "unknown",
    build: identity.build ?? "unknown",
    learnedSecrets: identity.learnedSecrets ?? [],
  };
};

const needsStop = (status: C.DeepSecurityAttemptStatus) =>
  status.phase === "planned" ||
  status.phase === "creating" ||
  status.phase === "running" ||
  status.phase === "stopping";

const collectable = (status: C.DeepSecurityAttemptStatus) =>
  status.flowRef !== null &&
  (status.phase === "running" ||
    status.phase === "stopping" ||
    status.phase === "quarantined" ||
    status.phase === "finished");

/**
 * Runs one admitted deep security attempt. It owns the order of start, follow, cancel,
 * collect and hand-off; capacity and closure accounting stay with the worker.
 */
export const runDeepSecurityStage = (
  input: DeepSecurityStageInput,
): Effect.Effect<
  DeepSecurityStageResult,
  Worker.DeepSecurityError | C.ReviewError,
  | Worker.DeepSecurityWorker
  | Handoff.DeepSecurityHandoffService
  | AttemptStore.DeepSecurityAttemptStore
> =>
  Effect.gen(function* () {
    const worker = yield* Worker.DeepSecurityWorker;
    const attempts = yield* AttemptStore.DeepSecurityAttemptStore;
    const handoffs = yield* Handoff.DeepSecurityHandoffService;
    const { request } = input;
    const attemptId = request.attemptId;

    // The caller's identity is the same one written into the request. A mismatch is refused
    // before any store read, capacity wait or service call.
    if (
      request.reviewId !== input.reviewId ||
      request.snapshotId !== input.snapshotId ||
      !Number.isFinite(input.deadlineMs) ||
      input.deadlineMs <= 0
    ) {
      return yield* configuration();
    }
    // A target that did not match is not a reason to skip collection; the facts are handed to
    // the evidence code, which then keeps the run Inconclusive instead of quiet.
    const facts = targetFacts(input);

    // The worker writes the intent before it waits for capacity or sends the create. Reading it
    // back here proves the stage is driven by a durable attempt, not only by in-memory state.
    let status = yield* worker.start(request);
    const stored = yield* attempts.get(attemptId).pipe(Effect.mapError(storage));
    if (stored === null) return yield* storage();
    if (
      stored.request.reviewId !== input.reviewId ||
      stored.request.snapshotId !== input.snapshotId ||
      stored.request.targetId !== request.targetId
    ) {
      return yield* configuration();
    }

    // The request's own budget can only shorten the stage deadline, never extend it.
    const deadline = Math.min(input.deadlineMs, request.budgets.deadlineMs);
    let cancelled = false;
    if (needsStop(status)) {
      const last = yield* Ref.make(status);
      const followed = worker
        .progress(attemptId)
        .pipe(Stream.runForEach((next) => Ref.set(last, next)));
      const finishedInTime = yield* followed.pipe(
        Effect.timeoutOption(Duration.millis(Math.max(1, deadline))),
      );
      status = yield* Ref.get(last);
      // Either the deadline passed or progress stopped without a terminal answer. Either way,
      // cancellation is stop -> finish -> read back; an acknowledgement alone is not closure.
      if (Option.isNone(finishedInTime) || needsStop(status)) {
        cancelled = true;
        status = yield* worker.stop(attemptId);
      }
    }

    const collection = collectable(status)
      ? yield* worker.collect(attemptId, {
          reviewId: input.reviewId,
          targetMatches: facts.targetMatches,
          reset: facts.reset,
          build: facts.build,
          learnedSecrets: facts.learnedSecrets,
        })
      : null;

    // A cancelled run is never a quiet "Not reproduced": it examined only part of the scope.
    const limitations = collection === null ? [] : collection.limitations;
    const handoff =
      collection === null
        ? null
        : yield* handoffs.record({
            reviewId: input.reviewId,
            attemptId,
            observations: collection.observations,
            leads: collection.leads,
            activeState: cancelled ? "Inconclusive" : collection.activeState,
            limitations: cancelled
              ? [...new Set<C.DeepSecurityLimitation>([...limitations, "NOT_TERMINAL"])]
              : limitations,
          });

    return {
      attemptId,
      state: C.deepSecurityAttemptState({
        phase: status.phase,
        capacityReleased: status.capacityReleased,
        startUncertain: status.flowRef === null,
        reviewCancelled: false,
      }),
      handoff,
    };
  }).pipe(
    // Interruption, timeout and any later failure still drive cancellation. The worker keeps
    // the slot unless it can confirm the close itself, and this finalizer never releases it.
    Effect.onExit((exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : Effect.ignore(
            Effect.flatMap(Worker.DeepSecurityWorker, (worker) =>
              worker.stop(input.request.attemptId),
            ),
          ),
    ),
  );
