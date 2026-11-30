import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Configuration from "./configuration.ts";
import * as Review from "./contracts.ts";

const decodeRegistration = Schema.decodeUnknownSync(Configuration.ReviewRepositoryRegistration, {
  onExcessProperty: "error",
});
const decodeRepository = Schema.decodeUnknownSync(Configuration.PublicReviewRepository, {
  onExcessProperty: "error",
});
const route = {
  connectionId: "direct-one",
  model: "owner-model@2026",
  options: {},
  fallback: null,
};
const profile = {
  id: "main-profile",
  version: 1,
  routes: { discovery: route, investigation: route, challenge: route, reporting: route },
  limits: {
    jobMs: 1200000,
    taskMs: 420000,
    checkMs: 60000,
    preparationMs: 300000,
    modelRequests: 24,
    interventionsPerCandidate: 8,
  },
};
const decode = Schema.decodeUnknownSync(Configuration.SavedReviewProfile, {
  onExcessProperty: "error",
});
const decodePublicSettings = Schema.decodeUnknownSync(Configuration.PublicReviewSettings, {
  onExcessProperty: "error",
});
const decodeConnection = Schema.decodeUnknownSync(Configuration.PublicReviewConnection, {
  onExcessProperty: "error",
});
const decodeRuntimeReviewProfile = Schema.decodeUnknownSync(Review.ReviewProfile, {
  onExcessProperty: "error",
});
const decodeProfileEdit = Schema.decodeUnknownSync(Configuration.ReviewProfileEdit, {
  onExcessProperty: "error",
});

it("automatic test protection preserves legacy absence and exact boolean owner selections", () => {
  const edit = {
    id: profile.id,
    expectedVersion: 0,
    executionId: "execution",
    routes: profile.routes,
    limits: profile.limits,
  };
  for (const [decodeValue, value] of [
    [decode, profile],
    [decodeRuntimeReviewProfile, profile],
    [decodeProfileEdit, edit],
  ] as const) {
    expect(decodeValue(value)).not.toHaveProperty("automaticTestProtection");
    for (const automaticTestProtection of [false, true])
      expect(decodeValue({ ...value, automaticTestProtection }).automaticTestProtection).toBe(
        automaticTestProtection,
      );
    for (const automaticTestProtection of ["false", null, 0])
      expect(() => decodeValue({ ...value, automaticTestProtection })).toThrow();
  }
});

it("retains a closed T3 provider selection separately from owner intent", () => {
  const value = {
    id: "t3-review",
    identity: "revision-1",
    label: "Review provider",
    kind: "t3-provider",
    nativeContract: "native-trusted-host-v1",
    providerInstanceId: "opencode-work",
    bindingIdentity: "a".repeat(64),
    reviewProfileId: "review-profile-v1",
    bridgeVersion: "t3-review-bridge-v1",
  };
  expect(Configuration.T3ProviderConnectionConfiguration).toBeDefined();
  const decode = Schema.decodeUnknownSync(Configuration.T3ProviderConnectionConfiguration);
  expect(decode(value)).toEqual(value);
  expect(() => decode({ ...value, location: "/private/canary" })).toThrow();
  expect(() => decode({ ...value, bindingIdentity: "not-a-digest" })).toThrow();
});

describe("saved review configuration", () => {
  it("native contract is explicit on primary and fallback routes and absent on legacy routes", () => {
    const trusted = { ...route, nativeContract: "native-trusted-host-v1" };
    const input = {
      ...profile,
      routes: {
        ...profile.routes,
        discovery: {
          ...trusted,
          fallback: {
            connectionId: route.connectionId,
            model: route.model,
            options: {},
            nativeContract: "native-trusted-host-v1",
          },
        },
      },
    };
    expect(() => decode(input)).not.toThrow();
    expect(decode(input).routes.discovery).toEqual(input.routes.discovery);
    expect(decode(profile)).toEqual({ ...profile, securityMethod: "current" });
    expect(Object.hasOwn(decode(profile).routes.discovery, "nativeContract")).toBe(false);
    expect(() =>
      decode({
        ...profile,
        routes: { ...profile.routes, discovery: { ...trusted, nativeContract: "future" } },
      }),
    ).toThrow();
  });
  it.each(["openai-strict", "deepseek-nonthinking-json-v1"])(
    "Chat public connection admits only declared nonsecret %s metadata",
    (dialect) => {
      const connection = {
        id: "chat-one",
        kind: "chat-completions",
        dialect,
        label: "Chat",
        retired: false,
        availability: { status: "limited", code: "CREDENTIAL_NOT_CHECKED", message: "Unverified" },
      };
      expect(() => decodeConnection(connection)).not.toThrow();
      for (const extra of [
        { dialect: "legacy" },
        { endpoint: "https://private.invalid/chat/completions" },
        { key: "synthetic-private" },
      ])
        expect(() => decodeConnection({ ...connection, ...extra })).toThrow();
    },
  );
  it("retains configured unverified Messages connections without exposing endpoint or key", () => {
    const connection = {
      id: "messages-one",
      kind: "anthropic-messages",
      label: "Messages",
      retired: false,
      availability: { status: "limited", code: "CREDENTIAL_NOT_CHECKED", message: "Unverified" },
    };
    expect(() => decodeConnection(connection)).not.toThrow();
    expect(() =>
      decodeConnection({ ...connection, endpoint: "https://private.invalid/messages" }),
    ).toThrow();
    expect(() => decodeConnection({ ...connection, key: "synthetic-secret" })).toThrow();
  });
  it("registration records only the supported M1 capture values", () => {
    const capture = { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 };
    const registration = { projectId: "project", untrackedPaths: [], capture };
    expect(decodeRegistration(registration).capture).toEqual({
      settlingMs: 750,
      maximumCoalescingMs: 5000,
      retries: 3,
    });
    for (const unsupported of [
      { ...capture, retries: 1 },
      { ...capture, retries: 2 },
      { ...capture, settlingMs: 1 },
      { ...capture, settlingMs: 749 },
      { ...capture, maximumCoalescingMs: 1 },
      { ...capture, maximumCoalescingMs: 4999 },
    ])
      expect(() => decodeRegistration({ ...registration, capture: unsupported })).toThrow();
  });
  it("public retained repository facts preserve bounded legacy capture values", () => {
    const capture = { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 };
    const repository = {
      id: "legacy-repository",
      projectId: "project",
      version: 1,
      untrackedPaths: [],
      capture,
      retired: false,
      availability: {
        status: "limited",
        code: "CAPTURE_SETTINGS_UNSUPPORTED",
        message: "Register a supported repository and grant it explicitly.",
      },
    };
    for (const retained of [
      { ...capture, retries: 1 },
      { ...capture, retries: 2 },
      { ...capture, settlingMs: 1 },
      { ...capture, maximumCoalescingMs: 1 },
    ])
      expect(decodeRepository({ ...repository, capture: retained }).capture).toEqual(retained);
    for (const invalid of [
      { ...capture, retries: 0 },
      { ...capture, retries: 4 },
      { ...capture, retries: 1.5 },
      { ...capture, settlingMs: 0 },
      { ...capture, settlingMs: 751 },
      { ...capture, maximumCoalescingMs: 0 },
      { ...capture, maximumCoalescingMs: 5001 },
      { ...capture, retries: "1" },
      { ...capture, extra: true },
    ])
      expect(() => decodeRepository({ ...repository, capture: invalid })).toThrow();
  });
  it("preserves the exact owner model and disabled fallback", () => {
    expect(decode(profile).routes.discovery).toEqual(route);
  });
  it("refuses nonempty route options, unsafe ids and invalid exact models", () => {
    for (const invalid of [
      { ...route, options: { image: "untrusted" } },
      { ...route, connectionId: "*" },
      { ...route, connectionId: "/private/connection" },
      { ...route, connectionId: " direct-one " },
      { ...route, model: " padded " },
      { ...route, model: "model\nother" },
      { ...route, model: "" },
    ])
      expect(() =>
        decode({ ...profile, routes: { ...profile.routes, investigation: invalid } }),
      ).toThrow();
    for (const options of [
      { variant: "strict" },
      { providerOptions: [{ id: "variant", value: "strict" }] },
    ])
      expect(() =>
        decode({
          ...profile,
          routes: {
            ...profile.routes,
            discovery: {
              ...route,
              fallback: {
                connectionId: route.connectionId,
                model: "opencode-go/exact-model",
                options,
                nativeContract: "native-trusted-host-v1",
              },
            },
          },
        }),
      ).toThrow();
    expect(() => decode({ ...profile, id: " main-profile " })).toThrow();
  });
  it("bounds every limit by the reviewed detailed profile", () => {
    for (const [name, invalid] of [
      ["jobMs", 1200001],
      ["taskMs", 420001],
      ["checkMs", 60001],
      ["preparationMs", 300001],
      ["modelRequests", 25],
      ["interventionsPerCandidate", 9],
    ])
      expect(() =>
        decode({ ...profile, limits: { ...profile.limits, [name!]: invalid } }),
      ).toThrow();
  });
  it("rejects traversal, wildcards and authority fields at the wire boundary", () => {
    const strict = <S extends Schema.Top & { readonly DecodingServices: never }>(
      schema: S,
      value: unknown,
    ) => Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(value);
    for (const path of ["../private", "/private/root", ".git/config", "a//b", "a\\b", "a/../b"])
      expect(() => strict(Configuration.ReviewDocumentPath, path)).toThrow();
    expect(strict(Configuration.ReviewDocumentPath, "requirements/api-v1.json")).toBe(
      "requirements/api-v1.json",
    );
    for (const grants of [
      [{ repositoryId: "*", operations: ["read"] }],
      [{ repositoryId: "repo", operations: ["*"] }],
      [{ repositoryId: "repo", operations: ["terminal:operate"] }],
    ])
      expect(() => strict(Configuration.ReviewGrants, grants)).toThrow();
    expect(() =>
      strict(Configuration.ReviewTokenInput, {
        label: "CI",
        ttlMs: 60000,
        grants: [],
        scopes: ["access:write"],
      }),
    ).toThrow();
    expect(() =>
      strict(Configuration.PublicReviewConnection, {
        id: "direct",
        kind: "openai-responses",
        label: "Direct",
        retired: false,
        availability: {
          status: "limited",
          code: "CREDENTIAL_NOT_CHECKED",
          message: "Set a credential.",
        },
        key: "secret",
      }),
    ).toThrow();
  });
});

it("OpenRouter public settings retain exact requested routing and exclude private endpoint", () => {
  const input = {
    id: "router",
    kind: "chat-completions",
    dialect: "openrouter-strict-v1",
    routing: { selection: "only", providerSlug: "Provider/region-1" },
    label: "Router",
    retired: false,
    availability: { status: "limited", code: "CREDENTIAL_NOT_CHECKED", message: "Unverified" },
  };
  expect(decodeConnection(input)).toEqual(input);
  expect(() =>
    decodeConnection({ ...input, endpoint: "https://openrouter.ai/api/v1/chat/completions" }),
  ).toThrow();
});

it("retained connection settings preserve only a separate minimal read-only reference", () => {
  const original = {
    id: "retired-original",
    kind: "chat-completions",
    dialect: "openrouter-strict-v1",
    routing: { selection: "only", providerSlug: "Original/region-1" },
  };
  const settings = {
    connections: [],
    retainedConnections: [original],
    profiles: [],
    repositories: [],
    sources: [],
    execution: [],
    storage: { status: "limited", code: "SOURCE_NOT_ACTIVATED", message: "Unavailable" },
  };
  expect(decodePublicSettings(settings)).toEqual(settings);
  const { retainedConnections: _optional, ...oldSettings } = settings;
  expect(decodePublicSettings(oldSettings)).toEqual(oldSettings);
  for (const extra of [
    { label: "private-label" },
    { endpoint: "https://private.invalid" },
    { credential: "private-key" },
    { availability: {} },
    { native: {} },
    { compatibility: [] },
    { reportedProvider: "actual" },
  ])
    expect(() =>
      decodePublicSettings({ ...settings, retainedConnections: [{ ...original, ...extra }] }),
    ).toThrow();
});

it("security_method_defaults_to_current", () => {
  expect(decode(profile).securityMethod).toBe("current");
  expect(decode({ ...profile, securityMethod: "adapted" }).securityMethod).toBe("adapted");
  expect(() => decode({ ...profile, securityMethod: "unknown" })).toThrow();
});

it("bounds saved detailed limits at twenty minutes per job and seven per task", () => {
  const withLimits = (limits: Record<string, number>) => ({
    ...profile,
    limits: { ...profile.limits, ...limits },
  });
  expect(decode(withLimits({ jobMs: 1200000, taskMs: 420000 })).limits).toMatchObject({
    jobMs: 1200000,
    taskMs: 420000,
  });
  expect(decode(withLimits({ jobMs: 900000, taskMs: 300000 })).limits.taskMs).toBe(300000);
  expect(() => decode(withLimits({ jobMs: 1200001 }))).toThrow();
  expect(() => decode(withLimits({ taskMs: 420001 }))).toThrow();
});
