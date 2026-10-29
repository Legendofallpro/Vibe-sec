import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The intent is written once. Status changes are appended, never edited, and never removed.
  yield* sql`CREATE TABLE review_deep_security_attempts (attempt_id TEXT PRIMARY KEY, review_id TEXT NOT NULL, marker TEXT NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_deep_security_transitions (seq INTEGER PRIMARY KEY AUTOINCREMENT, attempt_id TEXT NOT NULL, phase TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX review_deep_security_transitions_attempt ON review_deep_security_transitions(attempt_id, seq)`;
  for (const table of ["review_deep_security_attempts", "review_deep_security_transitions"]) {
    yield* sql`${sql.unsafe(`CREATE TRIGGER ${table}_immutable_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'Deep security attempt history is append-only'); END`)}`;
    yield* sql`${sql.unsafe(`CREATE TRIGGER ${table}_immutable_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'Deep security attempt history is retained'); END`)}`;
  }
});
