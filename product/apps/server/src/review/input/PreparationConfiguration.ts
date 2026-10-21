import * as C from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import { Context, Effect, Layer, Schema } from "effect";
import * as Result from "../worker/VitestResult.ts";
import { preparationDigests } from "./SecretPreparationStore.ts";
import type * as Configuration from "../ReviewConfigurationStore.ts";

/** One displayed revision governs new owner acknowledgments; it makes no isolation claim. */
export const trustedHostPreparationDescriptor = Object.freeze({
  contractId: "trusted-host-secret-preparation-v1" as const,
  description:
    "Trusted local scanner/software and host/admin settings. No hard host, filesystem, network, CPU or RAM sandbox and no secure-erasure promise. Rule matches can miss secrets; some material can be withheld.",
  modelInputPolicy: "closed-model-text-v1" as const,
  containment: "trusted-host-unconfined" as const,
  network: "not-requested-not-enforced" as const,
  limits: Object.freeze({
    unitBytes: 65536,
    lineBytes: 32768,
    units: 256,
    originalBytes: 4194304,
    findingsPerUnit: 256,
    spansPerJob: 4096,
    stdoutBytes: 262144,
    stderrBytes: 65536,
    automaticMs: 10000,
    detailedMs: 30000,
    processMs: 2000,
  } as const),
});
export const trustedHostPreparationContractDigest = NodeCrypto.createHash("sha256")
  .update(Result.canonicalJson(trustedHostPreparationDescriptor))
  .digest("hex");

export interface OwnedPreparationFile {
  readonly path: string;
  readonly sha256: string;
  readonly device: string;
  readonly inode: string;
  readonly sizeBytes: number;
}
export interface QualifiedHostInstallation {
  readonly id: typeof C.ReviewConfigurationId.Type;
  readonly executable: OwnedPreparationFile;
  readonly actualVersion: string;
  readonly platform: string;
  readonly architecture: string;
  readonly protocolId: "gitleaks-stdin-unredacted-v1";
  readonly toolSourceRef: string;
  readonly qualificationEvidenceId: typeof C.ReviewConfigurationId.Type;
}
export interface StandaloneRuleDescriptor {
  readonly id: string;
  readonly contentRegex: string;
  readonly secretGroup: number;
  readonly keywords: ReadonlyArray<string>;
}
export interface QualifiedRuleBundle {
  readonly id: typeof C.ReviewConfigurationId.Type;
  readonly rules: OwnedPreparationFile;
  readonly emptyIgnore: OwnedPreparationFile;
  readonly descriptors: ReadonlyArray<StandaloneRuleDescriptor>;
  readonly declaredClasses: ReadonlyArray<string>;
  readonly omissions: ReadonlyArray<string>;
  readonly qualificationEvidenceId: typeof C.ReviewConfigurationId.Type;
}
export interface LegacyPreparationConfiguration {
  readonly kind: "legacy-unprepared";
  readonly executionId: typeof C.ReviewConfigurationId.Type;
}
export interface FrozenPreparationConfiguration {
  readonly kind: "closed-model-text-v1";
  readonly selection: C.SecretPreparationSelectionV1;
  readonly configurationDigest: string;
  readonly policyDigest: string;
  readonly availability:
    | {
        readonly state: "qualified-host";
        readonly installation: QualifiedHostInstallation;
        readonly rules: QualifiedRuleBundle;
      }
    | { readonly state: "unavailable"; readonly reason: C.PreparationReason };
}
export interface PreparationDeclaration {
  readonly installation: QualifiedHostInstallation;
  readonly rules: QualifiedRuleBundle;
}
export class PreparationConfiguration extends Context.Service<
  PreparationConfiguration,
  {
    readonly resolve: (
      execution: Configuration.ReviewExecutionConfigurationV2,
    ) => Effect.Effect<FrozenPreparationConfiguration, C.ReviewError>;
    readonly declarations: () => Effect.Effect<
      ReadonlyArray<PreparationDeclaration>,
      C.ReviewError
    >;
  }
>()("t3/review/input/PreparationConfiguration") {}

const unavailable = () =>
  new C.ReviewError({
    code: "PREPARATION_CONFIGURATION",
    message: "Input preparation configuration is unavailable.",
    field: null,
    retry: "none",
  });
const unicode = (value: string) => Buffer.from(value).toString("utf8") === value;
const safeText = (maximum: number) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(maximum),
    Schema.makeFilter(
      (value) =>
        unicode(value) &&
        Array.from(value).every((character) => {
          const code = character.charCodeAt(0);
          return code >= 32 && (code < 127 || code > 159);
        }),
    ),
  );
const boundedString = (maximum: number) =>
  safeText(maximum).check(Schema.makeFilter((value) => Buffer.byteLength(value) <= maximum));
const file = Schema.Struct({
  path: boundedString(4096).check(Schema.makeFilter((value) => value.startsWith("/"))),
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  device: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/)),
  inode: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/)),
  sizeBytes: Schema.Number.check(
    Schema.makeFilter((value) => Number.isSafeInteger(value) && value >= 0),
  ),
});
const descriptor = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)),
  contentRegex: boundedString(8192),
  secretGroup: Schema.Number.check(
    Schema.makeFilter((value) => Number.isInteger(value) && value >= 0 && value <= 64),
  ),
  keywords: Schema.Array(boundedString(256)).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
});
const descriptors = Schema.Array(descriptor).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.makeFilter((value) => new Set(value.map((rule) => rule.id)).size === value.length),
);
const installation = Schema.Struct({
  id: C.ReviewConfigurationId,
  executable: file,
  actualVersion: safeText(256),
  platform: safeText(256),
  architecture: safeText(256),
  protocolId: Schema.Literal("gitleaks-stdin-unredacted-v1"),
  toolSourceRef: safeText(256),
  qualificationEvidenceId: C.ReviewConfigurationId,
});
const rules = Schema.Struct({
  id: C.ReviewConfigurationId,
  rules: file,
  emptyIgnore: file,
  descriptors,
  declaredClasses: Schema.Array(safeText(256)).check(Schema.isMaxLength(32)),
  omissions: Schema.Array(safeText(256)).check(Schema.isMaxLength(32)),
  qualificationEvidenceId: C.ReviewConfigurationId,
});
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(unavailable),
  );
const hash = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const quote = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
/** Closed descriptors are serialized as data. This does not validate Go/RE2 syntax or scanner coverage. */
export const serializeStandaloneRules = Effect.fnUntraced(function* (
  input: ReadonlyArray<StandaloneRuleDescriptor>,
) {
  const value = yield* decode(descriptors, input);
  const text =
    'title = "Review standalone secret rules"\n' +
    value
      .map(
        (rule) =>
          `\n[[rules]]\nid = ${quote(rule.id)}\nregex = ${quote(rule.contentRegex)}\nsecretGroup = ${rule.secretGroup}\nkeywords = [${rule.keywords.map(quote).join(", ")}]\n`,
      )
      .join("");
  const bytes = Buffer.from(text);
  return { bytes, digest: hash(bytes) };
});
export const validateQualifiedDeclaration = Effect.fnUntraced(function* (
  input: PreparationDeclaration,
) {
  const value = yield* decode(Schema.Struct({ installation, rules }), input);
  const generated = yield* serializeStandaloneRules(value.rules.descriptors);
  if (
    generated.digest !== value.rules.rules.sha256 ||
    generated.bytes.length !== value.rules.rules.sizeBytes ||
    value.rules.emptyIgnore.sizeBytes !== 0 ||
    value.rules.emptyIgnore.sha256 !== hash(new Uint8Array())
  )
    return yield* unavailable();
  return value;
});
// Qualification is a separately owned release operation. Never probe software during lookup.
export const qualifiedHostInstallations: ReadonlyArray<QualifiedHostInstallation> = Object.freeze(
  [],
);
export const qualifiedRuleBundles: ReadonlyArray<QualifiedRuleBundle> = Object.freeze([]);
const freeze = <A>(value: A): A => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
};
export const layer = Layer.succeed(PreparationConfiguration, {
  resolve: (execution) =>
    Effect.sync(() =>
      freeze({
        kind: "closed-model-text-v1" as const,
        selection: structuredClone(execution.secretPreparation),
        ...preparationDigests(execution),
        availability: {
          state: "unavailable" as const,
          reason:
            execution.secretPreparation.mode === "managed-container-v1"
              ? ("managed-preparation-unavailable" as const)
              : ("scanner-unavailable" as const),
        },
      }),
    ),
  declarations: () => Effect.succeed([]),
});
