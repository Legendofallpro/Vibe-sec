import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Unit snapshots and review closure are retained together, in append order.
  yield* sql`CREATE TABLE review_security_coverage_history (seq INTEGER PRIMARY KEY AUTOINCREMENT, review_id TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX review_security_coverage_review ON review_security_coverage_history(review_id, seq)`;
  yield* sql`CREATE TRIGGER review_security_coverage_immutable_update BEFORE UPDATE ON review_security_coverage_history BEGIN SELECT RAISE(ABORT, 'Security coverage history is append-only'); END`;
  yield* sql`CREATE TRIGGER review_security_coverage_immutable_delete BEFORE DELETE ON review_security_coverage_history BEGIN SELECT RAISE(ABORT, 'Security coverage history is retained'); END`;
});
