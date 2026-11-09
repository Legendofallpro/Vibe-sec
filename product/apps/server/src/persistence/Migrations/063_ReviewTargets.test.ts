import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";
it.effect("063 upgrades 062 additively and preserves target evidence", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migrations.runMigrations({ toMigrationInclusive: 62 });
    yield* sql`INSERT INTO review_deep_security_settings VALUES (1, '{}')`;
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 63 })).toEqual([
      [63, "ReviewTargets"],
    ]);
    expect(yield* sql`SELECT body FROM review_deep_security_settings`).toEqual([{ body: "{}" }]);
    yield* sql`INSERT INTO review_snapshots (id,repository_id,body) VALUES ('snapshot','repo','{}')`;
    yield* sql`INSERT INTO review_target_profiles VALUES ('profile','repo','{}')`;
    yield* sql`INSERT INTO review_target_instances VALUES ('t','snapshot','{}')`;
    yield* sql`INSERT INTO review_target_observations VALUES ('o', 't', '{}')`;
    expect((yield* Effect.result(sql`DELETE FROM review_target_observations`))._tag).toBe(
      "Failure",
    );
    expect(
      (yield* Effect.result(sql`UPDATE review_target_observations SET body='changed'`))._tag,
    ).toBe("Failure");
    expect(
      (yield* Effect.result(
        sql`INSERT INTO review_target_observations VALUES ('foreign', 'unknown', '{}')`,
      ))._tag,
    ).toBe("Failure");
    yield* sql`INSERT INTO review_target_resets (target_id,body) VALUES ('t','{"resetStatus":"failed"}')`;
    for (const operation of [
      sql`DELETE FROM review_target_resets`,
      sql`UPDATE review_target_resets SET body='{}'`,
    ])
      expect((yield* Effect.result(operation))._tag).toBe("Failure");
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 63 })).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
