import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../Migrations.ts";

it.effect("067 enables monitors without creating any", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Migrations.runMigrations({ toMigrationInclusive: 66 });
    expect(
      yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'review_monitors'`,
    ).toEqual([]);
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 67 })).toEqual([
      [67, "ReviewMonitors"],
    ]);
    expect(yield* sql`SELECT id FROM review_monitors`).toEqual([]);
    yield* sql`INSERT INTO review_monitors (id, repository_id, state, body) VALUES ('monitor', 'repo', 'enabled', '{"id":"monitor"}')`;
    yield* sql`INSERT INTO review_monitor_work (id, monitor_id, reason, state, body) VALUES ('work', 'monitor', 'files', 'pending', '{"id":"work"}')`;
    expect(yield* sql`SELECT state FROM review_monitors`).toEqual([{ state: "enabled" }]);
    expect(yield* sql`SELECT reason FROM review_monitor_work`).toEqual([{ reason: "files" }]);
    expect(yield* Migrations.runMigrations({ toMigrationInclusive: 67 })).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
