import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import { Context, Effect, Exit, Layer, Schema, Semaphore } from "effect";
import * as C from "@t3tools/contracts";
import * as Result from "./VitestResult.ts";
import type { PreparationPlan } from "./DependencyPreparation.ts";

export interface WorkerFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly mode: number;
  readonly kind: "file" | "symlink";
}
export interface CheckMaterial {
  readonly reviewId: C.ReviewId;
  readonly files: ReadonlyArray<WorkerFile>;
  readonly sourcePath: string;
  readonly signal?: AbortSignal;
  readonly deadline?: number;
}
export interface Workspace {
  readonly id: string;
  readonly preparationProfile: C.JsonObject;
  readonly checkProfile: C.JsonObject;
}
export type PhaseResult = Result.PhaseArtifact;
export class ContainerRuntime extends Context.Service<
  ContainerRuntime,
  {
    /** Immutable locally built image identity; the image itself must declare the pinned base. */
    readonly imageId: string;
    readonly dockerPath: string;
    readonly dockerHost: string;
  }
>()("t3/review/ContainerRuntime") {}

/** Compose this layer once and share it across every worker/controller in the application. */
export class ExecutionCapacity extends Context.Service<
  ExecutionCapacity,
  {
    readonly acquireContainer: (slots?: 1 | 2) => Effect.Effect<string>;
    readonly containerSlots: (lease: string) => Effect.Effect<number>;
    readonly bindContainer: (lease: string, handle: string) => Effect.Effect<void, C.ReviewError>;
    readonly ownsContainer: (handle: string) => Effect.Effect<boolean>;
    readonly releaseContainer: (lease: string) => Effect.Effect<void, C.ReviewError>;
    readonly withJob: <A, E, R>(
      reviewId: C.ReviewId,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
  }
>()("t3/review/ExecutionCapacity") {}
const failure = (code: string, message: string, retry: "none" | "uncertain" = "none") =>
  new C.ReviewError({ code, message, field: null, retry });
export const capacityLayer = Layer.effect(
  ExecutionCapacity,
  Effect.gen(function* () {
    const containers = yield* Semaphore.make(2);
    const leases = new Map<string, Set<string>>();
    const weights = new Map<string, number>();
    const jobs = new Map<string, Semaphore.Semaphore>();
    return ExecutionCapacity.of({
      acquireContainer: Effect.fnUntraced(function* (slots: 1 | 2 = 1) {
        yield* containers.take(slots);
        const lease = NodeCrypto.randomUUID();
        leases.set(lease, new Set());
        weights.set(lease, slots);
        return lease;
      }),
      containerSlots: (lease) => Effect.sync(() => weights.get(lease) ?? 0),
      bindContainer: (lease, handle) =>
        Effect.gen(function* () {
          const aliases = leases.get(lease);
          if (
            !aliases ||
            [...leases.entries()].some(([other, names]) => other !== lease && names.has(handle))
          )
            return yield* failure(
              "WORKER_LEASE",
              "The container cannot be bound to this execution lease.",
            );
          aliases.add(handle);
        }),
      ownsContainer: (handle) =>
        Effect.sync(() => [...leases.values()].some((aliases) => aliases.has(handle))),
      releaseContainer: Effect.fnUntraced(function* (lease) {
        if (!leases.delete(lease))
          return yield* failure("WORKER_LEASE", "Execution lease is not owned by this runtime.");
        const slots = weights.get(lease)!;
        weights.delete(lease);
        yield* containers.release(slots);
      }),
      withJob: (reviewId, effect) =>
        Effect.suspend(() => {
          let job = jobs.get(reviewId);
          if (!job) {
            job = Semaphore.makeUnsafe(1);
            jobs.set(reviewId, job);
          }
          return job.withPermit(effect);
        }),
    });
  }),
);

interface CapturedBytes {
  readonly data: Uint8Array;
  readonly bytes: number;
  readonly truncated: boolean;
}
export interface DockerCommandResult {
  readonly exitCode: number | null;
  readonly termination: "exited" | "timeout" | "cancelled";
  readonly stdout: CapturedBytes;
  readonly stderr: CapturedBytes;
}
export class DockerCommands extends Context.Service<
  DockerCommands,
  {
    readonly run: (
      args: ReadonlyArray<string>,
      input?: Uint8Array,
      timeoutMs?: number,
      signal?: AbortSignal,
    ) => Effect.Effect<DockerCommandResult, C.ReviewError>;
  }
>()("t3/review/DockerCommands") {}
const textOutput = (stream: CapturedBytes): Result.CapturedOutput => {
  // Drop a partial trailing UTF-8 sequence instead of expanding it beyond the byte bound.
  const decoder = new TextDecoder();
  return {
    text: decoder.decode(stream.data, { stream: stream.truncated }),
    bytes: stream.bytes,
    truncated: stream.truncated,
  };
};
const emptyBytes = (): CapturedBytes => ({ data: new Uint8Array(), bytes: 0, truncated: false });

const makeDockerCommands = Effect.gen(function* () {
  const runtime = yield* ContainerRuntime;
  if (!runtime.dockerPath.startsWith("/") || !runtime.dockerHost.startsWith("unix:///"))
    return yield* failure("WORKER_CONFIGURATION", "The local container endpoint is unsupported.");
  const configuration = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => NodeFSP.mkdtemp("/private/tmp/review-docker-config-"),
      catch: () => failure("WORKER_UNAVAILABLE", "Container configuration could not be created."),
    }),
    (directory) => Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true })),
  );
  const run = (
    args: ReadonlyArray<string>,
    input?: Uint8Array,
    timeoutMs = 15000,
    signal?: AbortSignal,
  ) =>
    Effect.callback<DockerCommandResult, C.ReviewError>((resume) => {
      const child = NodeChildProcess.spawn(
        runtime.dockerPath,
        ["--config", configuration, "--host", runtime.dockerHost, ...args],
        {
          env: { PATH: "/usr/local/bin:/usr/bin:/bin", LC_ALL: "C" },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      const closed = Promise.withResolvers<void>();
      let didClose = false;
      let termination: DockerCommandResult["termination"] = "exited";
      let stdout = emptyBytes();
      let stderr = emptyBytes();
      const append = (current: CapturedBytes, chunk: Buffer): CapturedBytes => ({
        data: Buffer.concat([
          current.data,
          chunk.subarray(0, Math.max(0, Result.STREAM_LIMIT - current.data.length)),
        ]),
        bytes: current.bytes + chunk.length,
        truncated: current.truncated || current.bytes + chunk.length > Result.STREAM_LIMIT,
      });
      child.stdout.on("data", (chunk: Buffer) => {
        stdout = append(stdout, chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = append(stderr, chunk);
      });
      child.stdin.on("error", () => {
        /* A stopped CLI can close stdin before all inert bytes arrive. */
      });
      let hardStop: ReturnType<typeof setTimeout> | undefined;
      const stopProcess = () => {
        if (didClose) return;
        child.kill("SIGTERM");
        hardStop ??= setTimeout(() => {
          if (!didClose) child.kill("SIGKILL");
        }, 1000);
      };
      const cancel = () => {
        termination = "cancelled";
        stopProcess();
      };
      const timer = setTimeout(() => {
        termination = "timeout";
        stopProcess();
      }, timeoutMs);
      signal?.addEventListener("abort", cancel, { once: true });
      child.on("error", () =>
        resume(
          Effect.fail(
            failure("WORKER_UNAVAILABLE", "The local container command could not start."),
          ),
        ),
      );
      child.on("close", (exitCode) => {
        didClose = true;
        clearTimeout(timer);
        clearTimeout(hardStop);
        signal?.removeEventListener("abort", cancel);
        closed.resolve();
        resume(Effect.succeed({ exitCode, termination, stdout, stderr }));
      });
      if (signal?.aborted) cancel();
      if (input) child.stdin.end(input);
      else child.stdin.end();
      // Only this captured child is signalled, and interruption waits for its close event.
      return Effect.promise(async () => {
        stopProcess();
        await closed.promise;
      });
    });
  return DockerCommands.of({ run });
});
export const nodeCommandsLayer = Layer.effect(DockerCommands, makeDockerCommands);

export class ContainerController extends Context.Service<
  ContainerController,
  {
    readonly provision: (
      files: ReadonlyArray<WorkerFile>,
      plan: PreparationPlan,
      check: CheckMaterial,
    ) => Effect.Effect<Workspace, C.ReviewError>;
    readonly start: (profile: C.JsonObject) => Effect.Effect<string, C.ReviewError>;
    readonly wait: (
      handle: string,
      signal: AbortSignal,
    ) => Effect.Effect<PhaseResult, C.ReviewError>;
    readonly stop: (handle: string) => Effect.Effect<void, C.ReviewError>;
    readonly discard: (workspaceId: string) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/ContainerController") {}
/** Backend-owned prepared HTTP operations. The caller holds an atomic two-slot lease. */
export class HttpTargetController extends Context.Service<
  HttpTargetController,
  {
    readonly start: (
      workspaceId: string,
      command: ReadonlyArray<string>,
      port: number,
      lease: string,
    ) => Effect.Effect<{ handle: string; endpoint: string }, C.ReviewError>;
    readonly reset: (
      handle: string,
      command: ReadonlyArray<string>,
    ) => Effect.Effect<string, C.ReviewError>;
    readonly request: (
      handle: string,
      request: {
        readonly url: string;
        readonly method: string;
        readonly headers: Readonly<Record<string, string>>;
      },
      signal: AbortSignal,
    ) => Effect.Effect<{ status: number; body: string }, C.ReviewError>;
    readonly stop: (handle: string) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/worker/ContainerController/HttpTargetController") {}
const cancellation = (
  signal: AbortSignal | undefined,
  deadline: number,
  activity = "waiting for execution capacity",
) =>
  Effect.callback<never, C.ReviewError>((resume) => {
    const cancel = () =>
      resume(
        Effect.fail(
          failure("WORKER_CANCELLED", `The managed check was cancelled while ${activity}.`),
        ),
      );
    const timer = setTimeout(
      () =>
        resume(
          Effect.fail(
            failure("WORKER_TIMEOUT", "The managed check reached its execution deadline."),
          ),
        ),
      Math.max(0, deadline - Date.now()),
    );
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    return Effect.sync(() => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    });
  });
const profileSchema = Schema.Struct({
  id: Schema.String,
  timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 300000 })),
});
const identitySchema = Schema.Struct({
  Id: Schema.String,
  Os: Schema.Literal("linux"),
  Architecture: Schema.Literals(["arm64", "amd64"]),
  Config: Schema.Struct({ Labels: Schema.Record(Schema.String, Schema.String) }),
});
const decodeImageIdentities = Schema.decodeUnknownEffect(Schema.Array(identitySchema));
const decodeInventoryEntry = Schema.decodeUnknownEffect(
  Schema.Struct({ ID: Schema.String, Names: Schema.String }),
);
const runtimeTools = Schema.Struct({
  nodeVersion: Schema.Literal("v24.13.1"),
  npmVersion: Schema.String,
  pnpmVersion: Schema.Literal("11.10.0"),
  vitestVersion: Schema.NullOr(Schema.Literal("4.0.18")),
  metadataGuard: Schema.NullOr(Result.MetadataGuard),
});
const preparationReport = Result.PreparationDetails;
const safeArchivePath = (path: string) =>
  path.length > 0 &&
  Buffer.byteLength(path) <= 255 &&
  !/[\\\0:]/.test(path) &&
  path
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const octal = (value: number, size: number) => `${value.toString(8).padStart(size - 1, "0")}\0`;
/** Inert ustar bytes avoid any host staging paths or tar subprocess. */
const archive = (files: ReadonlyArray<WorkerFile>): Uint8Array => {
  const entries: Buffer[] = [];
  for (const file of files) {
    if (!safeArchivePath(file.path))
      throw failure("EXECUTION_LIMIT", "A snapshot path is unsupported by the worker archive.");
    const parts = file.path.split("/");
    const name = parts.pop()!;
    const prefix = parts.join("/");
    if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155)
      throw failure("EXECUTION_LIMIT", "A snapshot path is too long for the worker archive.");
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write(octal(file.mode & 0o777, 8), 100);
    header.write(octal(1000, 8), 108);
    header.write(octal(1000, 8), 116);
    header.write(octal(file.kind === "file" ? file.bytes.length : 0, 12), 124);
    header.write(octal(0, 12), 136);
    header.fill(32, 148, 156);
    header.write(file.kind === "file" ? "0" : "2", 156);
    if (file.kind === "symlink") {
      if (file.bytes.length > 100)
        throw failure("EXECUTION_LIMIT", "A symbolic link is too long for the worker archive.");
      header.write(Buffer.from(file.bytes).toString("utf8"), 157, 100);
    }
    header.write("ustar\0", 257);
    header.write("00", 263);
    header.write(prefix, 345, 155);
    const checksum = header.reduce((sum, value) => sum + value, 0);
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
    entries.push(header);
    if (file.kind === "file") {
      entries.push(Buffer.from(file.bytes));
      entries.push(Buffer.alloc((512 - (file.bytes.length % 512)) % 512));
    }
  }
  entries.push(Buffer.alloc(1024));
  return Buffer.concat(entries);
};
const copiedFile = (stream: CapturedBytes): Result.CapturedOutput => {
  if (stream.truncated) return { text: "", bytes: stream.bytes, truncated: true };
  const data = Buffer.from(stream.data);
  // docker cp returns an archive. Never extract its paths onto the host.
  const size = Number.parseInt(
    data.subarray(124, 136).toString("ascii").replace(/\0/g, "").trim(),
    8,
  );
  if (
    data.length < 512 ||
    !["0", "\0"].includes(data.subarray(156, 157).toString()) ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    size > Result.STREAM_LIMIT ||
    data.length < 512 + size
  )
    throw failure("WORKER_RESULT", "The container result is not a bounded regular file.");
  return textOutput({ data: data.subarray(512, 512 + size), bytes: size, truncated: false });
};
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(() => failure("WORKER_RESULT", "The container returned invalid metadata.")),
  );
const parse = (value: string) =>
  Effect.try({
    try: () => JSON.parse(value) as unknown,
    catch: () => failure("WORKER_RESULT", "The container returned invalid JSON."),
  });

const make = Effect.gen(function* () {
  const docker = yield* DockerCommands;
  const capacity = yield* ExecutionCapacity;
  const runtime = yield* ContainerRuntime;
  const image = yield* decode(
    Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
    runtime.imageId,
  );
  const ensureActive = (scope: CheckMaterial | undefined) =>
    Effect.suspend(() => {
      if (scope?.signal?.aborted)
        return Effect.fail(
          failure("WORKER_CANCELLED", "The managed check was cancelled during provisioning."),
        );
      if (scope?.deadline !== undefined && Date.now() >= scope.deadline)
        return Effect.fail(
          failure("WORKER_TIMEOUT", "The managed check reached its provisioning deadline."),
        );
      return Effect.void;
    });
  const command = Effect.fnUntraced(function* (
    args: ReadonlyArray<string>,
    input?: Uint8Array,
    scope?: CheckMaterial,
  ) {
    yield* ensureActive(scope);
    const timeoutMs = Math.max(
      1,
      Math.min(15000, (scope?.deadline ?? Number.POSITIVE_INFINITY) - Date.now()),
    );
    const result = yield* docker.run(args, input, timeoutMs, scope?.signal);
    if (scope && result.termination !== "exited")
      return yield* failure(
        result.termination === "cancelled" ? "WORKER_CANCELLED" : "WORKER_TIMEOUT",
        "The managed provisioning operation did not complete within its budget.",
      );
    // A normal CLI close can race cancellation or the remaining deadline.
    yield* ensureActive(scope);
    if (
      result.termination !== "exited" ||
      result.exitCode !== 0 ||
      result.stdout.truncated ||
      result.stderr.truncated
    )
      return yield* failure("WORKER_UNAVAILABLE", "The local container operation failed.");
    return result;
  });
  type ImageIdentity = typeof identitySchema.Type;
  let initialized: { identity: ImageIdentity; dockerVersion: string } | null = null;
  const initialization = yield* Semaphore.make(1);
  const initialize = Effect.fnUntraced(function* (scope?: CheckMaterial) {
    yield* ensureActive(scope);
    const available = initialization.withPermit(
      Effect.gen(function* () {
        if (initialized) return initialized;
        // A fresh runtime cannot assume old containers are stopped or reclaim their leases.
        const orphans = yield* command(
          [
            "ps",
            "--all",
            "--no-trunc",
            "--format",
            "{{json .}}",
            "--filter",
            "label=t3.review.worker=true",
          ],
          undefined,
          scope,
        );
        for (const line of Buffer.from(orphans.stdout.data)
          .toString()
          .split("\n")
          .filter(Boolean)) {
          const existing = yield* decodeInventoryEntry(yield* parse(line)).pipe(
            Effect.mapError(() =>
              failure("WORKER_RESULT", "The owned container inventory is invalid."),
            ),
          );
          if (
            !(yield* capacity.ownsContainer(existing.ID)) &&
            !(yield* capacity.ownsContainer(existing.Names))
          )
            return yield* failure(
              "WORKER_ORPHANS",
              "Owned containers from another runtime need explicit recovery.",
              "uncertain",
            );
        }
        const inspected = yield* command(["image", "inspect", image], undefined, scope);
        const identities = yield* decodeImageIdentities(
          yield* parse(Buffer.from(inspected.stdout.data).toString()),
        ).pipe(
          Effect.mapError(() =>
            failure("WORKER_CONFIGURATION", "The managed image identity is invalid."),
          ),
        );
        const identity = identities[0];
        if (
          identities.length !== 1 ||
          !identity ||
          identity.Id !== image ||
          identity.Config.Labels["t3.review.base"] !== Result.BASE_IMAGE ||
          identity.Config.Labels["t3.review.vitest"] !== "4.0.18" ||
          identity.Config.Labels["t3.review.guard"] !== "landlock-pre-node-v1"
        )
          return yield* failure(
            "WORKER_CONFIGURATION",
            "The managed image does not match the pinned runtime.",
          );
        const version = yield* command(
          ["version", "--format", "{{.Server.Version}}"],
          undefined,
          scope,
        );
        const dockerVersion = Buffer.from(version.stdout.data).toString().trim();
        initialized = { identity, dockerVersion };
        return initialized;
      }),
    );
    return yield* scope
      ? Effect.raceFirst(
          available,
          cancellation(
            scope.signal,
            scope.deadline ?? Date.now() + 15000,
            "checking container availability",
          ),
        )
      : available;
  });
  interface OwnedWorkspace {
    id: string;
    sourceVolume: string;
    outputVolume: string;
    files: ReadonlyArray<WorkerFile>;
    plan: PreparationPlan;
    check: CheckMaterial;
    verified: boolean;
  }
  interface OwnedHandle {
    id: string;
    lease: string;
    workspace: OwnedWorkspace;
    phase: "preparation" | "check";
    timeoutMs: number;
    deadline: number;
    command: ReadonlyArray<string>;
    stopped: boolean;
  }
  const workspaces = new Map<string, OwnedWorkspace>();
  const profiles = new Map<string, { workspace: OwnedWorkspace; phase: "preparation" | "check" }>();
  const handles = new Map<string, OwnedHandle>();
  const copy = Effect.fnUntraced(function* (
    handle: string,
    files: ReadonlyArray<WorkerFile>,
    scope?: CheckMaterial,
  ) {
    const bytes = yield* Effect.try({
      try: () => archive(files),
      catch: (cause) =>
        cause instanceof C.ReviewError
          ? cause
          : failure("WORKER_COPY", "The snapshot could not be copied."),
    });
    yield* command(["cp", "--archive", "-", `${handle}:/job`], bytes, scope);
  });
  const read = Effect.fnUntraced(function* (handle: string, path: string) {
    const result = yield* docker.run(["cp", `${handle}:${path}`, "-"]);
    if (result.termination !== "exited" || result.exitCode !== 0) return null;
    return yield* Effect.try({
      try: () => copiedFile(result.stdout),
      catch: (cause) =>
        cause instanceof C.ReviewError
          ? cause
          : failure("WORKER_RESULT", "The result could not be read."),
    });
  });
  const provision = Effect.fn("ContainerController.provision")(function* (
    files: ReadonlyArray<WorkerFile>,
    plan: PreparationPlan,
    check: CheckMaterial,
  ) {
    yield* initialize(check);
    const id = NodeCrypto.randomUUID();
    const workspace: OwnedWorkspace = {
      id,
      sourceVolume: `review-source-${id}`,
      outputVolume: `review-output-${id}`,
      files,
      plan,
      check,
      verified: false,
    };
    // Useful acquisition remains interruptible; cleanup records exact names before each request.
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        workspaces.set(id, workspace);
        const attemptedVolumes: string[] = [];
        const created = yield* Effect.exit(
          restore(
            Effect.gen(function* () {
              for (const name of [workspace.sourceVolume, workspace.outputVolume]) {
                yield* ensureActive(check);
                attemptedVolumes.push(name);
                yield* command(
                  ["volume", "create", "--label", "t3.review.worker=true", name],
                  undefined,
                  check,
                );
              }
            }),
          ),
        );
        if (Exit.isFailure(created)) {
          for (const name of attemptedVolumes.toReversed()) {
            yield* command(["volume", "rm", name]).pipe(
              Effect.mapError(() =>
                failure(
                  "WORKER_RECONCILIATION",
                  "Provisioned storage cleanup could not be confirmed.",
                  "uncertain",
                ),
              ),
            );
          }
          workspaces.delete(id);
          return yield* Effect.failCause(created.cause);
        }
      }),
    );
    const preparationId = NodeCrypto.randomUUID();
    const checkId = NodeCrypto.randomUUID();
    profiles.set(preparationId, { workspace, phase: "preparation" });
    profiles.set(checkId, { workspace, phase: "check" });
    return {
      id,
      preparationProfile: { id: preparationId, timeoutMs: 300000 },
      checkProfile: { id: checkId, timeoutMs: 60000 },
    };
  });
  const halt = Effect.fnUntraced(function* (owned: OwnedHandle) {
    const state = yield* command(["inspect", "--format", "{{.State.Running}}", owned.id]);
    if (Buffer.from(state.stdout.data).toString().trim() === "true")
      yield* command(["kill", owned.id]);
    const confirmed = yield* command(["inspect", "--format", "{{.State.Running}}", owned.id]);
    if (Buffer.from(confirmed.stdout.data).toString().trim() !== "false")
      return yield* failure(
        "WORKER_STOP_FAILED",
        "Local container stop could not be confirmed.",
        "uncertain",
      );
  });
  const stop = Effect.fn("ContainerController.stop")(
    function* (id: string) {
      const owned = handles.get(id);
      if (!owned)
        return yield* failure(
          "WORKER_HANDLE",
          "The container handle is not owned by this runtime.",
        );
      if (owned.stopped) return;
      yield* halt(owned);
      yield* command(["rm", id]);
      owned.stopped = true;
      yield* capacity.releaseContainer(owned.lease);
    },
    Effect.uninterruptible,
    Effect.mapError(() =>
      failure(
        "WORKER_STOP_FAILED",
        "Local container stop could not be confirmed; its execution lease remains held.",
        "uncertain",
      ),
    ),
  );
  const start = Effect.fn("ContainerController.start")(function* (raw: C.JsonObject) {
    const profile = yield* decode(profileSchema, raw);
    const registered = profiles.get(profile.id);
    if (!registered)
      return yield* failure("WORKER_PROFILE", "The execution profile is not application-owned.");
    const { workspace, phase } = registered;
    if (phase === "check" && !workspace.verified)
      return yield* failure("WORKER_SETUP", "Captured source was not verified after preparation.");
    if (workspace.check.signal?.aborted)
      return yield* failure(
        "WORKER_CANCELLED",
        "The managed check was cancelled before container creation.",
      );
    const deadline = Math.min(
      workspace.check.deadline ?? Number.POSITIVE_INFINITY,
      Date.now() + Math.min(profile.timeoutMs, phase === "check" ? 60000 : 300000),
    );
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const lease = yield* restore(
          Effect.raceFirst(
            capacity.acquireContainer(),
            cancellation(workspace.check.signal, deadline),
          ),
        );
        if (workspace.check.signal?.aborted || Date.now() >= deadline) {
          yield* capacity.releaseContainer(lease);
          return yield* failure(
            workspace.check.signal?.aborted ? "WORKER_CANCELLED" : "WORKER_TIMEOUT",
            "The check stopped before container creation.",
          );
        }
        const id = `review-container-${NodeCrypto.randomUUID()}`;
        const args = ["node", "/opt/review/run.mjs", phase];
        const owned: OwnedHandle = {
          id,
          lease,
          workspace,
          phase,
          timeoutMs: Math.min(profile.timeoutMs, phase === "check" ? 60000 : 300000),
          deadline,
          command: args,
          stopped: false,
        };
        handles.set(id, owned);
        yield* capacity.bindContainer(lease, id);
        const createArgs = [
          "create",
          "--name",
          id,
          "--label",
          "t3.review.worker=true",
          "--read-only",
          "--user",
          "1000:1000",
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "--cpus",
          "2",
          "--memory",
          "2g",
          "--memory-swap",
          "2g",
          "--pids-limit",
          "128",
          "--network",
          phase === "check" ? "none" : "bridge",
          "--log-driver",
          "none",
          "--tmpfs",
          "/tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000",
          "--mount",
          `type=volume,source=${workspace.sourceVolume},target=/job${phase === "check" ? ",readonly" : ""}`,
          "--mount",
          `type=volume,source=${workspace.outputVolume},target=/output`,
          "--workdir",
          "/job",
          "--env",
          "HOME=/tmp",
          "--env",
          "TMPDIR=/tmp",
          "--env",
          "CI=true",
          "--env",
          `REVIEW_CHECK_PATH=${workspace.check.sourcePath}`,
          image,
          ...args,
        ];
        const created = yield* command(createArgs, undefined, {
          ...workspace.check,
          deadline,
        }).pipe(Effect.catch((cause) => stop(id).pipe(Effect.andThen(Effect.fail(cause)))));
        const captured = Buffer.from(created.stdout.data).toString().trim();
        if (!/^[a-f0-9]{64}$/.test(captured)) {
          yield* stop(id);
          return yield* failure(
            "WORKER_RESULT",
            "The container did not return a valid owned handle.",
          );
        }
        handles.delete(id);
        owned.id = captured;
        handles.set(captured, owned);
        yield* capacity.bindContainer(lease, captured);
        if (phase === "preparation") {
          const manifest = workspace.files.map((file) => ({
            path: file.path,
            kind: file.kind,
            mode: file.mode,
            digest: NodeCrypto.createHash("sha256").update(file.bytes).digest("hex"),
          }));
          const overlays = workspace.check.files.map((file) => ({
            path: file.path,
            kind: file.kind,
            mode: file.mode,
            digest: NodeCrypto.createHash("sha256").update(file.bytes).digest("hex"),
          }));
          const control: WorkerFile = {
            path: ".review-input.json",
            kind: "file",
            mode: 0o444,
            bytes: Buffer.from(JSON.stringify({ manifest, overlays, plan: workspace.plan })),
          };
          yield* copy(captured, [...workspace.files, control], {
            ...workspace.check,
            deadline,
          }).pipe(Effect.catch((cause) => stop(captured).pipe(Effect.andThen(Effect.fail(cause)))));
        }
        return captured;
      }),
    );
  });
  const wait = Effect.fn("ContainerController.wait")(function* (id: string, signal: AbortSignal) {
    const owned = handles.get(id);
    if (!owned || owned.stopped)
      return yield* failure("WORKER_HANDLE", "The active container is not owned by this runtime.");
    const execution: DockerCommandResult =
      signal.aborted || Date.now() >= owned.deadline
        ? {
            exitCode: null,
            termination: signal.aborted ? "cancelled" : "timeout",
            stdout: emptyBytes(),
            stderr: emptyBytes(),
          }
        : yield* docker.run(
            ["start", "--attach", id],
            undefined,
            Math.max(1, owned.deadline - Date.now()),
            signal,
          );
    // Confirm that preparation descendants cannot write before copying overlays.
    // The next read-only check container revalidates the final layout and digests.
    yield* halt(owned);
    const { identity, dockerVersion } = yield* initialize();
    let exitCode: number | null = null;
    let environment: Result.RuntimeEnvironment | null = null;
    let result: Result.CapturedOutput | null = null;
    let integrity: Result.CompletionProof | null = null;
    {
      const status = yield* command(["inspect", "--format", "{{.State.ExitCode}}", id]);
      exitCode = Number(Buffer.from(status.stdout.data).toString().trim());
      if (!Number.isSafeInteger(exitCode))
        return yield* failure("WORKER_RESULT", "The container exit code is invalid.");
      const toolFile = yield* read(id, "/output/private/environment.json");
      if (toolFile && !toolFile.truncated) {
        const tools = yield* decode(runtimeTools, yield* parse(toolFile.text));
        environment = {
          imageId: image,
          baseImage: Result.BASE_IMAGE,
          dockerVersion,
          platform: "linux",
          architecture: identity.Architecture,
          ...tools,
          preparationNetwork: "bridge",
          checkNetwork: "none",
        };
      }
      result = yield* read(
        id,
        owned.phase === "check"
          ? "/output/private/vitest.json"
          : "/output/private/preparation.json",
      );
      const completed = yield* read(id, "/output/private/completion.json");
      if (completed && !completed.truncated)
        integrity = yield* decode(Result.CompletionProof, yield* parse(completed.text));
      if (
        execution.termination === "exited" &&
        owned.phase === "preparation" &&
        exitCode === 0 &&
        result &&
        !result.truncated
      ) {
        const prepared = yield* decode(preparationReport, yield* parse(result.text));
        const snapshotDigest = Result.digest(
          Result.canonicalJson(
            owned.workspace.files.map((file) => ({
              path: file.path,
              kind: file.kind,
              mode: file.mode,
              digest: NodeCrypto.createHash("sha256").update(file.bytes).digest("hex"),
            })),
          ),
        );
        const overlaysDigest = Result.digest(
          Result.canonicalJson(
            owned.workspace.check.files.map((file) => ({
              path: file.path,
              kind: file.kind,
              mode: file.mode,
              digest: NodeCrypto.createHash("sha256").update(file.bytes).digest("hex"),
            })),
          ),
        );
        const phase: Result.PhaseArtifact = {
          phase: owned.phase,
          handle: id,
          termination: execution.termination,
          exitCode,
          stdout: textOutput(execution.stdout),
          stderr: textOutput(execution.stderr),
          result,
          environment,
          integrity,
          command: owned.command,
          stopped: false,
        };
        if (
          prepared.verified &&
          prepared.limit === null &&
          prepared.setupError === null &&
          Result.completionLimit(phase, snapshotDigest, overlaysDigest) === null
        ) {
          yield* copy(id, owned.workspace.check.files, owned.workspace.check);
          owned.workspace.verified = true;
        }
      }
    }
    const termination: Result.PhaseArtifact["termination"] =
      execution.termination === "exited" && integrity?.childSignal
        ? "interrupted"
        : execution.termination;
    return {
      phase: owned.phase,
      handle: id,
      termination,
      exitCode: integrity?.childSignal ? null : exitCode,
      stdout: textOutput(execution.stdout),
      stderr: textOutput(execution.stderr),
      result,
      environment,
      integrity,
      command: owned.command,
      stopped: false,
    };
  });
  const discard = Effect.fn("ContainerController.discard")(function* (id: string) {
    const workspace = workspaces.get(id);
    if (!workspace)
      return yield* failure(
        "WORKER_WORKSPACE",
        "The disposable workspace is not owned by this runtime.",
      );
    for (const owned of handles.values())
      if (owned.workspace.id === id && !owned.stopped) yield* stop(owned.id);
    yield* command(["volume", "rm", workspace.sourceVolume, workspace.outputVolume]);
    workspaces.delete(id);
    for (const [profileId, profile] of profiles)
      if (profile.workspace.id === id) profiles.delete(profileId);
    for (const [handle, owned] of handles) if (owned.workspace.id === id) handles.delete(handle);
  }, Effect.uninterruptible);
  const httpTargets = new Map<
    string,
    {
      network: string;
      endpoint: string;
      lease: string;
      checks: Set<string>;
      busy: boolean;
      blocked: boolean;
    }
  >();
  const restrictions = [
    "--label",
    "t3.review.worker=true",
    "--read-only",
    "--user",
    "1000:1000",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--cpus",
    "2",
    "--memory",
    "2g",
    "--memory-swap",
    "2g",
    "--pids-limit",
    "128",
    "--log-driver",
    "none",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000",
  ];
  const httpStop = Effect.fnUntraced(
    function* (handle: string) {
      const target = httpTargets.get(handle);
      if (!target) return yield* failure("TARGET_DENIED", "Unknown HTTP target.");
      for (const check of target.checks) yield* command(["rm", "--force", check]);
      yield* command(["rm", "--force", handle]);
      yield* command(["network", "rm", target.network]);
      httpTargets.delete(handle);
    },
    Effect.uninterruptible,
    Effect.mapError(() =>
      failure("WORKER_STOP_FAILED", "HTTP target cleanup is uncertain.", "uncertain"),
    ),
  );
  const httpStart = Effect.fnUntraced(function* (
    workspaceId: string,
    args: ReadonlyArray<string>,
    port: number,
    lease: string,
  ) {
    const workspace = workspaces.get(workspaceId);
    if (
      !workspace?.verified ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      (yield* capacity.containerSlots(lease)) !== 2 ||
      [...httpTargets.values()].some((target) => target.lease === lease)
    )
      return yield* failure("TARGET_DENIED", "HTTP target source or port is unverified.");
    const handle = `review-target-${NodeCrypto.randomUUID()}`;
    const network = `review-network-${NodeCrypto.randomUUID()}`;
    const endpoint = `http://target:${port}`;
    yield* capacity.bindContainer(lease, handle);
    httpTargets.set(handle, {
      network,
      endpoint,
      lease,
      checks: new Set(),
      busy: false,
      blocked: false,
    });
    const result = yield* Effect.exit(
      Effect.gen(function* () {
        yield* command([
          "network",
          "create",
          "--internal",
          "--label",
          "t3.review.worker=true",
          network,
        ]);
        yield* command([
          "create",
          "--name",
          handle,
          ...restrictions,
          "--network",
          network,
          "--network-alias",
          "target",
          "--mount",
          `type=volume,source=${workspace.sourceVolume},target=/job,readonly`,
          "--workdir",
          "/job",
          "--env",
          "HOME=/tmp",
          image,
          ...args,
        ]);
        yield* command(["start", handle]);
      }),
    );
    if (Exit.isFailure(result)) {
      yield* httpStop(handle);
      return yield* Effect.failCause(result.cause);
    }
    return { handle, endpoint };
  }, Effect.uninterruptible);
  const httpReset = Effect.fnUntraced(function* (handle: string, args: ReadonlyArray<string>) {
    const target = httpTargets.get(handle);
    if (!target || target.busy || target.blocked)
      return yield* failure("TARGET_DENIED", "Unknown or blocked HTTP target.");
    const result = yield* command(["exec", handle, ...args]);
    return Buffer.from(result.stdout.data).toString().trim();
  });
  const httpRequest = Effect.fnUntraced(function* (
    handle: string,
    request: {
      readonly url: string;
      readonly method: string;
      readonly headers: Readonly<Record<string, string>>;
    },
    signal: AbortSignal,
  ) {
    const target = httpTargets.get(handle);
    if (
      !target ||
      target.busy ||
      target.blocked ||
      new URL(request.url).origin !== target.endpoint ||
      signal.aborted
    )
      return yield* failure("WORKER_CANCELLED", "HTTP target request denied or cancelled.");
    target.busy = true;
    const check = `review-http-${NodeCrypto.randomUUID()}`;
    target.checks.add(check);
    // Input is delivered through stdin, never Docker argv, environment, a model, or a host file.
    const script = `try{let s='';for await(const c of process.stdin)s+=c;const q=JSON.parse(s);const r=await fetch(q.url,{method:q.method,headers:q.headers,redirect:'manual',signal:AbortSignal.timeout(55000)});let b='',n=0;const d=new TextDecoder();for await(const c of r.body){n+=c.byteLength;if(n>65536)throw Error('output limit');b+=d.decode(c,{stream:true});}b+=d.decode();process.stdout.write(JSON.stringify({status:r.status,body:b}));}catch(e){process.exitCode=['AbortError','TimeoutError'].includes(e.name)?124:1;}`;
    yield* capacity.bindContainer(target.lease, check);
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const result = yield* Effect.exit(
          restore(
            Effect.gen(function* () {
              yield* command([
                "create",
                "--name",
                check,
                "-i",
                ...restrictions,
                "--network",
                target.network,
                image,
                "node",
                "--input-type=module",
                "-e",
                script,
              ]);
              const response = yield* docker.run(
                ["start", "--attach", "--interactive", check],
                Buffer.from(Result.canonicalJson(request)),
                60000,
                signal,
              );
              if (
                response.termination !== "exited" ||
                response.exitCode !== 0 ||
                response.stdout.truncated
              )
                return yield* failure(
                  response.termination === "cancelled"
                    ? "WORKER_CANCELLED"
                    : response.termination === "timeout" || response.exitCode === 124
                      ? "WORKER_TIMEOUT"
                      : "WORKER_RESULT",
                  "HTTP check did not finish completely.",
                );
              return yield* decode(
                Schema.Struct({ status: Schema.Int, body: Schema.String }),
                yield* parse(Buffer.from(response.stdout.data).toString()),
              );
            }),
          ),
        );
        const cleanup = yield* Effect.result(command(["rm", "--force", check]));
        target.busy = false;
        if (cleanup._tag === "Failure") {
          target.blocked = true;
          return yield* failure(
            "WORKER_STOP_FAILED",
            "HTTP check cleanup is uncertain.",
            "uncertain",
          );
        }
        target.checks.delete(check);
        if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
        return result.value;
      }),
    );
  });
  return Context.make(
    ContainerController,
    ContainerController.of({ provision, start, wait, stop, discard }),
  ).pipe(
    Context.add(
      HttpTargetController,
      HttpTargetController.of({
        start: httpStart,
        reset: httpReset,
        request: httpRequest,
        stop: httpStop,
      }),
    ),
  );
});
export const layer = Layer.effectContext(make);
