import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";

it.effect(
  "060 upgrades 059 additively and keeps original records with immutable indexed attempt history",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Migrations.runMigrations({ toMigrationInclusive: 59 });
      yield* sql`INSERT INTO review_connection_capabilities (id, key_digest, body) VALUES ('evidence', 'original', '{"retained":true}')`;
      yield* sql`INSERT INTO review_configuration_connections (id, body) VALUES ('connection', '{"original":true}')`;
      yield* sql`INSERT INTO review_snapshots (id, repository_id, body) VALUES ('snapshot', 'repo', '{}')`;
      yield* sql`INSERT INTO review_jobs (id, repository_id, snapshot_id, base_snapshot_id, state, body) VALUES ('job', 'repo', 'snapshot', 'snapshot', 'queued', '{"original":true}')`;
      yield* sql`INSERT INTO review_tasks (id, review_id, snapshot_id, body) VALUES ('task', 'job', 'snapshot', '{"original":true}')`;
      yield* sql`INSERT INTO review_attempts (id, task_id, state, remote_stop, body) VALUES ('attempt', 'task', 'completed', 'confirmed', '{"original":true}')`;
      yield* sql`INSERT INTO review_artifacts (id, review_id, snapshot_id, body) VALUES ('report', 'job', 'snapshot', '{"report":"original bytes"}')`;
      expect(yield* Migrations.runMigrations({ toMigrationInclusive: 60 })).toEqual([
        [60, "ReviewAttemptCapabilities"],
      ]);
      expect(
        (yield* sql<{ name: string }>`PRAGMA table_info(review_attempt_capabilities)`).map(
          (row) => row.name,
        ),
      ).toEqual(["attempt_id", "task_id", "review_id", "key_digest", "body"]);
      expect(
        yield* sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'review_attempt_capabilities_key'`,
      ).toHaveLength(1);
      expect(yield* sql`SELECT * FROM review_attempt_capabilities`).toEqual([]);
      for (const table of [
        "review_jobs",
        "review_tasks",
        "review_attempts",
        "review_configuration_connections",
      ])
        expect(yield* sql`SELECT body FROM ${sql(table)}`).toEqual([{ body: '{"original":true}' }]);
      expect(yield* sql`SELECT body FROM review_connection_capabilities`).toEqual([
        { body: '{"retained":true}' },
      ]);
      expect(yield* sql`SELECT body FROM review_artifacts`).toEqual([
        { body: '{"report":"original bytes"}' },
      ]);
      yield* sql`INSERT INTO review_attempt_capabilities VALUES ('attempt', 'task', 'job', 'opaque', '{}')`;
      for (const operation of [
        sql`UPDATE review_attempt_capabilities SET body = 'changed'`,
        sql`UPDATE review_attempt_capabilities SET key_digest = 'changed'`,
        sql`DELETE FROM review_attempt_capabilities`,
      ])
        expect((yield* Effect.result(operation))._tag).toBe("Failure");
      expect(yield* Migrations.runMigrations({ toMigrationInclusive: 60 })).toEqual([]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect("060 is included on a fresh database", () =>
  Effect.gen(function* () {
    expect(yield* Migrations.runMigrations()).toContainEqual([60, "ReviewAttemptCapabilities"]);
    expect(yield* (yield* SqlClient.SqlClient)`SELECT * FROM review_attempt_capabilities`).toEqual(
      [],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
