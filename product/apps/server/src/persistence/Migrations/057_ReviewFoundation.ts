import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE review_snapshots (id TEXT PRIMARY KEY, repository_id TEXT NOT NULL, body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_jobs (id TEXT PRIMARY KEY, repository_id TEXT NOT NULL, snapshot_id TEXT NOT NULL REFERENCES review_snapshots(id), base_snapshot_id TEXT NOT NULL REFERENCES review_snapshots(id), state TEXT NOT NULL CHECK(state IN ('queued','running','cancelling','completed','partial','cancelled','failed','interrupted')), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_receipts (principal_id TEXT NOT NULL, idempotency_key TEXT NOT NULL, request_digest TEXT NOT NULL, review_id TEXT NOT NULL REFERENCES review_jobs(id), PRIMARY KEY(principal_id, idempotency_key))`;
  yield* sql`CREATE TABLE review_events (review_id TEXT NOT NULL REFERENCES review_jobs(id), sequence INTEGER NOT NULL CHECK(sequence > 0), body TEXT NOT NULL, PRIMARY KEY(review_id, sequence))`;
  yield* sql`CREATE TABLE review_dispatches (review_id TEXT NOT NULL, sequence INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','running','completed','interrupted')), PRIMARY KEY(review_id, sequence), FOREIGN KEY(review_id, sequence) REFERENCES review_events(review_id, sequence))`;
  yield* sql`CREATE TABLE review_artifacts (id TEXT PRIMARY KEY, review_id TEXT REFERENCES review_jobs(id), snapshot_id TEXT NOT NULL REFERENCES review_snapshots(id), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_tasks (id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES review_jobs(id), snapshot_id TEXT NOT NULL REFERENCES review_snapshots(id), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_attempts (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES review_tasks(id), state TEXT NOT NULL CHECK(state IN ('planned','running','completed','failed','cancelled','uncertain')), remote_stop TEXT NOT NULL CHECK(remote_stop IN ('confirmed','unknown')), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_candidates (id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES review_jobs(id), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_observations (id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES review_jobs(id), task_id TEXT NOT NULL REFERENCES review_tasks(id), snapshot_id TEXT NOT NULL REFERENCES review_snapshots(id), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_decisions (finding_id TEXT PRIMARY KEY REFERENCES review_candidates(id), review_id TEXT NOT NULL REFERENCES review_jobs(id), body TEXT NOT NULL)`;
  yield* sql`CREATE INDEX review_jobs_repository ON review_jobs(repository_id, id)`;
  yield* sql`CREATE INDEX review_tasks_owner ON review_tasks(review_id, id)`;
  yield* sql`CREATE INDEX review_observations_owner ON review_observations(review_id, id)`;
});
