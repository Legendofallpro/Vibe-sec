import * as NodeFSP from "node:fs/promises";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import * as Migrations from "../persistence/Migrations.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Store from "./ReviewCapabilityStore.ts";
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
