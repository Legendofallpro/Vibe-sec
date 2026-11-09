import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";

it.effect("066 upgrades 065 additively and retains reuse assessments", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migrations.runMigrations({ toMigrationInclusive: 65 });
    yield* sql`INSERT INTO review_security_coverage_history (review_id, at, body) VALUES ('review', 1, '{}')`;
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 66 })).toEqual([
      [66, "SecurityCoverageReuse"],
    ]);
    expect(yield* sql`SELECT body FROM review_security_coverage_history`).toEqual([{ body: "{}" }]);
    yield* sql`INSERT INTO review_security_coverage_reuse (previous_review_id, snapshot_id, at, body) VALUES ('review', 'snapshot', 1, '{}')`;
    for (const operation of [
      sql`UPDATE review_security_coverage_reuse SET body = 'changed'`,
      sql`DELETE FROM review_security_coverage_reuse`,
    ]) {
      expect((yield* Effect.result(operation))._tag).toBe("Failure");
    }
    expect(yield* sql`SELECT body FROM review_security_coverage_reuse`).toEqual([{ body: "{}" }]);
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 66 })).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
