import * as Input from "../input/ModelInput.ts";
import * as PreparationConfiguration from "../input/PreparationConfiguration.ts";
import * as PreparationRig from "./PreparationRig.ts";
import * as CapabilityStore from "../ReviewCapabilityStore.ts";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema, Stream } from "effect";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Resolver from "../ReviewRunnerResolver.ts";
import * as Source from "../SourceAccess.ts";
import * as Native from "../runners/ClaudeReviewRunner.ts";
import * as Responses from "../runners/OpenAIResponsesRunner.ts";
import * as Messages from "../runners/AnthropicMessagesRunner.ts";
import * as Chat from "../runners/ChatCompletionsRunner.ts";
import * as Runner from "../runners/ReviewRunner.ts";
import * as Tools from "../runners/ReviewTools.ts";
import * as Containers from "../worker/ContainerController.ts";

const decodeConnection = Schema.decodeUnknownSync(Configuration.ConnectionConfiguration);
const decodeExecution = Schema.decodeUnknownSync(Configuration.ExecutionConfiguration);
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);

export const artifact = {
  role: "discovery",
  candidates: [],
  reviewedPaths: ["app.ts"],
  unreviewedPaths: [],
};
export const chunk = (
  delta: C.JsonObject = {},
  finish: string | null = null,
  id = "chat_one",
  model = "reported-model",
): C.JsonObject => ({
  id,
  object: "chat.completion.chunk",
  created: 1,
  model,
  choices: [{ index: 0, delta, finish_reason: finish }],
});
export const finalUsage = (id = "chat_one", model = "reported-model"): C.JsonObject => ({
  id,
  object: "chat.completion.chunk",
  created: 1,
  model,
  choices: [],
  usage: {
    prompt_tokens: 11,
    completion_tokens: 7,
    total_tokens: 18,
    prompt_tokens_details: { cached_tokens: 3, private: "omit" },
    completion_tokens_details: { reasoning_tokens: 2 },
    private: "omit",
  },
});
export const round = (
  text = JSON.stringify(artifact),
  finish = "stop",
  id = "chat_one",
): unknown[] => [
  chunk({ role: "assistant", content: "" }, null, id),
  chunk({ content: text }, finish, id),
  finalUsage(id),
  "[DONE]",
];
export const toolRound = (id = "call_one"): unknown[] => [
  chunk({
    role: "assistant",
    tool_calls: [
      {
        index: 0,
        id,
        type: "function",
        function: { name: "snapshot_read", arguments: '{"snapshot":"ta' },
      },
    ],
  }),
  chunk(
    { tool_calls: [{ index: 0, function: { arguments: 'sk","path":"app.ts"}' } }] },
    "tool_calls",
  ),
  finalUsage(),
  "[DONE]",
];
export const encode = (events: ReadonlyArray<unknown>) =>
  Buffer.from(
    events
      .map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\r\n\r\n`)
      .join(""),
  );
export const bytes = (events: ReadonlyArray<unknown>) => {
  const data = encode(events);
  return Stream.fromIterable(
    Array.from({ length: Math.ceil(data.length / 3) }, (_, i) => data.subarray(i * 3, i * 3 + 3)),
  );
};
export const connection = {
  kind: "chat-completions",
  dialect: "openai-strict",
  id: "chat",
  identity: "chat-revision-one",
  label: "Chat",
  endpoint: "https://api.example.invalid/v1/chat/completions",
} as const;
const route = { connectionId: "chat", model: "owner-model", options: {}, fallback: null };
const limits = {
  jobMs: 90000,
  taskMs: 90000,
  checkMs: 60000,
  preparationMs: 90000,
  modelRequests: 6,
  interventionsPerCandidate: 8,
};
export const job = Schema.decodeUnknownSync(C.ReviewJob)({
  id: "chat-review",
  state: "queued",
  input: {
    repositoryId: "repo",
    mode: "automatic",
    input: { kind: "committed", baseRef: "base", headRef: "head" },
    profileId: "chat-profile",
    profileVersion: 1,
    requirements: [],
    exclusions: [],
    limits: null,
    targetProfileId: null,
  },
  snapshotId: "chat-snapshot",
  baseSnapshotId: "chat-snapshot",
  profile: {
    id: "chat-profile",
    version: 1,
    routes: { discovery: route, investigation: route, challenge: route, reporting: route },
    limits,
  },
  cancellationReason: null,
});
interface Options {
  readonly dialect?: "openai-strict" | "deepseek-nonthinking-json-v1" | "openrouter-strict-v1";
  readonly routing?: C.OpenRouterRouting;
  readonly model?: string;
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
  readonly requirement?: string;
  readonly afterReserve?: (controller: AbortController) => void;
  readonly finding?: C.Candidate;
  readonly interventions?: number;
  readonly repairReason?: string;
}
export const fixture = (options: Options = {}) => {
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
  let credentialAcquisitions = 0;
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
    Layer.succeed(Messages.MessagesHttp, { post: () => Effect.die("No Messages branch") }),
    Layer.succeed(Chat.ChatHttp, {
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
        Effect.sync(() => {
          credentialAcquisitions++;
          return {
            put: () => Effect.void,
            remove: () => Effect.void,
            resolveExact: () => {
              credentialCalls++;
              return Effect.succeed(
                options.key === null
                  ? { state: "absent" as const }
                  : { state: "present" as const, value: options.key ?? "synthetic-chat-key" },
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
                : Effect.succeed(options.key ?? "synthetic-chat-key");
            },
          };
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
  const producingRoute = {
    ...job.profile.routes.discovery,
    model:
      options.model ??
      (options.dialect === "openrouter-strict-v1"
        ? "vendor/owner-model"
        : job.profile.routes.discovery.model),
  };
  const producingJob = {
    ...job,
    profile: {
      ...job.profile,
      routes: {
        discovery: producingRoute,
        investigation: producingRoute,
        challenge: producingRoute,
        reporting: producingRoute,
      },
    },
  };
  const use = <A, E, R>(
    work: (rig: {
      readonly store: Reviews.ReviewStore["Service"];
      readonly config: Configuration.ReviewConfigurationStore["Service"];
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
          dialect: options.dialect ?? connection.dialect,
          ...(options.dialect === "openrouter-strict-v1"
            ? { routing: options.routing ?? { selection: "router-selected" } }
            : {}),
          endpoint:
            options.endpoint ??
            (options.dialect === "openrouter-strict-v1"
              ? "https://openrouter.ai/api/v1/chat/completions"
              : options.dialect === "deepseek-nonthinking-json-v1"
                ? "https://api.deepseek.com/beta/chat/completions"
                : connection.endpoint),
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
      yield* config.appendProfile({ profile: producingJob.profile, executionId: "source-only" }, 0);
      yield* store.putSnapshot(
        decodeSnapshot({
          id: producingJob.snapshotId,
          repositoryId: "repo",
          baseCommit: "base",
          headCommit: "head",
          files: [{ path: "app.ts", digest: "fixture", mode: 33188, kind: "file" }],
          requirementsDigest: "digest",
          configDigest: "digest",
          root: "/fixture/snapshot",
        }),
      );
      yield* store.accept(
        {
          ...producingJob,
          input: {
            ...producingJob.input,
            requirements:
              options.requirement === undefined
                ? []
                : [
                    {
                      id: "requirement-one",
                      source: "manual",
                      revision: "fixture",
                      digest: "fixture",
                      text: options.requirement,
                    },
                  ],
          },
        },
        "owner",
        "chat-key",
        "digest",
      );
      const task = decodeTask({
        id: "chat-task",
        reviewId: producingJob.id,
        role: options.role ?? "discovery",
        snapshotId: producingJob.snapshotId,
        route: { ...producingJob.profile.routes.discovery, options: options.routeOptions ?? {} },
        remaining: {
          ...limits,
          taskMs: options.taskMs ?? limits.taskMs,
          interventionsPerCandidate: options.interventions ?? limits.interventionsPerCandidate,
        },
        contextArtifactIds: [],
        focusedFindingIds: options.finding ? [options.finding.id] : [],
        ...(options.repairReason === undefined ? {} : { repairReason: options.repairReason }),
      });
      if (options.finding) yield* store.putCandidate(producingJob.id, options.finding);
      yield* store.putTask(task);
      yield* Tools.bindTaskFocus(store, task, options.finding ? [options.finding.id] : []);
      const source = {
        id: decodeArtifactId("source-fixture"),
        reviewId: null,
        snapshotId: producingJob.snapshotId,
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
              reserve: (input, kind) =>
                store.reserveRequest(input, kind).pipe(
                  Effect.tap(() => Effect.sync(() => options.afterReserve?.(controller))),
                  Effect.asVoid,
                ),
            }),
          );
      return yield* work({ store, config, resolver, task, run });
    }).pipe(Effect.provide(layer));
  return {
    use,
    requests,
    controller,
    toolCalls: () => toolCalls,
    nativeCalls: () => nativeCalls,
    credentialCalls: () => credentialCalls,
    credentialAcquisitions: () => credentialAcquisitions,
    signal: () => lastSignal,
  };
};
