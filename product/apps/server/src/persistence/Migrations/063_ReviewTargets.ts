import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE review_target_profiles (id TEXT PRIMARY KEY, repository_id TEXT NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_target_instances (id TEXT PRIMARY KEY, snapshot_id TEXT NOT NULL REFERENCES review_snapshots(id), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_target_observations (id TEXT PRIMARY KEY, target_id TEXT NOT NULL REFERENCES review_target_instances(id), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_target_resets (seq INTEGER PRIMARY KEY AUTOINCREMENT, target_id TEXT NOT NULL REFERENCES review_target_instances(id), body TEXT NOT NULL)`;
  for (const table of ["review_target_observations", "review_target_resets"]) {
    for (const operation of ["UPDATE", "DELETE"]) {
      yield* sql.unsafe(
        `CREATE TRIGGER ${table}_immutable_${operation.toLowerCase()} BEFORE ${operation} ON ${table} BEGIN SELECT RAISE(ABORT, 'Target evidence is retained'); END`,
      );
    }
  }
});
