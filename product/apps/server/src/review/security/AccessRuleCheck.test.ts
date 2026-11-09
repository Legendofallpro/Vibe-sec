import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as C from "@t3tools/contracts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Checks from "./AccessRuleCheck.ts";
import * as Targets from "./TargetService.ts";
import { rig, profile, snapshotId } from "./TargetTestRig.ts";

const decodeObservation = Schema.decodeUnknownEffect(
  Schema.fromJsonString(C.AccessRuleObservation),
);
const check = (
  options: Parameters<typeof rig>[0],
  inspect: (result: import("@t3tools/contracts").AccessRuleObservation) => void,
) =>
  rig(
    options,
    Effect.gen(function* () {
      const targets = yield* Targets.TargetService;
      const checks = yield* Checks.AccessRuleCheck;
      const target = yield* targets.start(snapshotId, profile.id);
      inspect(yield* checks.run(target.id, profile.rules[0]!, new AbortController().signal));
      yield* targets.stop(target.id);
    }),
  );
it.effect("allowed_and_denied_controls_are_required", () =>
  check({ missingDenied: true }, (result) => {
    expect(result.activeReproductionAccepted).toBe(false);
    expect(result.outcome).toBe("setup_failed");
  }),
);
it.effect("redirect_outside_target_is_denied", () =>
  check({ redirect: true }, (result) => {
    expect(result.activeReproductionAccepted).toBe(false);
    expect(result.limitations).toContain("REDIRECT_DENIED");
  }),
);
it.effect("exact assertions and sanitized test credentials", () =>
  check({}, (result) => {
    expect(result.outcome).toBe("completed");
    expect(result.activeReproductionAccepted).toBe(true);
    expect(result.exchanges).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain("test-secret");
  }),
);
it.effect("body mismatch is retained", () =>
  check({ wrongBody: true }, (result) => {
    expect(result.activeReproductionAccepted).toBe(false);
    expect(result.exchanges[0]?.passed).toBe(false);
  }),
);
it.effect("cancellation is honored before dispatch", () =>
  rig(
    {},
    Effect.gen(function* () {
      const targets = yield* Targets.TargetService;
      const checks = yield* Checks.AccessRuleCheck;
      const target = yield* targets.start(snapshotId, profile.id);
      const controller = new AbortController();
      controller.abort();
      const result = yield* checks.run(target.id, profile.rules[0]!, controller.signal);
      expect(result.outcome).toBe("cancelled");
      expect(result.exchanges).toEqual([]);
      yield* targets.stop(target.id);
    }),
  ),
);
it.effect("each check requires a fresh successful reset", () => {
  const options = { resetFails: false };
  return rig(
    options,
    Effect.gen(function* () {
      const targets = yield* Targets.TargetService;
      const checks = yield* Checks.AccessRuleCheck;
      const target = yield* targets.start(snapshotId, profile.id);
      options.resetFails = true;
      const result = yield* checks.run(target.id, profile.rules[0]!, yield* Effect.abortSignal);
      expect(result.activeReproductionAccepted).toBe(false);
      expect(result.resetStatus).toBe("failed");
      yield* targets.stop(target.id);
    }),
  );
});
it.effect("outside-target rule is rejected before HTTP", () =>
  rig(
    {},
    Effect.gen(function* () {
      const targets = yield* Targets.TargetService;
      const checks = yield* Checks.AccessRuleCheck;
      const target = yield* targets.start(snapshotId, profile.id);
      expect(
        (yield* Effect.result(
          checks.run(
            target.id,
            { ...profile.rules[0]!, path: "//other:3000/note" },
            yield* Effect.abortSignal,
          ),
        ))._tag,
      ).toBe("Failure");
      yield* targets.stop(target.id);
    }),
  ),
);
it.effect("cancellation during HTTP preserves partial exchanges", () => {
  const controller = new AbortController();
  return rig(
    { cancelDuring: controller },
    Effect.gen(function* () {
      const targets = yield* Targets.TargetService;
      const checks = yield* Checks.AccessRuleCheck;
      const target = yield* targets.start(snapshotId, profile.id);
      const result = yield* checks.run(target.id, profile.rules[0]!, controller.signal);
      expect(result.outcome).toBe("cancelled");
      expect(result.activeReproductionAccepted).toBe(false);
      expect(result.exchanges).toHaveLength(1);
      yield* targets.stop(target.id);
    }),
  );
});
it.effect("persists sanitized exchanges as immutable managed evidence", () =>
  rig(
    {},
    Effect.gen(function* () {
      const targets = yield* Targets.TargetService;
      const checks = yield* Checks.AccessRuleCheck;
      const sql = yield* SqlClient.SqlClient;
      const target = yield* targets.start(snapshotId, profile.id);
      const result = yield* checks.run(target.id, profile.rules[0]!, yield* Effect.abortSignal);
      const rows = yield* sql<{
        body: string;
      }>`SELECT body FROM review_target_observations WHERE id=${result.id}`;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.body).not.toContain("test-secret");
      const saved = yield* decodeObservation(rows[0]!.body);
      expect(saved).toEqual(result);
      expect(saved.exchanges[0]?.requestHeaders.authorization).toBe("[MASKED]");
      expect((yield* targets.get(target.id)).instance.resetStatus).toBe("unknown");
      expect(
        (yield* Effect.result(sql`UPDATE review_target_observations SET body='{}'`))._tag,
      ).toBe("Failure");
      yield* targets.stop(target.id);
    }),
  ),
);
it.effect("unavailable test credentials produce a stored setup failure", () =>
  rig(
    { accountUnavailable: true },
    Effect.gen(function* () {
      const targets = yield* Targets.TargetService;
      const checks = yield* Checks.AccessRuleCheck;
      const target = yield* targets.start(snapshotId, profile.id);
      const observation = yield* checks.run(
        target.id,
        profile.rules[0]!,
        yield* Effect.abortSignal,
      );
      expect(observation.outcome).toBe("setup_failed");
      expect(observation.exchanges).toEqual([]);
      expect(observation.limitations).toContain("ACCOUNT_UNAVAILABLE");
      yield* targets.stop(target.id);
    }),
  ),
);
