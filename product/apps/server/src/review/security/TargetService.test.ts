import { expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import * as C from "@t3tools/contracts";
import * as Containers from "../worker/ContainerController.ts";
import * as Checks from "./AccessRuleCheck.ts";
import * as Targets from "./TargetService.ts";
import { rig, profile, snapshotId } from "./TargetTestRig.ts";

it.effect("target_build_matches_snapshot", () =>
  rig(
    {},
    Effect.gen(function* () {
      const service = yield* Targets.TargetService;
      const target = yield* service.start(snapshotId, profile.id);
      expect(target.snapshotId).toBe(snapshotId);
      expect(target.buildStatus).toBe("match");
      expect(target.resetStatus).toBe("ok");
      expect((yield* service.get(target.id)).activeReproductionAccepted).toBe(true);
      yield* service.stop(target.id);
    }),
  ),
);
it.effect("failed_reset_blocks_active_label", () =>
  rig(
    { resetFails: true },
    Effect.gen(function* () {
      const service = yield* Targets.TargetService;
      const target = yield* service.start(snapshotId, profile.id);
      expect(target.resetStatus).toBe("failed");
      expect((yield* service.get(target.id)).activeReproductionAccepted).toBe(false);
      expect((yield* service.get(target.id)).reviewState).toBe("partial");
      yield* service.stop(target.id);
    }),
  ),
);
it.effect("build mismatch blocks active claims", () =>
  rig(
    { mismatch: true },
    Effect.gen(function* () {
      const service = yield* Targets.TargetService;
      const target = yield* service.start(snapshotId, profile.id);
      expect(target.buildStatus).toBe("mismatch");
      expect((yield* service.get(target.id)).activeReproductionAccepted).toBe(false);
      yield* service.stop(target.id);
    }),
  ),
);
it.effect("target_occupies_two_execution_slots", () =>
  rig(
    {},
    Effect.gen(function* () {
      const service = yield* Targets.TargetService;
      const capacity = yield* Containers.ExecutionCapacity;
      const target = yield* service.start(snapshotId, profile.id);
      const waiting = yield* Effect.forkChild(capacity.acquireContainer());
      yield* Effect.yieldNow;
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* service.stop(target.id);
      const lease = yield* Fiber.join(waiting);
      yield* capacity.releaseContainer(lease);
    }),
  ),
);
it.effect("cross_target_reference_is_rejected", () =>
  rig(
    {},
    Effect.gen(function* () {
      expect(
        (yield* Effect.result(
          (yield* Checks.AccessRuleCheck).run(
            C.TargetId.make("other"),
            profile.rules[0]!,
            yield* Effect.abortSignal,
          ),
        ))._tag,
      ).toBe("Failure");
    }),
  ),
);
it.effect("source tampering is rejected before provisioning", () =>
  rig(
    { sourceMismatch: true },
    Effect.gen(function* () {
      const service = yield* Targets.TargetService;
      expect((yield* Effect.result(service.start(snapshotId, profile.id)))._tag).toBe("Failure");
    }),
  ),
);
it.effect("queued target admission does not block the current target stop", () =>
  rig(
    {},
    Effect.gen(function* () {
      const service = yield* Targets.TargetService;
      const first = yield* service.start(snapshotId, profile.id);
      const waiting = yield* Effect.forkChild(service.start(snapshotId, profile.id));
      yield* Effect.yieldNow;
      yield* service.stop(first.id);
      const second = yield* Fiber.join(waiting);
      yield* service.stop(second.id);
    }),
  ),
);

it.effect("materializes the captured bytes rather than a workspace path", () => {
  let files: ReadonlyArray<Containers.WorkerFile> = [];
  return rig(
    {
      onProvision: (value) => {
        files = value;
      },
    },
    Effect.gen(function* () {
      const service = yield* Targets.TargetService;
      const target = yield* service.start(snapshotId, profile.id);
      expect(
        files.map((file) => ({ path: file.path, text: Buffer.from(file.bytes).toString() })),
      ).toEqual([{ path: "app.js", text: "snapshot source" }]);
      yield* service.stop(target.id);
    }),
  );
});
