import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Stream } from "effect";
import * as Review from "./ProviderReview.ts";

const input: Review.ProviderReviewOpenInput = {
  owner: {
    kind: "review",
    reviewId: C.ReviewId.make("review"),
    taskId: C.TaskId.make("task"),
    attemptId: "attempt",
  },
  providerSessionId: C.ProviderSessionId.make("review-session"),
  modelSelection: {
    instanceId: C.ProviderInstanceId.make("opencode"),
    model: "opencode-go/model-id",
  },
  bindingIdentity: "a".repeat(64),
  profileId: "profile",
  location: "/prepared/role",
  tools: {
    endpoint: "http://127.0.0.1/review",
    authorizationHeader: "Bearer private-canary",
    inventoryDigest: "b".repeat(64),
  },
};
const ready: Review.ProviderReviewReady = {
  runtimeVersion: "2.0.1",
  actualModel: input.modelSelection.model,
  profileId: input.profileId,
  inventoryDigest: input.tools.inventoryDigest,
  policy: "accepted",
};
const runtime = (
  facts = ready,
  events: Review.ProviderReviewRuntime["events"] = Stream.empty,
): Review.ProviderReviewRuntime => ({
  ready: Effect.succeed(facts),
  send: () => Effect.void,
  events,
  stop: Effect.succeed(Review.unknownClosure),
  close: Effect.succeed(Review.unknownClosure),
});
const driver = C.ProviderDriverKind.make("opencode");
it.effect("review facts retain exact Go model IDs and refuse unsafe or substituted readiness", () =>
  Effect.gen(function* () {
    expect(Review.validOpenInput(input)).toBe(true);
    expect(yield* Review.validateRuntime(input, runtime(), driver).ready).toEqual(ready);
    for (const model of [
      "/private/path",
      "https://example/model",
      "model\ncontrol",
      "model\u0000control",
      "a".repeat(513),
      "model/../other",
      "model//other",
    ])
      expect(
        Review.validOpenInput({ ...input, modelSelection: { ...input.modelSelection, model } }),
      ).toBe(false);
    for (const facts of [
      { ...ready, actualModel: "other/model" },
      { ...ready, actualModel: "/private/path" },
      { ...ready, profileId: "foreign" },
      { ...ready, inventoryDigest: "c".repeat(64) },
      { ...ready, runtimeVersion: "https://private-canary" },
    ])
      expect(
        (yield* Review.validateRuntime(input, runtime(facts), driver).ready.pipe(Effect.exit))._tag,
      ).toBe("Failure");
  }),
);
it.effect(
  "review stream accepts only bounded output, safe reported token counts and fixed terminal reasons",
  () =>
    Effect.gen(function* () {
      const valid: Review.ProviderReviewEvent[] = [
        { type: "output", text: "bounded" },
        { type: "usage", inputTokens: 0, outputTokens: null },
        { type: "terminal", reason: "completed" },
      ];
      expect(
        yield* Stream.runCollect(
          Review.validateRuntime(input, runtime(ready, Stream.fromArray(valid)), driver).events,
        ),
      ).toEqual(valid);
      for (const events of [
        Stream.make({ type: "usage" as const, inputTokens: -1, outputTokens: null }),
        Stream.make({
          type: "usage" as const,
          inputTokens: null,
          outputTokens: Number.MAX_SAFE_INTEGER + 1,
        }),
        Stream.make(
          { type: "output" as const, text: "x".repeat(600000) },
          { type: "output" as const, text: "x".repeat(600000) },
        ),
      ])
        expect(
          (yield* Stream.runCollect(
            Review.validateRuntime(input, runtime(ready, events), driver).events,
          ).pipe(Effect.exit))._tag,
        ).toBe("Failure");
    }),
);

it("binding identity pins the canonical instance, driver, continuation and review profile", () => {
  expect(Review.bindingIdentity).toBeTypeOf("function");
  const selection = {
    instanceId: C.ProviderInstanceId.make("opencode-work"),
    driver,
    continuationKey: "canonical-private-key",
    profileId: "profile-v1",
  };
  const original = Review.bindingIdentity(selection);
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  expect(
    Review.bindingIdentity({
      profileId: selection.profileId,
      continuationKey: selection.continuationKey,
      driver,
      instanceId: selection.instanceId,
    }),
  ).toBe(original);
  for (const changed of [
    { ...selection, instanceId: C.ProviderInstanceId.make("other") },
    { ...selection, driver: C.ProviderDriverKind.make("codex") },
    { ...selection, continuationKey: "changed" },
    { ...selection, profileId: "changed" },
  ])
    expect(Review.bindingIdentity(changed)).not.toBe(original);
});
