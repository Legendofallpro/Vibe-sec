import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";

it.effect("068 adds nullable identity columns and keeps attempt history append-only", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migrations.runMigrations({ toMigrationInclusive: 67 });
    yield* sql`INSERT INTO review_deep_security_attempts (attempt_id, review_id, marker, body) VALUES ('old', 'review', 'marker', '{"kept":true}')`;
    yield* sql`INSERT INTO review_deep_security_transitions (attempt_id, phase, at, body) VALUES ('old', 'planned', 1, '{}')`;
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 68 })).toEqual([
      [68, "ReviewDeepSecurityAttemptIdentity"],
    ]);
    expect(
      yield* sql`SELECT service_identity, target_identity FROM review_deep_security_attempts WHERE attempt_id = 'old'`,
    ).toEqual([{ service_identity: null, target_identity: null }]);
    const digest = `sha256:${"a".repeat(64)}`;
    yield* sql`INSERT INTO review_deep_security_attempts (attempt_id, review_id, marker, body, service_identity, target_identity) VALUES ('new', 'review', 'marker', '{}', ${digest}, ${"snapshot:s/target:t"})`;
    expect(
      yield* sql`SELECT service_identity FROM review_deep_security_attempts WHERE attempt_id = 'new'`,
    ).toEqual([{ service_identity: digest }]);
    for (const operation of [
      sql`UPDATE review_deep_security_attempts SET service_identity = null`,
      sql`DELETE FROM review_deep_security_attempts`,
      sql`UPDATE review_deep_security_transitions SET phase = 'finished'`,
      sql`DELETE FROM review_deep_security_transitions`,
    ])
      expect((yield* Effect.result(operation))._tag).toBe("Failure");
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 68 })).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
