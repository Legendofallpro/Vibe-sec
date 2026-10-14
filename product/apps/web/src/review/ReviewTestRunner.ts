import { type Context, Effect, Queue } from "effect";
import type { HttpClient } from "effect/unstable/http";
import type { ReviewEffectRunner } from "./ReviewClient";

/** DOM requests run independently in this test's scope, matching the connected client runtime. */
export const makeReviewTestRunner = Effect.fn(function* (
  context: Context.Context<HttpClient.HttpClient>,
) {
  const requests = yield* Queue.unbounded<Effect.Effect<void>>();
  const pending = new Set<Promise<unknown>>();
  yield* Queue.take(requests).pipe(
    Effect.flatMap((operation) => Effect.forkChild(operation)),
    Effect.forever,
    Effect.forkChild,
  );
  const run: ReviewEffectRunner = (operation) => {
    const promise = new Promise<Effect.Success<typeof operation>>((resolve, reject) => {
      Queue.offerUnsafe(
        requests,
        operation.pipe(
          Effect.provide(context),
          Effect.matchCause({ onSuccess: resolve, onFailure: reject }),
        ),
      );
    });
    pending.add(promise);
    void promise.then(
      () => pending.delete(promise),
      () => pending.delete(promise),
    );
    return promise;
  };
  return Object.assign(run, {
    settle: async () => {
      await Promise.allSettled(pending);
    },
  });
});
