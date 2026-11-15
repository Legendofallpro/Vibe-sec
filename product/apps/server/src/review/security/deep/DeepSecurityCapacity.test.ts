import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer } from "effect";
import * as Containers from "../../worker/ContainerController.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";
import * as Capacity from "./DeepSecurityCapacity.ts";

it.effect("does not expose execution admission until durable ownership is inspected", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const result = yield* Deferred.make<Store.OpenDeepSecurityAttempts>();
    const unused = () => Effect.die("unexpected store operation");
    const store = Layer.succeed(Store.DeepSecurityAttemptStore, {
      begin: unused,
      append: unused,
      get: unused,
      listForReview: unused,
      listOpen: () =>
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(result))),
    });
    let admitted = false;
    const consumer = Effect.gen(function* () {
      const capacity = yield* Containers.ExecutionCapacity;
      const lease = yield* capacity.acquireContainer(2);
      admitted = true;
      yield* capacity.releaseContainer(lease);
    }).pipe(
      Effect.provide(
        Capacity.guardedLayer.pipe(Layer.provide(store), Layer.provide(Containers.capacityLayer)),
      ),
    );
    const waiting = yield* Effect.forkChild(consumer);
    yield* Deferred.await(entered);
    assert.isFalse(admitted);
    assert.isUndefined(waiting.pollUnsafe());
    yield* Deferred.succeed(result, { open: [], unreadable: [] });
    yield* Fiber.join(waiting);
    assert.isTrue(admitted);
  }),
);
