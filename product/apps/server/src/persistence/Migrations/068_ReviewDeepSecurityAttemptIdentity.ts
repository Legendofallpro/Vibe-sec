import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Nullable so rows recorded before service identity was persisted stay readable. New intents
  // always write both columns in the same transaction as the request body.
  yield* sql`ALTER TABLE review_deep_security_attempts ADD COLUMN service_identity TEXT`;
  yield* sql`ALTER TABLE review_deep_security_attempts ADD COLUMN target_identity TEXT`;
});
