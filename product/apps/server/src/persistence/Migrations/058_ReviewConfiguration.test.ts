import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("058 review configuration", (it) => {
  it.effect("creates configuration tables on a fresh database", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const ran = yield* Migrations.runMigrations();
      expect(ran).toContainEqual([58, "ReviewConfiguration"]);
      const rows = yield* sql<{
        name: string;
      }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'review_configuration_%'`;
      expect(rows.map((row) => row.name).sort()).toEqual([
        "review_configuration_connections",
        "review_configuration_executions",
        "review_configuration_grants",
        "review_configuration_profile_versions",
        "review_configuration_profiles",
        "review_configuration_repositories",
        "review_configuration_source_versions",
        "review_configuration_sources",
        "review_configuration_storage",
      ]);
    }),
  );
});
it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("058 upgrade", (it) => {
  it.effect("upgrades 57 while retaining accepted jobs and auth sessions", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Migrations.runMigrations({ toMigrationInclusive: 57 });
      yield* sql`INSERT INTO review_snapshots (id, repository_id, body) VALUES ('snapshot', 'repo', '{"preserved":true}')`;
      yield* sql`INSERT INTO review_jobs (id, repository_id, snapshot_id, base_snapshot_id, state, body) VALUES ('job', 'repo', 'snapshot', 'snapshot', 'queued', '{"accepted":true}')`;
      yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at) VALUES ('session', 'owner', '["access:write"]', 'bearer-access-token', '2026-01-01', '2027-01-01')`;
      expect(yield* Migrations.runMigrations()).toEqual([
        [58, "ReviewConfiguration"],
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
      expect(yield* sql`SELECT body FROM review_jobs WHERE id = 'job'`).toEqual([
        { body: '{"accepted":true}' },
      ]);
      expect(yield* sql`SELECT subject FROM auth_sessions WHERE session_id = 'session'`).toEqual([
        { subject: "owner" },
      ]);
      expect(yield* Migrations.runMigrations()).toEqual([]);
    }),
  );
});
