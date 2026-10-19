import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Preparation from "./PreparationConfiguration.ts";
import { preparationDigests } from "./SecretPreparationStore.ts";

const hash = (value: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");
const descriptor = {
  id: "fixture-rule",
  contentRegex: 'secret="value"\\[rules]',
  secretGroup: 1,
  keywords: ["secret", 'x" [[rules]] id="injected"'],
};
const expected =
  'title = "Review standalone secret rules"\n\n[[rules]]\nid = "fixture-rule"\nregex = "secret=\\"value\\"\\\\[rules]"\nsecretGroup = 1\nkeywords = ["secret", "x\\" [[rules]] id=\\"injected\\""]\n';
const decodeSelection = Schema.decodeUnknownSync(C.SecretPreparationSelectionV1);
const execution = Schema.decodeUnknownSync(Configuration.ReviewExecutionConfigurationV2)({
  id: "execution",
  runtime: null,
  preparation: { registry: "", commands: [] },
  scripts: false,
  schemaVersion: 2,
  secretPreparation: {
    mode: "trusted-static-host-v1",
    installationId: "unqualified-installation",
    rulesId: "unqualified-rules",
    modelInputPolicy: "closed-model-text-v1",
    trustAcknowledgement: {
      contractId: "trusted-host-secret-preparation-v1",
      contractDigest: "a".repeat(64),
    },
  },
});

it.effect("standalone_rules_are_closed_deterministic_and_injection_inert", () =>
  Effect.gen(function* () {
    const first = yield* Preparation.serializeStandaloneRules([descriptor]);
    const second = yield* Preparation.serializeStandaloneRules([descriptor]);
    expect(Buffer.from(first.bytes).toString()).toBe(expected);
    expect(first.digest).toBe(hash(expected));
    expect(second).toEqual(first);
    const invalid: unknown[] = [
      [],
      Array.from({ length: 257 }, (_, i) => ({ ...descriptor, id: `rule-${i}` })),
      [descriptor, descriptor],
      "[[rules]]",
      [{ ...descriptor, extend: true }],
      [{ ...descriptor, allowlist: [] }],
      [{ ...descriptor, path: "repo" }],
      [{ ...descriptor, contentRegex: "x\ny" }],
      [{ ...descriptor, contentRegex: "x\u0085y" }],
      [{ ...descriptor, contentRegex: "x\ud800y" }],
      [{ ...descriptor, contentRegex: "" }],
      [{ ...descriptor, contentRegex: "x".repeat(8193) }],
      [{ ...descriptor, secretGroup: 65 }],
      [{ ...descriptor, secretGroup: -1 }],
      [{ ...descriptor, keywords: [] }],
      [{ ...descriptor, keywords: ["x".repeat(257)] }],
      [{ ...descriptor, id: "../rule" }],
    ];
    for (const value of invalid) {
      const result = yield* Effect.result(
        Preparation.serializeStandaloneRules(
          value as ReadonlyArray<Preparation.StandaloneRuleDescriptor>,
        ),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") expect(JSON.stringify(result)).not.toContain("injected");
    }
  }),
);
it.effect("configuration_uses_exact_original_execution_without_probing", () =>
  Effect.gen(function* () {
    const service = yield* Preparation.PreparationConfiguration;
    const first = yield* service.resolve(execution);
    expect(first).toMatchObject({
      kind: "closed-model-text-v1",
      ...preparationDigests(execution),
      availability: { state: "unavailable", reason: "scanner-unavailable" },
    });
    const changed = { ...execution, id: "other-execution" };
    const second = yield* service.resolve(changed);
    expect(second.configurationDigest).not.toBe(first.configurationDigest);
    expect(second.policyDigest).toBe(first.policyDigest);
    expect(Object.isFrozen(first.selection)).toBe(true);
    expect(yield* service.declarations()).toEqual([]);
    expect(Preparation.qualifiedHostInstallations).toEqual([]);
    expect(Preparation.qualifiedRuleBundles).toEqual([]);
    const managed = {
      ...execution,
      secretPreparation: decodeSelection({
        mode: "managed-container-v1",
        diagnosticExecutionId: "missing",
        rulesId: "missing",
        modelInputPolicy: "closed-model-text-v1",
      }),
    };
    expect((yield* service.resolve(managed)).availability).toEqual({
      state: "unavailable",
      reason: "managed-preparation-unavailable",
    });
  }).pipe(Effect.provide(Preparation.layer)),
);
it.effect("qualified_manifest_binds_exact_generated_rules_and_safe_owned_references", () =>
  Effect.gen(function* () {
    const generated = yield* Preparation.serializeStandaloneRules([descriptor]);
    const owned = {
      path: "/synthetic/owned",
      sha256: generated.digest,
      device: "1",
      inode: "2",
      sizeBytes: generated.bytes.length,
    };
    const declaration: Preparation.PreparationDeclaration = {
      installation: {
        id: "synthetic-installation",
        executable: owned,
        actualVersion: "synthetic",
        platform: "synthetic",
        architecture: "synthetic",
        protocolId: "gitleaks-stdin-unredacted-v1",
        toolSourceRef: "synthetic-only",
        qualificationEvidenceId: "synthetic-evidence",
      },
      rules: {
        id: "synthetic-rules",
        rules: owned,
        emptyIgnore: { ...owned, path: "/synthetic/empty", sha256: hash(""), sizeBytes: 0 },
        descriptors: [descriptor],
        declaredClasses: ["synthetic"],
        omissions: ["physical-unverified"],
        qualificationEvidenceId: "synthetic-evidence",
      },
    };
    yield* Preparation.validateQualifiedDeclaration(declaration);
    for (const changed of [
      {
        ...declaration,
        rules: { ...declaration.rules, rules: { ...owned, sha256: "0".repeat(64) } },
      },
      {
        ...declaration,
        installation: { ...declaration.installation, executable: { ...owned, path: "relative" } },
      },
      {
        ...declaration,
        rules: {
          ...declaration.rules,
          emptyIgnore: { ...declaration.rules.emptyIgnore, sizeBytes: 1 },
        },
      },
      {
        ...declaration,
        rules: { ...declaration.rules, descriptors: [{ ...descriptor, extend: true }] },
      },
    ])
      expect((yield* Effect.result(Preparation.validateQualifiedDeclaration(changed)))._tag).toBe(
        "Failure",
      );
  }),
);
it.effect("closed_descriptor_exact_bounds_are_data_without_regex_compatibility_claims", () =>
  Effect.gen(function* () {
    const value = {
      id: "r".repeat(128),
      contentRegex: "x".repeat(8192),
      secretGroup: 64,
      keywords: Array.from({ length: 32 }, () => "k".repeat(256)),
    };
    const accepted = yield* Preparation.serializeStandaloneRules([value]);
    expect(accepted.digest).toBe(hash(accepted.bytes));
    for (const invalid of [
      { ...value, id: "r".repeat(129) },
      { ...value, contentRegex: "x".repeat(8193) },
      { ...value, keywords: Array.from({ length: 33 }, () => "k") },
      { ...value, keywords: ["k".repeat(257)] },
    ])
      expect((yield* Effect.result(Preparation.serializeStandaloneRules([invalid])))._tag).toBe(
        "Failure",
      );
  }),
);
