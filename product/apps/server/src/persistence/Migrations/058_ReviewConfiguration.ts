import * as Effect from "effect/Effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE review_configuration_storage (id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_configuration_connections (id TEXT PRIMARY KEY, retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_configuration_executions (id TEXT PRIMARY KEY, retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_configuration_profiles (id TEXT PRIMARY KEY, current_version INTEGER NOT NULL CHECK(current_version >= 0), retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)))`;
  yield* sql`CREATE TABLE review_configuration_profile_versions (id TEXT NOT NULL REFERENCES review_configuration_profiles(id), version INTEGER NOT NULL CHECK(version > 0), execution_id TEXT NOT NULL REFERENCES review_configuration_executions(id), body TEXT NOT NULL, PRIMARY KEY(id, version))`;
  yield* sql`CREATE TABLE review_configuration_repositories (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)), body TEXT NOT NULL)`;
  yield* sql`CREATE TABLE review_configuration_sources (repository_id TEXT NOT NULL REFERENCES review_configuration_repositories(id), source_id TEXT NOT NULL, current_version INTEGER NOT NULL CHECK(current_version >= 0), retired INTEGER NOT NULL DEFAULT 0 CHECK(retired IN (0,1)), PRIMARY KEY(repository_id, source_id))`;
  yield* sql`CREATE TABLE review_configuration_source_versions (repository_id TEXT NOT NULL, source_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0), body TEXT NOT NULL, PRIMARY KEY(repository_id, source_id, version), FOREIGN KEY(repository_id, source_id) REFERENCES review_configuration_sources(repository_id, source_id))`;
  yield* sql`CREATE TABLE review_configuration_grants (session_id TEXT NOT NULL, repository_id TEXT NOT NULL REFERENCES review_configuration_repositories(id), operation TEXT NOT NULL CHECK(operation IN ('create','read','cancel','evidence')), PRIMARY KEY(session_id, repository_id, operation))`;
  // Retirement changes selection metadata. The producing values and historical versions stay fixed.
  for (const table of [
    "storage",
    "connections",
    "executions",
    "repositories",
    "profile_versions",
    "source_versions",
  ]) {
    const name = `review_configuration_${table}`;
    yield* sql.unsafe(
      `CREATE TRIGGER ${name}_immutable_update BEFORE UPDATE OF body ON ${name} BEGIN SELECT RAISE(ABORT, 'Immutable review configuration'); END`,
    );
    yield* sql.unsafe(
      `CREATE TRIGGER ${name}_immutable_delete BEFORE DELETE ON ${name} BEGIN SELECT RAISE(ABORT, 'Historical review configuration is retained'); END`,
    );
  }
});
