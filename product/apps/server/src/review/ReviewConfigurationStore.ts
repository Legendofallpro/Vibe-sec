import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const hostPath = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  Schema.makeFilter((value) => value.startsWith("/") && !/[\r\n\0]/.test(value)),
);
const text = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.makeFilter((value) => !/[\r\n\0]/.test(value)),
);
const connectionFields = {
  id: C.ConnectionId.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$/)),
  identity: C.ReviewConfigurationId,
  label: C.ReviewTokenInput.fields.label,
};
/** Trusted backend configuration. Host paths never belong to public connection DTOs. */
export const ResponsesConnectionConfiguration = Schema.Struct({
  ...connectionFields,
  kind: Schema.Literal("openai-responses"),
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
});
export const T3ProviderConnectionConfiguration = C.T3ProviderConnectionConfiguration;
export type T3ProviderConnectionConfiguration = C.T3ProviderConnectionConfiguration;
export const NativeConnectionConfiguration = Schema.Struct({
  ...connectionFields,
  kind: Schema.Literal("claude-native"),
  executable: hostPath,
  home: hostPath,
  runtimeVersion: text,
  executableDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
/** Immutable selection and private auth-location binding; no runtime qualification is implied. */
export const NativeTrustedHostConnectionConfiguration = Schema.Struct({
  id: C.ConnectionId.check(Schema.makeFilter(Schema.is(C.NativeSafeIdentifier))),
  identity: C.NativeSafeIdentifier,
  label: connectionFields.label,
  kind: Schema.Literal("claude-native"),
  nativeContract: C.NativeContract,
  inventoryContract: Schema.Literal("review-four-operational-v1"),
  providerInstanceId: C.ProviderInstanceId,
  providerBindingIdentity: C.NativeSafeIdentifier,
  executable: hostPath.check(Schema.makeFilter((value) => Buffer.byteLength(value) <= 4096)),
  executableDigest: NativeConnectionConfiguration.fields.executableDigest,
  expectedRuntimeVersion: C.NativeRuntimeVersion,
  osHome: hostPath.check(Schema.makeFilter((value) => Buffer.byteLength(value) <= 4096)),
  configDir: hostPath.check(Schema.makeFilter((value) => Buffer.byteLength(value) <= 4096)),
  launchBuilderVersion: Schema.Literal("review-native-trusted-host-launch-v1"),
});
export type NativeTrustedHostConnectionConfiguration =
  typeof NativeTrustedHostConnectionConfiguration.Type;
export const MessagesConnectionConfiguration = Schema.Struct({
  ...connectionFields,
  kind: Schema.Literal("anthropic-messages"),
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
});
export const ChatConnectionConfiguration = Schema.Struct({
  ...connectionFields,
  kind: Schema.Literal("chat-completions"),
  dialect: Schema.Literal("openai-strict"),
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
});
export const DeepSeekConnectionConfiguration = Schema.Struct({
  ...connectionFields,
  kind: Schema.Literal("chat-completions"),
  dialect: Schema.Literal("deepseek-nonthinking-json-v1"),
  endpoint: Schema.Literal("https://api.deepseek.com/beta/chat/completions"),
});
export const OpenRouterConnectionConfiguration = Schema.Struct({
  ...connectionFields,
  kind: Schema.Literal("chat-completions"),
  dialect: Schema.Literal("openrouter-strict-v1"),
  endpoint: Schema.Literal("https://openrouter.ai/api/v1/chat/completions"),
  routing: C.OpenRouterRouting,
});
export const ConnectionConfiguration = Schema.Union([
  T3ProviderConnectionConfiguration,
  OpenRouterConnectionConfiguration,
  DeepSeekConnectionConfiguration,
  NativeTrustedHostConnectionConfiguration,
  ChatConnectionConfiguration,
  ResponsesConnectionConfiguration,
  NativeConnectionConfiguration,
  MessagesConnectionConfiguration,
]);
export type ConnectionConfiguration = typeof ConnectionConfiguration.Type;
/** Compare both saved selections; a strict primary cannot silently lower its trust contract. */
export const routeContractsMatch = (
  route: C.RouteAssignment,
  connection: ConnectionConfiguration,
  fallback: ConnectionConfiguration | null,
): boolean => {
  const contract = (value: ConnectionConfiguration) =>
    "nativeContract" in value ? value.nativeContract : undefined;
  return (
    route.nativeContract === contract(connection) &&
    (route.fallback === null ||
      (fallback !== null &&
        route.fallback.nativeContract === contract(fallback) &&
        !(
          connection.kind === "claude-native" &&
          !("nativeContract" in connection) &&
          contract(fallback) === "native-trusted-host-v1"
        )))
  );
};
export const LegacyReviewExecutionConfiguration = Schema.Struct({
  id: C.ReviewConfigurationId,
  runtime: Schema.NullOr(
    Schema.Struct({
      imageId: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
      dockerPath: hostPath,
      dockerHost: Schema.String.check(
        Schema.isMaxLength(4096),
        Schema.isPattern(/^unix:\/\/\//),
        Schema.makeFilter((value) => !/[\r\n\0]/.test(value)),
      ),
    }),
  ),
  preparation: Schema.Struct({
    registry: Schema.String.check(Schema.isMaxLength(2048)),
    commands: Schema.Array(
      Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(32),
      ),
    ).check(Schema.isMaxLength(8)),
  }),
  scripts: Schema.Literal(false),
});
export type LegacyReviewExecutionConfiguration = typeof LegacyReviewExecutionConfiguration.Type;
export const ReviewExecutionConfigurationV2 = Schema.Struct({
  ...LegacyReviewExecutionConfiguration.fields,
  schemaVersion: Schema.Literal(2),
  secretPreparation: C.SecretPreparationSelectionV1,
});
export type ReviewExecutionConfigurationV2 = typeof ReviewExecutionConfigurationV2.Type;
export const ExecutionConfiguration = Schema.Union([
  ReviewExecutionConfigurationV2,
  LegacyReviewExecutionConfiguration,
]);
export type ExecutionConfiguration = typeof ExecutionConfiguration.Type;
export const RepositoryConfiguration = Schema.Struct({
  id: C.ReviewConfigurationId,
  projectId: C.ProjectId,
  version: Schema.Literal(1),
  projectPath: hostPath,
  root: hostPath,
  untrackedPaths: C.ReviewRepositoryRegistration.fields.untrackedPaths,
  capture: C.RetainedReviewCaptureSettings,
});
export type RepositoryConfiguration = typeof RepositoryConfiguration.Type;
/** New writes use supported input settings, independently of retained-record compatibility. */
export const RepositoryRegistrationConfiguration = Schema.Struct({
  ...RepositoryConfiguration.fields,
  capture: C.ReviewCaptureSettings,
});
export type RepositoryRegistrationConfiguration = typeof RepositoryRegistrationConfiguration.Type;
export const ProfileConfiguration = Schema.Struct({
  profile: C.SavedReviewProfile,
  executionId: C.ReviewConfigurationId,
});
export type ProfileConfiguration = typeof ProfileConfiguration.Type;
export const SourceConfiguration = Schema.Struct({
  repositoryId: C.ReviewConfigurationId,
  sourceId: C.ReviewConfigurationId,
  version: C.PositiveInt,
  path: C.ReviewDocumentPath,
});
export type SourceConfiguration = typeof SourceConfiguration.Type;
export const StorageConfiguration = Schema.Struct({ configuredPath: hostPath, root: hostPath });
export type StorageConfiguration = typeof StorageConfiguration.Type;
export interface ConfigurationRecord<A> {
  readonly value: A;
  readonly retired: boolean;
}

export class ReviewConfigurationStore extends Context.Service<
  ReviewConfigurationStore,
  {
    readonly getStorage: () => Effect.Effect<StorageConfiguration | null, C.ReviewError>;
    readonly initializeStorage: (
      value: StorageConfiguration,
    ) => Effect.Effect<StorageConfiguration, C.ReviewError>;
    readonly putConnection: (value: ConnectionConfiguration) => Effect.Effect<void, C.ReviewError>;
    readonly getConnection: (
      id: C.ConnectionId,
    ) => Effect.Effect<ConfigurationRecord<ConnectionConfiguration> | null, C.ReviewError>;
    readonly listConnections: () => Effect.Effect<
      ReadonlyArray<ConfigurationRecord<ConnectionConfiguration>>,
      C.ReviewError
    >;
    readonly retireConnection: (id: C.ConnectionId) => Effect.Effect<void, C.ReviewError>;
    readonly putExecution: (value: ExecutionConfiguration) => Effect.Effect<void, C.ReviewError>;
    readonly getExecution: (
      id: string,
    ) => Effect.Effect<ConfigurationRecord<ExecutionConfiguration> | null, C.ReviewError>;
    readonly listExecutions: () => Effect.Effect<
      ReadonlyArray<ConfigurationRecord<ExecutionConfiguration>>,
      C.ReviewError
    >;
    readonly retireExecution: (id: string) => Effect.Effect<void, C.ReviewError>;
    readonly appendProfile: (
      value: ProfileConfiguration,
      expectedVersion: number,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly getProfile: (
      id: C.ProfileId,
      version: number,
    ) => Effect.Effect<ConfigurationRecord<ProfileConfiguration> | null, C.ReviewError>;
    readonly listProfiles: () => Effect.Effect<
      ReadonlyArray<ConfigurationRecord<ProfileConfiguration>>,
      C.ReviewError
    >;
    readonly retireProfile: (id: C.ProfileId) => Effect.Effect<void, C.ReviewError>;
    readonly putRepository: (
      value: RepositoryRegistrationConfiguration,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly getRepository: (
      id: string,
    ) => Effect.Effect<ConfigurationRecord<RepositoryConfiguration> | null, C.ReviewError>;
    readonly listRepositories: () => Effect.Effect<
      ReadonlyArray<ConfigurationRecord<RepositoryConfiguration>>,
      C.ReviewError
    >;
    readonly retireRepository: (id: string) => Effect.Effect<void, C.ReviewError>;
    readonly appendSource: (
      value: SourceConfiguration,
      expectedVersion: number,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly getSource: (
      repositoryId: string,
      sourceId: string,
      version?: number,
    ) => Effect.Effect<ConfigurationRecord<SourceConfiguration> | null, C.ReviewError>;
    readonly listSources: () => Effect.Effect<
      ReadonlyArray<ConfigurationRecord<SourceConfiguration>>,
      C.ReviewError
    >;
    readonly retireSource: (
      repositoryId: string,
      sourceId: string,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly replaceGrants: (
      sessionId: C.AuthSessionId,
      grants: ReadonlyArray<C.ReviewGrant>,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly grants: (
      sessionId: C.AuthSessionId,
    ) => Effect.Effect<ReadonlyArray<C.ReviewGrant>, C.ReviewError>;
    readonly revokeGrants: (sessionId: C.AuthSessionId) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/ReviewConfigurationStore") {}

const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const mapError = (cause: unknown) =>
  cause instanceof C.ReviewError
    ? cause
    : error("CONFIGURATION_PERSISTENCE", "Review configuration could not be persisted.");
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(() => error("CONFIGURATION_INVALID", "Review configuration is invalid.")),
  );
const parse = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  body: string,
) =>
  Effect.try({
    try: () => JSON.parse(body) as unknown,
    catch: () => error("CONFIGURATION_INVALID", "Saved review configuration is invalid."),
  }).pipe(Effect.flatMap((value) => decode(schema, value)));
const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
const tableName = (table: string) => `review_configuration_${table}`;
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  const transaction = <A, E>(effect: Effect.Effect<A, E>) =>
    sql.withTransaction(effect).pipe(Effect.mapError(mapError));
  const rowsToRecords = <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    rows: ReadonlyArray<{ readonly body: string; readonly retired: number }>,
  ) =>
    Effect.forEach(rows, (row) =>
      parse(schema, row.body).pipe(Effect.map((value) => ({ value, retired: row.retired === 1 }))),
    );
  const get = <S extends Schema.Top & { readonly DecodingServices: never }>(
    table: string,
    id: string,
    schema: S,
  ) =>
    Effect.gen(function* () {
      const rows = yield* sql<{
        body: string;
        retired: number;
      }>`SELECT body, retired FROM ${sql(tableName(table))} WHERE id = ${id}`;
      return (yield* rowsToRecords(schema, rows))[0] ?? null;
    }).pipe(Effect.mapError(mapError));
  const list = <S extends Schema.Top & { readonly DecodingServices: never }>(
    table: string,
    schema: S,
  ) =>
    sql<{
      body: string;
      retired: number;
    }>`SELECT body, retired FROM ${sql(tableName(table))} ORDER BY id`.pipe(
      Effect.flatMap((rows) => rowsToRecords(schema, rows)),
      Effect.mapError(mapError),
    );
  const immutable = (
    table: string,
    id: string,
    body: string,
    insert: Effect.Effect<unknown, unknown>,
  ) =>
    transaction(
      Effect.gen(function* () {
        const rows = yield* sql<{
          body: string;
        }>`SELECT body FROM ${sql(tableName(table))} WHERE id = ${id}`;
        if (rows[0]) {
          if (rows[0].body !== body)
            return yield* error(
              "CONFIGURATION_CONFLICT",
              "Immutable review configuration already exists.",
            );
          return;
        }
        yield* insert;
      }),
    );
  const retire = (table: string, id: string) =>
    sql<{
      id: string;
    }>`UPDATE ${sql(tableName(table))} SET retired = 1 WHERE id = ${id} RETURNING id`.pipe(
      Effect.flatMap((rows) =>
        rows.length === 1
          ? Effect.void
          : Effect.fail(error("CONFIGURATION_UNAVAILABLE", "Review configuration is unavailable.")),
      ),
      Effect.mapError(mapError),
    );
  const active = <A>(record: ConfigurationRecord<A> | null) =>
    record && !record.retired
      ? Effect.succeed(record.value)
      : Effect.fail(
          error(
            "CONFIGURATION_UNAVAILABLE",
            "The selected review configuration is unavailable or retired.",
          ),
        );
  const getConnection = (id: C.ConnectionId) => get("connections", id, ConnectionConfiguration);
  const getExecution = (id: string) => get("executions", id, ExecutionConfiguration);
  const getRepository = (id: string) => get("repositories", id, RepositoryConfiguration);
  const putConnection = Effect.fn("ReviewConfigurationStore.putConnection")(function* (
    input: ConnectionConfiguration,
  ) {
    const value = yield* decode(ConnectionConfiguration, input);
    const body = canonical(value);
    yield* immutable(
      "connections",
      value.id,
      body,
      sql`INSERT INTO review_configuration_connections (id, body) VALUES (${value.id}, ${body})`,
    );
  });
  const putExecution = Effect.fn("ReviewConfigurationStore.putExecution")(function* (
    input: ExecutionConfiguration,
  ) {
    const value = yield* decode(ExecutionConfiguration, input);
    const body = canonical(value);
    yield* immutable(
      "executions",
      value.id,
      body,
      sql`INSERT INTO review_configuration_executions (id, body) VALUES (${value.id}, ${body})`,
    );
  });
  const putRepository = Effect.fn("ReviewConfigurationStore.putRepository")(function* (
    input: RepositoryRegistrationConfiguration,
  ) {
    const value = yield* decode(RepositoryRegistrationConfiguration, input);
    const body = canonical(value);
    yield* immutable(
      "repositories",
      value.id,
      body,
      sql`INSERT INTO review_configuration_repositories (id, project_id, body) VALUES (${value.id}, ${value.projectId}, ${body})`,
    );
  });
  const getStorage = () =>
    Effect.gen(function* () {
      const rows = yield* sql<{
        body: string;
      }>`SELECT body FROM review_configuration_storage WHERE id = 1`;
      return rows[0] ? yield* parse(StorageConfiguration, rows[0].body) : null;
    }).pipe(Effect.mapError(mapError));
  const initializeStorage = (input: StorageConfiguration) =>
    transaction(
      Effect.gen(function* () {
        const value = yield* decode(StorageConfiguration, input);
        const old = yield* getStorage();
        if (old) {
          if (canonical(old) !== canonical(value))
            return yield* error(
              "CONFIGURATION_CONFLICT",
              "The original review storage root cannot be changed.",
            );
          return old;
        }
        yield* sql`INSERT INTO review_configuration_storage (id, body) VALUES (1, ${canonical(value)})`;
        return value;
      }),
    );
  const appendProfile = (input: ProfileConfiguration, expectedVersion: number) =>
    transaction(
      Effect.gen(function* () {
        const value = yield* decode(ProfileConfiguration, input);
        yield* decode(C.NonNegativeInt, expectedVersion);
        if (value.profile.version !== expectedVersion + 1)
          return yield* error(
            "CONFIGURATION_CONFLICT",
            "The saved profile version does not follow the expected version.",
          );
        yield* active(yield* getExecution(value.executionId));
        for (const route of Object.values(value.profile.routes)) {
          const connection = yield* active(yield* getConnection(route.connectionId));
          const fallback = route.fallback
            ? yield* active(yield* getConnection(route.fallback.connectionId))
            : null;
          if (!routeContractsMatch(route, connection, fallback))
            return yield* error(
              "NATIVE_CONTRACT_MISMATCH",
              "Saved route contracts must match their original connections.",
            );
        }
        if (expectedVersion === 0)
          yield* sql`INSERT INTO review_configuration_profiles (id, current_version) VALUES (${value.profile.id}, 0) ON CONFLICT(id) DO NOTHING`;
        const updated = yield* sql<{
          id: string;
        }>`UPDATE review_configuration_profiles SET current_version = ${value.profile.version} WHERE id = ${value.profile.id} AND current_version = ${expectedVersion} AND retired = 0 RETURNING id`;
        if (updated.length !== 1)
          return yield* error(
            "CONFIGURATION_CONFLICT",
            "The profile changed or was retired. Reload before saving.",
          );
        yield* sql`INSERT INTO review_configuration_profile_versions (id, version, execution_id, body) VALUES (${value.profile.id}, ${value.profile.version}, ${value.executionId}, ${canonical(value)})`;
      }),
    );
  const getProfile = (id: C.ProfileId, version: number) =>
    sql<{
      body: string;
      retired: number;
    }>`SELECT v.body, p.retired FROM review_configuration_profile_versions v JOIN review_configuration_profiles p ON p.id = v.id WHERE v.id = ${id} AND v.version = ${version}`.pipe(
      Effect.flatMap((rows) => rowsToRecords(ProfileConfiguration, rows)),
      Effect.map((records) => records[0] ?? null),
      Effect.mapError(mapError),
    );
  const listProfiles = () =>
    sql<{
      body: string;
      retired: number;
    }>`SELECT v.body, p.retired FROM review_configuration_profiles p JOIN review_configuration_profile_versions v ON v.id = p.id AND v.version = p.current_version ORDER BY p.id`.pipe(
      Effect.flatMap((rows) => rowsToRecords(ProfileConfiguration, rows)),
      Effect.mapError(mapError),
    );
  const appendSource = (input: SourceConfiguration, expectedVersion: number) =>
    transaction(
      Effect.gen(function* () {
        const value = yield* decode(SourceConfiguration, input);
        yield* decode(C.NonNegativeInt, expectedVersion);
        if (value.version !== expectedVersion + 1)
          return yield* error(
            "CONFIGURATION_CONFLICT",
            "The source registration version is invalid.",
          );
        yield* active(yield* getRepository(value.repositoryId));
        if (expectedVersion === 0)
          yield* sql`INSERT INTO review_configuration_sources (repository_id, source_id, current_version) VALUES (${value.repositoryId}, ${value.sourceId}, 0) ON CONFLICT(repository_id, source_id) DO NOTHING`;
        const updated = yield* sql<{
          source_id: string;
        }>`UPDATE review_configuration_sources SET current_version = ${value.version} WHERE repository_id = ${value.repositoryId} AND source_id = ${value.sourceId} AND current_version = ${expectedVersion} AND retired = 0 RETURNING source_id`;
        if (updated.length !== 1)
          return yield* error(
            "CONFIGURATION_CONFLICT",
            "The source registration changed or was retired. Reload before saving.",
          );
        yield* sql`INSERT INTO review_configuration_source_versions (repository_id, source_id, version, body) VALUES (${value.repositoryId}, ${value.sourceId}, ${value.version}, ${canonical(value)})`;
      }),
    );
  const getSource = (repositoryId: string, sourceId: string, version?: number) =>
    sql<{
      body: string;
      retired: number;
    }>`SELECT v.body, s.retired FROM review_configuration_sources s JOIN review_configuration_source_versions v ON v.repository_id = s.repository_id AND v.source_id = s.source_id WHERE s.repository_id = ${repositoryId} AND s.source_id = ${sourceId} AND v.version = ${version === undefined ? sql.literal("s.current_version") : version}`.pipe(
      Effect.flatMap((rows) => rowsToRecords(SourceConfiguration, rows)),
      Effect.map((records) => records[0] ?? null),
      Effect.mapError(mapError),
    );
  const listSources = () =>
    sql<{
      body: string;
      retired: number;
    }>`SELECT v.body, s.retired FROM review_configuration_sources s JOIN review_configuration_source_versions v ON v.repository_id = s.repository_id AND v.source_id = s.source_id AND v.version = s.current_version ORDER BY s.repository_id, s.source_id`.pipe(
      Effect.flatMap((rows) => rowsToRecords(SourceConfiguration, rows)),
      Effect.mapError(mapError),
    );
  const retireSource = (repositoryId: string, sourceId: string) =>
    sql<{
      source_id: string;
    }>`UPDATE review_configuration_sources SET retired = 1 WHERE repository_id = ${repositoryId} AND source_id = ${sourceId} RETURNING source_id`.pipe(
      Effect.flatMap((rows) =>
        rows.length === 1
          ? Effect.void
          : Effect.fail(
              error("CONFIGURATION_UNAVAILABLE", "The source registration is unavailable."),
            ),
      ),
      Effect.mapError(mapError),
    );
  const revokeGrants = (sessionId: C.AuthSessionId) =>
    sql`DELETE FROM review_configuration_grants WHERE session_id = ${sessionId}`.pipe(
      Effect.asVoid,
      Effect.mapError(mapError),
    );
  const replaceGrants = (sessionId: C.AuthSessionId, input: ReadonlyArray<C.ReviewGrant>) =>
    transaction(
      Effect.gen(function* () {
        yield* decode(C.AuthSessionId, sessionId);
        const grants = yield* decode(C.ReviewGrants, input);
        for (const grant of grants) yield* active(yield* getRepository(grant.repositoryId));
        yield* revokeGrants(sessionId);
        for (const grant of grants)
          for (const operation of grant.operations)
            yield* sql`INSERT INTO review_configuration_grants (session_id, repository_id, operation) VALUES (${sessionId}, ${grant.repositoryId}, ${operation}) ON CONFLICT DO NOTHING`;
      }),
    );
  const grants = (sessionId: C.AuthSessionId) =>
    Effect.gen(function* () {
      const rows = yield* sql<{
        repository_id: string;
        operation: C.ReviewOperation;
      }>`SELECT repository_id, operation FROM review_configuration_grants WHERE session_id = ${sessionId} ORDER BY repository_id, operation`;
      const byRepository = new Map<string, C.ReviewOperation[]>();
      for (const row of rows) {
        const operations = byRepository.get(row.repository_id) ?? [];
        operations.push(row.operation);
        byRepository.set(row.repository_id, operations);
      }
      return yield* decode(
        C.ReviewGrants,
        [...byRepository].map(([repositoryId, operations]) => ({ repositoryId, operations })),
      );
    }).pipe(Effect.mapError(mapError));
  return ReviewConfigurationStore.of({
    getStorage,
    initializeStorage,
    putConnection,
    getConnection,
    listConnections: () => list("connections", ConnectionConfiguration),
    retireConnection: (id) => retire("connections", id),
    putExecution,
    getExecution,
    listExecutions: () => list("executions", ExecutionConfiguration),
    retireExecution: (id) => retire("executions", id),
    appendProfile,
    getProfile,
    listProfiles,
    retireProfile: (id) => retire("profiles", id),
    putRepository,
    getRepository,
    listRepositories: () => list("repositories", RepositoryConfiguration),
    retireRepository: (id) => retire("repositories", id),
    appendSource,
    getSource,
    listSources,
    retireSource,
    replaceGrants,
    grants,
    revokeGrants,
  });
});
export const layer = Layer.effect(ReviewConfigurationStore, make);
