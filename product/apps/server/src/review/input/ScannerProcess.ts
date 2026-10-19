import * as C from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import { Clock, Context, Deferred, Effect, Exit, Layer, Scope, Stream } from "effect";
import * as Reviews from "../ReviewStore.ts";
import * as Containers from "../worker/ContainerController.ts";
import { validateQualifiedDeclaration } from "./PreparationConfiguration.ts";
import type { QualifiedHostInstallation, QualifiedRuleBundle } from "./PreparationConfiguration.ts";

export interface InputChildSink {
  readonly retainUntil: (
    taskId: C.TaskId,
    stopped: Effect.Effect<void>,
  ) => Effect.Effect<void, C.ReviewError>;
}
export interface ScannerInvocation {
  readonly reviewId: C.ReviewId;
  readonly taskId: C.TaskId;
  readonly installation: QualifiedHostInstallation;
  readonly rules: QualifiedRuleBundle;
  readonly input: Uint8Array;
  readonly deadline: number;
}
export interface ScannerChild {
  readonly writeInput: (bytes: Uint8Array) => Effect.Effect<void, C.ReviewError>;
  readonly closeInput: () => Effect.Effect<void>;
  readonly stdout: Stream.Stream<Uint8Array, C.ReviewError>;
  readonly stderr: Stream.Stream<Uint8Array, C.ReviewError>;
  readonly terminate: () => Effect.Effect<void>;
  readonly kill: () => Effect.Effect<void>;
  readonly closed: Effect.Effect<{ readonly exitCode: number | null }, C.ReviewError>;
}
export interface PrivateScannerResult {
  readonly report: Uint8Array | null;
  readonly exitCode: number | null;
  readonly termination: C.SecretPreparationObservationV1["process"]["termination"];
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly truncated: boolean;
  readonly reason: C.PreparationReason | null;
}
export class ScannerProcessIO extends Context.Service<
  ScannerProcessIO,
  {
    readonly acquire: (
      invocation: ScannerInvocation,
    ) => Effect.Effect<ScannerChild, C.ReviewError, Scope.Scope>;
  }
>()("t3/review/input/ScannerProcessIO") {}
export class ScannerProcess extends Context.Service<
  ScannerProcess,
  {
    readonly run: (
      invocation: ScannerInvocation,
      signal: AbortSignal,
      inputOwned: InputChildSink,
    ) => Effect.Effect<PrivateScannerResult, C.ReviewError>;
  }
>()("t3/review/input/ScannerProcess") {}

const error = () =>
  new C.ReviewError({
    code: "SCANNER_UNAVAILABLE",
    message: "The private scanner process is unavailable.",
    field: null,
    retry: "none",
  });
const cancelled = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const stop = () => resume(Effect.void);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });
const make = Effect.gen(function* () {
  const io = yield* ScannerProcessIO;
  const capacity = yield* Containers.ExecutionCapacity;
  const reviews = yield* Reviews.ReviewStore;
  const run = Effect.fn("ScannerProcess.run")(function* (
    invocation: ScannerInvocation,
    signal: AbortSignal,
    inputOwned: InputChildSink,
  ) {
    const admittedAt = yield* Clock.currentTimeMillis;
    const deadline = Math.min(invocation.deadline, admittedAt + 2000);
    const stopped = yield* Deferred.make<void>();
    let closureAcknowledged = true;
    // Register before any acquisition or queue wait, including interruption during acquisition.
    yield* inputOwned
      .retainUntil(invocation.taskId, Deferred.await(stopped))
      .pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? Deferred.succeed(stopped, undefined) : Effect.void,
        ),
      );
    return yield* capacity
      .withJob(
        invocation.reviewId,
        Effect.scoped(
          Effect.gen(function* () {
            const task = (yield* reviews.listTasks(invocation.reviewId)).find(
              (task) => task.id === invocation.taskId && task.reviewId === invocation.reviewId,
            );
            if (!task) return yield* error();
            yield* validateQualifiedDeclaration({
              installation: invocation.installation,
              rules: invocation.rules,
            });
            if (invocation.input.byteLength > 65536) return yield* error();
            const now = yield* Clock.currentTimeMillis;
            if (signal.aborted || now >= deadline)
              return {
                report: null,
                exitCode: null,
                termination: "not-started" as const,
                stdoutBytes: 0,
                stderrBytes: 0,
                truncated: false,
                reason: signal.aborted ? ("cancelled" as const) : ("time-limit" as const),
              };
            const child = yield* Effect.acquireRelease(
              io.acquire({ ...invocation, deadline }).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    closureAcknowledged = false;
                  }),
                ),
              ),
              (child) =>
                Effect.gen(function* () {
                  if (closureAcknowledged) return;
                  yield* child.closeInput();
                  yield* child.terminate();
                  const first = yield* Effect.raceFirst(
                    child.closed.pipe(Effect.as(true)),
                    Effect.sleep(1000).pipe(Effect.as(false)),
                  );
                  if (!first) yield* child.kill();
                  yield* child.closed;
                  closureAcknowledged = true;
                }).pipe(Effect.catch(() => Effect.never)),
            );
            const closed = child.closed.pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  closureAcknowledged = true;
                }),
              ),
            );
            let stdoutBytes = 0,
              stderrBytes = 0;
            const stdout: Uint8Array[] = [],
              stderr: Uint8Array[] = [];
            const acquiredAt = yield* Clock.currentTimeMillis;
            let reason: C.PreparationReason | null = signal.aborted
              ? "cancelled"
              : acquiredAt >= deadline
                ? "time-limit"
                : null;
            let termination: PrivateScannerResult["termination"] = "closed";
            const overflow = yield* Deferred.make<void>();
            const consume = (
              stream: Stream.Stream<Uint8Array, C.ReviewError>,
              maximum: number,
              standard: boolean,
            ) =>
              Stream.runForEach(stream, (chunk) =>
                Effect.gen(function* () {
                  const before = standard ? stdoutBytes : stderrBytes;
                  const count = before + chunk.byteLength;
                  if (!Number.isSafeInteger(count)) {
                    reason = "output-limit";
                    yield* Deferred.succeed(overflow, undefined);
                    return;
                  }
                  if (standard) stdoutBytes = count;
                  else stderrBytes = count;
                  if (before < maximum)
                    (standard ? stdout : stderr).push(
                      chunk.slice(0, Math.max(0, maximum - before)),
                    );
                  if (count > maximum) {
                    reason = "output-limit";
                    yield* Deferred.succeed(overflow, undefined);
                  }
                }),
              );
            const stop = Effect.gen(function* () {
              yield* child.closeInput();
              yield* child.terminate();
              termination = "terminated";
              const acknowledged = yield* Effect.raceFirst(
                closed.pipe(Effect.as(true)),
                Effect.sleep(1000).pipe(Effect.as(false)),
              );
              if (!acknowledged) {
                yield* child.kill();
                termination = "killed";
              }
              return yield* closed;
            });
            const work = Effect.all(
              [
                Effect.suspend(() =>
                  reason === null
                    ? child.writeInput(invocation.input).pipe(Effect.andThen(child.closeInput()))
                    : Effect.fail(error()),
                ),
                consume(child.stdout, 262144, true),
                consume(child.stderr, 65536, false),
                closed,
              ],
              { concurrency: "unbounded" },
            ).pipe(Effect.map((parts) => parts[3]));
            const outcome = yield* Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const result = yield* restore(
                  Effect.raceFirst(
                    work.pipe(Effect.map((closed) => ({ kind: "closed" as const, closed }))),
                    Effect.raceFirst(
                      cancelled(signal).pipe(Effect.as("cancelled" as const)),
                      Effect.raceFirst(
                        Deferred.await(overflow).pipe(Effect.as("output-limit" as const)),
                        Effect.sleep(Math.max(0, deadline - acquiredAt)).pipe(
                          Effect.as("time-limit" as const),
                        ),
                      ),
                    ).pipe(Effect.map((reason) => ({ kind: "stopped" as const, reason }))),
                  ),
                ).pipe(
                  Effect.catch(() =>
                    Effect.succeed({ kind: "stopped" as const, reason: "invalid-report" as const }),
                  ),
                  Effect.onInterrupt(() => stop.pipe(Effect.ignore)),
                );
                if (result.kind === "closed") return { closed: result.closed, reason: null };
                const closed = yield* stop;
                return { closed, reason: result.reason };
              }),
            );
            reason = reason ?? outcome.reason;
            const late = (yield* Clock.currentTimeMillis) >= deadline;
            if (reason === null && (late || signal.aborted))
              reason = signal.aborted ? "cancelled" : "time-limit";
            return {
              report: reason === null ? Buffer.concat(stdout) : null,
              exitCode: outcome.closed.exitCode,
              termination,
              stdoutBytes,
              stderrBytes,
              truncated: stdoutBytes > 262144 || stderrBytes > 65536,
              reason,
            } satisfies PrivateScannerResult;
          }),
        ),
      )
      .pipe(
        Effect.ensuring(
          Effect.suspend(() =>
            closureAcknowledged ? Deferred.succeed(stopped, undefined) : Effect.void,
          ),
        ),
      );
  }, Effect.mapError(error));
  return ScannerProcess.of({ run });
});
export const layer = Layer.effect(ScannerProcess, make);

/** Source adapter only. Release qualification and physical compatibility are deliberately separate. */
const makeNodeIO = Effect.sync(() => {
  const acquire = Effect.fnUntraced(function* (invocation: ScannerInvocation) {
    const declaration = yield* validateQualifiedDeclaration({
      installation: invocation.installation,
      rules: invocation.rules,
    });
    const directory = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () => NodeFSP.mkdtemp("/private/tmp/review-secret-preparation-"),
        catch: error,
      }),
      (directory) => Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true })),
    );
    const readOwned = async (file: QualifiedHostInstallation["executable"]): Promise<Buffer> => {
      const handle = await NodeFSP.open(
        file.path,
        NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
      );
      try {
        const stat = await handle.stat({ bigint: true });
        if (
          !stat.isFile() ||
          (stat.mode & 0o222n) !== 0n ||
          stat.dev.toString() !== file.device ||
          stat.ino.toString() !== file.inode ||
          stat.size !== BigInt(file.sizeBytes)
        )
          throw error();
        const bytes = await handle.readFile();
        if (
          bytes.length !== file.sizeBytes ||
          NodeCrypto.createHash("sha256").update(bytes).digest("hex") !== file.sha256
        )
          throw error();
        return bytes;
      } finally {
        await handle.close();
      }
    };
    const paths = yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.chmod(directory, 0o700);
        const cwd = `${directory}/cwd`,
          home = `${directory}/home`,
          tmp = `${directory}/tmp`;
        for (const path of [cwd, home, tmp]) await NodeFSP.mkdir(path, { mode: 0o700 });
        const [executable, rules, ignore] = await Promise.all([
          readOwned(declaration.installation.executable),
          readOwned(declaration.rules.rules),
          readOwned(declaration.rules.emptyIgnore),
        ]);
        // Spawn immutable private copies of the acquired bytes, avoiding pathname substitution after checking.
        for (const [name, bytes, mode] of [
          ["executable", executable, 0o500],
          ["rules", rules, 0o400],
          ["ignore", ignore, 0o400],
        ] as const)
          await NodeFSP.writeFile(`${directory}/${name}`, bytes, { flag: "wx", mode });
        return {
          cwd,
          home,
          tmp,
          executable: `${directory}/executable`,
          rules: `${directory}/rules`,
          ignore: `${directory}/ignore`,
        };
      },
      catch: error,
    });
    if ((yield* Clock.currentTimeMillis) >= invocation.deadline) return yield* error();
    const child = yield* Effect.acquireRelease(
      Effect.try({
        try: () => {
          const process = NodeChildProcess.spawn(
            paths.executable,
            [
              "stdin",
              "--config",
              paths.rules,
              "--gitleaks-ignore-path",
              paths.ignore,
              "--ignore-gitleaks-allow",
              "--max-decode-depth=0",
              "--report-format=json",
              "--report-path=-",
              "--redact=0",
              "--exit-code=10",
              "--log-level=error",
              "--no-banner",
              "--no-color",
            ],
            {
              cwd: paths.cwd,
              env: {
                PATH: "/usr/bin:/bin",
                HOME: paths.home,
                TMPDIR: paths.tmp,
                LANG: "C",
                LC_ALL: "C",
              },
              shell: false,
              stdio: ["pipe", "pipe", "pipe"],
            },
          );
          const done = Promise.withResolvers<{ exitCode: number | null }>();
          let closed = false;
          process.once("close", (exitCode) => {
            closed = true;
            done.resolve({ exitCode });
          });
          process.once("error", () => {
            /* close acknowledges failure as well as normal termination */
          });
          process.stdin.on("error", () => {
            /* handled by the owned write callback */
          });
          const port: ScannerChild = {
            writeInput: (bytes) =>
              Effect.tryPromise({
                try: () =>
                  new Promise<void>((resolve, reject) =>
                    process.stdin.write(bytes, (err) => (err ? reject(error()) : resolve())),
                  ),
                catch: error,
              }),
            closeInput: () =>
              Effect.sync(() => {
                process.stdin.end();
              }),
            stdout: Stream.fromAsyncIterable(process.stdout, error),
            stderr: Stream.fromAsyncIterable(process.stderr, error),
            terminate: () =>
              Effect.sync(() => {
                if (!closed) process.kill("SIGTERM");
              }),
            kill: () =>
              Effect.sync(() => {
                if (!closed) process.kill("SIGKILL");
              }),
            closed: Effect.promise(() => done.promise),
          };
          return port;
        },
        catch: error,
      }),
      (port) =>
        Effect.gen(function* () {
          yield* port.closeInput();
          yield* port.terminate();
          const closed = yield* Effect.raceFirst(
            port.closed.pipe(Effect.as(true)),
            Effect.sleep(1000).pipe(Effect.as(false)),
          );
          if (!closed) yield* port.kill();
          yield* port.closed;
        }).pipe(Effect.ignore),
    );
    return child;
  });
  return ScannerProcessIO.of({ acquire });
});
export const nodeIOLayer = Layer.effect(ScannerProcessIO, makeNodeIO);
