import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";

it.effect("061 upgrades 060 additively and keeps attempt history append-only", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migrations.runMigrations({ toMigrationInclusive: 60 });
    yield* sql`INSERT INTO review_snapshots (id, repository_id, body) VALUES ('snapshot', 'repo', '{"kept":true}')`;
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 61 })).toEqual([
      [61, "ReviewDeepSecurityAttempts"],
    ]);
    expect(yield* sql`SELECT body FROM review_snapshots`).toEqual([{ body: '{"kept":true}' }]);
    expect(yield* sql`SELECT * FROM review_deep_security_attempts`).toEqual([]);
    expect(yield* sql`SELECT * FROM review_deep_security_transitions`).toEqual([]);
    yield* sql`INSERT INTO review_deep_security_attempts VALUES ('a', 'review', 'marker', '{}')`;
    yield* sql`INSERT INTO review_deep_security_transitions (attempt_id, phase, at, body) VALUES ('a', 'planned', 1, '{}')`;
    for (const operation of [
      sql`UPDATE review_deep_security_attempts SET body = 'changed'`,
      sql`DELETE FROM review_deep_security_attempts`,
      sql`UPDATE review_deep_security_transitions SET phase = 'finished'`,
      sql`DELETE FROM review_deep_security_transitions`,
    ])
      expect((yield* Effect.result(operation))._tag).toBe("Failure");
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 61 })).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
