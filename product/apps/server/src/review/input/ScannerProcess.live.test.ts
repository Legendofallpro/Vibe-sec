/**
 * Opt-in physical protocol qualification with synthetic markers only.
 * Set SECRET_PREPARATION_LIVE=1 and GITLEAKS_BINARY to an absolute, readonly binary path.
 * Official archive: https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_darwin_arm64.tar.gz
 * Archive SHA256: b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5
 * Extracted binary SHA256: ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f
 * This downloads nothing and registers no installation or production ruleset.
 * Trusted-host execution provides no network confinement or secure-erasure guarantee.
 */
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as C from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/hostProcess";
import * as NodeCrypto from "node:crypto";
import {
  ByteSize,
  Clock,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import * as Rig from "../testkit/PreparationRig.ts";
import * as Containers from "../worker/ContainerController.ts";
import * as Configuration from "./PreparationConfiguration.ts";
import * as Scanner from "./ScannerProcess.ts";
import * as Preparation from "./SecretPreparation.ts";

const live = it.live.skipIf(process.env.SECRET_PREPARATION_LIVE !== "1");
const binaryDigest = "ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f";
const configurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const notSymlinkCause = Schema.is(Schema.Struct({ code: Schema.Literal("EINVAL") }));
const absentLookup = () => Effect.succeed({ state: "absent" as const });
const digest = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const descriptors: ReadonlyArray<Configuration.StandaloneRuleDescriptor> = [
  {
    id: "fixture-rule",
    contentRegex: "secret=([A-Za-z0-9_-]{16,})",
    secretGroup: 1,
    keywords: ["secret"],
  },
  {
    id: "fixture-multiline",
    contentRegex: "(?s)BEGIN SYNTHETIC KEY\\n([A-Z0-9\\n]+)\\nEND SYNTHETIC KEY",
    secretGroup: 1,
    keywords: ["SYNTHETIC"],
  },
];

class QualificationError extends Schema.TaggedError<QualificationError>()("QualificationError", {
  check: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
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

const physicalDeclaration = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const platform = yield* HostProcess.HostProcessPlatform;
  const architecture = yield* HostProcess.HostProcessArchitecture;
  if (platform !== "darwin" || architecture !== "arm64")
    return yield* new QualificationError({ check: "darwin/arm64 host required" });
  const binary = (yield* HostProcess.HostProcessEnvironment).GITLEAKS_BINARY;
  if (!binary || !paths.isAbsolute(binary))
    return yield* new QualificationError({ check: "absolute GITLEAKS_BINARY required" });
  const executable = yield* ownedFile(binary, 21324882);
  if (executable.sha256 !== binaryDigest)
    return yield* new QualificationError({ check: "pinned extracted binary digest required" });
  const directory = yield* fs.makeTempDirectoryScoped({
    directory: "/private/tmp",
    prefix: "review-scanner-live-",
  });
  const generated = yield* Configuration.serializeStandaloneRules(descriptors);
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
      descriptors,
      declaredClasses: ["synthetic protocol markers only"],
      omissions: ["No production secret coverage qualification"],
      qualificationEvidenceId: configurationId("synthetic-physical-protocol-qualification"),
    },
  });
}).pipe(Effect.provide(NodeServices.layer));

const marker = "secret=QUALIFICATION_ONLY_123456";
const maskedMarker = "*".repeat(Buffer.byteLength(marker));
const multiline = "BEGIN SYNTHETIC KEY\nABCDEFGHIJKLMNOP\nQRSTUVWXYZ012345\nEND SYNTHETIC KEY\n";
const maximumUnit = "public text\n".repeat(5458) + " ".repeat(40);
const origin = { kind: "requirement", requirementIndex: 0, field: "text" } as const;

const qualifySession = Effect.fnUntraced(function* (fixture: {
  readonly text: string;
  readonly expectedText: string | null;
  readonly exitCode: 0 | 10 | null;
  readonly reason?: C.PreparationReason;
}) {
  const physical = yield* physicalDeclaration;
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
        expect(observation.process).toMatchObject({
          exitCode: fixture.exitCode,
          termination: fixture.exitCode === null ? "not-started" : "closed",
          stderrBytes: 0,
          truncated: false,
        });
        expect(retained).toHaveLength(fixture.exitCode === null ? 0 : 1);
        // A withheld handle has a readable closed view whose text is null.
        const view = yield* session.readView(handle);
        expect(view.text).toBe(fixture.expectedText);
        if (view.text !== null)
          expect(Buffer.byteLength(view.text)).toBe(Buffer.byteLength(fixture.text));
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

live("physical clean exit 0 and empty report are accepted by the real session", () =>
  qualifySession({
    text: "ordinary public text\n",
    expectedText: "ordinary public text\n",
    exitCode: 0,
  }),
);

live("physical finding exit 10 and unredacted report produce an exact masked view", () =>
  qualifySession({ text: `${marker}\n`, expectedText: `${maskedMarker}\n`, exitCode: 10 }),
);

live("physical repeated findings preserve Unicode and CRLF outside every exact match", () =>
  qualifySession({
    text: `日本語🙂 ${marker}\r\n${marker}\r\n`,
    expectedText: `日本語🙂 ${maskedMarker}\r\n${maskedMarker}\r\n`,
    exitCode: 10,
  }),
);

live("physical multiline matches preserve each original line boundary", () =>
  qualifySession({
    text: multiline,
    expectedText: `${"*".repeat(19)}\n${"*".repeat(16)}\n${"*".repeat(16)}\n${"*".repeat(17)}\n`,
    exitCode: 10,
  }),
);

live("physical BOM and unterminated final line retain their exact bytes", () =>
  qualifySession({ text: `\uFEFF${marker}`, expectedText: `\uFEFF${maskedMarker}`, exitCode: 10 }),
);

live("physical inline gitleaks allow cannot suppress a synthetic finding", () =>
  qualifySession({
    text: `${marker} // gitleaks:allow\n`,
    expectedText: `${maskedMarker} // gitleaks:allow\n`,
    exitCode: 10,
  }),
);

live("physical scanner leaves base64 text unchanged when decoding is disabled", () => {
  const encoded = Buffer.from(marker).toString("base64");
  return qualifySession({ text: encoded, expectedText: encoded, exitCode: 0 });
});

live("physical scanner accepts a valid 65536 byte unit", () =>
  qualifySession({ text: maximumUnit, expectedText: maximumUnit, exitCode: 0 }),
);

live("a 65537 byte unit is withheld before physical scanner acquisition", () =>
  qualifySession({
    text: maximumUnit + " ",
    expectedText: null,
    exitCode: null,
    reason: "unit-limit",
  }),
);

live("a line over 32768 bytes is withheld before physical scanner acquisition", () =>
  qualifySession({
    text: "x".repeat(32769),
    expectedText: null,
    exitCode: null,
    reason: "line-limit",
  }),
);

live("257 physical findings withhold the complete unit", () =>
  qualifySession({
    text: `${marker}\n`.repeat(257),
    expectedText: null,
    exitCode: 10,
    reason: "finding-limit",
  }),
);

live("NUL is rejected while constructing material before any scanner acquisition", () =>
  Effect.gen(function* () {
    yield* physicalDeclaration;
    const text = "synthetic public text\0";
    yield* Rig.directFixture({ requirement: text, lookup: absentLookup }).use(
      ({ job, session, preparationStore }) =>
        Effect.gen(function* () {
          yield* session.close();
          const result = yield* Effect.result(Preparation.materialFromString(job.id, origin, text));
          expect(result._tag).toBe("Failure");
          expect(yield* preparationStore.list(job.id)).toEqual([]);
        }),
    );
  }),
);

live("cancellation closes a real stdin child before owned capacity can be reused", () =>
  Effect.gen(function* () {
    const physical = yield* physicalDeclaration;
    const actualIO = yield* Scanner.ScannerProcessIO.pipe(Effect.provide(Scanner.nodeIOLayer));
    const acquired = yield* Deferred.make<void>();
    const returnChild = yield* Deferred.make<void>();
    const childClosed = yield* Deferred.make<void>();
    const retainedClosed = yield* Deferred.make<void>();
    const queued = yield* Deferred.make<void>();
    const capacityEntered = yield* Deferred.make<void>();
    // This test aborts the child independently while its owning test fiber stays alive.
    const control = new AbortController();
    const retained: Effect.Effect<void>[] = [];
    const heldIO: Scanner.ScannerProcessIO["Service"] = {
      acquire: (invocation) =>
        Effect.gen(function* () {
          const child = yield* actualIO.acquire(invocation);
          yield* Deferred.succeed(acquired, undefined);
          // The actual spawned child waits for stdin until the abort has been issued.
          yield* Deferred.await(returnChild);
          expect(control.signal.aborted).toBe(true);
          return {
            ...child,
            closed: child.closed.pipe(Effect.tap(() => Deferred.succeed(childClosed, undefined))),
          };
        }),
    };
    yield* Rig.directFixture({ requirement: marker, lookup: absentLookup }).use(
      ({ job, task, session }) =>
        Effect.gen(function* () {
          yield* session.close();
          yield* Effect.gen(function* () {
            const scanner = yield* Scanner.ScannerProcess;
            const capacity = yield* Containers.ExecutionCapacity;
            const running = yield* Effect.forkChild(
              scanner.run(
                {
                  ...physical,
                  reviewId: job.id,
                  taskId: task.id,
                  input: Buffer.from(marker),
                  deadline: (yield* Clock.currentTimeMillis) + 5000,
                },
                control.signal,
                {
                  retainUntil: (_task, stopped) =>
                    Effect.sync(() => {
                      retained.push(stopped);
                    }),
                },
              ),
            );
            const acquisition = yield* Effect.raceFirst(
              Deferred.await(acquired).pipe(Effect.as("acquired" as const)),
              Fiber.join(running).pipe(Effect.as("completed" as const)),
            );
            if (acquisition === "completed")
              return yield* new QualificationError({
                check: "controller completed before physical child acquisition",
              });
            expect(retained).toHaveLength(1);
            const closure = yield* Effect.forkChild(
              retained[0]!.pipe(
                Effect.andThen(
                  Effect.gen(function* () {
                    expect(yield* Deferred.isDone(childClosed)).toBe(true);
                    yield* Deferred.succeed(retainedClosed, undefined);
                  }),
                ),
              ),
            );
            const worker = yield* Effect.forkChild(
              Deferred.succeed(queued, undefined).pipe(
                Effect.andThen(
                  capacity.withJob(
                    job.id,
                    Effect.gen(function* () {
                      expect(yield* Deferred.isDone(childClosed)).toBe(true);
                      yield* Deferred.succeed(capacityEntered, undefined);
                    }),
                  ),
                ),
              ),
            );
            yield* Deferred.await(queued);
            expect(yield* Deferred.isDone(childClosed)).toBe(false);
            expect(yield* Deferred.isDone(retainedClosed)).toBe(false);
            expect(yield* Deferred.isDone(capacityEntered)).toBe(false);
            control.abort();
            yield* Deferred.succeed(returnChild, undefined);
            const result = yield* Fiber.join(running);
            expect(result.reason).toBe("cancelled");
            expect(result.report).toBeNull();
            expect(["terminated", "killed"]).toContain(result.termination);
            yield* Deferred.await(childClosed);
            yield* Fiber.join(closure);
            yield* Fiber.join(worker);
            expect(yield* Deferred.isDone(capacityEntered)).toBe(true);
          }).pipe(
            Effect.provide(
              Scanner.layer.pipe(
                Layer.provideMerge(Containers.capacityLayer),
                Layer.provide(Layer.succeed(Scanner.ScannerProcessIO, heldIO)),
              ),
            ),
            Effect.ensuring(
              Effect.sync(() => control.abort()).pipe(
                Effect.andThen(Deferred.succeed(returnChild, undefined)),
                Effect.andThen(Effect.suspend(() => Effect.all(retained).pipe(Effect.asVoid))),
              ),
            ),
          );
        }),
    );
  }),
);
