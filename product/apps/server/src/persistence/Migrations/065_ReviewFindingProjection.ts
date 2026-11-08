import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE review_finding_identities (id TEXT PRIMARY KEY, repository_id TEXT NOT NULL, identity_key TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(repository_id, identity_key))`;
  yield* sql`CREATE TABLE review_finding_history (seq INTEGER PRIMARY KEY AUTOINCREMENT, finding_id TEXT NOT NULL REFERENCES review_finding_identities(id), entry_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX review_finding_history_finding ON review_finding_history(finding_id, seq)`;
  for (const table of ["review_finding_identities", "review_finding_history"]) {
    yield* sql`${sql.unsafe(`CREATE TRIGGER ${table}_immutable_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'Finding history is append-only'); END`)}`;
    yield* sql`${sql.unsafe(`CREATE TRIGGER ${table}_immutable_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'Finding history is retained'); END`)}`;
  }
});
