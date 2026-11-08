import * as NodeFSP from "node:fs/promises";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../persistence/Migrations.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Reviews from "./ReviewStore.ts";
const decodeT3Connection = Schema.decodeUnknownEffect(
  Configuration.T3ProviderConnectionConfiguration,
);
const decodeConfigurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const decodeAttempt = Schema.decodeUnknownSync(Reviews.StoredAttempt);
const decodeOpenRouterConnection = Schema.decodeUnknownSync(
  Configuration.OpenRouterConnectionConfiguration,
  { onExcessProperty: "error" },
);
const encodeNativePrivate = Schema.encodeSync(Reviews.NativePrivateFacts);

const direct = Schema.decodeUnknownSync(Configuration.ResponsesConnectionConfiguration)({
  id: "direct-one",
  identity: "direct-one",
  label: "Direct",
  kind: "openai-responses",
  endpoint: "https://api.openai.com/v1/responses",
});
const execution = Schema.decodeUnknownSync(Configuration.ExecutionConfiguration)({
  id: "execution-one",
  runtime: {
    imageId: `sha256:${"a".repeat(64)}`,
    dockerPath: "/fixture/docker",
    dockerHost: "unix:///fixture/docker.sock",
  },
  preparation: { registry: "https://registry.npmjs.org/", commands: [] },
  scripts: false,
});
const repository = Schema.decodeUnknownSync(Configuration.RepositoryRegistrationConfiguration)({
  id: "repo-one",
  projectId: "project-one",
  version: 1,
  projectPath: "/fixture/alias",
  root: "/fixture/physical",
  untrackedPaths: ["notes.json"],
  capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
});
const route = { connectionId: direct.id, model: "owner-model@2026", options: {}, fallback: null };
const profile = Schema.decodeUnknownSync(Configuration.ProfileConfiguration)({
  executionId: execution.id,
  profile: {
    id: "main-profile",
    version: 1,
    routes: { discovery: route, investigation: route, challenge: route, reporting: route },
    limits: {
      jobMs: 900000,
      taskMs: 300000,
      checkMs: 60000,
      preparationMs: 300000,
      modelRequests: 24,
      interventionsPerCandidate: 8,
    },
  },
});
const session = Schema.decodeUnknownSync(C.AuthSessionId)("session-one");
const database = <A, E>(
  effect: Effect.Effect<A, E, Configuration.ReviewConfigurationStore | SqlClient.SqlClient>,
  filename = ":memory:",
) =>
  Effect.gen(function* () {
    yield* Migrations.runMigrations();
    return yield* effect;
  }).pipe(
    Effect.provide(
      Configuration.layer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename }))),
    ),
  );
const seed = Effect.gen(function* () {
  const store = yield* Configuration.ReviewConfigurationStore;
  yield* store.putConnection(direct);
  yield* store.putExecution(execution);
  yield* store.putRepository(repository);
  return store;
});

it.effect("prepared_execution_round_trips_without_reinterpreting_legacy", () =>
  database(
    Effect.gen(function* () {
      const configuration = yield* Configuration.ReviewConfigurationStore;
      const sql = yield* SqlClient.SqlClient;
      const originalLegacyBody = JSON.stringify(execution, null, 2);
      yield* sql`INSERT INTO review_configuration_executions (id, body) VALUES (${execution.id}, ${originalLegacyBody})`;
      const v2 = {
        ...execution,
        id: decodeConfigurationId("prepared-execution"),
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
      };
      const v2ThroughCurrentInputType = v2 as Parameters<typeof configuration.putExecution>[0];
      const saved = yield* Effect.exit(configuration.putExecution(v2ThroughCurrentInputType));
      expect(saved._tag).toBe("Success");
      expect((yield* configuration.getExecution(v2.id))?.value).toEqual(v2);
      expect((yield* configuration.getExecution(execution.id))?.value).toEqual(execution);
      expect(
        (yield* sql<{
          body: string;
        }>`SELECT body FROM review_configuration_executions WHERE id = ${execution.id}`)[0]?.body,
      ).toBe(originalLegacyBody);
    }),
  ),
);

const trusted = Schema.decodeUnknownSync(Configuration.NativeTrustedHostConnectionConfiguration)({
  id: "native-new",
  identity: "native-new",
  label: "Native",
  kind: "claude-native",
  nativeContract: "native-trusted-host-v1",
  inventoryContract: "review-four-operational-v1",
  launchBuilderVersion: "review-native-trusted-host-launch-v1",
  providerInstanceId: "claude-work",
  providerBindingIdentity: "binding-new",
  executable: "/fixture/private/claude",
  executableDigest: "b".repeat(64),
  expectedRuntimeVersion: "2.1.295",
  osHome: "/fixture/os-home",
  configDir: "/fixture/config-dir",
});
const legacyNative = Schema.decodeUnknownSync(Configuration.NativeConnectionConfiguration)({
  id: "native-legacy",
  identity: "native-legacy",
  label: "Legacy",
  kind: "claude-native",
  executable: "/fixture/legacy/claude",
  executableDigest: "a".repeat(64),
  home: "/fixture/legacy-home",
  runtimeVersion: "original-runtime",
});
it.effect(
  "native contract binds both route versions and refuses mismatched or lowered fallbacks",
  () =>
    database(
      Effect.gen(function* () {
        const store = yield* seed;
        yield* store.putConnection(trusted);
        yield* store.putConnection(legacyNative);
        const trustedRoute = {
          ...route,
          connectionId: trusted.id,
          nativeContract: "native-trusted-host-v1" as const,
        };
        for (const invalid of [
          { ...route, connectionId: trusted.id },
          { ...route, nativeContract: "native-trusted-host-v1" as const },
          { ...route, fallback: { connectionId: trusted.id, model: "native-model", options: {} } },
          {
            ...route,
            connectionId: legacyNative.id,
            fallback: {
              connectionId: trusted.id,
              model: "native-model",
              options: {},
              nativeContract: "native-trusted-host-v1" as const,
            },
          },
        ]) {
          const candidate = {
            ...profile,
            profile: {
              ...profile.profile,
              routes: { ...profile.profile.routes, discovery: invalid },
            },
          };
          expect((yield* Effect.flip(store.appendProfile(candidate, 0))).code).toBe(
            "NATIVE_CONTRACT_MISMATCH",
          );
        }
        yield* store.appendProfile(profile, 0);
        const revised = {
          ...profile,
          profile: {
            ...profile.profile,
            version: 2,
            routes: { ...profile.profile.routes, discovery: trustedRoute },
          },
        };
        yield* store.appendProfile(revised, 1);
        expect((yield* store.getProfile(profile.profile.id, 1))?.value).toEqual(profile);
        expect((yield* store.getProfile(profile.profile.id, 2))?.value).toEqual(revised);
        expect(
          (yield* Effect.flip(
            store.putConnection({ ...trusted, executableDigest: "c".repeat(64) }),
          )).code,
        ).toBe("CONFIGURATION_CONFLICT");
      }),
    ),
);
it.effect("native contract reads exact legacy connection and profile bodies without backfill", () =>
  database(
    Effect.gen(function* () {
      const store = yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const body = JSON.stringify(legacyNative, null, 2);
      yield* sql`INSERT INTO review_configuration_connections (id, body) VALUES (${legacyNative.id}, ${body})`;
      const oldRoute = { ...route, connectionId: legacyNative.id };
      const oldProfile = {
        ...profile,
        profile: { ...profile.profile, routes: { ...profile.profile.routes, discovery: oldRoute } },
      };
      yield* store.appendProfile(oldProfile, 0);
      const storedProfile = (yield* sql<{
        body: string;
      }>`SELECT body FROM review_configuration_profile_versions WHERE id = ${profile.profile.id}`)[0]!
        .body;
      expect((yield* store.getConnection(legacyNative.id))?.value).toEqual(legacyNative);
      expect((yield* store.getProfile(profile.profile.id, 1))?.value).toEqual(oldProfile);
      expect(
        (yield* sql<{
          body: string;
        }>`SELECT body FROM review_configuration_connections WHERE id = ${legacyNative.id}`)[0]
          ?.body,
      ).toBe(body);
      expect(
        (yield* sql<{
          body: string;
        }>`SELECT body FROM review_configuration_profile_versions WHERE id = ${profile.profile.id}`)[0]
          ?.body,
      ).toBe(storedProfile);
      expect(body).not.toContain("nativeContract");
      expect(storedProfile).not.toContain("nativeContract");
    }),
  ),
);
it.effect("native private facts retain only bounded measured filesystem fields", () =>
  Effect.sync(() => {
    const decode = Schema.decodeUnknownSync(Reviews.NativePrivateFacts);
    const value = {
      schemaVersion: 1,
      configuredExecutable: "/fixture/configured",
      resolvedExecutable: "/fixture/resolved",
      device: "123",
      inode: "456",
      sizeBytes: 0,
      mtimeMs: 0,
    };
    expect(decode(value)).toEqual(value);
    expect(encodeNativePrivate(decode(value))).toEqual(value);
    expect(() =>
      decode({
        ...value,
        configuredExecutable: `/${"a".repeat(4095)}`,
        resolvedExecutable: `/${"a".repeat(4095)}`,
      }),
    ).not.toThrow();
    for (const invalid of [
      { configuredExecutable: "relative" },
      { resolvedExecutable: "C:\\private" },
      { configuredExecutable: "/a\nprivate" },
      { configuredExecutable: `/${"a".repeat(4096)}` },
      { resolvedExecutable: `/${"界".repeat(1366)}` },
      {
        configuredExecutable: `/${"\\".repeat(4095)}`,
        resolvedExecutable: `/${"\\".repeat(4095)}`,
      },
      { device: "1".repeat(21) },
      { inode: "-1" },
      { sizeBytes: 0.5 },
      { sizeBytes: Number.MAX_SAFE_INTEGER + 1 },
      { mtimeMs: Number.POSITIVE_INFINITY },
      { mtimeMs: -1 },
      { endpoint: "private-endpoint" },
      { environment: {} },
      { stdout: "private-canary" },
    ])
      expect(() => decode({ ...value, ...invalid })).toThrow();
    const oldAttempt = {
      id: "old",
      taskId: "old-task",
      state: "failed",
      requestDigest: "original-digest",
      remoteStop: "unknown",
    };
    expect(decodeAttempt(oldAttempt)).toEqual(oldAttempt);
  }),
);
it.effect("native private nested attempt schema refuses provider fields by default", () =>
  Effect.sync(() => {
    expect(() =>
      decodeAttempt({
        id: "old",
        taskId: "old-task",
        state: "failed",
        requestDigest: "original-digest",
        remoteStop: "unknown",
        nativePrivate: {
          schemaVersion: 1,
          configuredExecutable: "/fixture/configured",
          resolvedExecutable: "/fixture/resolved",
          device: "123",
          inode: "456",
          sizeBytes: 0,
          mtimeMs: 0,
          endpoint: "private-nested-canary",
        },
      }),
    ).toThrow();
  }),
);

it.effect("reopens immutable saved versions with their original worker and connection", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/task6a-config-")),
      (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
    );
    const filename = `${directory}/configuration.sqlite`;
    yield* database(
      Effect.gen(function* () {
        const store = yield* seed;
        yield* store.appendProfile(profile, 0);
        yield* store.appendSource(
          {
            repositoryId: "repo-one",
            sourceId: "api-v1",
            version: 1,
            path: "requirements/api.json",
          },
          0,
        );
      }),
      filename,
    );
    yield* database(
      Effect.gen(function* () {
        const store = yield* Configuration.ReviewConfigurationStore;
        expect((yield* store.getProfile(profile.profile.id, 1))?.value).toEqual(profile);
        expect((yield* store.getExecution(execution.id))?.value.preparation.commands).toEqual([]);
        expect((yield* store.getConnection(direct.id))?.value).toEqual(direct);
        expect((yield* store.getRepository("repo-one"))?.value.root).toBe("/fixture/physical");
        expect((yield* store.getSource("repo-one", "api-v1"))?.value.path).toBe(
          "requirements/api.json",
        );
      }),
      filename,
    );
  }),
);
it.effect("reopens exact bounded legacy repository bodies without rewriting history", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/task6a-legacy-config-")),
      (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
    );
    const filename = `${directory}/configuration.sqlite`;
    const originals = [
      { ...repository.capture, retries: 1 },
      { ...repository.capture, retries: 2 },
      { ...repository.capture, settlingMs: 1 },
      { ...repository.capture, maximumCoalescingMs: 1 },
    ].map((capture, index) => ({
      id: `legacy-${index}`,
      value: { ...repository, id: `legacy-${index}`, capture },
      body: JSON.stringify({ ...repository, id: `legacy-${index}`, capture }, null, 2),
    }));
    yield* database(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        for (const original of originals)
          yield* sql`INSERT INTO review_configuration_repositories (id, project_id, body) VALUES (${original.id}, ${repository.projectId}, ${original.body})`;
      }),
      filename,
    );
    yield* database(
      Effect.gen(function* () {
        const store = yield* Configuration.ReviewConfigurationStore;
        const sql = yield* SqlClient.SqlClient;
        for (const original of originals) {
          expect((yield* store.getRepository(original.id))?.value).toEqual(original.value);
          expect(
            (yield* sql<{
              body: string;
            }>`SELECT body FROM review_configuration_repositories WHERE id = ${original.id}`)[0]
              ?.body,
          ).toBe(original.body);
        }
        expect((yield* store.listRepositories()).map((record) => record.value)).toEqual(
          originals.map((original) => original.value),
        );
      }),
      filename,
    );
  }),
);
it.effect("new repository writes reject unsupported capture settings", () =>
  database(
    Effect.gen(function* () {
      const store = yield* Configuration.ReviewConfigurationStore;
      for (const capture of [
        { ...repository.capture, retries: 1 },
        { ...repository.capture, retries: 2 },
        { ...repository.capture, settlingMs: 749 },
        { ...repository.capture, maximumCoalescingMs: 4999 },
      ]) {
        const input: unknown = { ...repository, capture };
        // Exercise malformed input at the actual persisted write boundary.
        const failure = yield* Effect.flip(
          store.putRepository(
            input as Parameters<
              Configuration.ReviewConfigurationStore["Service"]["putRepository"]
            >[0],
          ),
        );
        expect(failure.code).toBe("CONFIGURATION_INVALID");
      }
      expect(yield* store.listRepositories()).toEqual([]);
    }),
  ),
);
it.effect("concurrent edits admit exactly one immutable successor", () =>
  database(
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.appendProfile(profile, 0);
      const successor = { ...profile, profile: { ...profile.profile, version: 2 } };
      const results = yield* Effect.all(
        [store.appendProfile(successor, 1), store.appendProfile(successor, 1)].map(Effect.result),
        { concurrency: "unbounded" },
      );
      expect(results.map((result) => result._tag).sort()).toEqual(["Failure", "Success"]);
      expect(results.find((result) => result._tag === "Failure")?.failure.code).toBe(
        "CONFIGURATION_CONFLICT",
      );
      expect((yield* store.getProfile(profile.profile.id, 1))?.value).toEqual(profile);
      expect((yield* store.getProfile(profile.profile.id, 2))?.value.profile.version).toBe(2);
    }),
  ),
);
it.effect("retirement retains original values and denies new bindings", () =>
  database(
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.appendProfile(profile, 0);
      yield* store.retireConnection(direct.id);
      yield* store.retireExecution(execution.id);
      expect((yield* store.getConnection(direct.id))?.value).toMatchObject({
        kind: "openai-responses",
        endpoint: "https://api.openai.com/v1/responses",
      });
      expect((yield* store.getExecution(execution.id))?.retired).toBe(true);
      expect((yield* store.getProfile(profile.profile.id, 1))?.value.executionId).toBe(
        "execution-one",
      );
      expect(
        (yield* Effect.flip(
          store.appendProfile({ ...profile, profile: { ...profile.profile, version: 2 } }, 1),
        )).code,
      ).toBe("CONFIGURATION_UNAVAILABLE");
      expect(
        (yield* Effect.flip(store.putConnection({ ...direct, identity: "replacement" }))).code,
      ).toBe("CONFIGURATION_CONFLICT");
    }),
  ),
);
it.effect("source edits retain exact old paths and retired versions", () =>
  database(
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.appendSource(
        { repositoryId: "repo-one", sourceId: "api-v1", version: 1, path: "requirements/one.json" },
        0,
      );
      yield* store.appendSource(
        { repositoryId: "repo-one", sourceId: "api-v1", version: 2, path: "requirements/two.json" },
        1,
      );
      yield* store.retireSource("repo-one", "api-v1");
      expect((yield* store.getSource("repo-one", "api-v1", 1))?.value.path).toBe(
        "requirements/one.json",
      );
      expect((yield* store.getSource("repo-one", "api-v1"))?.retired).toBe(true);
      expect(
        (yield* Effect.flip(
          store.appendSource(
            { repositoryId: "unknown", sourceId: "api", version: 1, path: "api.json" },
            0,
          ),
        )).code,
      ).toBe("CONFIGURATION_UNAVAILABLE");
    }),
  ),
);
it.effect("grant replacement is atomic and never broadens repository operations", () =>
  database(
    Effect.gen(function* () {
      const store = yield* seed;
      yield* store.putRepository({ ...repository, id: "repo-two" });
      yield* store.replaceGrants(session, [
        { repositoryId: "repo-one", operations: ["create"] },
        { repositoryId: "repo-two", operations: ["read", "evidence"] },
      ]);
      expect(yield* store.grants(session)).toEqual([
        { repositoryId: "repo-one", operations: ["create"] },
        { repositoryId: "repo-two", operations: ["evidence", "read"] },
      ]);
      expect(
        (yield* Effect.flip(
          store.replaceGrants(session, [{ repositoryId: "missing", operations: ["read"] }]),
        )).code,
      ).toBe("CONFIGURATION_UNAVAILABLE");
      expect(yield* store.grants(session)).toHaveLength(2);
      yield* store.revokeGrants(session);
      expect(yield* store.grants(session)).toEqual([]);
    }),
  ),
);
it.effect("retains one storage root and rejects secret fields at persistence", () =>
  database(
    Effect.gen(function* () {
      const store = yield* seed;
      const root = {
        configuredPath: "/fixture/state/review-snapshots",
        root: "/physical/state/review-snapshots",
      };
      yield* store.initializeStorage(root);
      expect(yield* store.getStorage()).toEqual(root);
      expect(
        (yield* Effect.flip(store.initializeStorage({ ...root, root: "/other/root" }))).code,
      ).toBe("CONFIGURATION_CONFLICT");
      const secret = "never-persist-this-key";
      const invalid: unknown = { ...direct, key: secret };
      expect(
        (yield* Effect.flip(store.putConnection(invalid as Configuration.ConnectionConfiguration)))
          .code,
      ).toBe("CONFIGURATION_INVALID");
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql`SELECT body FROM review_configuration_connections`;
      expect(JSON.stringify(rows)).not.toContain(secret);
    }),
  ),
);

const messages = Schema.decodeUnknownSync(Configuration.MessagesConnectionConfiguration)({
  id: "messages-original",
  identity: "messages-original",
  label: "Messages",
  kind: "anthropic-messages",
  endpoint: "https://api.example.invalid/v1/messages",
});
it.effect("retired Messages records reopen with exact immutable producing values", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/messages-config-")),
      (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
    );
    const filename = `${directory}/configuration.sqlite`;
    yield* database(
      Effect.gen(function* () {
        const store = yield* Configuration.ReviewConfigurationStore;
        yield* store.putConnection(messages);
        yield* store.retireConnection(messages.id);
        expect(
          (yield* Effect.result(
            store.putConnection({ ...messages, endpoint: "https://changed.invalid/messages" }),
          ))._tag,
        ).toBe("Failure");
      }),
      filename,
    );
    yield* database(
      Effect.gen(function* () {
        const store = yield* Configuration.ReviewConfigurationStore;
        expect(yield* store.getConnection(messages.id)).toEqual({ value: messages, retired: true });
        expect((yield* store.listConnections())[0]?.value).toEqual(messages);
      }),
      filename,
    );
  }),
);

const chat = Schema.decodeUnknownSync(Configuration.ChatConnectionConfiguration)({
  id: "chat-original",
  identity: "chat-original",
  label: "Chat",
  kind: "chat-completions",
  dialect: "openai-strict",
  endpoint: "https://api.example.invalid/v1/chat/completions",
});
it.effect("retired strict Chat records reopen with exact immutable producing values", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/chat-config-")),
      (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
    );
    const filename = `${directory}/configuration.sqlite`;
    yield* database(
      Effect.gen(function* () {
        const store = yield* Configuration.ReviewConfigurationStore;
        yield* store.putConnection(chat);
        yield* store.retireConnection(chat.id);
        expect(
          (yield* Effect.result(
            store.putConnection({ ...chat, endpoint: "https://changed.invalid/chat/completions" }),
          ))._tag,
        ).toBe("Failure");
      }),
      filename,
    );
    yield* database(
      Effect.gen(function* () {
        const store = yield* Configuration.ReviewConfigurationStore;
        expect(yield* store.getConnection(chat.id)).toEqual({ value: chat, retired: true });
        expect((yield* store.listConnections())[0]?.value).toEqual(chat);
      }),
      filename,
    );
  }),
);

it.effect(
  "OpenRouter immutable routing reopens after retirement without changing old records",
  () =>
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/openrouter-config-")),
        (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
      );
      const filename = `${directory}/configuration.sqlite`;
      const connection = decodeOpenRouterConnection({
        id: "router",
        identity: "router-original",
        label: "Router",
        kind: "chat-completions",
        dialect: "openrouter-strict-v1",
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        routing: { selection: "only", providerSlug: "Provider/region-1" },
      });
      yield* database(
        Effect.gen(function* () {
          const store = yield* Configuration.ReviewConfigurationStore;
          yield* store.putConnection(connection);
          yield* store.retireConnection(connection.id);
          expect(
            (yield* Effect.result(
              store.putConnection({ ...connection, routing: { selection: "router-selected" } }),
            ))._tag,
          ).toBe("Failure");
        }),
        filename,
      );
      yield* database(
        Effect.gen(function* () {
          const store = yield* Configuration.ReviewConfigurationStore;
          expect(yield* store.getConnection(connection.id)).toEqual({
            value: connection,
            retired: true,
          });
        }),
        filename,
      );
    }),
);

it.effect("retains immutable T3 selections with the explicit trusted contract", () =>
  database(
    Effect.gen(function* () {
      const store = yield* Configuration.ReviewConfigurationStore;
      const t3 = yield* decodeT3Connection({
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
      yield* store.putConnection(t3);
      expect((yield* store.getConnection(t3.id))?.value).toEqual(t3);
      expect(
        Configuration.routeContractsMatch(
          { ...route, connectionId: t3.id, nativeContract: "native-trusted-host-v1" },
          t3,
          null,
        ),
      ).toBe(true);
      expect(Configuration.routeContractsMatch({ ...route, connectionId: t3.id }, t3, null)).toBe(
        false,
      );
      expect(
        yield* Effect.flip(store.putConnection({ ...t3, bindingIdentity: "b".repeat(64) })),
      ).toMatchObject({ code: "CONFIGURATION_CONFLICT" });
      yield* store.putExecution(execution);
      yield* store.putConnection(direct);
      const fallback = {
        connectionId: t3.id,
        model: "opencode-go/exact-fallback",
        options: {},
        nativeContract: "native-trusted-host-v1" as const,
      };
      const savedRoute = { ...route, fallback };
      const mixed = {
        ...profile,
        profile: {
          ...profile.profile,
          routes: { ...profile.profile.routes, discovery: savedRoute },
        },
      };
      yield* store.appendProfile(mixed, 0);
      expect(
        (yield* store.getProfile(mixed.profile.id, 1))?.value.profile.routes.discovery,
      ).toEqual(savedRoute);
      const next = (discovery: C.SavedReviewProfile["routes"]["discovery"]) => ({
        ...mixed,
        profile: { ...mixed.profile, version: 2, routes: { ...mixed.profile.routes, discovery } },
      });
      expect(
        (yield* Effect.flip(
          store.appendProfile(
            next({
              ...savedRoute,
              fallback: { connectionId: t3.id, model: fallback.model, options: {} },
            }),
            1,
          ),
        )).code,
      ).toBe("NATIVE_CONTRACT_MISMATCH");
      for (const discovery of [
        { ...savedRoute, options: { variant: "strict" } },
        { ...savedRoute, fallback: { ...fallback, options: { variant: "strict" } } },
      ])
        expect((yield* Effect.flip(store.appendProfile(next(discovery), 1))).code).toBe(
          "CONFIGURATION_INVALID",
        );
      yield* store.retireConnection(t3.id);
      expect((yield* Effect.flip(store.appendProfile(next(savedRoute), 1))).code).toBe(
        "CONFIGURATION_UNAVAILABLE",
      );
      expect(
        (yield* store.getProfile(mixed.profile.id, 1))?.value.profile.routes.discovery,
      ).toEqual(savedRoute);
    }),
  ),
);

it.effect("security_method_defaults_to_current_and_round_trips_adapted", () =>
  database(
    Effect.gen(function* () {
      const store = yield* seed;
      const sql = yield* SqlClient.SqlClient;
      const { securityMethod: _method, ...legacyProfile } = profile.profile;
      const legacy = { ...profile, profile: legacyProfile };
      yield* sql`INSERT INTO review_configuration_profiles (id, current_version) VALUES (${profile.profile.id}, 1)`;
      yield* sql`INSERT INTO review_configuration_profile_versions (id, version, execution_id, body) VALUES (${profile.profile.id}, 1, ${execution.id}, ${JSON.stringify(legacy)})`;
      expect((yield* store.getProfile(profile.profile.id, 1))?.value.profile.securityMethod).toBe(
        "current",
      );
      const successor = {
        ...profile,
        profile: { ...profile.profile, version: 2, securityMethod: "adapted" as const },
      };
      yield* store.appendProfile(successor, 1);
      expect((yield* store.getProfile(profile.profile.id, 2))?.value).toEqual(successor);
      const rows = yield* sql<{
        body: string;
      }>`SELECT body FROM review_configuration_profile_versions WHERE id = ${profile.profile.id} AND version = 1`;
      expect(rows[0]?.body).toBe(JSON.stringify(legacy));
    }),
  ),
);
