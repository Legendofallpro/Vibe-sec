import * as HostProcess from "@t3tools/shared/hostProcess";
import * as NodeCrypto from "node:crypto";
import { ByteSize, Effect, FileSystem, Layer, Option, Schema } from "effect";
import * as Catalog from "./PreparationCatalog.ts";
import * as Configuration from "./PreparationConfiguration.ts";
import { preparationDigests } from "./SecretPreparationStore.ts";

class RegistryUnavailable extends Schema.TaggedError<RegistryUnavailable>()(
  "RegistryUnavailable",
  {},
) {}
const refuse = () => new RegistryUnavailable({});
const pair = Catalog.sourceReviewPreparationPair;
const safePath = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  Schema.makeFilter(
    (value) =>
      value.startsWith("/") &&
      Buffer.byteLength(value) <= 4096 &&
      Buffer.from(value).toString("utf8") === value &&
      Array.from(value).every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 && (code < 127 || code > 159);
      }),
  ),
);
const manifest = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    catalogPairId: Schema.Literal(pair.pairId),
    executablePath: safePath,
    rulesPath: safePath,
    emptyIgnorePath: safePath,
  }),
);
const decodePath = Schema.decodeUnknownEffect(safePath);
const decodeManifest = Schema.decodeUnknownEffect(manifest, { onExcessProperty: "error" });
const notSymlinkCause = Schema.is(Schema.Struct({ code: Schema.Literal("EINVAL") }));
const hash = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const freeze = <A>(value: A): A => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
};

const acquire = Effect.fnUntraced(function* (
  path: string,
  maximum: number,
  exact?: { readonly size: number; readonly sha256: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const link = yield* Effect.result(fs.readLink(path));
  if (
    link._tag === "Success" ||
    link.failure.reason._tag !== "Unknown" ||
    !notSymlinkCause(link.failure.reason.cause)
  )
    return yield* refuse();
  // Static preflight rejects FIFOs and other special files before a potentially
  // blocking open. This is not atomic nofollow or protection from trusted-admin races.
  const before = yield* fs.stat(path);
  if (
    before.type !== "File" ||
    (before.mode & 0o222) !== 0 ||
    Option.isNone(before.ino) ||
    !Number.isSafeInteger(before.dev) ||
    before.dev < 0 ||
    !Number.isSafeInteger(before.ino.value) ||
    before.ino.value < 0 ||
    ByteSize.toBigInt(before.size) < 0n ||
    ByteSize.toBigInt(before.size) > BigInt(maximum) ||
    (exact !== undefined && ByteSize.toBigInt(before.size) !== BigInt(exact.size))
  )
    return yield* refuse();
  const beforeInode = before.ino.value;
  const size = Number(ByteSize.toBigInt(before.size));
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(path, { flag: "r" });
      const opened = yield* file.stat;
      if (
        opened.type !== "File" ||
        opened.mode !== before.mode ||
        opened.dev !== before.dev ||
        Option.isNone(opened.ino) ||
        opened.ino.value !== beforeInode ||
        ByteSize.toBigInt(opened.size) !== BigInt(size)
      )
        return yield* refuse();
      const bytes = new Uint8Array(size);
      let offset = 0;
      while (offset < size) {
        const count = yield* file.read(bytes.subarray(offset));
        if (count === 0) return yield* refuse();
        offset += count;
      }
      const extra = yield* file.read(new Uint8Array(1));
      const after = yield* file.stat;
      if (
        extra !== 0 ||
        after.type !== "File" ||
        after.mode !== opened.mode ||
        after.dev !== opened.dev ||
        Option.isNone(after.ino) ||
        after.ino.value !== beforeInode ||
        ByteSize.toBigInt(after.size) !== BigInt(size)
      )
        return yield* refuse();
      const sha256 = hash(bytes);
      if (exact !== undefined && sha256 !== exact.sha256) return yield* refuse();
      return {
        bytes,
        owned: {
          path,
          sha256,
          device: opened.dev.toString(),
          inode: beforeInode.toString(),
          sizeBytes: size,
        },
      };
    }),
  );
});

const load = Effect.fnUntraced(function* (path: string) {
  const platform = yield* HostProcess.HostProcessPlatform;
  const architecture = yield* HostProcess.HostProcessArchitecture;
  if (platform !== pair.platform || architecture !== pair.architecture) return yield* refuse();
  // Source edits cannot silently replace the physically measured serializer artifact.
  const generated = yield* Configuration.serializeStandaloneRules(pair.descriptors);
  if (generated.digest !== pair.rulesSha256 || generated.bytes.length !== pair.rulesSizeBytes)
    return yield* refuse();
  const acquiredManifest = yield* acquire(yield* decodePath(path), 16384);
  const rawManifest = Buffer.from(acquiredManifest.bytes);
  const manifestText = rawManifest.toString("utf8");
  // Replacement decoding could turn malformed bytes into a different valid path.
  if (!Buffer.from(manifestText).equals(rawManifest)) return yield* refuse();
  const selected = yield* decodeManifest(manifestText);
  const rules = yield* acquire(selected.rulesPath, pair.rulesSizeBytes, {
    size: pair.rulesSizeBytes,
    sha256: pair.rulesSha256,
  });
  const emptyIgnore = yield* acquire(selected.emptyIgnorePath, pair.emptyIgnoreSizeBytes, {
    size: pair.emptyIgnoreSizeBytes,
    sha256: pair.emptyIgnoreSha256,
  });
  const executable = yield* acquire(selected.executablePath, pair.binarySizeBytes, {
    size: pair.binarySizeBytes,
    sha256: pair.binarySha256,
  });
  const declaration = yield* Configuration.validateQualifiedDeclaration({
    installation: {
      id: pair.installationId,
      executable: executable.owned,
      actualVersion: pair.actualVersion,
      platform: pair.platform,
      architecture: pair.architecture,
      protocolId: pair.protocolId,
      toolSourceRef: pair.toolSourceRef,
      qualificationEvidenceId: pair.evidenceId,
    },
    rules: {
      id: pair.rulesId,
      rules: rules.owned,
      emptyIgnore: emptyIgnore.owned,
      descriptors: pair.descriptors,
      declaredClasses: pair.declaredClasses,
      omissions: pair.omissions,
      qualificationEvidenceId: pair.evidenceId,
    },
  });
  return freeze([declaration]);
});

const make = Effect.gen(function* () {
  // Read the injected host environment at startup, never during module import or resolve.
  const environment = yield* HostProcess.HostProcessEnvironment;
  const path = environment.T3CODE_REVIEW_PREPARATION_MANIFEST;
  const declarations: ReadonlyArray<Configuration.PreparationDeclaration> =
    path === undefined
      ? Object.freeze([])
      : yield* load(path).pipe(Effect.orElseSucceed(() => Object.freeze([])));
  const declaration = declarations[0];
  return Configuration.PreparationConfiguration.of({
    declarations: () => Effect.succeed(declarations),
    resolve: (execution) =>
      Effect.sync(() => {
        const selection = execution.secretPreparation;
        const matched =
          declaration !== undefined &&
          selection.mode === "trusted-static-host-v1" &&
          selection.installationId === declaration.installation.id &&
          selection.rulesId === declaration.rules.id &&
          selection.trustAcknowledgement.contractId ===
            Configuration.trustedHostPreparationDescriptor.contractId &&
          selection.trustAcknowledgement.contractDigest ===
            Configuration.trustedHostPreparationContractDigest;
        return freeze({
          kind: "closed-model-text-v1" as const,
          selection: structuredClone(selection),
          ...preparationDigests(execution),
          availability: matched
            ? { state: "qualified-host" as const, ...declaration }
            : {
                state: "unavailable" as const,
                reason:
                  selection.mode === "managed-container-v1"
                    ? ("managed-preparation-unavailable" as const)
                    : ("scanner-unavailable" as const),
              },
        });
      }),
  });
});

export const layer = Layer.effect(Configuration.PreparationConfiguration, make);
