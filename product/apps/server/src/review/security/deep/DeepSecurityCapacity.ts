import { Context, Effect, Layer } from "effect";
import * as Containers from "../../worker/ContainerController.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";

/** Local ownership accounting only. No remote service is trusted to resolve this quarantine. */
export class DeepSecurityStartupStatus extends Context.Service<
  DeepSecurityStartupStatus,
  {
    readonly unresolved: ReadonlyArray<string>;
    readonly unreadable: ReadonlyArray<string>;
    readonly ownershipReadFailed: boolean;
    readonly quarantined: boolean;
  }
>()("t3/review/security/deep/DeepSecurityCapacity/DeepSecurityStartupStatus") {}

// Expose capacity only after durable ownership has been inspected. One full reservation blocks
// new execution even if several old attempts exist; acquiring one per attempt would deadlock boot.
export const guardedLayer = Layer.unwrap(
  Effect.gen(function* () {
    const capacity = yield* Containers.ExecutionCapacity;
    const store = yield* Store.DeepSecurityAttemptStore;
    const ownership = yield* Effect.result(store.listOpen());
    const status = {
      unresolved:
        ownership._tag === "Success"
          ? ownership.success.open.map((entry) => entry.request.attemptId)
          : [],
      unreadable: ownership._tag === "Success" ? ownership.success.unreadable : [],
      ownershipReadFailed: ownership._tag === "Failure",
      quarantined:
        ownership._tag === "Failure" ||
        ownership.success.open.length > 0 ||
        ownership.success.unreadable.length > 0,
    };
    if (status.quarantined) {
      const lease = yield* capacity.acquireContainer(2);
      yield* capacity.bindContainer(lease, "deep-security:unresolved-ownership").pipe(Effect.orDie);
    }
    return Layer.mergeAll(
      Layer.succeed(Containers.ExecutionCapacity, capacity),
      Layer.succeed(DeepSecurityStartupStatus, status),
    );
  }),
);

export const layer = guardedLayer.pipe(
  Layer.provide(Store.layer),
  Layer.provide(Containers.capacityLayer),
);
