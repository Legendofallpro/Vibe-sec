import { Effect, Schema, SchemaParser, SchemaTransformation } from "effect";
import * as R from "./contracts.ts";
import {
  PublicReviewSettings,
  ReviewAvailability,
  ReviewConfigurationId,
} from "./configuration.ts";

const strict = <
  S extends Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never },
>(
  schema: S,
) =>
  Schema.Unknown.pipe(
    Schema.decodeTo(
      schema,
      SchemaTransformation.transformEffect<S["Encoded"], unknown>({
        decode: SchemaParser.decodeUnknownEffect(schema, { onExcessProperty: "error" }),
        encode: (value) => Effect.succeed(value),
      }),
    ),
  );
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const count = Schema.Number.check(
  Schema.makeFilter((value) => Number.isSafeInteger(value) && value >= 0),
);
const safeText = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.makeFilter((value) =>
    Array.from(value).every((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && (code < 127 || code > 159);
    }),
  ),
);
const opaque = <S extends Schema.String>(schema: S) =>
  schema.check(Schema.makeFilter(Schema.is(ReviewConfigurationId)));
const observationId = opaque(R.ObservationId);
const artifactId = opaque(R.ArtifactId);
const reviewId = opaque(R.ReviewId);
const taskId = opaque(R.TaskId);
const locator = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._[\]-]{1,256}$/));
const jsonBound = (maximum: number) =>
  Schema.makeFilter(
    (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length <= maximum,
  );

export const SecretMode = Schema.Literals(["trusted-static-host-v1", "managed-container-v1"]);
export type SecretMode = typeof SecretMode.Type;
export const SecretPreparationSelectionV1 = strict(
  Schema.Union([
    Schema.Struct({
      mode: Schema.Literal("trusted-static-host-v1"),
      installationId: ReviewConfigurationId,
      rulesId: ReviewConfigurationId,
      modelInputPolicy: Schema.Literal("closed-model-text-v1"),
      trustAcknowledgement: Schema.Struct({
        contractId: Schema.Literal("trusted-host-secret-preparation-v1"),
        contractDigest: digest,
      }),
    }),
    Schema.Struct({
      mode: Schema.Literal("managed-container-v1"),
      diagnosticExecutionId: ReviewConfigurationId,
      rulesId: ReviewConfigurationId,
      modelInputPolicy: Schema.Literal("closed-model-text-v1"),
    }),
  ]),
);
export type SecretPreparationSelectionV1 = typeof SecretPreparationSelectionV1.Type;
export const PreparationReason = Schema.Literals([
  "scanner-unavailable",
  "rules-unavailable",
  "managed-preparation-unavailable",
  "credential-guard-unavailable",
  "unsupported-content",
  "unsupported-artifact",
  "invalid-utf8",
  "unit-limit",
  "line-limit",
  "job-input-limit",
  "finding-limit",
  "span-limit",
  "vocabulary-limit",
  "output-limit",
  "time-limit",
  "cancelled",
  "invalid-report",
  "unmappable-match",
  "structure-conflict",
  "closed-review",
]);
export type PreparationReason = typeof PreparationReason.Type;
export const PreparationLimitation = Schema.Literals([
  "trusted-host-unconfined",
  "network-not-enforced",
  "detection-may-miss-secrets",
  "stdin-fragment-context",
  "all-exact-match-occurrences",
  "propagated-detected-values",
  "unsupported-material-withheld",
  "scope-withheld",
  "legacy-unprepared",
  "physical-qualification-unverified",
]);
export type PreparationLimitation = typeof PreparationLimitation.Type;
const reasons = Schema.Array(PreparationReason).check(Schema.isMaxLength(20));
const limitations = Schema.Array(PreparationLimitation).check(Schema.isMaxLength(10));
export const SecretSpan = strict(
  Schema.Struct({
    startByte: count,
    endByte: count,
    reason: Schema.Literals(["scanner-match", "detected-value", "known-credential"]),
    ruleId: Schema.NullOr(
      Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/)),
    ),
  }).check(Schema.makeFilter((span) => span.startByte < span.endByte)),
);
export type SecretSpan = typeof SecretSpan.Type;
export const PreparationOriginV1 = strict(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("source"),
      snapshotId: opaque(R.SnapshotId),
      artifactId: Schema.NullOr(artifactId),
      fileDigest: digest,
      field: Schema.Literals(["path", "text"]),
    }),
    Schema.Struct({
      kind: Schema.Literal("requirement"),
      requirementIndex: count,
      field: Schema.Literals(["id", "source", "revision", "text"]),
    }),
    Schema.Struct({ kind: Schema.Literal("artifact"), artifactId, field: locator }),
    Schema.Struct({ kind: Schema.Literal("task-text"), taskId, field: locator }),
  ]),
);
export type PreparationOriginV1 = typeof PreparationOriginV1.Type;
const state = Schema.Literals(["prepared", "withheld"]);
export const SecretPreparationObservationV1 = strict(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    id: observationId,
    reviewId,
    taskId: Schema.NullOr(taskId),
    materialId: ReviewConfigurationId,
    origin: PreparationOriginV1,
    rawDigest: digest,
    originalBytes: count.check(Schema.isLessThanOrEqualTo(4 * 1024 * 1024)),
    scannerInputDigest: Schema.NullOr(digest),
    viewArtifactId: Schema.NullOr(artifactId),
    viewDigest: Schema.NullOr(digest),
    state,
    selection: SecretPreparationSelectionV1,
    configurationDigest: digest,
    policyDigest: digest,
    provenance: Schema.Struct({
      installationId: Schema.NullOr(ReviewConfigurationId),
      protocolId: Schema.NullOr(safeText),
      toolSourceRef: Schema.NullOr(safeText),
      toolVersion: Schema.NullOr(safeText),
      executableDigest: Schema.NullOr(digest),
      rulesId: ReviewConfigurationId,
      rulesDigest: Schema.NullOr(digest),
      imageDigest: Schema.NullOr(Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/))),
      containment: Schema.Literals(["trusted-host-unconfined", "managed-container", "unavailable"]),
      network: Schema.Literals(["not-requested-not-enforced", "managed-enforced", "unavailable"]),
      qualificationEvidenceId: Schema.NullOr(ReviewConfigurationId),
    }),
    process: Schema.Struct({
      exitCode: Schema.NullOr(Schema.Number.check(Schema.makeFilter(Number.isSafeInteger))),
      termination: Schema.Literals([
        "not-started",
        "closed",
        "terminated",
        "killed",
        "closure-unconfirmed",
      ]),
      stdoutBytes: count,
      stderrBytes: count,
      truncated: Schema.Boolean,
    }),
    spans: Schema.Array(SecretSpan).check(Schema.isMaxLength(4096)),
    mapping: Schema.Literals(["all_exact_match_occurrences", "none"]),
    reasons,
    limitations,
  }).check(jsonBound(512 * 1024)),
);
export type SecretPreparationObservationV1 = typeof SecretPreparationObservationV1.Type;
export const PreparedMaterial = strict(
  Schema.Struct({
    observationId,
    viewArtifactId: Schema.NullOr(artifactId),
    state,
    rawDigest: digest,
    scannerInputDigest: Schema.NullOr(digest),
    viewDigest: Schema.NullOr(digest),
    reasons,
    limitations,
  }),
);
export type PreparedMaterial = typeof PreparedMaterial.Type;
export const SecretPreparationSummaryV1 = strict(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    reviewId,
    state: Schema.Literals(["prepared", "partial", "blocked", "legacy-unprepared"]),
    mode: Schema.NullOr(SecretMode),
    executionId: Schema.NullOr(ReviewConfigurationId),
    policyDigest: Schema.NullOr(digest),
    observationIds: Schema.Array(observationId).check(Schema.isMaxLength(4096)),
    preparedUnits: count,
    withheldUnits: count,
    limitations,
  }).check(jsonBound(512 * 1024)),
);
export type SecretPreparationSummaryV1 = typeof SecretPreparationSummaryV1.Type;
export const SecretPreparationViewV1 = strict(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    reviewId,
    observationId,
    origin: PreparationOriginV1,
    rawDigest: digest,
    scannerInputDigest: Schema.NullOr(digest),
    viewDigest: Schema.NullOr(digest),
    text: Schema.NullOr(
      Schema.String.check(
        Schema.makeFilter((value) => new TextEncoder().encode(value).length <= 65536),
      ),
    ),
    state,
    reasons,
    limitations,
  }).check(jsonBound(512 * 1024)),
);
export type SecretPreparationViewV1 = typeof SecretPreparationViewV1.Type;
export const DirectPreparationSelection = Schema.Literals([
  "responses",
  "messages",
  "openai-strict",
  "deepseek-nonthinking-json-v1",
  "openrouter-strict-v1",
]);
export type DirectPreparationSelection = typeof DirectPreparationSelection.Type;
export const ProviderBodyViewV1 = strict(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    id: artifactId,
    reviewId,
    taskId,
    selection: DirectPreparationSelection,
    selectedConnectionId: opaque(R.ConnectionId),
    executionId: ReviewConfigurationId,
    configurationDigest: digest,
    policyDigest: digest,
    bodyDigest: digest,
    serializedBytes: count.check(Schema.isLessThanOrEqualTo(1024 * 1024)),
    observationIds: Schema.Array(observationId).check(Schema.isMaxLength(4096)),
  }).check(jsonBound(512 * 1024)),
);
export type ProviderBodyViewV1 = typeof ProviderBodyViewV1.Type;

const publicText = (maximum: number) =>
  Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(maximum),
    Schema.makeFilter(
      (value) =>
        new TextDecoder().decode(new TextEncoder().encode(value)) === value &&
        Array.from(value).every((character) => {
          const code = character.charCodeAt(0);
          return code >= 32 && (code < 127 || code > 159);
        }),
    ),
  );
const publicMetadataText = publicText(256);
const publicDescription = publicText(4096);
export const PublicPreparationLimits = strict(
  Schema.Struct({
    unitBytes: Schema.Literal(65536),
    lineBytes: Schema.Literal(32768),
    units: Schema.Literal(256),
    originalBytes: Schema.Literal(4194304),
    findingsPerUnit: Schema.Literal(256),
    spansPerJob: Schema.Literal(4096),
    stdoutBytes: Schema.Literal(262144),
    stderrBytes: Schema.Literal(65536),
    automaticMs: Schema.Literal(10000),
    detailedMs: Schema.Literal(30000),
    processMs: Schema.Literal(2000),
  }),
);
export const PublicPreparationInstallation = strict(
  Schema.Struct({
    installationId: ReviewConfigurationId,
    rulesId: ReviewConfigurationId,
    protocolId: Schema.Literal("gitleaks-stdin-unredacted-v1"),
    toolSourceRef: publicMetadataText,
    toolVersion: publicMetadataText,
    platform: publicMetadataText,
    architecture: publicMetadataText,
    executableDigest: digest,
    rulesDigest: digest,
    qualification: Schema.Literal("qualified"),
    qualificationEvidenceId: ReviewConfigurationId,
    declaredClasses: Schema.Array(publicMetadataText).check(Schema.isMaxLength(32)),
    omissions: Schema.Array(publicMetadataText).check(Schema.isMaxLength(32)),
    containment: Schema.Literal("trusted-host-unconfined"),
    network: Schema.Literal("not-requested-not-enforced"),
    trustDescription: publicDescription,
  }),
);
export type PublicPreparationInstallation = typeof PublicPreparationInstallation.Type;
export const PublicReviewSettingsV2 = strict(
  Schema.Struct({
    ...PublicReviewSettings.fields,
    schemaVersion: Schema.Literal(2),
    secretPreparation: Schema.Struct({
      contract: Schema.Struct({
        contractId: Schema.Literal("trusted-host-secret-preparation-v1"),
        contractDigest: digest,
        description: publicDescription,
      }),
      limits: PublicPreparationLimits,
      installations: Schema.Array(PublicPreparationInstallation),
      executions: Schema.Array(
        Schema.Struct({
          executionId: ReviewConfigurationId,
          selection: Schema.NullOr(SecretPreparationSelectionV1),
          availability: ReviewAvailability,
        }),
      ),
    }),
  }),
);
export type PublicReviewSettingsV2 = typeof PublicReviewSettingsV2.Type;
