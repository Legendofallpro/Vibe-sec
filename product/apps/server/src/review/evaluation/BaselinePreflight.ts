import * as Effect from "effect/Effect";
import * as Adjudicator from "./Adjudicator.ts";
import type { LoadedCase } from "./EvaluationRecords.ts";

const CREDENTIAL = "ANTHROPIC_API_KEY";

/**
 * Checks a baseline run before any case starts or any money is spent: the provider credential is
 * present, and every case to run has a valid reference outcome to adjudicate against. The outcome
 * is only validated here; nothing from it reaches the agent's workspace.
 */
export const preflightBaselineRun = (input: {
  readonly cases: ReadonlyArray<LoadedCase>;
  readonly env: Readonly<Record<string, string | undefined>>;
}) =>
  Effect.gen(function* () {
    const problems: Array<string> = [];
    const key = input.env[CREDENTIAL];
    if (key === undefined || key.trim().length === 0)
      problems.push(`${CREDENTIAL} is not set; no case was started and no attempt was recorded.`);
    for (const loaded of input.cases) {
      const outcome = yield* Adjudicator.readReferenceOutcome(loaded).pipe(Effect.result);
      if (outcome._tag === "Failure")
        problems.push(
          `${loaded.record.id}: reference outcome is missing or invalid; refusing to launch any case.`,
        );
    }
    return { problems };
  });

/** The `baseline.ts --dry-run` report: what a live run would do, and what it needs first. */
export const renderDryRun = (input: {
  readonly ready: ReadonlyArray<string>;
  readonly blocked: ReadonlyArray<{
    readonly caseId: string;
    readonly reasons: ReadonlyArray<string>;
  }>;
  readonly timeoutMs: number;
  readonly maxTurns: number;
}) => {
  const minutes = input.timeoutMs / 60_000;
  return [
    "Baseline dry run. No container was started and no provider was contacted.",
    `Cases that would run (${input.ready.length}): ${input.ready.join(", ") || "none"}`,
    input.blocked.length === 0
      ? "Not runnable (0)"
      : `Not runnable (${input.blocked.length}): ${input.blocked
          .map((entry) => `${entry.caseId} (${entry.reasons.join("; ")})`)
          .join(", ")}`,
    `Budget per case: ${minutes} min wall clock, at most ${input.maxTurns} agent turns (claude -p --max-turns).`,
    `Worst case: ${input.ready.length * input.maxTurns} agent turns and ${input.ready.length * minutes} min of agent time.`,
    "Not capped: model requests and cost are unknown in advance; the CLI reports a cost estimate per case afterwards.",
    "Required before a live run: written approval from the owner naming a spending cap and the account;",
    "  then VIBE_SEC_BASELINE_APPROVED=1, ANTHROPIC_API_KEY for that account, and Docker running.",
  ].join("\n");
};
