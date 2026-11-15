import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as C from "@t3tools/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Reviews from "./ReviewStore.ts";
import type * as Credentials from "./CredentialStore.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Evidence from "./EvidencePolicy.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Capabilities from "./ReviewCapabilityService.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Instances from "../provider/Services/ProviderInstanceRegistry.ts";
import { deriveProviderInstanceConfigMap } from "../provider/Layers/ProviderInstanceRegistryHydration.ts";
import * as ProviderReview from "../orchestration-v2/ProviderReview.ts";
import { resolveClaudeHomePath } from "../provider/Drivers/ClaudeHome.ts";
import { expandHomePath } from "../pathExpansion.ts";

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
const trustedNative = Configuration.NativeTrustedHostConnectionConfiguration;
const messages = Configuration.MessagesConnectionConfiguration;
export const TrustedReviewConnection = Schema.Union([
  C.T3ProviderReviewConnectionCommand,
  Schema.Struct({
    kind: Configuration.OpenRouterConnectionConfiguration.fields.kind,
    dialect: Configuration.OpenRouterConnectionConfiguration.fields.dialect,
    label: Configuration.OpenRouterConnectionConfiguration.fields.label,
    endpoint: Configuration.OpenRouterConnectionConfiguration.fields.endpoint,
    routing: Configuration.OpenRouterConnectionConfiguration.fields.routing,
  }),
  Schema.Struct({
    kind: Configuration.DeepSeekConnectionConfiguration.fields.kind,
    dialect: Configuration.DeepSeekConnectionConfiguration.fields.dialect,
    label: Configuration.DeepSeekConnectionConfiguration.fields.label,
    endpoint: Configuration.DeepSeekConnectionConfiguration.fields.endpoint,
  }),
  Schema.Struct({
    kind: trustedNative.fields.kind,
    nativeContract: trustedNative.fields.nativeContract,
    providerInstanceId: trustedNative.fields.providerInstanceId,
    expectedRuntimeVersion: trustedNative.fields.expectedRuntimeVersion,
    label: trustedNative.fields.label,
  }),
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
export const LegacyTrustedReviewExecution = Schema.Struct({
  runtime: Schema.optional(Configuration.LegacyReviewExecutionConfiguration.fields.runtime),
  preparation: Schema.optional(Configuration.LegacyReviewExecutionConfiguration.fields.preparation),
  scripts: Schema.optional(Schema.Literal(false)),
});
export const TrustedReviewExecutionV2 = Schema.Struct({
  ...LegacyTrustedReviewExecution.fields,
  schemaVersion: Schema.Literal(2),
  secretPreparation: C.SecretPreparationSelectionV1,
});
export const TrustedReviewExecution = Schema.Union([
  LegacyTrustedReviewExecution,
  TrustedReviewExecutionV2,
]);
export type LegacyTrustedReviewExecution = typeof LegacyTrustedReviewExecution.Type;
export type TrustedReviewExecutionV2 = typeof TrustedReviewExecutionV2.Type;
export type TrustedReviewExecution = typeof TrustedReviewExecution.Type;

export class ReviewSettingsService extends Context.Service<
  ReviewSettingsService,
  {
    readonly status: (
      projection?: "legacy" | "secret-preparation-v1",
    ) => Effect.Effect<
      C.PublicReviewSettings | C.PublicReviewSettingsV2,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly capabilities: (
      connectionId: C.ConnectionId,
      model: string,
      role: C.ReviewRole,
    ) => Effect.Effect<
      C.PublicCapabilityInspection,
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
    readonly resolveNativeBinding: (
      connectionId: C.ConnectionId,
    ) => Effect.Effect<Configuration.NativeTrustedHostConnectionConfiguration, C.ReviewError>;
    readonly resolveT3Binding: (
      connectionId: C.ConnectionId,
    ) => Effect.Effect<Configuration.T3ProviderConnectionConfiguration, C.ReviewError>;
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
  ...(record.value.kind === "chat-completions" && record.value.dialect === "openrouter-strict-v1"
    ? { routing: record.value.routing }
    : {}),
  label: record.value.label,
  retired: record.retired,
  availability: record.retired
    ? availability("CONNECTION_RETIRED", "Select an active connection.", "retired")
    : record.value.kind === "t3-provider"
      ? availability(
          "T3_PROVIDER_UNAVAILABLE",
          "The selected provider review binding is unavailable.",
        )
      : record.value.kind === "claude-native"
        ? "nativeContract" in record.value
          ? availability(
              "NATIVE_RUNTIME_UNVERIFIED",
              "Exact runtime compatibility has not been qualified for this native contract.",
            )
          : availability(
              "NATIVE_POLICY_UNVERIFIED",
              "A verified native startup policy is required; this integration is not yet supported.",
            )
        : availability(
            "CREDENTIAL_NOT_CHECKED",
            "Save a new credential revision and select it. Availability is checked at dispatch.",
          ),
  ...(record.value.kind === "t3-provider"
    ? {
        native: {
          contract: record.value.nativeContract,
          providerInstanceId: record.value.providerInstanceId,
          reviewProfileId: record.value.reviewProfileId,
          configuration: record.retired
            ? availability("CONNECTION_RETIRED", "Select an active connection.", "retired")
            : availability(
                "T3_BINDING_SAVED",
                "An immutable T3 instance binding is saved; dispatch checks the exact selection.",
                "configured",
              ),
          credential: { mechanism: "native" as const, status: "unknown" as const },
          compatibility: [],
        },
      }
    : record.value.kind !== "claude-native"
      ? {}
      : {
          native:
            "nativeContract" in record.value
              ? {
                  contract: record.value.nativeContract,
                  providerInstanceId: record.value.providerInstanceId,
                  configuration: record.retired
                    ? availability("CONNECTION_RETIRED", "Select an active connection.", "retired")
                    : availability(
                        "NATIVE_BINDING_SAVED",
                        "An immutable selected-host binding is saved; it is checked before launch.",
                        "configured",
                      ),
                  credential: { mechanism: "native", status: "unknown" },
                  compatibility: [],
                }
              : { contract: "fixed-policy-v1" },
        }),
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
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);

const make = Effect.gen(function* () {
  const store = yield* Configuration.ReviewConfigurationStore;
  const preparationConfiguration = yield* PreparationConfiguration.PreparationConfiguration;
  const reviews = yield* Reviews.ReviewStore;
  const authority = yield* Authority.ReviewAuthority;
  const capabilities = yield* Capabilities.ReviewCapabilityService;
  const projects = yield* ActiveProjects;
  const credentialAccess = yield* CredentialAccess;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const instances = yield* Instances.ProviderInstanceRegistry;
  const hostEnvironment = yield* HostProcessEnvironment;
  const platform = yield* HostProcessPlatform;
  const qualifications = yield* ProviderReview.ReviewQualifications;
  const qualifiedRoute = (driver: C.ProviderDriverKind, reviewProfileId: string) =>
    qualifications.some((entry) => entry.driver === driver && entry.profileId === reviewProfileId);
  const t3BindingUnavailable = () =>
    error(
      "T3_BINDING_UNAVAILABLE",
      "The selected T3 instance or its saved binding is unavailable. Save a new connection revision.",
    );
  // Read declared identity only. Snapshot/model refresh and authentication belong to T3's explicit flows.
  const t3DeclaredProjection = Effect.fnUntraced(function* (
    declared: C.ProviderInstanceConfig | undefined,
    providerInstanceId: C.ProviderInstanceId,
    reviewProfileId: string,
  ) {
    const instance = yield* instances.getInstance(providerInstanceId);
    if (
      !declared ||
      !C.resolveProviderInstanceEnabled(declared) ||
      !instance?.enabled ||
      instance.instanceId !== providerInstanceId ||
      declared.driver !== instance.driverKind ||
      instance.continuationIdentity.driverKind !== instance.driverKind
    )
      return yield* t3BindingUnavailable();
    return {
      bindingIdentity: ProviderReview.bindingIdentity({
        instanceId: providerInstanceId,
        driver: instance.driverKind,
        continuationKey: instance.continuationIdentity.continuationKey,
        profileId: reviewProfileId,
      }),
      driver: instance.driverKind,
      external:
        instance.driverKind === "opencode" &&
        (yield* strict(C.OpenCodeSettings, declared.config ?? {})).serverUrl !== "",
    };
  });
  const t3Projection = (providerInstanceId: C.ProviderInstanceId, reviewProfileId: string) =>
    serverSettings
      .withSettingsSnapshot((settings) =>
        t3DeclaredProjection(
          deriveProviderInstanceConfigMap(settings)[providerInstanceId],
          providerInstanceId,
          reviewProfileId,
        ),
      )
      .pipe(Effect.mapError(t3BindingUnavailable));
  const resolveT3Binding = Effect.fn("ReviewSettingsService.resolveT3Binding")(function* (
    connectionId: C.ConnectionId,
  ) {
    const saved = yield* store.getConnection(connectionId);
    if (!saved || saved.retired || saved.value.kind !== "t3-provider")
      return yield* t3BindingUnavailable();
    const current = yield* t3Projection(
      saved.value.providerInstanceId,
      saved.value.reviewProfileId,
    );
    if (current.bindingIdentity !== saved.value.bindingIdentity)
      return yield* t3BindingUnavailable();
    if (current.external)
      return yield* error(
        "T3_EXTERNAL_UNSUPPORTED",
        "External provider servers are unavailable for review.",
      );
    return saved.value;
  });
  const nativeBindingUnavailable = () =>
    error(
      "NATIVE_BINDING_UNAVAILABLE",
      "The selected native instance or its saved host binding is unavailable. Save a new connection revision.",
    );
  const nativeProjection = Effect.fnUntraced(function* (providerInstanceId: C.ProviderInstanceId) {
    if (platform !== "darwin") return yield* nativeBindingUnavailable();
    // Keep the settings lock short. Read only selection inputs, never provider snapshots/accounts.
    const selected = yield* serverSettings
      .withSettingsSnapshot((settings) =>
        Effect.gen(function* () {
          const configured = settings.providerInstances[providerInstanceId];
          const instance = yield* instances.getInstance(providerInstanceId);
          if (
            !configured ||
            configured.driver !== "claudeAgent" ||
            configured.enabled === false ||
            !instance ||
            instance.instanceId !== providerInstanceId ||
            instance.driverKind !== "claudeAgent" ||
            !instance.enabled ||
            (configured.environment?.length ?? 0) !== 0
          )
            return yield* nativeBindingUnavailable();
          const decoded = yield* strict(C.ClaudeSettings, configured.config ?? {});
          return { binaryPath: decoded.binaryPath, homePath: decoded.homePath };
        }),
      )
      .pipe(Effect.mapError(nativeBindingUnavailable));
    return yield* Effect.gen(function* () {
      const configuredExecutable = expandHomePath(selected.binaryPath);
      const command = yield* resolveCommandPath(configuredExecutable, {
        env: hostEnvironment,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcessPlatform, platform),
      );
      const executable = yield* fs.realPath(command);
      const before = yield* fs.stat(executable);
      if (!path.isAbsolute(executable) || before.type !== "File")
        return yield* nativeBindingUnavailable();
      const bytes = yield* fs.readFile(executable);
      const after = yield* fs.stat(executable);
      if (
        before.size !== after.size ||
        JSON.stringify(before.ino) !== JSON.stringify(after.ino) ||
        before.dev !== after.dev ||
        JSON.stringify(before.mtime) !== JSON.stringify(after.mtime) ||
        BigInt(bytes.length) !== after.size
      )
        return yield* nativeBindingUnavailable();
      const executableDigest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
      const osHome = path.resolve(hostEnvironment.HOME ?? NodeOS.homedir());
      const configDir = yield* resolveClaudeHomePath(selected, hostEnvironment).pipe(
        Effect.provideService(Path.Path, path),
      );
      const providerBindingIdentity = NodeCrypto.createHash("sha256")
        .update(
          JSON.stringify({
            providerInstanceId,
            driver: "claudeAgent",
            configuredExecutable,
            executable,
            osHome,
            configDir,
            inventoryContract: "review-four-operational-v1",
            launchBuilderVersion: "review-native-trusted-host-launch-v1",
          }),
        )
        .digest("hex");
      return { executable, executableDigest, osHome, configDir, providerBindingIdentity };
    }).pipe(Effect.mapError(nativeBindingUnavailable));
  });
  const resolveNativeBinding = Effect.fn("ReviewSettingsService.resolveNativeBinding")(function* (
    connectionId: C.ConnectionId,
  ) {
    const saved = yield* store.getConnection(connectionId);
    if (!saved || saved.value.kind !== "claude-native" || !("nativeContract" in saved.value))
      return yield* nativeBindingUnavailable();
    const current = yield* nativeProjection(saved.value.providerInstanceId);
    if (
      current.providerBindingIdentity !== saved.value.providerBindingIdentity ||
      current.executableDigest !== saved.value.executableDigest ||
      current.executable !== saved.value.executable ||
      current.osHome !== saved.value.osHome ||
      current.configDir !== saved.value.configDir
    )
      return yield* nativeBindingUnavailable();
    return saved.value;
  });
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
  const newConnectionId = () => decodeConnectionId(`connection-${NodeCrypto.randomUUID()}`);
  const provision = (connection: Configuration.ConnectionConfiguration, secret?: string) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (secret !== undefined) yield* strict(secretSchema, secret);
        if (
          secret !== undefined &&
          (connection.kind === "claude-native" || connection.kind === "t3-provider")
        )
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
    if ((value.kind === "claude-native" || value.kind === "t3-provider") && secret !== undefined)
      return yield* error(
        "CREDENTIAL_UNAVAILABLE",
        "Native connections use their integration's account mechanism.",
      );
    if (value.kind !== "claude-native" && value.kind !== "t3-provider")
      yield* validateUrl(value.endpoint, directEndpointSuffixes[value.kind]);
    const id = newConnectionId();
    if (value.kind === "t3-provider") {
      const projected = yield* t3Projection(value.providerInstanceId, value.reviewProfileId);
      const connection = yield* strict(Configuration.T3ProviderConnectionConfiguration, {
        ...value,
        id,
        identity: id,
        bindingIdentity: projected.bindingIdentity,
        bridgeVersion: "t3-review-bridge-v1",
      });
      return yield* provision(connection);
    }
    if (value.kind === "claude-native" && "nativeContract" in value) {
      const projected = yield* nativeProjection(value.providerInstanceId);
      const connection = yield* strict(Configuration.NativeTrustedHostConnectionConfiguration, {
        ...value,
        ...projected,
        id,
        identity: id,
        inventoryContract: "review-four-operational-v1",
        launchBuilderVersion: "review-native-trusted-host-launch-v1",
      });
      return yield* provision(connection);
    }
    const connection = yield* strict(Configuration.ConnectionConfiguration, {
      ...value,
      id,
      identity: id,
    });
    return yield* provision(connection, secret);
  });
  const credentialConnection = Effect.fnUntraced(function* (id: C.ConnectionId) {
    const record = yield* store.getConnection(id);
    if (!record || record.value.kind === "claude-native" || record.value.kind === "t3-provider")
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
    if (
      "schemaVersion" in decoded &&
      decoded.secretPreparation.mode === "trusted-static-host-v1" &&
      decoded.secretPreparation.trustAcknowledgement.contractDigest !==
        PreparationConfiguration.trustedHostPreparationContractDigest
    )
      return yield* new C.ReviewError({
        code: "PREPARATION_ACKNOWLEDGMENT",
        message: "Acknowledge the current displayed preparation trust contract.",
        field: "secretPreparation",
        retry: "none",
      });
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
      ...("schemaVersion" in decoded
        ? { schemaVersion: 2, secretPreparation: decoded.secretPreparation }
        : {}),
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
    const previous =
      edit.expectedVersion > 0 ? yield* store.getProfile(edit.id, edit.expectedVersion) : null;
    const profile = yield* strict(C.SavedReviewProfile, {
      id: edit.id,
      version: edit.expectedVersion + 1,
      automaticTestProtection:
        edit.automaticTestProtection ?? previous?.value.profile.automaticTestProtection ?? true,
      securityMethod: edit.securityMethod,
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
  const status = Effect.fn("ReviewSettingsService.status")(function* (
    projection: "legacy" | "secret-preparation-v1" = "legacy",
  ) {
    yield* authority.owner();
    const binding = yield* Effect.result(storage());
    const repositories = yield* Effect.forEach(
      (yield* store.listRepositories()).filter((record) => !record.retired),
      publicRepository,
    );
    const profiles = (yield* store.listProfiles())
      .filter((record) => !record.retired)
      .map((record) => ({ ...record.value, retired: false }));
    const connectionRecords = yield* store.listConnections();
    const connections = connectionRecords.filter((record) => !record.retired);
    const referencedConnectionIds = new Set<C.ConnectionId>();
    for (const { profile } of profiles) {
      for (const route of Object.values(profile.routes)) {
        referencedConnectionIds.add(route.connectionId);
        if (route.fallback) referencedConnectionIds.add(route.fallback.connectionId);
      }
    }
    const retainedConnections = connectionRecords
      .filter((record) => record.retired && referencedConnectionIds.has(record.value.id))
      .map(({ value }) => ({
        id: value.id,
        kind: value.kind,
        ...(value.kind === "chat-completions" ? { dialect: value.dialect } : {}),
        ...(value.kind === "chat-completions" && value.dialect === "openrouter-strict-v1"
          ? { routing: value.routing }
          : {}),
      }));
    const compatibility = yield* reviews.listNativeCompatibility(
      connections
        .filter(
          (record) => record.value.kind === "claude-native" && "nativeContract" in record.value,
        )
        .map((record) => record.value.id),
    );
    const declaredInstances = yield* instances.listInstances;
    const publicConnections = yield* serverSettings
      .withSettingsSnapshot((settings) =>
        Effect.forEach(connections, (record) =>
          Effect.gen(function* () {
            const visible = publicConnection(record);
            if (record.retired) return visible;
            if (record.value.kind === "t3-provider") {
              const current = yield* Effect.result(
                t3DeclaredProjection(
                  deriveProviderInstanceConfigMap(settings)[record.value.providerInstanceId],
                  record.value.providerInstanceId,
                  record.value.reviewProfileId,
                ),
              );
              const state =
                current._tag === "Failure" ||
                current.success.bindingIdentity !== record.value.bindingIdentity
                  ? availability(
                      "T3_BINDING_UNAVAILABLE",
                      "The selected T3 instance or its saved binding is unavailable. Save a new connection revision.",
                    )
                  : current.success.external
                    ? availability(
                        "T3_EXTERNAL_UNSUPPORTED",
                        "External provider servers are unavailable for review.",
                      )
                    : current.success.driver !== "opencode"
                      ? availability(
                          "T3_REVIEW_DRIVER_UNSUPPORTED",
                          "This T3 driver has no qualified review binding.",
                        )
                      : record.value.reviewProfileId !== "opencode-2-review-v1"
                        ? availability(
                            "T3_REVIEW_PROFILE_UNSUPPORTED",
                            "The selected review profile is unsupported.",
                          )
                        : qualifiedRoute(current.success.driver, record.value.reviewProfileId)
                          ? availability(
                              "T3_REVIEW_QUALIFIED",
                              "A startup qualification declares this route; dispatch rechecks the exact runtime, model and role.",
                              "configured",
                            )
                          : availability(
                              "T3_REVIEW_UNQUALIFIED",
                              "Exact runtime generation, version, model and role support have not been qualified.",
                            );
              return {
                ...visible,
                availability: state,
                ...(visible.native?.contract === "native-trusted-host-v1"
                  ? {
                      native: {
                        ...visible.native,
                        configuration:
                          current._tag === "Success" &&
                          current.success.bindingIdentity === record.value.bindingIdentity
                            ? visible.native.configuration
                            : state,
                      },
                    }
                  : {}),
              };
            }
            if (
              record.value.kind !== "claude-native" ||
              !("nativeContract" in record.value) ||
              visible.native?.contract !== "native-trusted-host-v1"
            )
              return visible;
            const saved = record.value;
            const declared = settings.providerInstances[saved.providerInstanceId];
            const instance = declaredInstances.find(
              (instance) => instance.instanceId === saved.providerInstanceId,
            );
            let available =
              platform === "darwin" &&
              declared?.driver === "claudeAgent" &&
              declared.enabled !== false &&
              (declared.environment?.length ?? 0) === 0 &&
              instance?.driverKind === "claudeAgent" &&
              instance.enabled;
            if (available && declared) {
              const decoded = yield* strict(C.ClaudeSettings, declared.config ?? {}).pipe(
                Effect.result,
              );
              if (decoded._tag === "Failure") available = false;
              else {
                const configDir = yield* resolveClaudeHomePath(
                  decoded.success,
                  hostEnvironment,
                ).pipe(Effect.provideService(Path.Path, path));
                // Filesystem identity is checked only at dispatch. A configured path may be an alias
                // for the retained real executable, so status cannot infer drift from pathname text.
                available =
                  configDir === saved.configDir &&
                  path.resolve(hostEnvironment.HOME ?? NodeOS.homedir()) === saved.osHome;
              }
            }
            return {
              ...visible,
              native: {
                ...visible.native,
                configuration: available
                  ? visible.native.configuration
                  : availability(
                      "NATIVE_BINDING_UNAVAILABLE",
                      "The selected native instance or its declared binding is unavailable. Save a new connection revision.",
                    ),
                compatibility: compatibility.filter((item) => item.connectionId === saved.id),
              },
            };
          }),
        ),
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof C.ReviewError
            ? cause
            : error(
                "NATIVE_STATUS_UNAVAILABLE",
                "The selected native instance declarations are unavailable.",
              ),
        ),
      );
    const executions = (yield* store.listExecutions()).filter((record) => !record.retired);
    const legacy = yield* strict(C.PublicReviewSettings, {
      connections: publicConnections,
      retainedConnections,
      repositories,
      profiles,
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
      execution: executions.map((record) => ({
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
      nativeInstances: yield* Effect.forEach(declaredInstances, (instance) =>
        Effect.gen(function* () {
          const selected = yield* Effect.result(
            t3Projection(instance.instanceId, "opencode-2-review-v1"),
          );
          const qualified =
            instance.driverKind === "opencode" &&
            qualifiedRoute(instance.driverKind, "opencode-2-review-v1");
          return {
            providerInstanceId: instance.instanceId,
            driver: instance.driverKind,
            availability:
              instance.driverKind !== "claudeAgent"
                ? selected._tag === "Failure"
                  ? availability(
                      "T3_BINDING_UNAVAILABLE",
                      "The selected T3 instance declaration is unavailable.",
                    )
                  : selected.success.external
                    ? availability(
                        "T3_EXTERNAL_UNSUPPORTED",
                        "External provider servers are unavailable for review.",
                      )
                    : qualified
                      ? availability(
                          "T3_REVIEW_QUALIFIED",
                          "A startup qualification declares this route; dispatch rechecks the exact runtime, model and role.",
                          "configured",
                        )
                      : availability(
                          instance.driverKind === "opencode"
                            ? "T3_REVIEW_UNQUALIFIED"
                            : "T3_REVIEW_DRIVER_UNSUPPORTED",
                          "Exact runtime generation, version, model and role support have not been qualified.",
                        )
                : instance.enabled
                  ? availability(
                      "NATIVE_INSTANCE_DECLARED",
                      "The selected environment declares this Claude instance. Runtime compatibility is unverified.",
                      "configured",
                    )
                  : availability(
                      "NATIVE_INSTANCE_DISABLED",
                      "Enable the instance before saving a native review connection.",
                    ),
          };
        }),
      ),
    });
    if (projection === "legacy") return legacy;
    const descriptor = PreparationConfiguration.trustedHostPreparationDescriptor;
    const declarations = yield* preparationConfiguration.declarations();
    return yield* strict(C.PublicReviewSettingsV2, {
      ...legacy,
      schemaVersion: 2,
      secretPreparation: {
        contract: {
          contractId: descriptor.contractId,
          contractDigest: PreparationConfiguration.trustedHostPreparationContractDigest,
          description: descriptor.description,
        },
        limits: descriptor.limits,
        installations: declarations.map(({ installation, rules }) => ({
          installationId: installation.id,
          rulesId: rules.id,
          protocolId: installation.protocolId,
          toolSourceRef: installation.toolSourceRef,
          toolVersion: installation.actualVersion,
          platform: installation.platform,
          architecture: installation.architecture,
          executableDigest: installation.executable.sha256,
          rulesDigest: rules.rules.sha256,
          qualification: "qualified",
          qualificationEvidenceId: installation.qualificationEvidenceId,
          declaredClasses: rules.declaredClasses,
          omissions: rules.omissions,
          containment: descriptor.containment,
          network: descriptor.network,
          trustDescription: descriptor.description,
        })),
        executions: yield* Effect.forEach(executions, ({ value }) =>
          Effect.gen(function* () {
            if (!("schemaVersion" in value))
              return {
                executionId: value.id,
                selection: null,
                availability: availability(
                  "LEGACY_UNPREPARED",
                  "No secret preparation was selected for this execution.",
                ),
              };
            const resolved = yield* preparationConfiguration.resolve(value);
            return {
              executionId: value.id,
              selection: value.secretPreparation,
              availability:
                resolved.availability.state === "qualified-host"
                  ? availability(
                      "PREPARATION_CONFIGURED",
                      "Qualified trusted host preparation is declared; dispatch checks the frozen selection.",
                      "configured",
                    )
                  : availability(
                      "PREPARATION_UNAVAILABLE",
                      "The selected preparation is unavailable. Setup: secretPreparation.",
                    ),
            };
          }),
        ),
      },
    });
  });

  const ownerMutation = <A>(effect: Effect.Effect<A, C.ReviewError>) =>
    authority.owner().pipe(Effect.flatMap(() => effect));
  return ReviewSettingsService.of({
    status,
    capabilities: (id, model, role) =>
      authority.owner().pipe(Effect.flatMap(() => capabilities.inspect(id, model, role))),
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
    resolveNativeBinding,
    resolveT3Binding,
  });
});
export const layer = Layer.effect(ReviewSettingsService, make);
export const registeredRepositoriesLayer = Layer.effect(
  Snapshots.RegisteredRepositories,
  Effect.gen(function* () {
    return yield* (yield* ReviewSettingsService).sources();
  }),
);
// Suspended: EvidencePolicy and this module are in an import cycle (through the runner tools and
// credential guard), so the service tag can still be undefined while this module is evaluated.
export const registeredRequirementSourcesLayer = Layer.suspend(() =>
  Layer.effect(
    Evidence.RegisteredRequirementSources,
    Effect.gen(function* () {
      const settings = yield* ReviewSettingsService;
      return Evidence.RegisteredRequirementSources.of({
        resolve: settings.resolveRequirementSource,
      });
    }),
  ),
);
