import { Cause, type Context, Effect, Exit, Fiber, Queue } from "effect";
import type { HttpClient } from "effect/unstable/http";
import type { ReviewEffectRunner } from "./ReviewClient";

/** DOM requests run independently in this test's scope, matching the connected client runtime. */
export const makeReviewTestRunner = Effect.fn(function* (
  context: Context.Context<HttpClient.HttpClient>,
) {
  const requests = yield* Queue.unbounded<Effect.Effect<void>>();
  const finite = new Set<Promise<unknown>>();
  const pending = new Set<Promise<unknown>>();
  const rejectQueued = new Set<() => void>();
  let open = true;
  const dispatcher = yield* Queue.take(requests).pipe(
    Effect.flatMap((operation) => Effect.forkChild(operation)),
    Effect.forever,
    Effect.forkChild,
  );
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      open = false;
      yield* Fiber.interrupt(dispatcher);
      for (const reject of rejectQueued) reject();
      yield* Effect.promise(() => Promise.allSettled(pending));
    }),
  );
  const run: ReviewEffectRunner = (operation, options) => {
    const signal = options?.signal;
    if (!open || signal?.aborted)
      return Promise.reject(new Error("The review request scope is closed."));
    let rejectIfQueued: () => void;
    const promise = new Promise<Effect.Success<typeof operation>>((resolve, reject) => {
      rejectIfQueued = () => reject(new Error("The review request scope is closed."));
      rejectQueued.add(rejectIfQueued);
      const cancelled = signal
        ? Effect.callback<never>((resume) => {
            const abort = () => resume(Effect.interrupt);
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
            return Effect.sync(() => signal.removeEventListener("abort", abort));
          })
        : Effect.never;
      Queue.offerUnsafe(
        requests,
        Effect.suspend(() => (signal?.aborted ? Effect.interrupt : operation)).pipe(
          Effect.provide(context),
          Effect.raceFirst(cancelled),
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) resolve(exit.value);
              else reject(Cause.squash(exit.cause));
            }),
          ),
          Effect.ignore,
        ),
      );
    });
    pending.add(promise);
    // Subscriptions have explicit delivery/abort milestones; finite UI barriers must stay usable.
    if (!signal) finite.add(promise);
    const settled = () => {
      pending.delete(promise);
      finite.delete(promise);
      rejectQueued.delete(rejectIfQueued);
    };
    void promise.then(settled, settled);
    return promise;
  };
  return Object.assign(run, {
    settle: async () => {
      await Promise.allSettled(finite);
    },
  });
});
