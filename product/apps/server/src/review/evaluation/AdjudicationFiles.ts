import * as Schema from "effect/Schema";
import { applyHumanLabels, type Adjudication } from "./Adjudicator.ts";
import { ComparisonSystem, type EmittedFinding } from "./EvaluationRecords.ts";

// File formats under runs/<runId>/<system>/: <case>.adjudication.json (the adjudication) and
// <case>.pending.json (unresolved findings for a person to label). Both are local evaluation data.

const AdjudicatedFindingSchema = Schema.Struct({
  findingId: Schema.String,
  adjudication: Schema.Literals(["confirmed", "contradicted", "unresolved", "duplicate"]),
  matchedReferenceId: Schema.NullOr(Schema.String),
  duplicateOf: Schema.NullOr(Schema.String),
  reason: Schema.String,
  fabricatedReproduction: Schema.Boolean,
  labelledBy: Schema.NullOr(Schema.String),
  labelledAt: Schema.NullOr(Schema.String),
});
const AdjudicationSchema = Schema.Struct({
  caseId: Schema.String,
  findings: Schema.Array(AdjudicatedFindingSchema),
  missedReferenceIds: Schema.Array(Schema.String),
  responsibleTestEdits: Schema.Array(
    Schema.Struct({ referenceId: Schema.String, named: Schema.Boolean }),
  ),
});
export const StoredAdjudication = Schema.Struct({
  system: ComparisonSystem,
  runId: Schema.String,
  adjudication: AdjudicationSchema,
});
export type StoredAdjudication = typeof StoredAdjudication.Type;

const PendingItem = Schema.Struct({
  findingId: Schema.String,
  claim: Schema.String,
  path: Schema.String,
  lineStart: Schema.Number,
  lineEnd: Schema.Number,
  reason: Schema.String,
  label: Schema.NullOr(Schema.Literals(["confirmed", "contradicted"])),
  labelledBy: Schema.NullOr(Schema.String),
  labelledAt: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
});
export const PendingFile = Schema.Struct({
  caseId: Schema.String,
  system: ComparisonSystem,
  runId: Schema.String,
  items: Schema.Array(PendingItem),
});
export type PendingFile = typeof PendingFile.Type;

const decodeStored = Schema.decodeUnknownOption(StoredAdjudication, { onExcessProperty: "error" });
const decodePending = Schema.decodeUnknownOption(PendingFile, { onExcessProperty: "error" });

/** The pending-review file for one adjudication: every unresolved finding, labels left empty. */
export const pendingFor = (input: {
  readonly caseId: string;
  readonly system: ComparisonSystem;
  readonly runId: string;
  readonly adjudication: Adjudication;
  readonly findings: ReadonlyArray<EmittedFinding>;
}): PendingFile => ({
  caseId: input.caseId,
  system: input.system,
  runId: input.runId,
  items: input.adjudication.findings
    .filter((finding) => finding.adjudication === "unresolved")
    .map((finding) => {
      const emitted = input.findings.find((entry) => entry.findingId === finding.findingId)!;
      return {
        findingId: finding.findingId,
        claim: emitted.claim,
        path: emitted.path,
        lineStart: emitted.lineStart,
        lineEnd: emitted.lineEnd,
        reason: finding.reason,
        label: null,
        labelledBy: null,
        labelledAt: null,
        note: null,
      };
    }),
});

/**
 * Applies a filled pending file to its stored adjudication. Both files are schema-checked and
 * must name the same case, run and system. Re-applying a label a finding already carries changes
 * nothing; a different label for an already labelled finding is refused. Returns the new stored
 * adjudication and how many labels were newly applied.
 */
export const applyPending = (input: {
  readonly stored: unknown;
  readonly pending: unknown;
  readonly by: string;
  readonly draftedBy: string;
  readonly now: string;
}): { readonly stored: StoredAdjudication; readonly applied: number } => {
  const stored = decodeStored(input.stored);
  if (stored._tag === "None") throw new Error("The stored adjudication is invalid.");
  const pending = decodePending(input.pending);
  if (pending._tag === "None") throw new Error("The pending file is invalid.");
  const { adjudication, runId, system } = stored.value;
  const target = pending.value;
  if (target.caseId !== adjudication.caseId)
    throw new Error(`Pending file is for case ${target.caseId}, not ${adjudication.caseId}.`);
  if (target.runId !== runId)
    throw new Error(`Pending file is for run ${target.runId}, not ${runId}.`);
  if (target.system !== system)
    throw new Error(`Pending file is for system ${target.system}, not ${system}.`);

  const labels = [];
  for (const item of target.items) {
    if (item.label === null) continue;
    const current = adjudication.findings.find((finding) => finding.findingId === item.findingId);
    if (current !== undefined && current.labelledBy !== null) {
      if (current.adjudication === item.label) continue;
      throw new Error(
        `${item.findingId} is already labelled ${current.adjudication} by ${current.labelledBy}; refusing ${item.label}.`,
      );
    }
    labels.push({
      findingId: item.findingId,
      label: item.label,
      labelledBy: item.labelledBy ?? input.by,
      labelledAt: item.labelledAt ?? input.now,
    });
  }
  return {
    stored: {
      ...stored.value,
      adjudication: applyHumanLabels(adjudication, labels, input.draftedBy),
    },
    applied: labels.length,
  };
};
