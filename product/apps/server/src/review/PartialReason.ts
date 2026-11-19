import type * as C from "@t3tools/contracts";

/** Limitation codes that disclose a coverage boundary rather than a step that failed. */
const coverageLimitCodes = new Set([
  "DIAGNOSTIC_PARTIAL",
  "DIAGNOSTIC_FAILED",
  "UNREVIEWED_SCOPE",
  "PREPARATION_SCOPE_WITHHELD",
]);

interface RecordedEvent {
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

const limitationCode = (event: RecordedEvent): string =>
  typeof event.payload.code === "string" && event.payload.code.length > 0
    ? event.payload.code
    : "unavailable";

/**
 * Explain a partial review from the events already recorded. It never upgrades or changes the
 * state: a partial review with only coverage limitations is distinguished from one whose planned
 * work did not finish.
 */
export const derivePartialReason = (
  state: C.ReviewState,
  events: ReadonlyArray<RecordedEvent>,
): C.PartialReason | undefined => {
  if (state !== "partial") return undefined;
  const limited = events.filter((event) => event.type.endsWith(".limited"));
  const codes = [...new Set(limited.map(limitationCode))];
  const workLimited = limited.some(
    (event) => event.type !== "review.limited" || !coverageLimitCodes.has(limitationCode(event)),
  );
  const completedTaskIds = new Set(
    events
      .filter((event) => event.type === "task.completed")
      .map((event) => String(event.payload.taskId)),
  );
  const missingPlannedWork = events.some(
    (event) =>
      event.type === "task.dispatch" && !completedTaskIds.has(String(event.payload.taskId)),
  );
  // With no recorded limitation and no unfinished planned task, the reason is unknown; report it
  // as unfinished rather than claiming every step completed.
  const coverageOnly = limited.length > 0 && !workLimited && !missingPlannedWork;
  return {
    kind: coverageOnly ? "coverage_gaps_only" : "work_incomplete",
    codes,
  };
};
