import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Result from "./worker/VitestResult.ts";
const decodeConnection = Schema.decodeUnknownSync(Configuration.ConnectionConfiguration, {
  onExcessProperty: "error",
});
const decodeConnectionId = Schema.decodeUnknownSync(
  Configuration.ResponsesConnectionConfiguration.fields.id,
);
const base = { id: "saved", identity: "revision-one", label: "Private label canary" };
const connections = [
  { ...base, kind: "openai-responses", endpoint: "https://private-endpoint.invalid/responses" },
  { ...base, kind: "anthropic-messages", endpoint: "https://private-endpoint.invalid/messages" },
  {
    ...base,
    kind: "chat-completions",
    dialect: "openai-strict",
    endpoint: "https://private-endpoint.invalid/chat/completions",
  },
  {
    ...base,
    kind: "chat-completions",
    dialect: "deepseek-nonthinking-json-v1",
    endpoint: "https://api.deepseek.com/beta/chat/completions",
  },
  {
    ...base,
    kind: "chat-completions",
    dialect: "openrouter-strict-v1",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    routing: { selection: "only", providerSlug: "vendor/region" },
  },
  {
    ...base,
    kind: "claude-native",
    executable: "/private/executable-canary",
    home: "/private/home-canary",
    runtimeVersion: "old-version",
    executableDigest: "a".repeat(64),
  },
  {
    ...base,
    kind: "claude-native",
    nativeContract: "native-trusted-host-v1",
    inventoryContract: "review-four-operational-v1",
    providerInstanceId: "claude-work",
    providerBindingIdentity: "binding-one",
    executable: "/private/executable-canary",
    executableDigest: "a".repeat(64),
    expectedRuntimeVersion: "2.1.295",
    osHome: "/private/os-home-canary",
    configDir: "/private/config-canary",
    launchBuilderVersion: "review-native-trusted-host-launch-v1",
  },
].map((value) => decodeConnection(value));
const expected = [
  ["responses", "responses-v1", "direct-v1", "review-responses-v1"],
  ["messages", "messages-v1", "direct-v1", "review-messages-v1"],
  ["chat-completions", "openai-strict", "strict-v1", "review-chat-strict-v1"],
  [
    "chat-completions",
    "deepseek-nonthinking-json-v1",
    "nonthinking-v1",
    "review-deepseek-nonthinking-v1",
  ],
  ["chat-completions", "openrouter-strict-v1", "routed-strict-v1", "review-openrouter-strict-v1"],
  ["native", "fixed-policy-v1", "fixed-policy-v1", "review-claude-fixed-policy-v1"],
  [
    "native",
    "native-trusted-host-v1",
    "native-trusted-host-v1",
    "review-native-trusted-host-launch-v1",
  ],
];
it.effect("derives all saved discriminators exactly without URL or model guessing", () =>
  Effect.gen(function* () {
    const digests = new Set<string>();
    for (const [index, connection] of connections.entries()) {
      const key = yield* Key.deriveKey(connection, "exact/model@v1", "discovery");
      expect([key.protocol, key.dialect, key.mode, key.adapterVersion]).toEqual(expected[index]);
      expect(key.configurationIdentity).toBe(connection.identity);
      expect(key.optionsDigest).toBe(Result.digest("{}"));
      expect(key.endpointDigest).toBe(
        "endpoint" in connection ? Result.digest(connection.endpoint) : null,
      );
      expect(key.routingDigest).toBe(
        connection.kind === "chat-completions" && connection.dialect === "openrouter-strict-v1"
          ? Result.digest(Result.canonicalJson(connection.routing))
          : null,
      );
      expect(
        Key.keyDigest(
          yield* Key.deriveKey(
            { ...connection, label: "Changed display label" },
            key.model,
            key.role,
          ),
        ),
      ).toBe(Key.keyDigest(key));
      const declared = Key.declaration(connection);
      expect(declared.advertised).toHaveLength(5);
      expect(declared.advertised).toContain(
        connection.kind === "claude-native"
          ? "native-dispatch-accounting-v1"
          : "per-http-request-accounting-v1",
      );
      expect(declared.limitations).toContain("live-support-unverified");
      expect(JSON.stringify(key)).not.toMatch(
        /private-endpoint|executable-canary|home-canary|config-canary|Private label/,
      );
      digests.add(Key.keyDigest(key));
    }
    expect(digests.size).toBe(7);
  }),
);
it.effect("every key field invalidates its digest and canonical field order is stable", () =>
  Effect.gen(function* () {
    const key = yield* Key.deriveKey(connections[0]!, "exact-model", "discovery");
    const replacements: { [K in keyof C.CapabilityKey]: C.CapabilityKey[K] } = {
      ...key,
      connectionId: decodeConnectionId("other"),
      configurationIdentity: "revision-two",
      protocol: "messages",
      dialect: "messages-v1",
      endpointDigest: "c".repeat(64),
      optionsDigest: "d".repeat(64),
      routingDigest: "e".repeat(64),
      adapterVersion: "review-next-v1",
      runtimePolicyDigest: "f".repeat(64),
      mode: "other-v1",
      model: "other-model",
      role: "reporting",
    };
    for (const field of Object.keys(replacements) as Array<keyof C.CapabilityKey>)
      expect(Key.keyDigest({ ...key, [field]: replacements[field] }), field).not.toBe(
        Key.keyDigest(key),
      );
    expect(
      Key.keyDigest(Object.fromEntries(Object.entries(key).toReversed()) as C.CapabilityKey),
    ).toBe(Key.keyDigest(key));
    for (const connection of connections) {
      const original = Key.keyDigest(yield* Key.deriveKey(connection, "m", "discovery"));
      expect(
        Key.keyDigest(
          yield* Key.deriveKey(
            decodeConnection({
              ...connection,
              identity: "revision-two",
            }),
            "m",
            "discovery",
          ),
        ),
      ).not.toBe(original);
    }
  }),
);
it.effect("native policy digest retains every original policy and selection field", () =>
  Effect.gen(function* () {
    for (const connection of connections.filter((value) => value.kind === "claude-native")) {
      const { id: _id, identity: _identity, label: _label, ...policy } = connection;
      const key = yield* Key.deriveKey(connection, "m", "discovery");
      expect(key.runtimePolicyDigest).toBe(Result.digest(Result.canonicalJson(policy)));
      const changes =
        "nativeContract" in connection
          ? {
              executable: "/other/executable",
              executableDigest: "b".repeat(64),
              expectedRuntimeVersion: "2.1.296",
              osHome: "/other/home",
              configDir: "/other/config",
              providerInstanceId: "other-instance",
              providerBindingIdentity: "other-binding",
            }
          : {
              executable: "/other/executable",
              home: "/other/home",
              runtimeVersion: "other-version",
              executableDigest: "b".repeat(64),
            };
      for (const [field, changed] of Object.entries(changes))
        expect(
          (yield* Key.deriveKey({ ...connection, [field]: changed }, "m", "discovery"))
            .runtimePolicyDigest,
          field,
        ).not.toBe(key.runtimePolicyDigest);
    }
    const router = connections[4]!;
    expect(
      Key.keyDigest(
        yield* Key.deriveKey(
          decodeConnection({
            ...router,
            routing: { selection: "router-selected" },
          }),
          "m",
          "discovery",
        ),
      ),
    ).not.toBe(Key.keyDigest(yield* Key.deriveKey(router, "m", "discovery")));
  }),
);

it.effect(
  "derives the unavailable T3 route as native accounting with an exact private binding digest",
  () =>
    Effect.gen(function* () {
      const connection = decodeConnection({
        ...base,
        kind: "t3-provider",
        nativeContract: "native-trusted-host-v1",
        providerInstanceId: "opencode-work",
        bindingIdentity: "a".repeat(64),
        reviewProfileId: "profile-v1",
        bridgeVersion: "t3-review-bridge-v1",
      });
      const key = yield* Key.deriveKey(connection, "opencode-go/model-id", "discovery");
      expect(key).toMatchObject({
        protocol: "native",
        dialect: "t3-provider-v1",
        mode: "native-trusted-host-v1",
        adapterVersion: "t3-review-bridge-v1",
        endpointDigest: null,
      });
      expect(key.runtimePolicyDigest).toMatch(/^[a-f0-9]{64}$/);
      expect(Key.declaration(connection).advertised).toContain("native-dispatch-accounting-v1");
      expect(Key.declaration(connection).advertised).not.toContain(
        "per-http-request-accounting-v1",
      );
    }),
);
