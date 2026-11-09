import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import {
  ArtifactId,
  ObservationId,
  ReviewId,
  SecurityMethod,
  SnapshotId,
  TaskId,
} from "./contracts.ts";

export const AttackClass = Schema.Literals([
  "authentication",
  "authorization",
  "object_ownership",
  "tenant_isolation",
]);
export type AttackClass = typeof AttackClass.Type;
export const CoverageUnitId = TrimmedNonEmptyString.pipe(Schema.brand("CoverageUnitId"));
export type CoverageUnitId = typeof CoverageUnitId.Type;
/** Stable across snapshots: surface, boundary, subsystem and attack class only. */
export const InvestigationUnitKey = TrimmedNonEmptyString.pipe(
  Schema.brand("InvestigationUnitKey"),
);
export type InvestigationUnitKey = typeof InvestigationUnitKey.Type;
/** Stable claim identity derived from semantic inputs, never a line or title. */
export const RootCauseId = TrimmedNonEmptyString.pipe(Schema.brand("RootCauseId"));
export type RootCauseId = typeof RootCauseId.Type;
export const CoverageInputKind = Schema.Literals([
  "caller",
  "preventing_control",
  "requirement",
  "dependency",
  "configuration",
]);
export type CoverageInputKind = typeof CoverageInputKind.Type;
/** A recorded dependency of a conclusion. Requirement/configuration refs address a snapshot digest. */
export const CoverageInputRef = Schema.Struct({
  kind: CoverageInputKind,
  path: Schema.NullOr(TrimmedNonEmptyString),
  digest: Schema.String,
});
export type CoverageInputRef = typeof CoverageInputRef.Type;
export const CoverageInputs = Schema.Array(CoverageInputRef);
export type CoverageInputs = typeof CoverageInputs.Type;
export const CoverageClaimOutcome = Schema.Literals(["supported", "rejected", "unresolved"]);
export type CoverageClaimOutcome = typeof CoverageClaimOutcome.Type;
/** A claim's conclusion and the inputs it depended on. Rejection is not unit closure. */
export const CoverageClaim = Schema.Struct({
  rootCauseId: RootCauseId,
  unitKey: InvestigationUnitKey,
  inputs: CoverageInputs,
  observationIds: Schema.Array(ObservationId),
  outcome: CoverageClaimOutcome,
});
export type CoverageClaim = typeof CoverageClaim.Type;

/** A source locator, not an execution observation or a grant to read the artifact. */
export const SourceRef = Schema.Struct({
  artifactId: ArtifactId,
  path: TrimmedNonEmptyString,
  startLine: PositiveInt,
  endLine: PositiveInt,
}).check(Schema.makeFilter((ref) => ref.endLine >= ref.startLine));
export type SourceRef = typeof SourceRef.Type;

export const SecurityContextEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals([
    "entry_point",
    "principal",
    "protected_resource",
    "trust_boundary",
    "preventing_control",
  ]),
  summary: TrimmedNonEmptyString,
  basis: Schema.Literals(["observation", "interpretation", "assumption"]),
  sourceRefs: Schema.Array(SourceRef),
}).check(Schema.makeFilter((entry) => entry.sourceRefs.length > 0 || entry.basis === "assumption"));
export type SecurityContextEntry = typeof SecurityContextEntry.Type;

export const SECURITY_CONTEXT_MAX_ENTRIES = 64;
/** UTF-8 bytes of the admitted entries array, including JSON framing. Metadata is not source content. */
export const SECURITY_CONTEXT_MAX_BYTES = 32 * 1024;
const entryBytes = (entries: ReadonlyArray<SecurityContextEntry>) =>
  new TextEncoder().encode(JSON.stringify(entries)).byteLength;
const contextShape = Schema.Struct({
  id: ArtifactId,
  snapshotId: SnapshotId,
  sourceVersion: TrimmedNonEmptyString,
  producerTaskId: TaskId,
  entries: Schema.Array(SecurityContextEntry),
  omitted: Schema.Array(TrimmedNonEmptyString),
});
const boundedContext = contextShape.check(
  Schema.makeFilter(
    (context) =>
      context.entries.length <= SECURITY_CONTEXT_MAX_ENTRIES &&
      entryBytes(context.entries) <= SECURITY_CONTEXT_MAX_BYTES,
  ),
);
/** Admission keeps complete entries and records each excluded ID, on both decode and encode. */
export const SecurityContext = contextShape.pipe(
  Schema.decodeTo(
    Schema.toType(boundedContext),
    SchemaTransformation.transform<typeof contextShape.Type, typeof contextShape.Type>({
      decode: (context) => {
        const entries: SecurityContextEntry[] = [];
        const omitted = [...context.omitted];
        let bytes = 2;
        for (const entry of context.entries) {
          const cost = entryBytes([entry]) - 2 + (entries.length > 0 ? 1 : 0);
          if (
            entries.length >= SECURITY_CONTEXT_MAX_ENTRIES ||
            bytes + cost > SECURITY_CONTEXT_MAX_BYTES
          ) {
            omitted.push(entry.id);
          } else {
            entries.push(entry);
            bytes += cost;
          }
        }
        return { ...context, entries, omitted };
      },
      encode: (context) => context,
    }),
  ),
);
export type SecurityContext = typeof SecurityContext.Type;

const checkShape = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["source_assessment", "local_execution", "active_application"]),
  summary: TrimmedNonEmptyString,
  sourceRefs: Schema.Array(SourceRef),
  /** References only; managed evidence policy still owns execution claims. */
  evidenceRefs: Schema.Array(ObservationId),
});
export const CoverageCheck = Schema.Struct({ ...checkShape.fields, producerTaskId: TaskId });
export type CoverageCheck = typeof CoverageCheck.Type;
export const CoverageDisposition = Schema.Literals([
  "pending",
  "in_progress",
  "investigated",
  "blocked",
  "not_applicable",
  "unfinished",
]);
export type CoverageDisposition = typeof CoverageDisposition.Type;
const unitShape = Schema.Struct({
  id: CoverageUnitId,
  surface: TrimmedNonEmptyString,
  boundary: TrimmedNonEmptyString,
  subsystem: TrimmedNonEmptyString,
  attackClass: AttackClass,
  sourceVersion: TrimmedNonEmptyString,
  /** Optional for retained M4.1 history; new units record it. */
  key: Schema.optionalKey(InvestigationUnitKey),
  inputs: Schema.optionalKey(CoverageInputs),
  claims: Schema.optionalKey(Schema.Array(CoverageClaim)),
  blockers: Schema.Array(TrimmedNonEmptyString),
  remainingWork: Schema.Array(TrimmedNonEmptyString),
});
/** Investigated records work performed. It is never an assurance about the code. */
export const CoverageUnit = Schema.Struct({
  ...unitShape.fields,
  producerTaskId: TaskId,
  checks: Schema.Array(CoverageCheck),
  evidenceRefs: Schema.Array(ObservationId),
  disposition: CoverageDisposition,
}).check(
  Schema.makeFilter((unit) => unit.disposition !== "investigated" || unit.checks.length > 0),
);
export type CoverageUnit = typeof CoverageUnit.Type;
const proposalShape = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("add_unit"), unit: unitShape }),
  Schema.Struct({
    kind: Schema.Literal("update_unit"),
    unitId: CoverageUnitId,
    requestedDisposition: CoverageDisposition,
    checks: Schema.Array(checkShape),
    evidenceRefs: Schema.Array(ObservationId),
    blockers: Schema.Array(TrimmedNonEmptyString),
    remainingWork: Schema.Array(TrimmedNonEmptyString),
    inputs: Schema.optionalKey(CoverageInputs),
    claims: Schema.optionalKey(Schema.Array(CoverageClaim)),
  }),
]);
/** Reject state/producer fields even when the caller uses the default decoder options. */
export const CoverageUpdateProposal = Schema.Unknown.pipe(
  Schema.decodeTo(
    proposalShape,
    SchemaTransformation.transformEffect<typeof proposalShape.Encoded, unknown>({
      decode: SchemaParser.decodeUnknownEffect(proposalShape, { onExcessProperty: "error" }),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type CoverageUpdateProposal = typeof CoverageUpdateProposal.Type;

export const SecurityHypothesis = Schema.Struct({
  actor: TrimmedNonEmptyString,
  resource: TrimmedNonEmptyString,
  violatedRule: TrimmedNonEmptyString,
  necessaryConditions: Schema.Array(TrimmedNonEmptyString),
  strongestPreventingControl: Schema.NullOr(
    Schema.Struct({
      summary: TrimmedNonEmptyString,
      sourceRefs: Schema.Array(SourceRef),
    }),
  ),
  supportedOutcome: Schema.Literals(["observed", "source_supported", "unresolved"]),
  coverageUnitIds: Schema.Array(CoverageUnitId),
});
export type SecurityHypothesis = typeof SecurityHypothesis.Type;

/** The model-facing structured result. The engine validates it again before any ledger write. */
export const SecurityProposal = Schema.Struct({
  coverageUpdates: Schema.Array(CoverageUpdateProposal).check(Schema.isMaxLength(64)),
  hypotheses: Schema.Array(SecurityHypothesis).check(Schema.isMaxLength(64)),
});
export type SecurityProposal = typeof SecurityProposal.Type;

/**
 * Coverage companion classes that the initial authorization profile deliberately leaves out.
 * They are reported as unexamined scope, never as investigated or secure.
 */
export const UnexaminedSecurityAttackClasses = [
  "resource_exhaustion",
  "native_memory",
  "cloud_specific",
] as const;

/** The pinned upstream revision named by GUI and export text. */
export const AdaptedSecurityMethodRevision = "c1c8a8c1471069fb0e188eeaff69b8e8db6564a8";

/** Adapted means the method was rewritten here. It is not upstream-conformant. */
export const adaptedSecurityMethodStatement = `Security coverage uses a method adapted from Cloudflare's security-audit-skill at revision ${AdaptedSecurityMethodRevision}; it is not upstream-conformant.`;

/** `investigated` records that an investigation happened, never that the code is secure. */
export const investigatedSecurityCoverageStatement =
  "Investigated means an investigation was recorded for the unit. It does not mean the code is secure.";

export const SecurityCoverageClosedReason = Schema.Literals([
  "complete",
  "budget_exhausted",
  "cancelled",
  "failed",
]);
export type SecurityCoverageClosedReason = typeof SecurityCoverageClosedReason.Type;

/** One recorded coverage unit as shown by the GUI and export. No evidence state is derived here. */
export const SecurityCoverageUnitView = Schema.Struct({
  id: CoverageUnitId,
  surface: TrimmedNonEmptyString,
  boundary: TrimmedNonEmptyString,
  subsystem: TrimmedNonEmptyString,
  attackClass: AttackClass,
  disposition: CoverageDisposition,
  blockers: Schema.Array(TrimmedNonEmptyString),
  remainingWork: Schema.Array(TrimmedNonEmptyString),
});
export type SecurityCoverageUnitView = typeof SecurityCoverageUnitView.Type;

export const SecurityCoverageView = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  reviewId: ReviewId,
  method: SecurityMethod,
  methodStatement: Schema.String,
  investigatedStatement: Schema.String,
  unexaminedAttackClasses: Schema.Array(TrimmedNonEmptyString),
  closedReason: Schema.NullOr(SecurityCoverageClosedReason),
  units: Schema.Array(SecurityCoverageUnitView),
});
export type SecurityCoverageView = typeof SecurityCoverageView.Type;

/** Engine-owned guidance granted to adapted roles; pinned product data, never repository text. */
export const SecurityGuidanceContent = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
      text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65536)),
    }),
  ),
});
export type SecurityGuidanceContent = typeof SecurityGuidanceContent.Type;
