import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A reuse assessment is derived from immutable prior history and one target snapshot.
  // One row per pair keeps repeated carry-forward reads idempotent.
  yield* sql`CREATE TABLE review_security_coverage_reuse (seq INTEGER PRIMARY KEY AUTOINCREMENT, previous_review_id TEXT NOT NULL, snapshot_id TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(previous_review_id, snapshot_id))`;
  yield* sql`CREATE INDEX review_security_coverage_reuse_lookup ON review_security_coverage_reuse(previous_review_id, snapshot_id)`;
  yield* sql`CREATE TRIGGER review_security_coverage_reuse_immutable_update BEFORE UPDATE ON review_security_coverage_reuse BEGIN SELECT RAISE(ABORT, 'Security coverage reuse is append-only'); END`;
  yield* sql`CREATE TRIGGER review_security_coverage_reuse_immutable_delete BEFORE DELETE ON review_security_coverage_reuse BEGIN SELECT RAISE(ABORT, 'Security coverage reuse is retained'); END`;
});
