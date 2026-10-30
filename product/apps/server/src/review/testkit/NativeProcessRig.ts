import * as C from "@t3tools/contracts";
import { Cause, Deferred, Effect, Queue, Schema, Stream } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Claude from "../runners/ClaudeReviewRunner.ts";
import * as Spec from "../runners/NativeLaunchSpec.ts";
import * as Runner from "../runners/ReviewRunner.ts";

// Controlled I/O only: no vendor CLI, no listener, no account. These tests prove the engine's
// protocol, seal and disposal behavior; they are not runtime compatibility evidence.
const decodeSafe = Schema.decodeUnknownSync(C.NativeSafeIdentifier);
const decodeVersion = Schema.decodeUnknownSync(C.NativeRuntimeVersion);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeProviderInstanceId = Schema.decodeUnknownSync(C.ProviderInstanceId);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const decodePrivateFacts = Schema.decodeUnknownSync(Store.NativePrivateFacts);

export const DIGEST = "b".repeat(64);
export const ENDPOINT = "http://127.0.0.1:41999/mcp";
export const TOKEN = "tokencanary0123456789abcdef";
export const DIRECTORY = "/fake/owned-canary";
export const CWD = `${DIRECTORY}/work`;
export const binding: Runner.NativeTrustedHostConnection = {
  kind: "claude-native",
  nativeContract: "native-trusted-host-v1",
  inventoryContract: "review-four-operational-v1",
  launchBuilderVersion: "review-native-trusted-host-launch-v1",
  id: decodeConnectionId("native-1"),
  identity: decodeSafe("native-1"),
  providerInstanceId: decodeProviderInstanceId("claude-work"),
  providerBindingIdentity: decodeSafe("binding-1"),
  executable: "/fixture/claude",
  executableDigest: DIGEST,
  expectedRuntimeVersion: decodeVersion("2.1.295"),
  osHome: "/fixture/os-home",
  configDir: "/fixture/config-dir",
};
export const descriptor: Spec.NativeRuntimeDescriptor = {
  id: decodeSafe("descriptor-1"),
  evidenceId: decodeSafe("evidence-1"),
  platform: "darwin",
  arch: "arm64",
  artifact: { form: "native", dependencyForm: "none", sha256: [DIGEST] },
  runtimeVersion: decodeVersion("2.1.295"),
  protocolRevision: "fixture-1",
  inventoryContract: "review-four-operational-v1",
  launchBuilderVersion: "review-native-trusted-host-launch-v1",
  models: [{ requested: "requested-model", observed: [decodeSafe("reported-model")] }],
  roles: ["discovery", "investigation", "challenge", "reporting"],
  inertEvents: ["system/status"],
};
export const task = decodeTask({
  id: "task-1",
  reviewId: "review-1",
  role: "discovery",
  snapshotId: "snapshot-1",
  route: {
    connectionId: "native-1",
    model: "requested-model",
    options: {},
    nativeContract: "native-trusted-host-v1",
    fallback: null,
  },
  remaining: {
    jobMs: 90000,
    taskMs: 90000,
    checkMs: 60000,
    preparationMs: 90000,
    modelRequests: 6,
    interventionsPerCandidate: 8,
  },
  contextArtifactIds: [],
});
export const measurement: Claude.NativeExecutableMeasurement = {
  sha256: DIGEST,
  form: "native",
  facts: decodePrivateFacts({
    schemaVersion: 1,
    configuredExecutable: "/fixture/claude",
    resolvedExecutable: "/fixture/resolved/claude",
    device: "1",
    inode: "2",
    sizeBytes: 3,
    mtimeMs: 4,
  }),
};
export const artifact = {
  role: "discovery",
  candidates: [],
  reviewedPaths: [],
  unreviewedPaths: [],
};
export const encode = (value: string) => new TextEncoder().encode(value);
export const initializeBody = {
  jsonrpc: "2.0",
  id: "init",
  method: "initialize",
  params: { protocolVersion: "2025-06-18" },
};
export const toolCall = (id: string | number, name = "snapshot_read", args: C.JsonObject = {}) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: { snapshot: "task", path: "app.ts", ...args } },
});
export const initEvent = (changes: Record<string, unknown> = {}) => ({
  type: "system",
  subtype: "init",
  claude_code_version: "2.1.295",
  cwd: CWD,
  tools: Spec.operationalTools,
  model: "reported-model",
  permissionMode: "dontAsk",
  mcp_servers: [{ name: "review", status: "connected", source: "dynamic" }],
  skills: [],
  slash_commands: [],
  plugins: [],
  agents: [],
  ...changes,
});
export const resultEvent = (changes: Record<string, unknown> = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  result: JSON.stringify(artifact),
  permission_denials: [],
  usage: {
    input_tokens: 5,
    output_tokens: 2,
    cache_read_input_tokens: 1,
    internal_requests: 99,
    url: ENDPOINT,
  },
  ...changes,
});

export interface RigOptions {
  readonly preflight?: () => Effect.Effect<void, C.ReviewError>;
  readonly exitOnKill?: boolean;
  readonly measurement?: Claude.NativeExecutableMeasurement;
  readonly gateInitialization?: boolean;
  readonly gateTerminal?: boolean;
  readonly gateSpawnIntent?: boolean;
  readonly gateAllocation?: boolean;
  readonly gateEndpointClose?: boolean;
  readonly failLaunchPlan?: boolean;
  readonly failRecord?: (fact: Store.NativeProgress) => boolean;
  readonly failAllocate?: boolean;
  readonly toolOutput?: C.JsonObject;
  readonly holdTool?: boolean;
  readonly foreignEvidence?: boolean;
  readonly failRetain?: boolean;
  readonly closeFailure?: {
    readonly effect:
      | "closeInput"
      | "kill"
      | "closeEndpoint"
      | "closeStreams"
      | "removeOwnedDirectory";
    readonly mode: "fail" | "die";
  };
  readonly uncancellableTool?: boolean;
  readonly failStart?: "before-intent" | "after-intent";
  readonly abortDuringAllocate?: AbortController;
  readonly signal?: AbortSignal;
  readonly descriptors?: ReadonlyArray<Spec.NativeRuntimeDescriptor>;
  readonly host?: { readonly platform: string; readonly arch: string };
  readonly task?: C.RoleTask;
}
export const makeRig = (options: RigOptions = {}) =>
  Effect.gen(function* () {
    const log: string[] = [];
    const recorded: Store.NativeProgress[] = [];
    const inputs: string[] = [];
    const invocations: string[] = [];
    const plans: Spec.NativeLaunchPlan[] = [];
    // Capacity one gives the tests a pull barrier: an offer completes only once the reader took the previous chunk.
    const stdout = yield* Queue.bounded<Uint8Array, Cause.Done>(1);
    const stderr = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const childExit = yield* Deferred.make<{ exitCode: number | null; signal: string | null }>();
    const spawned = yield* Deferred.make<void>();
    const allocationEntered = yield* Deferred.make<void>();
    const allowAllocation = yield* Deferred.make<void>();
    const endpointCloseEntered = yield* Deferred.make<void>();
    const allowEndpointClose = yield* Deferred.make<void>();
    const disposalRecorded = yield* Deferred.make<void>();
    const initReceived = yield* Deferred.make<void>();
    const initRecorded = yield* Deferred.make<void>();
    const allowCommit = yield* Deferred.make<void>();
    const terminalReceived = yield* Deferred.make<void>();
    const spawnIntentReceived = yield* Deferred.make<void>();
    const allowSpawnIntent = yield* Deferred.make<void>();
    const killAttempted = yield* Deferred.make<void>();
    const allowTerminal = yield* Deferred.make<void>();
    const toolEntered = yield* Deferred.make<void>();
    const toolRelease = yield* Deferred.make<void>();
    const toolInterrupted = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<void>();
    const ownedStopRecorded = yield* Deferred.make<void>();
    const inputWritten = yield* Deferred.make<void>();
    let handler: Claude.NativeRequestHandler | undefined;
    const sinkTasks: string[] = [];
    /** One close effect can be made to fail or die, so the disposal failure path really runs. */
    const breakable = (
      name: string,
      work: Effect.Effect<void>,
    ): Effect.Effect<void, C.ReviewError> =>
      options.closeFailure?.effect !== name
        ? work
        : options.closeFailure.mode === "die"
          ? Effect.die(new Error("fixture defect"))
          : Effect.fail(Runner.error("NATIVE_TRANSPORT", "The fixture could not close."));
    const io: Claude.NativeProcessIO = {
      platform: options.host?.platform ?? "darwin",
      arch: options.host?.arch ?? "arm64",
      measureExecutable: () =>
        Effect.sync(() => {
          log.push("measure");
          return options.measurement ?? measurement;
        }),
      allocate: (onRequest) =>
        Effect.gen(function* () {
          log.push("allocate");
          if (options.failAllocate)
            return yield* Runner.error("NATIVE_TRANSPORT", "The fixture could not allocate.");
          handler = onRequest;
          if (options.abortDuringAllocate) {
            options.abortDuringAllocate.abort();
            // Let the cancellation watcher decide the end before the spawn intent is considered.
            yield* Effect.yieldNow;
          }
          const transport: Claude.NativeOwnedTransport = {
            resources: {
              directory: DIRECTORY,
              get cwd() {
                if (options.failLaunchPlan) throw new Error("fixture launch failure");
                return CWD;
              },
              settingsPath: `${DIRECTORY}/settings.json`,
              mcpPath: `${DIRECTORY}/mcp.json`,
              endpoint: ENDPOINT,
              token: TOKEN,
            },
            start: (plan, beforeSpawn) =>
              Effect.gen(function* () {
                plans.push(plan);
                if (options.failStart === "before-intent")
                  return yield* Runner.error(
                    "NATIVE_TRANSPORT",
                    "The fixture could not write files.",
                  );
                yield* beforeSpawn;
                if (options.failStart === "after-intent")
                  return yield* Runner.error("NATIVE_TRANSPORT", "The fixture could not spawn.");
                log.push("spawn");
                yield* Deferred.succeed(spawned, undefined);
              }),
            writeInput: (text) =>
              Effect.gen(function* () {
                inputs.push(text);
                yield* Deferred.succeed(inputWritten, undefined);
              }),
            stdout: Stream.fromQueue(stdout),
            stderr: Stream.fromQueue(stderr),
            awaitChildExit: Deferred.await(childExit),
            closeInput: breakable(
              "closeInput",
              Effect.sync(() => void log.push("closeInput")),
            ),
            killCapturedChild: breakable(
              "kill",
              Effect.gen(function* () {
                log.push("kill");
                yield* Deferred.succeed(killAttempted, undefined);
                if (options.exitOnKill !== false)
                  yield* Deferred.succeed(childExit, { exitCode: null, signal: "SIGKILL" });
              }),
            ),
            closeEndpoint: Effect.gen(function* () {
              yield* Deferred.succeed(endpointCloseEntered, undefined);
              if (options.gateEndpointClose) yield* Deferred.await(allowEndpointClose);
              yield* breakable(
                "closeEndpoint",
                Effect.sync(() => void log.push("closeEndpoint")),
              );
            }),
            closeStreams: breakable(
              "closeStreams",
              Effect.gen(function* () {
                log.push("closeStreams");
                yield* Queue.end(stdout);
                yield* Queue.end(stderr);
              }),
            ),
            removeOwnedDirectory: Effect.suspend(() => {
              log.push("attempt:removeOwnedDirectory");
              return breakable(
                "removeOwnedDirectory",
                Effect.sync(() => void log.push("removeOwnedDirectory")),
              );
            }),
          };
          // The allocation handoff can be held while the caller requests interruption.
          yield* Deferred.succeed(allocationEntered, undefined);
          if (options.gateAllocation) yield* Deferred.await(allowAllocation);
          return transport;
        }),
    };
    const control: Claude.NativeSessionControl = {
      preflight: options.preflight ?? (() => Effect.void),
      attemptId: "attempt-1",
      record: (fact) =>
        Effect.gen(function* () {
          log.push(`record:${fact.phase}`);
          if (fact.phase === "spawn-attempted") {
            yield* Deferred.succeed(spawnIntentReceived, undefined);
            if (options.gateSpawnIntent) yield* Deferred.await(allowSpawnIntent);
          }
          if (fact.phase === "initialized") yield* Deferred.succeed(initReceived, undefined);
          if (options.gateInitialization && fact.phase === "initialized")
            yield* Deferred.await(allowCommit);
          if (fact.phase === "terminal") yield* Deferred.succeed(terminalReceived, undefined);
          if (options.gateTerminal && fact.phase === "terminal")
            yield* Deferred.await(allowTerminal);
          if (options.failRecord?.(fact))
            return yield* Runner.error("persistence", "The fixture refused to persist.");
          recorded.push(fact);
          if (fact.phase === "disposed") yield* Deferred.succeed(disposalRecorded, undefined);
          if (
            fact.phase === "disposed" &&
            fact.childExited &&
            fact.endpointClosed &&
            fact.toolsSettled &&
            fact.streamsClosed
          )
            yield* Deferred.succeed(ownedStopRecorded, undefined);
          if (fact.phase === "initialized") yield* Deferred.succeed(initRecorded, undefined);
        }),
      reserve: () =>
        Effect.sync(() => {
          log.push("reserve");
          return 7;
        }),
      owned: {
        retainUntil: (taskId, whenStopped) =>
          Effect.gen(function* () {
            log.push("retain");
            if (options.failRetain)
              return yield* Runner.error(
                "NATIVE_UNAVAILABLE",
                "The fixture sink refused ownership.",
              );
            sinkTasks.push(taskId);
            yield* Effect.forkDetach(
              whenStopped.pipe(Effect.andThen(Deferred.succeed(stopped, undefined))),
            );
          }),
      },
    };
    const tools: Runner.ReviewToolPorts = {
      invoke: (name) =>
        Effect.gen(function* () {
          invocations.push(name);
          if (options.foreignEvidence)
            return yield* Runner.error("TOOL_DENIED", "The evidence is not granted to this task.");
          if (options.uncancellableTool) {
            yield* Deferred.succeed(toolEntered, undefined);
            yield* Effect.uninterruptible(Deferred.await(toolRelease));
          }
          if (options.holdTool) {
            // Install the observer before advertising entry; cancellation may win at that signal.
            yield* Deferred.succeed(toolEntered, undefined).pipe(
              Effect.andThen(Deferred.await(toolRelease)),
              Effect.onInterrupt(() => Deferred.succeed(toolInterrupted, undefined)),
            );
          }
          return options.toolOutput ?? { ok: true };
        }),
    };
    const invoke = () =>
      Claude.makeTrustedRun(io, options.descriptors ?? [descriptor])(
        binding,
        options.task ?? task,
        tools,
        options.signal ?? new AbortController().signal,
        control,
      );
    const request = (
      body: unknown,
      changes: Partial<Claude.NativeHttpRequest> = {},
    ): Effect.Effect<Claude.NativeHttpReply> =>
      Effect.suspend(() =>
        handler!({
          method: "POST",
          path: "/mcp",
          origin: undefined,
          authorization: `Bearer ${TOKEN}`,
          body: Stream.fromIterable([
            typeof body === "string" ? encode(body) : encode(JSON.stringify(body)),
          ]),
          ...changes,
        }).pipe(Effect.catch(() => Effect.succeed({ status: 500 }))),
      );
    const emit = (event: unknown) => Queue.offer(stdout, encode(JSON.stringify(event) + "\n"));
    const emitBytes = (bytes: Uint8Array) => Queue.offer(stdout, bytes);
    const endStdout = Queue.end(stdout);
    /** Two inert frames: the second offer returns only after the reader finished handling the frame before. */
    const sync = emit({ type: "system", subtype: "status" }).pipe(
      Effect.andThen(emit({ type: "system", subtype: "status" })),
    );
    return {
      io,
      control,
      log,
      recorded,
      inputs,
      invocations,
      plans,
      sinkTasks,
      spawned,
      allocationEntered,
      allowAllocation,
      endpointCloseEntered,
      allowEndpointClose,
      disposalRecorded,
      initReceived,
      initRecorded,
      allowCommit,
      terminalReceived,
      spawnIntentReceived,
      allowSpawnIntent,
      killAttempted,
      allowTerminal,
      toolEntered,
      toolRelease,
      toolInterrupted,
      stopped,
      ownedStopRecorded,
      childExit,
      stderr,
      invoke,
      request,
      emit,
      emitBytes,
      endStdout,
      sync,
      inputWritten,
    };
  });
export type Rig = Effect.Success<ReturnType<typeof makeRig>>;
