import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE review_connection_capabilities (id TEXT PRIMARY KEY, key_digest TEXT NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX review_connection_capabilities_key ON review_connection_capabilities(key_digest)`;
  yield* sql`CREATE TRIGGER review_connection_capabilities_immutable_update BEFORE UPDATE ON review_connection_capabilities BEGIN SELECT RAISE(ABORT, 'Immutable review capability evidence'); END`;
  yield* sql`CREATE TRIGGER review_connection_capabilities_immutable_delete BEFORE DELETE ON review_connection_capabilities BEGIN SELECT RAISE(ABORT, 'Historical review capability evidence is retained'); END`;
});
