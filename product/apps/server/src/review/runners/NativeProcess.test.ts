import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { Cause, Deferred, Effect, Fiber, Queue, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as Store from "../ReviewStore.ts";
import * as Claude from "./ClaudeReviewRunner.ts";
import * as Spec from "./NativeLaunchSpec.ts";
import * as Runner from "./ReviewRunner.ts";

// Controlled I/O only: no vendor CLI, no listener, no account. These tests prove the engine's
// protocol, seal and disposal behavior; they are not runtime compatibility evidence.
const decodeSafe = Schema.decodeUnknownSync(C.NativeSafeIdentifier);
const decodeVersion = Schema.decodeUnknownSync(C.NativeRuntimeVersion);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeProviderInstanceId = Schema.decodeUnknownSync(C.ProviderInstanceId);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const decodePrivateFacts = Schema.decodeUnknownSync(Store.NativePrivateFacts);

const DIGEST = "b".repeat(64);
const ENDPOINT = "http://127.0.0.1:41999/mcp";
const TOKEN = "tokencanary0123456789abcdef";
const DIRECTORY = "/fake/owned-canary";
const CWD = `${DIRECTORY}/work`;
const binding: Runner.NativeTrustedHostConnection = {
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
const descriptor: Spec.NativeRuntimeDescriptor = {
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
const task = decodeTask({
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
const measurement: Claude.NativeExecutableMeasurement = {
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
const artifact = { role: "discovery", candidates: [], reviewedPaths: [], unreviewedPaths: [] };
const encode = (value: string) => new TextEncoder().encode(value);
const initializeBody = {
  jsonrpc: "2.0",
  id: "init",
  method: "initialize",
  params: { protocolVersion: "2025-06-18" },
};
const toolCall = (id: string | number, name = "snapshot_read", args: C.JsonObject = {}) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: { snapshot: "task", path: "app.ts", ...args } },
});
const initEvent = (changes: Record<string, unknown> = {}) => ({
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
const resultEvent = (changes: Record<string, unknown> = {}) => ({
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

interface RigOptions {
  readonly exitOnKill?: boolean;
  readonly measurement?: Claude.NativeExecutableMeasurement;
  readonly gateInitialization?: boolean;
  readonly gateTerminal?: boolean;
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
const makeRig = (options: RigOptions = {}) =>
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
    const initReceived = yield* Deferred.make<void>();
    const initRecorded = yield* Deferred.make<void>();
    const allowCommit = yield* Deferred.make<void>();
    const terminalReceived = yield* Deferred.make<void>();
    const allowTerminal = yield* Deferred.make<void>();
    const toolEntered = yield* Deferred.make<void>();
    const toolRelease = yield* Deferred.make<void>();
    const toolInterrupted = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<void>();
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
              cwd: CWD,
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
                if (options.exitOnKill !== false)
                  yield* Deferred.succeed(childExit, { exitCode: null, signal: "SIGKILL" });
              }),
            ),
            closeEndpoint: breakable(
              "closeEndpoint",
              Effect.sync(() => void log.push("closeEndpoint")),
            ),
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
          return transport;
        }),
    };
    const control: Claude.NativeSessionControl = {
      attemptId: "attempt-1",
      record: (fact) =>
        Effect.gen(function* () {
          log.push(`record:${fact.phase}`);
          if (fact.phase === "initialized") yield* Deferred.succeed(initReceived, undefined);
          if (options.gateInitialization && fact.phase === "initialized")
            yield* Deferred.await(allowCommit);
          if (fact.phase === "terminal") yield* Deferred.succeed(terminalReceived, undefined);
          if (options.gateTerminal && fact.phase === "terminal")
            yield* Deferred.await(allowTerminal);
          if (options.failRecord?.(fact))
            return yield* Runner.error("persistence", "The fixture refused to persist.");
          recorded.push(fact);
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
            yield* Deferred.succeed(toolEntered, undefined);
            yield* Deferred.await(toolRelease).pipe(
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
      log,
      recorded,
      inputs,
      invocations,
      plans,
      sinkTasks,
      spawned,
      initReceived,
      initRecorded,
      allowCommit,
      terminalReceived,
      allowTerminal,
      toolEntered,
      toolRelease,
      toolInterrupted,
      stopped,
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
type Rig = Effect.Success<ReturnType<typeof makeRig>>;
/** Start the session and wait for the captured spawn, or fail on an early end. */
const open = (options: RigOptions = {}) =>
  Effect.gen(function* () {
    const rig = yield* makeRig(options);
    const fiber = yield* Effect.forkChild(rig.invoke());
    const first = yield* Effect.raceFirst(
      Deferred.await(rig.spawned).pipe(Effect.as("spawned" as const)),
      Fiber.await(fiber).pipe(Effect.as("ended" as const)),
    );
    if (first === "ended") {
      const ended = yield* Effect.flip(Fiber.join(fiber));
      expect(`${ended.code}: ${ended.message}`).toBe("the session to reach its captured spawn");
    }
    return { rig, fiber };
  });
/** Negotiate the private MCP endpoint, then deliver a native initialization frame. */
const initialize = (rig: Rig, changes: Record<string, unknown> = {}) =>
  Effect.gen(function* () {
    expect((yield* rig.request(initializeBody)).status).toBe(200);
    yield* rig.emit(initEvent(changes));
  });
const activate = (rig: Rig) =>
  Effect.gen(function* () {
    yield* initialize(rig);
    yield* Deferred.await(rig.initRecorded);
    yield* rig.sync;
  });
const phases = (rig: Rig) => rig.recorded.map((fact) => fact.phase);
const terminalOf = (rig: Rig) =>
  rig.recorded.find((fact) => fact.phase === "terminal") as
    | Extract<Store.NativeProgress, { phase: "terminal" }>
    | undefined;
const canaries = [ENDPOINT, TOKEN, DIRECTORY, CWD, "41999", "/fixture/claude", "/fixture/os-home"];
const expectNoPrivateValue = (value: unknown) => {
  const text = JSON.stringify(value);
  for (const canary of canaries) expect(text).not.toContain(canary);
};

describe("trusted native transport", () => {
  it.effect(
    "trusted native transport grants no source until the initialization commit is acknowledged",
    () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({ gateInitialization: true });
        yield* initialize(rig);
        yield* Deferred.await(rig.initReceived);
        // The runtime already reported init, but its facts are not durable: every operation stays sealed.
        expect((yield* rig.request(toolCall(1))).status).toBe(403);
        expect(rig.invocations).toEqual([]);
        // Negotiation and schemas remain available while sealed.
        const listed = yield* rig.request({ jsonrpc: "2.0", id: "list", method: "tools/list" });
        expect(listed.status).toBe(200);
        yield* Deferred.succeed(rig.allowCommit, undefined);
        yield* Deferred.await(rig.initRecorded);
        yield* rig.sync;
        expect((yield* rig.request(toolCall(2))).status).toBe(200);
        expect(rig.invocations).toEqual(["snapshot.read"]);
        yield* rig.emit(resultEvent());
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure).toBeNull();
      }),
  );
  it.effect("an ending seals the endpoint before anything is recorded or torn down", () =>
    Effect.gen(function* () {
      const { rig, fiber } = yield* open({ gateTerminal: true });
      yield* activate(rig);
      yield* rig.emit(resultEvent());
      yield* Deferred.await(rig.terminalReceived);
      // The terminal fact is still being persisted; no further operational work may start.
      expect((yield* rig.request(toolCall(1))).status).toBe(403);
      expect(rig.invocations).toEqual([]);
      yield* Deferred.succeed(rig.allowTerminal, undefined);
      expect((yield* Fiber.join(fiber)).failure).toBeNull();
    }),
  );
  describe("a failure before the captured spawn", () => {
    it.effect("a refusing ownership sink prevents any spawn and disposes what was allocated", () =>
      Effect.gen(function* () {
        const rig = yield* makeRig({ failRetain: true });
        const failure = yield* Effect.flip(rig.invoke());
        expect(failure.code).toBe("NATIVE_UNAVAILABLE");
        expect(rig.log).not.toContain("spawn");
        expect(rig.log).not.toContain("record:spawn-attempted");
        expect(rig.log).toContain("closeEndpoint");
        expect(rig.log).toContain("closeStreams");
        expect(terminalOf(rig)?.terminal).toBe("transport-error");
        expect(rig.recorded.at(-1)).toMatchObject({
          phase: "disposed",
          disposalDeadlineExceeded: false,
        });
      }),
    );
    it.effect("a start failure before the spawn intent is committed never records a spawn", () =>
      Effect.gen(function* () {
        const rig = yield* makeRig({ failStart: "before-intent" });
        expect((yield* Effect.flip(rig.invoke())).code).toBe("NATIVE_TRANSPORT");
        expect(phases(rig)).toEqual(["prepared", "terminal", "disposed"]);
        expect(rig.log).not.toContain("kill");
      }),
    );
    it.effect("a spawn failure after the intent is committed keeps the conservative record", () =>
      Effect.gen(function* () {
        const rig = yield* makeRig({ failStart: "after-intent" });
        const outcome = yield* rig.invoke();
        expect(outcome.failure?.code).toBe("NATIVE_TRANSPORT");
        expect(outcome.native).toMatchObject({
          spawn: "attempted",
          initialization: "not-observed",
          terminal: "transport-error",
          localStop: "confirmed-owned-resources",
        });
        // The captured child is stopped by handle even though it never produced output.
        expect(rig.log).toContain("kill");
      }),
    );
    it.effect("a cancellation decided before the intent never starts a paid session", () =>
      Effect.gen(function* () {
        const controller = new AbortController();
        const rig = yield* makeRig({ abortDuringAllocate: controller, signal: controller.signal });
        expect((yield* Effect.flip(rig.invoke())).code).toBe("CANCELLED");
        expect(rig.log).not.toContain("spawn");
        expect(rig.log).not.toContain("record:spawn-attempted");
        expect(phases(rig)).not.toContain("spawn-attempted");
        expect(rig.log).toContain("removeOwnedDirectory");
      }),
    );
  });
  it.effect("a failed initialization commit keeps the session sealed and fails closed", () =>
    Effect.gen(function* () {
      const { rig, fiber } = yield* open({
        failRecord: (fact) => fact.phase === "initialized",
      });
      yield* initialize(rig);
      const outcome = yield* Fiber.join(fiber);
      expect(outcome.failure?.code).toBe("NATIVE_PROGRESS_UNAVAILABLE");
      expect(outcome.native.initialization).toBe("not-observed");
      expect(outcome.native.localStop).toBe("confirmed-owned-resources");
      expect((yield* rig.request(toolCall(1))).status).toBe(403);
      expect(rig.invocations).toEqual([]);
      expect(rig.log).toContain("kill");
    }),
  );
  it.effect("the happy path records ordered facts, reserves once and confirms owned disposal", () =>
    Effect.gen(function* () {
      const { rig, fiber } = yield* open();
      yield* activate(rig);
      expect((yield* rig.request(toolCall(1))).status).toBe(200);
      yield* rig.emit({ type: "assistant", message: { model: "reported-model" } });
      yield* rig.emit(resultEvent());
      const outcome = yield* Fiber.join(fiber);
      expect(outcome.failure).toBeNull();
      expect(outcome.artifact).toEqual(artifact);
      expect(outcome.actualModel).toBe("reported-model");
      expect(outcome.usage).toEqual({
        input_tokens: 5,
        output_tokens: 2,
        cache_read_input_tokens: 1,
      });
      expect(outcome.native).toMatchObject({
        descriptorId: "descriptor-1",
        compatibilityEvidenceId: "evidence-1",
        measuredExecutableDigest: DIGEST,
        observedRuntimeVersion: "2.1.295",
        actualModel: "reported-model",
        reservationSequence: 7,
        spawn: "attempted",
        initialization: "accepted",
        cwdMatched: true,
        inventoryMatched: true,
        mcpSource: "dynamic",
        terminal: "normal",
        localStop: "confirmed-owned-resources",
        childExited: true,
        endpointClosed: true,
        toolsSettled: true,
        streamsClosed: true,
        disposalDeadlineExceeded: false,
        descendantStop: "unknown",
      });
      expect(phases(rig)).toEqual([
        "prepared",
        "spawn-attempted",
        "initialized",
        "terminal",
        "disposed",
      ]);
      // Preflight is free; reservation precedes the preparation fact, which precedes any allocation.
      expect(rig.log.slice(0, 7)).toEqual([
        "measure",
        "reserve",
        "record:prepared",
        "allocate",
        "retain",
        "record:spawn-attempted",
        "spawn",
      ]);
      expect(rig.log.filter((entry) => entry === "reserve")).toHaveLength(1);
      expect(rig.log.slice(-2)).toEqual(["removeOwnedDirectory", "record:disposed"]);
      expect(rig.sinkTasks).toEqual(["task-1"]);
      yield* Deferred.await(rig.stopped);
      expectNoPrivateValue(outcome);
      expectNoPrivateValue(rig.recorded.filter((fact) => fact.phase !== "prepared"));
    }),
  );
  it.effect("the launch plan is fixed and the first message carries no repository data", () =>
    Effect.gen(function* () {
      const { rig, fiber } = yield* open();
      const plan = rig.plans[0]!;
      expect(plan.executable).toBe("/fixture/claude");
      expect(plan.argv).toContain("--strict-mcp-config");
      expect(plan.argv).toContain("--restricted");
      expect(
        plan.argv.slice(
          plan.argv.indexOf("--allowedTools") + 1,
          plan.argv.indexOf("--allowedTools") + 5,
        ),
      ).toEqual(Spec.operationalTools);
      expect(plan.argv.at(-1)).toBe("requested-model");
      expect(Object.keys(plan.env).sort()).toEqual(
        [
          "CLAUDE_CODE_AUTO_CONNECT_IDE",
          "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
          "CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL",
          "CLAUDE_CONFIG_DIR",
          "DISABLE_AUTOUPDATER",
          "ENABLE_CLAUDEAI_MCP_SERVERS",
          "ENABLE_TOOL_SEARCH",
          "HOME",
          "LANG",
          "PATH",
          "TMPDIR",
        ].sort(),
      );
      expect(plan.env.HOME).toBe("/fixture/os-home");
      expect(plan.env.CLAUDE_CONFIG_DIR).toBe("/fixture/config-dir");
      // The endpoint token travels only in the private MCP file, never in argv or the environment.
      expect(JSON.stringify([plan.argv, plan.env])).not.toContain(TOKEN);
      yield* Deferred.await(rig.inputWritten);
      expect(rig.inputs).toHaveLength(1);
      for (const forbidden of ["task-1", "review-1", "snapshot-1", DIRECTORY, ENDPOINT, TOKEN])
        expect(rig.inputs[0]).not.toContain(forbidden);
      yield* Fiber.interrupt(fiber);
    }),
  );
  describe("compatibility refusals precede reservation and allocation", () => {
    const refusals: ReadonlyArray<[string, RigOptions, string]> = [
      ["the production descriptor list is empty", { descriptors: [] }, "NATIVE_UNAVAILABLE"],
      [
        "a wrapper artifact",
        { measurement: { ...measurement, form: "wrapper" } },
        "NATIVE_UNAVAILABLE",
      ],
      [
        "an unknown artifact form",
        { measurement: { ...measurement, form: "unknown" } },
        "NATIVE_UNAVAILABLE",
      ],
      [
        "a changed executable digest",
        { measurement: { ...measurement, sha256: "c".repeat(64) } },
        "NATIVE_IDENTITY_CHANGED",
      ],
      [
        "an unsupported platform",
        { host: { platform: "linux", arch: "arm64" } },
        "NATIVE_UNAVAILABLE",
      ],
      [
        "an unreviewed requested model",
        {
          task: decodeTask({
            ...task,
            route: { ...task.route, model: "unreviewed-model" },
          }),
        },
        "NATIVE_UNAVAILABLE",
      ],
    ];
    it.effect.each(refusals)("%s", ([, options, code]) =>
      Effect.gen(function* () {
        const rig = yield* makeRig(options);
        const failure = yield* Effect.flip(rig.invoke());
        expect(failure.code).toBe(code);
        expect(rig.log).not.toContain("reserve");
        expect(rig.log).not.toContain("allocate");
        expect(rig.recorded).toEqual([]);
      }),
    );
    it.effect("an already aborted signal never reserves", () =>
      Effect.gen(function* () {
        const controller = new AbortController();
        controller.abort();
        const rig = yield* makeRig({ signal: controller.signal });
        expect((yield* Effect.flip(rig.invoke())).code).toBe("CANCELLED");
        expect(rig.log).toEqual(["measure"]);
      }),
    );
  });
  it.effect("an allocation failure after reservation leaves a conservative failure record", () =>
    Effect.gen(function* () {
      const rig = yield* makeRig({ failAllocate: true });
      const failure = yield* Effect.flip(rig.invoke());
      expect(failure.code).toBe("NATIVE_TRANSPORT");
      expect(rig.log).toEqual([
        "measure",
        "reserve",
        "record:prepared",
        "allocate",
        "record:terminal",
        "record:disposed",
      ]);
      expect(terminalOf(rig)?.terminal).toBe("transport-error");
      // Nothing was spawned, so no owned stop is claimed or implied.
      expect(rig.recorded.at(-1)).toMatchObject({ phase: "disposed" });
    }),
  );
  describe("initialization is accepted only for the exact reviewed runtime", () => {
    const rejected: ReadonlyArray<[string, Record<string, unknown>]> = [
      ["an extra EndConversation tool", { tools: [...Spec.operationalTools, "EndConversation"] }],
      ["a missing tool", { tools: Spec.operationalTools.slice(1) }],
      [
        "a duplicated tool",
        { tools: [...Spec.operationalTools.slice(1), Spec.operationalTools[1]] },
      ],
      [
        "a managed MCP source",
        { mcp_servers: [{ name: "review", status: "connected", source: "managed" }] },
      ],
      [
        "a differently named server",
        { mcp_servers: [{ name: "other", status: "connected", source: "dynamic" }] },
      ],
      [
        "two MCP servers",
        {
          mcp_servers: [
            { name: "review", status: "connected", source: "dynamic" },
            { name: "extra", status: "connected", source: "dynamic" },
          ],
        },
      ],
      [
        "an unconnected server",
        { mcp_servers: [{ name: "review", status: "failed", source: "dynamic" }] },
      ],
      ["an advertised skill", { skills: ["unsafe"] }],
      ["an advertised plugin", { plugins: [{ name: "unsafe" }] }],
      ["an advertised agent", { agents: ["unsafe"] }],
      ["another working directory", { cwd: "/elsewhere" }],
      ["another permission mode", { permissionMode: "bypassPermissions" }],
      ["another runtime version", { claude_code_version: "2.1.296" }],
      ["a model outside the reviewed mapping", { model: "other-model" }],
    ];
    it.effect.each(rejected)("%s", ([, changes]) =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* initialize(rig, changes);
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("NATIVE_INVENTORY_DENIED");
        expect(outcome.native.initialization).toBe("rejected");
        expect(outcome.native.terminal).toBe("transport-error");
        expect(outcome.artifact).toBeNull();
        expect((yield* rig.request(toolCall(1))).status).toBe(403);
        expect(rig.invocations).toEqual([]);
        expect(rig.log).toContain("kill");
      }),
    );
    it.effect("unsafe version and model labels are never retained", () =>
      Effect.gen(function* () {
        for (const label of [
          ENDPOINT,
          TOKEN,
          DIRECTORY,
          CWD,
          "/etc/passwd",
          "C:\\Users\\private",
          "\\\\host\\share",
          "name with space",
          "line\nbreak",
          "a".repeat(257),
        ]) {
          const { rig, fiber } = yield* open();
          yield* initialize(rig, { model: label, claude_code_version: label });
          const outcome = yield* Fiber.join(fiber);
          expect(outcome.failure?.code).toBe("NATIVE_INVENTORY_DENIED");
          expect(outcome.actualModel).toBe("unknown");
          expect(outcome.native.observedRuntimeVersion).toBeNull();
          expectNoPrivateValue(outcome);
          expect(JSON.stringify(outcome)).not.toContain(label);
          expect(
            JSON.stringify(rig.recorded.filter((fact) => fact.phase !== "prepared")),
          ).not.toContain(label);
        }
      }),
    );
    it.effect("a duplicate initialization after acceptance is a protocol failure", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* rig.emit(initEvent());
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("NATIVE_TRANSPORT");
        expect(outcome.native.terminal).toBe("transport-error");
        expect(outcome.native.initialization).toBe("accepted");
      }),
    );
    it.effect("initialization before the private endpoint negotiated is refused", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* rig.emit(initEvent());
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("NATIVE_TRANSPORT");
        expect(rig.invocations).toEqual([]);
      }),
    );
  });
  describe("native events are a closed projection", () => {
    const forbidden: ReadonlyArray<[string, unknown, boolean]> = [
      ["a control request", { type: "control_request" }, true],
      ["a hook event", { type: "hook_started" }, true],
      ["an authentication event", { type: "auth_status" }, true],
      ["a background task event", { type: "task_started" }, true],
      ["an unknown event type", { type: "mystery" }, true],
      ["a second system subtype", { type: "system", subtype: "other" }, true],
      ["assistant output before initialization", { type: "assistant" }, false],
      ["a result before initialization", resultEvent(), false],
    ];
    it.effect.each(forbidden)("%s fails the session", ([, event, afterInit]) =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        if (afterInit) yield* activate(rig);
        else yield* rig.request(initializeBody);
        yield* rig.emit(event);
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("NATIVE_TRANSPORT");
        expect(outcome.native.terminal).toBe("transport-error");
        expect(outcome.artifact).toBeNull();
      }),
    );
    it.effect("reviewed inert metadata is ignored and never retained", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* rig.emit({ type: "system", subtype: "status", note: ENDPOINT });
        yield* rig.emit(resultEvent());
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure).toBeNull();
        expectNoPrivateValue(outcome);
      }),
    );
    it.effect("a later model substitution fails while an unsafe label only downgrades it", () =>
      Effect.gen(function* () {
        const substituted = yield* open();
        yield* activate(substituted.rig);
        yield* substituted.rig.emit({ type: "assistant", message: { model: "other-model" } });
        const failed = yield* Fiber.join(substituted.fiber);
        expect(failed.failure?.code).toBe("NATIVE_TRANSPORT");
        const downgraded = yield* open();
        yield* activate(downgraded.rig);
        yield* downgraded.rig.emit({ type: "assistant", message: { model: ENDPOINT } });
        yield* downgraded.rig.emit(resultEvent());
        const outcome = yield* Fiber.join(downgraded.fiber);
        // The accepted init stays a historical fact; the summary privately downgrades to unknown.
        expect(outcome.failure).toBeNull();
        expect(outcome.actualModel).toBe("unknown");
        expect(outcome.native.actualModel).toBe("unknown");
        expect(terminalOf(downgraded.rig)?.reportedModelUnsafe).toBe(true);
        expect(downgraded.rig.recorded.find((fact) => fact.phase === "initialized")).toMatchObject({
          actualModel: "reported-model",
        });
        expectNoPrivateValue(outcome);
      }),
    );
  });
  describe("stdout framing and terminal parsing", () => {
    it.effect("accepts UTF-8 and JSON split across chunks", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        const bytes = encode(
          JSON.stringify(
            resultEvent({
              result: JSON.stringify({ ...artifact, reviewedPaths: [], note: "é€😀" }),
            }),
          ) + "\n",
        );
        // Cut inside a multi-byte sequence and inside the JSON text.
        const euro = bytes.indexOf(0xe2);
        for (const piece of [bytes.slice(0, 20), bytes.slice(20, euro + 1), bytes.slice(euro + 1)])
          yield* rig.emitBytes(piece);
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure).toBeNull();
        expect(outcome.artifact).toMatchObject({ role: "discovery" });
      }),
    );
    it.effect("invalid UTF-8 or an unterminated final line is incomplete, never accepted", () =>
      Effect.gen(function* () {
        const invalid = yield* open();
        yield* activate(invalid.rig);
        yield* invalid.rig.emitBytes(new Uint8Array([0xff, 0xfe, 0x0a]));
        expect((yield* Fiber.join(invalid.fiber)).failure?.code).toBe("NATIVE_TRANSPORT");
        const truncated = yield* open();
        yield* activate(truncated.rig);
        yield* truncated.rig.emitBytes(encode(JSON.stringify(resultEvent())));
        yield* truncated.rig.endStdout;
        const outcome = yield* Fiber.join(truncated.fiber);
        expect(outcome.failure?.code).toBe("NATIVE_TRANSPORT");
        expect(outcome.artifact).toBeNull();
      }),
    );
    it.effect("stdout beyond one MiB fails closed", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* rig.emitBytes(new Uint8Array(1024 * 1024 + 1).fill(0x61));
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("OUTPUT_LIMIT");
        expect(outcome.native.terminal).toBe("transport-error");
      }),
    );
    it.effect("stderr beyond one MiB fails closed without retaining its content", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* Queue.offer(rig.stderr, new Uint8Array(1024 * 1024 + 1).fill(0x61));
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("OUTPUT_LIMIT");
      }),
    );
    const failures: ReadonlyArray<[string, Record<string, unknown>, string, string]> = [
      ["a refusal stop reason", { stop_reason: "refusal" }, "NATIVE_REFUSED", "refused"],
      ["a token limit stop reason", { stop_reason: "max_tokens" }, "NATIVE_LIMIT", "limit"],
      [
        "an aborted terminal reason",
        { terminal_reason: "aborted_streaming" },
        "NATIVE_ABORTED",
        "aborted",
      ],
      ["a blocking limit", { terminal_reason: "blocking_limit" }, "NATIVE_LIMIT", "limit"],
      ["an API error reason", { terminal_reason: "api_error" }, "NATIVE_API_ERROR", "api-error"],
      ["an error flag", { is_error: true }, "NATIVE_API_ERROR", "api-error"],
      [
        "an execution error subtype",
        { subtype: "error_during_execution" },
        "NATIVE_API_ERROR",
        "api-error",
      ],
      ["a turn limit subtype", { subtype: "error_max_turns" }, "NATIVE_LIMIT", "limit"],
      [
        "a control-flow terminal reason",
        { terminal_reason: "stop_hook_prevented" },
        "NATIVE_TRANSPORT",
        "transport-error",
      ],
      [
        "permission denials",
        { permission_denials: [{ tool: "Bash" }] },
        "NATIVE_TRANSPORT",
        "transport-error",
      ],
      ["an unknown subtype", { subtype: "mystery" }, "NATIVE_TRANSPORT", "transport-error"],
    ];
    it.effect.each(failures)("%s beats a success-looking envelope", ([, changes, code, terminal]) =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* rig.emit(resultEvent(changes));
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe(code);
        expect(outcome.native.terminal).toBe(terminal);
        expect(outcome.artifact).toBeNull();
        // The child may still be running: it is stopped, never waited on.
        expect(rig.log).toContain("kill");
        expect(outcome.native.localStop).toBe("confirmed-owned-resources");
      }),
    );
    it.effect("empty and truncated normal output cannot become a clean review", () =>
      Effect.gen(function* () {
        for (const changes of [{ result: "" }, { result: '{"role":"discovery","candidates":[' }]) {
          const { rig, fiber } = yield* open();
          yield* activate(rig);
          yield* rig.emit(resultEvent(changes));
          const outcome = yield* Fiber.join(fiber);
          expect(outcome.failure?.code).toBe("INVALID_OUTPUT");
          expect(outcome.native.terminal).toBe("normal");
          expect(outcome.artifact).toBeNull();
        }
      }),
    );
    it.effect("structured output wins and private reflections in the artifact are rejected", () =>
      Effect.gen(function* () {
        const structured = yield* open();
        yield* activate(structured.rig);
        yield* structured.rig.emit(resultEvent({ result: "ignored", structured_output: artifact }));
        expect((yield* Fiber.join(structured.fiber)).artifact).toEqual(artifact);
        const reflected = yield* open();
        yield* activate(reflected.rig);
        yield* reflected.rig.emit(
          resultEvent({ result: JSON.stringify({ ...artifact, narrative: `see ${TOKEN}` }) }),
        );
        const outcome = yield* Fiber.join(reflected.fiber);
        expect(outcome.failure?.code).toBe("PRIVATE_VALUE_REFLECTION");
        expect(outcome.artifact).toBeNull();
        expectNoPrivateValue(outcome);
      }),
    );
    it.effect("only whitelisted numeric accounting is retained", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* rig.emit(
          resultEvent({
            usage: {
              input_tokens: -1,
              output_tokens: 1.5,
              cache_read_input_tokens: 4,
              total_cost_usd: 3,
            },
          }),
        );
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.usage).toEqual({ cache_read_input_tokens: 4 });
      }),
    );
  });
  describe("the private MCP surface", () => {
    it.effect("authenticates, bounds and closes the request grammar", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        expect((yield* rig.request(initializeBody, { authorization: "Bearer wrong" })).status).toBe(
          403,
        );
        expect(
          (yield* rig.request(initializeBody, { origin: "https://example.test" })).status,
        ).toBe(403);
        expect((yield* rig.request(initializeBody, { method: "GET" })).status).toBe(403);
        expect((yield* rig.request(initializeBody, { path: "/other" })).status).toBe(403);
        // Calls before protocol negotiation, malformed JSON and unknown fields never reach a tool.
        expect((yield* rig.request(toolCall(1))).status).toBe(403);
        expect((yield* rig.request("{")).status).toBe(400);
        expect((yield* rig.request({ ...initializeBody, extra: true })).status).toBe(400);
        expect(
          (yield* rig.request({ ...initializeBody, params: { protocolVersion: "1999-01-01" } }))
            .status,
        ).toBe(400);
        expect(
          (yield* rig.request({ jsonrpc: "2.0", method: "notifications/initialized" })).status,
        ).toBe(202);
        expect((yield* rig.request({ jsonrpc: "2.0", method: "other" })).status).toBe(400);
        const oversized = yield* rig.request("x", {
          body: Stream.fromIterable([new Uint8Array(256 * 1024 + 1)]),
        });
        expect(oversized.status).toBe(413);
        const split = yield* rig.request("", {
          body: Stream.fromIterable([
            encode(JSON.stringify(initializeBody).slice(0, 10)),
            encode(JSON.stringify(initializeBody).slice(10)),
          ]),
        });
        expect(split.status).toBe(200);
        expect(rig.invocations).toEqual([]);
        yield* Fiber.interrupt(fiber);
      }),
    );
    it.effect("tool admission is exactly the four names with closed arguments", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        const listed = yield* rig.request({ jsonrpc: "2.0", id: "list", method: "tools/list" });
        expect(
          ((listed.body?.result ?? { tools: [] }) as { tools: Array<{ name: string }> }).tools.map(
            (tool) => tool.name,
          ),
        ).toEqual(["snapshot_read", "snapshot_search", "check_request", "finding_submit"]);
        expect((yield* rig.request(toolCall(1, "EndConversation"))).status).toBe(403);
        expect((yield* rig.request(toolCall(2, "shell"))).status).toBe(403);
        expect((yield* rig.request(toolCall(3, "snapshot_read", { extra: "field" }))).status).toBe(
          400,
        );
        expect((yield* rig.request(toolCall("bad id\n"))).status).toBe(400);
        expect((yield* rig.request(toolCall(ENDPOINT))).status).toBe(400);
        expect(
          (yield* rig.request({
            ...toolCall(4),
            params: { name: "snapshot_read", arguments: {}, extra: 1 },
          })).status,
        ).toBe(400);
        expect(rig.invocations).toEqual([]);
        yield* Fiber.interrupt(fiber);
      }),
    );
    it.effect("replays identical IDs, conflicts changed arguments and bounds unique IDs", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        const first = yield* rig.request(toolCall("same"));
        expect(first.status).toBe(200);
        const replay = yield* rig.request(toolCall("same"));
        expect(replay).toEqual(first);
        expect(rig.invocations).toEqual(["snapshot.read"]);
        expect(
          (yield* rig.request(toolCall("same", "snapshot_read", { path: "other.ts" }))).status,
        ).toBe(409);
        for (let index = 1; index < 128; index++)
          expect((yield* rig.request(toolCall(`id-${index}`))).status).toBe(200);
        expect((yield* rig.request(toolCall("one-too-many"))).status).toBe(429);
        // An accepted duplicate still replays after the limit.
        expect((yield* rig.request(toolCall("same"))).status).toBe(200);
        expect(rig.invocations).toHaveLength(128);
        yield* Fiber.interrupt(fiber);
      }),
    );
    it.effect("tool output beyond one MiB fails the session closed", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({ toolOutput: { text: "a".repeat(1024 * 1024) } });
        yield* activate(rig);
        expect((yield* rig.request(toolCall(1))).status).toBe(400);
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("OUTPUT_LIMIT");
        expect((yield* rig.request(toolCall(2))).status).toBe(403);
      }),
    );
    it.effect("repository text may mention a host path but never an engine-allocated value", () =>
      Effect.gen(function* () {
        const mentions = yield* open({ toolOutput: { text: "docs live under /fixture/os-home" } });
        yield* activate(mentions.rig);
        expect((yield* mentions.rig.request(toolCall(1))).status).toBe(200);
        yield* Fiber.interrupt(mentions.fiber);
        const reflects = yield* open({ toolOutput: { text: `leaked ${TOKEN}` } });
        yield* activate(reflects.rig);
        expect((yield* reflects.rig.request(toolCall(1))).status).toBe(400);
        yield* Fiber.interrupt(reflects.fiber);
      }),
    );
    it.effect("serializes registered tool work", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({ holdTool: true });
        yield* activate(rig);
        const first = yield* Effect.forkChild(rig.request(toolCall(1)));
        yield* Deferred.await(rig.toolEntered);
        const second = yield* Effect.forkChild(rig.request(toolCall(2)));
        yield* Effect.yieldNow;
        expect(rig.invocations).toEqual(["snapshot.read"]);
        yield* Deferred.succeed(rig.toolRelease, undefined);
        expect((yield* Fiber.join(first)).status).toBe(200);
        expect((yield* Fiber.join(second)).status).toBe(200);
        expect(rig.invocations).toHaveLength(2);
        yield* Fiber.interrupt(fiber);
      }),
    );
  });
  describe("cancellation, ending and disposal", () => {
    it.effect("cancels in-flight tool work and stops only the captured child", () =>
      Effect.gen(function* () {
        const controller = new AbortController();
        const { rig, fiber } = yield* open({ holdTool: true, signal: controller.signal });
        yield* activate(rig);
        const call = yield* Effect.forkChild(rig.request(toolCall(1)));
        yield* Deferred.await(rig.toolEntered);
        controller.abort();
        const outcome = yield* Fiber.join(fiber);
        yield* Deferred.await(rig.toolInterrupted);
        expect(outcome.failure?.code).toBe("CANCELLED");
        expect(outcome.artifact).toBeNull();
        expect(outcome.native).toMatchObject({
          terminal: "not-observed",
          localStop: "confirmed-owned-resources",
          toolsSettled: true,
        });
        expect(rig.log.filter((entry) => entry === "kill")).toHaveLength(1);
        expect((yield* Fiber.join(call)).status).toBe(400);
        expect((yield* rig.request(toolCall(2))).status).toBe(403);
      }),
    );
    it.effect("enforces the task deadline with the Effect clock", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* TestClock.adjust("89 seconds");
        yield* Effect.yieldNow;
        expect(rig.log).not.toContain("kill");
        yield* TestClock.adjust("1 second");
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("TIME_LIMIT");
        expect(outcome.native.localStop).toBe("confirmed-owned-resources");
      }),
    );
    it.effect("a child exiting before any terminal result is a transport failure", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({ exitOnKill: false });
        yield* activate(rig);
        yield* Deferred.succeed(rig.childExit, { exitCode: 0, signal: null });
        yield* TestClock.adjust("1 second");
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure?.code).toBe("NATIVE_TRANSPORT");
        expect(outcome.native.childExited).toBe(true);
        // The exit was already observed, so the dead child is not signalled again.
        expect(rig.log).not.toContain("kill");
      }),
    );
    it.effect("a child exiting after its terminal output keeps that valid result", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({ exitOnKill: false });
        yield* activate(rig);
        yield* rig.emit(resultEvent());
        yield* Deferred.succeed(rig.childExit, { exitCode: 0, signal: null });
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.failure).toBeNull();
        expect(outcome.native.localStop).toBe("confirmed-owned-resources");
      }),
    );
    it.effect("inherited pipes that never close do not delay the captured child's exit", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* rig.emit(resultEvent());
        const outcome = yield* Fiber.join(fiber);
        // stdout was never ended by the runtime; only our explicit stream close finished it.
        expect(outcome.failure).toBeNull();
        expect(rig.log.indexOf("kill")).toBeLessThan(rig.log.indexOf("removeOwnedDirectory"));
        expect(outcome.native.disposalDeadlineExceeded).toBe(false);
      }),
    );
    it.effect("an unconfirmed child keeps uncertainty and capacity until it later exits", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({ exitOnKill: false });
        yield* activate(rig);
        yield* rig.emit(resultEvent());
        // The valid result is provisional while the captured child cannot be stopped.
        yield* TestClock.adjust("4999 millis");
        yield* Effect.yieldNow;
        expect(fiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.artifact).toBeNull();
        expect(outcome.failure).toMatchObject({
          code: "NATIVE_DISPOSAL_UNCONFIRMED",
          retry: "uncertain",
        });
        expect(outcome.native).toMatchObject({
          localStop: "unknown",
          childExited: false,
          endpointClosed: true,
          streamsClosed: true,
          toolsSettled: true,
          disposalDeadlineExceeded: true,
          terminal: "normal",
        });
        // The scheduler slot is still held and the directory is retained for the application scope.
        expect(rig.log).not.toContain("removeOwnedDirectory");
        expect(rig.recorded.at(-1)).toMatchObject({
          phase: "disposed",
          disposalDeadlineExceeded: true,
        });
        // A later acknowledgement is recorded as new evidence and finally releases the sink.
        yield* Deferred.succeed(rig.childExit, { exitCode: null, signal: "SIGKILL" });
        yield* Deferred.await(rig.stopped);
        expect(rig.recorded.at(-1)).toMatchObject({
          phase: "disposed",
          childExited: true,
          disposalDeadlineExceeded: true,
        });
        expect(rig.log.slice(-2)).toEqual(["removeOwnedDirectory", "record:disposed"]);
      }),
    );
    it.effect("interrupting the caller still seals and disposes the owned resources", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* activate(rig);
        yield* Fiber.interrupt(fiber);
        yield* Deferred.await(rig.stopped);
        expect(rig.log).toContain("kill");
        expect(rig.log).toContain("closeEndpoint");
        // Nobody else will report the stop, so the owned-resource fiber records it.
        expect(rig.recorded.at(-1)).toMatchObject({
          phase: "disposed",
          childExited: true,
          disposalDeadlineExceeded: false,
        });
        expect((yield* rig.request(toolCall(1))).status).toBe(403);
      }),
    );
    it.effect("an unkillable child with a failing result stays uncertain until the deadline", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({ exitOnKill: false });
        yield* activate(rig);
        yield* rig.emit(resultEvent({ is_error: true }));
        yield* TestClock.adjust("5 seconds");
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.native.localStop).toBe("unknown");
        expect(outcome.native.disposalDeadlineExceeded).toBe(true);
        expect(outcome.failure?.retry).toBe("uncertain");
      }),
    );
    const stepFailures: ReadonlyArray<
      [string, NonNullable<RigOptions["closeFailure"]>, Partial<C.NativeExecutionFacts>]
    > = [
      [
        "a failing closeEndpoint",
        { effect: "closeEndpoint", mode: "fail" },
        { endpointClosed: false },
      ],
      [
        "a defect in closeEndpoint",
        { effect: "closeEndpoint", mode: "die" },
        { endpointClosed: false },
      ],
      [
        "a failing closeStreams",
        { effect: "closeStreams", mode: "fail" },
        { streamsClosed: false },
      ],
      [
        "a failing kill of the captured child",
        { effect: "kill", mode: "fail" },
        { childExited: false },
      ],
      [
        "a failing removeOwnedDirectory",
        { effect: "removeOwnedDirectory", mode: "fail" },
        { childExited: true },
      ],
    ];
    it.effect.each(stepFailures)(
      "%s is never reported as confirmed and never releases capacity",
      ([, closeFailure, facts]) =>
        Effect.gen(function* () {
          const { rig, fiber } = yield* open({ closeFailure });
          yield* activate(rig);
          yield* rig.emit(resultEvent());
          const outcome = yield* Fiber.join(fiber);
          expect(outcome.artifact).toBeNull();
          expect(outcome.failure).toMatchObject({
            code: "NATIVE_DISPOSAL_UNCONFIRMED",
            retry: "uncertain",
          });
          expect(outcome.native).toMatchObject({ ...facts, disposalDeadlineExceeded: false });
          // The failed step was an owned handle, so the sink's slot is never released.
          yield* TestClock.adjust("10 seconds");
          expect(yield* Deferred.isDone(rig.stopped)).toBe(false);
          expect(rig.recorded.at(-1)).toMatchObject({ phase: "disposed", ...facts });
          // Owned data is deleted only after every handle was confirmed, so only that step is attempted.
          expect(rig.log.includes("attempt:removeOwnedDirectory")).toBe(
            closeFailure.effect === "removeOwnedDirectory",
          );
          expect(rig.log).not.toContain("removeOwnedDirectory");
        }),
    );
    it.effect("a failing input close still stops the captured child and confirms the stop", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({
          closeFailure: { effect: "closeInput", mode: "fail" },
        });
        yield* activate(rig);
        yield* rig.emit(resultEvent());
        const outcome = yield* Fiber.join(fiber);
        expect(rig.log).toContain("kill");
        expect(outcome.failure).toBeNull();
        yield* Deferred.await(rig.stopped);
      }),
    );
    it.effect("tool work that cannot be cancelled holds the stop open past the deadline", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open({ uncancellableTool: true });
        yield* activate(rig);
        const call = yield* Effect.forkChild(rig.request(toolCall(1)));
        yield* Deferred.await(rig.toolEntered);
        yield* rig.emit(resultEvent());
        yield* TestClock.adjust("5 seconds");
        const outcome = yield* Fiber.join(fiber);
        expect(outcome.native).toMatchObject({ toolsSettled: false, localStop: "unknown" });
        expect(outcome.failure?.code).toBe("NATIVE_DISPOSAL_UNCONFIRMED");
        expect(yield* Deferred.isDone(rig.stopped)).toBe(false);
        yield* Deferred.succeed(rig.toolRelease, undefined);
        yield* Deferred.await(rig.stopped);
        expect(rig.recorded.at(-1)).toMatchObject({ phase: "disposed", toolsSettled: true });
        yield* Fiber.await(call);
      }),
    );
    describe("a caller interrupted while concluding", () => {
      it.effect("still has its disposal fact persisted exactly once (terminal write pending)", () =>
        Effect.gen(function* () {
          const { rig, fiber } = yield* open({ gateTerminal: true });
          yield* activate(rig);
          yield* rig.emit(resultEvent());
          yield* Deferred.await(rig.terminalReceived);
          yield* Fiber.interrupt(fiber);
          yield* Deferred.await(rig.stopped);
          expect(phases(rig).filter((phase) => phase === "disposed")).toHaveLength(1);
          expect(rig.recorded.at(-1)).toMatchObject({
            phase: "disposed",
            childExited: true,
            endpointClosed: true,
            toolsSettled: true,
            streamsClosed: true,
            disposalDeadlineExceeded: false,
          });
        }),
      );
      it.effect("still has its disposal fact persisted exactly once (stop wait pending)", () =>
        Effect.gen(function* () {
          const { rig, fiber } = yield* open({ exitOnKill: false });
          yield* activate(rig);
          yield* rig.emit(resultEvent());
          yield* Deferred.await(rig.terminalReceived);
          yield* TestClock.adjust("1 second");
          yield* Fiber.interrupt(fiber);
          // The child has not stopped: nothing is recorded as stopped and capacity stays held.
          expect(phases(rig)).not.toContain("disposed");
          expect(yield* Deferred.isDone(rig.stopped)).toBe(false);
          yield* Deferred.succeed(rig.childExit, { exitCode: null, signal: "SIGKILL" });
          yield* Deferred.await(rig.stopped);
          expect(phases(rig).filter((phase) => phase === "disposed")).toHaveLength(1);
          expect(rig.recorded.at(-1)).toMatchObject({ phase: "disposed", childExited: true });
        }),
      );
    });
  });
  it.effect(
    "distinct private canaries reflected through every protocol label are never retained",
    () =>
      Effect.gen(function* () {
        // Whole private literals only: a bare port number is not itself a private value of this boundary.
        const reflections = [
          ENDPOINT,
          TOKEN,
          DIRECTORY,
          CWD,
          "/fixture/claude",
          "/fixture/os-home",
          "/fixture/resolved/claude",
          "/fixture/config-dir",
        ];
        for (const canary of reflections) {
          // Initialization labels.
          const initialization = yield* open();
          yield* initialize(initialization.rig, { model: canary, claude_code_version: canary });
          const rejected = yield* Fiber.join(initialization.fiber);
          expect(rejected.failure?.code).toBe("NATIVE_INVENTORY_DENIED");
          expectNoPrivateValue(rejected);
          expectNoPrivateValue(
            initialization.rig.recorded.filter((fact) => fact.phase !== "prepared"),
          );
          // A later frame's model label, a correlation ID and tool arguments.
          const active = yield* open();
          yield* activate(active.rig);
          yield* active.rig.emit({ type: "assistant", message: { model: canary } });
          expect((yield* active.rig.request(toolCall(canary))).status).toBe(400);
          expect(
            (yield* active.rig.request(toolCall(1, "snapshot_read", { path: canary }))).status,
          ).toBe(400);
          expect(active.rig.invocations).toEqual([]);
          yield* active.rig.emit(resultEvent());
          const outcome = yield* Fiber.join(active.fiber);
          expect(outcome.failure).toBeNull();
          expect(outcome.actualModel).toBe("unknown");
          expectNoPrivateValue(outcome);
          expectNoPrivateValue(active.rig.recorded.filter((fact) => fact.phase !== "prepared"));
        }
      }),
  );
  it.effect("a tool refused by the engine's own validators replays as a denial", () =>
    Effect.gen(function* () {
      const { rig, fiber } = yield* open({ foreignEvidence: true });
      yield* activate(rig);
      const finding = {
        jsonrpc: "2.0",
        id: "foreign",
        method: "tools/call",
        params: {
          name: "finding_submit",
          arguments: {
            type: "production_defect",
            claim: "claim",
            conditions: "conditions",
            expected: "expected",
            path: "app.ts",
            line: 1,
            requirementIds: [],
            sourceArtifactIds: ["not-granted-to-this-task"],
          },
        },
      };
      const denied = yield* rig.request(finding);
      expect(denied.status).toBe(400);
      // The placeholder keeps a failed request from being retried under the same ID.
      const replay = yield* rig.request(finding);
      expect(replay.status).toBe(200);
      expect(JSON.stringify(replay.body)).toContain('"isError":true');
      expect(rig.invocations).toEqual(["finding.submit"]);
      yield* Fiber.interrupt(fiber);
    }),
  );
  describe("settlement is derived from persisted facts only", () => {
    it.effect("the same private canaries never reach any retained value", () =>
      Effect.gen(function* () {
        const { rig, fiber } = yield* open();
        yield* initialize(rig, { model: TOKEN });
        const outcome = yield* Fiber.join(fiber);
        expectNoPrivateValue(outcome);
        expectNoPrivateValue(rig.recorded.filter((fact) => fact.phase !== "prepared"));
        expect(rig.recorded[0]).toMatchObject({ phase: "prepared" });
        // The prepared fact intentionally carries the engine-measured private filesystem facts.
        expect(JSON.stringify(rig.recorded[0])).toContain("/fixture/resolved/claude");
      }),
    );
  });
});

describe("executable measurement", () => {
  it.effect(
    "hashes the real file, classifies its form and records only closed filesystem facts",
    () =>
      Effect.gen(function* () {
        const directory = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-native-measure-test-")),
        );
        const write = (name: string, bytes: Uint8Array) =>
          Effect.promise(async () => {
            const path = NodePath.join(directory, name);
            await NodeFSP.writeFile(path, bytes);
            return path;
          });
        try {
          const macho = Buffer.concat([
            Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
            Buffer.from("payload"),
          ]);
          const nativePath = yield* write("native", macho);
          const native = yield* Claude.measureNodeExecutable(nativePath);
          expect(native.form).toBe("native");
          expect(native.sha256).toBe(NodeCrypto.createHash("sha256").update(macho).digest("hex"));
          expect(native.facts.configuredExecutable).toBe(nativePath);
          expect(native.facts.sizeBytes).toBe(macho.byteLength);
          expect(
            (yield* Claude.measureNodeExecutable(
              yield* write("wrapper", encode("#!/bin/sh\nexec x\n")),
            )).form,
          ).toBe("wrapper");
          expect(
            (yield* Claude.measureNodeExecutable(yield* write("other", encode("data")))).form,
          ).toBe("unknown");
          // A symlink is resolved to its real file, and unsuitable targets fail with a fixed error.
          const link = NodePath.join(directory, "link");
          yield* Effect.promise(() => NodeFSP.symlink(nativePath, link));
          const linked = yield* Claude.measureNodeExecutable(link);
          expect(linked.facts.configuredExecutable).toBe(link);
          expect(linked.facts.resolvedExecutable).toBe(native.facts.resolvedExecutable);
          for (const bad of ["relative/claude", NodePath.join(directory, "missing"), directory])
            expect((yield* Effect.flip(Claude.measureNodeExecutable(bad))).code).toBe(
              "NATIVE_IDENTITY_CHANGED",
            );
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true }));
        }
      }),
  );
});
