import { expect, it, vi } from "@effect/vitest";
import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as Responses from "./OpenAIResponsesRunner.ts";
import * as Messages from "./AnthropicMessagesRunner.ts";
import * as Chat from "./ChatCompletionsRunner.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Credentials from "../CredentialStore.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as PreparationRig from "../testkit/PreparationRig.ts";
import * as Input from "../input/ModelInput.ts";
import * as ChatRig from "../testkit/ChatRunnerRig.ts";
import * as Scanner from "../input/ScannerProcess.ts";
import * as Reviews from "../ReviewStore.ts";

const decodeConnection = Schema.decodeUnknownSync(Configuration.ConnectionConfiguration);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const directSelections = [
  "responses",
  "messages",
  "openai-strict",
  "deepseek-nonthinking-json-v1",
  "openrouter-strict-v1",
] as const;
const task4Hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const task4Connection = (selection: C.DirectPreparationSelection) =>
  decodeConnection({
    id: `task4-${selection}`,
    identity: `task4-${selection}-v1`,
    label: "Synthetic",
    ...(selection === "responses"
      ? { kind: "openai-responses", endpoint: "https://example.invalid/responses" }
      : selection === "messages"
        ? { kind: "anthropic-messages", endpoint: "https://example.invalid/messages" }
        : {
            kind: "chat-completions",
            dialect: selection,
            endpoint:
              selection === "openrouter-strict-v1"
                ? "https://openrouter.ai/api/v1/chat/completions"
                : selection === "deepseek-nonthinking-json-v1"
                  ? "https://api.deepseek.com/beta/chat/completions"
                  : "https://example.invalid/chat/completions",
            ...(selection === "openrouter-strict-v1"
              ? { routing: { selection: "only", providerSlug: "synthetic-provider" } }
              : {}),
          }),
  }) as Exclude<Configuration.ConnectionConfiguration, { readonly kind: "claude-native" }>;
const task4Artifact = {
  role: "discovery",
  candidates: [],
  reviewedPaths: ["app.ts"],
  unreviewedPaths: [],
};
const task4Events = (
  selection: C.DirectPreparationSelection,
  turn: number,
  history: string,
  callId = "task4-call",
  toolName = "snapshot_read",
  argument: C.JsonObject = { snapshot: "task", path: "app.ts" },
): unknown[] => {
  if (selection === "responses")
    return [
      {
        type: "response.completed",
        response: {
          id: `response-${turn}`,
          status: "completed",
          output:
            turn === 1
              ? [
                  {
                    type: "message",
                    id: "task4-note",
                    role: "assistant",
                    status: "completed",
                    content: [{ type: "output_text", text: history, annotations: [] }],
                  },
                  {
                    type: "function_call",
                    id: "task4-item",
                    call_id: callId,
                    name: toolName,
                    arguments: JSON.stringify(argument),
                    status: "completed",
                  },
                ]
              : [
                  {
                    type: "message",
                    id: "task4-final",
                    role: "assistant",
                    status: "completed",
                    content: [
                      { type: "output_text", text: JSON.stringify(task4Artifact), annotations: [] },
                    ],
                  },
                ],
        },
      },
    ];
  if (selection === "messages") {
    const blocks: C.JsonObject[] =
      turn === 1
        ? [
            { type: "text", text: history },
            { type: "tool_use", id: callId, name: toolName, input: argument },
          ]
        : [{ type: "text", text: JSON.stringify(task4Artifact) }];
    return [
      {
        type: "message_start",
        message: {
          type: "message",
          id: `message-${turn}`,
          role: "assistant",
          content: [],
          model: "reported-model",
          usage: {},
        },
      },
      ...blocks.flatMap((block, index) => [
        { type: "content_block_start", index, content_block: block },
        { type: "content_block_stop", index },
      ]),
      {
        type: "message_delta",
        delta: { stop_reason: turn === 1 ? "tool_use" : "end_turn", stop_sequence: null },
        usage: {},
      },
      { type: "message_stop" },
    ];
  }
  const id = `task4-chat-${turn}`;
  const finish = turn === 1 ? "tool_calls" : "stop";
  const delta =
    turn === 1
      ? {
          role: "assistant",
          content: history,
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: "function",
              function: { name: toolName, arguments: JSON.stringify(argument) },
            },
          ],
        }
      : { role: "assistant", content: JSON.stringify(task4Artifact) };
  const terminal = ChatRig.chunk(
    selection === "deepseek-nonthinking-json-v1"
      ? { role: null, content: null, reasoning_content: null }
      : {},
    finish,
    id,
  );
  return [
    ChatRig.chunk(delta, null, id),
    terminal,
    ...(selection === "openrouter-strict-v1"
      ? [{ ...terminal, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }]
      : selection === "openai-strict"
        ? [ChatRig.finalUsage(id)]
        : []),
    "[DONE]",
  ];
};
const task4Runner = (
  selection: C.DirectPreparationSelection,
  input: Input.ModelInput["Service"],
  connection: Exclude<Configuration.ConnectionConfiguration, { readonly kind: "claude-native" }>,
  reserve: Runner.RequestBudget["Service"]["reserve"],
  credential?: Credentials.CredentialStore["Service"],
) => {
  const selectedLayer: Layer.Layer<
    Runner.ReviewRunner,
    never,
    | Input.ModelInput
    | Runner.Connections
    | Runner.RequestBudget
    | Credentials.CredentialStore
    | Reviews.ReviewStore
    | Responses.ResponsesHttp
    | Messages.MessagesHttp
    | Chat.ChatHttp
  > =
    selection === "responses"
      ? Responses.layer
      : selection === "messages"
        ? Messages.layer
        : Chat.layer;
  return Runner.ReviewRunner.pipe(
    Effect.provide(selectedLayer),
    Effect.provide(layer),
    Effect.provideService(Input.ModelInput, input),
    Effect.provideService(Runner.Connections, { resolve: () => Effect.succeed(connection) }),
    Effect.provideService(Runner.RequestBudget, { reserve }),
    Effect.provideService(
      Credentials.CredentialStore,
      credential ?? {
        put: () => Effect.void,
        remove: () => Effect.void,
        resolve: () => Effect.die("Prepared dispatch must use exact lookup"),
        resolveExact: () => Effect.succeed({ state: "present", value: "task4-selected-key" }),
      },
    ),
  );
};

it.effect.each(directSelections)(
  "prepared_initial_and_tool_round_across_direct_selections: %s",
  (selection) => {
    const fallback = 'task4-fallback-"canary-秘密';
    const spellings = [
      ...new Set([
        fallback,
        JSON.stringify(fallback).slice(1, -1),
        Buffer.from(fallback).toString("base64"),
        Buffer.from(fallback).toString("base64").replace(/=+$/, ""),
        Buffer.from(fallback).toString("base64url"),
        Buffer.from(fallback).toString("base64url").replace(/=+$/, ""),
      ]),
    ];
    const history = spellings.join(" ");
    const stdin: string[] = [];
    const scannerIO: Scanner.ScannerProcessIO["Service"] = {
      acquire: (invocation) =>
        Effect.sync(() => {
          stdin.push(Buffer.from(invocation.input).toString("utf8"));
          return {
            writeInput: () => Effect.void,
            closeInput: () => Effect.void,
            stdout: Stream.make(Buffer.from("[]")),
            stderr: Stream.empty,
            terminate: () => Effect.void,
            kill: () => Effect.void,
            closed: Effect.succeed({ exitCode: 0 }),
          };
        }),
    };
    const rig = PreparationRig.directFixture({
      connection: task4Connection(selection),
      fallbackKey: fallback,
      requirement: `requirements ${history}`,
      sourceText: `validateRepositoryAuthorizationBoundary ${history}`,
      inheritedText: `inherited ${history}`,
      extraPath: `secret-${fallback}.ts`,
      scannerIO,
    });
    return rig.use(({ task, input, store, connection }) =>
      Effect.gen(function* () {
        const sentBytes: string[] = [];
        const reservations: string[] = [];
        const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
          const bytes = String(init?.body);
          sentBytes.push(bytes);
          for (const spelling of spellings) expect(bytes).not.toContain(spelling);
          const body = JSON.parse(bytes) as C.JsonObject;
          expect(body.model).toBe(task.route.model);
          const headers = new Headers(init?.headers);
          expect(headers.get(selection === "messages" ? "x-api-key" : "authorization")).toBe(
            selection === "messages" ? "task4-selected-key" : "Bearer task4-selected-key",
          );
          expect(bytes).not.toContain("task4-selected-key");
          if (selection === "deepseek-nonthinking-json-v1")
            expect(body).toMatchObject({
              thinking: { type: "disabled" },
              response_format: { type: "json_object" },
            });
          if (selection === "openrouter-strict-v1")
            expect(body).toMatchObject({
              provider: {
                require_parameters: true,
                allow_fallbacks: false,
                only: ["synthetic-provider"],
              },
            });
          const events = task4Events(selection, sentBytes.length, history);
          return Promise.resolve(
            new Response(ChatRig.encode(events), {
              headers: { "content-type": "text/event-stream" },
            }),
          );
        });
        try {
          const runner = yield* task4Runner(selection, input, connection, (_task, kind) =>
            store.reserveRequest(task, kind).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  reservations.push(kind);
                }),
              ),
              Effect.asVoid,
            ),
          );
          const result = yield* Effect.result(
            runner.run(
              task,
              { invoke: () => input.source(task, task.snapshotId, "app.ts") },
              rig.controller.signal,
            ),
          );
          expect(
            result._tag,
            result._tag === "Failure"
              ? `${result.failure.code}; sends=${sentBytes.length}`
              : "completed",
          ).toBe("Success");
          expect(sentBytes).toHaveLength(2);
          expect(reservations).toHaveLength(2);
          expect(sentBytes[1]).toContain("validateRepositoryAuthorizationBoundary");
          for (const spelling of spellings)
            for (const text of stdin) expect(text).not.toContain(spelling);
          const records = (yield* store.events(task.reviewId)).filter(
            (event) => event.type === "secret-preparation.body-finalized",
          );
          expect(records).toHaveLength(2);
          for (let i = 0; i < records.length; i++) {
            const record = yield* store.getArtifact(
              decodeArtifactId(records[i]!.payload.bodyArtifactId),
            );
            expect(record?.content).toMatchObject({
              selection,
              taskId: task.id,
              reviewId: task.reviewId,
              selectedConnectionId: task.route.connectionId,
              executionId: PreparationRig.execution.id,
              bodyDigest: task4Hash(sentBytes[i]!),
              serializedBytes: Buffer.byteLength(sentBytes[i]!),
            });
            expect(record?.content.observationIds).not.toEqual([]);
          }
          expect((yield* store.listAttempts(task.reviewId))[0]?.requestDigest).not.toBe(
            task4Hash(sentBytes[0]!),
          );
        } finally {
          fetch.mockRestore();
        }
      }),
    );
  },
);

const ports = [
  { name: "Chat", service: Chat.ChatHttp, code: "CHAT_TRANSPORT" },
  { name: "Responses", service: Responses.ResponsesHttp, code: "RESPONSES_TRANSPORT" },
  { name: "Messages", service: Messages.MessagesHttp, code: "MESSAGES_TRANSPORT" },
] as const;
const layer = Layer.mergeAll(Responses.httpLayer, Messages.httpLayer, Chat.httpLayer);
it.effect.each(directSelections)("prepared_structural_conflict_never_reserves: %s", (selection) => {
  const canary = "task4-private-call";
  const rig = PreparationRig.directFixture({
    connection: task4Connection(selection),
    fallbackKey: canary,
  });
  return rig.use(({ task, input, connection }) =>
    Effect.gen(function* () {
      let reservations = 0;
      let sends = 0;
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        sends++;
        return Promise.resolve(
          new Response(ChatRig.encode(task4Events(selection, sends, "ordinary", canary)), {
            headers: { "content-type": "text/event-stream" },
          }),
        );
      });
      try {
        const runner = yield* task4Runner(selection, input, connection, () =>
          Effect.sync(() => {
            reservations++;
          }),
        );
        const result = yield* Effect.result(
          runner.run(
            task,
            { invoke: () => input.source(task, task.snapshotId, "app.ts") },
            rig.controller.signal,
          ),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("DISPATCHED_MODEL_INPUT_STRUCTURE_CONFLICT");
        expect(sends).toBe(1);
        expect(reservations).toBe(1);
      } finally {
        fetch.mockRestore();
      }
    }),
  );
});

it.effect.each(["absent", "unavailable"] as const)(
  "prepared_absent_key_retains_preparation_without_send: %s",
  (state) => {
    const connection = task4Connection("responses");
    const rig = PreparationRig.directFixture({
      connection,
      lookup: (id) =>
        Effect.succeed(
          id === connection.id ? { state } : { state: "present", value: "task4-fallback-key" },
        ),
    });
    return rig.use(({ task, input, preparationStore, connection }) =>
      Effect.gen(function* () {
        let reservations = 0;
        const fetch = vi.spyOn(globalThis, "fetch");
        try {
          const runner = yield* task4Runner(
            "responses",
            input,
            connection,
            () =>
              Effect.sync(() => {
                reservations++;
              }),
            {
              put: () => Effect.void,
              remove: () => Effect.void,
              resolve: () => Effect.die("No legacy lookup"),
              resolveExact: () => Effect.succeed({ state }),
            },
          );
          const result = yield* Effect.result(
            runner.run(
              task,
              { invoke: () => Effect.die("No tool invocation") },
              rig.controller.signal,
            ),
          );
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure")
            expect(result.failure.code).toBe(
              state === "absent" ? "CREDENTIAL_UNAVAILABLE" : "CREDENTIAL_GUARD_UNAVAILABLE",
            );
          const observations = yield* preparationStore.list(task.reviewId);
          expect(observations.length).toBeGreaterThan(0);
          if (state === "absent")
            expect(observations.some((item) => item.state === "prepared")).toBe(true);
          else
            expect(
              observations.some((item) => item.reasons.includes("credential-guard-unavailable")),
            ).toBe(true);
          expect(reservations).toBe(0);
          expect(fetch).not.toHaveBeenCalled();
        } finally {
          fetch.mockRestore();
        }
      }),
    );
  },
);

it.effect.each(["cancel", "deadline"] as const)(
  "prepared_cancelled_finalization_never_reserves: %s",
  (stop) => {
    const rig = PreparationRig.directFixture();
    return rig.use(({ task, input, connection, store }) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let reservations = 0;
        const fetch = vi.spyOn(globalThis, "fetch");
        const held: Input.ModelInput["Service"] = {
          ...input,
          finalizeProviderBody: (...args) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
              return yield* input.finalizeProviderBody(...args);
            }),
        };
        try {
          const runner = yield* task4Runner("responses", held, connection, () =>
            Effect.sync(() => {
              reservations++;
            }),
          );
          const run = yield* Effect.forkChild(
            runner
              .run(task, { invoke: () => Effect.die("No tool invocation") }, rig.controller.signal)
              .pipe(Effect.result),
          );
          yield* Deferred.await(entered);
          if (stop === "cancel") rig.controller.abort();
          else {
            const dispatch = (yield* store.events(task.reviewId)).find(
              (event) => event.type === "task.dispatch",
            )!;
            yield* TestClock.setTime(Number(dispatch.payload.deadline));
          }
          yield* Deferred.succeed(release, undefined);
          expect((yield* Fiber.join(run))._tag).toBe("Failure");
          expect(reservations).toBe(0);
          expect(fetch).not.toHaveBeenCalled();
        } finally {
          fetch.mockRestore();
        }
      }),
    );
  },
);

it.effect.each(["none", "source"] as const)(
  "prepared_DeepSeek_check_history_preserves_wire_variant_%s",
  (mode) => {
    const selection = "deepseek-nonthinking-json-v1";
    const rig = PreparationRig.directFixture({ connection: task4Connection(selection) });
    return rig.use(({ task, input, connection }) =>
      Effect.gen(function* () {
        const wire = {
          snapshot: "task",
          source: { path: "check.test.ts", text: "inert test source" },
          variant:
            mode === "none"
              ? { mode }
              : { mode, source: { path: "variant.test.ts", text: "inert variant source" } },
          assertionRequirementIds: [],
          profile: "vitest",
        };
        const sent: C.JsonObject[] = [];
        const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
          sent.push(JSON.parse(String(init?.body)) as C.JsonObject);
          return Promise.resolve(
            new Response(
              ChatRig.encode(
                task4Events(
                  selection,
                  sent.length,
                  "ordinary",
                  "check-call",
                  "check_request",
                  wire,
                ),
              ),
              { headers: { "content-type": "text/event-stream" } },
            ),
          );
        });
        try {
          const runner = yield* task4Runner(selection, input, connection, () => Effect.void);
          const outcome = yield* runner.run(
            task,
            {
              invoke: (_name, args) => {
                expect(args.variant).toEqual(mode === "none" ? null : wire.variant.source);
                return input.projectResult(task, "check-request", {
                  taskId: task.id,
                  snapshotId: task.snapshotId,
                  checkId: "synthetic-check",
                  sourceArtifactId: "synthetic-source",
                  variantArtifactId: null,
                  assertionRequirementIds: [],
                  profile: "vitest",
                  targetId: null,
                });
              },
            },
            rig.controller.signal,
          );
          expect(outcome.status).toBe("completed");
          expect(sent).toHaveLength(2);
          expect(JSON.stringify(sent[1])).toContain(
            JSON.stringify(JSON.stringify(wire)).slice(1, -1),
          );
        } finally {
          fetch.mockRestore();
        }
      }),
    );
  },
);

it.effect("prepared_original_ref_refresh_keeps_original_actual_key_out_of_scanner", () => {
  const original = "task4-selected-key";
  const stdin: string[] = [];
  const rig = PreparationRig.directFixture({
    requirement: "useful ordinary requirement",
    sourceText: `later source ${original}`,
    scannerIO: {
      acquire: (invocation) =>
        Effect.sync(() => {
          stdin.push(Buffer.from(invocation.input).toString("utf8"));
          return {
            writeInput: () => Effect.void,
            closeInput: () => Effect.void,
            stdout: Stream.make(Buffer.from("[]")),
            stderr: Stream.empty,
            terminate: () => Effect.void,
            kill: () => Effect.void,
            closed: Effect.succeed({ exitCode: 0 }),
          };
        }),
    },
  });
  return rig.use(({ task, input, connection, keys }) =>
    Effect.gen(function* () {
      let sends = 0;
      let reserves = 0;
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        sends++;
        return Promise.resolve(
          new Response(ChatRig.encode(task4Events("responses", sends, "ordinary")), {
            headers: { "content-type": "text/event-stream" },
          }),
        );
      });
      try {
        const runner = yield* task4Runner("responses", input, connection, () =>
          Effect.sync(() => {
            reserves++;
          }),
        );
        const result = yield* Effect.result(
          runner.run(
            task,
            {
              invoke: () => {
                keys.set(task.route.connectionId, "task4-revised-key");
                return input.source(task, task.snapshotId, "app.ts");
              },
            },
            rig.controller.signal,
          ),
        );
        expect(result._tag).toBe("Failure");
        expect(sends).toBe(1);
        expect(reserves).toBe(1);
        for (const text of stdin) expect(text).not.toContain(original);
      } finally {
        fetch.mockRestore();
      }
    }),
  );
});

it.effect.each(directSelections)(
  "prepared_search_and_typed_binary_have_no_alternate_transport: %s",
  (selection) =>
    Effect.gen(function* () {
      for (const mode of ["search", "binary"] as const) {
        const key = "task4-original-fallback";
        const stdin: string[] = [];
        const rig = PreparationRig.directFixture({
          connection: task4Connection(selection),
          fallbackKey: key,
          requirement: "useful ordinary requirement",
          sourceText: `${key} ordinary source`,
          unsupportedSource: mode === "binary",
          scannerIO: {
            acquire: (invocation) =>
              Effect.sync(() => {
                stdin.push(Buffer.from(invocation.input).toString("utf8"));
                return {
                  writeInput: () => Effect.void,
                  closeInput: () => Effect.void,
                  stdout: Stream.make(Buffer.from("[]")),
                  stderr: Stream.empty,
                  terminate: () => Effect.void,
                  kill: () => Effect.void,
                  closed: Effect.succeed({ exitCode: 0 }),
                };
              }),
          },
        });
        yield* rig.use(({ task, input, connection }) =>
          Effect.gen(function* () {
            const sent: string[] = [];
            let reserves = 0;
            const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
              sent.push(String(init?.body));
              const args =
                mode === "search"
                  ? { snapshot: "task", query: key }
                  : { snapshot: "task", path: "app.ts" };
              return Promise.resolve(
                new Response(
                  ChatRig.encode(
                    task4Events(
                      selection,
                      sent.length,
                      "ordinary",
                      "task4-call",
                      mode === "search" ? "snapshot_search" : "snapshot_read",
                      args,
                    ),
                  ),
                  { headers: { "content-type": "text/event-stream" } },
                ),
              );
            });
            try {
              const runner = yield* task4Runner(selection, input, connection, () =>
                Effect.sync(() => {
                  reserves++;
                }),
              );
              const result = yield* runner.run(
                task,
                {
                  invoke: () =>
                    mode === "search"
                      ? input.search(task, task.snapshotId, key)
                      : input.source(task, task.snapshotId, "app.ts"),
                },
                rig.controller.signal,
              );
              expect(result.status).toBe("completed");
              expect(sent).toHaveLength(2);
              expect(reserves).toBe(2);
              for (const bytes of [...sent, ...stdin]) {
                expect(bytes).not.toContain(key);
                expect(bytes).not.toContain(
                  Buffer.from(`${key} ordinary source`).toString("base64"),
                );
              }
              if (mode === "binary") expect(sent[1]).toContain("unsupported-content");
            } finally {
              fetch.mockRestore();
            }
          }),
        );
      }
    }),
);

it.effect.each([false, true])(
  "prepared_original_ref_and_fallback_remain_frozen: fallback=%s",
  (useFallback) => {
    const rig = PreparationRig.directFixture({ useFallback });
    return rig.use(({ task, job, config, input, connection, keys }) =>
      Effect.gen(function* () {
        const replacement = {
          ...connection,
          id: C.ConnectionId.make("task4-owner-new-id"),
          identity: "task4-owner-new-revision",
        };
        yield* config.putConnection(replacement);
        const updatedRoute = { ...job.profile.routes.discovery, connectionId: replacement.id };
        yield* config.appendProfile(
          {
            profile: {
              ...job.profile,
              version: 2,
              routes: {
                discovery: updatedRoute,
                investigation: updatedRoute,
                challenge: updatedRoute,
                reporting: updatedRoute,
              },
            },
            executionId: PreparationRig.execution.id,
          },
          1,
        );
        keys.set(replacement.id, "task4-new-owner-key");
        const reads: C.ConnectionId[] = [];
        const get = vi.spyOn(keys, "get");
        const originalGet = Map.prototype.get.bind(keys) as (
          id: C.ConnectionId,
        ) => string | undefined;
        get.mockImplementation((id) => {
          reads.push(id);
          if (id === replacement.id) throw new Error("Unrelated current key must never resolve");
          return originalGet(id);
        });
        const actual = useFallback ? "task4-fallback-key" : "task4-selected-key";
        const exactIds: C.ConnectionId[] = [];
        const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
          expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${actual}`);
          return Promise.resolve(
            new Response(ChatRig.encode(task4Events("responses", 2, "ordinary")), {
              headers: { "content-type": "text/event-stream" },
            }),
          );
        });
        try {
          const runner = yield* task4Runner("responses", input, connection, () => Effect.void, {
            put: () => Effect.void,
            remove: () => Effect.void,
            resolve: () => Effect.die("No legacy lookup"),
            resolveExact: (id) =>
              Effect.sync(() => {
                exactIds.push(id);
                return { state: "present" as const, value: actual };
              }),
          });
          const result = yield* runner.run(
            task,
            { invoke: () => Effect.die("No tool invocation") },
            rig.controller.signal,
          );
          expect(result.actualConnectionId).toBe(task.route.connectionId);
          expect(exactIds).toEqual([task.route.connectionId]);
          expect(new Set(reads)).toEqual(
            new Set([
              job.profile.routes.discovery.connectionId,
              job.profile.routes.discovery.fallback!.connectionId,
            ]),
          );
          expect(fetch).toHaveBeenCalledTimes(1);
        } finally {
          get.mockRestore();
          fetch.mockRestore();
        }
      }),
    );
  },
);

it.effect("prepared_newly_accepted_profile_uses_its_new_connection_id", () => {
  const connection = {
    ...task4Connection("responses"),
    id: C.ConnectionId.make("task4-owner-new-id"),
    identity: "task4-owner-new-revision",
  };
  const actual = "task4-new-owner-key";
  const rig = PreparationRig.directFixture({
    connection,
    selectedKey: actual,
    requirement: `ordinary ${actual}`,
  });
  return rig.use(({ task, input, connection }) =>
    Effect.gen(function* () {
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${actual}`);
        expect(String(init?.body)).not.toContain(actual);
        return Promise.resolve(
          new Response(ChatRig.encode(task4Events("responses", 2, "ordinary")), {
            headers: { "content-type": "text/event-stream" },
          }),
        );
      });
      try {
        const runner = yield* task4Runner("responses", input, connection, () => Effect.void, {
          put: () => Effect.void,
          remove: () => Effect.void,
          resolve: () => Effect.die("No legacy lookup"),
          resolveExact: (id) => {
            expect(id).toBe(connection.id);
            return Effect.succeed({ state: "present", value: actual });
          },
        });
        expect(
          (yield* runner.run(
            task,
            { invoke: () => Effect.die("No tool invocation") },
            rig.controller.signal,
          )).actualConnectionId,
        ).toBe(connection.id);
      } finally {
        fetch.mockRestore();
      }
    }),
  );
});

it.effect.each(directSelections)(
  "prepared_inherited_check_result_is_sealed_across_direct_selections: %s",
  (selection) => {
    const canary = "task4-inherited-check-fallback";
    const stdin: string[] = [];
    const rig = PreparationRig.directFixture({
      connection: task4Connection(selection),
      fallbackKey: canary,
      requirement: "useful requirement",
      inheritedCheckText: `inherited check stdout ${canary}`,
      scannerIO: {
        acquire: (invocation) =>
          Effect.sync(() => {
            stdin.push(Buffer.from(invocation.input).toString("utf8"));
            return {
              writeInput: () => Effect.void,
              closeInput: () => Effect.void,
              stdout: Stream.make(Buffer.from("[]")),
              stderr: Stream.empty,
              terminate: () => Effect.void,
              kill: () => Effect.void,
              closed: Effect.succeed({ exitCode: 0 }),
            };
          }),
      },
    });
    return rig.use(({ task, input, connection }) =>
      Effect.gen(function* () {
        let reserves = 0;
        const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
          const bytes = String(init?.body);
          expect(bytes).not.toContain(canary);
          expect(bytes).toContain("inherited check stdout");
          expect(bytes).not.toContain("task4-private-handle");
          return Promise.resolve(
            new Response(ChatRig.encode(task4Events(selection, 2, "ordinary")), {
              headers: { "content-type": "text/event-stream" },
            }),
          );
        });
        try {
          const runner = yield* task4Runner(selection, input, connection, () =>
            Effect.sync(() => {
              reserves++;
            }),
          );
          expect(
            (yield* runner.run(
              task,
              { invoke: () => Effect.die("No tool invocation") },
              rig.controller.signal,
            )).status,
          ).toBe("completed");
          for (const text of stdin) expect(text).not.toContain(canary);
          expect(reserves).toBe(1);
          expect(fetch).toHaveBeenCalledTimes(1);
        } finally {
          fetch.mockRestore();
        }
      }),
    );
  },
);

it.effect.each(
  directSelections.flatMap((selection) =>
    ["identity", "labels", "uncertain-labels"].map((surface) => ({ selection, surface })),
  ),
)(
  "prepared_reported_metadata_omits_original_fallback_from_final_progress: $selection $surface",
  ({ selection, surface }) => {
    const canary = "task4-nonselected-metadata";
    const rig = PreparationRig.directFixture({
      connection: task4Connection(selection),
      fallbackKey: canary,
    });
    return rig.use(({ task, input, connection }) =>
      Effect.gen(function* () {
        const events = task4Events(selection, 2, "ordinary").map((event) => {
          if (typeof event === "string") return event;
          const value = structuredClone(event) as Record<string, unknown>;
          if (selection === "responses") {
            const response = value.response as Record<string, unknown>;
            if (surface === "identity") response.id = canary;
            response.model = canary;
            response.usage = { input_tokens: 1 };
            if (surface === "uncertain-labels") {
              value.type = "response.created";
              response.status = "in_progress";
              response.output = [];
            }
          } else if (selection === "messages" && value.type === "message_start") {
            const message = value.message as Record<string, unknown>;
            if (surface === "identity") message.id = canary;
            message.model = canary;
            message.usage = { input_tokens: 1 };
          } else if (selection !== "messages") {
            if (surface === "identity") value.id = canary;
            value.model = canary;
            const choices = value.choices as Array<Record<string, unknown>>;
            if (selection === "openrouter-strict-v1") {
              value.provider = canary;
              for (const choice of choices)
                if (choice.finish_reason !== null) choice.native_finish_reason = canary;
            }
            if (selection === "deepseek-nonthinking-json-v1" && choices[0]?.finish_reason !== null)
              value.usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
          }
          return value;
        });
        const fetch = vi
          .spyOn(globalThis, "fetch")
          .mockResolvedValue(
            new Response(
              ChatRig.encode(surface === "uncertain-labels" ? events.slice(0, 1) : events),
              { headers: { "content-type": "text/event-stream" } },
            ),
          );
        try {
          const runner = yield* task4Runner(selection, input, connection, () => Effect.void);
          const result = yield* runner
            .run(task, { invoke: () => Effect.die("No tool invocation") }, rig.controller.signal)
            .pipe(Effect.result);
          expect(fetch).toHaveBeenCalledTimes(1);
          expect(JSON.stringify(result)).not.toContain(canary);
          if (surface !== "identity") {
            expect(result._tag).toBe("Success");
            if (result._tag === "Success")
              expect(result.success).toMatchObject({
                status: surface === "labels" ? "completed" : "uncertain",
                actualModel: "unknown",
              });
          }
        } finally {
          fetch.mockRestore();
        }
      }),
    );
  },
);
it.effect("prepared_search_round_reuses_original_projection_refs", () => {
  const rig = PreparationRig.directFixture();
  return rig.use(({ task, input, connection, store }) =>
    Effect.gen(function* () {
      let sends = 0;
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        sends++;
        return Promise.resolve(
          new Response(
            ChatRig.encode(
              task4Events(
                "responses",
                sends,
                "ordinary history",
                "search-call",
                "snapshot_search",
                { snapshot: "task", query: "ordinary" },
              ),
            ),
            { headers: { "content-type": "text/event-stream" } },
          ),
        );
      });
      try {
        const runner = yield* task4Runner("responses", input, connection, (_task, kind) =>
          store.reserveRequest(task, kind).pipe(Effect.asVoid),
        );
        const outcome = yield* Effect.result(
          runner.run(
            task,
            { invoke: () => input.search(task, task.snapshotId, "ordinary") },
            rig.controller.signal,
          ),
        );
        if (outcome._tag === "Failure") {
          expect({ sends, code: outcome.failure.code }).toEqual({
            sends: 1,
            code: "DISPATCHED_PREPARATION_UNAVAILABLE",
          });
        }
        expect(outcome._tag).toBe("Success");
        expect(sends).toBe(2);
      } finally {
        fetch.mockRestore();
      }
    }),
  );
});
it.effect.each(ports)("prepared_body_mutation_never_fetches: $name", ({ service, code }) =>
  Effect.gen(function* () {
    const http = yield* service;
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      for (const serializedBody of ["{}", ' {"model":"changed"}', "x".repeat(1024 * 1024 + 1)]) {
        const result = yield* Effect.result(
          http.post(
            {
              endpoint: "https://example.invalid/protocol",
              key: "task4-header-only",
              body: { model: "changed" },
              serializedBody,
            },
            new AbortController().signal,
          ),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") expect(result.failure.code).toBe(code);
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  }).pipe(Effect.provide(layer)),
);
it.effect.each(ports)(
  "$name production HTTP admits only an exact SSE MIME and preserves protocol auth",
  ({ name, service, code }) =>
    Effect.gen(function* () {
      const http = yield* service;
      const signal = new AbortController().signal;
      const request = {
        endpoint: "https://private.invalid/protocol",
        key: "synthetic-http-private",
        body: { stream: true, model: "engine-model" },
        serializedBody: '{"stream":true,"model":"engine-model"}',
      };
      const fetch = vi.spyOn(globalThis, "fetch");
      try {
        for (const mime of [
          "text/event-stream; charset=utf-8",
          "Text/Event-Stream ; charset=utf-8",
          "text/event-stream-bogus",
          "application/json",
        ]) {
          let cancelled = false;
          fetch.mockResolvedValueOnce(
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(Buffer.from("data: ok\n\n"));
                  controller.close();
                },
                cancel() {
                  cancelled = true;
                },
              }),
              { headers: { "content-type": mime } },
            ),
          );
          const before = fetch.mock.calls.length;
          const response = yield* Effect.result(http.post(request, signal));
          const valid =
            mime === "text/event-stream; charset=utf-8" ||
            mime === "Text/Event-Stream ; charset=utf-8";
          expect(response._tag).toBe(valid ? "Success" : "Failure");
          if (response._tag === "Success")
            expect(Buffer.concat(yield* Stream.runCollect(response.success)).toString()).toBe(
              "data: ok\n\n",
            );
          else {
            expect(response.failure.code).toBe(code);
            expect(cancelled).toBe(true);
          }
          expect(fetch.mock.calls.length).toBe(before + 1);
          const [endpoint, init] = fetch.mock.calls.at(-1)!;
          expect(endpoint).toBe(request.endpoint);
          expect(init).toMatchObject({
            method: "POST",
            redirect: "error",
            body: '{"stream":true,"model":"engine-model"}',
          });
          const headers = new Headers(init?.headers);
          expect(headers.get("accept")).toBe("text/event-stream");
          expect(headers.get("content-type")).toBe("application/json");
          expect(headers.get(name === "Messages" ? "x-api-key" : "authorization")).toBe(
            name === "Messages" ? request.key : `Bearer ${request.key}`,
          );
          expect(headers.get("anthropic-version")).toBe(name === "Messages" ? "2023-06-01" : null);
          expect(init?.body).not.toContain(request.key);
        }
      } finally {
        fetch.mockRestore();
      }
    }).pipe(Effect.provide(layer)),
);

it.effect.each(ports)(
  "$name production HTTP masks failures, consumes once and cancels a rejected body",
  ({ service, code }) =>
    Effect.gen(function* () {
      const http = yield* service;
      const fetch = vi.spyOn(globalThis, "fetch");
      try {
        for (const mode of ["status", "missing-body", "fetch", "stream"] as const) {
          let cancelled = false;
          const stream = new ReadableStream({
            start(controller) {
              if (mode === "stream") controller.error(new Error("synthetic-http-private"));
            },
            cancel() {
              cancelled = true;
            },
          });
          if (mode === "fetch") fetch.mockRejectedValueOnce(new Error("synthetic-http-private"));
          else
            fetch.mockResolvedValueOnce(
              new Response(mode === "missing-body" ? null : stream, {
                status: mode === "status" ? 400 : 200,
                headers: { "content-type": "text/event-stream" },
              }),
            );
          const before = fetch.mock.calls.length;
          const result = yield* Effect.result(
            http
              .post(
                {
                  endpoint: "https://private.invalid/protocol",
                  key: "synthetic-http-private",
                  body: {},
                  serializedBody: "{}",
                },
                new AbortController().signal,
              )
              .pipe(Effect.flatMap(Stream.runCollect)),
          );
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure") {
            expect(result.failure.code).toBe(code);
            expect(result.failure.retry).toBe("uncertain");
          }
          expect(JSON.stringify(result)).not.toMatch(/synthetic-http-private|private.invalid/);
          expect(fetch.mock.calls.length).toBe(before + 1);
          if (mode === "status") expect(cancelled).toBe(true);
        }
      } finally {
        fetch.mockRestore();
      }
    }).pipe(Effect.provide(layer)),
);

it.effect.each(ports)("$name stream interruption awaits reader cleanup", ({ service }) =>
  Effect.gen(function* () {
    const http = yield* service;
    const entered = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      let begin: (() => void) | undefined;
      let dispose: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        begin = resolve;
      });
      const completed = new Promise<void>((resolve) => {
        dispose = resolve;
      });
      fetch.mockResolvedValueOnce(
        new Response(
          new ReadableStream(
            {
              pull() {
                begin?.();
                return new Promise(() => {});
              },
              async cancel() {
                dispose?.();
              },
            },
            { highWaterMark: 0 },
          ),
          { headers: { "content-type": "text/event-stream" } },
        ),
      );
      const stream = yield* http.post(
        {
          endpoint: "https://private.invalid/protocol",
          key: "synthetic-private",
          body: {},
          serializedBody: "{}",
        },
        new AbortController().signal,
      );
      const fiber = yield* Stream.runDrain(stream).pipe(Effect.forkChild);
      yield* Effect.promise(() => started).pipe(
        Effect.andThen(Deferred.succeed(entered, undefined)),
      );
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(fiber);
      yield* Effect.promise(() => completed).pipe(
        Effect.andThen(Deferred.succeed(cleaned, undefined)),
      );
      yield* Deferred.await(cleaned);
      expect(fetch.mock.calls).toHaveLength(1);
    } finally {
      fetch.mockRestore();
    }
  }).pipe(Effect.provide(layer)),
);

it.effect.each(ports)(
  "$name interrupted acquisition aborts fetch and awaits late body disposal",
  ({ service }) =>
    Effect.gen(function* () {
      const http = yield* service;
      const finished = yield* Deferred.make<void>();
      let enter: (() => void) | undefined;
      let cancel: (() => void) | undefined;
      let release: (() => void) | undefined;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const cancelling = new Promise<void>((resolve) => {
        cancel = resolve;
      });
      const disposal = new Promise<void>((resolve) => {
        release = resolve;
      });
      let signal: AbortSignal | undefined;
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(
        (_endpoint, init) =>
          new Promise<Response>((resolve) => {
            signal = init?.signal ?? undefined;
            signal?.addEventListener(
              "abort",
              () =>
                resolve(
                  new Response(
                    new ReadableStream(
                      {
                        cancel: async () => {
                          cancel?.();
                          await disposal;
                        },
                      },
                      { highWaterMark: 0 },
                    ),
                    { headers: { "content-type": "text/event-stream" } },
                  ),
                ),
              { once: true },
            );
            enter?.();
          }),
      );
      try {
        const request = yield* http
          .post(
            {
              endpoint: "https://private.invalid/protocol",
              key: "synthetic-private",
              body: {},
              serializedBody: "{}",
            },
            new AbortController().signal,
          )
          .pipe(Effect.forkChild);
        yield* Effect.promise(() => entered);
        const interrupt = yield* Fiber.interrupt(request).pipe(
          Effect.andThen(Deferred.succeed(finished, undefined)),
          Effect.forkChild,
        );
        yield* Effect.promise(() => cancelling);
        expect(signal?.aborted).toBe(true);
        expect(yield* Deferred.isDone(finished)).toBe(false);
        release?.();
        yield* Fiber.join(interrupt);
        expect(yield* Deferred.isDone(finished)).toBe(true);
        expect(fetch.mock.calls).toHaveLength(1);
      } finally {
        release?.();
        fetch.mockRestore();
      }
    }).pipe(Effect.provide(layer)),
);
