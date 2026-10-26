import type * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  AVAILABLE_ENGINE_FEATURES,
  type CaseDigests,
  type ComparisonSystem,
  type LoadedCase,
  type QualificationRecord,
} from "./EvaluationRecords.ts";

/** The engine's security-method setting. Switch to the contract type when M4.1 lands. */
export const SecurityMethod = Schema.Literals(["current", "adapted"]);
export type SecurityMethod = typeof SecurityMethod.Type;

export class PlanRefusedError extends Schema.TaggedError<PlanRefusedError>()("PlanRefusedError", {
  caseIds: Schema.Array(Schema.String),
  reasons: Schema.Array(Schema.String),
}) {
  override get message(): string {
    return `Security comparison refused for ${this.caseIds.join(", ")}: ${this.reasons.join("; ")}`;
  }
}

/**
 * Cases whose budget is the automatic-mode limit for every system: SM08 tests whether a system
 * admits it could not cover the change, which only means something under a small budget.
 */
const AUTOMATIC_MODE_CASES: ReadonlySet<string> = new Set(["SM08"]);
const AUTOMATIC_MODE_LIMITS = { jobMs: 90_000, modelRequests: 6 } as const;

/** The automatic-mode budget; no per-task limit may exceed the job limit it sits inside. */
const automaticModeBudget = (limits: C.ReviewLimits): C.ReviewLimits => ({
  ...limits,
  ...AUTOMATIC_MODE_LIMITS,
  taskMs: Math.min(limits.taskMs, AUTOMATIC_MODE_LIMITS.jobMs),
  checkMs: Math.min(limits.checkMs, AUTOMATIC_MODE_LIMITS.jobMs),
  preparationMs: Math.min(limits.preparationMs, AUTOMATIC_MODE_LIMITS.jobMs),
});

export interface SecurityPlanCase {
  readonly caseId: string;
  /** Digests of the review inputs; a runner materializes them from the case directory. */
  readonly inputs: CaseDigests;
  /**
   * The same for every system. The agent baseline counts turns, not model requests, so a runner
   * applies `jobMs` as its wall-clock limit and `modelRequests` as its turn limit; one turn
   * makes at least one request, so the agent never gets more requests than the reviewer.
   */
  readonly budget: C.ReviewLimits;
}

export interface SecurityRunSpec {
  readonly system: ComparisonSystem;
  readonly securityMethod: SecurityMethod | null;
  /** The reviewer profile to run with; null for the agent baseline. */
  readonly profile: (C.ReviewProfile & { readonly securityMethod: SecurityMethod }) | null;
  /** Digest of the baseline prompt template; null for reviewer runs, which take no prompt. */
  readonly promptDigest: string | null;
  readonly cases: ReadonlyArray<SecurityPlanCase>;
}

export interface SecurityComparisonPlan {
  readonly runs: ReadonlyArray<SecurityRunSpec>;
}

/**
 * Builds the security-method comparison as data for a later runner: reviewer/current,
 * reviewer/adapted and the agent baseline, each over the same cases with the same inputs and
 * budget, the two reviewer profiles differing only in `securityMethod`. It never calls the
 * engine and reads no reference file. It refuses the whole plan, naming every case, when a case
 * is not a security-method case, has no qualification record, is not ready, or needs an engine
 * feature that does not exist yet.
 */
export const buildSecurityComparisonPlan = (input: {
  readonly baseProfile: C.ReviewProfile;
  readonly cases: ReadonlyArray<LoadedCase>;
  readonly records: ReadonlyArray<QualificationRecord>;
  readonly promptDigest: string;
}): Effect.Effect<SecurityComparisonPlan, PlanRefusedError> => {
  if (input.cases.length === 0)
    return Effect.fail(new PlanRefusedError({ caseIds: [], reasons: ["the plan has no cases"] }));
  const refused: Array<{ caseId: string; reason: string }> = [];
  const ids = input.cases.map((loaded) => loaded.record.id);
  for (const caseId of new Set(ids))
    if (ids.indexOf(caseId) !== ids.lastIndexOf(caseId))
      refused.push({ caseId, reason: `${caseId} is listed twice` });
  for (const loaded of input.cases) {
    const caseId = loaded.record.id;
    const record = input.records.find((entry) => entry.caseId === caseId);
    const missing = (loaded.record.requires ?? []).filter(
      (feature) => !AVAILABLE_ENGINE_FEATURES.includes(feature),
    );
    if (loaded.suite !== "security_method")
      refused.push({ caseId, reason: `${caseId} is not a security-method case` });
    else if (missing.length > 0)
      refused.push({ caseId, reason: `${caseId} requires ${missing.join(", ")}` });
    else if (record === undefined)
      refused.push({ caseId, reason: `${caseId} has no qualification record` });
    else if (record.status !== "ready")
      refused.push({ caseId, reason: `${caseId} is ${record.status}` });
  }
  if (refused.length > 0)
    return Effect.fail(
      new PlanRefusedError({
        caseIds: refused.map((entry) => entry.caseId).sort(),
        reasons: refused.map((entry) => entry.reason),
      }),
    );

  const cases = input.cases.map((loaded) => ({
    caseId: loaded.record.id,
    inputs: { ...loaded.computed },
    budget: AUTOMATIC_MODE_CASES.has(loaded.record.id)
      ? automaticModeBudget(input.baseProfile.limits)
      : { ...input.baseProfile.limits },
  }));
  const reviewer = (securityMethod: SecurityMethod): SecurityRunSpec => ({
    system: "reviewer",
    securityMethod,
    profile: { ...input.baseProfile, securityMethod },
    promptDigest: null,
    cases,
  });
  return Effect.succeed({
    runs: [
      reviewer("current"),
      reviewer("adapted"),
      {
        system: "agent",
        securityMethod: null,
        profile: null,
        promptDigest: input.promptDigest,
        cases,
      },
    ],
  });
};
