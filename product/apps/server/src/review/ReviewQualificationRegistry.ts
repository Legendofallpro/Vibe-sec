import * as HostProcess from "@t3tools/shared/hostProcess";
import * as C from "@t3tools/contracts";
import { ByteSize, Effect, FileSystem, Layer, Option, Schema } from "effect";
import * as ProviderReview from "../orchestration-v2/ProviderReview.ts";
import { isAuditedReviewRuntimeVersion } from "../orchestration-v2/Adapters/OpenCode2Review.ts";

class RegistryUnavailable extends Schema.TaggedError<RegistryUnavailable>()(
  "RegistryUnavailable",
  {},
) {}
const refuse = () => new RegistryUnavailable({});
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
const qualification = Schema.Struct({
  driver: C.ProviderDriverKind,
  runtimeVersion: C.T3ProviderRuntimeVersion,
  model: C.T3ProviderReviewModel,
  role: C.ReviewRole,
  profileId: C.ReviewConfigurationId,
  evidenceId: C.ReviewConfigurationId,
});
const manifest = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    qualifications: Schema.Array(qualification),
  }),
);
const decodePath = Schema.decodeUnknownEffect(safePath);
const decodeManifest = Schema.decodeUnknownEffect(manifest, { onExcessProperty: "error" });
const notSymlinkCause = Schema.is(Schema.Struct({ code: Schema.Literal("EINVAL") }));
const freeze = <A>(value: A): A => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
};

/** Read the manifest through one bounded regular-file handle. */
const acquire = Effect.fnUntraced(function* (path: string, maximum: number) {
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
    ByteSize.toBigInt(before.size) > BigInt(maximum)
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
      return bytes;
    }),
  );
});

const load = Effect.fnUntraced(function* (path: string) {
  const acquired = yield* acquire(yield* decodePath(path), 16384);
  const raw = Buffer.from(acquired);
  const text = raw.toString("utf8");
  // Replacement decoding could turn malformed bytes into a different valid manifest.
  if (!Buffer.from(text).equals(raw)) return yield* refuse();
  const selected = yield* decodeManifest(text);
  // A declaration cannot qualify a release the adapter would refuse at dispatch.
  if (
    !selected.qualifications.every((entry) =>
      isAuditedReviewRuntimeVersion(entry.driver, entry.runtimeVersion),
    )
  )
    return yield* refuse();
  return freeze(selected.qualifications);
});

const none: ReadonlyArray<ProviderReview.ReviewQualification> = Object.freeze([]);

const make = Effect.gen(function* () {
  // Read the injected host environment at startup, never during module import or dispatch.
  const environment = yield* HostProcess.HostProcessEnvironment;
  const path = environment.T3CODE_REVIEW_QUALIFICATION_MANIFEST;
  if (path === undefined) return none;
  return yield* load(path).pipe(
    Effect.tapError(() =>
      Effect.logWarning(
        "Review qualification manifest was rejected; no qualifications were loaded.",
      ),
    ),
    Effect.orElseSucceed(() => none),
  );
});

export const layer = Layer.effect(ProviderReview.ReviewQualifications, make);
