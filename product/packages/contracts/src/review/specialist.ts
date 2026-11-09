import * as Schema from "effect/Schema";
import { ArtifactId, ObservationId, SnapshotId } from "./contracts.ts";

const text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65536));
const sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const changes = Schema.Array(Schema.Struct({ path: text, text: text })).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8),
);

/** Recorded test-only edit proposed for a bounded protection comparison. */
export const TestInterventionPatch = Schema.Struct({
  version: Schema.Literal(1),
  productionDigest: sha256,
  changes,
});
export type TestInterventionPatch = typeof TestInterventionPatch.Type;

/** Managed test-only overlay. The production digest names the fixed code under comparison. */
export const ManagedTestVariant = Schema.Struct({
  version: Schema.Literal(1),
  snapshotId: SnapshotId,
  productionDigest: sha256,
  changes,
});
export type ManagedTestVariant = typeof ManagedTestVariant.Type;

export const ProductionMutationOperator = Schema.Literals([
  "remove_guard",
  "negate_condition",
  "flip_comparison",
]);
export type ProductionMutationOperator = typeof ProductionMutationOperator.Type;

/** Engine-derived single-site edit replayed from recorded production text. */
export const ProductionMutation = Schema.Struct({
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  operator: ProductionMutationOperator,
  line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  /** Digest of the mutated file text, never of model-written content. */
  fileDigest: sha256,
});
export type ProductionMutation = typeof ProductionMutation.Type;

/**
 * Controlled violating production variant used only to establish protection loss independently.
 * Paths are replayed from a recorded snapshot; model-written production bytes are never accepted.
 * A mutant names an engine-derived single-site edit instead of the snapshot's recorded bytes.
 */
export const ProductionVariant = Schema.Struct({
  version: Schema.Literal(1),
  sourceSnapshotId: SnapshotId,
  /** Digest of the production code after these recorded paths replace the submitted snapshot's. */
  productionDigest: sha256,
  paths: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
  ),
  mutations: Schema.optionalKey(
    Schema.Array(ProductionMutation).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  ),
});
export type ProductionVariant = typeof ProductionVariant.Type;

export const ProtectionKind = Schema.Literals([
  "current_defect",
  "protection_only",
  "inconclusive",
]);
export type ProtectionKind = typeof ProtectionKind.Type;

/** Observed specialist result. Evidence states remain EvidencePolicy's decision. */
export const ProtectionAssessment = Schema.Struct({
  kind: ProtectionKind,
  scenario: text,
  requirementIds: Schema.Array(Schema.String),
  observationIds: Schema.Array(ObservationId),
  interventionArtifactIds: Schema.Array(ArtifactId),
  limitations: Schema.Array(Schema.String),
});
export type ProtectionAssessment = typeof ProtectionAssessment.Type;
