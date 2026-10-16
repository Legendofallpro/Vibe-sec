import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import * as Configuration from "./ReviewConfigurationStore.ts";
import type * as Credentials from "./CredentialStore.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Evidence from "./EvidencePolicy.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as ServerConfig from "../config.ts";

/** Adapt this to active environment-local project records; request JSON cannot supply a host path. */
export class ActiveProjects extends Context.Service<
  ActiveProjects,
  {
    readonly get: (
      projectId: C.ProjectId,
    ) => Effect.Effect<{ readonly path: string; readonly active: boolean } | null, C.ReviewError>;
  }
>()("t3/review/ActiveProjects") {}
/** Acquisition occurs only during an explicit credential mutation or selected direct invocation. */
export class CredentialAccess extends Context.Service<
  CredentialAccess,
  {
    readonly get: () => Effect.Effect<Credentials.CredentialStore["Service"], C.ReviewError>;
  }
>()("t3/review/CredentialAccess") {}
const responses = Configuration.ResponsesConnectionConfiguration;
const native = Configuration.NativeConnectionConfiguration;
const messages = Configuration.MessagesConnectionConfiguration;
export const TrustedReviewConnection = Schema.Union([
  Schema.Struct({
    kind: Configuration.ChatConnectionConfiguration.fields.kind,
    dialect: Configuration.ChatConnectionConfiguration.fields.dialect,
    label: Configuration.ChatConnectionConfiguration.fields.label,
    endpoint: Configuration.ChatConnectionConfiguration.fields.endpoint,
  }),
  Schema.Struct({
    kind: messages.fields.kind,
    label: messages.fields.label,
    endpoint: messages.fields.endpoint,
  }),
  Schema.Struct({
    kind: responses.fields.kind,
    label: responses.fields.label,
    endpoint: responses.fields.endpoint,
  }),
  Schema.Struct({
    kind: native.fields.kind,
    label: native.fields.label,
    executable: native.fields.executable,
    home: native.fields.home,
    runtimeVersion: native.fields.runtimeVersion,
    executableDigest: native.fields.executableDigest,
  }),
]);
export type TrustedReviewConnection = typeof TrustedReviewConnection.Type;
export const TrustedReviewExecution = Schema.Struct({
  runtime: Schema.optional(Configuration.ExecutionConfiguration.fields.runtime),
  preparation: Schema.optional(Configuration.ExecutionConfiguration.fields.preparation),
  scripts: Schema.optional(Schema.Literal(false)),
});
export type TrustedReviewExecution = typeof TrustedReviewExecution.Type;

export class ReviewSettingsService extends Context.Service<
  ReviewSettingsService,
  {
    readonly status: () => Effect.Effect<
      C.PublicReviewSettings,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly saveConnection: (
      input: TrustedReviewConnection,
      secret?: string,
    ) => Effect.Effect<
      C.PublicReviewConnection,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly putCredential: (
      id: C.ConnectionId,
      secret: string,
    ) => Effect.Effect<
      C.PublicReviewConnection,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly removeCredential: (
      id: C.ConnectionId,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly retireConnection: (
      id: C.ConnectionId,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly saveExecution: (
      input: TrustedReviewExecution,
    ) => Effect.Effect<string, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly retireExecution: (
      id: string,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly saveProfile: (
      input: C.ReviewProfileEdit,
    ) => Effect.Effect<C.SavedReviewProfile, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly retireProfile: (
      id: C.ProfileId,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly registerRepository: (
      input: C.ReviewRepositoryRegistration,
    ) => Effect.Effect<
      C.PublicReviewRepository,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly retireRepository: (
      id: string,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly saveSource: (
      input: C.ReviewSourceEdit,
    ) => Effect.Effect<
      Configuration.SourceConfiguration,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly retireSource: (
      repositoryId: string,
      sourceId: string,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly activateSources: () => Effect.Effect<
      Snapshots.RegisteredRepositories["Service"],
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly sources: () => Effect.Effect<
      Snapshots.RegisteredRepositories["Service"],
      C.ReviewError
    >;
    readonly resolveRequirementSource: (
      repositoryId: string,
      sourceId: string,
    ) => Effect.Effect<
      { readonly path: string; readonly registrationVersion: number } | null,
      C.ReviewError
    >;
  }
>()("t3/review/ReviewSettingsService") {}
const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const supportedCapture = Schema.is(C.ReviewCaptureSettings);
const unsupportedCaptureMessage =
  "Register a new repository with 750 ms settling, 5000 ms coalescing and 3 retries, then grant access explicitly.";
const unsupportedCapture = () => error("CAPTURE_SETTINGS_UNSUPPORTED", unsupportedCaptureMessage);
const secretSchema = Schema.String.check(
  Schema.isMaxLength(16384),
  Schema.makeFilter((value) => value.trim().length > 0 && !/[\r\n\0]/.test(value)),
);
const strict = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(() => error("CONFIGURATION_INVALID", "Review settings are invalid.")),
  );
const availability = (
  code: string,
  message: string,
  status: C.ReviewAvailability["status"] = "limited",
): C.ReviewAvailability => ({ status, code, message });
const publicConnection = (
  record: Configuration.ConfigurationRecord<Configuration.ConnectionConfiguration>,
): C.PublicReviewConnection => ({
  id: record.value.id,
  kind: record.value.kind,
  ...(record.value.kind === "chat-completions" ? { dialect: record.value.dialect } : {}),
  label: record.value.label,
  retired: record.retired,
  availability: record.retired
    ? availability("CONNECTION_RETIRED", "Select an active connection.", "retired")
    : record.value.kind === "claude-native"
      ? availability(
          "NATIVE_POLICY_UNVERIFIED",
          "A verified native startup policy is required; this integration is not yet supported.",
        )
      : availability(
          "CREDENTIAL_NOT_CHECKED",
          "Save a new credential revision and select it. Availability is checked at dispatch.",
        ),
});
const directEndpointSuffixes = {
  "openai-responses": "/responses",
  "anthropic-messages": "/messages",
  "chat-completions": "/chat/completions",
} as const;
const validateUrl = (
  value: string,
  endpointSuffix: "/responses" | "/messages" | "/chat/completions" | null,
) =>
  Effect.try({
    try: () => {
      const url = new URL(value);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (endpointSuffix !== null && !url.pathname.endsWith(endpointSuffix))
      )
        throw new Error("Unsupported URL");
    },
    catch: () =>
      error(
        "CONFIGURATION_INVALID",
        "Use an HTTPS endpoint without credentials or query parameters.",
      ),
  });
const make = Effect.gen(function* () {
  const store = yield* Configuration.ReviewConfigurationStore;
  const authority = yield* Authority.ReviewAuthority;
  const projects = yield* ActiveProjects;
  const credentialAccess = yield* CredentialAccess;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configuredPath = path.join(config.stateDir, "review-snapshots");
  const storage = Effect.fnUntraced(function* () {
    const saved = yield* store.getStorage();
    if (!saved)
      return yield* error("SOURCE_NOT_ACTIVATED", "An owner must activate review source storage.");
    if (saved.configuredPath !== configuredPath)
      return yield* error(
        "STORAGE_ROOT_MISMATCH",
        "The configured state directory differs from the retained review storage binding.",
      );
    return saved;
  });
  const projectFor = Effect.fnUntraced(function* (value: Configuration.RepositoryConfiguration) {
    const project = yield* projects
      .get(value.projectId)
      .pipe(
        Effect.mapError(() => error("PROJECT_UNAVAILABLE", "Project metadata is unavailable.")),
      );
    if (!project?.active)
      return yield* error(
        "PROJECT_UNAVAILABLE",
        "The registered project is unavailable or inactive.",
      );
    if (project.path !== value.projectPath)
      return yield* error(
        "PROJECT_REGISTRATION_CHANGED",
        "The project path changed. Register the new repository and grant access explicitly.",
      );
    return project;
  });
  const publicRepository = Effect.fnUntraced(function* (
    record: Configuration.ConfigurationRecord<Configuration.RepositoryConfiguration>,
  ) {
    const project = yield* Effect.result(projectFor(record.value));
    return {
      id: record.value.id,
      projectId: record.value.projectId,
      version: record.value.version,
      untrackedPaths: record.value.untrackedPaths,
      capture: record.value.capture,
      retired: record.retired,
      availability: record.retired
        ? availability(
            "REPOSITORY_RETIRED",
            "Register an active repository for future reviews.",
            "retired",
          )
        : !supportedCapture(record.value.capture)
          ? availability("CAPTURE_SETTINGS_UNSUPPORTED", unsupportedCaptureMessage)
          : project._tag === "Failure"
            ? availability(project.failure.code, project.failure.message)
            : availability(
                "REPOSITORY_CONFIGURED",
                "Capture retains the authorized pathname; relocation and changed aliases require explicit registration.",
                "configured",
              ),
    };
  });
  const getRegistered = Effect.fnUntraced(function* (repositoryId: string) {
    const record = yield* store.getRepository(repositoryId);
    if (!record || record.retired) return null;
    if (!supportedCapture(record.value.capture)) return yield* unsupportedCapture();
    yield* projectFor(record.value);
    return {
      root: record.value.root,
      untrackedPaths: record.value.untrackedPaths,
      captureSettings: {
        registrationId: record.value.id,
        registrationVersion: record.value.version,
        capture: { ...record.value.capture },
      },
    };
  });
  const sources = Effect.fn("ReviewSettingsService.sources")(function* () {
    const saved = yield* storage();
    return Snapshots.RegisteredRepositories.of({ storageRoot: saved.root, get: getRegistered });
  });
  const activateSources = Effect.fn("ReviewSettingsService.activateSources")(function* () {
    yield* authority.owner();
    const saved = yield* store.getStorage();
    if (saved) return yield* sources();
    const root = yield* Effect.gen(function* () {
      if (!path.isAbsolute(configuredPath))
        return yield* error(
          "STORAGE_ROOT_MISMATCH",
          "Review storage needs an absolute state directory.",
        );
      yield* fs.makeDirectory(configuredPath, { recursive: true });
      const physical = yield* fs.realPath(configuredPath);
      if ((yield* fs.stat(physical)).type !== "Directory")
        return yield* error("STORAGE_ROOT_MISMATCH", "Review storage must be a directory.");
      return physical;
    }).pipe(
      Effect.mapError(() =>
        error("STORAGE_ROOT_UNAVAILABLE", "Review source storage could not be initialized."),
      ),
    );
    yield* store.initializeStorage({ configuredPath, root });
    return yield* sources();
  });
  const newConnectionId = () =>
    Schema.decodeUnknownSync(C.ConnectionId)(`connection-${NodeCrypto.randomUUID()}`);
  const provision = (connection: Configuration.ConnectionConfiguration, secret?: string) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (secret !== undefined) yield* strict(secretSchema, secret);
        if (secret !== undefined && connection.kind === "claude-native")
          return yield* error(
            "CREDENTIAL_UNAVAILABLE",
            "Native connections use their integration's account mechanism.",
          );
        const credentials =
          secret === undefined
            ? null
            : yield* credentialAccess
                .get()
                .pipe(
                  Effect.mapError(() =>
                    error("CREDENTIAL_UNAVAILABLE", "The macOS credential store is unavailable."),
                  ),
                );
        if (credentials && secret !== undefined) {
          const written = yield* Effect.result(credentials.put(connection.id, secret));
          if (written._tag === "Failure") {
            yield* Effect.result(credentials.remove(connection.id));
            return yield* error(
              "CREDENTIAL_UNAVAILABLE",
              "The new connection credential could not be stored.",
            );
          }
        }
        const saved = yield* Effect.result(store.putConnection(connection));
        if (saved._tag === "Failure") {
          if (credentials) yield* Effect.result(credentials.remove(connection.id));
          return yield* saved.failure;
        }
        return publicConnection({ value: connection, retired: false });
      }),
    );
  const saveConnection = Effect.fn("ReviewSettingsService.saveConnection")(function* (
    input: TrustedReviewConnection,
    secret?: string,
  ) {
    yield* authority.owner();
    const value = yield* strict(TrustedReviewConnection, input);
    if (value.kind !== "claude-native")
      yield* validateUrl(value.endpoint, directEndpointSuffixes[value.kind]);
    const id = newConnectionId();
    const connection = yield* strict(Configuration.ConnectionConfiguration, {
      ...value,
      id,
      identity: id,
    });
    return yield* provision(connection, secret);
  });
  const credentialConnection = Effect.fnUntraced(function* (id: C.ConnectionId) {
    const record = yield* store.getConnection(id);
    if (!record || record.value.kind === "claude-native")
      return yield* error("CREDENTIAL_UNAVAILABLE", "Select an existing direct connection.");
    return record;
  });
  const putCredential = Effect.fn("ReviewSettingsService.putCredential")(function* (
    id: C.ConnectionId,
    secret: string,
  ) {
    yield* authority.owner();
    yield* strict(secretSchema, secret);
    const record = yield* credentialConnection(id);
    // Every key revision gets a fresh reference; accepted profiles keep the original key association.
    const newId = newConnectionId();
    const revision = yield* strict(Configuration.ConnectionConfiguration, {
      ...record.value,
      id: newId,
      identity: newId,
    });
    return yield* provision(revision, secret);
  });
  const removeCredential = Effect.fn("ReviewSettingsService.removeCredential")(function* (
    id: C.ConnectionId,
  ) {
    yield* authority.owner();
    const record = yield* credentialConnection(id);
    yield* (yield* credentialAccess.get()).remove(record.value.id);
  });
  const saveExecution = Effect.fn("ReviewSettingsService.saveExecution")(function* (
    input: TrustedReviewExecution,
  ) {
    yield* authority.owner();
    const decoded = yield* strict(TrustedReviewExecution, input);
    const preparation = decoded.preparation ?? {
      registry: "https://registry.npmjs.org/",
      commands: [],
    };
    yield* validateUrl(preparation.registry, null);
    for (const command of preparation.commands)
      if (
        !["node", "npm", "pnpm"].includes(command[0]!) ||
        command.some((argument) => argument.includes("\0"))
      )
        return yield* error(
          "CONFIGURATION_INVALID",
          "Preparation commands must use bounded Node, npm or pnpm arguments.",
        );
    const value = yield* strict(Configuration.ExecutionConfiguration, {
      id: `execution-${NodeCrypto.randomUUID()}`,
      runtime: decoded.runtime ?? null,
      preparation,
      scripts: false,
    });
    yield* store.putExecution(value);
    return value.id;
  });
  const saveProfile = Effect.fn("ReviewSettingsService.saveProfile")(function* (
    input: C.ReviewProfileEdit,
  ) {
    yield* authority.owner();
    const edit = yield* strict(C.ReviewProfileEdit, input);
    const profile = yield* strict(C.SavedReviewProfile, {
      id: edit.id,
      version: edit.expectedVersion + 1,
      routes: edit.routes,
      limits: edit.limits,
    });
    yield* store.appendProfile({ profile, executionId: edit.executionId }, edit.expectedVersion);
    return profile;
  });
  const registerRepository = Effect.fn("ReviewSettingsService.registerRepository")(function* (
    input: C.ReviewRepositoryRegistration,
  ) {
    yield* authority.owner();
    const decoded = yield* strict(C.ReviewRepositoryRegistration, input);
    const project = yield* projects
      .get(decoded.projectId)
      .pipe(
        Effect.mapError(() => error("PROJECT_UNAVAILABLE", "Project metadata is unavailable.")),
      );
    if (!project?.active || !path.isAbsolute(project.path))
      return yield* error("PROJECT_UNAVAILABLE", "Select an active environment-local project.");
    const root = yield* Effect.gen(function* () {
      const physical = yield* fs.realPath(project.path);
      if ((yield* fs.stat(physical)).type !== "Directory")
        return yield* error("PROJECT_UNAVAILABLE", "The project root must be a directory.");
      yield* fs.stat(path.join(physical, ".git"));
      return physical;
    }).pipe(
      Effect.mapError(() =>
        error("PROJECT_UNAVAILABLE", "The project repository could not be authorized."),
      ),
    );
    const value = yield* strict(Configuration.RepositoryRegistrationConfiguration, {
      id: `repository-${NodeCrypto.randomUUID()}`,
      projectId: decoded.projectId,
      version: 1,
      projectPath: project.path,
      root,
      untrackedPaths: decoded.untrackedPaths,
      capture: decoded.capture,
    });
    yield* store.putRepository(value);
    return yield* publicRepository({ value, retired: false });
  });
  const saveSource = Effect.fn("ReviewSettingsService.saveSource")(function* (
    input: C.ReviewSourceEdit,
  ) {
    yield* authority.owner();
    const edit = yield* strict(C.ReviewSourceEdit, input);
    if (!(yield* getRegistered(edit.repositoryId)))
      return yield* error("CONFIGURATION_UNAVAILABLE", "Select an active registered repository.");
    const value = {
      repositoryId: edit.repositoryId,
      sourceId: edit.sourceId,
      version: edit.expectedVersion + 1,
      path: edit.path,
    };
    yield* store.appendSource(value, edit.expectedVersion);
    return value;
  });
  const resolveRequirementSource = Effect.fn("ReviewSettingsService.resolveRequirementSource")(
    function* (repositoryId: string, sourceId: string) {
      if (!(yield* getRegistered(repositoryId))) return null;
      const record = yield* store.getSource(repositoryId, sourceId);
      return record && !record.retired
        ? { path: record.value.path, registrationVersion: record.value.version }
        : null;
    },
  );
  const status = Effect.fn("ReviewSettingsService.status")(function* () {
    yield* authority.owner();
    const binding = yield* Effect.result(storage());
    const repositories = yield* Effect.forEach(
      (yield* store.listRepositories()).filter((record) => !record.retired),
      publicRepository,
    );
    return yield* strict(C.PublicReviewSettings, {
      connections: (yield* store.listConnections())
        .filter((record) => !record.retired)
        .map(publicConnection),
      repositories,
      profiles: (yield* store.listProfiles())
        .filter((record) => !record.retired)
        .map((record) => ({ ...record.value, retired: false })),
      sources: (yield* store.listSources())
        .filter((record) => !record.retired)
        .map((record) => ({ ...record.value, retired: false })),
      storage:
        binding._tag === "Failure"
          ? availability(binding.failure.code, binding.failure.message)
          : availability(
              "STORAGE_CONFIGURED",
              "Storage retains its original pathname. Source support is checked when capture starts.",
              "configured",
            ),
      execution: (yield* store.listExecutions())
        .filter((record) => !record.retired)
        .map((record) => ({
          id: record.value.id,
          retired: false,
          availability:
            record.value.runtime === null
              ? availability(
                  "EXECUTION_NOT_CONFIGURED",
                  "Source review is available. Configure a managed runtime for executable checks.",
                )
              : availability(
                  "EXECUTION_NOT_CHECKED",
                  "Container availability is checked at execution. Preparation uses bridge networking with source validation.",
                ),
        })),
    });
  });
  const ownerMutation = <A>(effect: Effect.Effect<A, C.ReviewError>) =>
    authority.owner().pipe(Effect.flatMap(() => effect));
  return ReviewSettingsService.of({
    status,
    saveConnection,
    putCredential,
    removeCredential,
    retireConnection: (id) => ownerMutation(store.retireConnection(id)),
    saveExecution,
    retireExecution: (id) => ownerMutation(store.retireExecution(id)),
    saveProfile,
    retireProfile: (id) => ownerMutation(store.retireProfile(id)),
    registerRepository,
    retireRepository: (id) => ownerMutation(store.retireRepository(id)),
    saveSource,
    retireSource: (repositoryId, sourceId) =>
      ownerMutation(store.retireSource(repositoryId, sourceId)),
    activateSources,
    sources,
    resolveRequirementSource,
  });
});
export const layer = Layer.effect(ReviewSettingsService, make);
export const registeredRepositoriesLayer = Layer.effect(
  Snapshots.RegisteredRepositories,
  Effect.gen(function* () {
    return yield* (yield* ReviewSettingsService).sources();
  }),
);
export const registeredRequirementSourcesLayer = Layer.effect(
  Evidence.RegisteredRequirementSources,
  Effect.gen(function* () {
    const settings = yield* ReviewSettingsService;
    return Evidence.RegisteredRequirementSources.of({ resolve: settings.resolveRequirementSource });
  }),
);
