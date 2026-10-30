import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One owner-managed row. It holds no secret: the token lives in the credential store.
  yield* sql`CREATE TABLE review_deep_security_settings (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL)`;
});
