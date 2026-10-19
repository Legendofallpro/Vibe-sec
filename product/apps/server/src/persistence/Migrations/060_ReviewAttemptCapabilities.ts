import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE review_attempt_capabilities (attempt_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, review_id TEXT NOT NULL, key_digest TEXT NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX review_attempt_capabilities_key ON review_attempt_capabilities(key_digest)`;
  yield* sql`CREATE TRIGGER review_attempt_capabilities_immutable_update BEFORE UPDATE ON review_attempt_capabilities BEGIN SELECT RAISE(ABORT, 'Immutable review attempt capability'); END`;
  yield* sql`CREATE TRIGGER review_attempt_capabilities_immutable_delete BEFORE DELETE ON review_attempt_capabilities BEGIN SELECT RAISE(ABORT, 'Historical review attempt capability is retained'); END`;
});
