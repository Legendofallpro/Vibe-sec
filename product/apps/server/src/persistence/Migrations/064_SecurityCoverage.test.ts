import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";

it.effect("064 upgrades 063 additively and retains coverage history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migrations.runMigrations({ toMigrationInclusive: 63 });
    yield* sql`INSERT INTO review_deep_security_attempts VALUES ('a', 'review', 'marker', '{}')`;
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 64 })).toEqual([
      [64, "SecurityCoverage"],
    ]);
    expect(yield* sql`SELECT attempt_id FROM review_deep_security_attempts`).toEqual([
      { attempt_id: "a" },
    ]);
    yield* sql`INSERT INTO review_security_coverage_history (review_id, at, body) VALUES ('review', 1, '{}')`;
    for (const operation of [
      sql`UPDATE review_security_coverage_history SET body = 'changed'`,
      sql`DELETE FROM review_security_coverage_history`,
    ]) {
      expect((yield* Effect.result(operation))._tag).toBe("Failure");
    }
    expect(yield* sql`SELECT body FROM review_security_coverage_history`).toEqual([{ body: "{}" }]);
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 64 })).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
