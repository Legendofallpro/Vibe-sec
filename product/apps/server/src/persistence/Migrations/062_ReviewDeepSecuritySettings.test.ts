import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";

it.effect("062 upgrades 061 additively with a single settings row", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migrations.runMigrations({ toMigrationInclusive: 61 });
    yield* sql`INSERT INTO review_deep_security_attempts VALUES ('a', 'review', 'marker', '{}')`;
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 62 })).toEqual([
      [62, "ReviewDeepSecuritySettings"],
    ]);
    expect(yield* sql`SELECT attempt_id FROM review_deep_security_attempts`).toEqual([
      { attempt_id: "a" },
    ]);
    expect(yield* sql`SELECT * FROM review_deep_security_settings`).toEqual([]);
    yield* sql`INSERT INTO review_deep_security_settings VALUES (1, '{}')`;
    expect(
      (yield* Effect.result(sql`INSERT INTO review_deep_security_settings VALUES (2, '{}')`))._tag,
    ).toBe("Failure");
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 62 })).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
