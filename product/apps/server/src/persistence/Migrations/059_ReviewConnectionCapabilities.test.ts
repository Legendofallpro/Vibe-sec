import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";
it.effect(
  "059 creates only indexed immutable evidence and upgrades 058 retaining existing data",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Migrations.runMigrations({ toMigrationInclusive: 58 });
      yield* sql`INSERT INTO review_configuration_connections (id,body) VALUES ('saved', '{"original":true}')`;
      yield* sql`INSERT INTO review_snapshots (id, repository_id, body) VALUES ('snapshot', 'repo', '{"preserved":true}')`;
      yield* sql`INSERT INTO review_jobs (id, repository_id, snapshot_id, base_snapshot_id, state, body) VALUES ('job', 'repo', 'snapshot', 'snapshot', 'queued', '{"accepted":true}')`;
      yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at) VALUES ('session', 'owner', '["access:write"]', 'bearer-access-token', '2026-01-01', '2027-01-01')`;
      expect(yield* Migrations.runMigrations()).toEqual([
        [59, "ReviewConnectionCapabilities"],
        [60, "ReviewAttemptCapabilities"],
        [61, "ReviewDeepSecurityAttempts"],
        [62, "ReviewDeepSecuritySettings"],
        [63, "ReviewTargets"],
        [64, "SecurityCoverage"],
        [65, "ReviewFindingProjection"],
        [66, "SecurityCoverageReuse"],
        [67, "ReviewMonitors"],
        [68, "ReviewDeepSecurityAttemptIdentity"],
      ]);
      expect(
        (yield* sql<{ name: string }>`PRAGMA table_info(review_connection_capabilities)`).map(
          (row) => row.name,
        ),
      ).toEqual(["id", "key_digest", "body"]);
      expect(
        yield* sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'review_connection_capabilities_key'`,
      ).toHaveLength(1);
      expect(
        yield* sql`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'review_connection_capabilities_%'`,
      ).toHaveLength(2);
      expect(
        yield* sql`SELECT body FROM review_configuration_connections WHERE id = 'saved'`,
      ).toEqual([{ body: '{"original":true}' }]);
      expect(yield* sql`SELECT body FROM review_jobs WHERE id = 'job'`).toEqual([
        { body: '{"accepted":true}' },
      ]);
      expect(yield* sql`SELECT subject FROM auth_sessions WHERE session_id = 'session'`).toEqual([
        { subject: "owner" },
      ]);
      expect(yield* Migrations.runMigrations()).toEqual([]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
it.effect("059 is included on a fresh database", () =>
  Effect.gen(function* () {
    expect(yield* Migrations.runMigrations()).toContainEqual([59, "ReviewConnectionCapabilities"]);
    expect(
      yield* (yield* SqlClient.SqlClient)`SELECT * FROM review_connection_capabilities`,
    ).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
