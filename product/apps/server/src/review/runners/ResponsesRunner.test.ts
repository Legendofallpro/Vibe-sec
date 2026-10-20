import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect";
import * as C from "@t3tools/contracts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as Credentials from "../CredentialStore.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Responses from "./OpenAIResponsesRunner.ts";
import * as PreparationRig from "../testkit/PreparationRig.ts";
import * as Input from "../input/ModelInput.ts";
import * as Source from "../SourceAccess.ts";

const decodeRoleTask = Schema.decodeUnknownSync(C.RoleTask);

const final = {
  type: "message",
  id: "message",
  role: "assistant",
  status: "completed",
  content: [
    {
      type: "output_text",
      text: JSON.stringify({
        role: "discovery",
        candidates: [],
        reviewedPaths: ["app.ts"],
        unreviewedPaths: [],
      }),
      annotations: [],
    },
  ],
};
const completed = (output: C.JsonObject[], status = "completed") => ({
  type: "response.completed",
  response: { id: "response", status, output },
});
const frames = (events: unknown[]) =>
  Stream.fromIterable(events.map((event) => Buffer.from(`data: ${JSON.stringify(event)}\n\n`)));
const call = {
  type: "function_call",
  id: "item-one",
  call_id: "call-one",
  name: "snapshot_read",
  arguments: '{"snapshot":"task","path":"app.ts"}',
  status: "completed",
};
it.effect("responses_tool_round_masks_original_fallback_key_in_sent_bytes", () => {
  const fallback = 'task4-fallback-"canary-秘密';
  const expectedFallbackSpellings = [
    ...new Set([
      fallback,
      JSON.stringify(fallback).slice(1, -1),
      Buffer.from(fallback).toString("base64"),
      Buffer.from(fallback).toString("base64").replace(/=+$/, ""),
      Buffer.from(fallback).toString("base64url"),
      Buffer.from(fallback).toString("base64url").replace(/=+$/, ""),
    ]),
  ];
  const rig = PreparationRig.directFixture({ fallbackKey: fallback });
  return rig.use(({ task, input, connection }) =>
    Effect.gen(function* () {
      const secondSend = yield* Deferred.make<void>();
      const sentBodies: C.JsonObject[] = [];
      const sentBytes: string[] = [];
      const reservations: string[] = [];
      const runner = yield* Runner.ReviewRunner.pipe(
        Effect.provide(Responses.layer),
        Effect.provideService(Input.ModelInput, input),
        Effect.provideService(Runner.Connections, {
          resolve: () => Effect.succeed(connection as Runner.ResponsesConnection),
        }),
        Effect.provideService(Runner.RequestBudget, {
          reserve: (_task, kind) =>
            Effect.sync(() => {
              reservations.push(kind);
            }),
        }),
        Effect.provideService(Credentials.CredentialStore, {
          put: () => Effect.void,
          remove: () => Effect.void,
          resolve: () => Effect.succeed("task4-selected-key"),
          resolveExact: () => Effect.succeed({ state: "present", value: "task4-selected-key" }),
        }),
        Effect.provideService(Responses.ResponsesHttp, {
          post: (request) =>
            Effect.gen(function* () {
              sentBodies.push(structuredClone(request.body));
              sentBytes.push(request.serializedBody);
              if (sentBodies.length === 2) yield* Deferred.succeed(secondSend, undefined);
              return frames([
                completed(
                  sentBodies.length === 1
                    ? [
                        {
                          ...final,
                          content: [
                            {
                              type: "output_text",
                              text: expectedFallbackSpellings.join(" "),
                              annotations: [],
                            },
                          ],
                        },
                        call,
                      ]
                    : [final],
                ),
              ]);
            }),
        }),
      );
      const run = yield* Effect.forkChild(
        runner
          .run(
            task,
            { invoke: () => input.source(task, task.snapshotId, "app.ts") },
            rig.controller.signal,
          )
          .pipe(Effect.result),
      );
      yield* Deferred.await(secondSend);
      const outcome = yield* Fiber.join(run);
      expect(outcome._tag).toBe("Success");
      expect(reservations).toHaveLength(2);
      expect(sentBodies).toHaveLength(2);
      expect(sentBodies[1]?.model).toBe(task.route.model);
      expect(sentBytes[1]).toBe(JSON.stringify(sentBodies[1]));
      for (const spelling of expectedFallbackSpellings)
        expect(sentBytes[1]).not.toContain(spelling);
    }),
  );
});
const runCase = async (
  rounds: unknown[][],
  options: {
    requestLimit?: number;
    abort?: boolean;
    failReservation?: boolean;
    routeOptions?: C.JsonObject;
    cancelDuringRequest?: boolean;
    transportFailure?: boolean;
    role?: C.ReviewRole;
    tool?: Runner.ReviewToolPorts["invoke"];
  } = {},
) => {
  const rig = await makeReviewRig();
  try {
    await rig.run(
      rig.store.putSnapshot({
        ...rig.snapshot(),
        files: [{ path: "app.ts", digest: "hash", mode: 33188, kind: "file" }],
      }),
    );
    await rig.accept(rig.job(), "principal", "key", "digest");
    const task = decodeRoleTask({
      id: "responses-task",
      reviewId: rig.job().id,
      role: options.role ?? "discovery",
      snapshotId: rig.snapshot().id,
      route: { ...rig.job().profile.routes.discovery, options: options.routeOptions ?? {} },
      remaining: { ...rig.job().profile.limits, modelRequests: options.requestLimit ?? 6 },
      contextArtifactIds: [],
    });
    await rig.run(rig.store.putTask(task));
    const bodies: C.JsonObject[] = [];
    let executedCalls = 0;
    let reservations = 0;
    const layer = Responses.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          PreparationRig.legacyInputLayer.pipe(
            Layer.provide(
              Layer.succeed(Source.SourceAccess, {
                read: () => Effect.die("No source fixture"),
                search: () => Effect.die("No search fixture"),
              }),
            ),
          ),
          Layer.succeed(Runner.Connections, {
            resolve: () =>
              Effect.succeed({
                kind: "openai-responses",
                id: task.route.connectionId,
                identity: "direct-fixture-v1",
                endpoint: "https://api.openai.com/v1/responses",
              }),
          }),
          Layer.succeed(Runner.RequestBudget, {
            reserve: () => {
              reservations++;
              return options.failReservation
                ? Effect.fail(Runner.error("REQUEST_LIMIT", "No request capacity remains."))
                : Effect.void;
            },
          }),
          Layer.succeed(Credentials.CredentialStore, {
            put: () => Effect.void,
            remove: () => Effect.void,
            resolve: () => Effect.succeed("test-key-canary"),
            resolveExact: () => Effect.succeed({ state: "present", value: "test-key-canary" }),
          }),
          Layer.succeed(Responses.ResponsesHttp, {
            post: (request) => {
              expect(request.endpoint).toBe("https://api.openai.com/v1/responses");
              bodies.push(request.body);
              if (options.transportFailure)
                return Effect.fail(
                  Runner.error("RESPONSES_TRANSPORT", "Remote outcome is unknown.", "uncertain"),
                );
              if (options.cancelDuringRequest) {
                controller.abort();
                return Effect.succeed(Stream.never);
              }
              return Effect.succeed(frames(rounds[bodies.length - 1] ?? []));
            },
          }),
        ),
      ),
    );
    const controller = new AbortController();
    if (options.abort) controller.abort();
    const result = await rig.run(
      Effect.gen(function* () {
        const runner = yield* Runner.ReviewRunner;
        return yield* runner
          .run(
            task,
            {
              invoke: (name, args, bound) => {
                if (options.tool) {
                  executedCalls++;
                  return options.tool(name, args, bound);
                }
                expect(name).toBe("snapshot.read");
                expect(args).toEqual({ snapshot: "task", path: "app.ts" });
                expect(bound.id).toBe(task.id);
                executedCalls++;
                return Effect.succeed({ artifactId: "source", text: "test source" });
              },
            },
            controller.signal,
          )
          .pipe(Effect.result);
      }).pipe(Effect.provide(layer)),
    );
    return { result, bodies, executedCalls, reservations };
  } finally {
    await rig.dispose();
  }
};
describe("Responses task runner", () => {
  it("retains safe reported usage for each completed response", async () => {
    const usage = {
      input_tokens: 11,
      output_tokens: 7,
      total_tokens: 18,
      input_tokens_details: { cached_tokens: 3, private_note: "omit" },
      output_tokens_details: { reasoning_tokens: 2 },
      private_note: "omit",
    };
    const run = await runCase([
      [
        {
          ...completed([call]),
          response: {
            ...completed([call]).response,
            model: "observed-model",
            usage,
          },
        },
      ],
      [
        {
          ...completed([final]),
          response: {
            ...completed([final]).response,
            id: "second-response",
            usage: { input_tokens: 4, output_tokens: -1 },
          },
        },
      ],
    ]);
    expect(run.result._tag).toBe("Success");
    if (run.result._tag !== "Success") throw new Error("Expected a terminal runner result");
    expect(run.result.success).toMatchObject({
      actualModel: "observed-model",
      usage: {
        controllableRequests: 2,
        providerResponses: [
          {
            responseId: "response",
            usage: {
              input_tokens: 11,
              output_tokens: 7,
              total_tokens: 18,
              input_tokens_details: { cached_tokens: 3 },
              output_tokens_details: { reasoning_tokens: 2 },
            },
          },
          { responseId: "second-response", usage: { input_tokens: 4 } },
        ],
      },
    });
    expect(JSON.stringify(run.result)).not.toContain("private_note");
  });
  it("retains an observed model when a stream ends before completion", async () => {
    const run = await runCase([
      [
        {
          type: "response.created",
          response: {
            id: "response",
            model: "observed-before-disconnect",
            status: "in_progress",
            output: [],
            usage: null,
          },
        },
      ],
    ]);
    expect(run.result._tag).toBe("Success");
    if (run.result._tag !== "Success") throw new Error("Expected a terminal runner result");
    expect(run.result.success).toMatchObject({
      status: "uncertain",
      actualModel: "observed-before-disconnect",
      remoteStop: "unknown",
    });
  });

  it("split_arguments_execute_once", async () => {
    const reasoning = {
      type: "reasoning",
      id: "reasoning-one",
      summary: [],
      encrypted_content: "encrypted-reasoning",
    };
    const run = await runCase([
      [
        { type: "response.output_item.added", item: { ...call, arguments: "" }, output_index: 1 },
        {
          type: "response.function_call_arguments.delta",
          item_id: "item-one",
          delta: '{"snapshot":"task",',
        },
        {
          type: "response.function_call_arguments.delta",
          item_id: "item-one",
          delta: '"path":"app.ts"}',
        },
        {
          type: "response.function_call_arguments.done",
          item_id: "item-one",
          arguments: call.arguments,
        },
        { type: "response.output_item.done", item: call, output_index: 1 },
        completed([reasoning, call]),
      ],
      [completed([final])],
    ]);
    expect(run.executedCalls).toBe(1);
    expect(run.reservations).toBe(2);
    expect(run.result._tag).toBe("Success");
    expect(run.bodies[0]).toMatchObject({ model: "fixture-model", store: false, stream: true });
    expect(run.bodies[1]?.input).toEqual(
      expect.arrayContaining([
        reasoning,
        call,
        {
          type: "function_call_output",
          call_id: "call-one",
          output: JSON.stringify({ artifactId: "source", text: "test source" }),
        },
      ]),
    );
    expect(JSON.stringify(run.bodies)).not.toContain("test-key-canary");
  });
  it("rejects conflicting argument completion before executing any tool", async () => {
    const run = await runCase([
      [
        {
          type: "response.function_call_arguments.delta",
          item_id: "item-one",
          delta: '{"path":"other"}',
        },
        {
          type: "response.function_call_arguments.done",
          item_id: "item-one",
          arguments: call.arguments,
        },
        completed([call]),
      ],
    ]);
    expect(run.result._tag).toBe("Failure");
    expect(run.executedCalls).toBe(0);
  });
  it("rejects duplicate call IDs, unavailable tools and excess arguments", async () => {
    for (const output of [
      [call, { ...call, id: "independent-item-same-call" }],
      [{ ...call, name: "shell" }],
      [{ ...call, arguments: '{"snapshot":"task","path":"app.ts","taskId":"foreign"}' }],
    ]) {
      const run = await runCase([[completed(output)]]);
      expect(run.result._tag).toBe("Failure");
      expect(run.executedCalls).toBe(0);
    }
  });
  it("missing response completion is uncertain and is never replayed", async () => {
    const run = await runCase([[{ type: "response.output_text.delta", delta: "partial" }]]);
    expect(run.bodies).toHaveLength(1);
    expect(run.result._tag).toBe("Success");
    if (run.result._tag === "Success")
      expect(run.result.success).toMatchObject({
        status: "uncertain",
        remoteStop: "unknown",
        artifact: null,
      });
  });
  it("refusal cannot become a completed review", async () => {
    const run = await runCase([
      [completed([{ ...final, content: [{ type: "refusal", refusal: "no" }] }])],
    ]);
    expect(run.bodies).toHaveLength(1);
    expect(run.result._tag).toBe("Failure");
    if (run.result._tag === "Failure")
      expect(run.result.failure.code).toBe("DISPATCHED_RESPONSE_REFUSED");
  });
  it.each(["incomplete", "failed", "cancelled"])("rejects %s response", async (status) => {
    const run = await runCase([[completed([final], status)]]);
    expect(run.result._tag).toBe("Failure");
    expect(run.executedCalls).toBe(0);
  });
  it("refuses before dispatch when reservation or cancellation denies", async () => {
    for (const options of [{ abort: true }, { failReservation: true }]) {
      const run = await runCase([[completed([final])]], options);
      expect(run.result._tag).toBe("Failure");
      expect(run.bodies).toEqual([]);
    }
  });
  it("cancels an in-flight stream without another dispatch", async () => {
    const run = await runCase([], { cancelDuringRequest: true });
    expect(run.result._tag).toBe("Success");
    expect(run.bodies).toHaveLength(1);
    expect(run.executedCalls).toBe(0);
    if (run.result._tag === "Success")
      expect(run.result.success).toMatchObject({
        status: "cancelled",
        artifact: null,
        actualModel: "unknown",
        remoteStop: "unknown",
        usage: { controllableRequests: 1 },
      });
  });
  it("uncertain transport returns a terminal outcome without replay", async () => {
    const run = await runCase([], { transportFailure: true });
    expect(run.result._tag).toBe("Success");
    expect(run.bodies).toHaveLength(1);
    if (run.result._tag === "Success")
      expect(run.result.success).toMatchObject({
        status: "uncertain",
        artifact: null,
        actualModel: "unknown",
        remoteStop: "unknown",
        usage: { controllableRequests: 1 },
      });
  });
  it("known protocol failures expose their dispatched stage", async () => {
    const run = await runCase([[completed([final], "incomplete")]]);
    expect(run.result._tag).toBe("Failure");
    if (run.result._tag === "Failure")
      expect(run.result.failure).toMatchObject({
        code: "DISPATCHED_RESPONSE_NOT_COMPLETED",
        retry: "none",
      });
  });
  it("does not replay a round when local request capacity is exhausted", async () => {
    const run = await runCase([[completed([call])], [completed([final])]], { requestLimit: 1 });
    expect(run.result._tag).toBe("Failure");
    expect(run.executedCalls).toBe(1);
    expect(run.bodies).toHaveLength(1);
  });
  it("rejects option authority and malformed or excessive output", async () => {
    const authority = await runCase([[completed([final])]], {
      routeOptions: { endpoint: "https://attacker.invalid", secret: "injected" },
    });
    expect(authority.bodies).toEqual([]);
    const malformed = await runCase([
      [completed([{ ...final, content: [{ type: "output_text", text: "not json" }] }])],
    ]);
    expect(malformed.result._tag).toBe("Failure");
    const overflow = await runCase([
      [{ type: "response.output_text.delta", delta: "x".repeat(1024 * 1024) }],
    ]);
    expect(overflow.result._tag).toBe("Failure");
  });
});

it.each(["test-key-canary", "https://api.openai.com/v1/responses"])(
  "Responses rejects selected private literal before search effects or retained artifact: %s",
  async (value) => {
    for (const mode of ["search", "final", "inert"] as const) {
      const search = {
        ...call,
        name: "snapshot_search",
        arguments: JSON.stringify({
          snapshot: "task",
          query: mode === "search" ? value : "ordinary",
        }).replaceAll("s", "\\u0073"),
      };
      const message = {
        ...final,
        content: [
          {
            type: "output_text",
            text:
              mode === "final"
                ? JSON.stringify({
                    role: "reporting",
                    narrative: value,
                    findingIds: [],
                    observationIds: [],
                  })
                : value,
            annotations: [],
          },
        ],
      };
      const run = await runCase(
        [
          [
            completed(
              mode === "final" ? [message] : [...(mode === "inert" ? [message] : []), search],
            ),
          ],
        ],
        {
          role: mode === "final" ? "reporting" : "discovery",
          tool: () => Effect.succeed({ content: "ordinary" }),
        },
      );
      expect(run.result._tag).toBe("Failure");
      if (run.result._tag === "Failure")
        expect(run.result.failure.code).toBe("DISPATCHED_PRIVATE_VALUE_REFLECTION");
      expect(run.executedCalls).toBe(0);
      expect(run.bodies).toHaveLength(1);
      expect(JSON.stringify(run.result)).not.toContain(value);
    }
  },
);
