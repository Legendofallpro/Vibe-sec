import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { PositiveInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ArtifactId, ObservationId, SnapshotId, TaskId } from "./contracts.ts";

export const AttackClass = Schema.Literals([
  "authentication",
  "authorization",
  "object_ownership",
  "tenant_isolation",
]);
export type AttackClass = typeof AttackClass.Type;
export const CoverageUnitId = TrimmedNonEmptyString.pipe(Schema.brand("CoverageUnitId"));
export type CoverageUnitId = typeof CoverageUnitId.Type;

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
