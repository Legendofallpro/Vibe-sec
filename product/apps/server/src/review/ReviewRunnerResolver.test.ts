import * as ScannerProcess from "./input/ScannerProcess.ts";
import * as Reports from "./ReportRenderer.ts";
import * as PreparationStore from "./input/SecretPreparationStore.ts";
import * as SecretPreparation from "./input/SecretPreparation.ts";
import * as Source from "./SourceAccess.ts";
import * as PreparationRig from "./testkit/PreparationRig.ts";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as Input from "./input/ModelInput.ts";
import * as CapabilityKey from "./ReviewCapabilityKey.ts";
import * as Projection from "./ReviewCapabilityProjection.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Cause, Deferred, Effect, Fiber, Layer, Queue, Schema, Stream } from "effect";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Engine from "./AutomatedReviewService.ts";
import * as Reviews from "./ReviewStore.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Resolver from "./ReviewRunnerResolver.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Responses from "./runners/OpenAIResponsesRunner.ts";
import * as Messages from "./runners/AnthropicMessagesRunner.ts";
import * as Chat from "./runners/ChatCompletionsRunner.ts";
import * as Native from "./runners/ClaudeReviewRunner.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Containers from "./worker/ContainerController.ts";
import * as Spec from "./runners/NativeLaunchSpec.ts";
import * as Result from "./worker/VitestResult.ts";
const decodeT3Connection = Schema.decodeUnknownEffect(
  Configuration.T3ProviderConnectionConfiguration,
);
const decodePreparedSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodePreparedExecution = Schema.decodeUnknownSync(
  Configuration.ReviewExecutionConfigurationV2,
);
const decodePreparedJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeTrustedNative = Schema.decodeUnknownSync(
  Configuration.NativeTrustedHostConnectionConfiguration,
);

const connection = Schema.decodeUnknownSync(Configuration.ResponsesConnectionConfiguration)({
  id: "direct-old",
  identity: "direct-old",
  label: "Direct old",
  kind: "openai-responses",
  endpoint: "https://api.openai.com/v1/responses",
});
const native = Schema.decodeUnknownSync(Configuration.NativeConnectionConfiguration)({
  id: "native-old",
  identity: "native-old",
  label: "Native old",
  kind: "claude-native",
  executable: "/fixture/claude",
  home: "/fixture/HOME",
  runtimeVersion: "fixture-version",
  executableDigest: "a".repeat(64),
});
const runtime = {
  imageId: `sha256:${"b".repeat(64)}`,
  dockerPath: "/fixture/docker",
  dockerHost: "unix:///fixture/docker.sock",
};
const execution = Schema.decodeUnknownSync(Configuration.ExecutionConfiguration)({
  id: "execution-old",
  runtime,
  preparation: { registry: "https://registry.npmjs.org/", commands: [] },
  scripts: false,
});
const route = {
  connectionId: connection.id,
  model: "owner-selected@2026",
  options: {},
  fallback: null,
};
const profile = Schema.decodeUnknownSync(C.SavedReviewProfile)({
  id: "profile",
  version: 1,
  routes: { discovery: route, investigation: route, challenge: route, reporting: route },
  limits: {
    jobMs: 90000,
    taskMs: 90000,
    checkMs: 60000,
    preparationMs: 90000,
    modelRequests: 6,
    interventionsPerCandidate: 8,
  },
});
const job = Schema.decodeUnknownSync(C.ReviewJob)({
  id: "resolver-job",
  state: "queued",
  input: {
    repositoryId: "repo",
    mode: "automatic",
    input: { kind: "committed", baseRef: "base", headRef: "head" },
    profileId: "profile",
    profileVersion: 1,
    requirements: [],
    exclusions: [],
    limits: null,
    targetProfileId: null,
  },
  snapshotId: "resolver-snapshot",
  baseSnapshotId: "resolver-snapshot",
  profile,
  cancellationReason: null,
});
const artifact = { role: "discovery", candidates: [], reviewedPaths: [], unreviewedPaths: [] };
const tools: Runner.ReviewToolPorts = {
  invoke: () => Effect.fail(Runner.error("TOOL_DENIED", "This fixture invokes no tools.")),
};
const fixture = (
  messagesArtifacts: ReadonlyArray<C.JsonObject> = [],
  chatArtifacts: ReadonlyArray<C.JsonObject> = [],
  withNativeSettings = true,
  runTrusted?: NonNullable<Native.NativeProcess["Service"]["runTrusted"]>,
  realPreparation = false,
  responsePost?: Responses.ResponsesHttp["Service"]["post"],
  scannerIO?: ScannerProcess.ScannerProcessIO["Service"],
) => {
  const keys = new Map<C.ConnectionId, string>([[connection.id, "fixture-key"]]);
  const requests: Array<{
    endpoint: string;
    key: string;
    body: C.JsonObject;
    serializedBody: string;
  }> = [];
  const messagesRequests: Array<{
    endpoint: string;
    key: string;
    body: C.JsonObject;
    serializedBody: string;
  }> = [];
  const chatRequests: Array<{
    endpoint: string;
    key: string;
    body: C.JsonObject;
    serializedBody: string;
  }> = [];
  const builds: Array<{
    configuration: Configuration.ExecutionConfiguration;
    capacity: Containers.ExecutionCapacity["Service"];
  }> = [];
  let credentialAcquisitions = 0;
  let nativeProcesses = 0;
  let nativePolicies = 0;
  const nativeBindings = new Map<
    C.ConnectionId,
    Configuration.NativeTrustedHostConnectionConfiguration
  >();
  let nativeBindingResolutions = 0;
  const external = Layer.mergeAll(
    withNativeSettings
      ? Layer.mock(Settings.ReviewSettingsService)({
          resolveNativeBinding: (id) =>
            Effect.suspend(() => {
              nativeBindingResolutions++;
              const binding = nativeBindings.get(id);
              return binding
                ? Effect.succeed(binding)
                : Effect.fail(
                    Runner.error("NATIVE_BINDING_UNAVAILABLE", "No trusted fixture binding."),
                  );
            }),
        })
      : Layer.empty,
    Layer.succeed(Chat.ChatHttp, {
      post: (request) =>
        Effect.sync(() => {
          const artifact = chatArtifacts[chatRequests.length];
          if (!artifact) throw new Error("Unexpected Chat dispatch");
          chatRequests.push(structuredClone(request));
          const event = {
            id: `chat_${chatRequests.length}`,
            object: "chat.completion.chunk",
            model: "reported-chat-model",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: JSON.stringify(artifact) },
                finish_reason: "stop",
              },
            ],
          };
          return Stream.fromIterable([
            Buffer.from(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`),
          ]);
        }),
    }),
    Layer.succeed(Messages.MessagesHttp, {
      post: (request) =>
        Effect.sync(() => {
          const artifact = messagesArtifacts[messagesRequests.length];
          if (!artifact) throw new Error("Unexpected Messages dispatch");
          messagesRequests.push(structuredClone(request));
          const events = [
            {
              type: "message_start",
              message: {
                id: `messages-${messagesRequests.length}`,
                type: "message",
                role: "assistant",
                content: [],
                model: "reported-messages-model",
              },
            },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
            {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: JSON.stringify(artifact) },
            },
            { type: "content_block_stop", index: 0 },
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn", stop_sequence: null },
              usage: { input_tokens: 5, output_tokens: 2 },
            },
            { type: "message_stop" },
          ];
          return Stream.fromIterable(
            events.map((event) => Buffer.from(`data: ${JSON.stringify(event)}\n\n`)),
          );
        }),
    }),
    Containers.capacityLayer,
    Layer.succeed(Settings.CredentialAccess, {
      get: () =>
        Effect.sync(() => {
          credentialAcquisitions++;
          return {
            put: (id, value) =>
              Effect.sync(() => {
                keys.set(id, value);
              }),
            remove: (id) =>
              Effect.sync(() => {
                keys.delete(id);
              }),
            resolveExact: (id) =>
              Effect.succeed(
                keys.has(id)
                  ? { state: "present" as const, value: keys.get(id)! }
                  : { state: "absent" as const },
              ),
            resolve: (id) =>
              keys.has(id)
                ? Effect.succeed(keys.get(id)!)
                : Effect.fail(
                    Runner.error(
                      "CREDENTIAL_UNAVAILABLE",
                      "The original credential is unavailable.",
                    ),
                  ),
          };
        }),
    }),
    Layer.succeed(Responses.ResponsesHttp, {
      post: (request, signal) =>
        Effect.suspend(() => {
          requests.push(request);
          if (responsePost) return responsePost(request, signal);
          const events = [
            {
              type: "response.created",
              response: {
                id: "response",
                model: "provider-reported-model",
                usage: { input_tokens: 5 },
              },
            },
            {
              type: "response.completed",
              response: {
                id: "response",
                status: "completed",
                model: "provider-reported-model",
                output: [
                  {
                    type: "message",
                    id: "message",
                    role: "assistant",
                    status: "completed",
                    content: [
                      { type: "output_text", text: JSON.stringify(artifact), annotations: [] },
                    ],
                  },
                ],
              },
            },
          ];
          return Effect.succeed(
            Stream.fromIterable(
              events.map((event) => Buffer.from(`data: ${JSON.stringify(event)}\n\n`)),
            ),
          );
        }),
    }),
    Layer.succeed(Native.NativePolicy, {
      inspect: () =>
        Effect.sync(() => {
          nativePolicies++;
          return {
            status: "unknown" as const,
            reason: "A verified startup policy invariant is required.",
          };
        }),
    }),
    Layer.succeed(Native.NativeProcess, {
      run: () => {
        nativeProcesses++;
        return Effect.fail(
          Runner.error("NATIVE_UNAVAILABLE", "The native fixture must not dispatch."),
        );
      },
      ...(runTrusted ? { runTrusted } : {}),
    }),
    Layer.succeed(Resolver.ExecutionFactory, {
      build: (configuration, capacity) =>
        Effect.sync(() => {
          builds.push({ configuration, capacity });
          return {
            run: () =>
              Effect.fail(
                Runner.error("EXECUTION_LIMIT", "This configuration test runs no check."),
              ),
          };
        }),
    }),
  );
  const layer = Resolver.layer.pipe(
    Layer.provide(
      realPreparation
        ? PreparationRig.sessionLayer(keys, scannerIO)
        : PreparationRig.legacyFactoryLayer,
    ),
    Layer.provide(
      realPreparation
        ? Layer.succeed(PreparationConfiguration.PreparationConfiguration, {
            resolve: (execution) =>
              execution.secretPreparation.mode === "trusted-static-host-v1"
                ? Effect.succeed(PreparationRig.qualified(execution))
                : Effect.flatMap(
                    PreparationConfiguration.PreparationConfiguration,
                    (configuration) => configuration.resolve(execution),
                  ).pipe(Effect.provide(PreparationConfiguration.layer)),
            declarations: () => Effect.succeed([]),
          })
        : PreparationConfiguration.layer,
    ),
    Layer.provideMerge(CapabilityStore.layer),
    Layer.provideMerge(
      Layer.mergeAll(Configuration.layer, Reviews.layer).pipe(
        Layer.provideMerge(SqlitePersistenceMemory),
      ),
    ),
    Layer.provideMerge(external),
  );
  return {
    layer,
    keys,
    requests,
    messagesRequests,
    chatRequests,
    builds,
    credentialAcquisitions: () => credentialAcquisitions,
    nativeProcesses: () => nativeProcesses,
    nativePolicies: () => nativePolicies,
    nativeBindings,
    nativeBindingResolutions: () => nativeBindingResolutions,
  };
};
const seed = Effect.gen(function* () {
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const reviews = yield* Reviews.ReviewStore;
  yield* configuration.putConnection(connection);
  yield* configuration.putConnection(native);
  yield* configuration.putExecution(execution);
  yield* configuration.appendProfile({ profile, executionId: execution.id }, 0);
  yield* reviews.putSnapshot(
    Schema.decodeUnknownSync(C.SourceSnapshot)({
      id: job.snapshotId,
      repositoryId: "repo",
      root: "/fixture/snapshot",
      baseCommit: "base",
      headCommit: "head",
      files: [],
      requirementsDigest: "digest",
      configDigest: "digest",
    }),
  );
  yield* reviews.accept(job, "session", "resolver-key", "digest");
  return { configuration, reviews };
});
const taskFor = (value: C.ReviewJob, id = "resolver-task") =>
  Schema.decodeUnknownSync(C.RoleTask)({
    id,
    reviewId: value.id,
    snapshotId: value.snapshotId,
    role: "discovery",
    route: value.profile.routes.discovery,
    remaining: { ...value.profile.limits, modelRequests: 1 },
    contextArtifactIds: [],
  });
const registerTask = (reviews: Reviews.ReviewStore["Service"], task: C.RoleTask) =>
  reviews.putTask(task).pipe(Effect.flatMap(() => Tools.bindTaskFocus(reviews, task, [])));
const budgetFor = (reviews: Reviews.ReviewStore["Service"]): Runner.RequestBudget["Service"] => ({
  reserve: (task, kind) => reviews.reserveRequest(task, kind).pipe(Effect.asVoid),
});
const legacyInputFor = (reviews: Reviews.ReviewStore["Service"]): Input.ModelInput["Service"] => ({
  ...PreparationRig.legacyInput,
  context: (task) =>
    Effect.flatMap(Input.ModelInput, (input) => input.context(task)).pipe(
      Effect.provide(PreparationRig.legacyInputLayer),
      Effect.provideService(Reviews.ReviewStore, reviews),
      Effect.provideService(Source.SourceAccess, {
        read: () => Effect.die("No fixture read"),
        search: () => Effect.die("No fixture search"),
      }),
    ),
});

it.effect("prepared_direct_dispatch_consumes_required_input_before_reserving", () => {
  const rig = fixture();
  return Effect.gen(function* () {
    const { configuration, reviews } = yield* seed;
    const resolver = yield* Resolver.ReviewRunnerResolver;
    const v2 = decodePreparedExecution({
      ...execution,
      id: "prepared-execution",
      schemaVersion: 2,
      secretPreparation: {
        mode: "trusted-static-host-v1",
        installationId: "synthetic-installation",
        rulesId: "synthetic-rules",
        modelInputPolicy: "closed-model-text-v1",
        trustAcknowledgement: {
          contractId: "trusted-host-secret-preparation-v1",
          contractDigest: "a".repeat(64),
        },
      },
    });
    yield* configuration.putExecution(v2);
    const preparedProfile = { ...profile, version: 2 };
    yield* configuration.appendProfile({ profile: preparedProfile, executionId: v2.id }, 1);
    const preparedJob = decodePreparedJob({
      ...job,
      id: "prepared-job",
      input: { ...job.input, profileVersion: 2 },
      profile: preparedProfile,
    });
    yield* reviews.accept(preparedJob, "session", "prepared-key", "digest");
    const selected = yield* resolver.select(preparedJob, null);
    expect(selected.secretPreparation.mode).toBe("closed-model-text-v1");
    expect(yield* resolver.select(preparedJob, v2.id)).toBe(selected);
    const preparedTask = taskFor(preparedJob);
    yield* registerTask(reviews, preparedTask);
    expect(
      (yield* Effect.flip(
        resolver
          .run(preparedTask, tools, new AbortController().signal, {
            ...PreparationRig.legacyInput,
            mode: "closed-model-text-v1",
            registerSelected: () => Effect.void,
            preflight: () =>
              Effect.fail(Runner.error("SYNTHETIC_PREPARATION_DENIED", "Synthetic input refusal.")),
          })
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
      )).code,
    ).toBe("SYNTHETIC_PREPARATION_DENIED");
    expect(rig.builds).toHaveLength(1);
    expect(rig.requests).toHaveLength(0);
    expect(rig.messagesRequests).toHaveLength(0);
    expect(rig.chatRequests).toHaveLength(0);
    expect(rig.credentialAcquisitions()).toBe(1);
    expect(
      (yield* reviews.events(preparedJob.id)).filter(
        (event) => event.type === "model.request-reserved",
      ),
    ).toEqual([]);
    expect((yield* resolver.select(job, null)).identity).toBe(execution.id);
    expect(rig.builds).toHaveLength(2);
  }).pipe(Effect.provide(rig.layer));
});

it.effect.each([true, false])(
  "native contract resolves an immutable binding with settings %s but refuses before strict policy, credentials, reservation or process",
  (withNativeSettings) => {
    const rig = fixture([], [], withNativeSettings);
    return Effect.gen(function* () {
      const { configuration, reviews } = yield* seed;
      const trusted = decodeTrustedNative({
        id: "trusted-native",
        identity: "trusted-native",
        label: "Native",
        kind: "claude-native",
        nativeContract: "native-trusted-host-v1",
        inventoryContract: "review-four-operational-v1",
        launchBuilderVersion: "review-native-trusted-host-launch-v1",
        providerInstanceId: "claude-work",
        providerBindingIdentity: "binding-1",
        executable: "/fixture/claude",
        executableDigest: "b".repeat(64),
        expectedRuntimeVersion: "2.1.295",
        osHome: "/fixture/os-home",
        configDir: "/fixture/config-dir",
      });
      yield* configuration.putConnection(trusted);
      const trustedProfile = {
        ...profile,
        version: 2,
        routes: {
          ...profile.routes,
          discovery: {
            ...route,
            connectionId: trusted.id,
            nativeContract: "native-trusted-host-v1" as const,
          },
        },
      };
      yield* configuration.appendProfile({ profile: trustedProfile, executionId: execution.id }, 1);
      const trustedJob = {
        ...job,
        id: C.ReviewId.make("trusted-job"),
        input: {
          ...job.input,
          profileVersion: 2,
          nativeContractIntent: "native-trusted-host-v1" as const,
        },
        profile: trustedProfile,
      };
      yield* reviews.accept(trustedJob, "session", "trusted-key", "trusted-digest");
      const task = taskFor(trustedJob, "trusted-task");
      yield* registerTask(reviews, task);
      rig.nativeBindings.set(trusted.id, trusted);
      const resolver = yield* Resolver.ReviewRunnerResolver;
      expect(yield* resolver.resolveConnection(trusted.id)).toEqual(trusted);
      const result = yield* Effect.flip(
        resolver
          .run(task, tools, new AbortController().signal, PreparationRig.legacyInput)
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
      );
      expect(result.code).toBe(
        withNativeSettings ? "NATIVE_UNAVAILABLE" : "NATIVE_BINDING_UNAVAILABLE",
      );
      expect(rig.nativeBindingResolutions()).toBe(withNativeSettings ? 1 : 0);
      expect(rig.nativeProcesses()).toBe(0);
      expect(rig.nativePolicies()).toBe(0);
      expect(rig.credentialAcquisitions()).toBe(0);
      expect(rig.requests).toEqual([]);
      expect(
        (yield* reviews.events(trustedJob.id)).filter(
          (event) => event.type === "model.request-reserved",
        ),
      ).toEqual([]);
      const strict = yield* Runner.ReviewRunner.pipe(
        Effect.provide(
          Native.layer.pipe(
            Layer.provide(Layer.succeed(Input.ModelInput, PreparationRig.legacyInput)),
          ),
        ),
        Effect.provideService(Runner.Connections, { resolve: () => Effect.succeed(trusted) }),
        Effect.provideService(Runner.RequestBudget, budgetFor(reviews)),
      );
      const strictResult = yield* Effect.result(
        strict.run(task, tools, new AbortController().signal),
      );
      expect(strictResult._tag).toBe("Failure");
      expect(rig.nativePolicies()).toBe(0);
      expect(rig.nativeProcesses()).toBe(0);
    }).pipe(Effect.provide(rig.layer));
  },
);

it.effect(
  "configuration lookup and layer acquisition do not dispatch or probe optional integrations",
  () => {
    const rig = fixture();
    return Effect.gen(function* () {
      yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      expect((yield* resolver.resolveProfile(profile.id, 1)).routes.discovery.model).toBe(
        "owner-selected@2026",
      );
      expect(yield* resolver.resolveConnection(connection.id)).toEqual({
        kind: "openai-responses",
        id: connection.id,
        identity: "direct-old",
        endpoint: "https://api.openai.com/v1/responses",
      });
      expect(rig.credentialAcquisitions()).toBe(0);
      expect(rig.requests).toEqual([]);
      expect(rig.nativeProcesses()).toBe(0);
      expect(rig.builds).toEqual([]);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect(
  "new profile selection keeps the requested active version without probing integrations",
  () => {
    const rig = fixture();
    return Effect.gen(function* () {
      const { configuration } = yield* seed;
      yield* configuration.appendProfile(
        {
          profile: {
            ...profile,
            version: 2,
            routes: { ...profile.routes, discovery: { ...route, model: "new-owner-model" } },
          },
          executionId: execution.id,
        },
        1,
      );
      const selected = yield* Effect.gen(function* () {
        return yield* (yield* Engine.Profiles).resolve(profile.id, 1);
      }).pipe(Effect.provide(Resolver.profilesLayer));
      expect(selected.version).toBe(1);
      expect(selected.routes.discovery.model).toBe("owner-selected@2026");
      expect(rig.builds).toEqual([]);
      expect(rig.requests).toEqual([]);
      expect(rig.credentialAcquisitions()).toBe(0);
      expect(rig.nativeProcesses()).toBe(0);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect.each(["profile", "primary", "fallback", "execution"] as const)(
  "new profile selection denies retired %s configuration",
  (retired) => {
    const rig = fixture();
    return Effect.gen(function* () {
      const { configuration } = yield* seed;
      const other = {
        ...connection,
        id: Schema.decodeUnknownSync(C.ConnectionId)("other-direct"),
        identity: "other-direct",
      };
      yield* configuration.putConnection(other);
      const changed = {
        ...profile,
        version: 2,
        routes: {
          ...profile.routes,
          reporting: retired === "primary" ? { ...route, connectionId: other.id } : route,
          challenge:
            retired === "fallback"
              ? {
                  ...route,
                  fallback: { connectionId: other.id, model: "fallback-owner-model", options: {} },
                }
              : route,
        },
      };
      yield* configuration.appendProfile({ profile: changed, executionId: execution.id }, 1);
      const resolve = () =>
        Effect.gen(function* () {
          return yield* (yield* Engine.Profiles).resolve(changed.id, 2);
        }).pipe(Effect.provide(Resolver.profilesLayer));
      expect((yield* resolve()).version).toBe(2);
      if (retired === "profile") yield* configuration.retireProfile(changed.id);
      else if (retired === "execution") yield* configuration.retireExecution(execution.id);
      else yield* configuration.retireConnection(other.id);
      const result = yield* Effect.result(resolve());
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") expect(result.failure.code).toBe("PROFILE_UNAVAILABLE");
      expect(rig.builds).toEqual([]);
      expect(rig.requests).toEqual([]);
      expect(rig.credentialAcquisitions()).toBe(0);
      expect(rig.nativeProcesses()).toBe(0);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect(
  "initial and recovered execution use the immutable producing version and one shared capacity",
  () => {
    const rig = fixture();
    return Effect.gen(function* () {
      const { configuration } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      const capacity = yield* Containers.ExecutionCapacity;
      const selected = yield* resolver.select(job, null);
      expect(selected.identity).toBe("execution-old");
      expect(rig.builds[0]?.configuration.runtime).toEqual(runtime);
      expect(rig.builds[0]?.configuration.preparation.commands).toEqual([]);
      expect(rig.builds[0]?.capacity).toBe(capacity);
      expect(Object.isFrozen(rig.builds[0]?.configuration.runtime)).toBe(true);
      expect(Object.isFrozen(rig.builds[0]?.configuration.preparation.commands)).toBe(true);
      const newer = {
        ...execution,
        id: "execution-new",
        runtime: { ...runtime, imageId: `sha256:${"c".repeat(64)}` },
        preparation: { registry: "https://packages.example/", commands: [["node", "prepare.mjs"]] },
      };
      yield* configuration.putExecution(newer);
      const successor = { ...profile, version: 2 };
      yield* configuration.appendProfile({ profile: successor, executionId: newer.id }, 1);
      yield* configuration.retireExecution(execution.id);
      yield* configuration.retireConnection(connection.id);
      yield* configuration.retireProfile(profile.id);
      expect(yield* resolver.resolveConnection(connection.id)).toMatchObject({
        id: connection.id,
        identity: "direct-old",
        endpoint: "https://api.openai.com/v1/responses",
      });
      expect(yield* resolver.select(job, selected.identity)).toBe(selected);
      expect(rig.builds).toHaveLength(1);
      const nextJob = {
        ...job,
        id: Schema.decodeUnknownSync(C.ReviewId)("next-job"),
        input: { ...job.input, profileVersion: 2 },
        profile: successor,
      };
      expect((yield* resolver.select(nextJob, null)).identity).toBe("execution-new");
      expect(rig.builds[1]?.capacity).toBe(capacity);
      expect((yield* resolver.resolveProfile(profile.id, 1)).routes.discovery.connectionId).toBe(
        connection.id,
      );
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect(
  "source only execution keeps its identity, permits model work and cannot upgrade on recovery",
  () => {
    const rig = fixture();
    return Effect.gen(function* () {
      const { configuration, reviews } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      yield* configuration.putExecution({ ...execution, id: "source-only", runtime: null });
      const sourceProfile = { ...profile, version: 2 };
      yield* configuration.appendProfile({ profile: sourceProfile, executionId: "source-only" }, 1);
      const sourceJob = {
        ...job,
        id: Schema.decodeUnknownSync(C.ReviewId)("source-job"),
        input: { ...job.input, profileVersion: 2 },
        profile: sourceProfile,
      };
      yield* reviews.accept(sourceJob, "session", "source-key", "digest");
      const selected = yield* resolver.select(sourceJob, null);
      expect(selected.identity).toBe("source-only");
      expect(rig.builds).toEqual([]);
      const request = Schema.decodeUnknownSync(C.CheckRequest)({
        taskId: "source-task",
        snapshotId: sourceJob.snapshotId,
        checkId: "unavailable-check",
        sourceArtifactId: "source-artifact",
        variantArtifactId: null,
        assertionRequirementIds: [],
        profile: "vitest",
        targetId: null,
      });
      expect(
        (yield* Effect.flip(
          selected.worker.run(request, sourceProfile.limits, new AbortController().signal),
        )).code,
      ).toBe("EXECUTION_LIMIT");
      expect(yield* reviews.listObservations(sourceJob.id)).toEqual([]);
      yield* configuration.putExecution({ ...execution, id: "configured-later" });
      yield* configuration.appendProfile(
        { profile: { ...profile, version: 3 }, executionId: "configured-later" },
        2,
      );
      expect(yield* resolver.select(sourceJob, selected.identity)).toBe(selected);
      expect(rig.builds).toEqual([]);
      expect((yield* Effect.flip(resolver.select(sourceJob, "configured-later"))).code).toBe(
        "EXECUTION_CONFIGURATION_UNAVAILABLE",
      );
      expect(
        (yield* Effect.flip(
          selected.worker.run(request, sourceProfile.limits, new AbortController().signal),
        )).code,
      ).toBe("EXECUTION_LIMIT");
      const task = taskFor(sourceJob);
      yield* registerTask(reviews, task);
      expect(
        (yield* resolver
          .run(task, tools, new AbortController().signal, legacyInputFor(reviews))
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews)))).status,
      ).toBe("completed");
      expect(rig.builds).toEqual([]);
      expect(rig.nativeProcesses()).toBe(0);
      expect(yield* reviews.listObservations(sourceJob.id)).toEqual([]);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect(
  "missing original configuration and recovery identity fail without selecting a current default",
  () => {
    const rig = fixture();
    return Effect.gen(function* () {
      const { configuration } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      for (const recordedIdentity of ["execution-new", "unsafe/identity", "", "x".repeat(513)])
        expect((yield* Effect.flip(resolver.select(job, recordedIdentity))).code).toBe(
          "EXECUTION_CONFIGURATION_UNAVAILABLE",
        );
      expect((yield* Effect.flip(resolver.select({ ...job, state: "running" }, null))).code).toBe(
        "EXECUTION_CONFIGURATION_UNAVAILABLE",
      );
      const unavailable = yield* Effect.gen(function* () {
        const missing = yield* Resolver.ReviewRunnerResolver;
        return yield* Effect.flip(missing.select(job, null));
      }).pipe(
        Effect.provide(
          Layer.fresh(Resolver.layer).pipe(
            Layer.provide(PreparationRig.legacyFactoryLayer),
            Layer.provide(PreparationConfiguration.layer),
          ),
        ),
        Effect.provideService(Configuration.ReviewConfigurationStore, {
          ...configuration,
          getExecution: () => Effect.succeed(null),
        }),
      );
      expect(unavailable.code).toBe("EXECUTION_CONFIGURATION_UNAVAILABLE");
      expect(rig.builds).toEqual([]);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect(
  "direct dispatch preserves route, provider metadata and only the supplied durable request budget",
  () => {
    const rig = fixture();
    return Effect.gen(function* () {
      const { reviews } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      const task = taskFor(job);
      yield* registerTask(reviews, task);
      const result = yield* resolver
        .run(task, tools, new AbortController().signal, legacyInputFor(reviews))
        .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews)));
      expect(result.actualConnectionId).toBe(connection.id);
      expect(result.actualModel).toBe("provider-reported-model");
      expect(result.usage).toMatchObject({
        controllableRequests: 1,
        connectionIdentity: "direct-old",
        providerResponses: [{ responseId: "response", usage: { input_tokens: 5 } }],
      });
      expect(rig.requests).toHaveLength(1);
      expect(rig.requests[0]?.body.model).toBe("owner-selected@2026");
      expect(
        (yield* reviews.events(job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(1);
      expect(rig.nativeProcesses()).toBe(0);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect("an unavailable old credential never substitutes a newly configured connection", () => {
  const rig = fixture();
  return Effect.gen(function* () {
    const { configuration, reviews } = yield* seed;
    const resolver = yield* Resolver.ReviewRunnerResolver;
    const newConnectionId = decodeConnectionId("direct-new");
    yield* configuration.putConnection({
      ...connection,
      id: newConnectionId,
      identity: "direct-new",
    });
    yield* configuration.retireConnection(connection.id);
    rig.keys.delete(connection.id);
    rig.keys.set(newConnectionId, "new-key");
    const task = taskFor(job);
    yield* registerTask(reviews, task);
    const failed = yield* Effect.flip(
      resolver
        .run(task, tools, new AbortController().signal, legacyInputFor(reviews))
        .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
    );
    expect(failed.code).toBe("CREDENTIAL_UNAVAILABLE");
    expect(rig.requests).toEqual([]);
    expect(
      (yield* reviews.events(job.id)).filter((event) => event.type === "model.request-reserved"),
    ).toEqual([]);
    expect(JSON.stringify(failed)).not.toContain("new-key");
  }).pipe(Effect.provide(rig.layer));
});
it.effect(
  "native selection fails closed before native dispatch, credentials and budget reservation",
  () => {
    const rig = fixture();
    return Effect.gen(function* () {
      const { configuration, reviews } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      const nativeRoute = { ...route, connectionId: native.id };
      const nativeProfile = {
        ...profile,
        version: 2,
        routes: { ...profile.routes, discovery: nativeRoute },
      };
      yield* configuration.appendProfile({ profile: nativeProfile, executionId: execution.id }, 1);
      const nativeJob = {
        ...job,
        id: Schema.decodeUnknownSync(C.ReviewId)("native-job"),
        input: { ...job.input, profileVersion: 2 },
        profile: nativeProfile,
      };
      yield* reviews.accept(nativeJob, "session", "native-key", "digest");
      const task = taskFor(nativeJob);
      yield* registerTask(reviews, task);
      const failed = yield* Effect.flip(
        resolver
          .run(task, tools, new AbortController().signal, PreparationRig.legacyInput)
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
      );
      expect(failed.code).toBe("NATIVE_POLICY_UNVERIFIED");
      expect(rig.credentialAcquisitions()).toBe(0);
      expect(rig.nativeProcesses()).toBe(0);
      expect(rig.requests).toEqual([]);
      expect(
        (yield* reviews.events(nativeJob.id)).filter(
          (event) => event.type === "model.request-reserved",
        ),
      ).toEqual([]);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect("persisted task overrides still cannot select a route outside the saved profile", () => {
  const rig = fixture();
  return Effect.gen(function* () {
    const { reviews } = yield* seed;
    const resolver = yield* Resolver.ReviewRunnerResolver;
    const forged = { ...taskFor(job), route: { ...route, model: "request-override" } };
    yield* registerTask(reviews, forged);
    expect(
      (yield* Effect.flip(
        resolver
          .run(forged, tools, new AbortController().signal, legacyInputFor(reviews))
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
      )).code,
    ).toBe("PROFILE_UNAVAILABLE");
    expect(rig.requests).toEqual([]);
    expect(rig.credentialAcquisitions()).toBe(0);
  }).pipe(Effect.provide(rig.layer));
});

const messagesConnection = Schema.decodeUnknownSync(Configuration.ConnectionConfiguration)({
  id: "messages-old",
  identity: "messages-old",
  label: "Messages old",
  kind: "anthropic-messages",
  endpoint: "https://api.example.invalid/v1/messages",
});
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const finding = Schema.decodeUnknownSync(C.Candidate)({
  id: "registered-finding",
  type: "production_defect",
  claim: "registered",
  conditions: "fixture",
  expected: "fixture",
  path: "app.ts",
  line: 1,
  requirementIds: [],
  sourceArtifactIds: [],
});

it.effect(
  "one retained Messages connection serves all four roles with its original identity and credential",
  () => {
    const outputs: C.JsonObject[] = [
      artifact,
      {
        role: "investigation",
        findingId: finding.id,
        requirementIds: [],
        sourceArtifactIds: [],
        checkRequests: [],
        assumptions: [],
        conflicts: [],
      },
      { role: "challenge", findingId: finding.id, objections: [] },
      { role: "reporting", narrative: "registered", findingIds: [finding.id], observationIds: [] },
    ];
    const rig = fixture(outputs);
    return Effect.gen(function* () {
      const { configuration, reviews } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      yield* configuration.putConnection(messagesConnection);
      rig.keys.set(messagesConnection.id, "original-messages-key");
      const assignment = {
        ...route,
        connectionId: messagesConnection.id,
        model: "exact-owner-messages",
      };
      const saved = {
        ...profile,
        version: 2,
        routes: {
          discovery: assignment,
          investigation: assignment,
          challenge: assignment,
          reporting: assignment,
        },
      };
      yield* configuration.appendProfile({ profile: saved, executionId: execution.id }, 1);
      const producing = {
        ...job,
        id: C.ReviewId.make("all-messages-job"),
        input: { ...job.input, profileVersion: 2 },
        profile: saved,
      };
      yield* reviews.accept(producing, "owner", "all-messages", "digest");
      yield* reviews.putCandidate(producing.id, finding);
      yield* configuration.retireConnection(messagesConnection.id);
      expect(yield* resolver.resolveConnection(messagesConnection.id)).toEqual({
        kind: "anthropic-messages",
        id: messagesConnection.id,
        identity: "messages-old",
        endpoint: "https://api.example.invalid/v1/messages",
      });
      expect((yield* resolver.resolveProfile(profile.id, 2)).routes).toEqual(saved.routes);
      const future = yield* Effect.result(
        Effect.gen(function* () {
          return yield* (yield* Engine.Profiles).resolve(saved.id, 2);
        }).pipe(Effect.provide(Resolver.profilesLayer)),
      );
      expect(future._tag).toBe("Failure");
      for (const [index, role] of (
        ["discovery", "investigation", "challenge", "reporting"] as const
      ).entries()) {
        const task = decodeTask({
          ...taskFor(producing),
          id: `messages-${role}`,
          role,
          route: saved.routes[role],
        });
        yield* reviews.putTask(task);
        yield* Tools.bindTaskFocus(
          reviews,
          task,
          ["investigation", "challenge"].includes(role) ? [finding.id] : [],
        );
        const result = yield* resolver
          .run(task, tools, new AbortController().signal, legacyInputFor(reviews))
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews)));
        expect(result).toMatchObject({
          status: "completed",
          artifact: outputs[index],
          actualConnectionId: messagesConnection.id,
          actualModel: "reported-messages-model",
        });
      }
      expect(rig.messagesRequests.map((request) => [request.key, request.body.model])).toEqual(
        Array.from({ length: 4 }, () => ["original-messages-key", "exact-owner-messages"]),
      );
      expect(rig.requests).toHaveLength(0);
      expect(rig.nativeProcesses()).toBe(0);
    }).pipe(Effect.provide(rig.layer));
  },
);

it.effect(
  "mixed saved routes and configured fallback retain exact protocol and aggregate exhaustion",
  () => {
    const rig = fixture([artifact]);
    return Effect.gen(function* () {
      const { configuration, reviews } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      yield* configuration.putConnection(messagesConnection);
      rig.keys.set(messagesConnection.id, "messages-key");
      const selected = {
        ...route,
        connectionId: messagesConnection.id,
        model: "messages-owner",
        fallback: { connectionId: connection.id, model: "responses-fallback-owner", options: {} },
      };
      const saved = { ...profile, version: 2, routes: { ...profile.routes, discovery: selected } };
      yield* configuration.appendProfile({ profile: saved, executionId: execution.id }, 1);
      const producing = {
        ...job,
        id: C.ReviewId.make("mixed-protocol-job"),
        input: { ...job.input, profileVersion: 2 },
        profile: saved,
      };
      yield* reviews.accept(producing, "owner", "mixed-protocol", "digest");
      const task = decodeTask({ ...taskFor(producing), route: selected });
      yield* registerTask(reviews, task);
      const run = (task: C.RoleTask) =>
        resolver
          .run(task, tools, new AbortController().signal, legacyInputFor(reviews))
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews)));
      expect((yield* run(task)).actualConnectionId).toBe(messagesConnection.id);
      const fallback = decodeTask({
        ...task,
        id: "configured-fallback",
        route: { ...selected.fallback, fallback: null },
      });
      yield* registerTask(reviews, fallback);
      expect((yield* run(fallback)).actualConnectionId).toBe(connection.id);
      expect(rig.requests[0]!.body.model).toBe("responses-fallback-owner");
      expect(rig.messagesRequests[0]!.body.model).toBe("messages-owner");
      for (let i = 0; i < 4; i++) yield* reviews.reserveRequest(task, "responses-request");
      const exhausted = decodeTask({ ...fallback, id: "exhausted-fallback" });
      yield* registerTask(reviews, exhausted);
      expect((yield* Effect.flip(run(exhausted))).code).toBe("REQUEST_LIMIT");
      expect(rig.requests).toHaveLength(1);
      expect(rig.messagesRequests).toHaveLength(1);
      const substituted = decodeTask({
        ...task,
        id: "substituted",
        route: { ...task.route, model: "different" },
      });
      yield* registerTask(reviews, substituted);
      expect((yield* Effect.flip(run(substituted))).code).toBe("PROFILE_UNAVAILABLE");
      expect(rig.nativeProcesses()).toBe(0);
    }).pipe(Effect.provide(rig.layer));
  },
);

const chatConnection = Schema.decodeUnknownSync(Configuration.ChatConnectionConfiguration)({
  id: "chat-old",
  identity: "chat-old",
  label: "Chat old",
  kind: "chat-completions",
  dialect: "openai-strict",
  endpoint: "https://api.example.invalid/v1/chat/completions",
});
it.effect(
  "one retained strict Chat connection serves all four roles with its original identity and credential",
  () => {
    const outputs: C.JsonObject[] = [
      artifact,
      {
        role: "investigation",
        findingId: finding.id,
        requirementIds: [],
        sourceArtifactIds: [],
        checkRequests: [],
        assumptions: [],
        conflicts: [],
        impactAssessment: null,
      },
      { role: "challenge", findingId: finding.id, semanticAssessment: null, objections: [] },
      { role: "reporting", narrative: "registered", findingIds: [finding.id], observationIds: [] },
    ];
    const rig = fixture([], outputs);
    return Effect.gen(function* () {
      const { configuration, reviews } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      yield* configuration.putConnection(chatConnection);
      rig.keys.set(chatConnection.id, "original-chat-key");
      const assignment = {
        ...route,
        connectionId: chatConnection.id,
        model: "exact-owner-chat",
      };
      const saved = {
        ...profile,
        version: 2,
        routes: {
          discovery: assignment,
          investigation: assignment,
          challenge: assignment,
          reporting: assignment,
        },
      };
      yield* configuration.appendProfile({ profile: saved, executionId: execution.id }, 1);
      const producing = {
        ...job,
        id: C.ReviewId.make("all-chat-job"),
        input: { ...job.input, profileVersion: 2 },
        profile: saved,
      };
      yield* reviews.accept(producing, "owner", "all-chat", "digest");
      yield* reviews.putCandidate(producing.id, finding);
      yield* configuration.retireConnection(chatConnection.id);
      expect(yield* resolver.resolveConnection(chatConnection.id)).toEqual({
        kind: "chat-completions",
        dialect: "openai-strict",
        id: chatConnection.id,
        identity: "chat-old",
        endpoint: "https://api.example.invalid/v1/chat/completions",
      });
      expect((yield* resolver.resolveProfile(profile.id, 2)).routes).toEqual(saved.routes);
      const future = yield* Effect.result(
        Effect.gen(function* () {
          return yield* (yield* Engine.Profiles).resolve(saved.id, 2);
        }).pipe(Effect.provide(Resolver.profilesLayer)),
      );
      expect(future._tag).toBe("Failure");
      for (const [index, role] of (
        ["discovery", "investigation", "challenge", "reporting"] as const
      ).entries()) {
        const task = decodeTask({
          ...taskFor(producing),
          id: `chat-${role}`,
          role,
          route: saved.routes[role],
        });
        yield* reviews.putTask(task);
        yield* Tools.bindTaskFocus(
          reviews,
          task,
          ["investigation", "challenge"].includes(role) ? [finding.id] : [],
        );
        const result = yield* resolver
          .run(task, tools, new AbortController().signal, legacyInputFor(reviews))
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews)));
        expect(result).toMatchObject({
          status: "completed",
          artifact: outputs[index],
          actualConnectionId: chatConnection.id,
          actualModel: "reported-chat-model",
        });
      }
      expect(rig.chatRequests.map((request) => [request.key, request.body.model])).toEqual(
        Array.from({ length: 4 }, () => ["original-chat-key", "exact-owner-chat"]),
      );
      expect(rig.requests).toHaveLength(0);
      expect(rig.nativeProcesses()).toBe(0);
    }).pipe(Effect.provide(rig.layer));
  },
);

it.effect.each(["openai-strict", "openrouter-strict-v1"] as const)(
  "mixed %s Chat, Messages and Responses routes share real reservations including a configured fallback",
  (dialect) => {
    const selectedChat =
      dialect === "openrouter-strict-v1"
        ? {
            ...chatConnection,
            dialect,
            endpoint: "https://openrouter.ai/api/v1/chat/completions" as const,
            routing: { selection: "only" as const, providerSlug: "Provider/region-1" },
          }
        : chatConnection;
    const investigation = {
      role: "investigation",
      findingId: finding.id,
      requirementIds: [],
      sourceArtifactIds: [],
      checkRequests: [],
      assumptions: [],
      conflicts: [],
    };
    const rig = fixture([investigation], [artifact]);
    return Effect.gen(function* () {
      const { configuration, reviews } = yield* seed;
      const resolver = yield* Resolver.ReviewRunnerResolver;
      yield* configuration.putConnection(selectedChat);
      yield* configuration.putConnection(messagesConnection);
      rig.keys.set(chatConnection.id, "chat-selected-key");
      rig.keys.set(messagesConnection.id, "messages-selected-key");
      const selected = {
        ...route,
        connectionId: chatConnection.id,
        model: dialect === "openrouter-strict-v1" ? "vendor/exact-chat" : "exact-chat",
        fallback: { connectionId: connection.id, model: "responses-fallback", options: {} },
      };
      const messageRoute = {
        ...route,
        connectionId: messagesConnection.id,
        model: "exact-messages",
      };
      const saved = {
        ...profile,
        version: 2,
        routes: {
          discovery: selected,
          investigation: messageRoute,
          challenge: selected,
          reporting: route,
        },
      };
      yield* configuration.appendProfile({ profile: saved, executionId: execution.id }, 1);
      const producing = {
        ...job,
        id: C.ReviewId.make("mixed-three-protocols"),
        input: { ...job.input, profileVersion: 2 },
        profile: saved,
      };
      yield* reviews.accept(producing, "owner", "mixed-three", "digest");
      yield* reviews.putCandidate(producing.id, finding);
      const initial = decodeTask({ ...taskFor(producing), route: selected });
      yield* registerTask(reviews, initial);
      const run = (task: C.RoleTask) =>
        resolver
          .run(task, tools, new AbortController().signal, legacyInputFor(reviews))
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews)));
      expect((yield* run(initial)).actualConnectionId).toBe(chatConnection.id);
      const fallback = decodeTask({
        ...initial,
        id: "chat-configured-fallback",
        route: { ...selected.fallback, fallback: null },
      });
      yield* registerTask(reviews, fallback);
      expect((yield* run(fallback)).actualConnectionId).toBe(connection.id);
      const specialist = decodeTask({
        ...initial,
        id: "messages-specialist",
        role: "investigation",
        route: messageRoute,
      });
      yield* reviews.putTask(specialist);
      yield* Tools.bindTaskFocus(reviews, specialist, [finding.id]);
      expect((yield* run(specialist)).actualConnectionId).toBe(messagesConnection.id);
      expect([
        rig.chatRequests[0]!.key,
        rig.messagesRequests[0]!.key,
        rig.requests[0]!.key,
      ]).toEqual(["chat-selected-key", "messages-selected-key", "fixture-key"]);
      for (let i = 0; i < 3; i++) yield* reviews.reserveRequest(initial, "native-dispatch");
      const exhausted = decodeTask({ ...fallback, id: "mixed-exhausted" });
      yield* registerTask(reviews, exhausted);
      expect((yield* Effect.flip(run(exhausted))).code).toBe("REQUEST_LIMIT");
      expect([
        rig.chatRequests.length,
        rig.messagesRequests.length,
        rig.requests.length,
        rig.nativeProcesses(),
      ]).toEqual([1, 1, 1, 0]);
      expect(
        (yield* reviews.events(producing.id))
          .filter((event) => event.type === "model.request-reserved")
          .map((event) => event.payload.kind),
      ).toEqual([
        "chat-completions-request",
        "responses-request",
        "messages-request",
        "native-dispatch",
        "native-dispatch",
        "native-dispatch",
      ]);
    }).pipe(Effect.provide(rig.layer));
  },
);

// Synthetic, in-process transport doubles only: this proves composition and persistence ordering
// through the real resolver, store and sink. It is not runtime compatibility evidence.
const decodeNativePrivate = Schema.decodeUnknownSync(Reviews.NativePrivateFacts);
const trustedDigest = "b".repeat(64);
const trustedModel = route.model;
const trustedDescriptor: Spec.NativeRuntimeDescriptor = {
  id: Schema.decodeUnknownSync(C.NativeSafeIdentifier)("descriptor-1"),
  evidenceId: Schema.decodeUnknownSync(C.NativeSafeIdentifier)("evidence-1"),
  platform: "darwin",
  arch: "arm64",
  artifact: { form: "native", dependencyForm: "none", sha256: [trustedDigest] },
  runtimeVersion: Schema.decodeUnknownSync(C.NativeRuntimeVersion)("2.1.295"),
  protocolRevision: "fixture-1",
  inventoryContract: "review-four-operational-v1",
  launchBuilderVersion: "review-native-trusted-host-launch-v1",
  models: [
    {
      requested: trustedModel,
      observed: [Schema.decodeUnknownSync(C.NativeSafeIdentifier)("reported-model")],
    },
  ],
  roles: ["discovery", "investigation", "challenge", "reporting"],
  inertEvents: ["system/status"],
};
interface HeldTransport {
  allocations: number;
  handler?: Native.NativeRequestHandler;
  stdout?: Queue.Queue<Uint8Array, Cause.Done>;
  readonly spawned: Deferred.Deferred<void>;
  readonly stopped: Deferred.Deferred<void>;
}
const syntheticIO = (held: HeldTransport): Native.NativeProcessIO => ({
  platform: "darwin",
  arch: "arm64",
  measureExecutable: () =>
    Effect.succeed({
      sha256: trustedDigest,
      form: "native" as const,
      facts: decodeNativePrivate({
        schemaVersion: 1,
        configuredExecutable: "/fixture/claude",
        resolvedExecutable: "/fixture/resolved/claude",
        device: "1",
        inode: "2",
        sizeBytes: 3,
        mtimeMs: 4,
      }),
    }),
  allocate: (onRequest) =>
    Effect.gen(function* () {
      held.allocations++;
      held.handler = onRequest;
      // Capacity one: an offer completes only after the reader took the previous frame.
      const stdout = yield* Queue.bounded<Uint8Array, Cause.Done>(1);
      held.stdout = stdout;
      const stderr = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exit = yield* Deferred.make<{ exitCode: number | null; signal: string | null }>();
      return {
        resources: {
          directory: "/owned-canary",
          cwd: "/owned-canary/work",
          settingsPath: "/owned-canary/settings.json",
          mcpPath: "/owned-canary/mcp.json",
          endpoint: "http://127.0.0.1:41999/mcp",
          token: "tokencanary0123456789abcdef",
        },
        start: (_plan, beforeSpawn) =>
          beforeSpawn.pipe(
            Effect.andThen(Deferred.succeed(held.spawned, undefined)),
            Effect.asVoid,
          ),
        writeInput: () => Effect.void,
        stdout: Stream.fromQueue(stdout),
        stderr: Stream.fromQueue(stderr),
        awaitChildExit: Deferred.await(exit),
        closeInput: Effect.void,
        killCapturedChild: Deferred.succeed(exit, { exitCode: null, signal: "SIGKILL" }).pipe(
          Effect.asVoid,
        ),
        closeEndpoint: Effect.void,
        closeStreams: Queue.end(stdout).pipe(Effect.andThen(Queue.end(stderr)), Effect.asVoid),
        removeOwnedDirectory: Effect.void,
      };
    }),
});
const trustedConnectionBody = {
  id: "trusted-native",
  identity: "trusted-native",
  label: "Native",
  kind: "claude-native",
  nativeContract: "native-trusted-host-v1",
  inventoryContract: "review-four-operational-v1",
  launchBuilderVersion: "review-native-trusted-host-launch-v1",
  providerInstanceId: "claude-work",
  providerBindingIdentity: "binding-1",
  executable: "/fixture/claude",
  executableDigest: trustedDigest,
  expectedRuntimeVersion: "2.1.295",
  osHome: "/fixture/os-home",
  configDir: "/fixture/config-dir",
};
/** A registered trusted route with a running attempt, as the engine leaves it before dispatch. */
const seedTrusted = (rig: ReturnType<typeof fixture>, withAttempt = true) =>
  Effect.gen(function* () {
    const { configuration, reviews } = yield* seed;
    const trusted = decodeTrustedNative(trustedConnectionBody);
    yield* configuration.putConnection(trusted);
    const trustedProfile = {
      ...profile,
      version: 2,
      routes: {
        ...profile.routes,
        discovery: {
          ...route,
          connectionId: trusted.id,
          nativeContract: "native-trusted-host-v1" as const,
        },
      },
    };
    yield* configuration.appendProfile({ profile: trustedProfile, executionId: execution.id }, 1);
    const trustedJob = {
      ...job,
      id: C.ReviewId.make("trusted-job"),
      input: {
        ...job.input,
        profileVersion: 2,
        nativeContractIntent: "native-trusted-host-v1" as const,
      },
      profile: trustedProfile,
    };
    yield* reviews.accept(trustedJob, "session", "trusted-key", "trusted-digest");
    const task = taskFor(trustedJob, "trusted-task");
    yield* registerTask(reviews, task);
    if (withAttempt)
      yield* reviews.putAttempt({
        id: `model-attempt-${task.id}`,
        taskId: task.id,
        state: "running",
        requestDigest: Result.digest(Result.canonicalJson(task)),
        remoteStop: "unknown",
      });
    rig.nativeBindings.set(trusted.id, trusted);
    return { reviews, trusted, trustedJob, task };
  });
const initializeRequest = (token: string, body: unknown) => ({
  method: "POST",
  path: "/mcp",
  origin: undefined,
  authorization: `Bearer ${token}`,
  body: Stream.fromIterable([new TextEncoder().encode(JSON.stringify(body))]),
});
const frame = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) + "\n");

it.effect(
  "trusted native route runs the sealed transport and persists ordered facts before any source grant",
  () => {
    const held: HeldTransport = {
      allocations: 0,
      spawned: Deferred.makeUnsafe<void>(),
      stopped: Deferred.makeUnsafe<void>(),
    };
    const rig = fixture(
      [],
      [],
      true,
      Native.makeTrustedRun(syntheticIO(held), [trustedDescriptor]),
    );
    const token = "tokencanary0123456789abcdef";
    return Effect.gen(function* () {
      const { reviews, trustedJob, task } = yield* seedTrusted(rig);
      const resolver = yield* Resolver.ReviewRunnerResolver;
      const retained: string[] = [];
      const owned: Runner.OwnedResourceSink = {
        retainUntil: (taskId, whenStopped) =>
          Effect.gen(function* () {
            retained.push(taskId);
            yield* Effect.forkDetach(
              whenStopped.pipe(Effect.andThen(Deferred.succeed(held.stopped, undefined))),
            );
          }),
      };
      const sourceReads: number[] = [];
      const grantingTools: Runner.ReviewToolPorts = {
        invoke: () =>
          reviews
            .appendNext(trustedJob.id, {
              type: "task.source-granted",
              handler: "information",
              at: new Date().toISOString(),
              payload: { taskId: task.id, artifactId: "source" },
            })
            .pipe(
              Effect.map((event) => {
                sourceReads.push(event.sequence);
                return { ok: true };
              }),
            ),
      };
      const fiber = yield* Effect.forkChild(
        resolver
          .run(task, grantingTools, new AbortController().signal, PreparationRig.legacyInput, owned)
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
      );
      // The real resolver must reach the captured spawn; an early end is a failed assertion.
      const reached = yield* Effect.raceFirst(
        Deferred.await(held.spawned).pipe(Effect.as("spawned" as const)),
        Fiber.await(fiber).pipe(Effect.as("ended" as const)),
      );
      expect(reached).toBe("spawned");
      const call = (body: unknown) => held.handler!(initializeRequest(token, body));
      expect(
        (yield* call({
          jsonrpc: "2.0",
          id: "i",
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        })).status,
      ).toBe(200);
      const toolCall = {
        jsonrpc: "2.0",
        id: "read",
        method: "tools/call",
        params: { name: "snapshot_read", arguments: { snapshot: "task", path: "app.ts" } },
      };
      // Sealed: initialization has not been delivered, so no operational call is admitted.
      expect((yield* call(toolCall)).status).toBe(403);
      expect(sourceReads).toEqual([]);
      const stdout = held.stdout!;
      yield* Queue.offer(
        stdout,
        frame({
          type: "system",
          subtype: "init",
          claude_code_version: "2.1.295",
          cwd: "/owned-canary/work",
          tools: Spec.operationalTools,
          model: "reported-model",
          permissionMode: "dontAsk",
          mcp_servers: [{ name: "review", status: "connected", source: "dynamic" }],
          skills: [],
          slash_commands: [],
          plugins: [],
          agents: [],
        }),
      );
      // Two inert frames: the second offer returns once the reader finished the initialization frame.
      yield* Queue.offer(stdout, frame({ type: "system", subtype: "status" }));
      yield* Queue.offer(stdout, frame({ type: "system", subtype: "status" }));
      expect((yield* call(toolCall)).status).toBe(200);
      yield* Queue.offer(
        stdout,
        frame({
          type: "result",
          subtype: "success",
          is_error: false,
          result: JSON.stringify(artifact),
          usage: { input_tokens: 5, output_tokens: 2 },
        }),
      );
      const result = yield* Fiber.join(fiber);
      yield* Deferred.await(held.stopped);

      expect(result).toMatchObject({
        status: "completed",
        artifact,
        actualConnectionId: "trusted-native",
        actualModel: "reported-model",
        remoteStop: "unknown",
        native: { terminal: "normal", localStop: "confirmed-owned-resources", spawn: "attempted" },
      });
      expect(retained).toEqual(["trusted-task"]);
      expect(rig.nativeProcesses()).toBe(0);
      expect(rig.credentialAcquisitions()).toBe(0);
      expect(rig.nativePolicies()).toBe(0);
      const events = yield* reviews.events(trustedJob.id);
      const reservation = events.find((event) => event.type === "model.request-reserved")!;
      expect(reservation.payload).toMatchObject({
        taskId: "trusted-task",
        kind: "native-dispatch",
      });
      const progress = events.filter((event) => event.type === "native.progress");
      expect(progress.map((event) => event.payload.phase)).toEqual([
        "prepared",
        "spawn-attempted",
        "initialized",
        "terminal",
        "disposed",
      ]);
      expect(reservation.sequence).toBeLessThan(progress[0]!.sequence);
      expect(progress[1]!.payload.progress).toMatchObject({
        reservationSequence: reservation.sequence,
      });
      // Initialization is durable before the first source grant is possible.
      expect(progress[2]!.sequence).toBeLessThan(sourceReads[0]!);
      const attempt = (yield* reviews.listAttempts(trustedJob.id))[0]!;
      expect(attempt.native).toEqual(result.native);
      expect(attempt.nativePrivate?.resolvedExecutable).toBe("/fixture/resolved/claude");
      const exported = JSON.stringify([events, result]);
      for (const canary of [
        "/fixture/claude",
        "/fixture/resolved",
        "/owned-canary",
        token,
        "41999",
      ])
        expect(exported).not.toContain(canary);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect(
  "trusted native route without an ownership sink, running attempt or reviewed descriptor refuses before reservation and allocation",
  () => {
    const held: HeldTransport = {
      allocations: 0,
      spawned: Deferred.makeUnsafe<void>(),
      stopped: Deferred.makeUnsafe<void>(),
    };
    const rig = fixture(
      [],
      [],
      true,
      Native.makeTrustedRun(syntheticIO(held), [trustedDescriptor]),
    );
    const production = fixture(
      [],
      [],
      true,
      Native.makeTrustedRun(syntheticIO(held), Spec.supportedRuntimeDescriptors),
    );
    const sink: Runner.OwnedResourceSink = { retainUntil: () => Effect.void };
    return Effect.gen(function* () {
      const { reviews, trustedJob, task } = yield* seedTrusted(rig);
      const resolver = yield* Resolver.ReviewRunnerResolver;
      const run = (owned?: Runner.OwnedResourceSink) =>
        resolver
          .run(task, tools, new AbortController().signal, PreparationRig.legacyInput, owned)
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews)));
      expect((yield* Effect.flip(run())).code).toBe("NATIVE_UNAVAILABLE");
      yield* reviews.putAttempt({
        id: `model-attempt-${task.id}`,
        taskId: task.id,
        state: "failed",
        requestDigest: Result.digest(Result.canonicalJson(task)),
        remoteStop: "confirmed",
      });
      expect((yield* Effect.flip(run(sink))).code).toBe("TASK_DENIED");
      const events = yield* reviews.events(trustedJob.id);
      expect(events.filter((event) => event.type === "model.request-reserved")).toEqual([]);
      expect(held.allocations).toBe(0);
    }).pipe(
      Effect.provide(rig.layer),
      Effect.andThen(
        Effect.gen(function* () {
          const { reviews, trustedJob, task } = yield* seedTrusted(production);
          const resolver = yield* Resolver.ReviewRunnerResolver;
          const failure = yield* Effect.flip(
            resolver
              .run(task, tools, new AbortController().signal, PreparationRig.legacyInput, sink)
              .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
          );
          // The production list is empty: unavailable before reservation, preparation or allocation.
          expect(failure.code).toBe("NATIVE_UNAVAILABLE");
          expect(
            (yield* reviews.events(trustedJob.id)).filter(
              (event) =>
                event.type === "model.request-reserved" || event.type === "native.progress",
            ),
          ).toEqual([]);
          expect(held.allocations).toBe(0);
        }).pipe(Effect.provide(production.layer)),
      ),
    );
  },
);

it.effect.each(["exact", "legacy", "noncanonical-mismatch", "ambiguous"] as const)(
  "original capability binding %s is checked before credentials reservation and selected runtime",
  (kind) => {
    const rig = fixture();
    return Effect.gen(function* () {
      const { reviews } = yield* seed;
      const task = taskFor(job);
      yield* registerTask(reviews, task);
      const attempt: Reviews.StoredAttempt = {
        id: "retained-noncanonical-attempt",
        taskId: task.id,
        state: "planned",
        remoteStop: "confirmed",
        requestDigest: Result.digest(Result.canonicalJson(task)),
      };
      yield* reviews.putAttempt(attempt);
      if (kind !== "legacy") {
        const key = yield* CapabilityKey.deriveKey(connection, task.route.model, task.role);
        const originalKey =
          kind === "noncanonical-mismatch"
            ? { ...key, adapterVersion: "private-older-adapter-canary" }
            : key;
        const binding = {
          attemptId: attempt.id,
          taskId: task.id,
          reviewId: job.id,
          requestDigest: attempt.requestDigest,
          key: originalKey,
          keyDigest: CapabilityKey.keyDigest(originalKey),
          recordedAt: "2026-10-18T00:00:00.000Z",
          inspection: Projection.project(originalKey, CapabilityKey.declaration(connection), []),
        };
        const capabilities = yield* CapabilityStore.ReviewCapabilityStore;
        if (kind === "noncanonical-mismatch") {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO review_attempt_capabilities VALUES (${binding.attemptId}, ${binding.taskId}, ${binding.reviewId}, ${binding.keyDigest}, ${Result.canonicalJson(binding)})`;
        } else yield* capabilities.bindAttempt(binding);
        if (kind === "ambiguous")
          yield* reviews.putAttempt({ ...attempt, id: "second-retained-attempt" });
      }
      const resolver = yield* Resolver.ReviewRunnerResolver;
      const result = yield* resolver
        .run(task, tools, new AbortController().signal, legacyInputFor(reviews))
        .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews)), Effect.result);
      if (kind === "noncanonical-mismatch" || kind === "ambiguous") {
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.code).toBe("CAPABILITY_BINDING_MISMATCH");
          expect(JSON.stringify(result.failure)).not.toContain("private-older-adapter-canary");
        }
        expect(rig.credentialAcquisitions()).toBe(0);
        expect(rig.requests).toEqual([]);
        expect(rig.nativeProcesses()).toBe(0);
        expect(rig.nativePolicies()).toBe(0);
        expect(
          (yield* reviews.events(job.id)).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toEqual([]);
      } else {
        expect(result._tag).toBe("Success");
        expect(rig.requests).toHaveLength(1);
        expect(rig.credentialAcquisitions()).toBe(1);
        expect(
          (yield* reviews.events(job.id)).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toHaveLength(1);
      }
    }).pipe(Effect.provide(rig.layer));
  },
);

const seedPrepared = Effect.fnUntraced(function* (
  mode: "host" | "managed" = "host",
  containers = false,
  sourceText = "export const source = true;",
) {
  const { configuration, reviews } = yield* seed;
  const producing = decodePreparedExecution({
    ...PreparationRig.execution,
    id: "prepared-selection",
    runtime: containers ? runtime : null,
    secretPreparation:
      mode === "host"
        ? PreparationRig.execution.secretPreparation
        : {
            mode: "managed-container-v1",
            diagnosticExecutionId: "synthetic-managed-execution",
            rulesId: "synthetic-rules",
            modelInputPolicy: "closed-model-text-v1",
          },
  });
  yield* configuration.putExecution(producing);
  const preparedProfile = { ...profile, version: 2 };
  yield* configuration.appendProfile({ profile: preparedProfile, executionId: producing.id }, 1);
  const snapshotId = C.SnapshotId.make("prepared-selection-snapshot");
  const text = sourceText;
  yield* reviews.putSnapshot(
    decodePreparedSnapshot({
      id: snapshotId,
      repositoryId: "repo",
      root: "/fixture",
      baseCommit: "base",
      headCommit: "head",
      files: [{ path: "app.ts", digest: Result.digest(text), mode: 33188, kind: "file" }],
      requirementsDigest: "requirements",
      configDigest: "configuration",
    }),
  );
  const selectedJob = {
    ...job,
    id: C.ReviewId.make("prepared-selection-job"),
    profile: preparedProfile,
    input: { ...job.input, profileVersion: 2 },
    snapshotId,
    baseSnapshotId: snapshotId,
  };
  yield* reviews.accept(selectedJob, "session", "prepared-selection-key", "digest");
  return { configuration, reviews, producing, job: selectedJob, text };
});
it.effect(
  "prepared_direct_resolver_dispatches_only_after_real_body_record_with_no_container",
  () => {
    const rig = fixture([], [], true, undefined, true);
    return Effect.gen(function* () {
      const seeded = yield* seedPrepared();
      const resolver = yield* Resolver.ReviewRunnerResolver;
      const selected = yield* resolver.select(seeded.job, null);
      const task = taskFor(seeded.job);
      yield* registerTask(seeded.reviews, task);
      yield* seeded.reviews.updateJob(seeded.job.id, { state: "running" });
      yield* seeded.reviews.putAttempt({
        id: "task4-resolver-attempt",
        taskId: task.id,
        state: "running",
        requestDigest: Result.digest(Result.canonicalJson(task)),
        remoteStop: "unknown",
      });
      for (const event of [
        {
          type: "execution.selected",
          handler: "information" as const,
          intentId: "execution-selection",
          payload: { identity: seeded.producing.id },
        },
        {
          type: "review.start",
          handler: "dispatch" as const,
          intentId: "review-pipeline",
          payload: { operation: "review.pipeline", executionIdentity: seeded.producing.id },
        },
        {
          type: "task.dispatch",
          handler: "dispatch" as const,
          intentId: `task:${task.id}`,
          payload: {
            taskId: task.id,
            role: task.role,
            attemptId: "task4-resolver-attempt",
            deadline: Date.now() + 60000,
          },
        },
      ])
        yield* seeded.reviews.appendNext(seeded.job.id, { ...event, at: new Date().toISOString() });
      const deadline = Number(
        (yield* seeded.reviews.events(seeded.job.id)).find(
          (event) => event.type === "task.dispatch",
        )!.payload.deadline,
      );
      const accepted = (yield* seeded.reviews.events(seeded.job.id)).find(
        (event) => event.type === "review.accepted",
      )!;
      const jobDeadline = Date.parse(accepted.at) + Reviews.effectiveLimits(seeded.job).jobMs;
      const source: Source.SourceAccess["Service"] = {
        read: (snapshotId, path) =>
          Effect.gen(function* () {
            const content = { path, text: seeded.text };
            const value = {
              id: C.ArtifactId.make("task4-resolver-source"),
              reviewId: null,
              snapshotId,
              kind: "source",
              content,
              digest: Result.digest(JSON.stringify(content)),
            };
            yield* seeded.reviews.putArtifact(value);
            return value;
          }),
        search: () => Effect.die("No search requested"),
      };
      const input = yield* Input.ModelInput.pipe(
        Effect.provide(
          Input.layer(task, {
            taskId: task.id,
            window: {
              taskId: task.id,
              taskDeadline: deadline,
              jobDeadline,
              preparationDeadline: deadline - 50000,
            },
            signal: new AbortController().signal,
            inputOwned: { retainUntil: () => Effect.void },
          }),
        ),
        Effect.provideService(Source.SourceAccess, source),
        Effect.provideService(SecretPreparation.SecretPreparation, selected.secretPreparation),
      );
      const result = yield* resolver
        .run(task, tools, new AbortController().signal, input)
        .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(seeded.reviews)));
      expect(result.status).toBe("completed");
      expect(rig.builds).toEqual([]);
      expect(rig.requests).toHaveLength(1);
      expect(rig.requests[0]?.serializedBody).toBe(JSON.stringify(rig.requests[0]?.body));
      expect(
        (yield* seeded.reviews.events(seeded.job.id)).filter(
          (event) => event.type === "secret-preparation.body-finalized",
        ),
      ).toHaveLength(1);
    }).pipe(Effect.provide(rig.layer));
  },
);
it.effect("container_null_host_selection_uses_source_and_no_container_lease", () => {
  const rig = fixture([], [], true, undefined, true);
  return Effect.gen(function* () {
    const seeded = yield* seedPrepared();
    const resolver = yield* Resolver.ReviewRunnerResolver;
    const selected = yield* resolver.select(seeded.job, null);
    expect(rig.builds).toEqual([]);
    const task = taskFor(seeded.job);
    yield* registerTask(seeded.reviews, task);
    yield* seeded.reviews.updateJob(seeded.job.id, { state: "running" });
    yield* seeded.reviews.putAttempt({
      id: "prepared-attempt",
      taskId: task.id,
      state: "running",
      requestDigest: Result.digest(Result.canonicalJson(task)),
      remoteStop: "unknown",
    });
    yield* seeded.reviews.appendNext(seeded.job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      intentId: `task:${task.id}`,
      at: new Date(0).toISOString(),
      payload: { taskId: task.id, role: task.role, attemptId: "prepared-attempt", deadline: 60000 },
    });
    const source: Source.SourceAccess["Service"] = {
      read: (snapshotId, path) =>
        Effect.gen(function* () {
          const content = { path, text: seeded.text };
          const artifact = {
            id: C.ArtifactId.make("prepared-selection-source"),
            reviewId: null,
            snapshotId,
            kind: "source",
            content,
            digest: Result.digest(JSON.stringify(content)),
          };
          yield* seeded.reviews.putArtifact(artifact);
          return artifact;
        }),
      search: () => Effect.die("No search requested"),
    };
    const input = yield* Input.ModelInput.pipe(
      Effect.provide(
        Input.layer(task, {
          taskId: task.id,
          window: {
            taskId: task.id,
            taskDeadline: 60000,
            jobDeadline: 90000,
            preparationDeadline: 10000,
          },
          signal: new AbortController().signal,
          inputOwned: { retainUntil: () => Effect.void },
        }),
      ),
      Effect.provideService(Source.SourceAccess, source),
      Effect.provideService(SecretPreparation.SecretPreparation, selected.secretPreparation),
    );
    yield* input.preflight(task);
    const view = yield* input.source(task, task.snapshotId, "app.ts");
    expect(JSON.stringify(view)).toContain(seeded.text);
    expect(rig.builds).toEqual([]);
    expect(rig.requests).toEqual([]);
    yield* selected.secretPreparation.close();
  }).pipe(Effect.provide(rig.layer));
});
it.effect("managed_selection_never_uses_host", () => {
  const rig = fixture([], [], true, undefined, true);
  return Effect.gen(function* () {
    const seeded = yield* seedPrepared("managed");
    const resolver = yield* Resolver.ReviewRunnerResolver;
    const selected = yield* resolver.select(seeded.job, null);
    expect(selected.secretPreparation.mode).toBe("closed-model-text-v1");
    expect((yield* selected.secretPreparation.summary()).mode).toBe("managed-container-v1");
    expect(rig.builds).toEqual([]);
    expect(rig.requests).toEqual([]);
    expect(rig.credentialAcquisitions()).toBe(0);
    yield* selected.secretPreparation.close();
  }).pipe(Effect.provide(rig.layer));
});
it.effect("review_scope_isolation_and_worker_reacquisition", () => {
  const rig = fixture([], [], true, undefined, true);
  return Effect.gen(function* () {
    const seeded = yield* seedPrepared("host", true);
    const resolver = yield* Resolver.ReviewRunnerResolver;
    const first = yield* resolver.select(seeded.job, null);
    const other = { ...seeded.job, id: C.ReviewId.make("prepared-selection-other") };
    yield* seeded.reviews.accept(other, "session", "prepared-selection-other-key", "digest");
    const second = yield* resolver.select(other, null);
    expect(second.secretPreparation).not.toBe(first.secretPreparation);
    expect(second.worker).toBe(first.worker);
    expect((yield* second.secretPreparation.summary()).observationIds).toEqual([]);
    yield* first.secretPreparation.close();
    const reopened = yield* resolver.select(seeded.job, first.identity);
    expect(reopened.secretPreparation).not.toBe(first.secretPreparation);
    expect(reopened.worker).toBe(first.worker);
    yield* first.secretPreparation.close();
    expect(yield* resolver.select(seeded.job, first.identity)).toBe(reopened);
    const changedInput = {
      ...seeded.job,
      input: { ...seeded.job.input, mode: "detailed" as const },
    };
    expect((yield* Effect.flip(resolver.select(changedInput, first.identity))).code).toBe(
      "EXECUTION_CONFIGURATION_UNAVAILABLE",
    );
    expect(yield* resolver.select(seeded.job, first.identity)).toBe(reopened);
    expect(rig.builds).toHaveLength(1);
    yield* reopened.secretPreparation.close();
    yield* second.secretPreparation.close();
  }).pipe(Effect.provide(rig.layer));
});

it.live("source_only_prepared_direct_flow_covers_f1_through_f5", () => {
  const key = "fixture-key";
  const scannerInputs: string[] = [];
  const bodies: string[] = [];
  const io: ScannerProcess.ScannerProcessIO["Service"] = {
    acquire: () =>
      Effect.succeed({
        writeInput: (bytes) =>
          Effect.sync(() => {
            scannerInputs.push(Buffer.from(bytes).toString("utf8"));
          }),
        closeInput: () => Effect.void,
        stdout: Stream.make(Buffer.from("[]")),
        stderr: Stream.empty,
        terminate: () => Effect.void,
        kill: () => Effect.void,
        closed: Effect.succeed({ exitCode: 0 }),
      }),
  };
  const rig = fixture(
    [],
    [],
    true,
    undefined,
    true,
    (request) =>
      Effect.sync(() => {
        bodies.push(request.serializedBody);
        return Stream.make(
          Buffer.from(
            `data: ${JSON.stringify({
              type: "response.completed",
              response: {
                id: `prepared-${bodies.length}`,
                status: "completed",
                model: "synthetic-model",
                output:
                  bodies.length === 1
                    ? [
                        {
                          type: "function_call",
                          id: "prepared-read",
                          call_id: "prepared-read",
                          name: "snapshot_read",
                          arguments: JSON.stringify({ snapshot: "task", path: "app.ts" }),
                          status: "completed",
                        },
                      ]
                    : [
                        {
                          type: "message",
                          id: "prepared-finish",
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
                        },
                      ],
              },
            })}\n\n`,
          ),
        );
      }),
    io,
  );
  return Effect.gen(function* () {
    const seeded = yield* seedPrepared("host", false, `export const source = "${key}";`);
    const resolver = yield* Resolver.ReviewRunnerResolver;
    const selected = yield* resolver.select(seeded.job, null);
    const inherited = {
      role: "reporting",
      narrative: `Inherited ${key}`,
      findingIds: [],
      observationIds: [],
    };
    const inheritedId = C.ArtifactId.make("prepared-inherited");
    yield* seeded.reviews.putArtifact({
      id: inheritedId,
      reviewId: seeded.job.id,
      snapshotId: seeded.job.snapshotId,
      kind: "role-artifact",
      content: inherited,
      digest: Result.digest(Result.canonicalJson(inherited)),
    });
    const task = decodeTask({
      ...taskFor(seeded.job),
      remaining: { ...seeded.job.profile.limits, modelRequests: 2 },
      contextArtifactIds: [inheritedId],
    });
    yield* registerTask(seeded.reviews, task);
    yield* seeded.reviews.updateJob(seeded.job.id, { state: "running" });
    yield* seeded.reviews.putAttempt({
      id: "prepared-composed-attempt",
      taskId: task.id,
      state: "running",
      requestDigest: Result.digest(Result.canonicalJson(task)),
      remoteStop: "unknown",
    });
    const now = Date.now();
    for (const event of [
      {
        type: "execution.selected",
        handler: "information" as const,
        intentId: "execution-selection",
        payload: { identity: seeded.producing.id },
      },
      {
        type: "review.start",
        handler: "dispatch" as const,
        intentId: "review-pipeline",
        payload: { operation: "review.pipeline", executionIdentity: seeded.producing.id },
      },
      {
        type: "task.dispatch",
        handler: "dispatch" as const,
        intentId: `task:${task.id}`,
        payload: {
          taskId: task.id,
          role: task.role,
          attemptId: "prepared-composed-attempt",
          deadline: now + 60000,
        },
      },
    ])
      yield* seeded.reviews.appendNext(seeded.job.id, {
        ...event,
        at: new Date(now).toISOString(),
      });
    const source: Source.SourceAccess["Service"] = {
      read: (snapshotId, path) =>
        Effect.gen(function* () {
          const content = { path, text: seeded.text };
          const value = {
            id: C.ArtifactId.make("prepared-composed-source"),
            reviewId: null,
            snapshotId,
            kind: "source",
            content,
            digest: Result.digest(JSON.stringify(content)),
          };
          yield* seeded.reviews.putArtifact(value);
          return value;
        }),
      search: (snapshotId, query) =>
        Effect.gen(function* () {
          const content = { query, matches: [{ path: "app.ts", line: 1, text: seeded.text }] };
          const value = {
            id: C.ArtifactId.make("prepared-composed-search"),
            reviewId: null,
            snapshotId,
            kind: "source",
            content,
            digest: Result.digest(JSON.stringify(content)),
          };
          yield* seeded.reviews.putArtifact(value);
          return value;
        }),
    };
    const controller = new AbortController();
    const input = yield* Input.ModelInput.pipe(
      Effect.provide(
        Input.layer(task, {
          taskId: task.id,
          window: {
            taskId: task.id,
            taskDeadline: now + 60000,
            jobDeadline:
              Date.parse((yield* seeded.reviews.events(seeded.job.id))[0]!.at) +
              Reviews.effectiveLimits(seeded.job).jobMs,
            preparationDeadline: now + 10000,
          },
          signal: controller.signal,
          inputOwned: { retainUntil: () => Effect.void },
        }),
      ),
      Effect.provideService(Source.SourceAccess, source),
      Effect.provideService(SecretPreparation.SecretPreparation, selected.secretPreparation),
    );
    const common = yield* Tools.ReviewTools.pipe(
      Effect.provide(Tools.layer),
      Effect.provideService(Input.ModelInput, input),
      Effect.provideService(Tools.CheckDispatch, {
        dispatch: () => Effect.die("Discovery cannot dispatch checks"),
      }),
    );
    const searched = yield* common.invoke(
      "snapshot.search",
      { snapshot: "task", query: "source" },
      task,
    );
    expect(JSON.stringify(searched)).not.toContain(key);
    const rejected = yield* selected.worker
      .run(
        {
          taskId: task.id,
          snapshotId: task.snapshotId,
          checkId: "unconfigured",
          sourceArtifactId: inheritedId,
          variantArtifactId: null,
          assertionRequirementIds: [],
          profile: "vitest",
          targetId: null,
        },
        profile.limits,
        controller.signal,
      )
      .pipe(Effect.flip);
    expect(rejected.code).toBe("EXECUTION_LIMIT");
    const result = yield* resolver
      .run(task, common, controller.signal, input)
      .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(seeded.reviews)));
    expect(result.status).toBe("completed");
    expect(bodies).toHaveLength(2);
    expect(scannerInputs.length).toBeGreaterThan(0);
    expect(scannerInputs.join("\n")).not.toContain(key);
    expect(bodies.join("\n")).not.toContain(key);
    expect(rig.builds).toEqual([]);
    expect(rig.nativeProcesses()).toBe(0);
    const events = yield* seeded.reviews.events(seeded.job.id);
    expect(events.filter((entry) => entry.type === "model.request-reserved")).toHaveLength(2);
    expect(
      events.filter((entry) => entry.type === "secret-preparation.body-finalized"),
    ).toHaveLength(2);
    const renderer = yield* Reports.ReportRenderer.pipe(
      Effect.provide(Reports.layer),
      Effect.provide(PreparationStore.layer),
    );
    const report = yield* renderer.render((yield* seeded.reviews.get(seeded.job.id))!, "json");
    const saved = {
      id: C.ArtifactId.make(`review-report-${seeded.job.id}`),
      reviewId: seeded.job.id,
      snapshotId: seeded.job.snapshotId,
      kind: "review-report",
      content: { format: "json", content: report.content },
      digest: Result.digest(Result.canonicalJson({ format: "json", content: report.content })),
    };
    yield* seeded.reviews.putArtifact(saved);
    const enriched = JSON.parse(
      (yield* renderer.renderPreparedView((yield* seeded.reviews.get(seeded.job.id))!, "json"))
        .content,
    );
    expect(enriched.sourceReportDigest).toBe(saved.digest);
    expect(enriched.report.capabilityAttempts).toEqual(
      JSON.parse(report.content).capabilityAttempts,
    );
    const expiredController = new AbortController();
    const expiredInput = yield* Input.ModelInput.pipe(
      Effect.provide(
        Input.layer(task, {
          taskId: task.id,
          window: {
            taskId: task.id,
            taskDeadline: Date.now() - 1,
            jobDeadline: now + 90000,
            preparationDeadline: now + 10000,
          },
          signal: expiredController.signal,
          inputOwned: { retainUntil: () => Effect.void },
        }),
      ),
      Effect.provideService(Source.SourceAccess, source),
      Effect.provideService(SecretPreparation.SecretPreparation, selected.secretPreparation),
    );
    expect(
      (yield* resolver
        .run(task, common, expiredController.signal, expiredInput)
        .pipe(
          Effect.provideService(Runner.RequestBudget, budgetFor(seeded.reviews)),
          Effect.result,
        ))._tag,
    ).toBe("Failure");
    expect(
      (yield* seeded.reviews.events(seeded.job.id)).filter(
        (entry) => entry.type === "model.request-reserved",
      ),
    ).toHaveLength(2);
    controller.abort();
    expect((yield* input.preflight(task).pipe(Effect.result))._tag).toBe("Failure");
    expect(bodies).toHaveLength(2);
    expect(yield* seeded.reviews.getArtifact(saved.id)).toEqual(saved);
    yield* selected.secretPreparation.close();
  }).pipe(Effect.provide(rig.layer), Effect.scoped);
});

it.effect("synthetic_preparation_cannot_promote_capability_or_native_support", () => {
  const rig = fixture([], [], true, undefined, true);
  return Effect.gen(function* () {
    const seeded = yield* seedPrepared();
    const key = yield* CapabilityKey.deriveKey(connection, route.model, "discovery");
    const capture = yield* CapabilityStore.ReviewCapabilityStore;
    const declaration = CapabilityKey.declaration(connection);
    yield* capture.appendEvidence({
      id: "synthetic-preparation-advisory",
      key,
      source: "synthetic",
      outcome: "passed",
      recordedAt: "2026-10-20T00:00:00.000Z",
      advertised: declaration.advertised,
      observed: declaration.advertised,
      limitations: [],
      evidenceArtifactIds: [],
    });
    const inspection = Projection.project(
      key,
      declaration,
      yield* capture.listForKey(CapabilityKey.keyDigest(key)),
    );
    expect(inspection.status).toBe("unverified");
    expect(inspection.observed).toEqual([]);
    expect(Spec.supportedRuntimeDescriptors).toEqual([]);
    expect(PreparationConfiguration.qualifiedHostInstallations).toEqual([]);
    expect(PreparationConfiguration.qualifiedRuleBundles).toEqual([]);
    expect(yield* seeded.reviews.listNativeCompatibility([native.id])).toEqual([]);
    expect(rig.nativeProcesses()).toBe(0);
    expect(rig.requests).toEqual([]);
  }).pipe(Effect.provide(rig.layer));
});

it.effect(
  "retained T3 selections remain unavailable before entering a direct or historical native runner",
  () => {
    const rig = fixture();
    return Effect.gen(function* () {
      yield* seed;
      const configuration = yield* Configuration.ReviewConfigurationStore;
      const reviews = yield* Reviews.ReviewStore;
      const t3 = yield* decodeT3Connection({
        id: "t3-unqualified",
        identity: "t3-revision",
        label: "T3 review",
        kind: "t3-provider",
        nativeContract: "native-trusted-host-v1",
        providerInstanceId: "opencode-work",
        bindingIdentity: "a".repeat(64),
        reviewProfileId: "profile-v1",
        bridgeVersion: "t3-review-bridge-v1",
      });
      yield* configuration.putConnection(t3);
      const t3Profile = {
        ...profile,
        version: 2,
        routes: {
          ...profile.routes,
          discovery: {
            ...route,
            connectionId: t3.id,
            model: "opencode-go/model",
            nativeContract: "native-trusted-host-v1" as const,
          },
        },
      };
      yield* configuration.appendProfile({ profile: t3Profile, executionId: execution.id }, 1);
      const t3Job = {
        ...job,
        id: C.ReviewId.make("t3-unqualified-job"),
        input: {
          ...job.input,
          profileVersion: 2,
          nativeContractIntent: "native-trusted-host-v1" as const,
        },
        profile: t3Profile,
      };
      yield* reviews.accept(t3Job, "owner", "t3-unqualified", "digest");
      const task = taskFor(t3Job, "t3-unqualified-task");
      yield* registerTask(reviews, task);
      const resolver = yield* Resolver.ReviewRunnerResolver;
      expect(yield* resolver.resolveConnection(t3.id)).toEqual(t3);
      const signal = yield* Effect.abortSignal;
      const failure = yield* Effect.flip(
        resolver
          .run(task, tools, signal, PreparationRig.legacyInput)
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
      );
      expect(failure.code).toBe("T3_PROVIDER_UNAVAILABLE");
      expect(rig.nativePolicies()).toBe(0);
      expect(rig.nativeProcesses()).toBe(0);
      expect(rig.credentialAcquisitions()).toBe(0);
      expect(rig.requests).toEqual([]);
    }).pipe(Effect.provide(rig.layer));
  },
);
