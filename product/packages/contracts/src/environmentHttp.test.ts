import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import * as Capabilities from "./review/capabilities.ts";
import {
  EnvironmentHttpApi,
  ReviewConnectionCommand,
  ReviewExecutionCommand,
  ReviewSettingsQuery,
} from "./environmentHttp.ts";

import {
  EnvironmentAuthInvalidError,
  EnvironmentInternalError,
  EnvironmentOperationForbiddenError,
  EnvironmentRequestInvalidError,
  EnvironmentResourceNotFoundError,
  EnvironmentScopeRequiredError,
} from "./environmentHttp.ts";

const traceId = "trace-1";
const saveConnectionEndpoint = EnvironmentHttpApi.groups.reviews.endpoints.saveConnection;
type SaveConnectionPayload = (typeof saveConnectionEndpoint)["~Payload"];
// Runtime payload maps erase schema types; retain the endpoint's declared payload type here.
const saveConnectionPayload = Schema.Union(
  [...saveConnectionEndpoint.payload.values()].flatMap(({ schemas }) => schemas),
) as unknown as Schema.Codec<SaveConnectionPayload["Type"], SaveConnectionPayload["Encoded"]>;
const decodeSaveConnectionPayload = Schema.decodeUnknownSync(saveConnectionPayload);
const decodeStrictSaveConnectionPayload = Schema.decodeUnknownSync(saveConnectionPayload, {
  onExcessProperty: "error",
});
const encodeSaveConnectionPayload = Schema.encodeSync(saveConnectionPayload);
const trustedNativeCommand = {
  kind: "claude-native",
  nativeContract: "native-trusted-host-v1",
  providerInstanceId: "claude-work",
  expectedRuntimeVersion: "2.1.295",
  label: "Work native",
} as const;
const legacyNativeCommand = {
  kind: "claude-native",
  label: "Old strict",
  executable: "/fixture/claude",
  home: "/fixture/home",
  runtimeVersion: "old-runtime",
  executableDigest: "a".repeat(64),
} as const;

describe("review connection HTTP payload", () => {
  it("roundtrips an exact T3 instance command and rejects private authority under default decoding", () => {
    const connection = {
      kind: "t3-provider",
      providerInstanceId: "opencode-work",
      reviewProfileId: "opencode-2-review-v1",
      nativeContract: "native-trusted-host-v1",
      label: "T3 review",
    };
    expect(decodeSaveConnectionPayload({ connection })).toEqual({ connection });
    for (const extra of [
      { bindingIdentity: "a".repeat(64) },
      { continuationKey: "private-continuation" },
      { endpoint: "https://private.invalid" },
      { executable: "/private/bin" },
      { secret: "private-key" },
      { options: {} },
      { nativeContract: "future" },
    ])
      expect(() =>
        decodeSaveConnectionPayload({ connection: { ...connection, ...extra } }),
      ).toThrow();
  });
  it("roundtrips the valid trusted command through the default nested endpoint decoder", () => {
    const payload = { connection: trustedNativeCommand };
    const decoded = decodeSaveConnectionPayload(JSON.parse(JSON.stringify(payload)));
    expect(decoded).toEqual(payload);
    expect(encodeSaveConnectionPayload(decoded)).toEqual(payload);
  });

  it.each([
    ["executable", { executable: "/fixture/private-command-canary" }],
    ["home", { home: "/fixture/private-home-canary" }],
    ["secret", { secret: "private-token-canary" }],
    ["options", { options: {} }],
  ])(
    "rejects forbidden trusted command %s under default endpoint decoding",
    (_field, extension) => {
      expect(() =>
        decodeSaveConnectionPayload({ connection: { ...trustedNativeCommand, ...extension } }),
      ).toThrow();
    },
  );

  it.each([
    [
      "trusted marker with only legacy fields",
      { ...legacyNativeCommand, nativeContract: "native-trusted-host-v1" },
    ],
    [
      "unknown marker with legacy and trusted selector fields",
      {
        ...legacyNativeCommand,
        nativeContract: "future",
        providerInstanceId: "claude-work",
        expectedRuntimeVersion: "2.1.295",
      },
    ],
    ["null marker with legacy fields", { ...legacyNativeCommand, nativeContract: null }],
    [
      "trusted marker with a direct kind",
      {
        kind: "anthropic-messages",
        label: "Direct",
        endpoint: "https://example.invalid",
        nativeContract: "native-trusted-host-v1",
      },
    ],
  ])("refuses %s instead of projecting away its contract", (_name, connection) => {
    expect(() => decodeSaveConnectionPayload({ connection })).toThrow();
  });

  it("preserves the complete unmarked legacy command without a contract default", () => {
    const decoded = decodeSaveConnectionPayload({ connection: legacyNativeCommand });
    expect(decoded).toEqual({ connection: legacyNativeCommand });
    expect(encodeSaveConnectionPayload(decoded)).toEqual({ connection: legacyNativeCommand });
    expect(Object.hasOwn(decoded.connection, "nativeContract")).toBe(false);
    expect(
      decodeSaveConnectionPayload({
        connection: { ...legacyNativeCommand, historicalExtension: true },
      }),
    ).toEqual({ connection: legacyNativeCommand });
    expect(() =>
      decodeStrictSaveConnectionPayload({
        connection: { ...legacyNativeCommand, historicalExtension: true },
      }),
    ).toThrow();
  });

  it.each([
    {
      kind: "chat-completions",
      dialect: "openai-strict",
      label: "Chat",
      endpoint: "https://example.invalid/chat",
    },
    { kind: "anthropic-messages", label: "Messages", endpoint: "https://example.invalid/messages" },
    { kind: "openai-responses", label: "Responses", endpoint: "https://example.invalid/responses" },
  ])("retains unmarked $kind projection and caller-requested strictness", (connection) => {
    expect(
      decodeSaveConnectionPayload({ connection: { ...connection, historicalExtension: true } }),
    ).toEqual({ connection });
    expect(() =>
      decodeStrictSaveConnectionPayload({
        connection: { ...connection, historicalExtension: true },
      }),
    ).toThrow();
  });
});

describe("environment HTTP errors", () => {
  it("native contract owner command selects an instance without accepting private host inputs", () => {
    const command = {
      kind: "claude-native",
      nativeContract: "native-trusted-host-v1",
      providerInstanceId: "claude-work",
      expectedRuntimeVersion: "2.1.295",
      label: "Work native",
    };
    const decode = Schema.decodeUnknownSync(ReviewConnectionCommand, { onExcessProperty: "error" });
    expect(decode(command)).toEqual(command);
    for (const invalid of [
      { executable: "/private/bin" },
      { secret: "private-token" },
      { nativeContract: "future" },
      { providerInstanceId: "remote/path" },
      { expectedRuntimeVersion: "https://private.invalid" },
      { options: {} },
    ])
      expect(() => decode({ ...command, ...invalid })).toThrow();
    const legacy = {
      kind: "claude-native",
      label: "Old strict",
      executable: "/fixture/claude",
      home: "/fixture/home",
      runtimeVersion: "old-runtime",
      executableDigest: "a".repeat(64),
    };
    expect(decode(legacy)).toEqual(legacy);
    expect(Object.hasOwn(decode(legacy), "nativeContract")).toBe(false);
  });
  // A client squashes the cause and shows `message`; an empty one becomes a generic
  // "The environment request failed." that names nothing the reader can act on.
  it("each carries a message that names its reason", () => {
    const errors = [
      new EnvironmentRequestInvalidError({
        code: "invalid_request",
        reason: "invalid_command",
        traceId,
      }),
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "missing_credential",
        traceId,
      }),
      new EnvironmentScopeRequiredError({
        code: "insufficient_scope",
        requiredScope: "orchestration:read",
        traceId,
      }),
      new EnvironmentOperationForbiddenError({
        code: "operation_forbidden",
        reason: "current_session_revoke_not_allowed",
        traceId,
      }),
      new EnvironmentResourceNotFoundError({
        code: "not_found",
        reason: "thread_not_found",
        traceId,
      }),
      new EnvironmentInternalError({
        code: "internal_error",
        reason: "orchestration_snapshot_failed",
        traceId,
      }),
    ] as const;
    const details = [
      "invalid_command",
      "missing_credential",
      "orchestration:read",
      "current_session_revoke_not_allowed",
      "thread_not_found",
      "orchestration_snapshot_failed",
    ];
    errors.forEach((error, index) => {
      expect(error.message).toContain(details[index]);
    });
  });
});

// The default owner decoder must select the explicit dialect before legacy projection.
it("DeepSeek owner payload retains its declaration and rejects excess input under default decoding", () => {
  const connection = {
    kind: "chat-completions",
    dialect: "deepseek-nonthinking-json-v1",
    label: "DeepSeek",
    endpoint: "https://api.deepseek.com/beta/chat/completions",
  };
  expect(() => decodeSaveConnectionPayload({ connection })).not.toThrow();
  expect(decodeSaveConnectionPayload({ connection })).toEqual({ connection });
  for (const extra of [
    { dialect: "future" },
    { secret: "private" },
    { thinking: { type: "enabled" } },
    { endpoint: "https://api.deepseek.com/chat/completions" },
    { nativeContract: "native-trusted-host-v1" },
  ])
    expect(() =>
      decodeSaveConnectionPayload({ connection: { ...connection, ...extra } }),
    ).toThrow();
});

it("OpenRouter owner payload preserves requested routing through default decoding", () => {
  for (const routing of [
    { selection: "router-selected" },
    { selection: "only", providerSlug: "Provider/region-1" },
  ]) {
    const connection = {
      kind: "chat-completions",
      dialect: "openrouter-strict-v1",
      label: "OpenRouter",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      routing,
    };
    expect(decodeSaveConnectionPayload({ connection })).toEqual({ connection });
    for (const extra of [
      { n: 1 },
      { provider: {} },
      { allow_fallbacks: true },
      { tools: [] },
      { routing: { ...routing, allow_fallbacks: true } },
    ])
      expect(() =>
        decodeSaveConnectionPayload({ connection: { ...connection, ...extra } }),
      ).toThrow();
  }
});

it.each([
  undefined,
  null,
  {},
  { selection: "only" },
  { selection: "router-selected", providerSlug: "x" },
  { selection: "only", providerSlug: "a//b" },
  { selection: "only", providerSlug: "a/../b" },
  { selection: "only", providerSlug: "https://provider" },
  { selection: "only", providerSlug: "a:b" },
  { selection: "only", providerSlug: "/a" },
  { selection: "only", providerSlug: "a/" },
  { selection: "only", providerSlug: "a b" },
  { selection: "only", providerSlug: "a".repeat(257) },
])("OpenRouter default owner decoder rejects malformed routing %j", (routing) => {
  expect(() =>
    decodeSaveConnectionPayload({
      connection: {
        kind: "chat-completions",
        dialect: "openrouter-strict-v1",
        label: "Router",
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        routing,
      },
    }),
  ).toThrow();
});

it("DeepSeek rejects a requested OpenRouter routing field without downgrading", () => {
  expect(() =>
    decodeSaveConnectionPayload({
      connection: {
        kind: "chat-completions",
        dialect: "deepseek-nonthinking-json-v1",
        label: "DeepSeek",
        endpoint: "https://api.deepseek.com/beta/chat/completions",
        routing: { selection: "router-selected" },
      },
    }),
  ).toThrow();
});

it("capability inspection endpoint carries only the closed current selection and public summary", () => {
  const endpoint = EnvironmentHttpApi.groups.reviews.endpoints.connectionCapabilities;
  expect(endpoint.method).toBe("GET");
  expect(endpoint.path).toBe("/api/reviews/settings/connections/:id/capabilities");
  const query = endpoint.query as typeof Capabilities.CapabilityInspectionQuery;
  const decode = Schema.decodeUnknownSync(query);
  expect(decode({ model: "vendor/exact-model", role: "challenge" })).toEqual({
    model: "vendor/exact-model",
    role: "challenge",
  });
  expect(() =>
    decode({ model: "vendor/exact-model", role: "challenge", status: "validated" }),
  ).toThrow();
});

const decodePreparedExecutionCommand = Schema.decodeUnknownSync(ReviewExecutionCommand);
const encodePreparedExecutionCommand = Schema.encodeSync(ReviewExecutionCommand);
const decodePreparationSettingsQuery = Schema.decodeUnknownSync(ReviewSettingsQuery);
it("preparation_commands_and_projection_are_closed_and_preserve_explicit_version", () => {
  const selection = {
    mode: "trusted-static-host-v1",
    installationId: "installation",
    rulesId: "rules",
    modelInputPolicy: "closed-model-text-v1",
    trustAcknowledgement: {
      contractId: "trusted-host-secret-preparation-v1",
      contractDigest: "a".repeat(64),
    },
  };
  const command = { schemaVersion: 2, runtime: null, scripts: false, secretPreparation: selection };
  const decoded = decodePreparedExecutionCommand(command);
  expect(decoded).toEqual(command);
  expect(encodePreparedExecutionCommand(decoded)).toEqual(command);
  expect(decodePreparedExecutionCommand({})).toEqual({});
  expect(decodePreparationSettingsQuery({})).toEqual({});
  for (const value of [
    { ...command, schemaVersion: 3 },
    { ...command, secretPreparation: { ...selection, raw: true } },
    { ...command, privatePath: "/host" },
    { raw: true },
  ])
    expect(() => decodePreparedExecutionCommand(value)).toThrow();
  for (const value of [
    { projection: "unknown" },
    { projection: "legacy", extra: true },
    { projection: ["legacy", "secret-preparation-v1"] },
  ])
    expect(() => decodePreparationSettingsQuery(value)).toThrow();
});
