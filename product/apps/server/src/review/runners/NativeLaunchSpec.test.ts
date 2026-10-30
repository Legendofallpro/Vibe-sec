import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Spec from "./NativeLaunchSpec.ts";
import * as Runner from "./ReviewRunner.ts";

const decodeSafe = Schema.decodeUnknownSync(C.NativeSafeIdentifier);
const decodeVersion = Schema.decodeUnknownSync(C.NativeRuntimeVersion);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeProviderInstanceId = Schema.decodeUnknownSync(C.ProviderInstanceId);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);

const DIGEST = "b".repeat(64);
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
  roles: ["discovery", "reporting"],
  inertEvents: ["system/status", "rate_limit_event"],
};
const task = (role: C.ReviewRole = "discovery") =>
  decodeTask({
    id: "task-1",
    reviewId: "review-1",
    role,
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
const resources: Spec.NativeLaunchResources = {
  directory: "/owned",
  cwd: "/owned/work",
  settingsPath: "/owned/settings.json",
  mcpPath: "/owned/mcp.json",
  endpoint: "http://127.0.0.1:41999/mcp",
  token: "tokencanary0123456789abcdef",
};
const expectation: Spec.NativeInitializationExpectation = {
  descriptor,
  cwd: "/owned/work",
  requestedModel: "requested-model",
  privateValues: [resources.endpoint, resources.token, resources.directory],
};
const init = (changes: Record<string, unknown> = {}) => ({
  type: "system",
  subtype: "init",
  claude_code_version: "2.1.295",
  cwd: "/owned/work",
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
const encode = (value: string) => new TextEncoder().encode(value);

describe("reviewed runtime descriptors", () => {
  it("the production list is immutable and empty", () => {
    expect(Spec.supportedRuntimeDescriptors).toEqual([]);
    expect(Object.isFrozen(Spec.supportedRuntimeDescriptors)).toBe(true);
    expect(
      Spec.selectRuntimeDescriptor(
        binding,
        "requested-model",
        "discovery",
        Spec.supportedRuntimeDescriptors,
      ),
    ).toBeNull();
  });
  it("selects only the exact version, artifact, model, role and contract", () => {
    const select = (
      changes: Partial<Runner.NativeTrustedHostConnection>,
      model = "requested-model",
      role: C.ReviewRole = "discovery",
    ) => Spec.selectRuntimeDescriptor({ ...binding, ...changes }, model, role, [descriptor]);
    expect(select({})).toBe(descriptor);
    expect(select({ expectedRuntimeVersion: decodeVersion("2.1.296") })).toBeNull();
    expect(select({ executableDigest: "c".repeat(64) })).toBeNull();
    expect(select({}, "other-model")).toBeNull();
    expect(select({}, "requested-model", "challenge")).toBeNull();
    // No minimum-version or alias comparison exists.
    expect(select({ expectedRuntimeVersion: decodeVersion("2.1.294") })).toBeNull();
  });
  it("an ambiguous reviewed set grants nothing", () => {
    expect(
      Spec.selectRuntimeDescriptor(binding, "requested-model", "discovery", [
        descriptor,
        { ...descriptor, id: decodeSafe("descriptor-2") },
      ]),
    ).toBeNull();
  });
  it("admits only the reviewed host and a measured native artifact", () => {
    const measured = { sha256: DIGEST, form: "native" as const };
    const host = { platform: "darwin", arch: "arm64" };
    expect(Spec.descriptorAdmitsHost(descriptor, host, measured)).toBe(true);
    expect(Spec.descriptorAdmitsHost(descriptor, host, { ...measured, form: "wrapper" })).toBe(
      false,
    );
    expect(Spec.descriptorAdmitsHost(descriptor, host, { ...measured, form: "unknown" })).toBe(
      false,
    );
    expect(
      Spec.descriptorAdmitsHost(descriptor, host, { ...measured, sha256: "c".repeat(64) }),
    ).toBe(false);
    expect(
      Spec.descriptorAdmitsHost(descriptor, { platform: "linux", arch: "arm64" }, measured),
    ).toBe(false);
    expect(
      Spec.descriptorAdmitsHost(descriptor, { platform: "darwin", arch: "x64" }, measured),
    ).toBe(false);
  });
});

describe("the fixed launch builder", () => {
  it("builds one closed argv and an allowlisted environment with no private value in argv", () => {
    const plan = Spec.buildLaunch(binding, task(), descriptor, resources);
    expect(plan.executable).toBe("/fixture/claude");
    expect(plan.argv.slice(0, 6)).toEqual([
      "--print",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
    ]);
    expect(plan.argv).toEqual(
      expect.arrayContaining([
        "--restricted",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--permission-mode",
        "dontAsk",
      ]),
    );
    expect(plan.argv[plan.argv.indexOf("--tools") + 1]).toBe("");
    expect(plan.argv[plan.argv.indexOf("--settings") + 1]).toBe(resources.settingsPath);
    expect(plan.argv[plan.argv.indexOf("--mcp-config") + 1]).toBe(resources.mcpPath);
    expect(plan.argv.at(-2)).toBe("--model");
    expect(plan.argv.at(-1)).toBe("requested-model");
    expect(plan.env).toMatchObject({
      HOME: "/fixture/os-home",
      CLAUDE_CONFIG_DIR: "/fixture/config-dir",
      PATH: "/usr/bin:/bin",
      TMPDIR: "/owned",
    });
    for (const forbidden of [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "HTTPS_PROXY",
      "NODE_OPTIONS",
    ])
      expect(plan.env).not.toHaveProperty(forbidden);
    expect(JSON.stringify([plan.argv, plan.env])).not.toContain(resources.token);
    expect(JSON.stringify([plan.argv, plan.env])).not.toContain(resources.endpoint);
  });
  it("embeds only the assigned role's output schema and no task-specific value", () => {
    const prompt = (role: C.ReviewRole) => {
      const plan = Spec.buildLaunch(binding, task(role), descriptor, resources);
      return plan.argv[plan.argv.indexOf("--system-prompt") + 1]!;
    };
    expect(prompt("discovery")).toContain("reviewedPaths");
    expect(prompt("discovery")).not.toContain("narrative");
    expect(prompt("reporting")).toContain("narrative");
    for (const text of [prompt("discovery"), Spec.bootstrapMessage("discovery")])
      for (const value of ["task-1", "review-1", "snapshot-1", "/owned", resources.token])
        expect(text).not.toContain(value);
  });
  it("selects a bounded triage object without changing ordinary investigation instructions", () => {
    const ordinary = Spec.buildLaunch(binding, task("investigation"), descriptor, resources);
    const triage = Spec.buildLaunch(binding, task("investigation"), descriptor, resources, true);
    const prompt = (plan: Spec.NativeLaunchPlan) =>
      plan.argv[plan.argv.indexOf("--system-prompt") + 1]!;
    expect(prompt(ordinary)).toContain('"findingId"');
    expect(prompt(ordinary)).not.toContain('"candidateIds"');
    expect(prompt(triage)).toContain('"candidateIds"');
    expect(prompt(triage)).not.toContain('"findingId"');
  });
  it("writes the private MCP file with the bearer only in the document", () => {
    const plan = Spec.buildLaunch(binding, task(), descriptor, resources);
    expect(Spec.mcpDocument(plan)).toEqual({
      mcpServers: {
        review: {
          type: "http",
          url: resources.endpoint,
          headers: { Authorization: `Bearer ${resources.token}` },
        },
      },
    });
    expect(Spec.settingsDocument).toMatchObject({
      disableAllHooks: true,
      autoMemoryEnabled: false,
    });
  });
});

describe("initialization validation", () => {
  it.effect("accepts exactly the reviewed runtime, model, directory and inventory", () =>
    Effect.gen(function* () {
      expect(yield* Spec.validateTrustedInitialization(init(), expectation)).toEqual({
        observedRuntimeVersion: "2.1.295",
        actualModel: "reported-model",
        cwdMatched: true,
        inventoryMatched: true,
        mcpSource: "dynamic",
      });
    }),
  );
  const rejected: ReadonlyArray<[string, Record<string, unknown>]> = [
    ["EndConversation", { tools: [...Spec.operationalTools, "EndConversation"] }],
    [
      "a renamed tool",
      { tools: [...Spec.operationalTools.slice(1), "mcp__review__snapshot_remove"] },
    ],
    [
      "a foreign MCP prefix",
      { tools: Spec.operationalTools.map((name) => name.replace("review", "other")) },
    ],
    [
      "a static MCP source",
      { mcp_servers: [{ name: "review", status: "connected", source: "project" }] },
    ],
    [
      "a pending server",
      { mcp_servers: [{ name: "review", status: "pending", source: "dynamic" }] },
    ],
    ["slash commands", { slash_commands: ["/help"] }],
    ["another directory", { cwd: "/elsewhere" }],
    ["an unreviewed version", { claude_code_version: "2.1.296" }],
    ["a version that is not a closed triple", { claude_code_version: "2.1" }],
    ["an unmapped model", { model: "other-model" }],
    ["a reflected token model", { model: "tokencanary0123456789abcdef" }],
    ["a path model", { model: "/owned/work" }],
    ["a missing field", { tools: undefined }],
  ];
  it.effect.each(rejected)("rejects %s", ([, changes]) =>
    Effect.gen(function* () {
      expect(
        (yield* Effect.flip(Spec.validateTrustedInitialization(init(changes), expectation))).code,
      ).toBe("NATIVE_INVENTORY_DENIED");
    }),
  );
  it.effect("evaluation is total and reports only validated observations", () =>
    Effect.gen(function* () {
      const garbage = yield* Spec.evaluateInitialization({ nonsense: true }, expectation);
      expect(garbage).toEqual({
        accepted: false,
        observedRuntimeVersion: null,
        actualModel: null,
        cwdMatched: null,
        inventoryMatched: null,
        mcpSource: null,
      });
      const unsafe = yield* Spec.evaluateInitialization(
        init({ model: "/owned/work", claude_code_version: "x" }),
        expectation,
      );
      expect(unsafe).toMatchObject({
        accepted: false,
        observedRuntimeVersion: null,
        actualModel: "unknown",
      });
      const other = yield* Spec.evaluateInitialization(init({ model: "other-model" }), expectation);
      expect(other).toMatchObject({
        accepted: false,
        actualModel: "other-model",
        inventoryMatched: true,
      });
    }),
  );
});

describe("provider-reported labels", () => {
  const privateValues = [resources.endpoint, resources.token, resources.directory, "/owned/work"];
  it("keeps only closed identifiers that do not reflect a private value", () => {
    expect(Spec.safeNativeLabel("claude-sonnet-4_5", privateValues)).toBe("claude-sonnet-4_5");
    for (const unsafe of [
      resources.endpoint,
      resources.token,
      `prefix-${resources.token}`,
      "/owned/work",
      "C:\\Users\\x",
      "\\\\host\\share",
      "https://example.test",
      "with space",
      "tab\t",
      "new\nline",
      "",
      "-leading",
      "a".repeat(257),
      "élan",
      42,
      null,
      undefined,
      { model: "x" },
    ])
      expect(Spec.safeNativeLabel(unsafe, privateValues)).toBeNull();
    expect(Spec.safeNativeLabel("a".repeat(256), privateValues)).toBe("a".repeat(256));
  });
});

describe("NDJSON framing", () => {
  it("returns complete lines across arbitrary chunk boundaries", () => {
    const framer = Spec.createNdjsonFramer();
    const bytes = encode('{"a":"é€😀"}\n{"b":2}\n');
    const cut = bytes.indexOf(0xe2) + 1;
    expect([
      ...framer.push(bytes.slice(0, 4)),
      ...framer.push(bytes.slice(4, cut)),
      ...framer.push(bytes.slice(cut)),
    ]).toEqual(['{"a":"é€😀"}', '{"b":2}']);
    expect(() => framer.finish()).not.toThrow();
  });
  it("rejects invalid UTF-8, an unterminated final line and bytes beyond the cumulative bound", () => {
    expect(() => Spec.createNdjsonFramer().push(new Uint8Array([0xff, 0x0a]))).toThrowError(
      expect.objectContaining({ code: "NATIVE_TRANSPORT" }),
    );
    const partial = Spec.createNdjsonFramer();
    partial.push(encode('{"a":1}'));
    expect(() => partial.finish()).toThrowError(
      expect.objectContaining({ code: "NATIVE_TRANSPORT" }),
    );
    const split = Spec.createNdjsonFramer();
    split.push(new Uint8Array([0xe2, 0x82]));
    expect(() => split.finish()).toThrowError(
      expect.objectContaining({ code: "NATIVE_TRANSPORT" }),
    );
    const bounded = Spec.createNdjsonFramer(8);
    bounded.push(encode("12345678"));
    expect(() => bounded.push(encode("9"))).toThrowError(
      expect.objectContaining({ code: "OUTPUT_LIMIT" }),
    );
    expect(() => Spec.parseNativeLine("[1]")).toThrowError(
      expect.objectContaining({ code: "NATIVE_TRANSPORT" }),
    );
  });
});

describe("terminal classification", () => {
  const success = {
    type: "result",
    subtype: "success",
    is_error: false,
    result: '{"role":"discovery"}',
  };
  it("a plain success is the only normal terminal and parses its artifact", () => {
    expect(Spec.classifyNativeResult(success)).toEqual({
      terminal: "normal",
      artifact: { role: "discovery" },
      usage: {},
    });
    expect(
      Spec.classifyNativeResult({
        ...success,
        terminal_reason: "completed",
        structured_output: { role: "reporting" },
      }),
    ).toMatchObject({
      terminal: "normal",
      artifact: { role: "reporting" },
    });
    expect(Spec.classifyNativeResult({ ...success, result: "{" })).toMatchObject({
      terminal: "normal",
      artifact: undefined,
    });
  });
  const explicit: ReadonlyArray<[Record<string, unknown>, string]> = [
    [{ stop_reason: "refusal" }, "refused"],
    [{ stop_reason: "max_tokens" }, "limit"],
    [{ stop_reason: "model_context_window_exceeded" }, "limit"],
    [{ terminal_reason: "aborted_streaming" }, "aborted"],
    [{ terminal_reason: "aborted_tools" }, "aborted"],
    [{ terminal_reason: "max_turns" }, "limit"],
    [{ terminal_reason: "budget_exhausted" }, "limit"],
    [{ terminal_reason: "model_error" }, "api-error"],
    [{ terminal_reason: "api_error" }, "api-error"],
    [{ is_error: true }, "api-error"],
    [{ subtype: "error_during_execution" }, "api-error"],
    [{ subtype: "error_max_turns" }, "limit"],
    [{ terminal_reason: "hook_stopped" }, "transport-error"],
    [{ terminal_reason: "tool_deferred" }, "transport-error"],
    [{ terminal_reason: "unknown_future_reason" }, "transport-error"],
    [{ subtype: "unknown" }, "transport-error"],
    [{ permission_denials: [{}] }, "transport-error"],
    [{ is_error: undefined }, "transport-error"],
  ];
  it.each(explicit)("explicit reason %j beats a success envelope as %s", (changes, terminal) => {
    expect(Spec.classifyNativeResult({ ...success, ...changes }).terminal).toBe(terminal);
  });
  it("reports only whitelisted non-negative safe integer counters", () => {
    expect(
      Spec.reportedNativeUsage({
        input_tokens: 1,
        output_tokens: 2,
        cache_creation_input_tokens: 3,
        cache_read_input_tokens: 4,
        total_cost_usd: 5,
        requests: 6,
      }),
    ).toEqual({
      input_tokens: 1,
      output_tokens: 2,
      cache_creation_input_tokens: 3,
      cache_read_input_tokens: 4,
    });
    expect(
      Spec.reportedNativeUsage({
        input_tokens: -1,
        output_tokens: 1.5,
        cache_read_input_tokens: 2 ** 60,
      }),
    ).toEqual({});
    expect(Spec.reportedNativeUsage([1, 2])).toEqual({});
    expect(Spec.reportedNativeUsage("1")).toEqual({});
  });
});

describe("event classification", () => {
  it("allows only the approved frames and the descriptor's reviewed inert metadata", () => {
    const kind = (event: C.JsonObject) => Spec.classifyNativeEvent(event, descriptor);
    expect(kind({ type: "system", subtype: "init" })).toBe("init");
    expect(kind({ type: "result" })).toBe("result");
    for (const type of ["assistant", "user", "stream_event"])
      expect(kind({ type })).toBe("traffic");
    expect(kind({ type: "system", subtype: "status" })).toBe("inert");
    expect(kind({ type: "rate_limit_event" })).toBe("inert");
    for (const event of [
      { type: "system", subtype: "other" },
      { type: "control_request" },
      { type: "hook_started" },
      { type: "auth_status" },
      { type: "task_started" },
      { type: "mystery" },
      {},
    ])
      expect(kind(event)).toBe("forbidden");
  });
  it("finds a reported model in either frame shape", () => {
    expect(Spec.reportedFrameModel({ type: "assistant", message: { model: "m" } })).toBe("m");
    expect(
      Spec.reportedFrameModel({ type: "stream_event", event: { message: { model: "n" } } }),
    ).toBe("n");
    expect(Spec.reportedFrameModel({ type: "user" })).toBeUndefined();
    expect(Spec.reportedFrameModel({ type: "assistant", message: "text" })).toBeUndefined();
  });
});

describe("the private MCP grammar", () => {
  const request = {
    method: "POST",
    path: "/mcp",
    origin: undefined,
    authorization: `Bearer ${resources.token}`,
  };
  it("authorizes one POST path with the exact bearer and no browser origin", () => {
    expect(Spec.isAuthorizedMcpRequest(request, resources.token)).toBe(true);
    expect(
      Spec.isAuthorizedMcpRequest({ ...request, authorization: "Bearer x" }, resources.token),
    ).toBe(false);
    expect(
      Spec.isAuthorizedMcpRequest({ ...request, authorization: undefined }, resources.token),
    ).toBe(false);
    expect(
      Spec.isAuthorizedMcpRequest({ ...request, origin: "https://x.test" }, resources.token),
    ).toBe(false);
    expect(Spec.isAuthorizedMcpRequest({ ...request, method: "GET" }, resources.token)).toBe(false);
    expect(Spec.isAuthorizedMcpRequest({ ...request, path: "/mcp/" }, resources.token)).toBe(false);
  });
  it("decodes a closed JSON-RPC request and bounds correlation IDs", () => {
    expect(Spec.parseMcpRequest(encode('{"jsonrpc":"2.0","id":1,"method":"ping"}'))).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
    });
    for (const bad of [
      '{"jsonrpc":"2.0","method":"ping","extra":1}',
      '{"jsonrpc":"1.0","method":"ping"}',
      "{",
      "",
    ])
      expect(() => Spec.parseMcpRequest(encode(bad))).toThrow();
    expect(() => Spec.parseMcpRequest(new Uint8Array([0x7b, 0xff, 0x7d]))).toThrow();
    expect(Spec.isSafeMcpId("call-1")).toBe(true);
    expect(Spec.isSafeMcpId(7)).toBe(true);
    for (const id of ["", "a\nb", "é", "x".repeat(257), 1.5, 2 ** 60])
      expect(Spec.isSafeMcpId(id)).toBe(false);
    expect(() =>
      Spec.parseMcpCall({ name: "snapshot_read", arguments: {}, extra: true }),
    ).toThrow();
    expect(Spec.parseMcpCall({ name: "snapshot_read", arguments: {} })).toEqual({
      name: "snapshot_read",
      arguments: {},
    });
    // MCP clients may attach protocol metadata; OpenCode sends its session ID there.
    expect(
      Spec.parseMcpCall({
        name: "snapshot_read",
        arguments: { path: "app.ts" },
        _meta: { "ai.opencode/sessionID": "ses_1" },
      }),
    ).toEqual({ name: "snapshot_read", arguments: { path: "app.ts" } });
    expect(() =>
      Spec.parseMcpCall({ name: "snapshot_read", arguments: {}, _meta: "not-an-object" }),
    ).toThrow();
  });
});
