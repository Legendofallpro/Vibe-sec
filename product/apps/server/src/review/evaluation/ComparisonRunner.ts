import type * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type {
  CaseId,
  ComparisonSystem,
  QualificationRecord,
  RecordedRun,
} from "./EvaluationRecords.ts";

export class UnqualifiedCaseError extends Schema.TaggedError<UnqualifiedCaseError>()(
  "UnqualifiedCaseError",
  { caseIds: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `Cases are not qualified to run: ${this.caseIds.join(", ")}.`;
  }
}

/**
 * The only way into a comparison run: every requested case must be `ready`. A runner calls this
 * with fresh CaseQualification records before materializing anything.
 */
export const admitCases = (records: ReadonlyArray<QualificationRecord>) => {
  const refused = records.filter((record) => record.status !== "ready");
  return refused.length > 0
    ? Effect.fail(new UnqualifiedCaseError({ caseIds: refused.map((record) => record.caseId) }))
    : Effect.succeed(records.map((record) => record.caseId));
};

/**
 * Seam for the comparison runner (not implemented here; it needs the review engine work).
 *
 * For each admitted case and each system, a runner:
 * 1. materializes the case into a fresh directory (CaseMaterializer.materialize) and registers
 *    `repoPath` as the review repository;
 * 2. calls `ReviewService.create` with `input: { kind: "committed", baseRef, headRef }`, the
 *    case `requirements.md` as the only requirement text, and the given profile id/version;
 * 3. gives every system the same aggregate budget: the same `ReviewLimits` (job time, model
 *    requests, checks) applied per case, and the same total across the run;
 * 4. records one RecordedRun per attempt, including setup failures, timeouts and cancellations,
 *    and leaves adjudication to the evaluator. Reference files are read only after the review
 *    finishes, to adjudicate.
 */
export interface ComparisonRunner {
  readonly run: (
    caseIds: ReadonlyArray<CaseId>,
    system: ComparisonSystem,
    profile: { readonly id: C.ProfileId; readonly version: number },
  ) => Effect.Effect<ReadonlyArray<RecordedRun>, UnqualifiedCaseError>;
}
