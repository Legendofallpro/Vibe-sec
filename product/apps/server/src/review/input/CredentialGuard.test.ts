import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as Sqlite from "@t3tools/shared/nodeSqliteClient";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../persistence/Migrations.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Preparation from "./SecretPreparationStore.ts";

const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeReviewId = Schema.decodeUnknownSync(C.ReviewId);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeProfileId = Schema.decodeUnknownSync(C.ProfileId);
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeT3Binding = Schema.decodeEffect(Configuration.T3ProviderConnectionConfiguration);
const decodeT3Profile = Schema.decodeUnknownEffect(C.SavedReviewProfile);
const decodeT3Job = Schema.decodeEffect(C.ReviewJob);
const decodeT3Task = Schema.decodeUnknownEffect(C.RoleTask);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
// Independent fixture encoding: expected JSON bytes are sorted here, never by production helpers.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")))
      : item,
  );
const raw = "alpha 秘密\r\nomega";
const execution = Schema.decodeUnknownSync(Configuration.ReviewExecutionConfigurationV2)({
  id: "prepared-execution",
  runtime: null,
  preparation: { registry: "", commands: [] },
  scripts: false,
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
const connection = Schema.decodeUnknownSync(Configuration.ResponsesConnectionConfiguration)({
  id: "connection",
  identity: "connection",
  label: "Fixture",
  kind: "openai-responses",
  endpoint: "https://example.invalid/responses",
});
const fallbackConnection = {
  ...connection,
  id: decodeConnectionId("fallback-connection"),
  identity: "fallback-identity",
};
const nativeConnection = Schema.decodeUnknownSync(Configuration.NativeConnectionConfiguration)({
  id: "native-connection",
  identity: "native-identity",
  label: "Synthetic native",
  kind: "claude-native",
  executable: "/synthetic/native",
  home: "/synthetic/home",
  runtimeVersion: "synthetic",
  executableDigest: "d".repeat(64),
});
const route = {
  connectionId: connection.id,
  model: "fixture-model",
  options: {},
  fallback: { connectionId: fallbackConnection.id, model: "fallback-model", options: {} },
};
const profile = Schema.decodeUnknownSync(C.SavedReviewProfile)({
  id: "profile",
  version: 1,
  routes: {
    discovery: route,
    investigation: { ...route, connectionId: nativeConnection.id, fallback: null },
    challenge: route,
    reporting: route,
  },
  limits: {
    jobMs: 90000,
    taskMs: 60000,
    checkMs: 60000,
    preparationMs: 60000,
    modelRequests: 6,
    interventionsPerCandidate: 8,
  },
});
const job = Schema.decodeUnknownSync(C.ReviewJob)({
  id: "review",
  state: "queued",
  input: {
    repositoryId: "repo",
    mode: "automatic",
    input: { kind: "saved", baseRef: "base" },
    profileId: profile.id,
    profileVersion: 1,
    requirements: [{ id: "req", source: "owner", revision: "1", text: raw, digest: hash(raw) }],
    exclusions: [],
    limits: null,
    targetProfileId: null,
  },
  snapshotId: "snapshot",
  baseSnapshotId: "snapshot",
  profile,
  cancellationReason: null,
});
const task = Schema.decodeUnknownSync(C.RoleTask)({
  id: "task",
  reviewId: job.id,
  snapshotId: job.snapshotId,
  role: "discovery",
  route,
  remaining: profile.limits,
  contextArtifactIds: ["source"],
});
const database = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | Preparation.SecretPreparationStore
    | Configuration.ReviewConfigurationStore
    | Reviews.ReviewStore
    | SqlClient.SqlClient
  >,
  filename = ":memory:",
) =>
  Effect.gen(function* () {
    yield* Migrations.runMigrations();
    return yield* effect;
  }).pipe(
    Effect.provide(
      Preparation.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(Configuration.layer, Reviews.layer)),
        Layer.provideMerge(Sqlite.layer({ filename })),
      ),
    ),
  );
const seed = Effect.gen(function* () {
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const reviews = yield* Reviews.ReviewStore;
  yield* configuration.putConnection(connection);
  yield* configuration.putConnection(fallbackConnection);
  yield* configuration.putConnection(nativeConnection);
  yield* configuration.putExecution(execution);
  yield* configuration.appendProfile({ profile, executionId: execution.id }, 0);
  yield* reviews.putSnapshot(
    decodeSnapshot({
      id: job.snapshotId,
      repositoryId: "repo",
      root: "/fixture",
      baseCommit: "base",
      headCommit: null,
      files: [{ path: "file.ts", digest: hash(raw), mode: 420, kind: "file" }],
      requirementsDigest: "requirements",
      configDigest: "configuration",
    }),
  );
  yield* reviews.putArtifact({
    id: decodeArtifactId("source"),
    reviewId: null,
    snapshotId: job.snapshotId,
    kind: "source",
    content: { path: "file.ts", text: raw },
    digest: hash(JSON.stringify({ path: "file.ts", text: raw })),
  });
  yield* reviews.accept(job, "principal", "key", "original-receipt-digest");
  const events = yield* reviews.events(job.id);
  const sql = yield* SqlClient.SqlClient;
  for (const event of events)
    yield* sql`UPDATE review_events SET body = ${JSON.stringify({ ...event, at: new Date(0).toISOString() })} WHERE review_id = ${job.id} AND sequence = ${event.sequence}`;
  yield* reviews.updateJob(job.id, { state: "running" });
  yield* reviews.appendNext(job.id, {
    type: "task.dispatch",
    handler: "dispatch",
    intentId: `task:${task.id}`,
    at: new Date(0).toISOString(),
    payload: { taskId: task.id, role: task.role, attemptId: "attempt", deadline: 60000 },
  });
  yield* reviews.putTask(task);
  yield* reviews.putAttempt({
    id: "attempt",
    taskId: task.id,
    state: "planned",
    requestDigest: hash(canonical(task)),
    remoteStop: "unknown",
  });
  return {
    preparation: yield* Preparation.SecretPreparationStore,
    reviews,
    configuration,
    sql: yield* SqlClient.SqlClient,
  };
});
import * as Guard from "./CredentialGuard.ts";
import * as Credentials from "../CredentialStore.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Session from "./SecretPreparation.ts";

const guardProgram = <A, E>(
  effect: Effect.Effect<A, E, Guard.CredentialGuard>,
  read: (id: string) => Promise<string | undefined>,
  acquired: () => void = () => {},
) =>
  Effect.gen(function* () {
    const reviews = yield* Reviews.ReviewStore,
      configuration = yield* Configuration.ReviewConfigurationStore;
    return yield* effect.pipe(
      Effect.provide(
        Guard.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Reviews.ReviewStore, reviews),
              Layer.succeed(Configuration.ReviewConfigurationStore, configuration),
              Layer.effect(
                Settings.CredentialAccess,
                Effect.gen(function* () {
                  const credentials = yield* Credentials.CredentialStore;
                  return {
                    get: () =>
                      Effect.sync(() => {
                        acquired();
                        return credentials;
                      }),
                  };
                }),
              ).pipe(
                Layer.provide(
                  Credentials.layer.pipe(
                    Layer.provide(
                      Layer.succeed(Credentials.Keyring, {
                        platform: "darwin",
                        entry: (_service, id) => ({
                          getPassword: () => read(id),
                          setPassword: async () => {},
                          deleteCredential: async () => false,
                        }),
                      }),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  });
const materialFor = (text: string): Session.SecretMaterial => ({
  id: "synthetic-material",
  reviewId: job.id,
  origin: { kind: "requirement", requirementIndex: 0, field: "text" },
  bytes: Buffer.from(text),
});
const seedT3 = (mixed = false) =>
  Effect.gen(function* () {
    const seeded = yield* seed;
    const binding = yield* decodeT3Binding({
      id: "t3-selection",
      identity: "t3-revision",
      label: "T3",
      kind: "t3-provider",
      nativeContract: "native-trusted-host-v1",
      providerInstanceId: "instance",
      bindingIdentity: "a".repeat(64),
      reviewProfileId: "opencode-2-review-v1",
      bridgeVersion: "t3-review-bridge-v1",
    });
    yield* seeded.configuration.putConnection(binding);
    const selectedRoute = {
      connectionId: binding.id,
      model: "opencode-go/model",
      options: {},
      nativeContract: "native-trusted-host-v1",
      fallback: null,
    };
    const selectedProfile = yield* decodeT3Profile({
      ...profile,
      id: "t3-profile",
      routes: {
        discovery: selectedRoute,
        investigation: selectedRoute,
        challenge: mixed ? route : selectedRoute,
        reporting: selectedRoute,
      },
    });
    yield* seeded.configuration.appendProfile(
      { profile: selectedProfile, executionId: execution.id },
      0,
    );
    const selectedJob = yield* decodeT3Job({
      ...job,
      id: "t3-job",
      input: {
        ...job.input,
        profileId: selectedProfile.id,
        nativeContractIntent: "native-trusted-host-v1",
      },
      profile: selectedProfile,
    });
    yield* seeded.reviews.accept(selectedJob, "owner", "t3-key", "digest");
    const selectedTask = yield* decodeT3Task({
      ...task,
      id: "t3-task",
      reviewId: selectedJob.id,
      route: selectedRoute,
    });
    yield* seeded.reviews.putTask(selectedTask);
    return { ...seeded, binding, selectedJob, selectedTask };
  });
it.effect.each([false, true])(
  "T3 selection preserves nonsecret binding and masks only real direct credentials (mixed=%s)",
  (mixed) =>
    database(
      Effect.gen(function* () {
        const { binding, selectedJob, selectedTask } = yield* seedT3(mixed);
        const reads: string[] = [];
        let acquired = 0;
        yield* guardProgram(
          Effect.gen(function* () {
            const session = yield* Effect.flatMap(Guard.CredentialGuard, (guard) =>
              guard.open(selectedJob),
            );
            yield* session.registerSelected(selectedTask, binding.id, binding.bindingIdentity);
            const text = `${binding.bindingIdentity} real-direct-secret`;
            const masked = yield* session.mask({ ...materialFor(text), reviewId: selectedJob.id });
            const result = Buffer.from(masked.bytes).toString();
            expect(result).toContain(binding.bindingIdentity);
            expect(result.includes("real-direct-secret")).toBe(!mixed);
            expect(
              (yield* Effect.flip(
                session.finalizeProviderBody(selectedTask, binding.id, {}, binding.bindingIdentity),
              )).code,
            ).toBe("CREDENTIAL_GUARD_UNAVAILABLE");
            yield* session.close();
            expect(
              (yield* Effect.flip(
                session.registerSelected(selectedTask, binding.id, binding.bindingIdentity),
              )).code,
            ).toBe("CREDENTIAL_GUARD_UNAVAILABLE");
          }),
          async (id) => {
            reads.push(id);
            return "real-direct-secret";
          },
          () => {
            acquired++;
          },
        );
        expect(reads).not.toContain(binding.id);
        if (mixed) {
          expect(reads).toContain(connection.id);
          expect(acquired).toBeGreaterThan(0);
        } else {
          expect(reads).toEqual([]);
          expect(acquired).toBe(0);
        }
      }),
    ),
);
it.effect("T3 selection denies wrong, foreign and changed immutable binding", () =>
  database(
    Effect.gen(function* () {
      const { binding, selectedJob, selectedTask, sql } = yield* seedT3();
      yield* guardProgram(
        Effect.gen(function* () {
          const session = yield* Effect.flatMap(Guard.CredentialGuard, (guard) =>
            guard.open(selectedJob),
          );
          expect(
            (yield* Effect.flip(session.registerSelected(selectedTask, binding.id, "b".repeat(64))))
              .code,
          ).toBe("CREDENTIAL_GUARD_UNAVAILABLE");
          expect(
            (yield* Effect.flip(
              session.registerSelected(
                { ...selectedTask, id: C.TaskId.make("foreign") },
                binding.id,
                binding.bindingIdentity,
              ),
            )).code,
          ).toBe("CREDENTIAL_GUARD_UNAVAILABLE");
          yield* session.registerSelected(selectedTask, binding.id, binding.bindingIdentity);
          yield* sql`UPDATE review_configuration_connections SET retired = 1 WHERE id = ${binding.id}`;
          expect(
            (yield* Effect.flip(
              session.registerSelected(selectedTask, binding.id, binding.bindingIdentity),
            )).code,
          ).toBe("CREDENTIAL_GUARD_UNAVAILABLE");
        }),
        async () => undefined,
      );
    }),
  ),
);
it.effect("guard_only_resolves_original_direct_refs", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      let acquisitions = 0;
      const reads: string[] = [];
      yield* guardProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Guard.CredentialGuard).open(job);
          expect(acquisitions).toBe(0);
          yield* session.mask(materialFor("ordinary"));
          expect(reads).toEqual([connection.id, fallbackConnection.id]);
          expect(acquisitions).toBe(1);
          yield* session.close();
        }),
        async (id) => {
          reads.push(id);
          return undefined;
        },
        () => acquisitions++,
      );
    }),
  ),
);
it.effect("guard_rejects_known_output_values_without_rescanning", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      let reads = 0;
      const key = 'synthetic-"秘密"-key';
      yield* guardProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Guard.CredentialGuard).open(job);
          yield* session.mask(materialFor("ordinary"));
          const before = reads;
          for (const spelling of Guard.credentialSpellings(key)) {
            const failure = yield* Effect.flip(
              session.assertNoKnownValue(task, { value: spelling }),
            );
            expect(failure.code).toBe("KNOWN_SECRET_OUTPUT");
            expect(JSON.stringify(failure)).not.toContain(spelling);
          }
          yield* session.assertNoKnownValue(task, {
            identifier: "validateRepositoryAuthorizationBoundary",
          });
          expect(reads).toBe(before);
          expect(
            (yield* Effect.flip(
              session.registerSelected(task, decodeConnectionId("unrelated"), key),
            )).code,
          ).toBe("CREDENTIAL_GUARD_UNAVAILABLE");
          const generation = yield* session.registerSelected(task, connection.id, key);
          expect(generation.generationId).toMatch(/^[a-f0-9-]+$/);
          const body = yield* session.finalizeProviderBody(
            task,
            connection.id,
            { input: "safe" },
            key,
          );
          expect(Object.isFrozen(body.body)).toBe(true);
          expect(JSON.stringify(body.body)).toBe(body.serializedBody);
          expect(body.bodyDigest).toBe(hash(body.serializedBody));
          yield* session.close();
        }),
        async (id) => {
          reads++;
          return id === connection.id ? key : undefined;
        },
      );
    }),
  ),
);
it.effect("new_connection_revision_does_not_retarget_job", () =>
  database(
    Effect.gen(function* () {
      const { configuration } = yield* seed;
      const reads: string[] = [];
      yield* guardProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Guard.CredentialGuard).open(job);
          const changed = {
            ...connection,
            id: decodeConnectionId("new-connection"),
            identity: "new-revision",
          };
          yield* configuration.putConnection(changed);
          const newer = {
            ...profile,
            version: 2,
            routes: Object.fromEntries(
              Object.entries(profile.routes).map(([role, value]) => [
                role,
                { ...value, connectionId: changed.id },
              ]),
            ) as typeof profile.routes,
          };
          yield* configuration.appendProfile({ profile: newer, executionId: execution.id }, 1);
          yield* session.mask(materialFor("ordinary"));
          expect(reads).toEqual([connection.id, fallbackConnection.id]);
          expect(
            (yield* Effect.flip(session.registerSelected(task, changed.id, "new-key"))).code,
          ).toBe("CREDENTIAL_GUARD_UNAVAILABLE");
          yield* session.close();
        }),
        async (id) => {
          reads.push(id);
          return "old-key";
        },
      );
    }),
  ),
);
it.effect("all_known_spellings_are_masked_before_stdin", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      const key = 'synthetic-"秘密"-key';
      yield* guardProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Guard.CredentialGuard).open(job);
          const spellings = Guard.credentialSpellings(key);
          const text = spellings.join("\r\n");
          const result = yield* session.mask(materialFor(text));
          expect(result.bytes.length).toBe(Buffer.byteLength(text));
          const masked = Buffer.from(result.bytes).toString();
          for (const spelling of spellings) expect(masked).not.toContain(spelling);
          expect(masked.split("\r\n")).toHaveLength(spellings.length);
          const safe = "validateRepositoryAuthorizationBoundary ZGF0YS1pZGVudGlmaWVy";
          expect(Buffer.from((yield* session.mask(materialFor(safe))).bytes).toString()).toBe(safe);
          yield* session.close();
        }),
        async (id) => (id === connection.id ? key : undefined),
      );
    }),
  ),
);
it.effect("native_only_guard_does_not_acquire_credentials", () =>
  database(
    Effect.gen(function* () {
      const { configuration, reviews } = yield* seed;
      const nativeRoute = { ...route, connectionId: nativeConnection.id, fallback: null };
      const nativeProfile = {
        ...profile,
        id: decodeProfileId("native-profile"),
        routes: {
          discovery: nativeRoute,
          investigation: nativeRoute,
          challenge: nativeRoute,
          reporting: nativeRoute,
        },
      };
      yield* configuration.appendProfile({ profile: nativeProfile, executionId: execution.id }, 0);
      const nativeJob = {
        ...job,
        id: decodeReviewId("native-review"),
        profile: nativeProfile,
        input: { ...job.input, profileId: nativeProfile.id },
      };
      yield* reviews.accept(nativeJob, "principal", "native-key", "native-digest");
      let acquired = 0;
      yield* guardProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Guard.CredentialGuard).open(nativeJob);
          const result = yield* session.mask({
            ...materialFor("ordinary"),
            reviewId: nativeJob.id,
          });
          expect(Buffer.from(result.bytes).toString()).toBe("ordinary");
          yield* session.close();
        }),
        async () => {
          throw new Error("native account lookup prohibited");
        },
        () => acquired++,
      );
      expect(acquired).toBe(0);
    }),
  ),
);

it.effect(
  "prepared_guard_retains_original_and_replacement_scoped_spellings_after_refresh_and_absence",
  () =>
    database(
      Effect.gen(function* () {
        yield* seed;
        let current: string | undefined = "task4-original-key";
        const reads: string[] = [];
        yield* guardProgram(
          Effect.gen(function* () {
            const guard = yield* (yield* Guard.CredentialGuard).open(job);
            const original = yield* guard.registerSelected(task, connection.id, current!);
            current = "task4-replacement-key";
            expect(
              (yield* Effect.result(
                guard.registerSelected(task, connection.id, "task4-unrelated-actual"),
              ))._tag,
            ).toBe("Failure");
            const values = ["task4-original-key", "task4-replacement-key", "task4-fallback-key"];
            const masked = yield* guard.mask(
              materialFor([...values, "task4-unrelated-actual"].join(" ")),
            );
            const text = Buffer.from(masked.bytes).toString("utf8");
            for (const value of values) expect(text).not.toContain(value);
            expect(text).toContain("task4-unrelated-actual");
            expect(masked.generationId).not.toBe(original.generationId);
            current = undefined;
            const absent = yield* guard.mask(materialFor(values.join(" ")));
            for (const value of values)
              expect(Buffer.from(absent.bytes).toString("utf8")).not.toContain(value);
            expect(
              (yield* Effect.result(
                guard.finalizeProviderBody(
                  task,
                  connection.id,
                  { input: "ordinary" },
                  "task4-original-key",
                ),
              ))._tag,
            ).toBe("Failure");
            expect(new Set(reads)).toEqual(new Set([connection.id, fallbackConnection.id]));
          }),
          async (id) => {
            reads.push(id);
            return id === connection.id ? current : "task4-fallback-key";
          },
        );
      }),
    ),
);

it.effect("prepared_guard_combined_rotation_vocabulary_stays_bounded", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      let current = "";
      yield* guardProgram(
        Effect.gen(function* () {
          const guard = yield* (yield* Guard.CredentialGuard).open(job);
          let completed = 0;
          let failure: C.ReviewError | undefined;
          for (let i = 0; i < 40; i++) {
            current = `task4-${i}-` + "x".repeat(16000);
            const result = yield* Effect.result(guard.mask(materialFor("ordinary")));
            if (result._tag === "Failure") {
              failure = result.failure;
              break;
            }
            completed++;
          }
          expect(completed).toBeGreaterThan(1);
          expect(completed).toBeLessThan(40);
          expect(failure?.code).toBe("PREPARATION_VOCABULARY_LIMIT");
          expect(JSON.stringify(failure)).not.toContain(current);
        }),
        async (id) => (id === connection.id ? current : undefined),
      );
    }),
  ),
);
