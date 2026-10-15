import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema, Stream } from "effect";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Resolver from "../ReviewRunnerResolver.ts";
import * as Source from "../SourceAccess.ts";
import * as Native from "./ClaudeReviewRunner.ts";
import * as Responses from "./OpenAIResponsesRunner.ts";
import * as Messages from "./AnthropicMessagesRunner.ts";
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
  const requests: Array<{ endpoint: string; key: string; body: C.JsonObject }> = [];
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
  const layer = Resolver.layer.pipe(Layer.provideMerge(dependencies), Layer.provideMerge(external));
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
        role: "discovery",
        snapshotId: job.snapshotId,
        route: job.profile.routes.discovery,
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
      const engineTools = yield* Tools.ReviewTools.pipe(
        Effect.provide(Tools.layer),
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
    first.splice(2, 0, {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: '{"snapshot":"task","path":"app.ts"}' },
    });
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
              schema: { type: "object", additionalProperties: false },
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
  ["unknown event", [round()[0]!, { type: "unknown_content" }, ...round().slice(1)]],
];
it.effect.each(malformed.map(([name, events]) => ({ name, events })))(
  "$name fails before tool side effects",
  ({ events }) => {
    const rig = fixture({ rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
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
