import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema, Stream } from "effect";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as PreparationStore from "../input/SecretPreparationStore.ts";
import * as Preparation from "../input/SecretPreparation.ts";
import * as Guard from "../input/CredentialGuard.ts";
import * as Scanner from "../input/ScannerProcess.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Containers from "../worker/ContainerController.ts";
import * as Input from "../input/ModelInput.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Source from "../SourceAccess.ts";
import type { FrozenPreparationConfiguration } from "../input/PreparationConfiguration.ts";
const decodeConfigurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
export const execution = Schema.decodeUnknownSync(Configuration.ReviewExecutionConfigurationV2)({
  id: "task3-prepared-execution",
  runtime: null,
  preparation: { registry: "", commands: [] },
  scripts: false,
  schemaVersion: 2,
  secretPreparation: {
    mode: "trusted-static-host-v1",
    installationId: "synthetic-installation",
    rulesId: "synthetic-rules",
    modelInputPolicy: "closed-model-text-v1",
    trustAcknowledgement: {
      contractId: "trusted-host-secret-preparation-v1",
      contractDigest: "a".repeat(64),
    },
  },
});
export const qualified = (
  execution: Configuration.ReviewExecutionConfigurationV2,
): FrozenPreparationConfiguration => ({
  kind: "closed-model-text-v1",
  selection: execution.secretPreparation,
  ...PreparationStore.preparationDigests(execution),
  availability: {
    state: "qualified-host",
    installation: {
      id: decodeConfigurationId("synthetic-installation"),
      executable: {
        path: "/synthetic/scanner",
        sha256: "b".repeat(64),
        device: "1",
        inode: "2",
        sizeBytes: 1,
      },
      actualVersion: "synthetic-1",
      platform: "synthetic",
      architecture: "synthetic",
      protocolId: "gitleaks-stdin-unredacted-v1",
      toolSourceRef: "synthetic-only",
      qualificationEvidenceId: decodeConfigurationId("synthetic-qualification"),
    },
    rules: {
      id: decodeConfigurationId("synthetic-rules"),
      rules: {
        path: "/synthetic/rules",
        sha256: hash(
          'title = "Review standalone secret rules"\n\n[[rules]]\nid = "fixture-rule"\nregex = "secret=(.+)"\nsecretGroup = 1\nkeywords = ["secret"]\n',
        ),
        device: "1",
        inode: "3",
        sizeBytes: 132,
      },
      emptyIgnore: {
        path: "/synthetic/ignore",
        sha256: hash(""),
        device: "1",
        inode: "4",
        sizeBytes: 0,
      },
      descriptors: [
        { id: "fixture-rule", contentRegex: "secret=(.+)", secretGroup: 1, keywords: ["secret"] },
      ],
      declaredClasses: ["synthetic-only"],
      omissions: ["physical-qualification-unverified"],
      qualificationEvidenceId: decodeConfigurationId("synthetic-qualification"),
    },
  },
});

/** Synthetic external ports only. Real store, private guard, scanner controller and session. */
export const sessionLayer = (
  keys: ReadonlyMap<C.ConnectionId, string> = new Map(),
  suppliedIO?: Scanner.ScannerProcessIO["Service"],
) =>
  Preparation.layer.pipe(
    Layer.provide(Layer.mergeAll(Guard.layer, Scanner.layer)),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          Scanner.ScannerProcessIO,
          suppliedIO ?? {
            acquire: () =>
              Effect.succeed({
                writeInput: () => Effect.void,
                closeInput: () => Effect.void,
                stdout: Stream.make(Buffer.from("[]")),
                stderr: Stream.empty,
                terminate: () => Effect.void,
                kill: () => Effect.void,
                closed: Effect.succeed({ exitCode: 0 }),
              }),
          },
        ),
        Containers.capacityLayer,
        Layer.succeed(Settings.CredentialAccess, {
          get: () =>
            Effect.succeed({
              put: () => Effect.void,
              remove: () => Effect.void,
              resolve: (id) =>
                keys.has(id)
                  ? Effect.succeed(keys.get(id)!)
                  : Effect.fail(
                      new C.ReviewError({
                        code: "CREDENTIAL_UNAVAILABLE",
                        message: "Synthetic missing credential.",
                        field: null,
                        retry: "none",
                      }),
                    ),
              resolveExact: (id) =>
                Effect.succeed(
                  keys.has(id)
                    ? { state: "present" as const, value: keys.get(id)! }
                    : { state: "absent" as const },
                ),
            }),
        }),
      ),
    ),
    Layer.provideMerge(PreparationStore.layer),
    Layer.provideMerge(Configuration.layer),
  );

const unavailable = () =>
  Effect.fail(
    new C.ReviewError({
      code: "SYNTHETIC_UNAVAILABLE",
      message: "Synthetic unavailable operation.",
      field: null,
      retry: "none",
    }),
  );
/** Explicit legacy test session. It records no preparation or host qualification. */
export const legacySession: Preparation.SecretPreparation["Service"] = {
  mode: "legacy-unprepared",
  prepare: unavailable,
  readView: unavailable,
  summary: unavailable,
  registerSelected: unavailable,
  assertNoKnownValue: () => Effect.void,
  finalizeProviderBody: (_task, _id, body) =>
    Effect.succeed({
      body,
      serializedBody: JSON.stringify(body),
      bodyDigest: hash(JSON.stringify(body)),
      observationIds: [],
    }),
  close: () => Effect.void,
};
/** Fixtures explicitly provide legacy capability; production has no implicit fallback. */
export const legacyInputLayer = Layer.effect(
  Input.ModelInput,
  Effect.gen(function* () {
    const store = yield* Reviews.ReviewStore;
    const source = yield* Source.SourceAccess;
    const service = (task: C.RoleTask) =>
      Input.ModelInput.pipe(
        Effect.provide(
          Input.layer(task, {
            taskId: task.id,
            window: {
              taskId: task.id,
              taskDeadline: Number.MAX_SAFE_INTEGER,
              jobDeadline: Number.MAX_SAFE_INTEGER,
              preparationDeadline: Number.MAX_SAFE_INTEGER,
            },
            signal: new AbortController().signal,
            inputOwned: { retainUntil: () => Effect.void },
          }),
        ),
        Effect.provideService(Reviews.ReviewStore, store),
        Effect.provideService(Source.SourceAccess, source),
        Effect.provideService(Preparation.SecretPreparation, legacySession),
      );
    return Input.ModelInput.of({
      mode: "legacy-unprepared",
      retain: (_task, operation) => operation,
      registerSelected: (task, id, key) =>
        Effect.flatMap(service(task), (input) => input.registerSelected(task, id, key)),
      context: (task) => Effect.flatMap(service(task), (input) => input.context(task)),
      source: (task, id, path) =>
        Effect.flatMap(service(task), (input) => input.source(task, id, path)),
      search: (task, id, query) =>
        Effect.flatMap(service(task), (input) => input.search(task, id, query)),
      projectArtifact: (task, id) =>
        Effect.flatMap(service(task), (input) => input.projectArtifact(task, id)),
      projectResult: (_task, _kind, value) => Effect.succeed(value),
      assertSafeOutput: () => Effect.void,
      requireRequirements: (task, ids) =>
        Effect.flatMap(service(task), (input) => input.requireRequirements(task, ids)),
      finalizeProviderBody: (task, _selection, id, body, key) =>
        legacySession.finalizeProviderBody(task, id, body, key),
      preflight: (task) =>
        Effect.asVoid(Effect.flatMap(service(task), (input) => input.preflight(task))),
    });
  }),
);
/** No material reads are needed by resolver dispatch-only fixtures. */
export const legacyInput: Input.ModelInput["Service"] = {
  mode: "legacy-unprepared",
  retain: (_task, operation) => operation,
  registerSelected: unavailable,
  context: unavailable,
  source: unavailable,
  search: unavailable,
  projectArtifact: unavailable,
  projectResult: (_task, _kind, value) => Effect.succeed(value),
  assertSafeOutput: () => Effect.void,
  requireRequirements: () => Effect.void,
  finalizeProviderBody: (task, _selection, id, body, key) =>
    legacySession.finalizeProviderBody(task, id, body, key),
  preflight: () => Effect.void,
};
export const legacyFactoryLayer = Layer.succeed(Preparation.SecretPreparationFactory, {
  open: (_job, configuration) => Effect.succeed({ ...legacySession, mode: configuration.kind }),
});
