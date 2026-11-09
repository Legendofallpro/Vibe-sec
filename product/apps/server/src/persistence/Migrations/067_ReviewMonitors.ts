import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // No monitor rows are inserted, so an upgraded installation keeps automatic review off.
  yield* sql`CREATE TABLE review_monitors (id TEXT PRIMARY KEY, repository_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('enabled','paused')), body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX review_monitors_repository ON review_monitors(repository_id, id)`;
  yield* sql`CREATE TABLE review_monitor_work (id TEXT PRIMARY KEY, monitor_id TEXT NOT NULL REFERENCES review_monitors(id), reason TEXT NOT NULL CHECK(reason IN ('files','requirements','advisories','base')), state TEXT NOT NULL CHECK(state IN ('pending','running','completed','cancelled','superseded','interrupted','failed')), review_id TEXT, snapshot_id TEXT, body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX review_monitor_work_monitor ON review_monitor_work(monitor_id, state, id)`;
});
