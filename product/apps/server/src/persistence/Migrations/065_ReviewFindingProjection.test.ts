import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";
it.effect("065 upgrades 064 and retains append-only finding history", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migrations.runMigrations({ toMigrationInclusive: 64 });
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 65 })).toEqual([
      [65, "ReviewFindingProjection"],
    ]);
    yield* sql`INSERT INTO review_finding_identities VALUES ('finding', 'repo', 'identity', '{}')`;
    yield* sql`INSERT INTO review_finding_history (finding_id, entry_key, body) VALUES ('finding', 'entry', '{}')`;
    expect(
      (yield* Effect.result(sql`UPDATE review_finding_history SET body = 'changed'`))._tag,
    ).toBe("Failure");
    expect((yield* Effect.result(sql`DELETE FROM review_finding_history`))._tag).toBe("Failure");
    expect(
      (yield* Effect.result(sql`UPDATE review_finding_identities SET identity_key = 'changed'`))
        ._tag,
    ).toBe("Failure");
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 65 })).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
