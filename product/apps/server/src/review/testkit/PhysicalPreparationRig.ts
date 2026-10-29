/**
 * Explicit opt-in tests only; no downloads, installation registration, or activation.
 * Official archive: https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_darwin_arm64.tar.gz
 * Archive SHA256: b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5
 * Extracted binary SHA256: ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f
 * Trusted-host execution provides no network confinement or secure-erasure guarantee.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/hostProcess";
import * as NodeCrypto from "node:crypto";
import { ByteSize, Clock, Effect, FileSystem, Option, Path, Schema } from "effect";
import * as Configuration from "../input/PreparationConfiguration.ts";
import * as Scanner from "../input/ScannerProcess.ts";
import * as Preparation from "../input/SecretPreparation.ts";
import * as Rig from "./PreparationRig.ts";

interface RuleBundle {
  readonly descriptors: ReadonlyArray<Configuration.StandaloneRuleDescriptor>;
  readonly declaredClasses: ReadonlyArray<string>;
  readonly omissions: ReadonlyArray<string>;
}

export interface SessionFixture {
  readonly text: string;
  readonly expectedText: string | null;
  readonly exitCode: 0 | 10 | null;
  readonly reason?: C.PreparationReason;
}

const binaryDigest = "ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f";
const configurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const notSymlinkCause = Schema.is(Schema.Struct({ code: Schema.Literal("EINVAL") }));
const absentLookup = () => Effect.succeed({ state: "absent" as const });
const digest = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const origin = { kind: "requirement", requirementIndex: 0, field: "text" } as const;

export class QualificationError extends Schema.TaggedError<QualificationError>()(
  "QualificationError",
  {
    check: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Physical scanner qualification failed: ${this.check}.`;
  }
}

const ownedFile = Effect.fnUntraced(function* (path: string, expectedSize: number) {
  const fs = yield* FileSystem.FileSystem;
  const link = yield* Effect.result(fs.readLink(path));
  if (link._tag === "Success") return yield* new QualificationError({ check: "symlink refused" });
  if (link.failure.reason._tag !== "Unknown" || !notSymlinkCause(link.failure.reason.cause))
    return yield* new QualificationError({
      check: "symlink status unavailable",
      cause: link.failure,
    });
  // Static preflight rejects special files before open. The actual adapter owns
  // the atomic no-follow open and execution-time identity/hash checks.
  const before = yield* fs.stat(path);
  if (before.type !== "File" || (before.mode & 0o222) !== 0 || Option.isNone(before.ino))
    return yield* new QualificationError({ check: "readonly regular file with identity required" });
  if (ByteSize.toBigInt(before.size) !== BigInt(expectedSize))
    return yield* new QualificationError({ check: "expected file size required" });
  const beforeInode = before.ino.value;
  if (
    !Number.isSafeInteger(before.dev) ||
    before.dev < 0 ||
    !Number.isSafeInteger(beforeInode) ||
    beforeInode < 0
  )
    return yield* new QualificationError({ check: "exact nonnegative file identity required" });
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const file = yield* fs.open(path, { flag: "r" });
      const stat = yield* file.stat;
      if (stat.type !== "File" || (stat.mode & 0o222) !== 0 || Option.isNone(stat.ino))
        return yield* new QualificationError({
          check: "readonly regular file with identity required",
        });
      if (ByteSize.toBigInt(stat.size) !== BigInt(expectedSize))
        return yield* new QualificationError({ check: "expected file size required" });
      if (stat.dev !== before.dev || stat.ino.value !== beforeInode || stat.mode !== before.mode)
        return yield* new QualificationError({ check: "file identity changed before open" });
      const bytes = new Uint8Array(expectedSize);
      let offset = 0;
      while (offset < expectedSize) {
        const count = yield* file.read(bytes.subarray(offset));
        if (count === 0)
          return yield* new QualificationError({ check: "file shortened during read" });
        offset += count;
      }
      const extra = yield* file.read(new Uint8Array(1));
      const after = yield* file.stat;
      if (
        extra !== 0 ||
        after.type !== "File" ||
        after.mode !== stat.mode ||
        after.dev !== stat.dev ||
        Option.isNone(after.ino) ||
        after.ino.value !== stat.ino.value ||
        ByteSize.toBigInt(after.size) !== BigInt(expectedSize)
      )
        return yield* new QualificationError({ check: "file changed during read" });
      return {
        path,
        sha256: digest(bytes),
        device: stat.dev.toString(),
        inode: stat.ino.value.toString(),
        sizeBytes: bytes.length,
      };
    }),
  );
});

export const declaration = Effect.fnUntraced(function* (bundle: RuleBundle) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const platform = yield* HostProcess.HostProcessPlatform;
  const architecture = yield* HostProcess.HostProcessArchitecture;
  if (platform !== "darwin" || architecture !== "arm64")
    return yield* new QualificationError({ check: "darwin/arm64 host required" });
  const environment = yield* HostProcess.HostProcessEnvironment;
  if (environment.SECRET_PREPARATION_LIVE !== "1")
    return yield* new QualificationError({ check: "explicit physical test opt-in required" });
  const binary = environment.GITLEAKS_BINARY;
  if (!binary || !paths.isAbsolute(binary))
    return yield* new QualificationError({ check: "absolute GITLEAKS_BINARY required" });
  const executable = yield* ownedFile(binary, 21324882);
  if (executable.sha256 !== binaryDigest)
    return yield* new QualificationError({ check: "pinned extracted binary digest required" });
  const directory = yield* fs.makeTempDirectoryScoped({
    directory: "/private/tmp",
    prefix: "review-scanner-live-",
  });
  const generated = yield* Configuration.serializeStandaloneRules(bundle.descriptors);
  const rulesPath = paths.join(directory, "rules.toml");
  const ignorePath = paths.join(directory, "ignore");
  yield* fs.chmod(directory, 0o700);
  yield* fs.writeFile(rulesPath, generated.bytes, { flag: "wx", mode: 0o400 });
  yield* fs.writeFile(ignorePath, new Uint8Array(), { flag: "wx", mode: 0o400 });
  return yield* Configuration.validateQualifiedDeclaration({
    installation: {
      id: configurationId("synthetic-installation"),
      executable,
      actualVersion: "8.30.1",
      platform,
      architecture,
      protocolId: "gitleaks-stdin-unredacted-v1",
      toolSourceRef: "https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1",
      qualificationEvidenceId: configurationId("synthetic-physical-protocol-qualification"),
    },
    rules: {
      id: configurationId("synthetic-rules"),
      rules: yield* ownedFile(rulesPath, generated.bytes.length),
      emptyIgnore: yield* ownedFile(ignorePath, 0),
      descriptors: bundle.descriptors,
      declaredClasses: bundle.declaredClasses,
      omissions: bundle.omissions,
      qualificationEvidenceId: configurationId("synthetic-physical-protocol-qualification"),
    },
  });
}, Effect.provide(NodeServices.layer));

/** In-memory admission only; every scan uses the actual adapter, controller, and session. */
export const qualifySession = Effect.fnUntraced(function* (
  bundle: RuleBundle,
  fixture: SessionFixture,
) {
  const physical = yield* declaration(bundle);
  const actualIO = yield* Scanner.ScannerProcessIO.pipe(Effect.provide(Scanner.nodeIOLayer));
  const rig = Rig.directFixture({ requirement: fixture.text, lookup: absentLookup });
  yield* rig.use(({ job, task, session: unusedSession, preparationStore }) =>
    Effect.gen(function* () {
      yield* unusedSession.close();
      const session = yield* Effect.flatMap(Preparation.SecretPreparationFactory, (factory) =>
        factory.open(job, {
          ...Rig.qualified(Rig.execution),
          availability: { state: "qualified-host", ...physical },
        }),
      ).pipe(Effect.provide(Rig.sessionLayer(new Map(), actualIO, absentLookup)));
      const retained: Effect.Effect<void>[] = [];
      yield* Effect.gen(function* () {
        const material = yield* Preparation.materialFromString(job.id, origin, fixture.text);
        const deadline = (yield* Clock.currentTimeMillis) + 5000;
        const signal = yield* Effect.abortSignal;
        const handle = yield* session.prepare(
          material,
          {
            taskId: task.id,
            taskDeadline: deadline,
            jobDeadline: deadline,
            preparationDeadline: deadline,
          },
          signal,
          {
            retainUntil: (_task, stopped) =>
              Effect.sync(() => {
                retained.push(stopped);
              }),
          },
        );
        const { observation } = yield* preparationStore.get(job.id, handle.observationId);
        const process = observation.process;
        const diagnostic = `reasons=${handle.reasons.join(",")}; termination=${process.termination}; exit=${process.exitCode}; stdoutBytes=${process.stdoutBytes}`;
        expect(handle.state, diagnostic).toBe(fixture.reason ? "withheld" : "prepared");
        expect(handle.reasons, diagnostic).toEqual(fixture.reason ? [fixture.reason] : []);
        // A withheld handle has a readable closed view whose text is null.
        const view = yield* session.readView(handle);
        expect(view.text, diagnostic).toBe(fixture.expectedText);
        if (view.text !== null)
          expect(Buffer.byteLength(view.text)).toBe(Buffer.byteLength(fixture.text));
        expect(observation.process, diagnostic).toMatchObject({
          exitCode: fixture.exitCode,
          termination: fixture.exitCode === null ? "not-started" : "closed",
          stderrBytes: 0,
          truncated: false,
        });
        expect(retained).toHaveLength(fixture.exitCode === null ? 0 : 1);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Effect.all(retained, { concurrency: "unbounded" });
            yield* session.close();
          }),
        ),
      );
    }),
  );
});
