import * as Input from "../input/ModelInput.ts";
import * as PreparationConfiguration from "../input/PreparationConfiguration.ts";
import * as PreparationRig from "../testkit/PreparationRig.ts";
import * as CapabilityStore from "../ReviewCapabilityStore.ts";
import { expect, it, vi } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Resolver from "../ReviewRunnerResolver.ts";
import * as Source from "../SourceAccess.ts";
import * as Native from "./ClaudeReviewRunner.ts";
import * as Responses from "./OpenAIResponsesRunner.ts";
import * as Messages from "./AnthropicMessagesRunner.ts";
import * as Chat from "./ChatCompletionsRunner.ts";
import * as MessagesSchema from "./MessagesSchema.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Tools from "./ReviewTools.ts";
import * as Containers from "../worker/ContainerController.ts";

const decodeConnection = Schema.decodeUnknownSync(Configuration.ConnectionConfiguration);
const decodeExecution = Schema.decodeUnknownSync(Configuration.ExecutionConfiguration);
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);

const artifact = {
  role: "discovery",
  candidates: [],
  reviewedPaths: ["app.ts"],
  unreviewedPaths: [],
};
const textBlock = (text = JSON.stringify(artifact)) => ({ type: "text", text });
const toolBlock = (id = "call-one", name = "snapshot_read", input: C.JsonObject = {}) => ({
  type: "tool_use",
  id,
  name,
  input,
});
const round = (
  blocks: C.JsonObject[] = [textBlock()],
  stop = "end_turn",
  id = "msg-one",
): C.JsonObject[] => [
  {
    type: "message_start",
    message: {
      id,
      type: "message",
      role: "assistant",
      content: [],
      model: "reported-model",
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 11, output_tokens: 1, private: "omit" },
    },
  },
  ...blocks.flatMap<C.JsonObject>((block, index) => [
    {
      type: "content_block_start",
      index,
      content_block: block.type === "text" ? { ...block, text: "" } : block,
    },
    ...(block.type === "text"
      ? [
          {
            type: "content_block_delta",
            index,
            delta: { type: "text_delta", text: String(block.text) },
          },
        ]
      : []),
    { type: "content_block_stop", index },
  ]),
  {
    type: "message_delta",
    delta: { stop_reason: stop, stop_sequence: null },
    usage: { output_tokens: 7, cache_read_input_tokens: 3, private: "omit" },
  },
  { type: "message_stop" },
];
const encode = (events: unknown[]) =>
  Buffer.from(
    events
      .map(
        (event) =>
          `event: ${(event as { type: string }).type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`,
      )
      .join(""),
  );
const bytes = (events: unknown[]) => {
  const data = encode(events);
  return Stream.fromIterable(
    Array.from({ length: Math.ceil(data.length / 3) }, (_, index) =>
      data.subarray(index * 3, index * 3 + 3),
    ),
  );
};
const connection = {
  kind: "anthropic-messages",
  id: "messages",
  identity: "messages-revision-one",
  label: "Messages",
  endpoint: "https://api.example.invalid/v1/messages",
} as const;
const route = { connectionId: "messages", model: "owner-model", options: {}, fallback: null };
const limits = {
  jobMs: 90000,
  taskMs: 90000,
  checkMs: 60000,
  preparationMs: 90000,
  modelRequests: 6,
  interventionsPerCandidate: 8,
};
const job = Schema.decodeUnknownSync(C.ReviewJob)({
  id: "messages-review",
  state: "queued",
  input: {
    repositoryId: "repo",
    mode: "automatic",
    input: { kind: "committed", baseRef: "base", headRef: "head" },
    profileId: "messages-profile",
    profileVersion: 1,
    requirements: [],
    exclusions: [],
    limits: null,
    targetProfileId: null,
  },
  snapshotId: "messages-snapshot",
  baseSnapshotId: "messages-snapshot",
  profile: {
    id: "messages-profile",
    version: 1,
    routes: { discovery: route, investigation: route, challenge: route, reporting: route },
    limits,
  },
  cancellationReason: null,
});
interface Options {
  readonly role?: C.ReviewRole;
  readonly routeOptions?: C.JsonObject;
  readonly rounds?: ReadonlyArray<unknown[]>;
  readonly stream?: (
    turn: number,
    signal: AbortSignal,
  ) => Effect.Effect<Stream.Stream<Uint8Array, C.ReviewError>, C.ReviewError>;
  readonly tool?: Runner.ReviewToolPorts["invoke"];
  readonly endpoint?: string;
  readonly key?: string | null;
  readonly abort?: boolean;
  readonly taskMs?: number;
}
const fixture = (options: Options = {}) => {
  const requests: Array<{
    endpoint: string;
    key: string;
    body: C.JsonObject;
    serializedBody: string;
  }> = [];
  const controller = new AbortController();
  let toolCalls = 0;
  let nativeCalls = 0;
  let credentialCalls = 0;
  let lastSignal: AbortSignal | undefined;
  const dependencies = Layer.mergeAll(Configuration.layer, Reviews.layer).pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
  );
  const external = Layer.mergeAll(
    Containers.capacityLayer,
    Layer.succeed(Resolver.ExecutionFactory, { build: () => Effect.die("No worker may be built") }),
    Native.unverifiedPolicyLayer,
    Layer.succeed(Native.NativeProcess, {
      run: () =>
        Effect.sync(() => {
          nativeCalls++;
          throw new Error("No native branch");
        }),
    }),
    Layer.succeed(Responses.ResponsesHttp, { post: () => Effect.die("No Responses branch") }),
    Layer.succeed(Chat.ChatHttp, { post: () => Effect.die("No Chat branch") }),
    Layer.succeed(Messages.MessagesHttp, {
      post: (request, signal) =>
        Effect.gen(function* () {
          requests.push(structuredClone(request));
          lastSignal = signal;
          return options.stream
            ? yield* options.stream(requests.length, signal)
            : bytes(options.rounds?.[requests.length - 1] ?? round());
        }),
    }),
    Layer.succeed(Settings.CredentialAccess, {
      get: () =>
        Effect.succeed({
          put: () => Effect.void,
          remove: () => Effect.void,
          resolveExact: () => {
            credentialCalls++;
            return Effect.succeed(
              options.key === null
                ? { state: "absent" as const }
                : { state: "present" as const, value: options.key ?? "messages-key-canary" },
            );
          },
          resolve: () => {
            credentialCalls++;
            return options.key === null
              ? Effect.fail(
                  Runner.error(
                    "CREDENTIAL_UNAVAILABLE",
                    "The selected connection has no credential.",
                  ),
                )
              : Effect.succeed(options.key ?? "messages-key-canary");
          },
        }),
    }),
  );
  const layer = Resolver.layer.pipe(
    Layer.provide(PreparationRig.legacyFactoryLayer),
    Layer.provide(PreparationConfiguration.layer),
    Layer.provideMerge(CapabilityStore.layer),
    Layer.provideMerge(dependencies),
    Layer.provideMerge(external),
  );
  const use = <A, E, R>(
    work: (rig: {
      readonly store: Reviews.ReviewStore["Service"];
      readonly resolver: Resolver.ReviewRunnerResolver["Service"];
      readonly task: C.RoleTask;
      readonly run: () => Effect.Effect<C.RunnerResult, C.ReviewError>;
    }) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const config = yield* Configuration.ReviewConfigurationStore;
      const store = yield* Reviews.ReviewStore;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      yield* config.putConnection(
        decodeConnection({
          ...connection,
          endpoint: options.endpoint ?? connection.endpoint,
        }),
      );
      yield* config.putExecution(
        decodeExecution({
          id: "source-only",
          runtime: null,
          preparation: { registry: "https://registry.npmjs.org/", commands: [] },
          scripts: false,
        }),
      );
      yield* config.appendProfile({ profile: job.profile, executionId: "source-only" }, 0);
      yield* store.putSnapshot(
        decodeSnapshot({
          id: job.snapshotId,
          repositoryId: "repo",
          baseCommit: "base",
          headCommit: "head",
          files: [{ path: "app.ts", digest: "fixture", mode: 33188, kind: "file" }],
          requirementsDigest: "digest",
          configDigest: "digest",
          root: "/fixture/snapshot",
        }),
      );
      yield* store.accept(job, "owner", "messages-key", "digest");
      const task = decodeTask({
        id: "messages-task",
        reviewId: job.id,
        role: options.role ?? "discovery",
        snapshotId: job.snapshotId,
        route: { ...job.profile.routes.discovery, options: options.routeOptions ?? {} },
        remaining: { ...limits, taskMs: options.taskMs ?? limits.taskMs },
        contextArtifactIds: [],
      });
      yield* store.putTask(task);
      yield* Tools.bindTaskFocus(store, task, []);
      const source = {
        id: decodeArtifactId("source-fixture"),
        reviewId: null,
        snapshotId: job.snapshotId,
        kind: "source",
        content: { path: "app.ts", text: "Source 🦊 is inert" },
        digest: "fixture",
      };
      yield* store.putArtifact(source);
      const modelInput = yield* Input.ModelInput.pipe(
        Effect.provide(PreparationRig.legacyInputLayer),
        Effect.provideService(Source.SourceAccess, {
          read: () => Effect.succeed(source),
          search: () => Effect.succeed(source),
        }),
      );
      const engineTools = yield* Tools.ReviewTools.pipe(
        Effect.provide(Tools.layer.pipe(Layer.provide(PreparationRig.legacyInputLayer))),
        Effect.provideService(Source.SourceAccess, {
          read: () => Effect.succeed(source),
          search: () => Effect.succeed(source),
        }),
        Effect.provideService(Tools.CheckDispatch, {
          dispatch: () => Effect.die("No managed check"),
        }),
      );
      if (options.abort) controller.abort();
      const run = () =>
        resolver
          .run(
            task,
            {
              invoke: (name, args, bound) => {
                toolCalls++;
                return options.tool
                  ? options.tool(name, args, bound)
                  : engineTools.invoke(name, args, bound);
              },
            },
            controller.signal,
            modelInput,
          )
          .pipe(
            Effect.provideService(Runner.RequestBudget, {
              reserve: (input, kind) => store.reserveRequest(input, kind).pipe(Effect.asVoid),
            }),
          );
      return yield* work({ store, resolver, task, run });
    }).pipe(Effect.provide(layer));
  return {
    use,
    requests,
    controller,
    toolCalls: () => toolCalls,
    nativeCalls: () => nativeCalls,
    credentialCalls: () => credentialCalls,
    signal: () => lastSignal,
  };
};

it.effect(
  "actual resolver completes a split-byte tool roundtrip through the registered engine and durable budget",
  () => {
    const first = round([toolBlock()], "tool_use");
    first.splice(
      2,
      0,
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '{"snapshot":"ta' },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: 'sk","path":"app.ts"}' },
      },
    );
    const rig = fixture({ rounds: [first, round([textBlock()], "end_turn", "msg-two")] });
    return rig.use(({ store, run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Success");
        if (result._tag !== "Success") return;
        expect(result.success).toMatchObject({
          status: "completed",
          artifact,
          actualModel: "reported-model",
          actualConnectionId: "messages",
          remoteStop: "confirmed",
          usage: {
            controllableRequests: 2,
            connectionIdentity: "messages-revision-one",
            providerMessages: [
              {
                messageId: "msg-one",
                usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 3 },
              },
              {
                messageId: "msg-two",
                usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 3 },
              },
            ],
          },
        });
        expect(rig.toolCalls()).toBe(1);
        const events = yield* store.events(job.id);
        expect(
          events
            .filter((event) => event.type === "model.request-reserved")
            .map((event) => event.payload.kind),
        ).toEqual(["messages-request", "messages-request"]);
        expect(events.filter((event) => event.type === "task.source-granted")).toHaveLength(1);
        const body = rig.requests[1]!.body;
        expect(body.messages).toMatchObject([
          {},
          {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "call-one",
                name: "snapshot_read",
                input: { snapshot: "task", path: "app.ts" },
              },
            ],
          },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "call-one" }] },
        ]);
        expect(JSON.stringify(body.messages)).toContain("Source 🦊 is inert");
        expect(body).toMatchObject({
          model: "owner-model",
          stream: true,
          max_tokens: 4096,
          tool_choice: { type: "auto", disable_parallel_tool_use: true },
          output_config: {
            format: {
              type: "json_schema",
              schema: {
                type: "object",
                additionalProperties: false,
                required: expect.arrayContaining(["role", "candidates"]),
              },
            },
          },
        });
        expect((body.tools as C.JsonObject[]).map((tool) => tool.name)).toEqual(
          Tools.toolDefinitions.map((tool) => tool.name),
        );
        expect((body.tools as C.JsonObject[]).every((tool) => tool.strict === true)).toBe(true);
        expect(JSON.stringify([result, events, body])).not.toMatch(
          /messages-key-canary|private|api.example/,
        );
        expect(rig.nativeCalls()).toBe(0);
        expect(rig.credentialCalls()).toBe(1);
      }),
    );
  },
);

it.effect("Messages and Responses reservations consume the same durable total", () => {
  const rig = fixture();
  return rig.use(({ store, task, run }) =>
    Effect.gen(function* () {
      yield* store.reserveRequest(task, "responses-request");
      const added = yield* Effect.result(
        store.reserveRequest(task, "messages-request" as "responses-request"),
      );
      expect(added._tag).toBe("Success");
      for (let i = 0; i < 4; i++) yield* store.reserveRequest(task, "native-dispatch");
      expect((yield* Effect.flip(run())).code).toBe("REQUEST_LIMIT");
      expect(rig.requests).toHaveLength(0);
    }),
  );
});

it.effect.each([
  "refusal",
  "max_tokens",
  "model_context_window_exceeded",
  "stop_sequence",
  "pause_turn",
  "unexpected",
])("terminal %s is never a completed review or a tool dispatch", (reason) => {
  const rig = fixture({
    rounds: [
      round([toolBlock("denied", "snapshot_read", { snapshot: "task", path: "app.ts" })], reason),
    ],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const failed = yield* Effect.flip(run());
      expect(failed.code).toBe(
        reason === "refusal" ? "DISPATCHED_RESPONSE_REFUSED" : "DISPATCHED_RESPONSE_NOT_COMPLETED",
      );
      expect(rig.toolCalls()).toBe(0);
      expect(rig.requests).toHaveLength(1);
    }),
  );
});

const malformed: ReadonlyArray<readonly [string, C.JsonObject[]]> = [
  ["block before start", round().slice(1)],
  ["duplicate message start", [round()[0]!, ...round()]],
  ["duplicate block start", [round()[0]!, round()[1]!, round()[1]!, ...round().slice(2)]],
  [
    "conflicting block index",
    round().map((event, i) => (i === 2 ? { ...event, index: 1 } : event)),
  ],
  ["duplicate block stop", [...round().slice(0, 4), round()[3]!, ...round().slice(4)]],
  ["missing block stop", round().filter((event) => event.type !== "content_block_stop")],
  ["missing terminal reason", round().filter((event) => event.type !== "message_delta")],
  ["duplicate message stop", [...round(), { type: "message_stop" }]],
  ["duplicate terminal delta", [...round().slice(0, -1), round().at(-2)!, round().at(-1)!]],
  [
    "unknown content",
    round([{ type: "server_tool_use", id: "server", name: "bash", input: {} }], "tool_use"),
  ],
  [
    "unknown delta",
    round().map((event, i) =>
      i === 2 ? { ...event, delta: { type: "thinking_delta", thinking: "untrusted" } } : event,
    ),
  ],
  ["two tools", round([toolBlock("one"), toolBlock("two")], "tool_use")],
  ["duplicate tool id", round([toolBlock("one"), toolBlock("one")], "tool_use")],
  ["missing tool id", round([{ type: "tool_use", name: "snapshot_read", input: {} }], "tool_use")],
  ["empty tool id", round([toolBlock("")], "tool_use")],
  ["tool under end_turn", round([toolBlock()], "end_turn")],
  ["tool_use without tool", round([textBlock()], "tool_use")],
  ["unknown event", [round()[0]!, { type: "unknown_content" }, ...round().slice(1)]],
];
it.effect.each(malformed.map(([name, events]) => ({ name, events })))(
  "$name fails before tool side effects",
  ({ events }) => {
    const rig = fixture({ rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("DISPATCHED_PROTOCOL_INVALID");
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);

it.effect.each(
  (
    [
      ["unknown tool", toolBlock("one", "terminal", {})],
      [
        "extra args",
        toolBlock("one", "snapshot_read", { snapshot: "task", path: "app.ts", command: "bad" }),
      ],
      ["original bounds", toolBlock("one", "snapshot_read", { snapshot: "task", path: "" })],
    ] as const
  ).map(([name, block]) => ({ name, block })),
)("$name is denied by the original tool schema", ({ block }) => {
  const rig = fixture({ rounds: [round([block], "tool_use")] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_TOOL_DENIED");
      expect(rig.toolCalls()).toBe(0);
    }),
  );
});

it.effect(
  "known invalid artifacts fail original relationships and empty output cannot complete",
  () => {
    return Effect.forEach(
      [
        "",
        JSON.stringify({ ...artifact, reviewedPaths: ["unknown.ts"] }),
        JSON.stringify({
          role: "reporting",
          narrative: "x",
          findingIds: ["unregistered"],
          observationIds: [],
        }),
      ],
      (text) => {
        const rig = fixture({ rounds: [round([textBlock(text)])] });
        return rig.use(({ run }) =>
          Effect.gen(function* () {
            expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_INVALID_OUTPUT");
            expect(rig.toolCalls()).toBe(0);
          }),
        );
      },
    );
  },
);

it.effect("EOF and raw transport failures retain unknown remote outcome and mask secrets", () =>
  Effect.forEach(
    [
      { rounds: [round().slice(0, -1)] },
      {
        stream: () => Effect.fail(Runner.error("LEAK", "messages-key-canary raw response", "none")),
      },
      {
        stream: () =>
          Effect.succeed(Stream.fail(Runner.error("LEAK", "messages-key-canary stream", "none"))),
      },
    ],
    (options) => {
      const rig = fixture(options);
      return rig.use(({ run }) =>
        Effect.gen(function* () {
          const result = yield* run();
          expect(result).toMatchObject({
            status: "uncertain",
            artifact: null,
            remoteStop: "unknown",
          });
          expect(JSON.stringify(result)).not.toContain("messages-key-canary");
          expect(rig.requests).toHaveLength(1);
        }),
      );
    },
  ),
);

it.effect("preflight endpoint, missing key and abort consume no request budget", () =>
  Effect.forEach(
    [
      { endpoint: "http://api.invalid/messages" },
      { endpoint: "https://user:pass@api.invalid/messages" },
      { endpoint: "https://api.invalid/responses" },
      { endpoint: "https://api.invalid/messages?q=key" },
      { endpoint: "https://api.invalid/messages#part" },
      { key: null },
      { abort: true },
    ],
    (options) => {
      const rig = fixture(options);
      return rig.use(({ store, run }) =>
        Effect.gen(function* () {
          expect((yield* Effect.result(run()))._tag).toBe("Failure");
          expect(rig.requests).toHaveLength(0);
          expect(
            (yield* store.events(job.id)).filter(
              (event) => event.type === "model.request-reserved",
            ),
          ).toHaveLength(0);
        }),
      );
    },
  ),
);

it.effect(
  "Messages HTTP sends one fixed header-only request and masks rejected content types",
  () =>
    Effect.gen(function* () {
      const captures: RequestInit[] = [];
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        captures.push(init!);
        return new Response(encode(round()), {
          headers: { "content-type": "text/event-stream-invalid" },
        });
      });
      try {
        const http = yield* Messages.MessagesHttp;
        const controller = new AbortController();
        const result = yield* Effect.result(
          http.post(
            {
              endpoint: connection.endpoint,
              key: "transport-key-canary",
              body: { model: "engine-model", stream: true },
              serializedBody: '{"model":"engine-model","stream":true}',
            },
            controller.signal,
          ),
        );
        expect(result._tag).toBe("Failure");
        expect(captures).toHaveLength(1);
        expect(captures[0]).toMatchObject({
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            "x-api-key": "transport-key-canary",
            "anthropic-version": "2023-06-01",
          },
        });
        expect(captures[0]!.body).toBe('{"model":"engine-model","stream":true}');
        expect(JSON.stringify(result)).not.toContain("transport-key-canary");
      } finally {
        fetch.mockRestore();
      }
    }).pipe(Effect.provide(Messages.httpLayer)),
);

it.effect.each([
  { phase: "stream", deadline: false },
  { phase: "tool", deadline: false },
  { phase: "stream", deadline: true },
])(
  "$phase cancellation with deadline=$deadline owns cleanup and prevents a follow-up request",
  ({ phase, deadline }) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const cleaned = yield* Deferred.make<void>();
      const pending = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.ensuring(Deferred.succeed(cleaned, undefined)),
      );
      const rig = fixture({
        taskMs: 10000,
        stream: () =>
          Effect.succeed(
            phase === "stream"
              ? Stream.fromEffect(pending)
              : bytes(
                  round(
                    [toolBlock("pending", "snapshot_read", { snapshot: "task", path: "app.ts" })],
                    "tool_use",
                  ),
                ),
          ),
        tool: () => pending,
      });
      yield* rig.use(({ run }) =>
        Effect.gen(function* () {
          if (deadline) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          try {
            const fiber = yield* run().pipe(Effect.forkChild);
            yield* Deferred.await(started);
            if (deadline) vi.advanceTimersByTime(10000);
            else rig.controller.abort();
            const result = yield* Fiber.join(fiber);
            yield* Deferred.await(cleaned);
            expect(result).toMatchObject({
              status: "cancelled",
              artifact: null,
              remoteStop: "unknown",
              usage: { controllableRequests: 1 },
            });
            expect(rig.signal()?.aborted).toBe(true);
            expect(rig.requests).toHaveLength(1);
            expect(rig.toolCalls()).toBe(phase === "tool" ? 1 : 0);
          } finally {
            if (deadline) vi.useRealTimers();
          }
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect("provider, tool and conversation byte limits stay cumulative across Messages turns", () =>
  Effect.gen(function* () {
    const large = fixture({
      stream: () => Effect.succeed(Stream.succeed(new Uint8Array(1024 * 1024 + 1))),
    });
    yield* large.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(large.toolCalls()).toBe(0);
      }),
    );
    const cumulative = fixture({
      stream: (turn) =>
        Effect.succeed(
          Stream.succeed(
            encode(
              round(
                [
                  textBlock("x".repeat(550000)),
                  toolBlock(`call-${turn}`, "snapshot_read", { snapshot: "task", path: "app.ts" }),
                ],
                "tool_use",
                `message-${turn}`,
              ),
            ),
          ),
        ),
    });
    yield* cumulative.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(cumulative.requests).toHaveLength(2);
        expect(cumulative.toolCalls()).toBe(1);
      }),
    );
    const oversizedTool = fixture({
      rounds: [
        round(
          [toolBlock("oversized", "snapshot_read", { snapshot: "task", path: "app.ts" })],
          "tool_use",
        ),
      ],
      tool: () => Effect.succeed({ text: "x".repeat(1024 * 1024) }),
    });
    yield* oversizedTool.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(oversizedTool.requests).toHaveLength(1);
      }),
    );
    const history = fixture({
      stream: (turn) =>
        Effect.succeed(
          Stream.succeed(
            encode(
              round(
                [toolBlock(`call-${turn}`, "snapshot_read", { snapshot: "task", path: "app.ts" })],
                "tool_use",
                `message-${turn}`,
              ),
            ),
          ),
        ),
      tool: () => Effect.succeed({ text: "x".repeat(900000) }),
    });
    yield* history.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(history.requests).toHaveLength(5);
        expect(history.toolCalls()).toBe(5);
      }),
    );
  }),
);

it.effect("invalid UTF8 and malformed partial JSON cannot invoke a tool", () =>
  Effect.gen(function* () {
    const utf8 = fixture({
      stream: () => Effect.succeed(Stream.succeed(Uint8Array.from([0xc3, 0x28]))),
    });
    yield* utf8.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
        expect(utf8.toolCalls()).toBe(0);
      }),
    );
    for (const partial_json of ['{"snapshot":"task",', '{"snapshot":"task"} trailing']) {
      const events = round([toolBlock()], "tool_use");
      events.splice(2, 0, {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json },
      });
      const rig = fixture({ rounds: [events] });
      yield* rig.use(({ run }) =>
        Effect.gen(function* () {
          expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
          expect(rig.toolCalls()).toBe(0);
        }),
      );
    }
  }),
);

it.effect("stop_details refusal, provider errors and trailing bytes cannot grant completion", () =>
  Effect.gen(function* () {
    const events = round().map((event) =>
      event.type === "message_delta"
        ? {
            ...event,
            delta: {
              ...(event.delta as C.JsonObject),
              stop_details: { type: "refusal", explanation: "messages-key-canary" },
            },
          }
        : event,
    );
    const refused = fixture({ rounds: [events] });
    yield* refused.use(({ run }) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(run());
        expect(failure.code).toBe("DISPATCHED_RESPONSE_REFUSED");
        expect(JSON.stringify(failure)).not.toContain("messages-key-canary");
      }),
    );
    const providerError = fixture({
      rounds: [[round()[0]!, { type: "error", error: { message: "messages-key-canary" } }]],
    });
    yield* providerError.use(({ run }) =>
      Effect.gen(function* () {
        expect(yield* run()).toMatchObject({ status: "uncertain", remoteStop: "unknown" });
      }),
    );
    const trailing = fixture({
      stream: () =>
        Effect.succeed(
          Stream.succeed(Buffer.concat([encode(round()), Buffer.from("incomplete frame")])),
        ),
    });
    yield* trailing.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
      }),
    );
  }),
);

it.effect("cumulative usage replaces counters and absent reported model remains unknown", () => {
  const events = round().map((event) =>
    event.type === "message_start"
      ? { ...event, message: { ...(event.message as C.JsonObject), model: "" } }
      : event,
  );
  events.splice(events.length - 2, 0, {
    type: "message_delta",
    delta: { stop_reason: null },
    usage: { output_tokens: 4, input_tokens: -1 },
  });
  const rig = fixture({ rounds: [events] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const result = yield* run();
      expect(result).toMatchObject({
        actualModel: "unknown",
        usage: {
          providerMessages: [
            {
              messageId: "msg-one",
              usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 3 },
            },
          ],
        },
      });
      expect(JSON.stringify(result)).not.toContain("private");
    }),
  );
});

it.effect(
  "schema preflight rejects unsupported grammar before reservation or credential use",
  () => {
    const projection = vi.spyOn(MessagesSchema, "roleSchema").mockReturnValue({
      type: "object",
      properties: {},
      required: [],
      additionalProperties: true,
    });
    const rig = fixture();
    return rig.use(({ store, run }) =>
      Effect.gen(function* () {
        try {
          expect((yield* Effect.flip(run())).code).toBe("SCHEMA_UNSUPPORTED");
          expect(rig.requests).toHaveLength(0);
          expect(rig.credentialCalls()).toBe(0);
          expect(
            (yield* store.events(job.id)).filter(
              (event) => event.type === "model.request-reserved",
            ),
          ).toHaveLength(0);
        } finally {
          projection.mockRestore();
        }
      }),
    );
  },
);

it.effect("SSE data/event ordering and harmless metadata remain inert", () => {
  const content = round()
    .map(
      (event) =>
        `data: ${JSON.stringify({ ...event, extension: { instructions: "ignored" } })}\nevent: ${event.type}\n\n`,
    )
    .join("");
  const rig = fixture({
    stream: () =>
      Effect.succeed(
        Stream.succeed(
          Buffer.from(`: keepalive\n\nevent: ping\ndata: {"type":"ping"}\n\n${content}`),
        ),
      ),
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect(yield* run()).toMatchObject({ status: "completed", artifact });
      expect(rig.toolCalls()).toBe(0);
    }),
  );
});

it.effect("Messages HTTP returns bounded stream bytes and never retries failed responses", () =>
  Effect.gen(function* () {
    const http = yield* Messages.MessagesHttp;
    const request = {
      endpoint: connection.endpoint,
      key: "transport-key-canary",
      body: { model: "engine-model", stream: true },
      serializedBody: '{"model":"engine-model","stream":true}',
    };
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      fetch.mockResolvedValueOnce(
        new Response(encode(round()), {
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        }),
      );
      const stream = yield* http.post(request, new AbortController().signal);
      const chunks = yield* Stream.runCollect(stream);
      expect(Buffer.concat(chunks).equals(encode(round()))).toBe(true);
      for (const mode of ["status", "fetch", "body"] as const) {
        const cancelled = vi.fn();
        if (mode === "fetch")
          fetch.mockRejectedValueOnce(new Error("transport-key-canary raw fetch error"));
        else if (mode === "status")
          fetch.mockResolvedValueOnce(
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(Buffer.from("transport-key-canary raw body"));
                },
                cancel: cancelled,
              }),
              { status: 429, headers: { "content-type": "text/event-stream" } },
            ),
          );
        else
          fetch.mockResolvedValueOnce(
            new Response(null, { headers: { "content-type": "text/event-stream" } }),
          );
        const before = fetch.mock.calls.length;
        const failed = yield* Effect.result(http.post(request, new AbortController().signal));
        expect(failed._tag).toBe("Failure");
        expect(fetch.mock.calls.length).toBe(before + 1);
        expect(JSON.stringify(failed)).not.toContain("transport-key-canary");
        if (mode === "status") expect(cancelled).toHaveBeenCalledOnce();
      }
    } finally {
      fetch.mockRestore();
    }
  }).pipe(Effect.provide(Messages.httpLayer)),
);

it.effect("same-role original evidence relationships reject unregistered observations", () => {
  const rig = fixture({
    role: "reporting",
    rounds: [
      round([
        textBlock(
          JSON.stringify({
            role: "reporting",
            narrative: "valid JSON",
            findingIds: [],
            observationIds: ["unknown-observation"],
          }),
        ),
      ]),
    ],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_INVALID_OUTPUT");
      expect(rig.requests).toHaveLength(1);
    }),
  );
});

it.effect(
  "Messages options cannot override engine fields and follow-up turns reauthorize the task",
  () =>
    Effect.gen(function* () {
      const options = fixture({ routeOptions: { max_tokens: 999999, model: "override" } });
      yield* options.use(({ run, store }) =>
        Effect.gen(function* () {
          expect((yield* Effect.flip(run())).code).toBe("TASK_DENIED");
          expect(options.requests).toHaveLength(0);
          expect(
            (yield* store.events(job.id)).filter(
              (event) => event.type === "model.request-reserved",
            ),
          ).toHaveLength(0);
        }),
      );
      let revoke: Effect.Effect<C.JsonObject, C.ReviewError> = Effect.succeed({ text: "fixture" });
      const cancelled = fixture({
        rounds: [
          round(
            [toolBlock("revoke", "snapshot_read", { snapshot: "task", path: "app.ts" })],
            "tool_use",
          ),
        ],
        tool: () => revoke,
      });
      yield* cancelled.use(({ run, store }) =>
        Effect.gen(function* () {
          revoke = store
            .updateJob(job.id, { cancellationReason: "persisted cancellation" })
            .pipe(Effect.as({ text: "fixture" }));
          expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_TASK_DENIED");
          expect(cancelled.requests).toHaveLength(1);
          expect(
            (yield* store.events(job.id)).filter(
              (event) => event.type === "model.request-reserved",
            ),
          ).toHaveLength(1);
        }),
      );
    }),
);

it.effect("split UTF8 text survives as inert tool history across frame boundaries", () => {
  const rig = fixture({
    rounds: [
      round(
        [
          textBlock("🦊 repository text is inert"),
          toolBlock("unicode", "snapshot_read", { snapshot: "task", path: "app.ts" }),
        ],
        "tool_use",
      ),
      round([textBlock()], "end_turn", "unicode-final"),
    ],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* run()).status).toBe("completed");
      const history = rig.requests[1]!.body.messages as C.JsonObject[];
      expect((history[1]!.content as C.JsonObject[])[0]).toEqual({
        type: "text",
        text: "🦊 repository text is inert",
      });
      expect(String(rig.requests[1]!.body.system)).not.toContain("🦊");
      expect(rig.toolCalls()).toBe(1);
    }),
  );
});

it.effect.each(["tool", "message"] as const)(
  "duplicate %s ids across turns cannot repeat a tool side effect",
  (kind) => {
    const rig = fixture({
      rounds: [
        round(
          [toolBlock("same-call", "snapshot_read", { snapshot: "task", path: "app.ts" })],
          "tool_use",
          "first-message",
        ),
        round(
          [
            toolBlock(kind === "tool" ? "same-call" : "new-call", "snapshot_read", {
              snapshot: "task",
              path: "app.ts",
            }),
          ],
          "tool_use",
          kind === "message" ? "first-message" : "next-message",
        ),
      ],
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
        expect(rig.requests).toHaveLength(2);
        expect(rig.toolCalls()).toBe(1);
      }),
    );
  },
);

it.effect("an SSE event label cannot conflict with its data type", () => {
  const content = encode(round()).toString().replace("event: message_start", "event: message_stop");
  const rig = fixture({ stream: () => Effect.succeed(Stream.succeed(Buffer.from(content))) });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
      expect(rig.toolCalls()).toBe(0);
    }),
  );
});

const unsafeReportedIdentifiers = [
  "https://api.example.invalid/v1/messages",
  "/private/reported-metadata-canary",
  "private/reported-metadata-canary",
  "./reported-metadata-canary",
  "../reported-metadata-canary",
  "C:\\private\\reported-metadata-canary",
  "\\\\host\\share\\reported-metadata-canary",
  "leading space",
  " leading",
  "trailing ",
  "control\u0001value",
  "control\u001fvalue",
  "control\u007fvalue",
  "control\u0085value",
  "control\u009fvalue",
  "tab\tvalue",
  "line\nvalue",
  "line\rvalue",
  "unicode\u2028value",
  "space\u00a0value",
  "x".repeat(257),
  "messages-key-canary",
];
it.effect.each(unsafeReportedIdentifiers)(
  "unsafe Messages reported model %j is unknown and never retained",
  (model) => {
    const events = round().map((event) =>
      event.type === "message_start"
        ? { ...event, message: { ...(event.message as C.JsonObject), model } }
        : event,
    );
    const rig = fixture({ rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* run();
        expect(result.actualModel).toBe("unknown");
        expect(JSON.stringify(result)).not.toContain(JSON.stringify(model).slice(1, -1));
      }),
    );
  },
);
it.effect.each(unsafeReportedIdentifiers)(
  "unsafe Messages reported id %j fails before tool effects and retention",
  (id) => {
    const rig = fixture({
      rounds: [
        round(
          [toolBlock("metadata-tool", "snapshot_read", { snapshot: "task", path: "app.ts" })],
          "tool_use",
          id,
        ),
      ],
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("DISPATCHED_PROTOCOL_INVALID");
        expect(JSON.stringify(result)).not.toContain(JSON.stringify(id).slice(1, -1));
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);

it.effect.each([
  { model: "claude-sonnet-4-5-20250929", id: "msg_01SyntheticAbc123" },
  { model: "claude-opus-4-1-20250805", id: "msg_01SyntheticXyz456" },
  { model: "a", id: "m" },
  { model: "a".repeat(256), id: "m".repeat(256) },
])("ordinary Messages metadata $model / $id retains reported identity", ({ model, id }) => {
  const events = round([textBlock()], "end_turn", id).map((event) =>
    event.type === "message_start"
      ? { ...event, message: { ...(event.message as C.JsonObject), model } }
      : event,
  );
  const rig = fixture({ rounds: [events] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect(yield* run()).toMatchObject({
        status: "completed",
        actualModel: model,
        usage: { providerMessages: [{ messageId: id }] },
      });
    }),
  );
});

it.effect("unsafe Messages reported model after a safe turn resets to unknown", () => {
  const unsafe = "/private/reported-model-after-tool-canary";
  const last = round([textBlock()], "end_turn", "msg_after_tool").map((event) =>
    event.type === "message_start"
      ? { ...event, message: { ...(event.message as C.JsonObject), model: unsafe } }
      : event,
  );
  const rig = fixture({
    rounds: [
      round(
        [toolBlock("safe-tool", "snapshot_read", { snapshot: "task", path: "app.ts" })],
        "tool_use",
      ),
      last,
    ],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const result = yield* run();
      expect(result.actualModel).toBe("unknown");
      expect(JSON.stringify(result)).not.toContain(unsafe);
      expect(rig.toolCalls()).toBe(1);
    }),
  );
});

it.effect.each(["messages-key-canary", connection.endpoint])(
  "Messages rejects selected private literal before search effects or retained artifact: %s",
  (value) =>
    Effect.gen(function* () {
      for (const mode of ["search", "final", "inert"] as const) {
        const events =
          mode === "final"
            ? round([
                textBlock(
                  JSON.stringify({
                    role: "reporting",
                    narrative: value,
                    findingIds: [],
                    observationIds: [],
                  }),
                ),
              ])
            : round(
                [
                  ...(mode === "inert"
                    ? [textBlock(value.slice(0, 5)), textBlock(value.slice(5))]
                    : []),
                  toolBlock("private-search", "snapshot_search", {
                    snapshot: "task",
                    query: mode === "search" ? value : "ordinary",
                  }),
                ],
                "tool_use",
              );
        const rig = fixture({
          role: mode === "final" ? "reporting" : "discovery",
          rounds: [events],
        });
        yield* rig.use(({ run, store }) =>
          Effect.gen(function* () {
            const result = yield* Effect.result(run());
            expect(result._tag).toBe("Failure");
            if (result._tag === "Failure")
              expect(result.failure.code).toBe("DISPATCHED_PRIVATE_VALUE_REFLECTION");
            expect(rig.toolCalls()).toBe(0);
            expect(rig.requests).toHaveLength(1);
            expect(JSON.stringify([result, yield* store.events(job.id)])).not.toContain(value);
          }),
        );
      }
    }),
);
