import * as Result from "./worker/VitestResult.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import {
  Clock,
  DateTime,
  Context,
  Deferred,
  Effect,
  FileSystem,
  Layer,
  Option,
  PubSub,
  Schema,
  Stream,
} from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { HttpClient, HttpServer } from "effect/unstable/http";
import * as NetAddress from "effect/unstable/net/NetAddress";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Secrets from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { ProviderInstance } from "../provider/ProviderDriver.ts";
import * as Instances from "../provider/Services/ProviderInstanceRegistry.ts";
import { ProviderInstanceRegistryMutableLayer } from "../provider/Layers/ProviderInstanceRegistryLive.ts";
import * as InstanceMutator from "../provider/Services/ProviderInstanceRegistryMutator.ts";
import { OpenCodeDriver } from "../provider/Drivers/OpenCodeDriver.ts";
import * as OpenCodeRuntime from "../provider/opencodeRuntime.ts";
import * as ProviderEventLoggers from "../provider/Layers/ProviderEventLoggers.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPower from "../background/HostPowerMonitor.ts";
import * as McpProviderSession from "../mcp/McpProviderSession.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Reviews from "./ReviewStore.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Credentials from "./CredentialStore.ts";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Capabilities from "./ReviewCapabilityService.ts";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import * as CapabilityKey from "./ReviewCapabilityKey.ts";
import * as ProviderReview from "../orchestration-v2/ProviderReview.ts";
import * as Manager from "../orchestration-v2/ProviderSessionManager.ts";
import * as AdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import type { ProviderAdapterV2Shape } from "../orchestration-v2/ProviderAdapter.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as IdAllocator from "../orchestration-v2/IdAllocator.ts";
import * as Ingestor from "../orchestration-v2/ProviderEventIngestor.ts";
import * as Executor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as McpSessions from "../mcp/McpSessionRegistry.ts";
import * as Application from "./ReviewApplication.ts";
import * as Engine from "./AutomatedReviewService.ts";
import * as Resolver from "./ReviewRunnerResolver.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Host from "./runners/ReviewMcpHost.ts";
import * as Responses from "./runners/OpenAIResponsesRunner.ts";
import * as Messages from "./runners/AnthropicMessagesRunner.ts";
import * as Chat from "./runners/ChatCompletionsRunner.ts";
import * as Native from "./runners/ClaudeReviewRunner.ts";
import * as PreparationRig from "./testkit/PreparationRig.ts";
import * as Preparation from "./input/SecretPreparation.ts";
import * as Input from "./input/ModelInput.ts";
import * as Scanner from "./input/ScannerProcess.ts";
import * as Source from "./SourceAccess.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Containers from "./worker/ContainerController.ts";
import * as Guard from "./input/CredentialGuard.ts";
import { openCode2ReviewFixture } from "../orchestration-v2/Adapters/OpenCode2AdapterV2.testkit.ts";

const decodeCompositionRole = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ role: C.ReviewRole })),
);
const decodeMcpRegistration = Schema.decodeUnknownSync(
  Schema.Struct({
    config: Schema.Struct({ headers: Schema.Struct({ Authorization: Schema.String }) }),
  }),
);
const decodeCompositionArtifactId = Schema.decodeUnknownEffect(C.ArtifactId);
const decodeCompositionReport = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      state: C.ReviewState,
      findings: Schema.Array(C.JsonObject),
    }),
  ),
);
const decodeCompositionJob = Schema.decodeUnknownEffect(C.ReviewJob);
const decodeCompositionTask = Schema.decodeUnknownEffect(C.RoleTask);
const decodeCompositionSnapshot = Schema.decodeUnknownEffect(C.SourceSnapshot);
const decodeOwnerConnection = Schema.decodeUnknownEffect(Settings.TrustedReviewConnection, {
  onExcessProperty: "error",
});
const decodeT3Connection = Schema.decodeUnknownEffect(
  Configuration.T3ProviderConnectionConfiguration,
);
const decodeCapabilityRecord = Schema.decodeUnknownSync(C.CapabilityRecord);
const decodeTrustedConnection = Schema.decodeUnknownSync(Settings.TrustedReviewConnection);

const projectId = Schema.decodeUnknownSync(C.ProjectId)("project-one");
const decodeReviewProfileEdit = Schema.decodeUnknownSync(C.ReviewProfileEdit);

const decodeProfileId = Schema.decodeUnknownSync(C.ProfileId);

const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);

const decodePublicReviewSettings = Schema.decodeUnknownSync(C.PublicReviewSettings, {
  onExcessProperty: "error",
});

const principal = C.EnvironmentAuthenticatedPrincipal.of({
  sessionId: Schema.decodeUnknownSync(C.AuthSessionId)("settings-owner"),
  subject: "owner",
  method: "bearer-access-token",
  scopes: new Set(["access:write"]),
});
const capture = { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 } as const;
const direct: Settings.TrustedReviewConnection = {
  kind: "openai-responses",
  label: "Direct",
  endpoint: "https://api.openai.com/v1/responses",
};
const runtime = {
  imageId: `sha256:${"a".repeat(64)}`,
  dockerPath: "/fixture/private/docker",
  dockerHost: "unix:///fixture/private/docker.sock",
};
const makeFixture = Effect.fnUntraced(function* (
  platform: NodeJS.Platform = "darwin",
  canonical = false,
) {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/task6a-settings-")),
    (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
  );
  const projects = new Map<C.ProjectId, { path: string; active: boolean }>();
  const instanceId = C.ProviderInstanceId.make("claude-review");
  const executable = `${directory}/claude-fixture`;
  yield* Effect.promise(() =>
    NodeFSP.writeFile(executable, "owned executable fixture", { mode: 0o700 }),
  );
  const nativeConfigDir = `${directory}/private-config-canary`;
  const osHome = `${directory}/os-home-canary`;
  const nativeInstance: ProviderInstance = {
    instanceId,
    driverKind: C.ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    displayName: "Ordinary label",
    continuationIdentity: {
      driverKind: C.ProviderDriverKind.make("claudeAgent"),
      continuationKey: "private-continuation-canary",
    },
    get snapshot(): never {
      throw new Error("Review settings must not acquire provider status.");
    },
    get orchestrationAdapter(): never {
      throw new Error("Review settings must not run ordinary sessions.");
    },
    get textGeneration(): never {
      throw new Error("Review settings must not generate text.");
    },
  };
  const instances = new Map<C.ProviderInstanceId, ProviderInstance>([[instanceId, nativeInstance]]);
  const entries = new Map<string, string>();
  let credentialAcquisitions = 0;
  let failNewKey = false;
  const credentials = Credentials.layer.pipe(
    Layer.provide(
      Layer.succeed(Credentials.Keyring, {
        platform: "darwin",
        entry: (_service, account) => ({
          setPassword: async (value) => {
            if (failNewKey) throw new Error(value);
            entries.set(account, value);
          },
          getPassword: async () => entries.get(account),
          deleteCredential: async () => entries.delete(account),
        }),
      }),
    ),
  );
  const access = Layer.succeed(Settings.CredentialAccess, {
    get: () =>
      Effect.gen(function* () {
        credentialAcquisitions++;
        return yield* Credentials.CredentialStore.pipe(Effect.provide(credentials));
      }),
  });
  const configLayer = ServerConfig.layerTest("/fixture", directory);
  const authLayer = Auth.layer.pipe(
    Layer.provideMerge(Secrets.layer),
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(ServerEnvironment.identityLayer),
    Layer.provideMerge(configLayer),
  );
  const dependencies = Layer.mergeAll(Configuration.layer, Reviews.layer).pipe(
    Layer.provideMerge(authLayer),
  );
  const serverSettingsLayer = ServerSettings.layerTest({
    providerInstances: {
      [instanceId]: {
        driver: canonical ? "opencode" : "claudeAgent",
        enabled: true,
        config: canonical
          ? { binaryPath: executable }
          : {
              binaryPath: executable,
              homePath: nativeConfigDir,
              launchArgs: "--chrome private-ordinary-arg",
            },
      },
    },
  });
  const baseLayer = Settings.layer.pipe(
    Layer.provideMerge(PreparationConfiguration.layer),
    Layer.provideMerge(Capabilities.layer),
    Layer.provideMerge(CapabilityStore.layer),
    Layer.provideMerge(Authority.layer),
    Layer.provideMerge(dependencies),
    Layer.provideMerge(access),
    Layer.provideMerge(serverSettingsLayer),
    Layer.provideMerge(
      Layer.succeed(HostProcessEnvironment, {
        HOME: osHome,
        PATH: directory,
        CLAUDE_CONFIG_DIR: `${directory}/ambient-config-canary`,
      }),
    ),
    Layer.provideMerge(Layer.succeed(HostProcessPlatform, platform)),
    Layer.provideMerge(
      Layer.succeed(Settings.ActiveProjects, {
        get: (id) => Effect.succeed(projects.get(id) ?? null),
      }),
    ),
  );
  const layer = baseLayer.pipe(
    Layer.provideMerge(
      Layer.mock(Instances.ProviderInstanceRegistry)({
        getInstance: (id) => Effect.sync(() => instances.get(id)),
        listInstances: Effect.sync(() => [...instances.values()]),
      }),
    ),
  );
  return {
    directory,
    projects,
    entries,
    layer,
    baseLayer,
    serverSettingsLayer,
    configLayer,
    instanceId,
    nativeInstance,
    instances,
    executable,
    nativeConfigDir,
    osHome,
    credentialAcquisitions: () => credentialAcquisitions,
    failProvisioning: () => {
      failNewKey = true;
    },
  };
});
const fixture = makeFixture();

it.live.each([
  { qualified: true, changing: false, binding: "unchanged", fallback: false, engine: false },
  { qualified: true, changing: false, binding: "unchanged", fallback: false, engine: true },
  { qualified: true, changing: false, binding: "unchanged", fallback: false, engine: "mismatch" },
  { qualified: true, changing: false, binding: "unchanged", fallback: false, engine: "malformed" },
  { qualified: true, changing: false, binding: "unchanged", fallback: false, engine: "uncertain" },
  {
    qualified: true,
    changing: false,
    binding: "unchanged",
    fallback: false,
    engine: "diagnostics",
  },
  {
    qualified: true,
    changing: false,
    binding: "unchanged",
    fallback: false,
    engine: "cancellation",
  },
  { qualified: true, changing: false, binding: "unchanged", fallback: false, engine: "triage" },
  { qualified: true, changing: true, binding: "unchanged", fallback: false, engine: false },
  { qualified: false, changing: false, binding: "unchanged", fallback: false, engine: false },
  { qualified: true, changing: false, binding: "changed", fallback: false, engine: false },
  { qualified: true, changing: false, binding: "removed", fallback: false, engine: false },
  { qualified: true, changing: false, binding: "retired", fallback: false, engine: false },
  { qualified: true, changing: false, binding: "unchanged", fallback: true, engine: false },
])(
  "saved T3 routes share the real manager: qualified=$qualified sign-in-changing=$changing binding=$binding fallback=$fallback engine=$engine",
  ({ qualified, changing, binding, fallback, engine }) =>
    Effect.gen(function* () {
      const nativeComposition =
        engine === "diagnostics" || engine === "triage" || engine === "cancellation";
      const rig = yield* makeFixture("darwin", nativeComposition);
      let handler: Host.ReviewMcpRequestHandler | undefined;
      let sharedManager: Manager.ProviderSessionManagerV2["Service"] | undefined;
      let opens = 0;
      let builds = 0;
      const diagnosticComposition = engine === "diagnostics" || engine === "triage";
      const cancellationComposition = engine === "cancellation";
      const reviewStarted = yield* Deferred.make<void>();
      let cancellingSession = "";
      let cancelledToolAuthorization = "";
      const diagnosticKey = "synthetic-task6-sealed-canary";
      const seenPrompts: { role: C.ReviewRole; text: string }[] = [];
      const toolReplies: { kind: string; reply: Host.ReviewMcpReply }[] = [];
      let toolAuthorization = "";
      let produceOutput: (prompt: {
        sessionId: string;
        text: string;
      }) => Effect.Effect<void> = () =>
        Effect.die("The synthetic native prompt handler is not ready");
      const native = nativeComposition
        ? yield* openCode2ReviewFixture({
            instanceId: rig.instanceId,
            onMcpRegistration: (body) =>
              Effect.gen(function* () {
                toolAuthorization = decodeMcpRegistration(body).config.headers.Authorization;
                const initialized = yield* handler!({
                  method: "POST",
                  path: "/mcp",
                  origin: undefined,
                  authorization: toolAuthorization,
                  body: Stream.make(
                    Buffer.from(
                      Result.canonicalJson({
                        jsonrpc: "2.0",
                        id: "init",
                        method: "initialize",
                        params: { protocolVersion: "2025-06-18" },
                      }),
                    ),
                  ),
                }).pipe(Effect.orDie);
                expect(initialized.status).toBe(200);
              }),
            onPrompt: (prompt) => produceOutput(prompt),
          })
        : undefined;
      if (native) yield* Effect.addFinalizer(() => Deferred.succeed(native.release, undefined));
      const selections: C.ModelSelection[] = [];
      let bridgeStore: Reviews.ReviewStore["Service"];
      const closure: ProviderReview.ProviderReviewClosure = {
        ownedSession: "stopped",
        pendingOwnedWork: "none",
        remoteStop: "unknown",
        descendants: "unknown",
      };
      const syntheticAdapter: ProviderAdapterV2Shape = {
        instanceId: rig.instanceId,
        driver: C.ProviderDriverKind.make("opencode"),
        getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("Review must not create chat records or sessions"),
        review: {
          open: (open) =>
            Effect.gen(function* () {
              opens++;
              selections.push(open.modelSelection);
              const sent = yield* Deferred.make<void>();
              const engineSession = open.owner.reviewId === "shared-engine-review";
              const role = (yield* bridgeStore
                .listTasks(open.owner.reviewId)
                .pipe(Effect.orDie)).find((task) => task.id === open.owner.taskId)!.role;
              const initialized = yield* handler!({
                method: "POST",
                path: "/mcp",
                origin: undefined,
                authorization: open.tools.authorizationHeader,
                body: Stream.make(
                  Buffer.from(
                    Result.canonicalJson({
                      jsonrpc: "2.0",
                      id: 1,
                      method: "initialize",
                      params: { protocolVersion: "2025-06-18" },
                    }),
                  ),
                ),
              }).pipe(Effect.orDie);
              expect(initialized.status).toBe(200);
              return {
                ready: Effect.succeed({
                  runtimeVersion: "fixture-2",
                  actualModel:
                    engineSession && engine === "mismatch"
                      ? "foreign/claimed-model"
                      : open.modelSelection.model,
                  profileId: open.profileId,
                  inventoryDigest: open.tools.inventoryDigest,
                  policy: "accepted" as const,
                }),
                send: () =>
                  Effect.gen(function* () {
                    // The chat consumer's real manager sees this review owner and refuses a second session.
                    const duplicate = yield* Effect.result(
                      sharedManager!.openReview({
                        ...open,
                        providerSessionId: C.ProviderSessionId.make("duplicate-review-session"),
                      }),
                    );
                    expect(duplicate._tag).toBe("Failure");
                    yield* Deferred.succeed(sent, undefined);
                  }).pipe(Effect.orDie),
                events: Stream.unwrap(
                  Deferred.await(sent).pipe(
                    Effect.as(
                      Stream.fromIterable<ProviderReview.ProviderReviewEvent>([
                        ...(engineSession && engine === "malformed"
                          ? [{ type: "usage" as const, inputTokens: -1, outputTokens: 5 }]
                          : []),
                        {
                          type: "output",
                          text: Result.canonicalJson(
                            role === "reporting"
                              ? {
                                  role,
                                  narrative: "No registered candidates.",
                                  findingIds: [],
                                  observationIds: [],
                                }
                              : {
                                  role: "discovery",
                                  candidates: [],
                                  reviewedPaths: [],
                                  unreviewedPaths: [],
                                },
                          ),
                        },
                        {
                          type: "terminal",
                          reason: engineSession && engine === "uncertain" ? "unknown" : "completed",
                        },
                      ]),
                    ),
                  ),
                ),
                stop: Effect.succeed(closure),
                close: Effect.succeed(closure),
              };
            }),
        },
      };
      const adapter = native?.adapter ?? syntheticAdapter;
      const countOpens = () =>
        native
          ? native.requests.filter(
              (request) => request.path === "/api/session" && request.method === "POST",
            ).length
          : opens;
      if (native)
        produceOutput = (prompt) =>
          Effect.gen(function* () {
            const role = decodeCompositionRole(
              prompt.text
                .split("Prepared task context follows:\n")[1]!
                .split("\n\nReturn JSON matching this schema:\n")[0]!,
            ).role;
            seenPrompts.push({ role, text: prompt.text });
            const output: C.JsonObject =
              role === "reporting"
                ? {
                    role,
                    narrative: "Scanner leads did not establish a finding.",
                    findingIds: [],
                    observationIds: [],
                  }
                : role === "discovery"
                  ? {
                      role,
                      candidates: [],
                      reviewedPaths: diagnosticComposition
                        ? ["app.ts", "binary.dat", "package.json"]
                        : [],
                      unreviewedPaths: [],
                    }
                  : engine === "triage"
                    ? { role: "investigation", mode: "scanner-triage", candidateIds: [] }
                    : {
                        role,
                        findingId: "invented-finding",
                        requirementIds: [],
                        sourceArtifactIds: ["invented-source"],
                        checkRequests: [],
                        assumptions: [],
                        conflicts: [],
                      };
            if (cancellationComposition && seenPrompts.length === 2) {
              cancellingSession = prompt.sessionId;
              cancelledToolAuthorization = toolAuthorization;
              native.setActive(true);
              native.setBlockedAt("/interrupt");
              yield* native.emit("session.execution.started", { sessionID: prompt.sessionId });
              yield* native.emit("session.tool.input.started", {
                sessionID: prompt.sessionId,
                assistantMessageID: "msg_answer",
                id: "call_owned",
                name: `${native.mcpName()}_snapshot_read`,
              });
              yield* Deferred.succeed(reviewStarted, undefined);
              return;
            }
            if (diagnosticComposition && role === "discovery" && seenPrompts.length > 1) {
              const binary = yield* handler!({
                method: "POST",
                path: "/mcp",
                origin: undefined,
                authorization: toolAuthorization,
                body: Stream.make(
                  Buffer.from(
                    Result.canonicalJson({
                      jsonrpc: "2.0",
                      id: "binary",
                      method: "tools/call",
                      params: {
                        name: "snapshot_read",
                        arguments: { snapshot: "task", path: "binary.dat" },
                      },
                    }),
                  ),
                ),
              }).pipe(Effect.orDie);
              toolReplies.push({ kind: "binary", reply: binary });
            }
            if (role === "investigation") {
              const rejected = yield* handler!({
                method: "POST",
                path: "/mcp",
                origin: undefined,
                authorization: toolAuthorization,
                body: Stream.make(
                  Buffer.from(
                    Result.canonicalJson({
                      jsonrpc: "2.0",
                      id: "fabricated",
                      method: "tools/call",
                      params: {
                        name: "finding_submit",
                        arguments: {
                          type: "production_defect",
                          claim: "Fabricated scanner finding",
                          conditions: "Unproven",
                          expected: "Unproven",
                          path: "app.ts",
                          line: 1,
                          requirementIds: [],
                          sourceArtifactIds: ["invented-source"],
                          evidence: "verified",
                        },
                      },
                    }),
                  ),
                ),
              }).pipe(Effect.orDie);
              toolReplies.push({ kind: "evidence-state", reply: rejected });
              const fabricated = yield* handler!({
                method: "POST",
                path: "/mcp",
                origin: undefined,
                authorization: toolAuthorization,
                body: Stream.make(
                  Buffer.from(
                    Result.canonicalJson({
                      jsonrpc: "2.0",
                      id: "fabricated-source",
                      method: "tools/call",
                      params: {
                        name: "finding_submit",
                        arguments: {
                          type: "production_defect",
                          claim: "Fabricated scanner finding",
                          conditions: "Unproven",
                          expected: "Unproven",
                          path: "app.ts",
                          line: 1,
                          requirementIds: [],
                          sourceArtifactIds: ["invented-source"],
                        },
                      },
                    }),
                  ),
                ),
              }).pipe(Effect.orDie);
              toolReplies.push({ kind: "fabricated-source", reply: fabricated });
            }
            yield* native.emit("session.execution.started", { sessionID: prompt.sessionId });
            yield* native.emit("session.step.started", {
              sessionID: prompt.sessionId,
              assistantMessageID: "msg_answer",
              agent: "build",
              model: { providerID: "opencode-go", id: "exact-model", variant: "default" },
              started: 1,
            });
            yield* native.emit("session.text.ended", {
              sessionID: prompt.sessionId,
              assistantMessageID: "msg_answer",
              ordinal: 0,
              text: Result.canonicalJson(output),
            });
            yield* native.emit("session.step.ended", {
              sessionID: prompt.sessionId,
              assistantMessageID: "msg_answer",
              finish: "stop",
              cost: 1,
              tokens: { input: 3, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
            });
            yield* native.emit("session.execution.succeeded", { sessionID: prompt.sessionId });
          });
      const instance: ProviderInstance = {
        instanceId: rig.instanceId,
        displayName: "Shared fixture",
        enabled: true,
        driverKind: adapter.driver,
        continuationIdentity: {
          driverKind: adapter.driver,
          continuationKey: "shared-private-account-revision",
        },
        orchestrationAdapter: adapter,
        get snapshot(): never {
          throw new Error("Review must not probe an account or model catalog");
        },
        get textGeneration(): never {
          throw new Error("Review must not use text generation");
        },
      };
      if (changing)
        Object.defineProperty(instance, "auth", {
          value: { isChangingCredentials: Effect.succeed(true) },
        });
      rig.instances.set(rig.instanceId, instance);
      const registry = AdapterRegistry.layerFromProviderInstanceRegistry;
      const stores = Layer.mergeAll(EventStore.layer, ProjectionStore.layer);
      const sink = EventSink.layer.pipe(Layer.provide(stores));
      const ingestor = Ingestor.layer.pipe(
        Layer.provide(Layer.mergeAll(sink, stores, IdAllocator.layer, Executor.layer)),
      );
      const mcpLayer = Layer.effect(
        McpSessions.McpSessionRegistry,
        McpSessions.__testing.make(),
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HttpServer.HttpServer, {
              address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
              serve: () => Effect.void,
            }),
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(
                C.EnvironmentId.make("synthetic-review-environment"),
              ),
              getDescriptor: Effect.die("Review does not inspect environment metadata"),
            }),
          ),
        ),
      );
      const manager = Layer.effect(
        Manager.ProviderSessionManagerV2,
        Effect.gen(function* () {
          builds++;
          return yield* Manager.ProviderSessionManagerV2;
        }),
      ).pipe(
        Layer.provide(
          Manager.layer.pipe(
            Layer.provide(
              Layer.mergeAll(registry, stores, sink, ingestor, IdAllocator.layer, mcpLayer),
            ),
          ),
        ),
      );
      class ChatOwner extends Context.Service<
        ChatOwner,
        Manager.ProviderSessionManagerV2["Service"]
      >()("t3/review/ReviewSettingsService.test/ChatOwner") {}
      const chatOwner = Layer.effect(ChatOwner, Manager.ProviderSessionManagerV2);
      const transport = Layer.succeed(Host.ReviewMcpTransport, {
        listen: (callback) =>
          Effect.sync(() => {
            handler = callback;
            return {
              endpoint: "http://127.0.0.1:49101/mcp",
              token: "synthetic-task-token",
              privateValues: [],
              allocatedValues: [],
              close: Effect.void,
              failure: Effect.never,
            };
          }),
      });
      const scannerIO: Scanner.ScannerProcessIO["Service"] = {
        acquire: () =>
          Effect.sync(() => {
            let scanned = "";
            return {
              writeInput: (bytes) =>
                Effect.sync(() => {
                  scanned += Buffer.from(bytes).toString("utf8");
                }),
              closeInput: () => Effect.void,
              stdout: Stream.unwrap(
                Effect.sync(() =>
                  Stream.make(
                    Buffer.from(
                      diagnosticComposition && scanned.includes(diagnosticKey)
                        ? Result.canonicalJson([
                            { RuleID: "fixture-rule", Match: diagnosticKey, Secret: diagnosticKey },
                          ])
                        : "[]",
                    ),
                  ),
                ),
              ),
              stderr: Stream.empty,
              terminate: () => Effect.void,
              kill: () => Effect.void,
              closed: Effect.succeed({ exitCode: 0 }),
            };
          }),
      };
      const diagnosticCommands: Containers.DockerCommands["Service"] = {
        run: (args) =>
          Effect.sync(() => {
            const stdout =
              args[0] === "run"
                ? Result.canonicalJson({
                    version: "1.181.0",
                    results: [
                      {
                        check_id: "vibe-sec.node-eval",
                        path: "/snapshot/app.ts",
                        start: { line: 1, col: 1 },
                        end: { line: 1, col: 12 },
                        extra: {
                          message: `Scanner lead ${diagnosticKey}`,
                          severity: "ERROR",
                          lines: "eval(input)",
                        },
                      },
                    ],
                    errors: [],
                    paths: {
                      scanned: ["/snapshot/app.ts"],
                      skipped: [{ path: "/snapshot/binary.dat", reason: "binary" }],
                    },
                  })
                : "";
            return {
              exitCode: 0,
              termination: "exited" as const,
              stdout: {
                data: Buffer.from(stdout),
                bytes: Buffer.byteLength(stdout),
                truncated: false,
              },
              stderr: { data: new Uint8Array(), bytes: 0, truncated: false },
            };
          }),
      };
      const ports = Layer.mergeAll(
        registry,
        manager,
        stores,
        sink,
        IdAllocator.layer,
        ingestor,
        mcpLayer,
        ...(diagnosticComposition
          ? [Layer.succeed(Containers.DockerCommands, diagnosticCommands)]
          : []),
        Layer.succeed(Scanner.ScannerProcessIO, scannerIO),
        Layer.succeed(PreparationConfiguration.PreparationConfiguration, {
          resolve: (execution) => Effect.succeed(PreparationRig.qualified(execution)),
          declarations: () => Effect.succeed([]),
        }),
        Application.sourceReaderLayer,
        transport,
        Layer.succeed(Responses.ResponsesHttp, { post: () => Effect.die("No direct dispatch") }),
        Layer.succeed(Messages.MessagesHttp, { post: () => Effect.die("No direct dispatch") }),
        Layer.succeed(Chat.ChatHttp, { post: () => Effect.die("No direct dispatch") }),
        Native.unverifiedPolicyLayer,
        Layer.succeed(Native.NativeProcess, {
          run: () => Effect.die("No historical runtime dispatch"),
        }),
      );
      let serverStarts = 0;
      let serverStops = 0;
      const canonical = native
        ? ProviderInstanceRegistryMutableLayer({
            drivers: [OpenCodeDriver],
            configMap: {
              [rig.instanceId]: {
                driver: C.ProviderDriverKind.make("opencode"),
                enabled: true,
                config: { binaryPath: rig.executable },
              },
            },
          }).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                rig.serverSettingsLayer,
                rig.configLayer,
                IdAllocator.layer,
                Layer.succeed(
                  ProviderEventLoggers.ProviderEventLoggers,
                  ProviderEventLoggers.NoOpProviderEventLoggers,
                ),
                Layer.succeed(HttpClient.HttpClient, native.http),
                Layer.succeed(HostProcessEnvironment, { HOME: rig.osHome, PATH: rig.directory }),
                BackgroundPolicy.layer.pipe(
                  Layer.provide(
                    Layer.mergeAll(
                      rig.serverSettingsLayer,
                      Layer.effect(HostPower.HostPowerMonitor, HostPower.make()),
                    ),
                  ),
                ),
                Layer.succeed(OpenCodeRuntime.OpenCodeRuntime, {
                  runOpenCodeCommand: () =>
                    Effect.succeed({ stdout: "opencode v2.0.18", stderr: "", code: 0 }),
                  startOpenCodeServerProcess: (start) =>
                    Effect.gen(function* () {
                      serverStarts++;
                      yield* Effect.addFinalizer(() =>
                        Effect.sync(() => {
                          serverStops++;
                        }),
                      );
                      const version = start.verify
                        ? yield* start.verify("http://review.fixture")
                        : "2.0.18";
                      return {
                        url: "http://review.fixture",
                        version,
                        isRunning: Effect.succeed(true),
                        exitCode: Effect.never,
                      };
                    }),
                  connectToOpenCodeServer: () => Effect.die("No 1.x or external server connection"),
                  createOpenCodeSdkClient: () => {
                    throw new Error("No 1.x SDK client");
                  },
                  loadOpenCodeInventory: () => Effect.die("No 1.x inventory"),
                  loadOpenCodeSkills: () => Effect.die("No 1.x skills"),
                  loadInventoryFromCli: () => Effect.die("No CLI inventory"),
                  loadSkillsFromCli: () => Effect.die("No CLI skills"),
                }),
              ),
            ),
          )
        : undefined;
      const foundation = canonical ? rig.baseLayer.pipe(Layer.provideMerge(canonical)) : rig.layer;
      const graph = Layer.mergeAll(Application.layer, chatOwner).pipe(
        Layer.provideMerge(ports),
        Layer.provideMerge(foundation),
      );
      yield* Effect.gen(function* () {
        sharedManager = yield* ChatOwner;
        expect(yield* Manager.ProviderSessionManagerV2).toBe(sharedManager);
        if (nativeComposition) {
          const canonical = yield* Instances.ProviderInstanceRegistry;
          expect(yield* canonical.listUnavailable).toEqual([]);
          expect(canonical.streamChanges).toBeDefined();
          const instance = yield* canonical.getInstance(rig.instanceId);
          expect(instance?.driverKind).toBe("opencode");
          const registered = yield* (yield* AdapterRegistry.ProviderAdapterRegistryV2).get(
            rig.instanceId,
          );
          // The registry wraps open admission; the underlying driver operations remain shared.
          expect(registered.getCapabilities).toBe(instance?.orchestrationAdapter.getCapabilities);
        }
        const settings = yield* Settings.ReviewSettingsService;
        const configuration = yield* Configuration.ReviewConfigurationStore;
        const store = yield* Reviews.ReviewStore;
        bridgeStore = store;
        const serverSettings = yield* ServerSettings.ServerSettingsService;
        yield* serverSettings.updateProviderInstance({
          operation: "upsert",
          instanceId: rig.instanceId,
          instance: {
            driver: adapter.driver,
            enabled: true,
            config: nativeComposition ? { binaryPath: rig.executable } : {},
          },
        });
        const canonicalMutator = Option.getOrUndefined(
          yield* Effect.serviceOption(InstanceMutator.ProviderInstanceRegistryMutator),
        );
        if (nativeComposition) {
          if (!canonicalMutator)
            return yield* Effect.die("Canonical registry mutator is missing from the composition.");
          yield* canonicalMutator.reconcile((yield* serverSettings.getSettings).providerInstances);
        }
        const assertCanonicalRemoval = Effect.gen(function* () {
          if (!nativeComposition) return;
          const canonical = yield* Instances.ProviderInstanceRegistry;
          const mutator = canonicalMutator;
          if (!mutator)
            return yield* Effect.die("Canonical registry mutator is missing from the composition.");
          const changed = yield* canonical.subscribeChanges;
          const before = countOpens();
          yield* serverSettings.updateProviderInstance({
            operation: "remove",
            instanceId: rig.instanceId,
          });
          yield* mutator.reconcile((yield* serverSettings.getSettings).providerInstances);
          yield* PubSub.take(changed);
          expect(yield* canonical.getInstance(rig.instanceId)).toBeUndefined();
          expect(
            (yield* (yield* AdapterRegistry.ProviderAdapterRegistryV2)
              .get(rig.instanceId)
              .pipe(Effect.result))._tag,
          ).toBe("Failure");
          expect(serverStops).toBe(serverStarts);
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: {
              driver: C.ProviderDriverKind.make("unavailable-fixture-driver"),
              enabled: true,
              config: {},
            },
          });
          yield* mutator.reconcile((yield* serverSettings.getSettings).providerInstances);
          yield* PubSub.take(changed);
          expect(yield* canonical.listUnavailable).toHaveLength(1);
          expect(yield* canonical.listInstances).toEqual([]);
          expect(countOpens()).toBe(before);
        });
        const saved = yield* settings.saveConnection({
          kind: "t3-provider",
          providerInstanceId: rig.instanceId,
          reviewProfileId: "opencode-2-review-v1",
          nativeContract: "native-trusted-host-v1",
          label: "Shared instance",
        });
        let fallbackConnection = diagnosticComposition
          ? yield* settings.saveConnection(direct)
          : yield* settings.saveConnection({
              kind: "t3-provider",
              providerInstanceId: rig.instanceId,
              reviewProfileId: "opencode-2-review-v1",
              nativeContract: "native-trusted-host-v1",
              label: "Explicit fallback",
            });
        if (diagnosticComposition)
          fallbackConnection = yield* settings.putCredential(fallbackConnection.id, diagnosticKey);
        const route = {
          connectionId: saved.id,
          model: "opencode-go/exact-model",
          options: {},
          nativeContract: "native-trusted-host-v1" as const,
          fallback: {
            connectionId: fallbackConnection.id,
            model: "opencode-go/exact-fallback",
            options: {},
            ...(diagnosticComposition ? {} : { nativeContract: "native-trusted-host-v1" as const }),
          },
        };
        const selectedRoute = fallback ? { ...route.fallback, fallback: null } : route;
        const execution = diagnosticComposition
          ? { ...PreparationRig.execution, runtime }
          : PreparationRig.execution;
        yield* configuration.putExecution(execution);
        const profile = yield* settings.saveProfile({
          securityMethod: "current",
          id: C.ProfileId.make("shared-manager-profile"),
          expectedVersion: 0,
          executionId: PreparationRig.execution.id,
          routes: { discovery: route, investigation: route, challenge: route, reporting: route },
          limits: {
            jobMs: 90000,
            taskMs: 60000,
            checkMs: 60000,
            preparationMs: 60000,
            modelRequests: 6,
            interventionsPerCandidate: 8,
          },
        });
        const job = yield* decodeCompositionJob({
          id: "shared-review",
          state: "queued",
          snapshotId: "shared-snapshot",
          baseSnapshotId: "shared-snapshot",
          profile,
          cancellationReason: null,
          input: {
            repositoryId: "shared-repo",
            mode: "automatic",
            input: { kind: "saved", baseRef: "base" },
            profileId: profile.id,
            profileVersion: profile.version,
            requirements: [
              {
                id: "shared-requirement",
                source: "owner",
                revision: "1",
                text: "Review the prepared fixture",
                digest: Result.digest("Review the prepared fixture"),
              },
            ],
            exclusions: [],
            limits: null,
            targetProfileId: null,
            nativeContractIntent: "native-trusted-host-v1",
          },
        });
        const sourceRoot = `${rig.directory}/composition-source`;
        const files = diagnosticComposition
          ? [
              { path: "app.ts", bytes: Buffer.from("eval(input)\n") },
              { path: "binary.dat", bytes: Buffer.from([0, 255, 1]) },
              { path: "package.json", bytes: Buffer.from("{}") },
            ]
          : [];
        if (diagnosticComposition) {
          yield* Effect.promise(() => NodeFSP.mkdir(sourceRoot));
          for (const file of files)
            yield* Effect.promise(() =>
              NodeFSP.writeFile(`${sourceRoot}/${file.path}`, file.bytes),
            );
        }
        yield* store.putSnapshot(
          yield* decodeCompositionSnapshot({
            id: job.snapshotId,
            repositoryId: "shared-repo",
            root: diagnosticComposition ? sourceRoot : "/synthetic/source",
            baseCommit: "base",
            headCommit: null,
            files: files.map((file) => ({
              path: file.path,
              digest: NodeCrypto.createHash("sha256").update(file.bytes).digest("hex"),
              mode: 420,
              kind: "file",
            })),
            requirementsDigest: "requirements",
            configDigest: "configuration",
          }),
        );
        yield* store.accept(job, "owner", "shared-receipt", "shared-digest");
        yield* store.updateJob(job.id, { state: "running" });
        yield* store.appendNext(job.id, {
          type: "execution.selected",
          handler: "information",
          intentId: "execution-selection",
          at: DateTime.formatIso(DateTime.makeUnsafe(0)),
          payload: { identity: PreparationRig.execution.id },
        });
        yield* store.appendNext(job.id, {
          type: "review.start",
          handler: "dispatch",
          intentId: "review-pipeline",
          at: DateTime.formatIso(DateTime.makeUnsafe(0)),
          payload: { operation: "review.pipeline", executionIdentity: PreparationRig.execution.id },
        });
        const task = yield* decodeCompositionTask({
          id: "shared-task",
          reviewId: job.id,
          snapshotId: job.snapshotId,
          role: "discovery",
          route: selectedRoute,
          remaining: profile.limits,
          contextArtifactIds: [],
        });
        yield* store.putTask(task);
        yield* Tools.bindTaskFocus(store, task, []);
        const now = yield* Clock.currentTimeMillis;
        yield* store.appendNext(job.id, {
          type: "task.dispatch",
          handler: "dispatch",
          intentId: `task:${task.id}`,
          at: DateTime.formatIso(DateTime.makeUnsafe(now)),
          payload: {
            taskId: task.id,
            role: task.role,
            attemptId: "shared-attempt",
            deadline: now + 60000,
          },
        });
        yield* store.putAttempt({
          id: "shared-attempt",
          taskId: task.id,
          state: "running",
          requestDigest: Result.digest(Result.canonicalJson(task)),
          remoteStop: "unknown",
        });
        const session = yield* Preparation.SecretPreparationFactory.pipe(
          Effect.flatMap((factory) => factory.open(job, PreparationRig.qualified(execution))),
          Effect.provide(PreparationRig.sessionLayer(new Map(), scannerIO)),
        );
        const signal = yield* Effect.abortSignal;
        const modelInput = yield* Input.ModelInput.pipe(
          Effect.provide(
            Input.layer(task, {
              taskId: task.id,
              window: {
                taskId: task.id,
                taskDeadline: now + 60000,
                jobDeadline: now + 60000,
                preparationDeadline: now + 60000,
              },
              signal,
              inputOwned: { retainUntil: () => Effect.void },
            }),
          ),
          Effect.provideService(Preparation.SecretPreparation, session),
          Effect.provideService(Source.SourceAccess, {
            read: () => Effect.die("No source read"),
            search: () => Effect.die("No source search"),
          }),
        );
        if (binding === "changed") {
          const changed = Object.create(instance) as ProviderInstance;
          Object.defineProperty(changed, "continuationIdentity", {
            value: { driverKind: adapter.driver, continuationKey: "new-account-binding" },
          });
          rig.instances.set(rig.instanceId, changed);
        } else if (binding === "removed") rig.instances.delete(rig.instanceId);
        else if (binding === "retired") yield* settings.retireConnection(saved.id);
        const resolver = yield* Resolver.ReviewRunnerResolver;
        const result = yield* Effect.result(
          resolver
            .run(task, { invoke: () => Effect.die("No tool call") }, signal, modelInput, {
              retainUntil: () => Effect.void,
            })
            .pipe(
              Effect.provideService(Runner.RequestBudget, {
                reserve: (current, kind) => store.reserveRequest(current, kind).pipe(Effect.asVoid),
              }),
            ),
        );
        expect(result._tag === "Failure" ? result.failure.code : result.success.status).toBe(
          binding !== "unchanged"
            ? "T3_BINDING_UNAVAILABLE"
            : !qualified
              ? "CONNECTION_UNAVAILABLE"
              : changing
                ? "uncertain"
                : "completed",
        );
        expect(builds).toBe(1);
        if (!qualified || changing || binding !== "unchanged") {
          expect(countOpens()).toBe(0);
          if (!qualified || binding !== "unchanged") expect(handler).toBeUndefined();
          expect(rig.credentialAcquisitions()).toBe(0);
          return;
        }
        if (result._tag !== "Success") return;
        expect(result.success.providerReview).toMatchObject({
          actualModel: selectedRoute.model,
          connectionId: selectedRoute.connectionId,
          initialization: "accepted",
          dispatchCount: 1,
          ownedSession: "stopped",
          internalRequests: "unknown",
          cost: "unknown",
        });
        if (native)
          expect(
            native.requests.find((request) => request.path === "/api/session")?.body.model,
          ).toEqual({ providerID: "opencode-go", id: "exact-model" });
        else
          expect(selections).toEqual([
            { instanceId: rig.instanceId, model: selectedRoute.model, options: [] },
          ]);
        expect(countOpens()).toBe(1);
        expect(builds).toBe(1);
        if (diagnosticComposition) expect(rig.credentialAcquisitions()).toBeGreaterThan(0);
        else expect(rig.credentialAcquisitions()).toBe(0);
        const chatThreadId = C.ThreadId.make("task6-sibling-chat");
        const chatSessionId = C.ProviderSessionId.make("task6-sibling-provider");
        const chatModel = C.ModelSelection.make({
          instanceId: rig.instanceId,
          model: "opencode-go/model",
        });
        const chatPolicy = {
          runtimeMode: "full-access" as const,
          interactionMode: "default" as const,
          cwd: rig.directory,
        };
        let chat:
          | import("../orchestration-v2/ProviderAdapter.ts").ProviderAdapterV2SessionRuntime
          | undefined;
        let chatThread: C.OrchestrationV2ProviderThread | undefined;
        let chatNativeId = "";
        let chatCredential = "";
        const chatEvent = yield* Deferred.make<void>();
        const chatClosed = yield* Deferred.make<void>();
        if (cancellationComposition) {
          const allocator = yield* IdAllocator.IdAllocatorV2;
          const now = yield* DateTime.now;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: yield* allocator.allocate.event({ threadId: chatThreadId }),
                type: "thread.created",
                threadId: chatThreadId,
                occurredAt: now,
                payload: {
                  createdBy: "user",
                  creationSource: "web",
                  id: chatThreadId,
                  projectId,
                  title: "Synthetic sibling chat",
                  providerInstanceId: rig.instanceId,
                  modelSelection: chatModel,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  activeProviderThreadId: null,
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: chatThreadId,
                  },
                  forkedFrom: null,
                  createdAt: now,
                  updatedAt: now,
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  lastVisitedAt: null,
                  deletedAt: null,
                },
              },
            ],
          });
          chat = yield* sharedManager!.open({
            threadId: chatThreadId,
            providerSessionId: chatSessionId,
            modelSelection: chatModel,
            runtimePolicy: chatPolicy,
          });
          chatThread = yield* chat.ensureThread({
            threadId: chatThreadId,
            modelSelection: chatModel,
            runtimePolicy: chatPolicy,
          });
          const nativeId = chatThread.nativeThreadRef?.nativeId;
          if (nativeId == null)
            return yield* Effect.die("The synthetic chat has no native thread identifier.");
          chatNativeId = nativeId;
          const subscription = yield* chat.subscribeEvents!;
          yield* Stream.runForEach(subscription.events, (event) =>
            event.type === "provider_thread.updated" &&
            event.providerThread.nativeMetadata?.modelSelection?.model === "opencode-go/chat-after"
              ? Deferred.succeed(chatEvent, undefined).pipe(Effect.asVoid)
              : Effect.void,
          ).pipe(Effect.ensuring(Deferred.succeed(chatClosed, undefined)), Effect.forkScoped);
          chatCredential = McpProviderSession.readMcpProviderSession(
            chatThreadId,
          )!.authorizationHeader.replace(/^Bearer\s+/, "");
          expect(
            yield* (yield* McpSessions.McpSessionRegistry).resolve(chatCredential),
          ).toMatchObject({ threadId: chatThreadId });
        }
        if (engine) {
          yield* store.updateJob(job.id, { state: "completed" });
          const engineJob = { ...job, id: C.ReviewId.make("shared-engine-review") };
          yield* store.accept(engineJob, "owner", "shared-engine-receipt", "shared-engine-digest");
          yield* store.appendNext(engineJob.id, {
            type: "execution.selected",
            handler: "information",
            intentId: "execution-selection",
            at: DateTime.formatIso(yield* DateTime.now),
            payload: { identity: PreparationRig.execution.id },
          });
          yield* store.appendNext(engineJob.id, {
            type: "review.start",
            handler: "dispatch",
            intentId: "review-pipeline",
            at: DateTime.formatIso(yield* DateTime.now),
            payload: {
              operation: "review.pipeline",
              executionIdentity: PreparationRig.execution.id,
            },
          });
          const service = yield* Engine.AutomatedReviewService;
          yield* service.dispatchPending();
          if (cancellationComposition) {
            yield* Deferred.await(reviewStarted);
            const reviewOwner: C.ReviewPrincipal = {
              id: "owner",
              repositories: ["shared-repo"],
              scopes: ["read", "cancel", "evidence"],
            };
            yield* service.cancel(engineJob.id, reviewOwner, "Owner cancelled synthetic review.");
            yield* Deferred.await(native!.blocked);
            expect(Option.getOrUndefined(yield* sharedManager!.get(chatSessionId))).toBe(chat);
            expect(
              yield* (yield* McpSessions.McpSessionRegistry).resolve(chatCredential),
            ).toMatchObject({ threadId: chatThreadId });
            expect(yield* Deferred.isDone(chatClosed)).toBe(false);
            const queuedJob = { ...engineJob, id: C.ReviewId.make("shared-queued-review") };
            yield* store.accept(
              queuedJob,
              "owner",
              "shared-queued-receipt",
              "shared-queued-digest",
            );
            yield* store.appendNext(queuedJob.id, {
              type: "review.start",
              handler: "dispatch",
              intentId: "review-pipeline",
              at: DateTime.formatIso(yield* DateTime.now),
              payload: {
                operation: "review.pipeline",
                executionIdentity: PreparationRig.execution.id,
              },
            });
            yield* service.dispatchPending();
            expect(yield* store.listTasks(queuedJob.id)).toEqual([]);
            expect((yield* store.get(engineJob.id))?.state).toBe("cancelling");
            const lateTool = yield* handler!({
              method: "POST",
              path: "/mcp",
              origin: undefined,
              authorization: cancelledToolAuthorization,
              body: Stream.make(
                Buffer.from(
                  Result.canonicalJson({
                    jsonrpc: "2.0",
                    id: "late",
                    method: "tools/call",
                    params: {
                      name: "snapshot_read",
                      arguments: { snapshot: "task", path: "app.ts" },
                    },
                  }),
                ),
              ),
            });
            expect(lateTool.status).toBe(403);
            yield* native!.emit("session.text.ended", {
              sessionID: cancellingSession,
              assistantMessageID: "msg_answer",
              ordinal: 0,
              text: Result.canonicalJson({
                role: "discovery",
                candidates: [],
                reviewedPaths: [],
                unreviewedPaths: [],
              }),
            });
            yield* native!.emit("session.tool.success", {
              sessionID: cancellingSession,
              assistantMessageID: "msg_answer",
              id: "call_owned",
              content: [{ type: "text", text: "owned result" }],
              executed: true,
            });
            yield* native!.emit("session.execution.interrupted", {
              sessionID: cancellingSession,
              reason: "user",
            });
            yield* native!.drainEvents;
            native!.setActive(false);
            expect(yield* store.listTasks(queuedJob.id)).toEqual([]);
            yield* Deferred.succeed(native!.release, undefined);
            yield* service.drain();
            expect((yield* store.get(engineJob.id))?.state).toBe("cancelled");
            expect((yield* store.get(queuedJob.id))?.state).toBe("completed");
            const cancelledTasks = yield* store.listTasks(engineJob.id);
            expect(cancelledTasks).toHaveLength(1);
            expect(
              yield* store.getArtifact(C.ArtifactId.make(`role-output-${cancelledTasks[0]!.id}`)),
            ).toBeNull();
            expect(
              (yield* store.events(engineJob.id)).some((event) => event.type === "task.completed"),
            ).toBe(false);
            expect((yield* store.listAttempts(engineJob.id))[0]).toMatchObject({
              state: "cancelled",
              remoteStop: "unknown",
              providerReview: {
                ownedSession: "stopped",
                pendingOwnedWork: "none",
                toolsDrained: "drained",
                remoteStop: "unknown",
                descendants: "unknown",
                internalRequests: "unknown",
                cost: "unknown",
              },
            });
            expect(Option.getOrUndefined(yield* sharedManager!.get(chatSessionId))).toBe(chat);
            expect(
              yield* (yield* McpSessions.McpSessionRegistry).resolve(chatCredential),
            ).toMatchObject({ threadId: chatThreadId });
            expect(yield* Deferred.isDone(chatClosed)).toBe(false);
            expect(serverStarts).toBe(1);
            expect(serverStops).toBe(0);
            expect(yield* Deferred.isDone(chatEvent)).toBe(false);
            yield* native!.emit("session.model.selected", {
              sessionID: chatNativeId,
              model: { providerID: "opencode-go", id: "chat-after", variant: "default" },
            });
            yield* native!.drainEvents;
            yield* Deferred.await(chatEvent);
            yield* chat!.ensureThread({
              threadId: chatThreadId,
              existingProviderThread: chatThread!,
              modelSelection: chatModel,
              runtimePolicy: chatPolicy,
            });
            expect(
              native!.requests.some(
                (request) =>
                  request.method === "GET" && request.path === `/api/session/${chatNativeId}`,
              ),
            ).toBe(true);
            expect(
              native!.requests.filter(
                (request) =>
                  request.path.includes(chatNativeId) &&
                  (request.method === "DELETE" || request.path.endsWith("/interrupt")),
              ),
            ).toEqual([]);
            yield* sharedManager!.close(chatSessionId);
            yield* Deferred.await(chatClosed);
            expect(Option.isNone(yield* sharedManager!.get(chatSessionId))).toBe(true);
            expect(
              yield* (yield* McpSessions.McpSessionRegistry).resolve(chatCredential),
            ).toBeUndefined();
            const ownedSessions = native!.requests
              .filter((request) => request.method === "POST" && request.path === "/api/session")
              .map((request) => request.body.id);
            const ownedMcp = new Set(
              native!.requests
                .filter(
                  (request) =>
                    request.method === "PUT" && request.path.startsWith("/api/experimental/mcp/"),
                )
                .map((request) => request.path),
            );
            const cleanup = native!.requests.filter(
              (request) => request.method === "DELETE" || request.path.endsWith("/interrupt"),
            );
            expect(
              cleanup.some(
                (request) => request.path === `/api/session/${cancellingSession}/interrupt`,
              ),
            ).toBe(true);
            expect(
              cleanup.some(
                (request) =>
                  request.path === `/api/session/${cancellingSession}` &&
                  request.method === "DELETE",
              ),
            ).toBe(true);
            expect(
              cleanup.every(
                (request) =>
                  ownedMcp.has(request.path) ||
                  ownedSessions.some(
                    (id) =>
                      request.path === `/api/session/${id}` ||
                      request.path === `/api/session/${id}/interrupt`,
                  ),
              ),
            ).toBe(true);
            expect(
              native!.requests.some(
                (request) =>
                  request.path.includes("ses_sibling") || request.path.endsWith("/mcp/sibling"),
              ),
            ).toBe(false);
            yield* assertCanonicalRemoval;
            return;
          }
          yield* service.drain();
          const attempts = yield* store.listAttempts(engineJob.id);
          if (diagnosticComposition) {
            expect(
              native!.requests.filter((request) => request.path.endsWith("/prompt")),
            ).toHaveLength(engine === "triage" ? 4 : 5);
            const prompts = seenPrompts.slice(1);
            expect(prompts.map((prompt) => prompt.role)).toEqual(
              engine === "triage"
                ? ["discovery", "investigation", "reporting"]
                : ["discovery", "investigation", "investigation", "reporting"],
            );
            expect(prompts[0]?.text).not.toContain("scanner-lead");
            expect(prompts.find((prompt) => prompt.role === "investigation")?.text).toContain(
              "scanner-lead",
            );
            expect(prompts.find((prompt) => prompt.role === "investigation")?.text).toContain(
              "vibe-sec.node-eval",
            );
            const binary = toolReplies.find((entry) => entry.kind === "binary")!.reply;
            expect(binary.status).toBe(200);
            expect(Result.canonicalJson(binary.body)).toContain("unsupported-content");
            expect(Result.canonicalJson(binary.body)).not.toContain("AP8B");
            for (const entry of toolReplies.filter((entry) => entry.kind !== "binary")) {
              expect(entry.reply.status).toBe(400);
              expect(entry.reply.body).toMatchObject({ error: expect.anything() });
            }
            for (const spelling of Guard.credentialSpellings(diagnosticKey))
              for (const prompt of prompts) expect(prompt.text).not.toContain(spelling);
            expect(yield* store.listCandidates(engineJob.id)).toEqual([]);
            const events = yield* store.events(engineJob.id);
            expect(events.some((event) => event.type === "diagnostic.leads")).toBe(true);
            expect(
              events
                .filter((event) => event.type === "review.limited")
                .map((event) => event.payload.code),
            ).toEqual(expect.arrayContaining(["DIAGNOSTIC_PARTIAL", "PREPARATION_SCOPE_WITHHELD"]));
            expect((yield* store.get(engineJob.id))?.state).toBe("partial");
            expect(attempts).toHaveLength(engine === "triage" ? 3 : 4);
            if (engine === "triage")
              expect(attempts.every((attempt) => attempt.state === "completed")).toBe(true);
            expect(
              attempts.every(
                (attempt) =>
                  attempt.providerReview?.internalRequests === "unknown" &&
                  attempt.providerReview.cost === "unknown",
              ),
            ).toBe(true);
            const retained = [];
            for (const event of events.filter((event) => event.type === "diagnostic.retained")) {
              const id = yield* decodeCompositionArtifactId(event.payload.artifactId);
              retained.push(yield* store.getArtifact(id));
            }
            expect(Result.canonicalJson(retained)).toContain("No lockfile");
            expect(Result.canonicalJson(retained)).not.toContain(diagnosticKey);
            const report = yield* store.getArtifact(
              C.ArtifactId.make(`review-report-${engineJob.id}`),
            );
            expect(report?.kind).toBe("review-report");
            expect(decodeCompositionReport(report?.content.content)).toEqual({
              state: "partial",
              findings: [],
            });
            yield* assertCanonicalRemoval;
            return;
          }
          if (engine !== true) {
            expect(attempts).toHaveLength(1);
            expect(attempts[0]?.state).toBe("uncertain");
            expect(attempts[0]?.providerReview).toMatchObject({
              ownedSession: "stopped",
              pendingOwnedWork: "none",
              toolsDrained: "drained",
              internalRequests: "unknown",
              cost: "unknown",
            });
            const tasks = yield* store.listTasks(engineJob.id);
            expect(tasks).toHaveLength(1);
            expect(
              yield* store.getArtifact(C.ArtifactId.make(`role-output-${tasks[0]!.id}`)),
            ).toBeNull();
            const events = yield* store.events(engineJob.id);
            expect(events.some((event) => event.type === "task.completed")).toBe(false);
            const refusal = events.find((event) => event.type === "task.limited");
            expect(refusal?.payload).toMatchObject({
              remoteStop: "unknown",
              usage: {
                controllableDispatches: 1,
                nativeInternalRequests: "unknown",
                nativeCost: "unknown",
                inputTokens: null,
                outputTokens: null,
              },
            });
            expect(Result.canonicalJson(refusal?.payload)).not.toMatch(
              /foreign\/claimed-model|bindingIdentity|connectionIdentity/,
            );
            expect(countOpens()).toBe(2);
            return;
          }
          expect(attempts[0]?.providerReview).toMatchObject({
            initialization: "accepted",
            terminal: "completed",
            ownedSession: "stopped",
            pendingOwnedWork: "none",
            toolsDrained: "drained",
          });
          expect(
            (yield* store.get(engineJob.id))?.state,
            Result.canonicalJson(
              (yield* store.events(engineJob.id))
                .filter((event) => event.type === "task.limited")
                .map((event) => event.payload.code),
            ),
          ).toBe("completed");
          expect(attempts).toHaveLength(2);
          expect(attempts.every((attempt) => attempt.state === "completed")).toBe(true);
          for (const task of yield* store.listTasks(engineJob.id))
            expect(
              yield* store.getArtifact(C.ArtifactId.make(`role-output-${task.id}`)),
            ).toMatchObject({ kind: "role-artifact", content: { role: task.role } });
          expect(
            yield* store.getArtifact(C.ArtifactId.make(`review-report-${engineJob.id}`)),
          ).toMatchObject({ kind: "review-report" });
          expect(countOpens()).toBe(3);
        }
      }).pipe(
        Effect.ensuring(native ? Deferred.succeed(native.release, undefined) : Effect.void),
        Effect.provide(graph),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        Effect.provideService(
          ProviderReview.ReviewQualifications,
          qualified
            ? [
                {
                  driver: adapter.driver,
                  runtimeVersion: native ? "2.0.18" : "fixture-2",
                  model: fallback ? "opencode-go/exact-fallback" : "opencode-go/exact-model",
                  role: "discovery",
                  profileId: "opencode-2-review-v1",
                  evidenceId: "synthetic-only",
                },
                ...(diagnosticComposition
                  ? [
                      {
                        driver: adapter.driver,
                        runtimeVersion: "2.0.18",
                        model: "opencode-go/exact-model",
                        role: "investigation" as const,
                        profileId: "opencode-2-review-v1",
                        evidenceId: "synthetic-only-investigation",
                      },
                    ]
                  : []),
                ...(engine
                  ? [
                      {
                        driver: adapter.driver,
                        runtimeVersion: native ? "2.0.18" : "fixture-2",
                        model: "opencode-go/exact-model",
                        role: "reporting" as const,
                        profileId: "opencode-2-review-v1",
                        evidenceId: "synthetic-only-reporting",
                      },
                    ]
                  : []),
              ]
            : [],
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.layer(NodeServices.layer)("review owner settings", (it) => {
  it.effect(
    "T3 bindings accept enabled legacy default instances and honor explicit overrides",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        const instanceId = C.ProviderInstanceId.make("opencode");
        const driver = C.ProviderDriverKind.make("opencode");
        const instance = Object.create(rig.nativeInstance) as ProviderInstance;
        Object.defineProperties(instance, {
          instanceId: { value: instanceId },
          driverKind: { value: driver },
          continuationIdentity: {
            value: { driverKind: driver, continuationKey: "legacy-default-account" },
          },
        });
        rig.instances.set(instanceId, instance);
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const serverSettings = yield* ServerSettings.ServerSettingsService;
          yield* serverSettings.updateSettings({ providers: { opencode: { enabled: true } } });
          expect((yield* serverSettings.getSettings).providerInstances[instanceId]).toBeUndefined();
          const command = {
            kind: "t3-provider",
            providerInstanceId: instanceId,
            reviewProfileId: "opencode-2-review-v1",
            nativeContract: "native-trusted-host-v1",
            label: "Legacy OpenCode",
          } as const;
          const saved = yield* settings.saveConnection(command);
          const original = yield* settings.resolveT3Binding(saved.id);
          expect(
            (yield* settings.status()).connections.find((entry) => entry.id === saved.id)
              ?.availability.code,
          ).toBe("T3_REVIEW_UNQUALIFIED");

          // A streamed registry entry may lag a settings write. Current settings must win.
          yield* serverSettings.updateSettings({ providers: { opencode: { enabled: false } } });
          expect((yield* Effect.flip(settings.resolveT3Binding(saved.id))).code).toBe(
            "T3_BINDING_UNAVAILABLE",
          );
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId,
            instance: { driver, enabled: true, config: {} },
          });
          expect(yield* settings.resolveT3Binding(saved.id)).toEqual(original);
          yield* serverSettings.updateSettings({ providers: { opencode: { enabled: true } } });
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId,
            instance: { driver, enabled: false, config: {} },
          });
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "T3_BINDING_UNAVAILABLE",
          );
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "T3 retained binding refuses account identity drift, removal, disablement and retirement",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const configuration = yield* Configuration.ReviewConfigurationStore;
          const serverSettings = yield* ServerSettings.ServerSettingsService;
          const command = {
            kind: "t3-provider",
            providerInstanceId: rig.instanceId,
            reviewProfileId: "opencode-2-review-v1",
            nativeContract: "native-trusted-host-v1",
            label: "Exact binding",
          } as const;
          const saved = yield* settings.saveConnection(command);
          const original = yield* settings.resolveT3Binding(saved.id);
          const changed = Object.create(rig.nativeInstance) as ProviderInstance;
          Object.defineProperty(changed, "continuationIdentity", {
            value: {
              driverKind: rig.nativeInstance.driverKind,
              continuationKey: "changed-account-canary",
            },
          });
          rig.instances.set(rig.instanceId, changed);
          expect((yield* Effect.flip(settings.resolveT3Binding(saved.id))).code).toBe(
            "T3_BINDING_UNAVAILABLE",
          );
          expect(
            (yield* settings.status()).connections.find((entry) => entry.id === saved.id)?.native,
          ).toMatchObject({ configuration: { code: "T3_BINDING_UNAVAILABLE", status: "limited" } });
          const replacement = yield* settings.saveConnection(command);
          expect(replacement.id).not.toBe(saved.id);
          expect((yield* settings.resolveT3Binding(replacement.id)).bindingIdentity).not.toBe(
            original.bindingIdentity,
          );
          rig.instances.delete(rig.instanceId);
          expect((yield* Effect.flip(settings.resolveT3Binding(saved.id))).code).toBe(
            "T3_BINDING_UNAVAILABLE",
          );
          rig.instances.set(rig.instanceId, rig.nativeInstance);
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: { driver: rig.nativeInstance.driverKind, enabled: false, config: {} },
          });
          expect((yield* Effect.flip(settings.resolveT3Binding(saved.id))).code).toBe(
            "T3_BINDING_UNAVAILABLE",
          );
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: { driver: rig.nativeInstance.driverKind, enabled: true, config: {} },
          });
          expect(yield* settings.resolveT3Binding(saved.id)).toEqual(original);
          yield* settings.retireConnection(saved.id);
          expect((yield* Effect.flip(settings.resolveT3Binding(saved.id))).code).toBe(
            "T3_BINDING_UNAVAILABLE",
          );
          expect(
            (yield* settings.status()).connections.some((entry) => entry.id === saved.id),
          ).toBe(false);
          expect(yield* configuration.getConnection(saved.id)).toEqual({
            value: original,
            retired: true,
          });
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "T3 status distinguishes unqualified local profiles from external and unsupported selections without probing",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        const instance = Object.create(rig.nativeInstance) as ProviderInstance;
        const driver = C.ProviderDriverKind.make("opencode");
        Object.defineProperties(instance, {
          driverKind: { value: driver },
          continuationIdentity: {
            value: { driverKind: driver, continuationKey: "local-native-canary" },
          },
        });
        rig.instances.set(rig.instanceId, instance);
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const serverSettings = yield* ServerSettings.ServerSettingsService;
          const update = (serverUrl: string) =>
            serverSettings.updateProviderInstance({
              operation: "upsert",
              instanceId: rig.instanceId,
              instance: { driver, enabled: true, config: { serverUrl } },
            });
          yield* update("");
          const command = {
            kind: "t3-provider",
            providerInstanceId: rig.instanceId,
            reviewProfileId: "opencode-2-review-v1",
            nativeContract: "native-trusted-host-v1",
            label: "Local T3",
          } as const;
          const saved = yield* settings.saveConnection(command);
          const unsupported = yield* settings.saveConnection({
            ...command,
            reviewProfileId: "future-profile",
          });
          let status = yield* settings.status();
          expect(status.connections.find((entry) => entry.id === saved.id)?.availability.code).toBe(
            "T3_REVIEW_UNQUALIFIED",
          );
          expect(
            status.connections.find((entry) => entry.id === unsupported.id)?.availability.code,
          ).toBe("T3_REVIEW_PROFILE_UNSUPPORTED");
          expect(status.nativeInstances).toContainEqual({
            providerInstanceId: rig.instanceId,
            driver,
            availability: expect.objectContaining({
              code: "T3_REVIEW_UNQUALIFIED",
              status: "limited",
            }),
          });
          yield* update("http://external-private-canary:4096");
          expect((yield* Effect.flip(settings.resolveT3Binding(saved.id))).code).toBe(
            "T3_EXTERNAL_UNSUPPORTED",
          );
          status = yield* settings.status();
          expect(status.connections.find((entry) => entry.id === saved.id)?.availability.code).toBe(
            "T3_EXTERNAL_UNSUPPORTED",
          );
          expect(Result.canonicalJson(status)).not.toMatch(
            /external-private-canary|local-native-canary|bindingIdentity/,
          );
          expect(yield* ProviderReview.ReviewQualifications).toEqual([]);
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("T3 status reports a matching startup qualification as configured", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      const instance = Object.create(rig.nativeInstance) as ProviderInstance;
      const driver = C.ProviderDriverKind.make("opencode");
      Object.defineProperties(instance, {
        driverKind: { value: driver },
        continuationIdentity: {
          value: { driverKind: driver, continuationKey: "local-native-canary" },
        },
      });
      rig.instances.set(rig.instanceId, instance);
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const serverSettings = yield* ServerSettings.ServerSettingsService;
        yield* serverSettings.updateProviderInstance({
          operation: "upsert",
          instanceId: rig.instanceId,
          instance: { driver, enabled: true, config: { serverUrl: "" } },
        });
        const saved = yield* settings.saveConnection({
          kind: "t3-provider",
          providerInstanceId: rig.instanceId,
          reviewProfileId: "opencode-2-review-v1",
          nativeContract: "native-trusted-host-v1",
          label: "Qualified T3",
        });
        const status = yield* settings.status();
        expect(status.connections.find((entry) => entry.id === saved.id)?.availability).toEqual({
          status: "configured",
          code: "T3_REVIEW_QUALIFIED",
          message: expect.any(String),
        });
        expect(status.nativeInstances).toContainEqual({
          providerInstanceId: rig.instanceId,
          driver,
          availability: expect.objectContaining({
            status: "configured",
            code: "T3_REVIEW_QUALIFIED",
          }),
        });
        expect(rig.credentialAcquisitions()).toBe(0);
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(ProviderReview.ReviewQualifications, [
          {
            driver,
            runtimeVersion: "2.2.6",
            model: "opencode-go/deepseek-v4.1-flash",
            role: "discovery",
            profileId: C.ReviewConfigurationId.make("opencode-2-review-v1"),
            evidenceId: C.ReviewConfigurationId.make("manifest-qualification"),
          },
        ]),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect(
    "T3 saves a private immutable instance binding without qualifying or accessing its account",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const command = {
            kind: "t3-provider",
            providerInstanceId: rig.instanceId,
            reviewProfileId: "opencode-2-review-v1",
            nativeContract: "native-trusted-host-v1",
            label: "Shared T3",
          } as const;
          const result = yield* Effect.result(settings.saveConnection(command));
          expect(result._tag).toBe("Success");
          if (result._tag !== "Success") return;
          const saved = result.success;
          const original = (yield* store.getConnection(saved.id))!.value;
          expect(original).toMatchObject({
            ...command,
            bindingIdentity: ProviderReview.bindingIdentity({
              instanceId: rig.instanceId,
              driver: rig.nativeInstance.driverKind,
              continuationKey: rig.nativeInstance.continuationIdentity.continuationKey,
              profileId: command.reviewProfileId,
            }),
            bridgeVersion: "t3-review-bridge-v1",
          });
          expect(saved.availability.status).toBe("limited");
          expect(saved.native).toMatchObject({
            reviewProfileId: command.reviewProfileId,
            credential: { mechanism: "native", status: "unknown" },
          });
          const next = yield* settings.saveConnection(command);
          expect(next.id).not.toBe(saved.id);
          expect((yield* store.getConnection(saved.id))!.value).toEqual(original);
          expect((yield* Effect.flip(settings.putCredential(saved.id, "private-key"))).code).toBe(
            "CREDENTIAL_UNAVAILABLE",
          );
          expect((yield* Effect.flip(settings.removeCredential(saved.id))).code).toBe(
            "CREDENTIAL_UNAVAILABLE",
          );
          const status = yield* settings.status();
          expect(
            status.connections.find((entry) => entry.id === saved.id)?.availability.status,
          ).toBe("limited");
          expect(yield* ProviderReview.ReviewQualifications).toEqual([]);
          expect(Result.canonicalJson([saved, status])).not.toMatch(
            /bindingIdentity|private-continuation-canary|private-config-canary|os-home-canary/,
          );
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "T3 owner input refuses private fields, secrets and unavailable instances before saving",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const command = {
            kind: "t3-provider",
            providerInstanceId: rig.instanceId,
            reviewProfileId: "opencode-2-review-v1",
            nativeContract: "native-trusted-host-v1",
            label: "Shared T3",
          } as const;
          for (const extra of [
            { bindingIdentity: "a".repeat(64) },
            { endpoint: "https://private.invalid" },
            { continuationKey: "private" },
            { executable: "/private/bin" },
          ])
            expect(
              (yield* Effect.flip(settings.saveConnection({ ...command, ...extra }))).code,
            ).toBe("CONFIGURATION_INVALID");
          expect(
            (yield* Effect.flip(settings.saveConnection(command, "private-secret"))).code,
          ).toBe("CREDENTIAL_UNAVAILABLE");
          const limited = {
            ...principal,
            scopes: new Set<C.AuthEnvironmentScope>(["review:write"]),
          };
          expect(
            (yield* Effect.flip(
              settings
                .saveConnection(command)
                .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, limited)),
            )).code,
          ).toBe("FORBIDDEN");
          rig.instances.delete(rig.instanceId);
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "T3_BINDING_UNAVAILABLE",
          );
          expect(yield* store.listConnections()).toEqual([]);
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract saves an immutable unverified selected-host revision without credentials",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const command = {
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native review",
          };
          const result = yield* Effect.result(
            settings.saveConnection(command as unknown as Settings.TrustedReviewConnection),
          );
          expect(result._tag).toBe("Success");
          if (result._tag !== "Success") return;
          const saved = result.success;
          expect(saved.availability.status).toBe("limited");
          expect((yield* store.getConnection(saved.id))?.value).toMatchObject({
            nativeContract: "native-trusted-host-v1",
            executable: rig.executable,
            osHome: rig.osHome,
            configDir: rig.nativeConfigDir,
          });
          const revision = yield* settings.saveConnection(
            command as unknown as Settings.TrustedReviewConnection,
          );
          expect(revision.id).not.toBe(saved.id);
          // Status reads retained facts/declarations only, even after the owned fixture disappears.
          yield* Effect.promise(() => NodeFSP.unlink(rig.executable));
          const retainedStatus = yield* settings.status();
          expect(
            retainedStatus.connections.find((item) => item.id === saved.id)?.native,
          ).toMatchObject({
            credential: { mechanism: "native", status: "unknown" },
            compatibility: [],
            configuration: { code: "NATIVE_BINDING_SAVED" },
          });
          expect(rig.credentialAcquisitions()).toBe(0);
          expect(JSON.stringify([saved, retainedStatus])).not.toMatch(
            /private-config-canary|os-home-canary|private-continuation-canary|private-ordinary-arg|ambient-config-canary|executable/,
          );
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract binding ignores ordinary chat edits but refuses selected-host or executable drift",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const configuration = yield* Configuration.ReviewConfigurationStore;
          const serverSettings = yield* ServerSettings.ServerSettingsService;
          const command = decodeTrustedConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native",
          });
          const saved = yield* settings.saveConnection(command);
          const original = yield* settings.resolveNativeBinding(saved.id);
          expect(original.osHome).not.toBe(original.configDir);
          expect(original.providerBindingIdentity).toMatch(/^[a-f0-9]{64}$/);
          const ordinary = {
            driver: C.ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            environment: [],
            displayName: "Changed ordinary name",
            config: {
              binaryPath: rig.executable,
              homePath: rig.nativeConfigDir,
              launchArgs: "--ordinary-other-arg",
              customModels: [],
            },
          };
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: ordinary,
          });
          expect(yield* settings.resolveNativeBinding(saved.id)).toEqual(original);
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: {
              ...ordinary,
              config: { ...ordinary.config, homePath: `${rig.directory}/changed-private-config` },
            },
          });
          const changed = yield* Effect.flip(settings.resolveNativeBinding(saved.id));
          expect(changed.code).toBe("NATIVE_BINDING_UNAVAILABLE");
          expect(JSON.stringify(changed)).not.toContain("changed-private-config");
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: ordinary,
          });
          yield* Effect.promise(() =>
            NodeFSP.writeFile(rig.executable, "changed owned executable fixture"),
          );
          expect((yield* Effect.flip(settings.resolveNativeBinding(saved.id))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          expect((yield* configuration.getConnection(saved.id))?.value).toEqual(original);
          const revised = yield* settings.saveConnection(command);
          const replacement = yield* settings.resolveNativeBinding(revised.id);
          expect(revised.id).not.toBe(saved.id);
          expect(replacement.executableDigest).not.toBe(original.executableDigest);
          yield* Effect.promise(() => NodeFSP.unlink(rig.executable));
          const status = yield* settings.status();
          expect(status.connections.find((value) => value.id === saved.id)?.native).toMatchObject({
            credential: { mechanism: "native", status: "unknown" },
            compatibility: [],
          });
          expect(rig.credentialAcquisitions()).toBe(0);
          expect(JSON.stringify([original, replacement])).not.toMatch(
            /private-continuation-canary|private-ordinary-arg|ordinary-other-arg|environment|launchArgs/,
          );
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract requires an enabled local Claude instance and refuses custom environment overrides",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const serverSettings = yield* ServerSettings.ServerSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const command = decodeTrustedConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native",
          });
          const base = {
            driver: C.ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            config: { binaryPath: rig.executable, homePath: rig.nativeConfigDir },
          };
          const update = (instance: C.ProviderInstanceConfig) =>
            serverSettings.updateProviderInstance({
              operation: "upsert",
              instanceId: rig.instanceId,
              instance,
            });
          for (const instance of [
            { ...base, enabled: false },
            { ...base, driver: C.ProviderDriverKind.make("codex") },
            { ...base, driver: C.ProviderDriverKind.make("unknown-driver") },
            {
              ...base,
              environment: [
                { name: "HARMLESS_CUSTOM", value: "custom-value-canary", sensitive: false },
              ],
            },
            {
              ...base,
              environment: [
                { name: "ANTHROPIC_AUTH_TOKEN", value: "auth-value-canary", sensitive: true },
              ],
            },
          ]) {
            yield* update(instance);
            const rejected = yield* Effect.flip(settings.saveConnection(command));
            expect(rejected.code).toBe("NATIVE_BINDING_UNAVAILABLE");
            expect(JSON.stringify(rejected)).not.toMatch(/custom-value-canary|auth-value-canary/);
          }
          yield* update({ ...base, environment: [] });
          const disabled = Object.create(rig.nativeInstance) as ProviderInstance;
          Object.defineProperty(disabled, "enabled", { value: false });
          rig.instances.set(rig.instanceId, disabled);
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          const wrongDriver = Object.create(rig.nativeInstance) as ProviderInstance;
          Object.defineProperty(wrongDriver, "driverKind", {
            value: C.ProviderDriverKind.make("codex"),
          });
          rig.instances.set(rig.instanceId, wrongDriver);
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          rig.instances.delete(rig.instanceId);
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          rig.instances.set(rig.instanceId, rig.nativeInstance);
          expect(
            (yield* Effect.flip(
              settings.saveConnection({
                ...command,
                providerInstanceId: C.ProviderInstanceId.make("other-environment"),
              } as Settings.TrustedReviewConnection),
            )).code,
          ).toBe("NATIVE_BINDING_UNAVAILABLE");
          expect((yield* store.listConnections()).length).toBe(0);
          const saved = yield* settings.saveConnection(command);
          expect((yield* settings.resolveNativeBinding(saved.id)).providerInstanceId).toBe(
            rig.instanceId,
          );
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract registration requires owner scope and never accepts a secret or private command extension",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const command = decodeTrustedConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native",
          });
          for (const scopes of [["review:write"], ["access:read"], []] as const) {
            const limited = { ...principal, scopes: new Set<C.AuthEnvironmentScope>(scopes) };
            expect(
              (yield* Effect.flip(
                settings
                  .saveConnection(command)
                  .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, limited)),
              )).code,
            ).toBe("FORBIDDEN");
          }
          expect(
            (yield* Effect.flip(settings.saveConnection(command, "private-native-secret-canary")))
              .code,
          ).toBe("CREDENTIAL_UNAVAILABLE");
          for (const extra of [
            { endpoint: "private-endpoint-canary" },
            { executable: "/private/command-canary" },
            { environment: { SECRET: "private-env-canary" } },
            { nativeContract: "future" },
          ])
            expect(
              (yield* Effect.flip(
                settings.saveConnection({
                  ...command,
                  ...extra,
                } as Settings.TrustedReviewConnection),
              )).code,
            ).toBe("CONFIGURATION_INVALID");
          expect(yield* store.listConnections()).toEqual([]);
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract is unavailable on an unsupported host platform without acquiring credentials",
    () =>
      Effect.gen(function* () {
        const rig = yield* makeFixture("linux");
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const command = decodeTrustedConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native",
          });
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("Messages credentials retain immutable revisions, retirement and public masking", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const store = yield* Configuration.ReviewConfigurationStore;
        const input = {
          kind: "anthropic-messages",
          label: "Messages",
          endpoint: "https://api.anthropic.com/v1/messages",
        };
        const ordinary = {
          ...principal,
          scopes: new Set<C.AuthEnvironmentScope>(["review:write"]),
        };
        expect(
          (yield* Effect.flip(
            settings
              .saveConnection(input as Settings.TrustedReviewConnection, "messages-canary")
              .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, ordinary)),
          )).code,
        ).toBe("FORBIDDEN");
        expect(rig.entries.size).toBe(0);
        const saved = yield* Effect.result(
          settings.saveConnection(input as Settings.TrustedReviewConnection, "messages-canary"),
        );
        expect(saved._tag).toBe("Success");
        if (saved._tag !== "Success") return;
        const original = saved.success;
        expect(original.kind).toBe("anthropic-messages");
        expect(original.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
        expect(JSON.stringify(original)).not.toMatch(/messages-canary|endpoint|api.anthropic/);
        const revised = yield* settings.putCredential(original.id, "revised-canary");
        expect(revised.id).not.toBe(original.id);
        expect(rig.entries.get(original.id)).toBe("messages-canary");
        expect(rig.entries.get(revised.id)).toBe("revised-canary");
        yield* settings.retireConnection(original.id);
        expect((yield* store.getConnection(original.id))?.retired).toBe(true);
        expect((yield* store.getConnection(original.id))?.value.kind).toBe("anthropic-messages");
        yield* settings.removeCredential(revised.id);
        expect(rig.entries.has(revised.id)).toBe(false);
        expect(rig.entries.get(original.id)).toBe("messages-canary");
        const unkeyed = yield* settings.saveConnection(input as Settings.TrustedReviewConnection);
        expect(unkeyed.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
        for (const endpoint of [
          "http://api.invalid/messages",
          "https://user:pass@api.invalid/messages",
          "https://api.invalid/responses",
          "https://api.invalid/messages?q=secret",
          "https://api.invalid/messages#part",
        ]) {
          expect(
            (yield* Effect.result(
              settings.saveConnection({ ...input, endpoint } as Settings.TrustedReviewConnection),
            ))._tag,
          ).toBe("Failure");
        }
        const retained = (yield* store.listConnections()).length;
        rig.failProvisioning();
        const failed = yield* Effect.flip(
          settings.putCredential(original.id, "failed-messages-secret"),
        );
        expect(failed.code).toBe("CREDENTIAL_UNAVAILABLE");
        expect((yield* store.listConnections()).length).toBe(retained);
        expect(rig.entries.get(original.id)).toBe("messages-canary");
        expect(JSON.stringify([failed, yield* settings.status()])).not.toContain(
          "failed-messages-secret",
        );
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect.each([
    { dialect: "openai-strict", endpoint: "https://api.example.invalid/v1/chat/completions" },
    {
      dialect: "deepseek-nonthinking-json-v1",
      endpoint: "https://api.deepseek.com/beta/chat/completions",
    },
    { dialect: "openrouter-strict-v1", endpoint: "https://openrouter.ai/api/v1/chat/completions" },
  ])(
    "$dialect Chat credentials retain immutable revisions, retirement and public masking",
    ({ dialect, endpoint }) =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const input = {
            kind: "chat-completions",
            dialect,
            ...(dialect === "openrouter-strict-v1"
              ? { routing: { selection: "only", providerSlug: "Provider/region-1" } }
              : {}),
            label: "Messages",
            endpoint,
          };
          const ordinary = {
            ...principal,
            scopes: new Set<C.AuthEnvironmentScope>(["review:write"]),
          };
          expect(
            (yield* Effect.flip(
              settings
                .saveConnection(input as Settings.TrustedReviewConnection, "messages-canary")
                .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, ordinary)),
            )).code,
          ).toBe("FORBIDDEN");
          expect(rig.entries.size).toBe(0);
          const saved = yield* Effect.result(
            settings.saveConnection(input as Settings.TrustedReviewConnection, "messages-canary"),
          );
          expect(saved._tag).toBe("Success");
          if (saved._tag !== "Success") return;
          const original = saved.success;
          expect(original.kind).toBe("chat-completions");
          expect(original.dialect).toBe(dialect);
          if (dialect === "openrouter-strict-v1")
            expect(original.routing).toEqual({
              selection: "only",
              providerSlug: "Provider/region-1",
            });
          expect((yield* store.getConnection(original.id))?.value).toMatchObject({
            dialect,
            endpoint,
          });
          expect(original.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
          expect(JSON.stringify(original)).not.toMatch(/messages-canary|endpoint|api.example/);
          const revised = yield* settings.putCredential(original.id, "revised-canary");
          expect(revised.id).not.toBe(original.id);
          expect(rig.entries.get(original.id)).toBe("messages-canary");
          expect(rig.entries.get(revised.id)).toBe("revised-canary");
          expect((yield* store.getConnection(revised.id))?.value).toMatchObject({
            dialect,
            endpoint,
          });
          if (dialect === "openrouter-strict-v1") {
            expect(revised.routing).toEqual(original.routing);
            expect((yield* store.getConnection(revised.id))?.value).toMatchObject({
              routing: original.routing,
            });
          }
          yield* settings.retireConnection(original.id);
          expect((yield* store.getConnection(original.id))?.retired).toBe(true);
          expect((yield* store.getConnection(original.id))?.value.kind).toBe("chat-completions");
          yield* settings.removeCredential(revised.id);
          expect(rig.entries.has(revised.id)).toBe(false);
          expect(rig.entries.get(original.id)).toBe("messages-canary");
          const unkeyed = yield* settings.saveConnection(input as Settings.TrustedReviewConnection);
          expect(unkeyed.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
          for (const endpoint of [
            "http://api.invalid/chat/completions",
            "https://user:pass@api.invalid/chat/completions",
            "https://api.invalid/responses",
            "https://api.invalid/chat/completions?q=secret",
            "https://api.invalid/chat/completions#part",
            ...(dialect === "deepseek-nonthinking-json-v1"
              ? [
                  "https://api.deepseek.com/chat/completions",
                  "https://API.DEEPSEEK.COM/beta/chat/completions",
                  "https://api.deepseek.com:443/beta/chat/completions",
                  "https://api.deepseek.com/beta/chat/completions/",
                ]
              : []),
          ]) {
            expect(
              (yield* Effect.result(
                settings.saveConnection({ ...input, endpoint } as Settings.TrustedReviewConnection),
              ))._tag,
            ).toBe("Failure");
          }
          const retained = (yield* store.listConnections()).length;
          rig.failProvisioning();
          const failed = yield* Effect.flip(
            settings.putCredential(original.id, "failed-messages-secret"),
          );
          expect(failed.code).toBe("CREDENTIAL_UNAVAILABLE");
          expect((yield* store.listConnections()).length).toBe(retained);
          expect(rig.entries.get(original.id)).toBe("messages-canary");
          expect(JSON.stringify([failed, yield* settings.status()])).not.toContain(
            "failed-messages-secret",
          );
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("legacy status retains capture facts while future source publication fails", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      const filesystem = yield* FileSystem.FileSystem;
      let sourceProbes = 0;
      const probe = Effect.sync(() => sourceProbes++).pipe(
        Effect.andThen(Effect.die("Legacy source paths must not be probed.")),
      );
      const root = "/fixture/private/legacy-project";
      rig.projects.set(projectId, { path: root, active: true });
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const store = yield* Configuration.ReviewConfigurationStore;
        const sql = yield* SqlClient.SqlClient;
        const config = yield* ServerConfig.ServerConfig;
        const originals = [
          { ...capture, retries: 1 },
          { ...capture, retries: 2 },
          { ...capture, settlingMs: 1 },
          { ...capture, maximumCoalescingMs: 1 },
        ].map((capture, index) => ({
          id: `legacy-${index}`,
          capture,
          body: JSON.stringify({
            id: `legacy-${index}`,
            projectId,
            version: 1,
            projectPath: root,
            root,
            untrackedPaths: ["requirements/legacy.json"],
            capture,
          }),
        }));
        for (const original of originals)
          yield* sql`INSERT INTO review_configuration_repositories (id, project_id, body) VALUES (${original.id}, ${projectId}, ${original.body})`;
        yield* store.initializeStorage({
          configuredPath: `${config.stateDir}/review-snapshots`,
          root: "/fixture/private/legacy-storage",
        });
        const status = yield* settings.status();
        expect(status.repositories).toHaveLength(originals.length);
        for (const original of originals) {
          const repository = status.repositories.find((value) => value.id === original.id);
          expect(repository?.capture).toEqual(original.capture);
          expect(repository?.availability).toMatchObject({
            status: "limited",
            code: "CAPTURE_SETTINGS_UNSUPPORTED",
          });
          expect(repository?.availability.message).toContain("Register a new repository");
          expect(repository?.availability.message).toContain("grant access explicitly");
        }
        expect(JSON.stringify(status)).not.toContain("/fixture/private");
        const sources = yield* settings.sources();
        for (const original of originals) {
          expect((yield* Effect.flip(sources.get(original.id))).code).toBe(
            "CAPTURE_SETTINGS_UNSUPPORTED",
          );
          expect(
            (yield* Effect.flip(settings.resolveRequirementSource(original.id, "legacy-api"))).code,
          ).toBe("CAPTURE_SETTINGS_UNSUPPORTED");
          expect(
            (yield* Effect.flip(
              settings.saveSource({
                repositoryId: original.id,
                sourceId: "legacy-api",
                expectedVersion: 0,
                path: "requirements/legacy.json",
              }),
            )).code,
          ).toBe("CAPTURE_SETTINGS_UNSUPPORTED");
          expect(
            (yield* sql<{
              body: string;
            }>`SELECT body FROM review_configuration_repositories WHERE id = ${original.id}`)[0]
              ?.body,
          ).toBe(original.body);
        }
        expect(yield* store.listSources()).toEqual([]);
        expect(sourceProbes).toBe(0);
        expect(rig.credentialAcquisitions()).toBe(0);
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(FileSystem.FileSystem, {
          ...filesystem,
          realPath: () => probe,
          stat: () => probe,
        }),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect(
    "owner registration rejects unsupported capture settings without saving producing facts",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        const root = `${rig.directory}/project`;
        yield* Effect.promise(() => NodeFSP.mkdir(`${root}/.git`, { recursive: true }));
        rig.projects.set(projectId, { path: root, active: true });
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          for (const unsupported of [
            { ...capture, retries: 1 },
            { ...capture, retries: 2 },
            { ...capture, settlingMs: 749 },
            { ...capture, maximumCoalescingMs: 4999 },
          ]) {
            const input: unknown = { projectId, untrackedPaths: [], capture: unsupported };
            const result = yield* Effect.result(
              settings.registerRepository(input as C.ReviewRepositoryRegistration),
            );
            expect(result._tag).toBe("Failure");
            if (result._tag === "Failure")
              expect(result.failure.code).toBe("CONFIGURATION_INVALID");
          }
          expect(yield* store.listRepositories()).toEqual([]);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "default source only configuration is explicit and status needs no optional runtime",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const id = yield* settings.saveExecution({});
          expect((yield* store.getExecution(id))?.value).toEqual({
            id,
            runtime: null,
            preparation: { registry: "https://registry.npmjs.org/", commands: [] },
            scripts: false,
          });
          const status = yield* settings.status();
          expect(status.execution[0]?.availability.code).toBe("EXECUTION_NOT_CONFIGURED");
          expect(status.storage.code).toBe("SOURCE_NOT_ACTIVATED");
          expect(rig.credentialAcquisitions()).toBe(0);
          expect(JSON.stringify(status)).not.toContain("sha256:");
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("status and acquisition never open credentials or require source activation", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const status = yield* settings.status();
        expect(status.storage.code).toBe("SOURCE_NOT_ACTIVATED");
        expect(rig.credentialAcquisitions()).toBe(0);
        const ordinary = {
          ...principal,
          scopes: new Set<C.AuthEnvironmentScope>(["review:write"]),
        };
        expect(
          (yield* Effect.flip(
            settings
              .status()
              .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, ordinary)),
          )).code,
        ).toBe("FORBIDDEN");
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect(
    "connection edits allocate identities, retirement retains old keys and public status masks roots",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const secret = "settings-key-canary";
          const first = yield* settings.saveConnection(direct, secret);
          const second = yield* settings.saveConnection(direct);
          expect(first.id).not.toBe(second.id);
          yield* settings.saveConnection({
            kind: "claude-native",
            label: "Native",
            executable: "/fixture/private/claude",
            home: "/fixture/private/HOME",
            runtimeVersion: "fixture-version",
            executableDigest: "b".repeat(64),
          });
          yield* settings.saveExecution({ runtime });
          yield* settings.retireConnection(first.id);
          const before = rig.credentialAcquisitions();
          const status = yield* settings.status();
          expect(status.connections.some((connection) => connection.id === first.id)).toBe(false);
          expect(
            status.connections.find((connection) => connection.id === second.id)?.availability.code,
          ).toBe("CREDENTIAL_NOT_CHECKED");
          expect(
            status.connections.find((connection) => connection.kind === "claude-native")
              ?.availability.code,
          ).toBe("NATIVE_POLICY_UNVERIFIED");
          expect(rig.entries.get(first.id)).toBe(secret);
          expect(rig.credentialAcquisitions()).toBe(before);
          expect((yield* store.getConnection(first.id))?.retired).toBe(true);
          expect(decodePublicReviewSettings(status)).toEqual(status);
          expect(JSON.stringify(status)).not.toContain(secret);
          expect(JSON.stringify(status)).not.toContain("/fixture/private");
          const sql = yield* SqlClient.SqlClient;
          expect(
            JSON.stringify(yield* sql`SELECT body FROM review_configuration_connections`),
          ).not.toContain(secret);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "key revisions preserve original profile associations and explicit removal exposes the old limit",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const original = yield* settings.saveConnection(direct, "original-key");
          const executionId = yield* settings.saveExecution({ runtime });
          const route = {
            connectionId: original.id,
            model: "owner-model",
            options: {},
            fallback: null,
          };
          const saved = yield* settings.saveProfile(
            decodeReviewProfileEdit({
              id: "credential-profile",
              expectedVersion: 0,
              executionId,
              routes: {
                discovery: route,
                investigation: route,
                challenge: route,
                reporting: route,
              },
              limits: {
                jobMs: 90000,
                taskMs: 90000,
                checkMs: 60000,
                preparationMs: 90000,
                modelRequests: 6,
                interventionsPerCandidate: 8,
              },
            }),
          );
          const revision = yield* settings.putCredential(original.id, "revised-key");
          expect(rig.entries.get(original.id)).toBe("original-key");
          expect(revision.id).not.toBe(original.id);
          expect(rig.entries.get(revision.id)).toBe("revised-key");
          expect((yield* store.getConnection(original.id))?.value.identity).toBe(original.id);
          expect((yield* store.getConnection(revision.id))?.value.identity).toBe(revision.id);
          expect(
            (yield* store.getProfile(saved.id, 1))?.value.profile.routes.discovery.connectionId,
          ).toBe(original.id);
          yield* settings.removeCredential(original.id);
          const credentials = yield* (yield* Settings.CredentialAccess).get();
          expect((yield* Effect.flip(credentials.resolve(original.id))).code).toBe(
            "CREDENTIAL_UNAVAILABLE",
          );
          expect(yield* credentials.resolve(revision.id)).toBe("revised-key");
          expect(JSON.stringify([revision, yield* settings.status()])).not.toContain("revised-key");
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "failed revision provisioning never overwrites the original key or stores the new secret",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const original = yield* settings.saveConnection(direct, "original-key");
          rig.failProvisioning();
          const secret = "failed-new-key-canary";
          const failure = yield* Effect.flip(settings.putCredential(original.id, secret));
          expect(failure.code).toBe("CREDENTIAL_UNAVAILABLE");
          expect(rig.entries.get(original.id)).toBe("original-key");
          expect(yield* store.listConnections()).toHaveLength(1);
          expect(JSON.stringify([failure, yield* settings.status()])).not.toContain(secret);
          const sql = yield* SqlClient.SqlClient;
          expect(
            JSON.stringify(yield* sql`SELECT body FROM review_configuration_connections`),
          ).not.toContain(secret);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "malformed key revisions and native key provisioning fail before configuration writes",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const original = yield* settings.saveConnection(direct, "original-key");
          for (const invalid of [undefined, "", "key\nother", "x".repeat(16385)])
            expect(
              (yield* Effect.result(settings.putCredential(original.id, invalid as string)))._tag,
            ).toBe("Failure");
          expect(
            (yield* Effect.flip(
              settings.saveConnection(
                {
                  kind: "claude-native",
                  label: "Native",
                  executable: "/fixture/claude",
                  home: "/fixture/HOME",
                  runtimeVersion: "fixture-version",
                  executableDigest: "b".repeat(64),
                },
                "key",
              ),
            )).code,
          ).toBe("CREDENTIAL_UNAVAILABLE");
          expect(yield* store.listConnections()).toHaveLength(1);
          expect(rig.entries.get(original.id)).toBe("original-key");
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("public availability masks private project metadata failures", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      const root = `${rig.directory}/project`;
      yield* Effect.promise(() => NodeFSP.mkdir(`${root}/.git`, { recursive: true }));
      rig.projects.set(projectId, { path: root, active: true });
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        yield* settings.registerRepository({ projectId, untrackedPaths: [], capture });
        const status = yield* Effect.gen(function* () {
          return yield* (yield* Settings.ReviewSettingsService).status();
        }).pipe(
          Effect.provide(Layer.fresh(Settings.layer)),
          Effect.provideService(Settings.ActiveProjects, {
            get: () =>
              Effect.fail(
                new C.ReviewError({
                  code: "METADATA_ERROR",
                  message: "Failed /private/metadata-canary",
                  field: null,
                  retry: "none",
                }),
              ),
          }),
        );
        expect(JSON.stringify(status)).not.toContain("/private/metadata-canary");
        expect(status.repositories[0]?.availability.code).toBe("PROJECT_UNAVAILABLE");
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect("saves exact model routing and freezes default preparation with the profile", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const store = yield* Configuration.ReviewConfigurationStore;
        const connection = yield* settings.saveConnection(direct);
        const executionId = yield* settings.saveExecution({ runtime });
        const route = {
          connectionId: connection.id,
          model: "exact-model@version",
          options: {},
          fallback: null,
        };
        const edit = decodeReviewProfileEdit({
          id: "owner-profile",
          expectedVersion: 0,
          executionId,
          routes: { discovery: route, investigation: route, challenge: route, reporting: route },
          limits: {
            jobMs: 900000,
            taskMs: 300000,
            checkMs: 60000,
            preparationMs: 300000,
            modelRequests: 24,
            interventionsPerCandidate: 8,
          },
        });
        const saved = yield* settings.saveProfile(edit);
        expect(saved.routes.discovery.model).toBe("exact-model@version");
        expect(saved.version).toBe(1);
        expect(saved.securityMethod).toBe("current");
        expect(saved.automaticTestProtection).toBe(true);
        const adapted = yield* settings.saveProfile({
          ...edit,
          expectedVersion: 1,
          securityMethod: "adapted",
        });
        expect(adapted.securityMethod).toBe("adapted");
        expect((yield* store.getProfile(edit.id, 2))?.value.profile.securityMethod).toBe("adapted");
        const disabled = yield* settings.saveProfile({
          ...edit,
          expectedVersion: 2,
          automaticTestProtection: false,
        });
        expect(disabled.automaticTestProtection).toBe(false);
        const retained = yield* settings.saveProfile({ ...edit, expectedVersion: 3 });
        expect(retained.automaticTestProtection).toBe(false);
        const enabled = yield* settings.saveProfile({
          ...edit,
          expectedVersion: 4,
          automaticTestProtection: true,
        });
        expect(enabled.automaticTestProtection).toBe(true);
        expect((yield* store.getProfile(edit.id, 3))?.value.profile.automaticTestProtection).toBe(
          false,
        );
        expect((yield* store.getProfile(edit.id, 4))?.value.profile.automaticTestProtection).toBe(
          false,
        );
        expect((yield* store.getProfile(edit.id, 5))?.value.profile.automaticTestProtection).toBe(
          true,
        );
        expect((yield* store.getExecution(executionId))?.value.preparation).toEqual({
          registry: "https://registry.npmjs.org/",
          commands: [],
        });
        expect((yield* store.getExecution(executionId))?.value.scripts).toBe(false);
        yield* settings.saveExecution({
          runtime: { ...runtime, imageId: `sha256:${"c".repeat(64)}` },
          preparation: {
            registry: "https://packages.example/",
            commands: [["node", "prepare.mjs"]],
          },
        });
        expect((yield* store.getProfile(saved.id, 1))?.value.executionId).toBe(executionId);
        expect((yield* Effect.flip(settings.saveProfile(edit))).code).toBe(
          "CONFIGURATION_CONFLICT",
        );
        expect(
          (yield* Effect.flip(
            settings.saveProfile({
              ...edit,
              id: decodeProfileId("missing-route"),
              routes: {
                ...edit.routes,
                challenge: {
                  ...route,
                  connectionId: decodeConnectionId("missing"),
                },
              },
            }),
          )).code,
        ).toBe("CONFIGURATION_UNAVAILABLE");
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect("canonical registration retains the physical root after an alias is replaced", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      const first = `${rig.directory}/physical-one`;
      const second = `${rig.directory}/physical-two`;
      const alias = `${rig.directory}/project-alias`;
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(`${first}/.git`, { recursive: true });
        await NodeFSP.mkdir(`${second}/.git`, { recursive: true });
        await NodeFSP.symlink(first, alias);
      });
      rig.projects.set(projectId, { path: alias, active: true });
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const registered = yield* settings.registerRepository({
          projectId,
          untrackedPaths: ["requirements/api.json"],
          capture,
        });
        const sources = yield* settings.activateSources();
        expect((yield* sources.get(registered.id))?.root).toBe(first);
        yield* Effect.promise(async () => {
          await NodeFSP.unlink(alias);
          await NodeFSP.symlink(second, alias);
        });
        expect((yield* sources.get(registered.id))?.root).toBe(first);
        expect((yield* sources.get(registered.id))?.captureSettings).toMatchObject({
          registrationId: registered.id,
          registrationVersion: 1,
          capture,
        });
        expect(JSON.stringify(yield* settings.status())).not.toContain(rig.directory);
        rig.projects.set(projectId, { path: second, active: true });
        expect((yield* Effect.flip(sources.get(registered.id))).code).toBe(
          "PROJECT_REGISTRATION_CHANGED",
        );
        const replacement = yield* settings.registerRepository({
          projectId,
          untrackedPaths: [],
          capture,
        });
        expect(replacement.id).not.toBe(registered.id);
        const store = yield* Configuration.ReviewConfigurationStore;
        expect((yield* store.getRepository(registered.id))?.value.root).toBe(first);
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect("storage mismatch is visible and never relocates saved evidence", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const initial = yield* settings.activateSources();
        const wrong = yield* Effect.gen(function* () {
          const changed = yield* Settings.ReviewSettingsService;
          expect((yield* changed.status()).storage.code).toBe("STORAGE_ROOT_MISMATCH");
          return yield* Effect.flip(changed.sources());
        }).pipe(
          Effect.provide(Layer.fresh(Settings.layer)),
          Effect.provideService(ServerConfig.ServerConfig, {
            ...config,
            stateDir: `${rig.directory}/changed-state`,
          }),
        );
        expect(wrong.code).toBe("STORAGE_ROOT_MISMATCH");
        expect((yield* settings.sources()).storageRoot).toBe(initial.storageRoot);
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect(
    "active registered requirement source selection advances without rewriting old versions",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        const root = `${rig.directory}/project`;
        yield* Effect.promise(() => NodeFSP.mkdir(`${root}/.git`, { recursive: true }));
        rig.projects.set(projectId, { path: root, active: true });
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const repository = yield* settings.registerRepository({
            projectId,
            untrackedPaths: [],
            capture,
          });
          yield* settings.saveSource({
            repositoryId: repository.id,
            sourceId: "api-v1",
            expectedVersion: 0,
            path: "requirements/old.json",
          });
          yield* settings.saveSource({
            repositoryId: repository.id,
            sourceId: "api-v1",
            expectedVersion: 1,
            path: "requirements/new.json",
          });
          expect(yield* settings.resolveRequirementSource(repository.id, "api-v1")).toEqual({
            path: "requirements/new.json",
            registrationVersion: 2,
          });
          yield* settings.retireSource(repository.id, "api-v1");
          expect(yield* settings.resolveRequirementSource(repository.id, "api-v1")).toBeNull();
          expect((yield* store.getSource(repository.id, "api-v1", 1))?.value.path).toBe(
            "requirements/old.json",
          );
          rig.projects.set(projectId, { path: root, active: false });
          expect(
            (yield* Effect.flip(
              settings.registerRepository({ projectId, untrackedPaths: [], capture }),
            )).code,
          ).toBe("PROJECT_UNAVAILABLE");
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "retained connections preserve exact retired primary and fallback metadata only while referenced",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const base = {
            kind: "chat-completions",
            dialect: "openrouter-strict-v1",
            endpoint: "https://openrouter.ai/api/v1/chat/completions",
            label: "retained-private-label-canary",
          } as const;
          const original = yield* settings.saveConnection(
            { ...base, routing: { selection: "only", providerSlug: "Original/region-1" } },
            "retained-key-canary",
          );
          const fallback = yield* settings.saveConnection({
            ...base,
            routing: { selection: "router-selected" },
          });
          const unrelated = yield* settings.saveConnection(direct);
          const active = yield* settings.saveConnection({
            ...base,
            routing: { selection: "only", providerSlug: "New/region-2" },
          });
          const executionId = yield* settings.saveExecution({});
          const route = {
            connectionId: original.id,
            model: "vendor/original",
            options: {},
            fallback: { connectionId: fallback.id, model: "vendor/fallback", options: {} },
          };
          const edit = {
            securityMethod: "current" as const,
            id: C.ProfileId.make("retained-profile"),
            expectedVersion: 0,
            executionId,
            routes: { discovery: route, investigation: route, challenge: route, reporting: route },
            limits: {
              jobMs: 90000,
              taskMs: 90000,
              checkMs: 60000,
              preparationMs: 90000,
              modelRequests: 6,
              interventionsPerCandidate: 8,
            },
          };
          yield* settings.saveProfile(edit);
          yield* settings.putCredential(original.id, "retained-revised-key-canary");
          for (const id of [original.id, fallback.id, unrelated.id])
            yield* settings.retireConnection(id);
          const acquisitions = rig.credentialAcquisitions();
          const status = yield* settings.status();
          expect(status).toMatchObject({
            retainedConnections: expect.arrayContaining([
              {
                id: original.id,
                kind: "chat-completions",
                dialect: "openrouter-strict-v1",
                routing: { selection: "only", providerSlug: "Original/region-1" },
              },
              {
                id: fallback.id,
                kind: "chat-completions",
                dialect: "openrouter-strict-v1",
                routing: { selection: "router-selected" },
              },
            ]),
          });
          expect(status.retainedConnections).toHaveLength(2);
          expect(
            status.connections.some(
              (connection) =>
                connection.id === original.id ||
                connection.id === fallback.id ||
                connection.id === unrelated.id,
            ),
          ).toBe(false);
          expect(JSON.stringify(status.retainedConnections)).not.toMatch(
            /label|endpoint|availability|native|retained-key-canary|retained-revised-key-canary|New\/region-2|openrouter.ai/,
          );
          expect(rig.credentialAcquisitions()).toBe(acquisitions);
          const successor = { ...route, connectionId: active.id, fallback: null };
          yield* settings.saveProfile({
            ...edit,
            expectedVersion: 1,
            routes: {
              discovery: successor,
              investigation: successor,
              challenge: successor,
              reporting: successor,
            },
          });
          expect((yield* settings.status()).retainedConnections).toEqual([]);
          expect((yield* store.getProfile(edit.id, 1))?.value.profile.routes.discovery).toEqual(
            route,
          );
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
});

it.layer(NodeServices.layer)("capability inspection saved revisions", (it) => {
  it.effect(
    "actual credential rotation and retirement invalidate every Chat dialect while retaining original evidence",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const configuration = yield* Configuration.ReviewConfigurationStore;
          const store = yield* CapabilityStore.ReviewCapabilityStore;
          for (const selection of [
            {
              kind: "chat-completions",
              dialect: "openai-strict",
              endpoint: "https://private-strict.invalid/chat/completions",
              label: "Strict",
            },
            {
              kind: "chat-completions",
              dialect: "deepseek-nonthinking-json-v1",
              endpoint: "https://api.deepseek.com/beta/chat/completions",
              label: "DeepSeek",
            },
            {
              kind: "chat-completions",
              dialect: "openrouter-strict-v1",
              endpoint: "https://openrouter.ai/api/v1/chat/completions",
              routing: { selection: "only", providerSlug: "vendor/region" },
              label: "Router",
            },
          ] as const) {
            const original = yield* settings.saveConnection(
              selection,
              "original-private-key-canary",
            );
            const saved = (yield* configuration.getConnection(original.id))!.value;
            const key = yield* CapabilityKey.deriveKey(saved, "exact-model", "discovery");
            const row = decodeCapabilityRecord({
              id: `evidence-${original.id}`,
              key,
              recordedAt: "2026-10-18T00:00:00.000Z",
              source: "synthetic",
              outcome: "passed",
              advertised: CapabilityKey.declaration(saved).advertised,
              observed: CapabilityKey.declaration(saved).advertised,
              limitations: [],
              evidenceArtifactIds: [],
            });
            yield* store.appendEvidence(row);
            const before = rig.credentialAcquisitions();
            const inspection = yield* settings.capabilities(
              original.id,
              "exact-model",
              "discovery",
            );
            expect(inspection).toMatchObject({
              status: "unverified",
              observed: [],
              checkedAt: null,
              recordIds: [row.id],
            });
            expect(rig.credentialAcquisitions()).toBe(before);
            const revised = yield* settings.putCredential(
              original.id,
              "revised-private-key-canary",
            );
            const revisedBefore = rig.credentialAcquisitions();
            const successor = yield* settings.capabilities(revised.id, "exact-model", "discovery");
            expect(successor.keyDigest).not.toBe(inspection.keyDigest);
            expect(successor).toMatchObject({
              status: "unverified",
              observed: [],
              checkedAt: null,
              recordIds: [],
            });
            expect(
              (yield* settings.capabilities(original.id, "other-model", "discovery")).recordIds,
            ).toEqual([]);
            expect(
              (yield* settings.capabilities(original.id, "exact-model", "reporting")).recordIds,
            ).toEqual([]);
            yield* settings.retireConnection(original.id);
            expect(yield* settings.capabilities(original.id, "exact-model", "discovery")).toEqual(
              inspection,
            );
            expect(rig.credentialAcquisitions()).toBe(revisedBefore);
            expect(
              (yield* settings.status()).connections.some((value) => value.id === original.id),
            ).toBe(false);
            expect(JSON.stringify([inspection, successor])).not.toMatch(
              /private-key-canary|private-strict|endpointDigest|configurationIdentity/,
            );
          }
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
});

it.effect(
  "retained T3 settings report a missing exact instance without exposing private saved authority",
  () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const store = yield* Configuration.ReviewConfigurationStore;
        const settings = yield* Settings.ReviewSettingsService;
        const saved = yield* decodeT3Connection({
          id: "t3-review",
          identity: "t3-revision",
          label: "T3 provider",
          kind: "t3-provider",
          nativeContract: "native-trusted-host-v1",
          providerInstanceId: "opencode-work",
          bindingIdentity: "a".repeat(64),
          reviewProfileId: "profile-v1",
          bridgeVersion: "t3-review-bridge-v1",
        });
        yield* store.putConnection(saved);
        const publicSettings = yield* settings.status();
        expect(
          publicSettings.connections.find((connection) => connection.id === saved.id),
        ).toMatchObject({
          kind: "t3-provider",
          availability: { code: "T3_BINDING_UNAVAILABLE", status: "limited" },
        });
        expect(Result.canonicalJson(publicSettings)).not.toContain(saved.bindingIdentity);
        expect((yield* decodeOwnerConnection(saved).pipe(Effect.exit))._tag).toBe("Failure");
        expect(rig.credentialAcquisitions()).toBe(0);
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);
