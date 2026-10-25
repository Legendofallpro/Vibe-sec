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
