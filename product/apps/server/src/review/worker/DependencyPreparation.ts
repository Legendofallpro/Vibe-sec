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
const validateSources = (value: unknown, registry: URL): void => {
  if (typeof value === "string") {
    if (/^(?:git(?:\+|:)|github:|file:|link:|workspace:|ssh:|http:)/i.test(value))
      throw limit("Local, Git and insecure package sources are outside this execution profile.");
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      const source = new URL(value);
      if (
        source.hostname !== registry.hostname ||
        source.port !== registry.port ||
        source.username ||
        source.password ||
        source.protocol !== "https:" ||
        source.search
      )
        throw limit("A lockfile package source is outside the configured registry.");
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) validateSources(item, registry);
    return;
  }
  if (value !== null && typeof value === "object")
    for (const item of Object.values(value)) validateSources(item, registry);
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
        validateSources(value, registry);
        validateSources(packageRaw, registry);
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
