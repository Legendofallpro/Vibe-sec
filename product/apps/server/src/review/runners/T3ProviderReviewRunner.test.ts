import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import {
  Clock,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Schema,
  Stream,
} from "effect";
import * as Registry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Manager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as Review from "../../orchestration-v2/ProviderReview.ts";
import * as Adapter from "../../orchestration-v2/ProviderAdapter.ts";
import { CodexProviderCapabilitiesV2 } from "../../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Store from "../ReviewStore.ts";
import * as Input from "../input/ModelInput.ts";
import * as Preparation from "../input/SecretPreparation.ts";
import * as PreparationStore from "../input/SecretPreparationStore.ts";
import * as Rig from "../testkit/PreparationRig.ts";
import * as Source from "../SourceAccess.ts";
import * as Tools from "./ReviewTools.ts";
import * as Host from "./ReviewMcpHost.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Bridge from "./T3ProviderReviewRunner.ts";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeConnection = Schema.decodeUnknownSync(C.T3ProviderConnectionConfiguration);
const decodeJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeDirectConnection = Schema.decodeUnknownEffect(
  Configuration.ResponsesConnectionConfiguration,
);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b, "en")))
      : entry,
  );
const finalArtifact = {
  role: "discovery",
  candidates: [],
  reviewedPaths: ["app.ts"],
  unreviewedPaths: [],
};
const closure: Review.ProviderReviewClosure = {
  ownedSession: "stopped",
  pendingOwnedWork: "none",
  remoteStop: "unknown",
  descendants: "unknown",
};
const investigationArtifact = {
  role: "investigation",
  findingId: "bridge-focus",
  requirementIds: [],
  sourceArtifactIds: [],
  checkRequests: [],
  assumptions: [],
  conflicts: [],
};
it.live("tool results containing the allocated directory cannot reach the native runtime", () =>
  Effect.gen(function* () {
    const rig = yield* setup({ sourceDirectoryResult: true });
    yield* rig.run;
    expect(rig.toolReplies[0]?.status).toBe(400);
    expect(encodeJson(rig.toolReplies)).not.toContain("/fixture/owned-review");
  }).pipe(Effect.provide(domain), Effect.scoped),
);
it.live("raw allocated MCP token cannot enter a valid reporting narrative", () =>
  Effect.gen(function* () {
    const rig = yield* setup({
      role: "reporting",
      artifact: {
        role: "reporting",
        narrative: "fixture-private-token",
        findingIds: [],
        observationIds: [],
      },
    });
    const failure = yield* Effect.flip(rig.run);
    expect(failure.code).toBe("DISPATCHED_PRIVATE_VALUE_REFLECTION");
    expect(rig.calls).toContain("remove-directory");
    yield* rig.retained();
  }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live.each([false, true])(
  "allocated directory is rejected before a valid finding write despite final failure=%s",
  (invalidFinal) =>
    Effect.gen(function* () {
      const rig = yield* setup({
        toolWrite: "finding",
        privateToolDirectory: true,
        ...(invalidFinal ? { rawOutput: "{" } : {}),
      });
      const outcome = yield* Effect.result(rig.run);
      expect(yield* rig.store.listCandidates(rig.task.reviewId)).toEqual([]);
      expect(rig.toolReplies[0]?.status).toBe(400);
      expect(outcome._tag === "Failure" ? outcome.failure.code : outcome.success.status).toBe(
        invalidFinal ? "DISPATCHED_INVALID_OUTPUT" : "completed",
      );
    }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live.each([false, true])(
  "allocated directory is rejected before check artifacts, intent or dispatch despite final failure=%s",
  (invalidFinal) =>
    Effect.gen(function* () {
      const rig = yield* setup({
        role: "investigation",
        toolWrite: "check",
        privateToolDirectory: true,
        artifact: investigationArtifact,
        ...(invalidFinal ? { rawOutput: "{" } : {}),
      });
      const outcome = yield* Effect.result(rig.run);
      expect(
        yield* rig.sql<{
          kind: string;
        }>`SELECT json_extract(body, '$.kind') AS kind FROM review_artifacts WHERE review_id = ${rig.task.reviewId} AND json_extract(body, '$.kind') IN ('check-source', 'check-variant', 'check-request')`,
      ).toEqual([]);
      expect(
        (yield* rig.store.events(rig.task.reviewId)).filter(
          (event) => event.type === "check.requested",
        ),
      ).toEqual([]);
      expect(rig.checkDispatches).toEqual([]);
      expect(rig.toolReplies[0]?.status).toBe(400);
      expect(outcome._tag === "Failure" ? outcome.failure.code : outcome.success.status).toBe(
        invalidFinal ? "DISPATCHED_INVALID_OUTPUT" : "completed",
      );
    }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live.each(["finding", "check"] as const)(
  "normal %s writes still traverse actual prepared engine tools",
  (toolWrite) =>
    Effect.gen(function* () {
      const rig = yield* setup({
        toolWrite,
        ...(toolWrite === "check"
          ? { role: "investigation", artifact: investigationArtifact }
          : {}),
      });
      const result = yield* rig.run;
      expect(result.status).toBe("completed");
      expect(rig.toolReplies[0]?.status).toBe(200);
      if (toolWrite === "finding")
        expect((yield* rig.store.listCandidates(rig.task.reviewId))[0]?.claim).toBe(
          "Source-backed claim",
        );
      else {
        expect(rig.checkDispatches).toHaveLength(1);
        expect(
          (yield* rig.store.events(rig.task.reviewId)).filter(
            (event) => event.type === "check.requested",
          ),
        ).toHaveLength(1);
        expect(
          (yield* rig.sql<{
            kind: string;
          }>`SELECT json_extract(body, '$.kind') AS kind FROM review_artifacts WHERE review_id = ${rig.task.reviewId} AND json_extract(body, '$.kind') IN ('check-source', 'check-request')`)
            .map((row) => row.kind)
            .sort(),
        ).toEqual(["check-request", "check-source"]);
      }
    }).pipe(Effect.provide(domain), Effect.scoped),
);
const fixture = (
  driverKind = "opencode",
  role: C.ReviewRole = "discovery",
  taskMs = 60000,
  sourceText = "ordinary source",
) =>
  Effect.gen(function* () {
    const store = yield* Store.ReviewStore;
    const config = yield* Configuration.ReviewConfigurationStore;
    const instanceId = C.ProviderInstanceId.make("fixture-instance");
    const driver = C.ProviderDriverKind.make(driverKind);
    const profileId = C.ReviewConfigurationId.make("opencode-2-review-v1");
    const connection = decodeConnection({
      id: "bridge-connection",
      identity: "bridge-revision",
      label: "Fixture",
      kind: "t3-provider",
      nativeContract: "native-trusted-host-v1",
      providerInstanceId: instanceId,
      bindingIdentity: Review.bindingIdentity({
        instanceId,
        driver,
        continuationKey: "fixture-continuation",
        profileId,
      }),
      reviewProfileId: profileId,
      bridgeVersion: "t3-review-bridge-v1",
    });
    const route = {
      connectionId: connection.id,
      model: "opencode-go/fixture-model",
      options: {},
      nativeContract: "native-trusted-host-v1",
      fallback: null,
    };
    const limits = {
      jobMs: 90000,
      taskMs,
      checkMs: 60000,
      preparationMs: 60000,
      modelRequests: 6,
      interventionsPerCandidate: 8,
    };
    const direct = yield* decodeDirectConnection({
      id: "fixture-direct",
      identity: "fixture-direct-revision",
      label: "Direct fixture",
      kind: "openai-responses",
      endpoint: "https://fixture.invalid/responses",
    });
    const job = decodeJob({
      id: "bridge-job",
      state: "queued",
      snapshotId: "bridge-snapshot",
      baseSnapshotId: "bridge-snapshot",
      cancellationReason: null,
      input: {
        repositoryId: "repo",
        mode: "automatic",
        input: { kind: "saved", baseRef: "base" },
        profileId: "bridge-profile",
        profileVersion: 1,
        requirements: [
          {
            id: "requirement",
            source: "owner",
            revision: "1",
            text: "Return safe source",
            digest: hash("Return safe source"),
          },
        ],
        exclusions: [],
        limits: null,
        targetProfileId: null,
        nativeContractIntent: "native-trusted-host-v1",
      },
      profile: {
        id: "bridge-profile",
        version: 1,
        routes: {
          discovery: route,
          investigation: route,
          challenge: {
            connectionId: direct.id,
            model: "direct-model",
            options: {},
            fallback: null,
          },
          reporting: route,
        },
        limits,
      },
    });
    const task = decodeTask({
      id: "bridge-task",
      reviewId: job.id,
      snapshotId: job.snapshotId,
      role,
      route,
      remaining: limits,
      contextArtifactIds: [],
    });
    yield* config.putConnection(connection);
    yield* config.putConnection(direct);
    yield* config.putExecution(Rig.execution);
    yield* config.appendProfile({ profile: job.profile, executionId: Rig.execution.id }, 0);
    yield* store.putSnapshot(
      decodeSnapshot({
        id: job.snapshotId,
        repositoryId: "repo",
        root: "/fixture/source",
        baseCommit: "base",
        headCommit: null,
        files: [{ path: "app.ts", mode: 420, kind: "file", digest: hash(sourceText) }],
        requirementsDigest: "requirements",
        configDigest: "config",
      }),
    );
    yield* store.accept(job, "owner", "bridge-receipt", "digest");
    yield* store.updateJob(job.id, { state: "running" });
    yield* store.putTask(task);
    const focusId = C.FindingId.make("bridge-focus");
    if (role === "investigation")
      yield* store.putCandidate(task.reviewId, {
        id: focusId,
        type: "production_defect",
        claim: "Source-backed focus",
        conditions: "A branch executes",
        expected: "The branch returns",
        path: "app.ts",
        line: 1,
        requirementIds: [],
        sourceArtifactIds: [],
      });
    yield* Tools.bindTaskFocus(store, task, role === "investigation" ? [focusId] : []);
    const startedAt = yield* Clock.currentTimeMillis;
    yield* store.appendNext(job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      intentId: `task:${task.id}`,
      at: DateTime.formatIso(DateTime.makeUnsafe(startedAt)),
      payload: {
        taskId: task.id,
        role: task.role,
        attemptId: "retained-real-attempt",
        deadline: startedAt + taskMs,
      },
    });
    yield* store.putAttempt({
      id: "retained-real-attempt",
      taskId: task.id,
      state: "running",
      requestDigest: hash(canonical(task)),
      remoteStop: "unknown",
    });
    const source: Source.SourceAccess["Service"] = {
      read: (snapshotId, path) =>
        Effect.gen(function* () {
          const content = { path, text: sourceText };
          const artifact = {
            id: C.ArtifactId.make("bridge-source"),
            reviewId: null,
            snapshotId,
            kind: "source",
            content,
            digest: hash(encodeJson(content)),
          };
          yield* store.putArtifact(artifact);
          return artifact;
        }),
      search: () => Effect.die("Fixture uses the real context and source read"),
    };
    const controller = yield* Effect.sync(() => new AbortController());
    const keys = new Map([[direct.id, "fixture-direct-secret"]]);
    const session = yield* Effect.flatMap(Preparation.SecretPreparationFactory, (service) =>
      service.open(job, Rig.qualified(Rig.execution)),
    ).pipe(Effect.provide(Rig.sessionLayer(keys)));
    const input = yield* Input.ModelInput.pipe(
      Effect.provide(
        Input.layer(task, {
          taskId: task.id,
          window: {
            taskId: task.id,
            taskDeadline: startedAt + taskMs,
            jobDeadline: startedAt + taskMs,
            preparationDeadline: startedAt + Math.min(10000, taskMs),
          },
          signal: controller.signal,
          inputOwned: { retainUntil: () => Effect.void },
        }),
      ),
      Effect.provideService(Preparation.SecretPreparation, session),
      Effect.provideService(Source.SourceAccess, source),
    );
    const checkDispatches: C.CheckRequest[] = [];
    const tools = yield* Tools.ReviewTools.pipe(
      Effect.provide(Tools.layer),
      Effect.provideService(Input.ModelInput, input),
      Effect.provideService(Tools.CheckDispatch, {
        dispatch: (request) =>
          Effect.sync(() => {
            checkDispatches.push(request);
          }),
      }),
    );
    return {
      store,
      config,
      connection,
      task,
      input,
      tools,
      controller,
      driver,
      keys,
      direct,
      checkDispatches,
      sql: yield* SqlClient.SqlClient,
    };
  });
const domain = PreparationStore.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Store.layer, Configuration.layer)),
  Layer.provideMerge(SqlitePersistenceMemory),
);

const setup = Effect.fnUntraced(function* (
  options: {
    driver?: string;
    version?: string;
    qualified?: boolean;
    badModel?: boolean;
    artifact?: unknown;
    failedInitialized?: boolean;
    unknownClose?: boolean;
    blockedClose?: boolean;
    missingBinding?: boolean;
    role?: C.ReviewRole;
    rawOutput?: string;
    blockedOpen?: boolean;
    blockedStop?: boolean;
    failedClose?: boolean;
    taskMs?: number;
    changeCredentialBeforeReady?: boolean;
    blockedHost?: boolean;
    failedListenerClose?: boolean;
    toolWrite?: "finding" | "check";
    privateToolDirectory?: boolean;
    sourceDirectoryResult?: boolean;
  } = {},
) {
  const rig = yield* fixture(
    options.driver,
    options.role,
    options.taskMs,
    options.sourceDirectoryResult ? "/fixture/owned-review" : undefined,
  );
  let handler: Host.ReviewMcpRequestHandler | undefined;
  const calls: string[] = [];
  const toolReplies: Host.ReviewMcpReply[] = [];
  const releaseClose = yield* Deferred.make<void>();
  const closing = yield* Deferred.make<void>();
  const sent = yield* Deferred.make<void>();
  const opening = yield* Deferred.make<void>();
  const releaseOpen = yield* Deferred.make<void>();
  const stopping = yield* Deferred.make<void>();
  const releaseStop = yield* Deferred.make<void>();
  const listenerClosed = yield* Deferred.make<void>();
  const listenerAcquisition = yield* Deferred.make<void>();
  const releaseListenerAcquisition = yield* Deferred.make<void>();
  const listenerClosing = yield* Deferred.make<void>();
  const releaseListenerClose = yield* Deferred.make<void>();
  let retained: Effect.Effect<void> | undefined;
  const request = (body: C.JsonObject) =>
    handler!({
      method: "POST",
      path: "/mcp",
      origin: undefined,
      authorization: "Bearer fixture-private-token",
      body: Stream.make(Buffer.from(encodeJson(body))),
    });
  const call = () =>
    request({
      jsonrpc: "2.0",
      id: "source-read",
      method: "tools/call",
      params: { name: "snapshot_read", arguments: { snapshot: "task", path: "app.ts" } },
    });
  const manager = Layer.mock(Manager.ProviderSessionManagerV2)({
    openReview: (open) =>
      Effect.gen(function* () {
        calls.push("open");
        expect(open.owner.attemptId).toBe("retained-real-attempt");
        expect(open.modelSelection).toEqual({
          instanceId: "fixture-instance",
          model: "opencode-go/fixture-model",
          options: [],
        });
        expect(
          (yield* rig.store.listAttempts(rig.task.reviewId))[0]?.providerReview?.dispatchCount,
        ).toBe(1);
        expect((yield* call()).status).toBe(403);
        yield* Deferred.succeed(opening, undefined);
        if (options.blockedOpen) yield* Deferred.await(releaseOpen);
        yield* request({
          jsonrpc: "2.0",
          id: "initialize",
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        });
        return {
          ready: Effect.sync(() => {
            if (options.changeCredentialBeforeReady)
              rig.keys.set(rig.direct.id, "changed-direct-secret");
            return {
              runtimeVersion: options.version ?? "fixture-a",
              actualModel: options.badModel ? "opencode-go/foreign" : rig.task.route.model,
              profileId: open.profileId,
              inventoryDigest: open.tools.inventoryDigest,
              policy: "accepted" as const,
            };
          }),
          send: ({ text, outputSchema }: Parameters<Review.ProviderReviewRuntime["send"]>[0]) =>
            Effect.gen(function* () {
              calls.push("send");
              expect(text).toContain("Return safe source");
              expect(text).not.toContain(open.tools.authorizationHeader);
              expect(text).not.toContain(open.location);
              expect(outputSchema.anyOf).toHaveLength(5);
              expect(outputSchema.anyOf).toEqual(
                expect.arrayContaining([
                  ...["discovery", "investigation", "challenge", "reporting"].map((role) =>
                    expect.objectContaining({
                      properties: expect.objectContaining({
                        role: { type: "string", enum: [role] },
                      }),
                      required: expect.arrayContaining(
                        role === "investigation" ? ["role", "findingId"] : ["role"],
                      ),
                    }),
                  ),
                  expect.objectContaining({
                    properties: expect.objectContaining({
                      role: { type: "string", enum: ["investigation"] },
                      mode: { type: "string", enum: ["scanner-triage"] },
                      candidateIds: expect.objectContaining({ type: "array" }),
                    }),
                    required: expect.arrayContaining(["role", "mode", "candidateIds"]),
                  }),
                ]),
              );
              expect(encodeJson(outputSchema)).toContain("reviewedPaths");
              expect(
                (yield* rig.store.listAttempts(rig.task.reviewId))[0]?.providerReview
                  ?.initialization,
              ).toBe("accepted");
              const sourceReply = yield* call();
              if (options.sourceDirectoryResult) toolReplies.push(sourceReply);
              else expect(sourceReply.status).toBe(200);
              if (options.toolWrite) {
                const name = options.toolWrite === "finding" ? "finding_submit" : "check_request";
                const args: C.JsonObject =
                  options.toolWrite === "finding"
                    ? {
                        type: "production_defect",
                        claim: options.privateToolDirectory ? open.location : "Source-backed claim",
                        conditions: "A branch executes",
                        expected: "The branch returns",
                        path: "app.ts",
                        line: 1,
                        requirementIds: [],
                        sourceArtifactIds: ["bridge-source"],
                      }
                    : {
                        snapshot: "task",
                        source: {
                          path: "focused.test.ts",
                          text: options.privateToolDirectory
                            ? `// ${open.location}\nit('focused', () => {})`
                            : "it('focused', () => {})",
                        },
                        variant: null,
                        assertionRequirementIds: [],
                        profile: "vitest",
                      };
                toolReplies.push(
                  yield* request({
                    jsonrpc: "2.0",
                    id: "tool-write",
                    method: "tools/call",
                    params: { name, arguments: args },
                  }),
                );
              }
              yield* Deferred.succeed(sent, undefined);
            }).pipe(Effect.orDie),
          events: Stream.unwrap(
            Deferred.await(sent).pipe(
              Effect.map(() => {
                const text = options.rawOutput ?? encodeJson(options.artifact ?? finalArtifact);
                return Stream.fromIterable<Review.ProviderReviewEvent>([
                  { type: "usage", inputTokens: 3, outputTokens: 4 },
                  ...(options.driver === "claude"
                    ? [
                        { type: "output" as const, text: text.slice(0, 17) },
                        { type: "output" as const, text: text.slice(17) },
                      ]
                    : [{ type: "output" as const, text }]),
                  { type: "terminal", reason: "completed" },
                  { type: "output", text: "late foreign bytes must be ignored" },
                ]);
              }),
            ),
          ),
          stop: Effect.gen(function* () {
            calls.push("stop");
            yield* Deferred.succeed(stopping, undefined);
            if (options.blockedStop) yield* Deferred.await(releaseStop);
            return closure;
          }),
          close: Effect.gen(function* () {
            calls.push("close");
            yield* Deferred.succeed(closing, undefined);
            if (options.blockedClose) yield* Deferred.await(releaseClose);
            if (options.failedClose)
              return yield* new Adapter.ProviderAdapterProtocolError({
                driver: rig.driver,
                detail: "Fixture close failed",
              });
            return options.unknownClose ? Review.unknownClosure : closure;
          }),
        };
      }).pipe(Effect.orDie),
  });
  const adapter = Adapter.ProviderAdapterV2.of({
    instanceId: rig.connection.providerInstanceId,
    driver: rig.driver,
    ...(options.missingBinding
      ? {}
      : { review: { open: () => Effect.die("Manager owns adapter opening") } }),
    getCapabilities: () => Effect.die("Unused chat"),
    planSelectionTransition: () => Effect.die("Unused chat"),
    openSession: () => Effect.die("Reviews never open chat"),
  });
  const baseStore = options.failedInitialized
    ? {
        ...rig.store,
        recordT3ProviderProgress: (
          task: C.TaskId,
          attempt: string,
          fact: Store.T3ProviderProgress,
        ) =>
          fact.phase === "initialized"
            ? Effect.fail(Runner.error("RECORD_FAILED", "Fixture record failed"))
            : rig.store.recordT3ProviderProgress(task, attempt, fact),
      }
    : rig.store;
  const dependencies = Layer.mergeAll(
    manager,
    Layer.succeed(Input.ModelInput, rig.input),
    Layer.succeed(Store.ReviewStore, baseStore),
    Layer.succeed(Runner.Connections, { resolve: () => Effect.succeed(rig.connection) }),
    Layer.succeed(Runner.RequestBudget, {
      reserve: (task, kind) => rig.store.reserveRequest(task, kind).pipe(Effect.asVoid),
    }),
    Layer.succeed(Registry.ProviderAdapterRegistryV2, {
      get: () => Effect.succeed(adapter),
      list: () => Effect.succeed([adapter.instanceId]),
      getMetadata: () =>
        Effect.succeed({
          driver: rig.driver,
          enabled: true,
          continuationKey: "fixture-continuation",
          capabilities: CodexProviderCapabilitiesV2,
        }),
    }),
    Host.layer.pipe(
      Layer.provide(
        Layer.succeed(Host.ReviewMcpTransport, {
          listen: (current) =>
            Effect.gen(function* () {
              calls.push("listen");
              handler = current;
              yield* Deferred.succeed(listenerAcquisition, undefined);
              if (options.blockedHost) yield* Deferred.await(releaseListenerAcquisition);
              return {
                endpoint: "http://127.0.0.1:49999/mcp",
                token: "fixture-private-token",
                privateValues: [],
                allocatedValues: [],
                close: Effect.gen(function* () {
                  calls.push("listener-close");
                  yield* Deferred.succeed(listenerClosing, undefined);
                  if (options.blockedHost) yield* Deferred.await(releaseListenerClose);
                  if (options.failedListenerClose)
                    return yield* Runner.error("FIXTURE_CLOSE", "Fixture close failed");
                  yield* Deferred.succeed(listenerClosed, undefined);
                }),
                failure: Effect.never,
              };
            }),
        }),
      ),
    ),
    FileSystem.layerNoop({
      makeTempDirectory: () =>
        Effect.sync(() => {
          calls.push("directory");
          return "/fixture/owned-review";
        }),
      remove: () =>
        Effect.sync(() => {
          calls.push("remove-directory");
        }),
    }),
    ...(options.qualified === false
      ? []
      : [
          Layer.succeed(Review.ReviewQualifications, [
            {
              driver: rig.driver,
              runtimeVersion: options.version ?? "fixture-a",
              model: rig.task.route.model,
              role: rig.task.role,
              profileId: rig.connection.reviewProfileId,
              evidenceId: C.ReviewConfigurationId.make("synthetic-proof"),
            },
          ]),
        ]),
  );
  const bridge = yield* Runner.ReviewRunner.pipe(
    Effect.provide(Bridge.layer.pipe(Layer.provide(dependencies))),
  );
  const run = bridge.run(rig.task, rig.tools, rig.controller.signal, {
    retainUntil: (_id, stopped) =>
      Effect.sync(() => {
        calls.push("retain");
        retained = stopped;
      }),
  });
  return {
    ...rig,
    toolReplies,
    bridge,
    calls,
    run,
    retained: () => retained!,
    call,
    releaseClose,
    closing,
    opening,
    releaseOpen,
    stopping,
    releaseStop,
    listenerClosed,
    listenerAcquisition,
    releaseListenerAcquisition,
    listenerClosing,
    releaseListenerClose,
  };
});

it.live.each([
  { driver: "opencode", version: "fixture-a" },
  { driver: "claude", version: "fixture-b" },
])(
  "one shared runner validates prepared source and durable readiness with %j transport",
  (transport) =>
    Effect.gen(function* () {
      const rig = yield* setup(transport);
      const result = yield* rig.run;
      expect(result.status).toBe("completed");
      expect(result.artifact).toEqual(finalArtifact);
      expect(result.providerReview).toMatchObject({
        attemptId: "retained-real-attempt",
        dispatchCount: 1,
        internalRequests: "unknown",
        cost: "unknown",
        inputTokens: 3,
        outputTokens: 4,
        toolsDrained: "drained",
        ownedSession: "stopped",
        remoteStop: "unknown",
      });
      expect(rig.calls.filter((call) => call === "open")).toHaveLength(1);
      expect(rig.calls.indexOf("retain")).toBeLessThan(rig.calls.indexOf("directory"));
      expect(rig.calls.indexOf("close")).toBeLessThan(rig.calls.indexOf("remove-directory"));
      expect((yield* rig.call()).status).toBe(403);
      yield* rig.retained();
    }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live.each([{ qualified: false }, { missingBinding: true }])(
  "missing qualification or binding refuses before source dispatch: %j",
  (options) =>
    Effect.gen(function* () {
      const rig = yield* setup(options);
      const failure = yield* Effect.flip(rig.run);
      expect(failure.code).toBe("CONNECTION_UNAVAILABLE");
      expect(rig.calls).toEqual([]);
      expect(
        (yield* rig.store.events(rig.task.reviewId)).filter(
          (event) => event.type === "model.request-reserved",
        ),
      ).toEqual([]);
    }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live.each([{ badModel: true }, { failedInitialized: true }])(
  "untrusted or unrecorded readiness seals before input: %j",
  (options) =>
    Effect.gen(function* () {
      const rig = yield* setup(options);
      const result = yield* Effect.result(rig.run);
      expect(result._tag === "Failure" ? result.failure.code : result.success.status).not.toBe(
        "completed",
      );
      expect(rig.calls).not.toContain("send");
      expect(rig.calls).toContain("stop");
      expect((yield* rig.call()).status).toBe(403);
      expect(
        (yield* rig.store.events(rig.task.reviewId)).filter(
          (event) => event.type === "model.request-reserved",
        ),
      ).toHaveLength(1);
    }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live(
  "foreign source paths are rejected by actual engine validators after the one native dispatch",
  () =>
    Effect.gen(function* () {
      const rig = yield* setup({ artifact: { ...finalArtifact, reviewedPaths: ["foreign.ts"] } });
      const failure = yield* Effect.flip(rig.run);
      expect(failure.code).toBe("DISPATCHED_INVALID_OUTPUT");
      expect(rig.calls.filter((call) => call === "send")).toHaveLength(1);
    }).pipe(Effect.provide(domain), Effect.scoped),
);
it.live("fabricated candidates cannot become registered findings through final output", () =>
  Effect.gen(function* () {
    const rig = yield* setup({
      artifact: {
        ...finalArtifact,
        candidates: [
          {
            id: "fabricated",
            type: "production_defect",
            claim: "Invented",
            conditions: "Input",
            expected: "Output",
            path: "app.ts",
            line: 1,
            requirementIds: [],
            sourceArtifactIds: ["bridge-source"],
          },
        ],
      },
    });
    const failure = yield* Effect.flip(rig.run);
    expect(failure.code).toBe("DISPATCHED_INVALID_OUTPUT");
    expect(yield* rig.store.listCandidates(rig.task.reviewId)).toEqual([]);
  }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live("provider close and tool drain retain ownership before deleting task data", () =>
  Effect.gen(function* () {
    const rig = yield* setup({ blockedClose: true });
    const running = yield* Effect.forkChild(rig.run);
    yield* Effect.raceFirst(
      Deferred.await(rig.closing),
      Fiber.join(running).pipe(Effect.andThen(Effect.die("Run ended before provider close"))),
    );
    const removedBeforeClose = rig.calls.includes("remove-directory");
    const stopped = yield* Effect.forkChild(rig.retained());
    const acknowledgedBeforeClose = stopped.pollUnsafe() !== undefined;
    yield* Deferred.succeed(rig.releaseClose, undefined);
    yield* Fiber.join(running);
    yield* Fiber.join(stopped);
    expect(removedBeforeClose).toBe(false);
    expect(acknowledgedBeforeClose).toBe(false);
  }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live.each([
  { rawOutput: "{" },
  { rawOutput: "x".repeat(1024 * 1024 + 1) },
  {
    role: "reporting" as const,
    artifact: {
      role: "reporting",
      narrative: "fixture-direct-secret",
      findingIds: [],
      observationIds: [],
    },
  },
  {
    role: "reporting" as const,
    artifact: {
      role: "reporting",
      narrative: "Bearer fixture-private-token",
      findingIds: [],
      observationIds: [],
    },
  },
])("malformed, oversized and protected role output cannot complete (%#)", (options) =>
  Effect.gen(function* () {
    const rig = yield* setup(options);
    const outcome = yield* Effect.result(rig.run);
    expect(outcome._tag === "Failure" ? outcome.failure.code : outcome.success.status).not.toBe(
      "completed",
    );
    expect(rig.calls.filter((call) => call === "open")).toHaveLength(1);
    expect(rig.calls.filter((call) => call === "send")).toHaveLength(1);
    expect((yield* rig.call()).status).toBe(403);
  }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live("a single fenced final artifact completes through the provider runner", () =>
  Effect.gen(function* () {
    const rig = yield* setup({
      rawOutput: `\`\`\`json\n${encodeJson(finalArtifact)}\n\`\`\``,
    });
    const result = yield* rig.run;
    expect(result.status).toBe("completed");
    expect(result.artifact).toEqual(finalArtifact);
  }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live("a fenced artifact still fails exact role schema validation", () =>
  Effect.gen(function* () {
    const rig = yield* setup({
      rawOutput: `\`\`\`json\n${encodeJson({ ...finalArtifact, extra: true })}\n\`\`\``,
    });
    const failure = yield* Effect.flip(rig.run);
    expect(failure.code).toBe("DISPATCHED_INVALID_OUTPUT");
    expect(failure.message).toContain("required RoleArtifact schema");
  }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live("prose around a final artifact fails once with a fixed repairable reason", () =>
  Effect.gen(function* () {
    const rig = yield* setup({
      rawOutput: `Here is the artifact:\n${encodeJson(finalArtifact)}`,
    });
    const failure = yield* Effect.flip(rig.run);
    expect(failure.code).toBe("DISPATCHED_INVALID_OUTPUT");
    expect(failure.message).toContain("text outside the JSON object");
    expect(failure.message).not.toContain("reviewedPaths");
    expect(rig.calls.filter((call) => call === "send")).toHaveLength(1);
  }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live.each([{ unknownClose: true }, { failedClose: true }])(
  "unknown or failed provider close never releases ownership: %j",
  (options) =>
    Effect.gen(function* () {
      const rig = yield* setup(options);
      const result = yield* rig.run;
      const acknowledgement = yield* Effect.forkChild(rig.retained());
      expect(result.status).toBe("uncertain");
      expect(result.providerReview).toMatchObject({
        ownedSession: "unknown",
        toolsDrained: "drained",
        toolAdmission: "closed",
      });
      expect(rig.calls).toContain("listener-close");
      expect(rig.calls).not.toContain("remove-directory");
      expect(acknowledgement.pollUnsafe()).toBeUndefined();
    }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live("blocked provider stop does not delay sealing or independent tool listener closure", () =>
  Effect.gen(function* () {
    const rig = yield* setup({ blockedStop: true });
    yield* Effect.gen(function* () {
      const running = yield* Effect.forkChild(rig.run);
      yield* Effect.raceFirst(
        Deferred.await(rig.stopping),
        Fiber.join(running).pipe(Effect.andThen(Effect.die("Run ended before provider stop"))),
      );
      yield* Effect.raceFirst(
        Deferred.await(rig.listenerClosed),
        Fiber.join(running).pipe(Effect.andThen(Effect.die("Run ended before listener close"))),
      );
      const before = {
        source: (yield* rig.call()).status,
        removed: rig.calls.includes("remove-directory"),
      };
      yield* Deferred.succeed(rig.releaseStop, undefined);
      yield* Fiber.join(running);
      yield* rig.retained();
      expect(before).toEqual({ source: 403, removed: false });
    }).pipe(Effect.ensuring(Deferred.succeed(rig.releaseStop, undefined)));
  }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live.each([{ taskMs: undefined }, { taskMs: 1000 }])(
  "task cancellation/deadline interrupts pending provider acquisition and retains unknown native ownership: %j",
  (options) =>
    Effect.gen(function* () {
      const rig = yield* setup({
        blockedOpen: true,
        ...(options.taskMs ? { taskMs: options.taskMs } : {}),
      });
      yield* Effect.gen(function* () {
        const running = yield* Effect.forkChild(rig.run);
        yield* Effect.raceFirst(
          Deferred.await(rig.opening),
          Fiber.join(running).pipe(Effect.andThen(Effect.die("Run ended before provider open"))),
        );
        if (options.taskMs === undefined) rig.controller.abort();
        const result = yield* Fiber.join(running);
        const acknowledgement = yield* Effect.forkChild(rig.retained());
        expect(result.status).toBe("uncertain");
        expect(result.providerReview).toMatchObject({
          dispatchCount: 1,
          terminal: "unknown",
          ownedSession: "unknown",
          toolsDrained: "drained",
        });
        expect(rig.calls).not.toContain("send");
        expect(rig.calls).not.toContain("remove-directory");
        expect(acknowledgement.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(rig.releaseOpen, undefined);
        expect(rig.calls.filter((call) => call === "open")).toHaveLength(1);
      }).pipe(Effect.ensuring(Deferred.succeed(rig.releaseOpen, undefined)));
    }).pipe(Effect.provide(domain), Effect.scoped),
);

it.live("unrecognized saved option shapes are refused before provider or source dispatch", () =>
  Effect.gen(function* () {
    const rig = yield* setup();
    Object.defineProperty(rig.task.route, "options", { value: { temperature: 1 } });
    const failure = yield* Effect.flip(rig.run);
    expect(failure.code).toBe("TASK_DENIED");
    expect(rig.calls).toEqual([]);
  }).pipe(Effect.provide(domain), Effect.scoped),
);
it.live(
  "credential vocabulary changed during native startup refuses prepared input before send",
  () =>
    Effect.gen(function* () {
      const rig = yield* setup({ changeCredentialBeforeReady: true });
      const outcome = yield* Effect.result(rig.run);
      expect(outcome._tag === "Failure" ? outcome.failure.code : outcome.success.status).not.toBe(
        "completed",
      );
      expect(rig.calls).not.toContain("send");
      expect(rig.calls).toContain("stop");
      expect(
        (yield* rig.store.events(rig.task.reviewId)).filter(
          (event) => event.type === "model.request-reserved",
        ),
      ).toHaveLength(1);
    }).pipe(Effect.provide(domain), Effect.scoped),
);
it.live.each([false, true])(
  "interrupted host allocation stays owned through late listener closure (failure=%s)",
  (failedListenerClose) =>
    Effect.gen(function* () {
      const rig = yield* setup({ blockedHost: true, failedListenerClose });
      const clock = yield* Layer.build(TestClock.layer());
      yield* Effect.gen(function* () {
        const running = yield* Effect.forkChild(rig.run.pipe(Effect.result, Effect.provide(clock)));
        yield* Deferred.await(rig.listenerAcquisition);
        rig.controller.abort();
        yield* TestClock.adjust("5 seconds").pipe(Effect.provide(clock));
        const returnedBeforeAllocation = running.pollUnsafe() !== undefined;
        yield* Deferred.succeed(rig.releaseListenerAcquisition, undefined);
        yield* Deferred.await(rig.listenerClosing);
        const removedBeforeClose = rig.calls.includes("remove-directory");
        yield* Deferred.succeed(rig.releaseListenerClose, undefined);
        yield* Fiber.join(running);
        const ack = yield* Effect.forkChild(rig.retained());
        if (!failedListenerClose) yield* Fiber.join(ack);
        expect(returnedBeforeAllocation).toBe(true);
        expect(removedBeforeClose).toBe(false);
        expect(rig.calls).not.toContain("open");
        if (failedListenerClose) {
          expect(ack.pollUnsafe()).toBeUndefined();
          expect(rig.calls).not.toContain("remove-directory");
        }
      }).pipe(
        Effect.ensuring(
          Effect.all(
            [
              Deferred.succeed(rig.releaseListenerAcquisition, undefined),
              Deferred.succeed(rig.releaseListenerClose, undefined),
            ],
            { discard: true },
          ),
        ),
      );
    }).pipe(Effect.provide(domain), Effect.scoped),
);
