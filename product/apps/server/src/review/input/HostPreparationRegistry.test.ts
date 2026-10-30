import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/hostProcess";
import { ByteSize, Effect, FileSystem, Option, Schema } from "effect";
import * as Execution from "../ReviewConfigurationStore.ts";
import * as Catalog from "./PreparationCatalog.ts";
import * as Configuration from "./PreparationConfiguration.ts";
import * as Registry from "./HostPreparationRegistry.ts";
import * as Rules from "./StandaloneSecretRules.ts";
import { preparationDigests } from "./SecretPreparationStore.ts";

const execution = Schema.decodeSync(Execution.ReviewExecutionConfigurationV2)({
  id: "registry-execution",
  runtime: null,
  preparation: { registry: "", commands: [] },
  scripts: false,
  schemaVersion: 2,
  secretPreparation: {
    mode: "trusted-static-host-v1",
    installationId: "gitleaks-8-30-1-darwin-arm64",
    rulesId: "source-review-secret-patterns-v1",
    modelInputPolicy: "closed-model-text-v1",
    trustAcknowledgement: {
      contractId: "trusted-host-secret-preparation-v1",
      contractDigest: Configuration.trustedHostPreparationContractDigest,
    },
  },
});
const decodeSelection = Schema.decodeUnknownSync(C.SecretPreparationSelectionV1);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const manifestFor = (directory: string) => ({
  schemaVersion: 1,
  catalogPairId: "gitleaks-8-30-1-darwin-arm64-source-review-v1",
  executablePath: `${directory}/scanner`,
  rulesPath: `${directory}/rules.toml`,
  emptyIgnorePath: `${directory}/ignore`,
});
const onHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provideService(HostProcess.HostProcessPlatform, "darwin"),
    Effect.provideService(HostProcess.HostProcessArchitecture, "arm64"),
  );
const fromManifest = (path: string) =>
  unavailable.pipe(
    Effect.provide(Registry.layer),
    Effect.provideService(HostProcess.HostProcessEnvironment, {
      T3CODE_REVIEW_PREPARATION_MANIFEST: path,
    }),
    onHost,
  );
// Failure gates must stop acquisition here. Missing later files must never be
// the reason a malformed manifest or changed handle appears to fail closed.
const manifestOnly = (fs: FileSystem.FileSystem, path: string): FileSystem.FileSystem => ({
  ...fs,
  readLink: (file) =>
    file === path
      ? fs.readLink(file)
      : Effect.die("Rejected manifest reached downstream file acquisition"),
  stat: (file) =>
    file === path ? fs.stat(file) : Effect.die("Rejected manifest reached downstream file stat"),
  open: (file, options) =>
    file === path
      ? fs.open(file, options)
      : Effect.die("Rejected manifest reached downstream file open"),
});
const unavailable = Effect.gen(function* () {
  const service = yield* Configuration.PreparationConfiguration;
  expect(yield* service.declarations()).toEqual([]);
  const result = yield* service.resolve(execution);
  expect(result).toEqual({
    kind: "closed-model-text-v1",
    selection: execution.secretPreparation,
    ...preparationDigests(execution),
    availability: { state: "unavailable", reason: "scanner-unavailable" },
  });
  expect(Object.isFrozen(result.selection)).toBe(true);
  const managed = {
    ...execution,
    secretPreparation: decodeSelection({
      mode: "managed-container-v1",
      diagnosticExecutionId: "unavailable-runtime",
      rulesId: "source-review-secret-patterns-v1",
      modelInputPolicy: "closed-model-text-v1",
    }),
  };
  expect((yield* service.resolve(managed)).availability).toEqual({
    state: "unavailable",
    reason: "managed-preparation-unavailable",
  });
});

it.effect("absent opt-in stays unavailable without filesystem reads or scanner services", () =>
  unavailable.pipe(
    Effect.provide(Registry.layer),
    Effect.provideService(HostProcess.HostProcessEnvironment, {}),
    Effect.provide(
      FileSystem.layerNoop({
        readLink: () => Effect.die("Absent opt-in must not access the filesystem"),
        stat: () => Effect.die("Absent opt-in must not access the filesystem"),
        open: () => Effect.die("Absent opt-in must not access the filesystem"),
      }),
    ),
  ),
);

// A manifest cannot create its own evidence, select an unknown pair, or add policy fields.
it.effect.each([
  { label: "invalid JSON", content: "{untrusted-private-input" },
  { label: "oversized manifest", content: " ".repeat(16385) },
  { label: "array manifest", content: "[]" },
  { label: "missing fields", content: '{"schemaVersion":1}' },
  {
    label: "unknown catalog pair",
    content: encodeJson({
      schemaVersion: 1,
      catalogPairId: "unknown-pair",
      executablePath: "/private/untrusted/scanner",
      rulesPath: "/private/untrusted/rules",
      emptyIgnorePath: "/private/untrusted/ignore",
    }),
  },
  {
    label: "unsupported schema",
    content: encodeJson({ ...manifestFor("/private/untrusted"), schemaVersion: 2 }),
  },
  {
    label: "unsafe path control character",
    content: encodeJson({
      ...manifestFor("/private/untrusted"),
      rulesPath: "/private/x\u0000y",
    }),
  },
  {
    label: "oversized path",
    content: encodeJson({
      ...manifestFor("/private/untrusted"),
      rulesPath: `/${"x".repeat(4096)}`,
    }),
  },
  {
    label: "excess qualification field",
    content: encodeJson({
      schemaVersion: 1,
      catalogPairId: Catalog.sourceReviewPreparationPair.pairId,
      executablePath: "/private/untrusted/scanner",
      rulesPath: "/private/untrusted/rules",
      emptyIgnorePath: "/private/untrusted/ignore",
      qualificationEvidenceId: "local-assertion-is-not-evidence",
    }),
  },
  {
    label: "relative executable",
    content: encodeJson({
      schemaVersion: 1,
      catalogPairId: Catalog.sourceReviewPreparationPair.pairId,
      executablePath: "scanner",
      rulesPath: "/private/untrusted/rules",
      emptyIgnorePath: "/private/untrusted/ignore",
    }),
  },
])("$label remains unavailable without exposing manifest input", ({ label, content }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const path = `${directory}/manifest.json`;
      yield* fs.writeFileString(path, content, { flag: "wx", mode: 0o400 });
      yield* fromManifest(path).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...manifestOnly(fs, path),
          ...(label === "oversized manifest"
            ? { open: () => Effect.die("Oversized manifest must not be opened") }
            : {}),
        }),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("invalid UTF-8 manifest bytes are refused before downstream file acquisition", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const path = `${directory}/manifest.json`;
      const bytes = Buffer.from(
        encodeJson({ ...manifestFor(directory), rulesPath: `${directory}/rules~.toml` }),
      );
      const marker = bytes.indexOf(0x7e);
      expect(marker).toBeGreaterThan(0);
      bytes[marker] = 0xff;
      yield* fs.writeFile(path, bytes, { flag: "wx", mode: 0o400 });
      yield* fromManifest(path).pipe(
        Effect.provideService(FileSystem.FileSystem, manifestOnly(fs, path)),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["writable", "symlink", "directory"] as const)(
  "%s manifest is rejected before opening it",
  (kind) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
        const target = `${directory}/target.json`;
        const path = `${directory}/manifest.json`;
        yield* fs.writeFileString(target, encodeJson(manifestFor(directory)), { mode: 0o400 });
        if (kind === "symlink") yield* fs.symlink(target, path);
        else if (kind === "directory") yield* fs.makeDirectory(path);
        else yield* fs.writeFileString(path, "{}", { mode: 0o600 });
        yield* fromManifest(path).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            open: () => Effect.die("Rejected manifest must not be opened"),
          }),
        );
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { label: "FIFO", change: { type: "FIFO" as const } },
  { label: "missing inode", change: { ino: Option.none<number>() } },
  { label: "unsafe inode", change: { ino: Option.some(Number.MAX_SAFE_INTEGER + 1) } },
  { label: "unsafe device", change: { dev: Number.MAX_SAFE_INTEGER + 1 } },
  { label: "negative device", change: { dev: -1 } },
])("$label metadata cannot reach a potentially blocking open", ({ change }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const path = `${directory}/manifest.json`;
      yield* fs.writeFileString(path, encodeJson(manifestFor(directory)), { mode: 0o400 });
      yield* fromManifest(path).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...manifestOnly(fs, path),
          stat: (file) => fs.stat(file).pipe(Effect.map((stat) => ({ ...stat, ...change }))),
          open: () => Effect.die("Unsafe metadata must not be opened"),
        }),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  "opened identity changed",
  "opened size changed",
  "opened permissions changed",
  "short read",
  "growth byte",
  "after identity changed",
  "after size changed",
] as const)("%s acquisition fails closed", (change) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const path = `${directory}/manifest.json`;
      const text = encodeJson(manifestFor(directory));
      yield* fs.writeFileString(path, text, { mode: 0o400 });
      yield* fromManifest(path).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...manifestOnly(fs, path),
          open: (filePath, options) =>
            filePath !== path
              ? Effect.die("Changed manifest reached downstream file open")
              : fs.open(filePath, options).pipe(
                  Effect.map((file) => {
                    let stats = 0;
                    let reads = 0;
                    return {
                      ...file,
                      stat: Effect.suspend(() => {
                        stats++;
                        return file.stat.pipe(
                          Effect.map((stat) => {
                            if (
                              change === "opened identity changed" ||
                              (change === "after identity changed" && stats > 1)
                            )
                              return { ...stat, ino: Option.some(0) };
                            if (
                              change === "opened size changed" ||
                              (change === "after size changed" && stats > 1)
                            )
                              return { ...stat, size: ByteSize.bytes(text.length + 1) };
                            if (change === "opened permissions changed")
                              return { ...stat, mode: 0o600 };
                            return stat;
                          }),
                        );
                      }),
                      read: (buffer) =>
                        Effect.suspend(() => {
                          reads++;
                          if (change.startsWith("opened "))
                            return Effect.die(
                              "Changed open identity must be rejected before reading",
                            );
                          if (change === "short read")
                            return reads === 1
                              ? Effect.succeed(0)
                              : Effect.die("Short read must stop the bounded read loop");
                          if (change === "growth byte" && reads > 1) return Effect.succeed(1);
                          return file.read(buffer);
                        }),
                    };
                  }),
                ),
        }),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  "rules hash",
  "rules size",
  "rules writable",
  "rules symlink",
  "ignore size",
  "binary hash",
  "binary size",
] as const)("mismatched %s cannot expose a declaration", (change) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ directory: "/private/tmp" });
      const selected = manifestFor(directory);
      const path = `${directory}/manifest.json`;
      const generated = yield* Configuration.serializeStandaloneRules(
        Rules.sourceReviewSecretPatterns.descriptors,
      );
      yield* fs.writeFileString(path, encodeJson(selected), { mode: 0o400 });
      const bytes = Buffer.from(generated.bytes);
      if (change === "rules hash") bytes[0] = 0;
      const rulesPath =
        change === "rules symlink" ? `${directory}/actual-rules` : selected.rulesPath;
      yield* fs.writeFile(rulesPath, change === "rules size" ? new Uint8Array() : bytes, {
        mode: change === "rules writable" ? 0o600 : 0o400,
      });
      if (change === "rules symlink") yield* fs.symlink(rulesPath, selected.rulesPath);
      yield* fs.writeFile(
        selected.emptyIgnorePath,
        new Uint8Array(change === "ignore size" ? 1 : 0),
        { mode: 0o400 },
      );
      yield* fs.writeFile(
        selected.executablePath,
        new Uint8Array(change === "binary hash" ? 21324882 : 0),
        { mode: 0o400 },
      );
      const target = change.startsWith("rules ")
        ? selected.rulesPath
        : change.startsWith("ignore ")
          ? selected.emptyIgnorePath
          : selected.executablePath;
      const order = [path, selected.rulesPath, selected.emptyIgnorePath, selected.executablePath];
      const allowed = new Set(order.slice(0, order.indexOf(target) + 1));
      yield* fromManifest(path).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readLink: (file) =>
            allowed.has(file)
              ? fs.readLink(file)
              : Effect.die("Mismatched file reached downstream acquisition"),
          stat: (file) =>
            allowed.has(file)
              ? fs.stat(file)
              : Effect.die("Mismatched file reached downstream stat"),
          open: (file, options) => {
            if (!allowed.has(file)) return Effect.die("Mismatched file reached downstream open");
            if (file === target && !change.endsWith("hash"))
              return Effect.die("Rejected file preflight must not reach open");
            return fs.open(file, options);
          },
        }),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { platform: "linux" as const, architecture: "arm64" as const },
  { platform: "darwin" as const, architecture: "x64" as const },
])(
  "unsupported $platform/$architecture host never reads a manifest",
  ({ platform, architecture }) =>
    unavailable.pipe(
      Effect.provide(Registry.layer),
      Effect.provideService(HostProcess.HostProcessEnvironment, {
        T3CODE_REVIEW_PREPARATION_MANIFEST: "/private/untrusted/manifest",
      }),
      Effect.provideService(HostProcess.HostProcessPlatform, platform),
      Effect.provideService(HostProcess.HostProcessArchitecture, architecture),
      Effect.provide(
        FileSystem.layerNoop({
          readLink: () => Effect.die("Unsupported host must not access the filesystem"),
          stat: () => Effect.die("Unsupported host must not access the filesystem"),
          open: () => Effect.die("Unsupported host must not access the filesystem"),
        }),
      ),
    ),
);

it.effect.each(["", "relative/manifest", "/private/control\u0000path", `/${"x".repeat(4096)}`])(
  "unsafe manifest location %s is refused before filesystem access",
  (path) =>
    fromManifest(path).pipe(
      Effect.provide(
        FileSystem.layerNoop({
          readLink: () => Effect.die("Unsafe manifest path must not access the filesystem"),
          stat: () => Effect.die("Unsafe manifest path must not access the filesystem"),
          open: () => Effect.die("Unsafe manifest path must not access the filesystem"),
        }),
      ),
    ),
);

it.effect("edited source descriptors cannot inherit the catalog's literal qualification pin", () =>
  Effect.gen(function* () {
    // Model a source-pack edit before startup. Only source data changes; the
    // actual catalog pins, loader, declaration validation and filesystem gate run.
    vi.resetModules();
    vi.doMock("./StandaloneSecretRules.ts", () => ({
      sourceReviewSecretPatterns: {
        ...Rules.sourceReviewSecretPatterns,
        descriptors: [
          { ...Rules.sourceReviewSecretPatterns.descriptors[0], contentRegex: "changed-source" },
        ],
      },
    }));
    const edited = yield* Effect.promise(() => import("./HostPreparationRegistry.ts"));
    yield* unavailable.pipe(
      Effect.provide(edited.layer),
      Effect.provideService(HostProcess.HostProcessEnvironment, {
        T3CODE_REVIEW_PREPARATION_MANIFEST: "/private/untrusted/manifest",
      }),
      onHost,
      Effect.provide(
        FileSystem.layerNoop({
          readLink: () => Effect.die("Source mismatch must not reach filesystem acquisition"),
        }),
      ),
    );
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        vi.doUnmock("./StandaloneSecretRules.ts");
        vi.resetModules();
      }),
    ),
  ),
);

const measuredDeclaration: Configuration.PreparationDeclaration = {
  installation: {
    id: "gitleaks-8-30-1-darwin-arm64",
    executable: {
      path: "/private/measured/scanner",
      device: "1",
      inode: "2",
      sha256: "ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f",
      sizeBytes: 21324882,
    },
    actualVersion: "8.30.1",
    platform: "darwin",
    architecture: "arm64",
    protocolId: "gitleaks-stdin-unredacted-v1",
    toolSourceRef: "https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1",
    qualificationEvidenceId: "gitleaks-8-30-1-darwin-arm64-source-v1-20261022",
  },
  rules: {
    id: "source-review-secret-patterns-v1",
    rules: {
      path: "/private/measured/rules",
      device: "1",
      inode: "3",
      sha256: "c40ce43eb446462874b0309bba9aa3114e8fbb89fe4f5f4422fbfa652d685e94",
      sizeBytes: 1407,
    },
    emptyIgnore: {
      path: "/private/measured/ignore",
      device: "1",
      inode: "4",
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      sizeBytes: 0,
    },
    descriptors: Rules.sourceReviewSecretPatterns.descriptors,
    declaredClasses: Rules.sourceReviewSecretPatterns.declaredClasses,
    omissions: Rules.sourceReviewSecretPatterns.omissions,
    qualificationEvidenceId: "gitleaks-8-30-1-darwin-arm64-source-v1-20261022",
  },
};

it.effect("only the exact proof pins qualify after closed descriptor validation", () =>
  Effect.gen(function* () {
    const checked = yield* Configuration.validateQualifiedDeclaration(measuredDeclaration);
    expect(Catalog.isSourceReviewQualifiedDeclaration(checked)).toBe(true);
    for (const changed of [
      ...[
        "id",
        "actualVersion",
        "platform",
        "architecture",
        "protocolId",
        "toolSourceRef",
        "qualificationEvidenceId",
      ].map((key) => ({
        ...checked,
        installation: { ...checked.installation, [key]: "unqualified" },
      })),
      ...["id", "qualificationEvidenceId"].map((key) => ({
        ...checked,
        rules: { ...checked.rules, [key]: "unqualified" },
      })),
      {
        ...checked,
        installation: {
          ...checked.installation,
          executable: { ...checked.installation.executable, sha256: "0".repeat(64) },
        },
      },
      {
        ...checked,
        installation: {
          ...checked.installation,
          executable: { ...checked.installation.executable, sizeBytes: 21324881 },
        },
      },
      {
        ...checked,
        rules: { ...checked.rules, rules: { ...checked.rules.rules, sha256: "0".repeat(64) } },
      },
      {
        ...checked,
        rules: { ...checked.rules, rules: { ...checked.rules.rules, sizeBytes: 1406 } },
      },
      {
        ...checked,
        rules: {
          ...checked.rules,
          emptyIgnore: { ...checked.rules.emptyIgnore, sha256: "0".repeat(64) },
        },
      },
      {
        ...checked,
        rules: { ...checked.rules, emptyIgnore: { ...checked.rules.emptyIgnore, sizeBytes: 1 } },
      },
    ])
      expect(Catalog.isSourceReviewQualifiedDeclaration(changed)).toBe(false);
    const edited = {
      ...checked,
      rules: {
        ...checked.rules,
        descriptors: [{ ...checked.rules.descriptors[0]!, contentRegex: "changed-source" }],
      },
    };
    expect((yield* Effect.result(Configuration.validateQualifiedDeclaration(edited)))._tag).toBe(
      "Failure",
    );
  }),
);
