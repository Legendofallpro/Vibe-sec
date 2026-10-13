import * as C from "@t3tools/contracts";
import { Context, Effect, Exit, Layer, Schema } from "effect";
import { parse as parseYaml } from "yaml";
import * as Containers from "./ContainerController.ts";
import * as Result from "./VitestResult.ts";

const settingSchema = Schema.Struct({
  registry: Schema.String.check(Schema.isMaxLength(2048)),
  commands: Schema.Array(
    Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(32),
    ),
  ).check(Schema.isMaxLength(8)),
});
export type PreparationSettings = typeof settingSchema.Type;
/** Only trusted backend/owner configuration supplies this port. It is not a model tool. */
export class Settings extends Context.Service<
  Settings,
  {
    readonly get: (repositoryId: string) => Effect.Effect<PreparationSettings, C.ReviewError>;
  }
>()("t3/review/DependencyPreparationSettings") {}
export const defaultSettingsLayer = Layer.succeed(Settings, {
  get: () => Effect.succeed({ registry: "https://registry.npmjs.org/", commands: [] }),
});
export type PreparationPlan = typeof Result.DependencyPlan.Type;
export class DependencyPreparation extends Context.Service<
  DependencyPreparation,
  {
    readonly plan: (
      repositoryId: string,
      files: ReadonlyArray<Containers.WorkerFile>,
    ) => Effect.Effect<PreparationPlan, C.ReviewError>;
    readonly prepare: (
      workspace: Containers.Workspace,
      timeoutMs: number,
      signal: AbortSignal,
    ) => Effect.Effect<Containers.PhaseResult, C.ReviewError>;
  }
>()("t3/review/DependencyPreparation") {}
const limit = (message: string) =>
  new C.ReviewError({ code: "EXECUTION_LIMIT", message, field: null, retry: "none" });
const packageSchema = Schema.Struct({
  packageManager: Schema.optional(Schema.String),
  engines: Schema.optional(Schema.Struct({ node: Schema.optional(Schema.String) })),
});
const configuredSettings = (raw: unknown) =>
  Schema.decodeUnknownEffect(settingSchema, { onExcessProperty: "error" })(raw).pipe(
    Effect.mapError(() => limit("Dependency preparation settings are invalid.")),
  );
const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
const record = (value: unknown): Record<string, unknown> => {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw limit("A dependency source field has an unsupported layout.");
  return value as Record<string, unknown>;
};
const validateRegistryUrl = (value: unknown, registry: URL): void => {
  if (typeof value !== "string") throw limit("A dependency resolution URL is invalid.");
  const source = new URL(value);
  if (
    source.protocol !== "https:" ||
    source.hostname !== registry.hostname ||
    source.port !== registry.port ||
    source.username ||
    source.password ||
    source.search ||
    source.hash
  )
    throw limit("A dependency source is outside the configured registry.");
};
const validateSpecification = (value: unknown, registry: URL): void => {
  if (typeof value !== "string" || value.length === 0)
    throw limit("A dependency specification is invalid.");
  if (/^https:\/\//i.test(value)) return validateRegistryUrl(value, registry);
  if (/^npm:/i.test(value)) {
    const alias = /^npm:(?:@[^/@\s:]+\/)?[^/@\s:]+(?:@(.+))?$/.exec(value);
    if (!alias) throw limit("A registry dependency alias is unsupported.");
    if (alias[1]) validateSpecification(alias[1], registry);
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || /[\\/]/.test(value) || value.startsWith("."))
    throw limit("Local, Git and insecure package sources are outside this execution profile.");
};
const validateDependencyMaps = (value: Record<string, unknown>, registry: URL): void => {
  for (const field of dependencyFields)
    for (const specification of Object.values(record(value[field])))
      validateSpecification(specification, registry);
};
const validateOverrides = (value: unknown, registry: URL): void => {
  for (const override of Object.values(record(value))) {
    if (typeof override === "string") {
      // npm's $name override refers to an already validated declared dependency.
      if (!/^\$[^\s/:]+$/.test(override)) validateSpecification(override, registry);
    } else validateOverrides(override, registry);
  }
};
const validateManifestSources = (value: unknown, registry: URL): void => {
  const manifest = record(value);
  validateDependencyMaps(manifest, registry);
  validateOverrides(manifest.overrides, registry);
  const pnpm = record(manifest.pnpm);
  validateOverrides(pnpm.overrides, registry);
  if (pnpm.patchedDependencies !== undefined)
    throw limit("Local dependency patches are outside this execution profile.");
};
const validateNpmLockSources = (value: Record<string, unknown>, registry: URL): void => {
  const packageSources = (entry: Record<string, unknown>) => {
    if (entry.link === true) throw limit("Local package links are outside this execution profile.");
    if (entry.resolved !== undefined) validateRegistryUrl(entry.resolved, registry);
    if (entry.version !== undefined) validateSpecification(entry.version, registry);
    validateDependencyMaps(entry, registry);
  };
  for (const packageEntry of Object.values(record(value.packages)))
    packageSources(record(packageEntry));
  // npm lockfile v2 also retains the older nested dependency-resolution map.
  const legacyDependencies = (dependencies: unknown): void => {
    for (const dependency of Object.values(record(dependencies))) {
      const entry = record(dependency);
      if (entry.resolved !== undefined) validateRegistryUrl(entry.resolved, registry);
      if (entry.version !== undefined) validateSpecification(entry.version, registry);
      legacyDependencies(entry.dependencies);
    }
  };
  legacyDependencies(value.dependencies);
};
const validatePnpmLockSources = (value: Record<string, unknown>, registry: URL): void => {
  for (const importer of Object.values(record(value.importers))) {
    const entry = record(importer);
    for (const field of dependencyFields)
      for (const dependency of Object.values(record(entry[field]))) {
        const reference = record(dependency);
        validateSpecification(reference.specifier, registry);
        validatePnpmReference(reference.version, registry);
      }
  }
  for (const [identity, packageEntry] of Object.entries(record(value.packages))) {
    validatePnpmReference(identity, registry);
    const entry = record(packageEntry);
    const resolution = record(entry.resolution);
    if (
      resolution.repo !== undefined ||
      resolution.directory !== undefined ||
      (resolution.type !== undefined && resolution.type !== "tarball")
    )
      throw limit("Git and local package resolutions are outside this execution profile.");
    if (resolution.tarball !== undefined) validateRegistryUrl(resolution.tarball, registry);
    validateDependencyMaps(entry, registry);
  }
  for (const [identity, snapshot] of Object.entries(record(value.snapshots))) {
    validatePnpmReference(identity, registry);
    const entry = record(snapshot);
    for (const field of dependencyFields)
      for (const reference of Object.values(record(entry[field])))
        validatePnpmReference(reference, registry);
  }
};
const validatePnpmReference = (value: unknown, registry: URL): void => {
  if (typeof value !== "string") throw limit("A pnpm dependency reference is invalid.");
  // Peer suffixes are lock references, not package URLs. Protocol references still select fetch sources.
  const protocol = /(?:^|@)([a-z][a-z0-9+.-]*:.*)/i.exec(value)?.[1];
  if (protocol) validateSpecification(protocol, registry);
};
const make = Effect.gen(function* () {
  const settings = yield* Settings;
  const containers = yield* Containers.ContainerController;
  const plan = Effect.fn("DependencyPreparation.plan")(function* (
    repositoryId: string,
    files: ReadonlyArray<Containers.WorkerFile>,
  ) {
    const configured = yield* configuredSettings(yield* settings.get(repositoryId));
    const registry = yield* Effect.try({
      try: () => new URL(configured.registry),
      catch: () => limit("The package registry URL is invalid."),
    });
    if (
      registry.protocol !== "https:" ||
      registry.username ||
      registry.password ||
      registry.hash ||
      registry.search
    )
      return yield* limit("The package registry must be an HTTPS URL without credentials.");
    for (const command of configured.commands)
      if (
        !["node", "npm", "pnpm"].includes(command[0]!) ||
        command.some((argument) => argument.includes("\0"))
      )
        return yield* limit(
          "Declared preparation commands must use bounded Node, npm or pnpm arguments.",
        );
    const packageFile = files.find((file) => file.path === "package.json" && file.kind === "file");
    const npmLock = files.find((file) => file.path === "package-lock.json" && file.kind === "file");
    const pnpmLock = files.find((file) => file.path === "pnpm-lock.yaml" && file.kind === "file");
    if (!packageFile || Boolean(npmLock) === Boolean(pnpmLock))
      return yield* limit(
        "Exactly one supported npm or pnpm lockfile and a root package manifest are required.",
      );
    const packageRaw = yield* Effect.try({
      try: () => JSON.parse(Buffer.from(packageFile.bytes).toString("utf8")) as unknown,
      catch: () => limit("The package manifest is invalid."),
    });
    const manifest = yield* Schema.decodeUnknownEffect(packageSchema)(packageRaw).pipe(
      Effect.mapError(() => limit("The package manifest has unsupported runtime settings.")),
    );
    const manager: PreparationPlan["manager"] = npmLock ? "npm" : "pnpm";
    if (
      manifest.packageManager &&
      !(
        manager === "pnpm"
          ? /^pnpm@11\.10\.0(?:\+sha(?:224|512)\.[a-f0-9]+)?$/
          : /^npm@11(?:\.[0-9]+){1,2}$/
      ).test(manifest.packageManager)
    )
      return yield* limit(
        "The declared package manager is outside the pinned preparation profile.",
      );
    const lock = npmLock ?? pnpmLock!;
    yield* Effect.try({
      try: () => {
        const value: unknown =
          manager === "npm"
            ? JSON.parse(Buffer.from(lock.bytes).toString("utf8"))
            : parseYaml(Buffer.from(lock.bytes).toString("utf8"), { maxAliasCount: 0 });
        if (value === null || typeof value !== "object" || Array.isArray(value))
          throw limit("The dependency lockfile is invalid.");
        const version = (value as Record<string, unknown>).lockfileVersion;
        if (manager === "npm" ? version !== 2 && version !== 3 : version !== "9.0" && version !== 9)
          throw limit("The dependency lockfile version is unsupported.");
        validateManifestSources(packageRaw, registry);
        if (manager === "npm") validateNpmLockSources(value as Record<string, unknown>, registry);
        else validatePnpmLockSources(value as Record<string, unknown>, registry);
      },
      catch: (cause) =>
        cause instanceof C.ReviewError
          ? cause
          : limit("The dependency lockfile is invalid or has unsupported package sources."),
    });
    return { manager, registry: registry.href, commands: configured.commands };
  });
  const prepare = Effect.fn("DependencyPreparation.prepare")(function* (
    workspace: Containers.Workspace,
    timeoutMs: number,
    signal: AbortSignal,
  ) {
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const handle = yield* containers.start({
          ...workspace.preparationProfile,
          timeoutMs: Math.min(300000, timeoutMs),
        });
        const result = yield* Effect.exit(restore(containers.wait(handle, signal)));
        yield* containers.stop(handle);
        if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
        return { ...result.value, stopped: true };
      }),
    );
  });
  return DependencyPreparation.of({ plan, prepare });
});
export const layer = Layer.effect(DependencyPreparation, make);
