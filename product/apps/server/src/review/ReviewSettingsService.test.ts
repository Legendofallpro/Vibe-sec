import * as Result from "./worker/VitestResult.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { Effect, FileSystem, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Secrets from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { ProviderInstance } from "../provider/ProviderDriver.ts";
import * as Instances from "../provider/Services/ProviderInstanceRegistry.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Reviews from "./ReviewStore.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Credentials from "./CredentialStore.ts";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Capabilities from "./ReviewCapabilityService.ts";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import * as CapabilityKey from "./ReviewCapabilityKey.ts";
const decodeOwnerConnection = Schema.decodeUnknownEffect(Settings.TrustedReviewConnection);
const decodeT3Connection = Schema.decodeUnknownEffect(
  Configuration.T3ProviderConnectionConfiguration,
);
const decodeCapabilityRecord = Schema.decodeUnknownSync(C.CapabilityRecord);
const decodeTrustedConnection = Schema.decodeUnknownSync(Settings.TrustedReviewConnection);

const projectId = Schema.decodeUnknownSync(C.ProjectId)("project-one");
const principal = C.EnvironmentAuthenticatedPrincipal.of({
  sessionId: Schema.decodeUnknownSync(C.AuthSessionId)("settings-owner"),
  subject: "owner",
  method: "bearer-access-token",
  scopes: new Set(["access:write"]),
});
const capture = { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 } as const;
const direct: Settings.TrustedReviewConnection = {
  kind: "openai-responses",
  label: "Direct",
  endpoint: "https://api.openai.com/v1/responses",
};
const runtime = {
  imageId: `sha256:${"a".repeat(64)}`,
  dockerPath: "/fixture/private/docker",
  dockerHost: "unix:///fixture/private/docker.sock",
};
const makeFixture = Effect.fnUntraced(function* (platform: NodeJS.Platform = "darwin") {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => NodeFSP.mkdtemp("/private/tmp/task6a-settings-")),
    (path) => Effect.promise(() => NodeFSP.rm(path, { recursive: true, force: true })),
  );
  const projects = new Map<C.ProjectId, { path: string; active: boolean }>();
  const instanceId = C.ProviderInstanceId.make("claude-review");
  const executable = `${directory}/claude-fixture`;
  yield* Effect.promise(() =>
    NodeFSP.writeFile(executable, "owned executable fixture", { mode: 0o700 }),
  );
  const nativeConfigDir = `${directory}/private-config-canary`;
  const osHome = `${directory}/os-home-canary`;
  const nativeInstance: ProviderInstance = {
    instanceId,
    driverKind: C.ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    displayName: "Ordinary label",
    continuationIdentity: {
      driverKind: C.ProviderDriverKind.make("claudeAgent"),
      continuationKey: "private-continuation-canary",
    },
    get snapshot(): never {
      throw new Error("Review settings must not acquire provider status.");
    },
    get orchestrationAdapter(): never {
      throw new Error("Review settings must not run ordinary sessions.");
    },
    get textGeneration(): never {
      throw new Error("Review settings must not generate text.");
    },
  };
  const instances = new Map<C.ProviderInstanceId, ProviderInstance>([[instanceId, nativeInstance]]);
  const entries = new Map<string, string>();
  let credentialAcquisitions = 0;
  let failNewKey = false;
  const credentials = Credentials.layer.pipe(
    Layer.provide(
      Layer.succeed(Credentials.Keyring, {
        platform: "darwin",
        entry: (_service, account) => ({
          setPassword: async (value) => {
            if (failNewKey) throw new Error(value);
            entries.set(account, value);
          },
          getPassword: async () => entries.get(account),
          deleteCredential: async () => entries.delete(account),
        }),
      }),
    ),
  );
  const access = Layer.succeed(Settings.CredentialAccess, {
    get: () =>
      Effect.gen(function* () {
        credentialAcquisitions++;
        return yield* Credentials.CredentialStore.pipe(Effect.provide(credentials));
      }),
  });
  const configLayer = ServerConfig.layerTest("/fixture", directory);
  const authLayer = Auth.layer.pipe(
    Layer.provideMerge(Secrets.layer),
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(ServerEnvironment.identityLayer),
    Layer.provideMerge(configLayer),
  );
  const dependencies = Layer.mergeAll(Configuration.layer, Reviews.layer).pipe(
    Layer.provideMerge(authLayer),
  );
  const layer = Settings.layer.pipe(
    Layer.provideMerge(PreparationConfiguration.layer),
    Layer.provideMerge(Capabilities.layer),
    Layer.provideMerge(CapabilityStore.layer),
    Layer.provideMerge(Authority.layer),
    Layer.provideMerge(dependencies),
    Layer.provideMerge(access),
    Layer.provideMerge(
      ServerSettings.layerTest({
        providerInstances: {
          [instanceId]: {
            driver: "claudeAgent",
            enabled: true,
            config: {
              binaryPath: executable,
              homePath: nativeConfigDir,
              launchArgs: "--chrome private-ordinary-arg",
            },
          },
        },
      }),
    ),
    Layer.provideMerge(
      Layer.mock(Instances.ProviderInstanceRegistry)({
        getInstance: (id) => Effect.sync(() => instances.get(id)),
        listInstances: Effect.sync(() => [...instances.values()]),
      }),
    ),
    Layer.provideMerge(
      Layer.succeed(HostProcessEnvironment, {
        HOME: osHome,
        PATH: directory,
        CLAUDE_CONFIG_DIR: `${directory}/ambient-config-canary`,
      }),
    ),
    Layer.provideMerge(Layer.succeed(HostProcessPlatform, platform)),
    Layer.provideMerge(
      Layer.succeed(Settings.ActiveProjects, {
        get: (id) => Effect.succeed(projects.get(id) ?? null),
      }),
    ),
  );
  return {
    directory,
    projects,
    entries,
    layer,
    instanceId,
    nativeInstance,
    instances,
    executable,
    nativeConfigDir,
    osHome,
    credentialAcquisitions: () => credentialAcquisitions,
    failProvisioning: () => {
      failNewKey = true;
    },
  };
});
const fixture = makeFixture();

it.layer(NodeServices.layer)("review owner settings", (it) => {
  it.effect(
    "native contract saves an immutable unverified selected-host revision without credentials",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const command = {
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native review",
          };
          const result = yield* Effect.result(
            settings.saveConnection(command as unknown as Settings.TrustedReviewConnection),
          );
          expect(result._tag).toBe("Success");
          if (result._tag !== "Success") return;
          const saved = result.success;
          expect(saved.availability.status).toBe("limited");
          expect((yield* store.getConnection(saved.id))?.value).toMatchObject({
            nativeContract: "native-trusted-host-v1",
            executable: rig.executable,
            osHome: rig.osHome,
            configDir: rig.nativeConfigDir,
          });
          const revision = yield* settings.saveConnection(
            command as unknown as Settings.TrustedReviewConnection,
          );
          expect(revision.id).not.toBe(saved.id);
          // Status reads retained facts/declarations only, even after the owned fixture disappears.
          yield* Effect.promise(() => NodeFSP.unlink(rig.executable));
          const retainedStatus = yield* settings.status();
          expect(
            retainedStatus.connections.find((item) => item.id === saved.id)?.native,
          ).toMatchObject({
            credential: { mechanism: "native", status: "unknown" },
            compatibility: [],
            configuration: { code: "NATIVE_BINDING_SAVED" },
          });
          expect(rig.credentialAcquisitions()).toBe(0);
          expect(JSON.stringify([saved, retainedStatus])).not.toMatch(
            /private-config-canary|os-home-canary|private-continuation-canary|private-ordinary-arg|ambient-config-canary|executable/,
          );
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract binding ignores ordinary chat edits but refuses selected-host or executable drift",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const configuration = yield* Configuration.ReviewConfigurationStore;
          const serverSettings = yield* ServerSettings.ServerSettingsService;
          const command = decodeTrustedConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native",
          });
          const saved = yield* settings.saveConnection(command);
          const original = yield* settings.resolveNativeBinding(saved.id);
          expect(original.osHome).not.toBe(original.configDir);
          expect(original.providerBindingIdentity).toMatch(/^[a-f0-9]{64}$/);
          const ordinary = {
            driver: C.ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            environment: [],
            displayName: "Changed ordinary name",
            config: {
              binaryPath: rig.executable,
              homePath: rig.nativeConfigDir,
              launchArgs: "--ordinary-other-arg",
              customModels: [],
            },
          };
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: ordinary,
          });
          expect(yield* settings.resolveNativeBinding(saved.id)).toEqual(original);
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: {
              ...ordinary,
              config: { ...ordinary.config, homePath: `${rig.directory}/changed-private-config` },
            },
          });
          const changed = yield* Effect.flip(settings.resolveNativeBinding(saved.id));
          expect(changed.code).toBe("NATIVE_BINDING_UNAVAILABLE");
          expect(JSON.stringify(changed)).not.toContain("changed-private-config");
          yield* serverSettings.updateProviderInstance({
            operation: "upsert",
            instanceId: rig.instanceId,
            instance: ordinary,
          });
          yield* Effect.promise(() =>
            NodeFSP.writeFile(rig.executable, "changed owned executable fixture"),
          );
          expect((yield* Effect.flip(settings.resolveNativeBinding(saved.id))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          expect((yield* configuration.getConnection(saved.id))?.value).toEqual(original);
          const revised = yield* settings.saveConnection(command);
          const replacement = yield* settings.resolveNativeBinding(revised.id);
          expect(revised.id).not.toBe(saved.id);
          expect(replacement.executableDigest).not.toBe(original.executableDigest);
          yield* Effect.promise(() => NodeFSP.unlink(rig.executable));
          const status = yield* settings.status();
          expect(status.connections.find((value) => value.id === saved.id)?.native).toMatchObject({
            credential: { mechanism: "native", status: "unknown" },
            compatibility: [],
          });
          expect(rig.credentialAcquisitions()).toBe(0);
          expect(JSON.stringify([original, replacement])).not.toMatch(
            /private-continuation-canary|private-ordinary-arg|ordinary-other-arg|environment|launchArgs/,
          );
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract requires an enabled local Claude instance and refuses custom environment overrides",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const serverSettings = yield* ServerSettings.ServerSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const command = decodeTrustedConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native",
          });
          const base = {
            driver: C.ProviderDriverKind.make("claudeAgent"),
            enabled: true,
            config: { binaryPath: rig.executable, homePath: rig.nativeConfigDir },
          };
          const update = (instance: C.ProviderInstanceConfig) =>
            serverSettings.updateProviderInstance({
              operation: "upsert",
              instanceId: rig.instanceId,
              instance,
            });
          for (const instance of [
            { ...base, enabled: false },
            { ...base, driver: C.ProviderDriverKind.make("codex") },
            { ...base, driver: C.ProviderDriverKind.make("unknown-driver") },
            {
              ...base,
              environment: [
                { name: "HARMLESS_CUSTOM", value: "custom-value-canary", sensitive: false },
              ],
            },
            {
              ...base,
              environment: [
                { name: "ANTHROPIC_AUTH_TOKEN", value: "auth-value-canary", sensitive: true },
              ],
            },
          ]) {
            yield* update(instance);
            const rejected = yield* Effect.flip(settings.saveConnection(command));
            expect(rejected.code).toBe("NATIVE_BINDING_UNAVAILABLE");
            expect(JSON.stringify(rejected)).not.toMatch(/custom-value-canary|auth-value-canary/);
          }
          yield* update({ ...base, environment: [] });
          const disabled = Object.create(rig.nativeInstance) as ProviderInstance;
          Object.defineProperty(disabled, "enabled", { value: false });
          rig.instances.set(rig.instanceId, disabled);
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          const wrongDriver = Object.create(rig.nativeInstance) as ProviderInstance;
          Object.defineProperty(wrongDriver, "driverKind", {
            value: C.ProviderDriverKind.make("codex"),
          });
          rig.instances.set(rig.instanceId, wrongDriver);
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          rig.instances.delete(rig.instanceId);
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          rig.instances.set(rig.instanceId, rig.nativeInstance);
          expect(
            (yield* Effect.flip(
              settings.saveConnection({
                ...command,
                providerInstanceId: C.ProviderInstanceId.make("other-environment"),
              } as Settings.TrustedReviewConnection),
            )).code,
          ).toBe("NATIVE_BINDING_UNAVAILABLE");
          expect((yield* store.listConnections()).length).toBe(0);
          const saved = yield* settings.saveConnection(command);
          expect((yield* settings.resolveNativeBinding(saved.id)).providerInstanceId).toBe(
            rig.instanceId,
          );
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract registration requires owner scope and never accepts a secret or private command extension",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const command = decodeTrustedConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native",
          });
          for (const scopes of [["review:write"], ["access:read"], []] as const) {
            const limited = { ...principal, scopes: new Set<C.AuthEnvironmentScope>(scopes) };
            expect(
              (yield* Effect.flip(
                settings
                  .saveConnection(command)
                  .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, limited)),
              )).code,
            ).toBe("FORBIDDEN");
          }
          expect(
            (yield* Effect.flip(settings.saveConnection(command, "private-native-secret-canary")))
              .code,
          ).toBe("CREDENTIAL_UNAVAILABLE");
          for (const extra of [
            { endpoint: "private-endpoint-canary" },
            { executable: "/private/command-canary" },
            { environment: { SECRET: "private-env-canary" } },
            { nativeContract: "future" },
          ])
            expect(
              (yield* Effect.flip(
                settings.saveConnection({
                  ...command,
                  ...extra,
                } as Settings.TrustedReviewConnection),
              )).code,
            ).toBe("CONFIGURATION_INVALID");
          expect(yield* store.listConnections()).toEqual([]);
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "native contract is unavailable on an unsupported host platform without acquiring credentials",
    () =>
      Effect.gen(function* () {
        const rig = yield* makeFixture("linux");
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const command = decodeTrustedConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: rig.instanceId,
            expectedRuntimeVersion: "2.1.295",
            label: "Native",
          });
          expect((yield* Effect.flip(settings.saveConnection(command))).code).toBe(
            "NATIVE_BINDING_UNAVAILABLE",
          );
          expect(rig.credentialAcquisitions()).toBe(0);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("Messages credentials retain immutable revisions, retirement and public masking", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const store = yield* Configuration.ReviewConfigurationStore;
        const input = {
          kind: "anthropic-messages",
          label: "Messages",
          endpoint: "https://api.anthropic.com/v1/messages",
        };
        const ordinary = {
          ...principal,
          scopes: new Set<C.AuthEnvironmentScope>(["review:write"]),
        };
        expect(
          (yield* Effect.flip(
            settings
              .saveConnection(input as Settings.TrustedReviewConnection, "messages-canary")
              .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, ordinary)),
          )).code,
        ).toBe("FORBIDDEN");
        expect(rig.entries.size).toBe(0);
        const saved = yield* Effect.result(
          settings.saveConnection(input as Settings.TrustedReviewConnection, "messages-canary"),
        );
        expect(saved._tag).toBe("Success");
        if (saved._tag !== "Success") return;
        const original = saved.success;
        expect(original.kind).toBe("anthropic-messages");
        expect(original.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
        expect(JSON.stringify(original)).not.toMatch(/messages-canary|endpoint|api.anthropic/);
        const revised = yield* settings.putCredential(original.id, "revised-canary");
        expect(revised.id).not.toBe(original.id);
        expect(rig.entries.get(original.id)).toBe("messages-canary");
        expect(rig.entries.get(revised.id)).toBe("revised-canary");
        yield* settings.retireConnection(original.id);
        expect((yield* store.getConnection(original.id))?.retired).toBe(true);
        expect((yield* store.getConnection(original.id))?.value.kind).toBe("anthropic-messages");
        yield* settings.removeCredential(revised.id);
        expect(rig.entries.has(revised.id)).toBe(false);
        expect(rig.entries.get(original.id)).toBe("messages-canary");
        const unkeyed = yield* settings.saveConnection(input as Settings.TrustedReviewConnection);
        expect(unkeyed.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
        for (const endpoint of [
          "http://api.invalid/messages",
          "https://user:pass@api.invalid/messages",
          "https://api.invalid/responses",
          "https://api.invalid/messages?q=secret",
          "https://api.invalid/messages#part",
        ]) {
          expect(
            (yield* Effect.result(
              settings.saveConnection({ ...input, endpoint } as Settings.TrustedReviewConnection),
            ))._tag,
          ).toBe("Failure");
        }
        const retained = (yield* store.listConnections()).length;
        rig.failProvisioning();
        const failed = yield* Effect.flip(
          settings.putCredential(original.id, "failed-messages-secret"),
        );
        expect(failed.code).toBe("CREDENTIAL_UNAVAILABLE");
        expect((yield* store.listConnections()).length).toBe(retained);
        expect(rig.entries.get(original.id)).toBe("messages-canary");
        expect(JSON.stringify([failed, yield* settings.status()])).not.toContain(
          "failed-messages-secret",
        );
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect.each([
    { dialect: "openai-strict", endpoint: "https://api.example.invalid/v1/chat/completions" },
    {
      dialect: "deepseek-nonthinking-json-v1",
      endpoint: "https://api.deepseek.com/beta/chat/completions",
    },
    { dialect: "openrouter-strict-v1", endpoint: "https://openrouter.ai/api/v1/chat/completions" },
  ])(
    "$dialect Chat credentials retain immutable revisions, retirement and public masking",
    ({ dialect, endpoint }) =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const input = {
            kind: "chat-completions",
            dialect,
            ...(dialect === "openrouter-strict-v1"
              ? { routing: { selection: "only", providerSlug: "Provider/region-1" } }
              : {}),
            label: "Messages",
            endpoint,
          };
          const ordinary = {
            ...principal,
            scopes: new Set<C.AuthEnvironmentScope>(["review:write"]),
          };
          expect(
            (yield* Effect.flip(
              settings
                .saveConnection(input as Settings.TrustedReviewConnection, "messages-canary")
                .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, ordinary)),
            )).code,
          ).toBe("FORBIDDEN");
          expect(rig.entries.size).toBe(0);
          const saved = yield* Effect.result(
            settings.saveConnection(input as Settings.TrustedReviewConnection, "messages-canary"),
          );
          expect(saved._tag).toBe("Success");
          if (saved._tag !== "Success") return;
          const original = saved.success;
          expect(original.kind).toBe("chat-completions");
          expect(original.dialect).toBe(dialect);
          if (dialect === "openrouter-strict-v1")
            expect(original.routing).toEqual({
              selection: "only",
              providerSlug: "Provider/region-1",
            });
          expect((yield* store.getConnection(original.id))?.value).toMatchObject({
            dialect,
            endpoint,
          });
          expect(original.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
          expect(JSON.stringify(original)).not.toMatch(/messages-canary|endpoint|api.example/);
          const revised = yield* settings.putCredential(original.id, "revised-canary");
          expect(revised.id).not.toBe(original.id);
          expect(rig.entries.get(original.id)).toBe("messages-canary");
          expect(rig.entries.get(revised.id)).toBe("revised-canary");
          expect((yield* store.getConnection(revised.id))?.value).toMatchObject({
            dialect,
            endpoint,
          });
          if (dialect === "openrouter-strict-v1") {
            expect(revised.routing).toEqual(original.routing);
            expect((yield* store.getConnection(revised.id))?.value).toMatchObject({
              routing: original.routing,
            });
          }
          yield* settings.retireConnection(original.id);
          expect((yield* store.getConnection(original.id))?.retired).toBe(true);
          expect((yield* store.getConnection(original.id))?.value.kind).toBe("chat-completions");
          yield* settings.removeCredential(revised.id);
          expect(rig.entries.has(revised.id)).toBe(false);
          expect(rig.entries.get(original.id)).toBe("messages-canary");
          const unkeyed = yield* settings.saveConnection(input as Settings.TrustedReviewConnection);
          expect(unkeyed.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
          for (const endpoint of [
            "http://api.invalid/chat/completions",
            "https://user:pass@api.invalid/chat/completions",
            "https://api.invalid/responses",
            "https://api.invalid/chat/completions?q=secret",
            "https://api.invalid/chat/completions#part",
            ...(dialect === "deepseek-nonthinking-json-v1"
              ? [
                  "https://api.deepseek.com/chat/completions",
                  "https://API.DEEPSEEK.COM/beta/chat/completions",
                  "https://api.deepseek.com:443/beta/chat/completions",
                  "https://api.deepseek.com/beta/chat/completions/",
                ]
              : []),
          ]) {
            expect(
              (yield* Effect.result(
                settings.saveConnection({ ...input, endpoint } as Settings.TrustedReviewConnection),
              ))._tag,
            ).toBe("Failure");
          }
          const retained = (yield* store.listConnections()).length;
          rig.failProvisioning();
          const failed = yield* Effect.flip(
            settings.putCredential(original.id, "failed-messages-secret"),
          );
          expect(failed.code).toBe("CREDENTIAL_UNAVAILABLE");
          expect((yield* store.listConnections()).length).toBe(retained);
          expect(rig.entries.get(original.id)).toBe("messages-canary");
          expect(JSON.stringify([failed, yield* settings.status()])).not.toContain(
            "failed-messages-secret",
          );
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("legacy status retains capture facts while future source publication fails", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      const filesystem = yield* FileSystem.FileSystem;
      let sourceProbes = 0;
      const probe = Effect.sync(() => sourceProbes++).pipe(
        Effect.andThen(Effect.die("Legacy source paths must not be probed.")),
      );
      const root = "/fixture/private/legacy-project";
      rig.projects.set(projectId, { path: root, active: true });
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const store = yield* Configuration.ReviewConfigurationStore;
        const sql = yield* SqlClient.SqlClient;
        const config = yield* ServerConfig.ServerConfig;
        const originals = [
          { ...capture, retries: 1 },
          { ...capture, retries: 2 },
          { ...capture, settlingMs: 1 },
          { ...capture, maximumCoalescingMs: 1 },
        ].map((capture, index) => ({
          id: `legacy-${index}`,
          capture,
          body: JSON.stringify({
            id: `legacy-${index}`,
            projectId,
            version: 1,
            projectPath: root,
            root,
            untrackedPaths: ["requirements/legacy.json"],
            capture,
          }),
        }));
        for (const original of originals)
          yield* sql`INSERT INTO review_configuration_repositories (id, project_id, body) VALUES (${original.id}, ${projectId}, ${original.body})`;
        yield* store.initializeStorage({
          configuredPath: `${config.stateDir}/review-snapshots`,
          root: "/fixture/private/legacy-storage",
        });
        const status = yield* settings.status();
        expect(status.repositories).toHaveLength(originals.length);
        for (const original of originals) {
          const repository = status.repositories.find((value) => value.id === original.id);
          expect(repository?.capture).toEqual(original.capture);
          expect(repository?.availability).toMatchObject({
            status: "limited",
            code: "CAPTURE_SETTINGS_UNSUPPORTED",
          });
          expect(repository?.availability.message).toContain("Register a new repository");
          expect(repository?.availability.message).toContain("grant access explicitly");
        }
        expect(JSON.stringify(status)).not.toContain("/fixture/private");
        const sources = yield* settings.sources();
        for (const original of originals) {
          expect((yield* Effect.flip(sources.get(original.id))).code).toBe(
            "CAPTURE_SETTINGS_UNSUPPORTED",
          );
          expect(
            (yield* Effect.flip(settings.resolveRequirementSource(original.id, "legacy-api"))).code,
          ).toBe("CAPTURE_SETTINGS_UNSUPPORTED");
          expect(
            (yield* Effect.flip(
              settings.saveSource({
                repositoryId: original.id,
                sourceId: "legacy-api",
                expectedVersion: 0,
                path: "requirements/legacy.json",
              }),
            )).code,
          ).toBe("CAPTURE_SETTINGS_UNSUPPORTED");
          expect(
            (yield* sql<{
              body: string;
            }>`SELECT body FROM review_configuration_repositories WHERE id = ${original.id}`)[0]
              ?.body,
          ).toBe(original.body);
        }
        expect(yield* store.listSources()).toEqual([]);
        expect(sourceProbes).toBe(0);
        expect(rig.credentialAcquisitions()).toBe(0);
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(FileSystem.FileSystem, {
          ...filesystem,
          realPath: () => probe,
          stat: () => probe,
        }),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect(
    "owner registration rejects unsupported capture settings without saving producing facts",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        const root = `${rig.directory}/project`;
        yield* Effect.promise(() => NodeFSP.mkdir(`${root}/.git`, { recursive: true }));
        rig.projects.set(projectId, { path: root, active: true });
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          for (const unsupported of [
            { ...capture, retries: 1 },
            { ...capture, retries: 2 },
            { ...capture, settlingMs: 749 },
            { ...capture, maximumCoalescingMs: 4999 },
          ]) {
            const input: unknown = { projectId, untrackedPaths: [], capture: unsupported };
            const result = yield* Effect.result(
              settings.registerRepository(input as C.ReviewRepositoryRegistration),
            );
            expect(result._tag).toBe("Failure");
            if (result._tag === "Failure")
              expect(result.failure.code).toBe("CONFIGURATION_INVALID");
          }
          expect(yield* store.listRepositories()).toEqual([]);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "default source only configuration is explicit and status needs no optional runtime",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const id = yield* settings.saveExecution({});
          expect((yield* store.getExecution(id))?.value).toEqual({
            id,
            runtime: null,
            preparation: { registry: "https://registry.npmjs.org/", commands: [] },
            scripts: false,
          });
          const status = yield* settings.status();
          expect(status.execution[0]?.availability.code).toBe("EXECUTION_NOT_CONFIGURED");
          expect(status.storage.code).toBe("SOURCE_NOT_ACTIVATED");
          expect(rig.credentialAcquisitions()).toBe(0);
          expect(JSON.stringify(status)).not.toContain("sha256:");
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("status and acquisition never open credentials or require source activation", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const status = yield* settings.status();
        expect(status.storage.code).toBe("SOURCE_NOT_ACTIVATED");
        expect(rig.credentialAcquisitions()).toBe(0);
        const ordinary = {
          ...principal,
          scopes: new Set<C.AuthEnvironmentScope>(["review:write"]),
        };
        expect(
          (yield* Effect.flip(
            settings
              .status()
              .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, ordinary)),
          )).code,
        ).toBe("FORBIDDEN");
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect(
    "connection edits allocate identities, retirement retains old keys and public status masks roots",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const secret = "settings-key-canary";
          const first = yield* settings.saveConnection(direct, secret);
          const second = yield* settings.saveConnection(direct);
          expect(first.id).not.toBe(second.id);
          yield* settings.saveConnection({
            kind: "claude-native",
            label: "Native",
            executable: "/fixture/private/claude",
            home: "/fixture/private/HOME",
            runtimeVersion: "fixture-version",
            executableDigest: "b".repeat(64),
          });
          yield* settings.saveExecution({ runtime });
          yield* settings.retireConnection(first.id);
          const before = rig.credentialAcquisitions();
          const status = yield* settings.status();
          expect(status.connections.some((connection) => connection.id === first.id)).toBe(false);
          expect(
            status.connections.find((connection) => connection.id === second.id)?.availability.code,
          ).toBe("CREDENTIAL_NOT_CHECKED");
          expect(
            status.connections.find((connection) => connection.kind === "claude-native")
              ?.availability.code,
          ).toBe("NATIVE_POLICY_UNVERIFIED");
          expect(rig.entries.get(first.id)).toBe(secret);
          expect(rig.credentialAcquisitions()).toBe(before);
          expect((yield* store.getConnection(first.id))?.retired).toBe(true);
          expect(
            Schema.decodeUnknownSync(C.PublicReviewSettings, { onExcessProperty: "error" })(status),
          ).toEqual(status);
          expect(JSON.stringify(status)).not.toContain(secret);
          expect(JSON.stringify(status)).not.toContain("/fixture/private");
          const sql = yield* SqlClient.SqlClient;
          expect(
            JSON.stringify(yield* sql`SELECT body FROM review_configuration_connections`),
          ).not.toContain(secret);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "key revisions preserve original profile associations and explicit removal exposes the old limit",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const original = yield* settings.saveConnection(direct, "original-key");
          const executionId = yield* settings.saveExecution({ runtime });
          const route = {
            connectionId: original.id,
            model: "owner-model",
            options: {},
            fallback: null,
          };
          const saved = yield* settings.saveProfile(
            Schema.decodeUnknownSync(C.ReviewProfileEdit)({
              id: "credential-profile",
              expectedVersion: 0,
              executionId,
              routes: {
                discovery: route,
                investigation: route,
                challenge: route,
                reporting: route,
              },
              limits: {
                jobMs: 90000,
                taskMs: 90000,
                checkMs: 60000,
                preparationMs: 90000,
                modelRequests: 6,
                interventionsPerCandidate: 8,
              },
            }),
          );
          const revision = yield* settings.putCredential(original.id, "revised-key");
          expect(rig.entries.get(original.id)).toBe("original-key");
          expect(revision.id).not.toBe(original.id);
          expect(rig.entries.get(revision.id)).toBe("revised-key");
          expect((yield* store.getConnection(original.id))?.value.identity).toBe(original.id);
          expect((yield* store.getConnection(revision.id))?.value.identity).toBe(revision.id);
          expect(
            (yield* store.getProfile(saved.id, 1))?.value.profile.routes.discovery.connectionId,
          ).toBe(original.id);
          yield* settings.removeCredential(original.id);
          const credentials = yield* (yield* Settings.CredentialAccess).get();
          expect((yield* Effect.flip(credentials.resolve(original.id))).code).toBe(
            "CREDENTIAL_UNAVAILABLE",
          );
          expect(yield* credentials.resolve(revision.id)).toBe("revised-key");
          expect(JSON.stringify([revision, yield* settings.status()])).not.toContain("revised-key");
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "failed revision provisioning never overwrites the original key or stores the new secret",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const original = yield* settings.saveConnection(direct, "original-key");
          rig.failProvisioning();
          const secret = "failed-new-key-canary";
          const failure = yield* Effect.flip(settings.putCredential(original.id, secret));
          expect(failure.code).toBe("CREDENTIAL_UNAVAILABLE");
          expect(rig.entries.get(original.id)).toBe("original-key");
          expect(yield* store.listConnections()).toHaveLength(1);
          expect(JSON.stringify([failure, yield* settings.status()])).not.toContain(secret);
          const sql = yield* SqlClient.SqlClient;
          expect(
            JSON.stringify(yield* sql`SELECT body FROM review_configuration_connections`),
          ).not.toContain(secret);
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "malformed key revisions and native key provisioning fail before configuration writes",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const original = yield* settings.saveConnection(direct, "original-key");
          for (const invalid of [undefined, "", "key\nother", "x".repeat(16385)])
            expect(
              (yield* Effect.result(settings.putCredential(original.id, invalid as string)))._tag,
            ).toBe("Failure");
          expect(
            (yield* Effect.flip(
              settings.saveConnection(
                {
                  kind: "claude-native",
                  label: "Native",
                  executable: "/fixture/claude",
                  home: "/fixture/HOME",
                  runtimeVersion: "fixture-version",
                  executableDigest: "b".repeat(64),
                },
                "key",
              ),
            )).code,
          ).toBe("CREDENTIAL_UNAVAILABLE");
          expect(yield* store.listConnections()).toHaveLength(1);
          expect(rig.entries.get(original.id)).toBe("original-key");
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect("public availability masks private project metadata failures", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      const root = `${rig.directory}/project`;
      yield* Effect.promise(() => NodeFSP.mkdir(`${root}/.git`, { recursive: true }));
      rig.projects.set(projectId, { path: root, active: true });
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        yield* settings.registerRepository({ projectId, untrackedPaths: [], capture });
        const status = yield* Effect.gen(function* () {
          return yield* (yield* Settings.ReviewSettingsService).status();
        }).pipe(
          Effect.provide(Layer.fresh(Settings.layer)),
          Effect.provideService(Settings.ActiveProjects, {
            get: () =>
              Effect.fail(
                new C.ReviewError({
                  code: "METADATA_ERROR",
                  message: "Failed /private/metadata-canary",
                  field: null,
                  retry: "none",
                }),
              ),
          }),
        );
        expect(JSON.stringify(status)).not.toContain("/private/metadata-canary");
        expect(status.repositories[0]?.availability.code).toBe("PROJECT_UNAVAILABLE");
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect("saves exact model routing and freezes default preparation with the profile", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const store = yield* Configuration.ReviewConfigurationStore;
        const connection = yield* settings.saveConnection(direct);
        const executionId = yield* settings.saveExecution({ runtime });
        const route = {
          connectionId: connection.id,
          model: "exact-model@version",
          options: {},
          fallback: null,
        };
        const edit = Schema.decodeUnknownSync(C.ReviewProfileEdit)({
          id: "owner-profile",
          expectedVersion: 0,
          executionId,
          routes: { discovery: route, investigation: route, challenge: route, reporting: route },
          limits: {
            jobMs: 900000,
            taskMs: 300000,
            checkMs: 60000,
            preparationMs: 300000,
            modelRequests: 24,
            interventionsPerCandidate: 8,
          },
        });
        const saved = yield* settings.saveProfile(edit);
        expect(saved.routes.discovery.model).toBe("exact-model@version");
        expect(saved.version).toBe(1);
        expect((yield* store.getExecution(executionId))?.value.preparation).toEqual({
          registry: "https://registry.npmjs.org/",
          commands: [],
        });
        expect((yield* store.getExecution(executionId))?.value.scripts).toBe(false);
        yield* settings.saveExecution({
          runtime: { ...runtime, imageId: `sha256:${"c".repeat(64)}` },
          preparation: {
            registry: "https://packages.example/",
            commands: [["node", "prepare.mjs"]],
          },
        });
        expect((yield* store.getProfile(saved.id, 1))?.value.executionId).toBe(executionId);
        expect((yield* Effect.flip(settings.saveProfile(edit))).code).toBe(
          "CONFIGURATION_CONFLICT",
        );
        expect(
          (yield* Effect.flip(
            settings.saveProfile({
              ...edit,
              id: Schema.decodeUnknownSync(C.ProfileId)("missing-route"),
              routes: {
                ...edit.routes,
                challenge: {
                  ...route,
                  connectionId: Schema.decodeUnknownSync(C.ConnectionId)("missing"),
                },
              },
            }),
          )).code,
        ).toBe("CONFIGURATION_UNAVAILABLE");
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect("canonical registration retains the physical root after an alias is replaced", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      const first = `${rig.directory}/physical-one`;
      const second = `${rig.directory}/physical-two`;
      const alias = `${rig.directory}/project-alias`;
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(`${first}/.git`, { recursive: true });
        await NodeFSP.mkdir(`${second}/.git`, { recursive: true });
        await NodeFSP.symlink(first, alias);
      });
      rig.projects.set(projectId, { path: alias, active: true });
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const registered = yield* settings.registerRepository({
          projectId,
          untrackedPaths: ["requirements/api.json"],
          capture,
        });
        const sources = yield* settings.activateSources();
        expect((yield* sources.get(registered.id))?.root).toBe(first);
        yield* Effect.promise(async () => {
          await NodeFSP.unlink(alias);
          await NodeFSP.symlink(second, alias);
        });
        expect((yield* sources.get(registered.id))?.root).toBe(first);
        expect((yield* sources.get(registered.id))?.captureSettings).toMatchObject({
          registrationId: registered.id,
          registrationVersion: 1,
          capture,
        });
        expect(JSON.stringify(yield* settings.status())).not.toContain(rig.directory);
        rig.projects.set(projectId, { path: second, active: true });
        expect((yield* Effect.flip(sources.get(registered.id))).code).toBe(
          "PROJECT_REGISTRATION_CHANGED",
        );
        const replacement = yield* settings.registerRepository({
          projectId,
          untrackedPaths: [],
          capture,
        });
        expect(replacement.id).not.toBe(registered.id);
        const store = yield* Configuration.ReviewConfigurationStore;
        expect((yield* store.getRepository(registered.id))?.value.root).toBe(first);
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect("storage mismatch is visible and never relocates saved evidence", () =>
    Effect.gen(function* () {
      const rig = yield* fixture;
      yield* Effect.gen(function* () {
        const settings = yield* Settings.ReviewSettingsService;
        const config = yield* ServerConfig.ServerConfig;
        const initial = yield* settings.activateSources();
        const wrong = yield* Effect.gen(function* () {
          const changed = yield* Settings.ReviewSettingsService;
          expect((yield* changed.status()).storage.code).toBe("STORAGE_ROOT_MISMATCH");
          return yield* Effect.flip(changed.sources());
        }).pipe(
          Effect.provide(Layer.fresh(Settings.layer)),
          Effect.provideService(ServerConfig.ServerConfig, {
            ...config,
            stateDir: `${rig.directory}/changed-state`,
          }),
        );
        expect(wrong.code).toBe("STORAGE_ROOT_MISMATCH");
        expect((yield* settings.sources()).storageRoot).toBe(initial.storageRoot);
      }).pipe(
        Effect.provide(rig.layer),
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
      );
    }),
  );
  it.effect(
    "active registered requirement source selection advances without rewriting old versions",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        const root = `${rig.directory}/project`;
        yield* Effect.promise(() => NodeFSP.mkdir(`${root}/.git`, { recursive: true }));
        rig.projects.set(projectId, { path: root, active: true });
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const repository = yield* settings.registerRepository({
            projectId,
            untrackedPaths: [],
            capture,
          });
          yield* settings.saveSource({
            repositoryId: repository.id,
            sourceId: "api-v1",
            expectedVersion: 0,
            path: "requirements/old.json",
          });
          yield* settings.saveSource({
            repositoryId: repository.id,
            sourceId: "api-v1",
            expectedVersion: 1,
            path: "requirements/new.json",
          });
          expect(yield* settings.resolveRequirementSource(repository.id, "api-v1")).toEqual({
            path: "requirements/new.json",
            registrationVersion: 2,
          });
          yield* settings.retireSource(repository.id, "api-v1");
          expect(yield* settings.resolveRequirementSource(repository.id, "api-v1")).toBeNull();
          expect((yield* store.getSource(repository.id, "api-v1", 1))?.value.path).toBe(
            "requirements/old.json",
          );
          rig.projects.set(projectId, { path: root, active: false });
          expect(
            (yield* Effect.flip(
              settings.registerRepository({ projectId, untrackedPaths: [], capture }),
            )).code,
          ).toBe("PROJECT_UNAVAILABLE");
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
  it.effect(
    "retained connections preserve exact retired primary and fallback metadata only while referenced",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const store = yield* Configuration.ReviewConfigurationStore;
          const base = {
            kind: "chat-completions",
            dialect: "openrouter-strict-v1",
            endpoint: "https://openrouter.ai/api/v1/chat/completions",
            label: "retained-private-label-canary",
          } as const;
          const original = yield* settings.saveConnection(
            { ...base, routing: { selection: "only", providerSlug: "Original/region-1" } },
            "retained-key-canary",
          );
          const fallback = yield* settings.saveConnection({
            ...base,
            routing: { selection: "router-selected" },
          });
          const unrelated = yield* settings.saveConnection(direct);
          const active = yield* settings.saveConnection({
            ...base,
            routing: { selection: "only", providerSlug: "New/region-2" },
          });
          const executionId = yield* settings.saveExecution({});
          const route = {
            connectionId: original.id,
            model: "vendor/original",
            options: {},
            fallback: { connectionId: fallback.id, model: "vendor/fallback", options: {} },
          };
          const edit = {
            id: C.ProfileId.make("retained-profile"),
            expectedVersion: 0,
            executionId,
            routes: { discovery: route, investigation: route, challenge: route, reporting: route },
            limits: {
              jobMs: 90000,
              taskMs: 90000,
              checkMs: 60000,
              preparationMs: 90000,
              modelRequests: 6,
              interventionsPerCandidate: 8,
            },
          };
          yield* settings.saveProfile(edit);
          yield* settings.putCredential(original.id, "retained-revised-key-canary");
          for (const id of [original.id, fallback.id, unrelated.id])
            yield* settings.retireConnection(id);
          const acquisitions = rig.credentialAcquisitions();
          const status = yield* settings.status();
          expect(status).toMatchObject({
            retainedConnections: expect.arrayContaining([
              {
                id: original.id,
                kind: "chat-completions",
                dialect: "openrouter-strict-v1",
                routing: { selection: "only", providerSlug: "Original/region-1" },
              },
              {
                id: fallback.id,
                kind: "chat-completions",
                dialect: "openrouter-strict-v1",
                routing: { selection: "router-selected" },
              },
            ]),
          });
          expect(status.retainedConnections).toHaveLength(2);
          expect(
            status.connections.some(
              (connection) =>
                connection.id === original.id ||
                connection.id === fallback.id ||
                connection.id === unrelated.id,
            ),
          ).toBe(false);
          expect(JSON.stringify(status.retainedConnections)).not.toMatch(
            /label|endpoint|availability|native|retained-key-canary|retained-revised-key-canary|New\/region-2|openrouter.ai/,
          );
          expect(rig.credentialAcquisitions()).toBe(acquisitions);
          const successor = { ...route, connectionId: active.id, fallback: null };
          yield* settings.saveProfile({
            ...edit,
            expectedVersion: 1,
            routes: {
              discovery: successor,
              investigation: successor,
              challenge: successor,
              reporting: successor,
            },
          });
          expect((yield* settings.status()).retainedConnections).toEqual([]);
          expect((yield* store.getProfile(edit.id, 1))?.value.profile.routes.discovery).toEqual(
            route,
          );
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
});

it.layer(NodeServices.layer)("capability inspection saved revisions", (it) => {
  it.effect(
    "actual credential rotation and retirement invalidate every Chat dialect while retaining original evidence",
    () =>
      Effect.gen(function* () {
        const rig = yield* fixture;
        yield* Effect.gen(function* () {
          const settings = yield* Settings.ReviewSettingsService;
          const configuration = yield* Configuration.ReviewConfigurationStore;
          const store = yield* CapabilityStore.ReviewCapabilityStore;
          for (const selection of [
            {
              kind: "chat-completions",
              dialect: "openai-strict",
              endpoint: "https://private-strict.invalid/chat/completions",
              label: "Strict",
            },
            {
              kind: "chat-completions",
              dialect: "deepseek-nonthinking-json-v1",
              endpoint: "https://api.deepseek.com/beta/chat/completions",
              label: "DeepSeek",
            },
            {
              kind: "chat-completions",
              dialect: "openrouter-strict-v1",
              endpoint: "https://openrouter.ai/api/v1/chat/completions",
              routing: { selection: "only", providerSlug: "vendor/region" },
              label: "Router",
            },
          ] as const) {
            const original = yield* settings.saveConnection(
              selection,
              "original-private-key-canary",
            );
            const saved = (yield* configuration.getConnection(original.id))!.value;
            const key = yield* CapabilityKey.deriveKey(saved, "exact-model", "discovery");
            const row = decodeCapabilityRecord({
              id: `evidence-${original.id}`,
              key,
              recordedAt: "2026-10-18T00:00:00.000Z",
              source: "synthetic",
              outcome: "passed",
              advertised: CapabilityKey.declaration(saved).advertised,
              observed: CapabilityKey.declaration(saved).advertised,
              limitations: [],
              evidenceArtifactIds: [],
            });
            yield* store.appendEvidence(row);
            const before = rig.credentialAcquisitions();
            const inspection = yield* settings.capabilities(
              original.id,
              "exact-model",
              "discovery",
            );
            expect(inspection).toMatchObject({
              status: "unverified",
              observed: [],
              checkedAt: null,
              recordIds: [row.id],
            });
            expect(rig.credentialAcquisitions()).toBe(before);
            const revised = yield* settings.putCredential(
              original.id,
              "revised-private-key-canary",
            );
            const revisedBefore = rig.credentialAcquisitions();
            const successor = yield* settings.capabilities(revised.id, "exact-model", "discovery");
            expect(successor.keyDigest).not.toBe(inspection.keyDigest);
            expect(successor).toMatchObject({
              status: "unverified",
              observed: [],
              checkedAt: null,
              recordIds: [],
            });
            expect(
              (yield* settings.capabilities(original.id, "other-model", "discovery")).recordIds,
            ).toEqual([]);
            expect(
              (yield* settings.capabilities(original.id, "exact-model", "reporting")).recordIds,
            ).toEqual([]);
            yield* settings.retireConnection(original.id);
            expect(yield* settings.capabilities(original.id, "exact-model", "discovery")).toEqual(
              inspection,
            );
            expect(rig.credentialAcquisitions()).toBe(revisedBefore);
            expect(
              (yield* settings.status()).connections.some((value) => value.id === original.id),
            ).toBe(false);
            expect(JSON.stringify([inspection, successor])).not.toMatch(
              /private-key-canary|private-strict|endpointDigest|configurationIdentity/,
            );
          }
        }).pipe(
          Effect.provide(rig.layer),
          Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
        );
      }),
  );
});

it.effect("retained T3 settings project unavailable without enabling an owner save input", () =>
  Effect.gen(function* () {
    const rig = yield* fixture;
    yield* Effect.gen(function* () {
      const store = yield* Configuration.ReviewConfigurationStore;
      const settings = yield* Settings.ReviewSettingsService;
      const saved = yield* decodeT3Connection({
        id: "t3-review",
        identity: "t3-revision",
        label: "T3 provider",
        kind: "t3-provider",
        nativeContract: "native-trusted-host-v1",
        providerInstanceId: "opencode-work",
        bindingIdentity: "a".repeat(64),
        reviewProfileId: "profile-v1",
        bridgeVersion: "t3-review-bridge-v1",
      });
      yield* store.putConnection(saved);
      const publicSettings = yield* settings.status();
      expect(
        publicSettings.connections.find((connection) => connection.id === saved.id),
      ).toMatchObject({
        kind: "t3-provider",
        availability: { code: "T3_PROVIDER_UNAVAILABLE", status: "limited" },
      });
      expect(Result.canonicalJson(publicSettings)).not.toContain(saved.bindingIdentity);
      expect((yield* decodeOwnerConnection(saved).pipe(Effect.exit))._tag).toBe("Failure");
      expect(rig.credentialAcquisitions()).toBe(0);
    }).pipe(
      Effect.provide(rig.layer),
      Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
