import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema, Stream } from "effect";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Engine from "./AutomatedReviewService.ts";
import * as Reviews from "./ReviewStore.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Resolver from "./ReviewRunnerResolver.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Responses from "./runners/OpenAIResponsesRunner.ts";
import * as Messages from "./runners/AnthropicMessagesRunner.ts";
import * as Native from "./runners/ClaudeReviewRunner.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Containers from "./worker/ContainerController.ts";

const connection = Schema.decodeUnknownSync(Configuration.ConnectionConfiguration)({
  id: "direct-old",
  identity: "direct-old",
  label: "Direct old",
  kind: "openai-responses",
  endpoint: "https://api.openai.com/v1/responses",
});
const native = Schema.decodeUnknownSync(Configuration.ConnectionConfiguration)({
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
const fixture = () => {
  const keys = new Map<string, string>([[connection.id, "fixture-key"]]);
  const requests: Array<{ endpoint: string; key: string; body: C.JsonObject }> = [];
  const builds: Array<{
    configuration: Configuration.ExecutionConfiguration;
    capacity: Containers.ExecutionCapacity["Service"];
  }> = [];
  let credentialAcquisitions = 0;
  let nativeProcesses = 0;
  const external = Layer.mergeAll(
    Layer.succeed(Messages.MessagesHttp, {
      post: () => Effect.die("This fixture must not select Messages"),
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
      post: (request) =>
        Effect.sync(() => {
          requests.push(request);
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
          return Stream.fromIterable(
            events.map((event) => Buffer.from(`data: ${JSON.stringify(event)}\n\n`)),
          );
        }),
    }),
    Native.unverifiedPolicyLayer,
    Layer.succeed(Native.NativeProcess, {
      run: () => {
        nativeProcesses++;
        return Effect.fail(
          Runner.error("NATIVE_UNAVAILABLE", "The native fixture must not dispatch."),
        );
      },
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
    builds,
    credentialAcquisitions: () => credentialAcquisitions,
    nativeProcesses: () => nativeProcesses,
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
          .run(task, tools, new AbortController().signal)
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
        Effect.provide(Layer.fresh(Resolver.layer)),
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
        .run(task, tools, new AbortController().signal)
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
    yield* configuration.putConnection({
      ...connection,
      id: Schema.decodeUnknownSync(C.ConnectionId)("direct-new"),
      identity: "direct-new",
    });
    yield* configuration.retireConnection(connection.id);
    rig.keys.delete(connection.id);
    rig.keys.set("direct-new", "new-key");
    const task = taskFor(job);
    yield* registerTask(reviews, task);
    const failed = yield* Effect.flip(
      resolver
        .run(task, tools, new AbortController().signal)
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
          .run(task, tools, new AbortController().signal)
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
          .run(forged, tools, new AbortController().signal)
          .pipe(Effect.provideService(Runner.RequestBudget, budgetFor(reviews))),
      )).code,
    ).toBe("PROFILE_UNAVAILABLE");
    expect(rig.requests).toEqual([]);
    expect(rig.credentialAcquisitions()).toBe(0);
  }).pipe(Effect.provide(rig.layer));
});
