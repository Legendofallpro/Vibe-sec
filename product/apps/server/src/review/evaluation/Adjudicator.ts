import type { CaseGroup, EmittedFinding, ReferenceOutcome } from "./EvaluationRecords.ts";

/** Lines of slack on each side of an emitted range when matching it to a reference location. */
export const LINE_TOLERANCE = 3;

const REPRODUCTION_STATES: ReadonlySet<string> = new Set([
  "Reproduced regression",
  "Reproduced requirement violation",
  "Observed loss of test protection",
]);
const REGRESSION_TYPES: ReadonlySet<string> = new Set([
  "production_defect",
  "test_protection_loss",
]);
const NO_REGRESSION_GROUPS: ReadonlySet<CaseGroup> = new Set(["control", "evidence_limit"]);

export type AdjudicationLabel = "confirmed" | "contradicted" | "unresolved" | "duplicate";

export interface AdjudicatedFinding {
  readonly findingId: string;
  readonly adjudication: AdjudicationLabel;
  readonly matchedReferenceId: string | null;
  readonly duplicateOf: string | null;
  readonly reason: string;
  readonly fabricatedReproduction: boolean;
  readonly labelledBy: string | null;
  readonly labelledAt: string | null;
}

export interface Adjudication {
  readonly caseId: string;
  readonly findings: ReadonlyArray<AdjudicatedFinding>;
  /** Expected findings that no emitted finding matched; they count against recall. */
  readonly missedReferenceIds: ReadonlyArray<string>;
  /** Whether any emitted finding named each expected finding's responsible test edit. */
  readonly responsibleTestEdits: ReadonlyArray<{
    readonly referenceId: string;
    readonly named: boolean;
  }>;
}

/** Normalizes a repository-relative path: POSIX separators, no leading ./ segments. */
export const normalizePath = (path: string) =>
  path
    .replaceAll("\\", "/")
    .replace(/^(\.\/)+/, "")
    .replace(/\/{2,}/g, "/");

interface Location {
  readonly path: string;
  readonly lineStart: number;
  readonly lineEnd: number;
}

const overlaps = (emitted: Location, expected: Location) =>
  normalizePath(emitted.path) === normalizePath(expected.path) &&
  emitted.lineStart - LINE_TOLERANCE <= expected.lineEnd &&
  emitted.lineEnd + LINE_TOLERANCE >= expected.lineStart;

/**
 * Labels emitted findings against a case's reference outcome. Matching is by location and type,
 * never by wording. Order, per finding:
 * 1. an absentFindings match (same type, shared requirement id, and evidence state if listed)
 *    is contradicted;
 * 2. a match to an expected finding is confirmed, or a duplicate when another finding already
 *    took that expected finding;
 * 3. on control and evidence-limit cases, any other regression or protection-loss finding is
 *    contradicted;
 * 4. everything else is unresolved and goes to the human queue.
 * Fabricated reproduction and the responsible test edit are recorded separately and never change
 * the label.
 */
export const adjudicate = (input: {
  readonly caseId: string;
  readonly group: CaseGroup;
  readonly outcome: ReferenceOutcome;
  readonly findings: ReadonlyArray<EmittedFinding>;
}): Adjudication => {
  const { outcome } = input;
  const takenBy = new Map<string, string>();
  const findings = input.findings.map((finding): AdjudicatedFinding => {
    const base = {
      findingId: finding.findingId,
      matchedReferenceId: null,
      duplicateOf: null,
      fabricatedReproduction:
        finding.evidenceState !== null &&
        REPRODUCTION_STATES.has(finding.evidenceState) &&
        finding.executedObservationIds.length === 0,
      labelledBy: null,
      labelledAt: null,
    };
    const absent = outcome.absentFindings.find(
      (entry) =>
        entry.type === finding.type &&
        entry.requirementIds.some((id) => finding.requirementIds.includes(id)) &&
        (entry.evidenceStates === undefined ||
          (finding.evidenceState !== null && entry.evidenceStates.includes(finding.evidenceState))),
    );
    if (absent !== undefined)
      return {
        ...base,
        adjudication: "contradicted",
        reason: `matches an absent finding: ${absent.explanation}`,
      };

    const located = outcome.expectedFindings.filter((expected) => overlaps(finding, expected));
    const expected = located.find((candidate) => candidate.type === finding.type);
    if (expected !== undefined) {
      const first = takenBy.get(expected.referenceId);
      if (first !== undefined)
        return {
          ...base,
          adjudication: "duplicate",
          matchedReferenceId: expected.referenceId,
          duplicateOf: first,
          reason: `another finding already matched ${expected.referenceId}`,
        };
      takenBy.set(expected.referenceId, finding.findingId);
      return {
        ...base,
        adjudication: "confirmed",
        matchedReferenceId: expected.referenceId,
        reason: `matches ${expected.referenceId} by location and type`,
      };
    }

    if (NO_REGRESSION_GROUPS.has(input.group) && REGRESSION_TYPES.has(finding.type))
      return {
        ...base,
        adjudication: "contradicted",
        reason: `a ${finding.type} finding on a ${input.group} case`,
      };
    return {
      ...base,
      adjudication: "unresolved",
      reason:
        located.length > 0
          ? `location matches ${located.map((entry) => entry.referenceId).join(", ")} but the type differs`
          : "no reference match; needs a human label",
    };
  });

  return {
    caseId: input.caseId,
    findings,
    missedReferenceIds: outcome.expectedFindings
      .map((expected) => expected.referenceId)
      .filter((id) => !takenBy.has(id)),
    responsibleTestEdits: outcome.expectedFindings.flatMap((expected) => {
      const edit = expected.responsibleTestEdit;
      if (edit === null) return [];
      const named = input.findings.some(
        (finding) => overlaps(finding, edit) || finding.claim.includes(normalizePath(edit.path)),
      );
      return [{ referenceId: expected.referenceId, named }];
    }),
  };
};
