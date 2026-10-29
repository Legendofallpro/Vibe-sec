import * as NodeUtil from "node:util";
import * as C from "@t3tools/contracts";
import { Context, Effect, FileSystem, Layer, Option, Semaphore } from "effect";
import * as Engine from "./AutomatedReviewService.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Reviews from "./ReviewStore.ts";
import * as Capabilities from "./ReviewCapabilityStore.ts";
import * as CapabilityKey from "./ReviewCapabilityKey.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Credentials from "./CredentialStore.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Responses from "./runners/OpenAIResponsesRunner.ts";
import * as Messages from "./runners/AnthropicMessagesRunner.ts";
import * as Chat from "./runners/ChatCompletionsRunner.ts";
import * as Native from "./runners/ClaudeReviewRunner.ts";
import * as T3 from "./runners/T3ProviderReviewRunner.ts";
import * as Host from "./runners/ReviewMcpHost.ts";
import * as Manager from "../orchestration-v2/ProviderSessionManager.ts";
import * as Registry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReview from "../orchestration-v2/ProviderReview.ts";
import type * as Worker from "./worker/ManagedWorker.ts";
import * as Input from "./input/ModelInput.ts";
import * as Preparation from "./input/SecretPreparation.ts";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as Containers from "./worker/ContainerController.ts";
import { diagnoseReview } from "./diagnostics/DiagnosticRuntime.ts";

/** The application factory freezes these values and uses this one shared capacity for every graph. */
export class ExecutionFactory extends Context.Service<
  ExecutionFactory,
  {
    readonly build: (
      configuration: Configuration.ExecutionConfiguration & {
        readonly runtime: Containers.ContainerRuntime["Service"];
      },
      capacity: Containers.ExecutionCapacity["Service"],
    ) => Effect.Effect<Worker.ManagedWorker["Service"], C.ReviewError>;
  }
>()("t3/review/ExecutionFactory") {}
export class ReviewRunnerResolver extends Context.Service<
  ReviewRunnerResolver,
  {
    readonly resolveProfile: (
      id: C.ProfileId,
      version: number,
    ) => Effect.Effect<C.ReviewProfile, C.ReviewError>;
    readonly resolveConnection: (
      id: C.ConnectionId,
    ) => Effect.Effect<
      | Runner.NativeConnection
      | Runner.T3ProviderConnection
      | Runner.NativeTrustedHostConnection
      | Runner.ResponsesConnection
      | Runner.MessagesConnection
      | Runner.ChatConnection,
      C.ReviewError
    >;
    readonly run: (
      task: C.RoleTask,
      tools: Runner.ReviewToolPorts,
      signal: AbortSignal,
      input: Input.ModelInput["Service"],
      owned?: Runner.OwnedResourceSink,
    ) => Effect.Effect<C.RunnerResult, C.ReviewError, Runner.RequestBudget>;
    readonly select: (
      job: C.ReviewJob,
      recordedIdentity: string | null,
    ) => Effect.Effect<Engine.FrozenExecution, C.ReviewError>;
  }
>()("t3/review/ReviewRunnerResolver") {}
const profileUnavailable = () =>
  Runner.error("PROFILE_UNAVAILABLE", "The exact saved review profile or route is unavailable.");
const executionUnavailable = () =>
  Runner.error(
    "EXECUTION_CONFIGURATION_UNAVAILABLE",
    "The original producing execution configuration is unavailable. A current default cannot replace it.",
  );
const freeze = <A>(value: A): A => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
};
const make = Effect.gen(function* () {
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const reviews = yield* Reviews.ReviewStore;
  const capabilities = yield* Capabilities.ReviewCapabilityStore;
  const credentialAccess = yield* Settings.CredentialAccess;
  const settings = yield* Effect.serviceOption(Settings.ReviewSettingsService);
  const responsesHttp = yield* Responses.ResponsesHttp;
  const messagesHttp = yield* Messages.MessagesHttp;
  const chatHttp = yield* Chat.ChatHttp;
  const nativePolicy = yield* Native.NativePolicy;
  const nativeProcess = yield* Native.NativeProcess;
  // Direct-only graphs remain usable without acquiring a native host or provider manager.
  const providerManager = yield* Effect.serviceOption(Manager.ProviderSessionManagerV2);
  const providerRegistry = yield* Effect.serviceOption(Registry.ProviderAdapterRegistryV2);
  const reviewHost = yield* Effect.serviceOption(Host.ReviewMcpHost);
  const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  const qualifications = yield* ProviderReview.ReviewQualifications;
  const factory = yield* ExecutionFactory;
  const capacity = yield* Containers.ExecutionCapacity;
  const scope = yield* Effect.scope;
  const selection = yield* Semaphore.make(1);
  const preparationConfiguration = yield* PreparationConfiguration.PreparationConfiguration;
  const preparationFactory = yield* Preparation.SecretPreparationFactory;
  const selected = new Map<
    string,
    {
      readonly identity: string;
      readonly worker: Worker.ManagedWorker["Service"];
      readonly configuration:
        | PreparationConfiguration.LegacyPreparationConfiguration
        | PreparationConfiguration.FrozenPreparationConfiguration;
      readonly runtime: Containers.ContainerRuntime["Service"] | null;
      readonly docker: Containers.DockerCommands["Service"] | null;
    }
  >();
  const sessions = new Map<C.ReviewId, Engine.FrozenExecution>();
  const resolveProfile = Effect.fn("ReviewRunnerResolver.resolveProfile")(function* (
    id: C.ProfileId,
    version: number,
  ) {
    const record = yield* configuration.getProfile(id, version);
    if (!record) return yield* profileUnavailable();
    return record.value.profile;
  });
  const producingProfile = Effect.fnUntraced(function* (job: C.ReviewJob) {
    const record = yield* configuration.getProfile(job.input.profileId, job.input.profileVersion);
    if (!record || !NodeUtil.isDeepStrictEqual(record.value.profile, job.profile))
      return yield* profileUnavailable();
    return record.value;
  });
  const resolveConnection = Effect.fn("ReviewRunnerResolver.resolveConnection")(function* (
    id: C.ConnectionId,
  ): Effect.fn.Return<
    | Runner.NativeConnection
    | Runner.T3ProviderConnection
    | Runner.NativeTrustedHostConnection
    | Runner.ResponsesConnection
    | Runner.MessagesConnection
    | Runner.ChatConnection,
    C.ReviewError
  > {
    const record = yield* configuration.getConnection(id);
    if (!record)
      return yield* Runner.error(
        "CONNECTION_UNAVAILABLE",
        "The original saved connection is unavailable.",
      );
    const value = record.value;
    if (value.kind === "t3-provider") return value;
    // Historical resolution deliberately ignores retirement; identities and producing values never change.
    if (value.kind === "chat-completions" && value.dialect === "openrouter-strict-v1")
      return {
        kind: value.kind,
        dialect: value.dialect,
        id: value.id,
        identity: value.identity,
        endpoint: value.endpoint,
        routing: value.routing,
      };
    if (value.kind === "chat-completions")
      return {
        kind: value.kind,
        dialect: value.dialect,
        id: value.id,
        identity: value.identity,
        endpoint: value.endpoint,
      };
    if (value.kind !== "claude-native")
      return { kind: value.kind, id: value.id, identity: value.identity, endpoint: value.endpoint };
    if ("nativeContract" in value) return value;
    return {
      kind: value.kind,
      id: value.id,
      identity: value.identity,
      executable: value.executable,
      home: value.home,
      runtimeVersion: value.runtimeVersion,
      executableDigest: value.executableDigest,
    };
  });
  const connections = Runner.Connections.of({ resolve: resolveConnection });
  const run = Effect.fn("ReviewRunnerResolver.run")(function* (
    input: C.RoleTask,
    tools: Runner.ReviewToolPorts,
    signal: AbortSignal,
    modelInput: Input.ModelInput["Service"],
    owned?: Runner.OwnedResourceSink,
  ) {
    const task = yield* Runner.decode(C.RoleTask, input);
    const job = yield* Runner.authorize(reviews, task);
    const saved = yield* producingProfile(job);
    const producingExecution = yield* configuration.getExecution(saved.executionId);
    if (
      !producingExecution ||
      modelInput.mode !==
        ("schemaVersion" in producingExecution.value ? "closed-model-text-v1" : "legacy-unprepared")
    )
      return yield* Runner.error(
        "SECRET_PREPARATION_UNAVAILABLE",
        "The original task input policy is unavailable.",
      );
    const route = saved.profile.routes[task.role];
    const fallback = route.fallback ? { ...route.fallback, fallback: null } : null;
    if (
      !NodeUtil.isDeepStrictEqual(task.route, route) &&
      !NodeUtil.isDeepStrictEqual(task.route, fallback)
    )
      return yield* profileUnavailable();
    const primary = yield* configuration.getConnection(route.connectionId);
    const fallbackConnection = route.fallback
      ? yield* configuration.getConnection(route.fallback.connectionId)
      : null;
    if (
      !primary ||
      (route.fallback && !fallbackConnection) ||
      !Configuration.routeContractsMatch(route, primary.value, fallbackConnection?.value ?? null)
    )
      return yield* profileUnavailable();
    const original = task.route.connectionId === primary.value.id ? primary : fallbackConnection;
    if (!original) return yield* profileUnavailable();
    const expectedKey = yield* CapabilityKey.deriveKey(original.value, task.route.model, task.role);
    // Inspect actual retained IDs, including legacy IDs outside the engine naming convention.
    const attempts = (yield* reviews.listAttempts(job.id)).filter(
      (attempt) => attempt.taskId === task.id,
    );
    let bound = 0;
    for (const attempt of attempts) {
      const binding = yield* capabilities.getAttemptBinding(attempt.id);
      if (!binding) continue;
      bound++;
      if (
        binding.taskId !== task.id ||
        binding.reviewId !== job.id ||
        binding.requestDigest !== attempt.requestDigest ||
        binding.keyDigest !== CapabilityKey.keyDigest(expectedKey) ||
        !NodeUtil.isDeepStrictEqual(binding.key, expectedKey)
      )
        return yield* Runner.error(
          "CAPABILITY_BINDING_MISMATCH",
          "The original attempt capability selection does not match this implementation.",
        );
    }
    if (bound > 0 && attempts.length !== 1)
      return yield* Runner.error(
        "CAPABILITY_BINDING_MISMATCH",
        "The original attempt capability selection does not match this implementation.",
      );
    const connection = yield* resolveConnection(task.route.connectionId);
    const budget = yield* Runner.RequestBudget;
    const common = Layer.mergeAll(
      Layer.succeed(Runner.Connections, connections),
      Layer.succeed(Runner.RequestBudget, budget),
      Layer.succeed(Reviews.ReviewStore, reviews),
      Layer.succeed(Input.ModelInput, modelInput),
    );
    if (connection.kind === "t3-provider") {
      if (
        Option.isNone(settings) ||
        Option.isNone(providerManager) ||
        Option.isNone(providerRegistry) ||
        Option.isNone(reviewHost) ||
        Option.isNone(fileSystem)
      )
        return yield* Runner.error(
          "T3_PROVIDER_UNAVAILABLE",
          "The selected provider review binding is unavailable.",
        );
      yield* settings.value.resolveT3Binding(connection.id);
      // Reuse the chat application's manager and registry; the common runner owns review lifecycle.
      const t3Layer = Layer.fresh(T3.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            common,
            Layer.succeed(Manager.ProviderSessionManagerV2, providerManager.value),
            Layer.succeed(Registry.ProviderAdapterRegistryV2, providerRegistry.value),
            Layer.succeed(Host.ReviewMcpHost, reviewHost.value),
            Layer.succeed(FileSystem.FileSystem, fileSystem.value),
            Layer.succeed(ProviderReview.ReviewQualifications, qualifications),
          ),
        ),
      );
      return yield* Effect.gen(function* () {
        return yield* (yield* Runner.ReviewRunner).run(task, tools, signal, owned);
      }).pipe(Effect.provide(t3Layer));
    }
    if (connection.kind === "claude-native" && "nativeContract" in connection) {
      if (Option.isNone(settings))
        return yield* Runner.error(
          "NATIVE_BINDING_UNAVAILABLE",
          "The selected native binding is unavailable.",
        );
      yield* settings.value.resolveNativeBinding(connection.id);
      // The trusted layer refuses before reservation unless an exact reviewed runtime descriptor exists.
      const trustedLayer = Layer.fresh(Native.trustedHostLayer).pipe(
        Layer.provide(Layer.mergeAll(common, Layer.succeed(Native.NativeProcess, nativeProcess))),
      );
      return yield* Effect.gen(function* () {
        return yield* (yield* Runner.ReviewRunner).run(task, tools, signal, owned);
      }).pipe(Effect.provide(trustedLayer));
    }
    // Choose one exact protocol implementation; merging runners discards an implementation.
    const runnerLayer =
      connection.kind === "openai-responses"
        ? Layer.fresh(Responses.layer).pipe(
            Layer.provide(
              Layer.mergeAll(
                common,
                Layer.succeed(Credentials.CredentialStore, yield* credentialAccess.get()),
                Layer.succeed(Responses.ResponsesHttp, responsesHttp),
              ),
            ),
          )
        : connection.kind === "anthropic-messages"
          ? Layer.fresh(Messages.layer).pipe(
              Layer.provide(
                Layer.mergeAll(
                  common,
                  Layer.succeed(Credentials.CredentialStore, yield* credentialAccess.get()),
                  Layer.succeed(Messages.MessagesHttp, messagesHttp),
                ),
              ),
            )
          : connection.kind === "chat-completions"
            ? Layer.fresh(Chat.layer).pipe(
                Layer.provide(
                  Layer.mergeAll(
                    common,
                    Layer.succeed(Credentials.CredentialStore, {
                      put: (id, secret) =>
                        Effect.flatMap(credentialAccess.get(), (credentials) =>
                          credentials.put(id, secret),
                        ),
                      resolve: (id) =>
                        Effect.flatMap(credentialAccess.get(), (credentials) =>
                          credentials.resolve(id),
                        ),
                      resolveExact: (id) =>
                        Effect.flatMap(credentialAccess.get(), (credentials) =>
                          credentials.resolveExact(id),
                        ).pipe(
                          Effect.catch(() => Effect.succeed({ state: "unavailable" as const })),
                        ),
                      remove: (id) =>
                        Effect.flatMap(credentialAccess.get(), (credentials) =>
                          credentials.remove(id),
                        ),
                    }),
                    Layer.succeed(Chat.ChatHttp, chatHttp),
                  ),
                ),
              )
            : Layer.fresh(Native.layer).pipe(
                Layer.provide(
                  Layer.mergeAll(
                    common,
                    Layer.succeed(Native.NativePolicy, nativePolicy),
                    Layer.succeed(Native.NativeProcess, nativeProcess),
                  ),
                ),
              );
    return yield* Effect.gen(function* () {
      return yield* (yield* Runner.ReviewRunner).run(task, tools, signal);
    }).pipe(Effect.provide(runnerLayer));
  });
  const dockerFor = (runtime: Containers.ContainerRuntime["Service"]) =>
    Effect.gen(function* () {
      const supplied = yield* Effect.serviceOption(Containers.DockerCommands);
      if (Option.isSome(supplied)) return supplied.value;
      const context = yield* Layer.buildWithScope(
        Containers.nodeCommandsLayer.pipe(
          Layer.provide(Layer.succeed(Containers.ContainerRuntime, runtime)),
        ),
        scope,
      );
      return Context.get(context, Containers.DockerCommands);
    });
  const diagnoseFor = (
    job: C.ReviewJob,
    session: Preparation.SecretPreparation["Service"],
    docker: Containers.DockerCommands["Service"] | null,
  ): Engine.FrozenExecution["diagnose"] =>
    docker === null
      ? undefined
      : (signal, limits) =>
          diagnoseReview({
            job,
            session,
            signal,
            store: reviews,
            capacity,
            docker,
            limits,
          });
  const select = (job: C.ReviewJob, recordedIdentity: string | null) =>
    selection.withPermit(
      Effect.gen(function* () {
        if (recordedIdentity === null && job.state !== "queued")
          return yield* executionUnavailable();
        const saved = yield* producingProfile(job).pipe(Effect.mapError(executionUnavailable));
        if (recordedIdentity !== null) {
          yield* Runner.decode(C.ReviewConfigurationId, recordedIdentity).pipe(
            Effect.mapError(executionUnavailable),
          );
          if (recordedIdentity !== saved.executionId) return yield* executionUnavailable();
        }
        const record = yield* configuration.getExecution(saved.executionId);
        if (!record || record.value.id !== saved.executionId) return yield* executionUnavailable();
        const existing = sessions.get(job.id);
        if (existing) {
          const accepted = yield* reviews.get(job.id);
          if (
            existing.identity !== saved.executionId ||
            !accepted ||
            !NodeUtil.isDeepStrictEqual(accepted.input, job.input) ||
            !NodeUtil.isDeepStrictEqual(accepted.profile, job.profile) ||
            accepted.snapshotId !== job.snapshotId ||
            accepted.baseSnapshotId !== job.baseSnapshotId
          )
            return yield* executionUnavailable();
          return existing;
        }
        const old = selected.get(saved.executionId);
        if (old) {
          const opened = yield* preparationFactory.open(job, old.configuration);
          if (opened.mode !== old.configuration.kind) {
            yield* opened.close();
            return yield* executionUnavailable();
          }
          const diagnose = diagnoseFor(job, opened, old.docker);
          const frozen: Engine.FrozenExecution = {
            identity: old.identity,
            worker: old.worker,
            ...(diagnose ? { diagnose } : {}),
            secretPreparation: Preparation.SecretPreparation.of({
              ...opened,
              close: () =>
                opened.close().pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      if (sessions.get(job.id) === frozen) sessions.delete(job.id);
                    }),
                  ),
                ),
            }),
          };
          sessions.set(job.id, frozen);
          return frozen;
        }
        const producing = freeze(record.value);
        const worker =
          producing.runtime === null
            ? {
                run: () =>
                  Effect.fail(
                    Runner.error(
                      "EXECUTION_LIMIT",
                      "Managed checks are not configured for this saved execution profile.",
                    ),
                  ),
              }
            : yield* factory
                .build(freeze({ ...producing, runtime: producing.runtime }), capacity)
                .pipe(Effect.mapError(executionUnavailable));
        const preparation =
          "schemaVersion" in producing
            ? yield* preparationConfiguration.resolve(producing)
            : { kind: "legacy-unprepared" as const, executionId: producing.id };
        const docker =
          producing.runtime === null
            ? null
            : yield* dockerFor(producing.runtime).pipe(Effect.mapError(executionUnavailable));
        const immutable = Object.freeze({
          identity: producing.id,
          worker: Object.freeze(worker),
          configuration: preparation,
          runtime: producing.runtime,
          docker,
        });
        selected.set(producing.id, immutable);
        const opened = yield* preparationFactory.open(job, preparation);
        if (opened.mode !== preparation.kind) {
          yield* opened.close();
          return yield* executionUnavailable();
        }
        const diagnose = diagnoseFor(job, opened, immutable.docker);
        const frozen: Engine.FrozenExecution = {
          identity: immutable.identity,
          worker: immutable.worker,
          ...(diagnose ? { diagnose } : {}),
          secretPreparation: Preparation.SecretPreparation.of({
            ...opened,
            close: () =>
              opened.close().pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (sessions.get(job.id) === frozen) sessions.delete(job.id);
                  }),
                ),
              ),
          }),
        };
        sessions.set(job.id, frozen);
        return frozen;
      }),
    );
  return ReviewRunnerResolver.of({ resolveProfile, resolveConnection, run, select });
});
export const layer = Layer.effect(ReviewRunnerResolver, make);
export const profilesLayer = Layer.effect(
  Engine.Profiles,
  Effect.gen(function* () {
    const configuration = yield* Configuration.ReviewConfigurationStore;
    // New acceptance requires active producing records. Historical resolution stays in the resolver.
    const resolve = Effect.fn("Profiles.resolve")(function* (id: C.ProfileId, version: number) {
      const record = yield* configuration.getProfile(id, version);
      if (!record || record.retired) return yield* profileUnavailable();
      const execution = yield* configuration.getExecution(record.value.executionId);
      if (!execution || execution.retired) return yield* profileUnavailable();
      for (const route of Object.values(record.value.profile.routes)) {
        const connection = yield* configuration.getConnection(route.connectionId);
        const fallback = route.fallback
          ? yield* configuration.getConnection(route.fallback.connectionId)
          : null;
        if (
          !connection ||
          connection.retired ||
          (route.fallback && (!fallback || fallback.retired)) ||
          !Configuration.routeContractsMatch(route, connection.value, fallback?.value ?? null)
        )
          return yield* profileUnavailable();
      }
      return record.value.profile;
    });
    return Engine.Profiles.of({ resolve });
  }),
);
export const connectionsLayer = Layer.effect(
  Runner.Connections,
  Effect.gen(function* () {
    const resolver = yield* ReviewRunnerResolver;
    return Runner.Connections.of({ resolve: resolver.resolveConnection });
  }),
);
export const runnerDispatchLayer = Layer.effect(
  Engine.RunnerDispatch,
  Effect.gen(function* () {
    const resolver = yield* ReviewRunnerResolver;
    return Engine.RunnerDispatch.of({ run: resolver.run });
  }),
);
export const executionSelectionLayer = Layer.effect(
  Engine.ExecutionSelection,
  Effect.gen(function* () {
    const resolver = yield* ReviewRunnerResolver;
    return Engine.ExecutionSelection.of({ select: resolver.select });
  }),
);
