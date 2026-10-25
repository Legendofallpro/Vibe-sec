import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Contracts from "./contracts.ts";
const decodeRunnerResult = Schema.decodeUnknownSync(Contracts.RunnerResult);
const encodeNativeFacts = Schema.encodeSync(Contracts.NativeExecutionFacts);
const decodeReviewModel = Schema.decodeUnknownSync(Contracts.T3ProviderReviewModel);
const encodeReviewModel = Schema.encodeSync(Contracts.T3ProviderReviewModel);

describe("exact T3 review model identifiers", () => {
  it("preserves the literal free suffix for fixed OpenRouter model routes", () => {
    for (const model of [
      "openrouter/recursive/flint-v1.0:free",
      "openrouter/nvidia/nemotron-3-super-120b-a12b:free",
      "openrouter/Vendor_1/Model.v2-beta:free",
    ]) {
      expect(decodeReviewModel(model)).toBe(model);
      expect(encodeReviewModel(decodeReviewModel(model))).toBe(model);
    }
  });
  it("retains existing unsuffixed identifiers and the 512-byte boundary", () => {
    for (const model of [
      "model-id",
      "opencode/glm-5.3-flash-free",
      "opencode-go/model-id",
      "openrouter/vendor/model",
      "Provider_1/Model.v2-beta",
      "a".repeat(512),
      `openrouter/${"a".repeat(496)}:free`,
    ])
      expect(decodeReviewModel(model)).toBe(model);
    expect(() => decodeReviewModel("a".repeat(513))).toThrow();
    expect(() => decodeReviewModel(`openrouter/${"a".repeat(497)}:free`)).toThrow();
  });
  it("refuses other suffixes, providers and unsafe model paths without normalization", () => {
    for (const model of [
      "openrouter:free",
      "openrouter/:free",
      "openrouter/vendor/:free",
      "openrouter/vendor//model:free",
      "openrouter/.model:free",
      "openrouter/vendor/../model:free",
      "openrouter/vendor/./model:free",
      "/openrouter/vendor/model:free",
      "https://openrouter/vendor/model:free",
      "openrouter/vendor/model:free?key=value",
      "openrouter/vendor/model:free#fragment",
      "openrouter/vendor/model:free/other",
      "openrouter/vendor:free/model",
      "openrouter/vendor/model::free",
      "openrouter/vendor/model:free:free",
      "openrouter/vendor/model:paid",
      "openrouter/vendor/model:FREE",
      "OpenRouter/vendor/model:free",
      "other/openrouter/vendor/model:free",
      "opencode/model:free",
      "opencode/model\n",
      "openrouter/vendor/model:free ",
      " openrouter/vendor/model:free",
      "openrouter/vendor/model:free\n",
      "openrouter/vendor/model\u0000:free",
      "openrouter/vendor/modél:free",
      "openrouter\\vendor\\model:free",
    ])
      expect(() => decodeReviewModel(model)).toThrow();
  });
});

it("keeps T3 execution facts distinct, closed and conservative", () => {
  const facts = {
    schemaVersion: 1,
    contract: "native-trusted-host-v1",
    taskId: "task-1",
    attemptId: "attempt-1",
    connectionId: "t3-review",
    connectionIdentity: "revision-1",
    providerInstanceId: "opencode-work",
    driver: "opencode",
    bindingIdentity: "a".repeat(64),
    reviewProfileId: "profile-v1",
    bridgeVersion: "t3-review-bridge-v1",
    actualModel: "opencode-go/model-id",
    observedRuntimeVersion: null,
    qualificationEvidenceId: null,
    dispatchCount: 0,
    reservationSequence: null,
    initialization: "not-observed",
    terminal: "not-observed",
    internalRequests: "unknown",
    cost: "unknown",
    inputTokens: null,
    outputTokens: null,
    ownedSession: "unknown",
    pendingOwnedWork: "unknown",
    remoteStop: "unknown",
    descendants: "unknown",
    toolAdmission: "unknown",
    toolsDrained: "unknown",
    limitations: [],
  };
  expect(Contracts.T3ProviderExecutionFacts).toBeDefined();
  const decode = Schema.decodeUnknownSync(Contracts.T3ProviderExecutionFacts);
  expect(decode(facts)).toEqual(facts);
  for (const change of [
    { actualModel: "/private/model" },
    { actualModel: "https://example/model" },
    { actualModel: "model\ncontrol" },
    { inputTokens: -1 },
    { outputTokens: 0.5 },
    { outputTokens: Number.MAX_SAFE_INTEGER + 1 },
    { remoteStop: "confirmed" },
    { measuredExecutableDigest: "b".repeat(64) },
    { dispatchCount: 2 },
  ])
    expect(() => decode({ ...facts, ...change })).toThrow();
});

const nativeFacts = {
  schemaVersion: 1,
  contract: "native-trusted-host-v1",
  inventoryContract: "review-four-operational-v1",
  launchBuilderVersion: "review-native-trusted-host-launch-v1",
  taskId: "task-1",
  attemptId: "attempt-1",
  connectionIdentity: "connection-1",
  providerInstanceId: "claude-work",
  providerBindingIdentity: "binding-1",
  descriptorId: null,
  compatibilityEvidenceId: null,
  expectedRuntimeVersion: "2.1.295",
  expectedExecutableDigest: "a".repeat(64),
  measuredExecutableDigest: null,
  observedRuntimeVersion: null,
  actualModel: null,
  checkedAt: null,
  reservationSequence: null,
  spawn: "not-attempted",
  initialization: "not-observed",
  cwdMatched: null,
  inventoryMatched: null,
  mcpSource: null,
  terminal: "not-observed",
  localStop: "not-started",
  childExited: false,
  endpointClosed: false,
  toolsSettled: false,
  streamsClosed: false,
  disposalDeadlineExceeded: false,
  descendantStop: "unknown",
  limitations: [
    "TRUSTED_HOST_POLICY",
    "CLI_HOST_ACCESS",
    "NATIVE_INTERNAL_REQUESTS_UNKNOWN",
    "NATIVE_COST_UNKNOWN",
    "DESCENDANT_STOP_UNKNOWN",
    "REMOTE_STOP_UNKNOWN",
  ],
};

const decodeTriageArtifact = Schema.decodeUnknownSync(Contracts.RoleArtifact);

describe("review wire boundaries", () => {
  it("native contract facts are closed safe projections and cannot claim remote stop after spawn", () => {
    const decode = Schema.decodeUnknownSync(Contracts.NativeExecutionFacts);
    expect(decode(nativeFacts)).toEqual(nativeFacts);
    expect(encodeNativeFacts(decode(nativeFacts))).toEqual(nativeFacts);
    for (const invalid of [
      { taskId: "path/id" },
      { attemptId: "https://private.invalid" },
      { connectionIdentity: "a.b" },
      { providerInstanceId: "1-invalid" },
      { providerBindingIdentity: "private value" },
      { descriptorId: "a".repeat(257) },
      { compatibilityEvidenceId: "C:\\private" },
      { expectedRuntimeVersion: "2.1.295-canary" },
      { observedRuntimeVersion: "1.2.1234567" },
      { actualModel: "/private/model" },
      { expectedExecutableDigest: "A".repeat(64) },
      { measuredExecutableDigest: "a".repeat(63) },
      { checkedAt: "2026-02-30T01:00:00.000Z" },
      { checkedAt: "2026-10-16T01:00:00.000+01:00" },
      { reservationSequence: 0 },
      { limitations: ["SAFETY_CERTIFIED"] },
      { endpoint: "private-canary" },
      { spawn: "attempted" },
      { localStop: "confirmed-owned-resources" },
    ])
      expect(() => decode({ ...nativeFacts, ...invalid })).toThrow();
    const result = {
      status: "failed",
      artifact: null,
      actualConnectionId: "connection-1",
      actualModel: "unknown",
      usage: null,
      remoteStop: "confirmed",
    };
    expect(decodeRunnerResult(result)).toEqual(result);
    expect(Object.hasOwn(decodeRunnerResult(result), "native")).toBe(false);
    const dispatched = {
      ...nativeFacts,
      spawn: "attempted",
      localStop: "unknown",
      checkedAt: "2026-10-16T01:00:00.000Z",
      reservationSequence: 1,
    };
    expect(() => decodeRunnerResult({ ...result, native: dispatched })).toThrow();
    expect(() =>
      decodeRunnerResult({
        ...result,
        remoteStop: "unknown",
        native: dispatched,
      }),
    ).not.toThrow();
    expect(() =>
      decodeRunnerResult({
        ...result,
        remoteStop: "unknown",
        native: dispatched,
        actualModel: "/private/model-canary",
      }),
    ).toThrow();
    expect(() =>
      decodeRunnerResult({
        ...result,
        remoteStop: "unknown",
        native: dispatched,
        actualConnectionId: "/private/connection-canary",
      }),
    ).toThrow();
    expect(() => decodeRunnerResult({ ...result, nativePrivate: {} })).toThrow();
  });
  it("native contract start intent is optional only as an absent legacy key", () => {
    const input = {
      repositoryId: "repo",
      mode: "automatic",
      input: { kind: "saved", baseRef: "main" },
      profileId: "profile",
      profileVersion: 1,
      requirements: [],
      exclusions: [],
      limits: null,
      targetProfileId: null,
    };
    const decode = Schema.decodeUnknownSync(Contracts.CreateReviewInput, {
      onExcessProperty: "error",
    });
    expect(decode(input)).toEqual(input);
    expect(
      decode({ ...input, nativeContractIntent: "native-trusted-host-v1" }).nativeContractIntent,
    ).toBe("native-trusted-host-v1");
    expect(() => decode({ ...input, nativeContractIntent: "fixed-policy-v1" })).toThrow();
    expect(() => decode({ ...input, nativeContractIntent: null })).toThrow();
  });
  it("optional_semantic_judgment_is_closed_and_cannot_supply_an_evidence_state", () => {
    const challenge = { role: "challenge", findingId: "finding", objections: [] };
    expect(Schema.decodeUnknownSync(Contracts.RoleArtifact)(challenge)).toEqual(challenge);
    const semanticAssessment = {
      interpretation: "supports_claim",
      claim: "Null is returned.",
      conditions: "Empty input",
      expected: "An array",
      explanation: "The named assertion compares the result with an empty array.",
      requirementIds: ["array"],
      sourceArtifactIds: ["source"],
      checks: [
        {
          observationId: "observation",
          resultArtifactId: "result",
          file: "/job/check.test.ts",
          name: "returns an array",
          assertion: "expect(empty()).toEqual([])",
          inputs: "Empty input",
          setup: "A fresh empty collection",
        },
      ],
    };
    expect(
      Schema.decodeUnknownSync(Contracts.RoleArtifact)({ ...challenge, semanticAssessment }),
    ).toMatchObject({ semanticAssessment: { interpretation: "supports_claim" } });
    const control = {
      ...semanticAssessment.checks[0],
      expected: "A known example satisfies the obligation",
      expectationSourceArtifactIds: ["source"],
    };
    expect(
      Schema.decodeUnknownSync(Contracts.RoleArtifact)({
        ...challenge,
        semanticAssessment: {
          ...semanticAssessment,
          controls: {
            positive: control,
            negative: { ...control, name: "known violation is detected" },
          },
        },
      }),
    ).toMatchObject({
      semanticAssessment: { controls: { positive: { expected: control.expected } } },
    });
    for (const invalid of [
      { ...semanticAssessment, evidenceState: "Reproduced regression" },
      { ...semanticAssessment, interpretation: "Reproduced regression" },
      { ...semanticAssessment, checks: [{ ...semanticAssessment.checks[0], assertion: "" }] },
    ]) {
      expect(() =>
        Schema.decodeUnknownSync(Contracts.RoleArtifact)({
          ...challenge,
          semanticAssessment: invalid,
        }),
      ).toThrow();
    }
  });
  it("scanner_triage_has_a_bounded_distinct_honest_completion", () => {
    const triage = { role: "investigation", mode: "scanner-triage", candidateIds: [] };
    expect(decodeTriageArtifact(triage)).toEqual(triage);
    expect(decodeTriageArtifact({ ...triage, candidateIds: ["candidate"] })).toEqual({
      ...triage,
      candidateIds: ["candidate"],
    });
    for (const invalid of [
      { ...triage, findingId: "candidate" },
      { ...triage, evidenceState: "Supported by source evidence" },
      { ...triage, candidateIds: Array.from({ length: 65 }, (_, i) => `candidate-${i}`) },
      { ...triage, mode: "unknown" },
    ])
      expect(() => decodeTriageArtifact(invalid)).toThrow();
  });
  it("optional_impact_judgment_preserves_legacy_output_and_rejects_evidence_labels", () => {
    const investigation = {
      role: "investigation",
      findingId: "finding",
      requirementIds: [],
      sourceArtifactIds: [],
      checkRequests: [],
      assumptions: [],
      conflicts: [],
    };
    expect(Schema.decodeUnknownSync(Contracts.RoleArtifact)(investigation)).toEqual(investigation);
    expect(
      Schema.decodeUnknownSync(Contracts.RoleArtifact)({
        ...investigation,
        impactAssessment: { impact: "Allows private records to be read.", severity: "high" },
      }),
    ).toMatchObject({ impactAssessment: { severity: "high" } });
    for (const impactAssessment of [
      { impact: "", severity: "high" },
      { impact: "Risk", severity: "unknown" },
      { impact: "Risk", severity: "high", evidenceState: "Reproduced regression" },
    ])
      expect(() =>
        Schema.decodeUnknownSync(Contracts.RoleArtifact)({ ...investigation, impactAssessment }),
      ).toThrow();
    expect(
      Schema.decodeUnknownSync(Contracts.FindingDecision)({
        findingId: "finding",
        type: "production_defect",
        severity: "unknown",
        evidenceState: "Inconclusive",
        requirementIds: [],
        observationIds: [],
        limitations: [],
      }).severity,
    ).toBe("unknown");
  });
  it("rejects empty identifiers and nonpositive limits", () => {
    expect(() => Schema.decodeUnknownSync(Contracts.ReviewId)("")).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(Contracts.ReviewLimits)({
        jobMs: 1,
        taskMs: 1,
        checkMs: 0,
        preparationMs: 1,
        modelRequests: 1,
        interventionsPerCandidate: 1,
      }),
    ).toThrow();
  });
  it("rejects worker observations submitted as model artifacts", () => {
    expect(() =>
      Schema.decodeUnknownSync(Contracts.RoleArtifact)({
        role: "investigation",
        findingId: "finding",
        requirementIds: [],
        sourceArtifactIds: [],
        checkRequests: [],
        assumptions: [],
        conflicts: [],
        observations: [{ outcome: "completed" }],
      }),
    ).toThrow();
  });
  it("rejects unknown evidence states", () => {
    expect(() =>
      Schema.decodeUnknownSync(Contracts.FindingDecision)({
        findingId: "finding",
        type: "production_defect",
        severity: "high",
        evidenceState: "executed",
        requirementIds: [],
        observationIds: [],
        limitations: [],
      }),
    ).toThrow();
  });
  it("public snapshots omit backend roots", () => {
    const result = Schema.decodeUnknownSync(Contracts.PublicSourceSnapshot)({
      id: "snapshot",
      repositoryId: "repo",
      baseCommit: "base",
      headCommit: null,
      files: [],
      requirementsDigest: "requirements",
      configDigest: "config",
      root: "/private/backend",
    });
    expect(result).not.toHaveProperty("root");
  });
});
