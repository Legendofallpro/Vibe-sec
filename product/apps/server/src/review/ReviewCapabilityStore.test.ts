import * as NodeFSP from "node:fs/promises";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import * as R from "@t3tools/contracts";
import * as Projection from "./ReviewCapabilityProjection.ts";
import * as Migrations from "../persistence/Migrations.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Store from "./ReviewCapabilityStore.ts";
import * as Reviews from "./ReviewStore.ts";
import * as Result from "./worker/VitestResult.ts";
const decodeRecord = Schema.decodeUnknownSync(C.CapabilityRecord);
const connection = Schema.decodeUnknownSync(Configuration.ResponsesConnectionConfiguration)({
  id: "saved",
  identity: "revision-one",
  label: "Private label",
  kind: "openai-responses",
  endpoint: "https://private-endpoint.invalid/responses",
});
const database = (filename = ":memory:") =>
  Store.layer.pipe(
    Layer.provideMerge(Configuration.layer),
    Layer.provideMerge(Reviews.layer),
    Layer.provideMerge(NodeSqliteClient.layer({ filename })),
  );
const evidence = Effect.gen(function* () {
  const key = yield* Key.deriveKey(connection, "exact-model", "discovery");
  return decodeRecord({
    id: "evidence",
    key,
    recordedAt: "2026-10-18T00:00:00.000Z",
    source: "synthetic",
    outcome: "passed",
    advertised: Key.declaration(connection).advertised,
    observed: Key.declaration(connection).advertised,
    limitations: ["live-support-unverified"],
    evidenceArtifactIds: [],
  });
});
it.effect(
  "append is closed, canonical, identity-bound and idempotent only for identical evidence",
  () =>
    Effect.gen(function* () {
      yield* Migrations.runMigrations();
      const configuration = yield* Configuration.ReviewConfigurationStore;
      const store = yield* Store.ReviewCapabilityStore;
      yield* configuration.putConnection(connection);
      const row = yield* evidence;
      yield* store.appendEvidence(row);
      yield* store.appendEvidence(row);
      expect(yield* store.listForKey(Key.keyDigest(row.key))).toEqual([row]);
      for (const [value, code] of [
        [{ ...row, outcome: "failed" }, "CAPABILITY_CONFLICT"],
        [{ ...row, id: "other", private: "private-canary" }, "CAPABILITY_INVALID"],
        [
          { ...row, id: "other", key: { ...row.key, configurationIdentity: "wrong-revision" } },
          "CAPABILITY_INVALID",
        ],
        [
          { ...row, id: "other", key: { ...row.key, endpointDigest: "f".repeat(64) } },
          "CAPABILITY_INVALID",
        ],
        [
          { ...row, id: "other", advertised: ["native-dispatch-accounting-v1"], observed: [] },
          "CAPABILITY_INVALID",
        ],
        [
          { ...row, id: "other", advertised: [], observed: ["four-review-tools-v1"] },
          "CAPABILITY_INVALID",
        ],
        [
          { ...row, id: "other", source: "live", evidenceArtifactIds: ["retained-artifact"] },
          "CAPABILITY_LIVE_UNAVAILABLE",
        ],
      ] as const) {
        const failure = yield* Effect.flip(store.appendEvidence(value as C.CapabilityRecord));
        expect(failure.code).toBe(code);
        expect(JSON.stringify(failure)).not.toMatch(
          /private-canary|private-endpoint|wrong-revision/,
        );
      }
      yield* configuration.retireConnection(connection.id);
      const documented = decodeRecord({
        ...row,
        id: "documentation",
        source: "documentation",
        outcome: "declared",
        observed: [],
      });
      yield* store.appendEvidence(documented);
      expect(yield* store.listForKey(Key.keyDigest(row.key))).toHaveLength(2);
      expect(
        yield* store.listForKey(Key.keyDigest({ ...row.key, model: "different-model" })),
      ).toEqual([]);
    }).pipe(Effect.provide(database())),
);
it.effect("raw SQL update/delete cannot rewrite immutable evidence or key identity", () =>
  Effect.gen(function* () {
    yield* Migrations.runMigrations();
    const sql = yield* SqlClient.SqlClient;
    yield* (yield* Configuration.ReviewConfigurationStore).putConnection(connection);
    const store = yield* Store.ReviewCapabilityStore;
    const row = yield* evidence;
    yield* store.appendEvidence(row);
    for (const operation of [
      sql`UPDATE review_connection_capabilities SET body = '{}' WHERE id = 'evidence'`,
      sql`UPDATE review_connection_capabilities SET key_digest = 'changed' WHERE id = 'evidence'`,
      sql`DELETE FROM review_connection_capabilities WHERE id = 'evidence'`,
    ])
      expect((yield* Effect.result(operation))._tag).toBe("Failure");
    expect(yield* store.listForKey(Key.keyDigest(row.key))).toEqual([row]);
  }).pipe(Effect.provide(database())),
);
it.effect("reopens original evidence and retired saved identity without modification", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/capability-store-")),
      (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
    );
    const filename = `${directory}/retained.sqlite`;
    const row = yield* evidence;
    yield* Effect.gen(function* () {
      yield* Migrations.runMigrations();
      const configuration = yield* Configuration.ReviewConfigurationStore;
      yield* configuration.putConnection(connection);
      yield* (yield* Store.ReviewCapabilityStore).appendEvidence(row);
      yield* configuration.retireConnection(connection.id);
    }).pipe(Effect.provide(database(filename)), Effect.scoped);
    yield* Effect.gen(function* () {
      expect(yield* Migrations.runMigrations()).toEqual([]);
      expect(
        yield* (yield* Store.ReviewCapabilityStore).listForKey(Key.keyDigest(row.key)),
      ).toEqual([row]);
      expect(
        yield* (yield* Configuration.ReviewConfigurationStore).getConnection(connection.id),
      ).toEqual({ value: connection, retired: true });
    }).pipe(Effect.provide(database(filename)), Effect.scoped);
  }).pipe(Effect.scoped),
);
it.effect(
  "invalid persisted bodies and id/key disagreement fail closed with private-safe errors",
  () =>
    Effect.gen(function* () {
      const row = yield* evidence;
      for (const variant of [
        { id: "evidence", body: '{"private-canary":', digest: Key.keyDigest(row.key) },
        { id: "mismatched", body: Result.canonicalJson(row), digest: Key.keyDigest(row.key) },
        {
          id: "evidence",
          body: Result.canonicalJson({ ...row, key: { ...row.key, role: "reporting" } }),
          digest: Key.keyDigest(row.key),
        },
        {
          id: "evidence",
          body: Result.canonicalJson({
            ...row,
            key: { ...row.key, configurationIdentity: "wrong-revision" },
          }),
          digest: Key.keyDigest({ ...row.key, configurationIdentity: "wrong-revision" }),
        },
        {
          id: "evidence",
          body: Result.canonicalJson({ ...row, private: "private-canary" }),
          digest: Key.keyDigest(row.key),
        },
        { id: "evidence", body: "x".repeat(65537), digest: Key.keyDigest(row.key) },
      ])
        yield* Effect.gen(function* () {
          yield* Migrations.runMigrations();
          yield* (yield* Configuration.ReviewConfigurationStore).putConnection(connection);
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO review_connection_capabilities (id,key_digest,body) VALUES (${variant.id}, ${variant.digest}, ${variant.body})`;
          const failure = yield* Effect.flip(
            (yield* Store.ReviewCapabilityStore).listForKey(variant.digest),
          );
          expect(failure.code).toBe("CAPABILITY_STORAGE");
          expect(JSON.stringify(failure)).not.toMatch(/private-canary|wrong-revision/);
        }).pipe(Effect.provide(database()), Effect.scoped);
    }),
);
it.effect(
  "retained trusted live-shaped rows can be read but 513 matching records fail rather than truncate",
  () =>
    Effect.gen(function* () {
      yield* Migrations.runMigrations();
      yield* (yield* Configuration.ReviewConfigurationStore).putConnection(connection);
      const sql = yield* SqlClient.SqlClient;
      const row = yield* evidence;
      const live = decodeRecord({
        ...row,
        source: "live",
        evidenceArtifactIds: ["retained-producer-artifact"],
      });
      yield* sql`INSERT INTO review_connection_capabilities (id,key_digest,body) VALUES (${live.id}, ${Key.keyDigest(live.key)}, ${Result.canonicalJson(live)})`;
      const store = yield* Store.ReviewCapabilityStore;
      expect(yield* store.listForKey(Key.keyDigest(row.key))).toEqual([live]);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          for (let index = 0; index < 511; index++) {
            const saved = { ...row, id: `retained-${index}` };
            yield* sql`INSERT INTO review_connection_capabilities (id,key_digest,body) VALUES (${saved.id}, ${Key.keyDigest(saved.key)}, ${Result.canonicalJson(saved)})`;
          }
        }),
      );
      expect(yield* store.listForKey(Key.keyDigest(row.key))).toHaveLength(512);
      yield* store.appendEvidence({ ...row, id: "overflow" });
      expect((yield* Effect.flip(store.listForKey(Key.keyDigest(row.key)))).code).toBe(
        "CAPABILITY_LIMIT",
      );
    }).pipe(Effect.provide(database())),
);

const decodeBindingExecution = Schema.decodeUnknownSync(Configuration.ExecutionConfiguration);
const decodeBindingProfile = Schema.decodeUnknownSync(R.SavedReviewProfile);
const decodeBindingJob = Schema.decodeUnknownSync(R.ReviewJob);
const decodeBindingSnapshot = Schema.decodeUnknownSync(R.SourceSnapshot);
const decodeBindingTask = Schema.decodeUnknownSync(R.RoleTask);
const decodeAttemptBinding = Schema.decodeUnknownSync(C.AttemptCapabilityBinding);
const plannedBinding = Effect.gen(function* () {
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const reviews = yield* Reviews.ReviewStore;
  yield* configuration.putConnection(connection);
  yield* configuration.putExecution(
    decodeBindingExecution({
      id: "execution",
      runtime: null,
      preparation: { registry: "https://registry.npmjs.org/", commands: [] },
      scripts: false,
    }),
  );
  const route = { connectionId: connection.id, model: "exact-model", options: {}, fallback: null };
  const profile = decodeBindingProfile({
    id: "binding-profile",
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
  yield* configuration.appendProfile({ profile, executionId: "execution" }, 0);
  const job = decodeBindingJob({
    id: "binding-review",
    state: "queued",
    input: {
      repositoryId: "repo",
      mode: "automatic",
      input: { kind: "committed", baseRef: "base", headRef: "head" },
      profileId: profile.id,
      profileVersion: 1,
      requirements: [],
      exclusions: [],
      limits: null,
      targetProfileId: null,
    },
    snapshotId: "binding-snapshot",
    baseSnapshotId: "binding-snapshot",
    profile,
    cancellationReason: null,
  });
  yield* reviews.putSnapshot(
    decodeBindingSnapshot({
      id: job.snapshotId,
      repositoryId: "repo",
      root: "/private/snapshot-canary",
      baseCommit: "base",
      headCommit: "head",
      files: [],
      requirementsDigest: "digest",
      configDigest: "digest",
    }),
  );
  yield* reviews.accept(job, "owner", "binding-key", "digest");
  const task = decodeBindingTask({
    id: "binding-task",
    reviewId: job.id,
    snapshotId: job.snapshotId,
    role: "discovery",
    route,
    remaining: profile.limits,
    contextArtifactIds: [],
  });
  yield* reviews.putTask(task);
  const attempt: Reviews.StoredAttempt = {
    id: "binding-attempt",
    taskId: task.id,
    state: "planned",
    remoteStop: "confirmed",
    requestDigest: Result.digest(Result.canonicalJson(task)),
  };
  yield* reviews.putAttempt(attempt);
  const key = yield* Key.deriveKey(connection, task.route.model, task.role);
  const binding = decodeAttemptBinding({
    attemptId: attempt.id,
    taskId: task.id,
    reviewId: job.id,
    requestDigest: attempt.requestDigest,
    key,
    keyDigest: Key.keyDigest(key),
    recordedAt: "2026-10-18T00:01:00.000Z",
    inspection: Projection.project(key, Key.declaration(connection), []),
  });
  return { configuration, reviews, job, task, attempt, binding };
});
it.effect(
  "binds only original planned authority and exact captured provenance; later appends do not change the snapshot",
  () =>
    Effect.gen(function* () {
      yield* Migrations.runMigrations();
      const { binding, reviews, attempt } = yield* plannedBinding;
      const store = yield* Store.ReviewCapabilityStore;
      const record = yield* evidence;
      yield* store.appendEvidence(record);
      const original = {
        ...binding,
        inspection: Projection.project(binding.key, Key.declaration(connection), [record]),
      };
      yield* store.appendEvidence({
        ...record,
        id: "later",
        recordedAt: "2026-10-18T00:02:00.000Z",
        outcome: "failed",
      });
      for (const invalid of [
        { ...original, requestDigest: "f".repeat(64) },
        { ...original, taskId: R.TaskId.make("unrelated") },
        { ...original, reviewId: R.ReviewId.make("unrelated") },
        { ...original, key: { ...original.key, configurationIdentity: "foreign" } },
        {
          ...original,
          inspection: { ...original.inspection, status: "validated", checkedAt: record.recordedAt },
        },
        { ...original, inspection: { ...original.inspection, observed: ["four-review-tools-v1"] } },
        {
          ...original,
          inspection: {
            ...original.inspection,
            records: [{ ...original.inspection.records[0], outcome: "failed" }],
          },
        },
        {
          ...original,
          inspection: {
            ...original.inspection,
            records: [{ ...original.inspection.records[0], id: "missing" }],
            recordIds: ["missing"],
          },
        },
      ]) {
        const failure = yield* Effect.flip(
          store.bindAttempt(invalid as C.AttemptCapabilityBinding),
        );
        expect(failure.code).toBe("CAPABILITY_BINDING_INVALID");
        expect(JSON.stringify(failure)).not.toMatch(/private-endpoint|foreign|snapshot-canary/);
      }
      yield* store.bindAttempt(original);
      yield* reviews.putAttempt({ ...attempt, state: "completed" });
      yield* store.bindAttempt(original);
      expect(yield* store.getAttemptBinding(attempt.id)).toEqual(original);
      expect(
        (yield* Effect.flip(
          store.bindAttempt({ ...original, recordedAt: "2026-10-18T00:03:00.000Z" }),
        )).code,
      ).toBe("CAPABILITY_CONFLICT");
      expect(yield* store.getAttemptBinding("absent")).toBeNull();
      expect(yield* store.listForKey(original.keyDigest)).toHaveLength(2);
    }).pipe(Effect.provide(database())),
);
it.effect(
  "refuses retroactive binding after state or dispatch and refuses foreign evidence even with a public-looking summary",
  () =>
    Effect.gen(function* () {
      for (const reason of ["running", "dispatch", "foreign-evidence"] as const)
        yield* Effect.gen(function* () {
          yield* Migrations.runMigrations();
          const { binding, reviews, attempt, task } = yield* plannedBinding;
          const store = yield* Store.ReviewCapabilityStore;
          if (reason === "running") yield* reviews.putAttempt({ ...attempt, state: "running" });
          if (reason === "dispatch")
            yield* reviews.appendNext(binding.reviewId, {
              type: "task.dispatch",
              handler: "dispatch",
              at: "2026-10-18T00:00:00Z",
              payload: { taskId: task.id, attemptId: attempt.id },
            });
          let candidate = binding;
          if (reason === "foreign-evidence") {
            const record = {
              ...(yield* evidence),
              key: { ...binding.key, model: "foreign-model" },
            };
            yield* store.appendEvidence(record);
            candidate = {
              ...binding,
              inspection: Projection.project(binding.key, Key.declaration(connection), [record]),
            };
          }
          expect((yield* Effect.flip(store.bindAttempt(candidate))).code).toBe(
            "CAPABILITY_BINDING_INVALID",
          );
          expect(yield* store.getAttemptBinding(attempt.id)).toBeNull();
        }).pipe(Effect.provide(database()), Effect.scoped);
    }),
);
it.effect(
  "binding raw SQL cannot update or delete; invalid retained bodies fail safely instead of becoming legacy unknown",
  () =>
    Effect.gen(function* () {
      for (const variant of [
        "valid",
        "json",
        "oversize",
        "digest",
        "task",
        "column",
        "extra",
        "provenance",
      ] as const)
        yield* Effect.gen(function* () {
          yield* Migrations.runMigrations();
          const { binding } = yield* plannedBinding;
          const store = yield* Store.ReviewCapabilityStore;
          const sql = yield* SqlClient.SqlClient;
          if (variant === "valid") {
            yield* store.bindAttempt(binding);
            for (const operation of [
              sql`UPDATE review_attempt_capabilities SET body = '{}'`,
              sql`UPDATE review_attempt_capabilities SET key_digest = 'changed'`,
              sql`DELETE FROM review_attempt_capabilities`,
            ])
              expect((yield* Effect.result(operation))._tag).toBe("Failure");
            expect(yield* store.getAttemptBinding(binding.attemptId)).toEqual(binding);
            return;
          }
          const body =
            variant === "json"
              ? '{"private-canary":'
              : variant === "oversize"
                ? "x".repeat(1048577)
                : Result.canonicalJson(
                    variant === "digest"
                      ? {
                          ...binding,
                          keyDigest: "f".repeat(64),
                          inspection: { ...binding.inspection, keyDigest: "f".repeat(64) },
                        }
                      : variant === "task"
                        ? { ...binding, requestDigest: "f".repeat(64) }
                        : variant === "extra"
                          ? { ...binding, private: "private-canary" }
                          : variant === "provenance"
                            ? {
                                ...binding,
                                inspection: { ...binding.inspection, recordIds: ["missing"] },
                              }
                            : binding,
                  );
          yield* sql`INSERT INTO review_attempt_capabilities VALUES (${binding.attemptId}, ${variant === "column" ? "foreign" : binding.taskId}, ${binding.reviewId}, ${binding.keyDigest}, ${body})`;
          const failure = yield* Effect.flip(store.getAttemptBinding(binding.attemptId));
          expect(failure.code).toBe("CAPABILITY_STORAGE");
          expect(JSON.stringify(failure)).not.toMatch(/private-canary|foreign|private-endpoint/);
        }).pipe(Effect.provide(database()), Effect.scoped);
    }),
);
it.effect(
  "reopens the immutable attempt snapshot after configuration retirement and preserves original bytes",
  () =>
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/capability-binding-")),
        (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
      );
      const filename = `${directory}/history.sqlite`;
      const binding = yield* Effect.gen(function* () {
        yield* Migrations.runMigrations();
        const { binding, configuration } = yield* plannedBinding;
        yield* (yield* Store.ReviewCapabilityStore).bindAttempt(binding);
        yield* configuration.retireConnection(connection.id);
        yield* configuration.retireProfile(R.ProfileId.make("binding-profile"));
        return binding;
      }).pipe(Effect.provide(database(filename)), Effect.scoped);
      yield* Effect.gen(function* () {
        expect(yield* Migrations.runMigrations()).toEqual([]);
        expect(
          yield* (yield* Store.ReviewCapabilityStore).getAttemptBinding(binding.attemptId),
        ).toEqual(binding);
        expect(
          (yield* (yield* SqlClient.SqlClient)<{
            body: string;
          }>`SELECT body FROM review_attempt_capabilities`)[0]?.body,
        ).toBe(Result.canonicalJson(binding));
      }).pipe(Effect.provide(database(filename)), Effect.scoped);
    }).pipe(Effect.scoped),
);
