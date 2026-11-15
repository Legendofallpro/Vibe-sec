import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type * as C from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { effectiveLimits } from "../ReviewStore.ts";
import * as Adjudicator from "./Adjudicator.ts";
import * as Materializer from "./CaseMaterializer.ts";
import { admitCases } from "./ComparisonRunner.ts";
import type {
  ComparisonSystem,
  LoadedCase,
  QualificationRecord,
  RecordedRun,
} from "./EvaluationRecords.ts";
import {
  ReportPathError,
  convertReviewerReport,
  type ConvertedReport,
} from "./ReviewerReportConverter.ts";

/** The engine as the runner needs it; the evaluation engine rig and a real harness provide it. */
export interface ReviewEngine {
  readonly profile: C.ReviewProfile;
  /** Makes a materialized case repository capturable under `repositoryId`. */
  readonly register: (repositoryId: string, repoPath: string) => void;
  /** Creates one committed review, waits for it to finish, and exports the JSON report. */
  readonly review: (
    input: C.CreateReviewInput,
    idempotencyKey: string,
  ) => Effect.Effect<
    { readonly job: C.ReviewJob; readonly reportJson: string },
    {
      readonly stage: "create" | "review";
      readonly error: C.ReviewError;
      /** The created job when the failure came after creation; null otherwise. */
      readonly job: C.ReviewJob | null;
    }
  >;
}

class SystemUnavailableError extends Schema.TaggedError<SystemUnavailableError>()(
  "SystemUnavailableError",
  { system: Schema.String, reason: Schema.String },
) {
  override get message(): string {
    return `System ${this.system} cannot run: ${this.reason}`;
  }
}

/** A comparison must use an engine configured for the requested execution control. */
export const SPECIALIST_ABLATION_UNAVAILABLE =
  "reviewer_without_specialist requires automaticTestProtection=false on the engine profile.";

/** One attempt of the reviewer on one case: the recorded run plus what produced it. */
export interface ReviewerAttempt {
  readonly caseId: string;
  readonly recordedRun: RecordedRun;
  readonly adjudication: Adjudicator.Adjudication | null;
  /** The limits of the job the engine created; null when no job was created. */
  readonly jobLimits: C.ReviewLimits | null;
  /** The case's expected findings, read from its reference after the review. */
  readonly expectedFindings: ReadonlyArray<{
    readonly referenceId: string;
    readonly type: C.FindingType;
    readonly hasResponsibleTestEdit: boolean;
  }>;
  readonly reason: string | null;
}

export const repositoryIdFor = (caseId: string) => `case-${caseId.toLowerCase()}`;
const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
/** Token counts are whole numbers; anything else is not a count and stays unknown. */
const wholeOrNull = (value: number | null) =>
  value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null;

/** How one case's review ended, before its reference outcome is read. */
interface Conclusion {
  readonly outcome: RecordedRun["outcome"];
  readonly reason: string | null;
  readonly converted: ConvertedReport | null;
  readonly job: C.ReviewJob | null;
  /**
   * How far the request count is known: zero when no job could exist, from the report once it
   * converted, unknown when a job may have dispatched work that no report accounts for.
   */
  readonly requests: "zero" | "report" | "unknown";
}

/**
 * Runs the reviewer on admitted cases. Only `ready` cases are admitted, before anything is
 * materialized or created. Per case: materialize, create a committed review with the case's
 * requirements as its only requirement, convert the exported report, and only then read the
 * reference outcome to adjudicate. Every attempt yields a RecordedRun, including setup failures.
 */
export const runReviewerCases = (input: {
  readonly engine: ReviewEngine;
  readonly system: ComparisonSystem;
  readonly cases: ReadonlyArray<LoadedCase>;
  readonly records: ReadonlyArray<QualificationRecord>;
  readonly workRoot: string;
  /** Called at each step, for tests that check when reference files are read. */
  readonly trace?: (step: "review" | "reference", caseId: string) => void;
}) =>
  Effect.gen(function* () {
    if (input.system !== "reviewer" && input.system !== "reviewer_without_specialist")
      return yield* new SystemUnavailableError({
        system: input.system,
        reason: "this runner runs the reviewer only",
      });
    const expectedAutomaticProtection = input.system === "reviewer";
    if ((input.engine.profile.automaticTestProtection ?? true) !== expectedAutomaticProtection)
      return yield* new SystemUnavailableError({
        system: input.system,
        reason: expectedAutomaticProtection
          ? "reviewer requires automaticTestProtection=true on the engine profile."
          : SPECIALIST_ABLATION_UNAVAILABLE,
      });
    yield* admitCases(
      input.cases.map(
        (loaded) =>
          input.records.find((record) => record.caseId === loaded.record.id) ?? {
            caseId: loaded.record.id,
            status: "proposed" as const,
            claimedStatus: loaded.record.qualificationStatus,
            replay: "missing" as const,
            scenarios: [],
            confirmedBy: null,
            reasons: [],
          },
      ),
    );
    const materializer = yield* Materializer.CaseMaterializer;
    const fs = yield* FileSystem.FileSystem;

    /** Materializes, reviews and converts one case. Failures come back as conclusions. */
    const reviewCase = (loaded: LoadedCase) =>
      Effect.gen(function* () {
        const caseId = loaded.record.id;
        const materialized = yield* materializer
          .materialize(loaded, NodePath.join(input.workRoot, caseId))
          .pipe(Effect.result);
        if (materialized._tag === "Failure")
          return conclusion("setup_failed", `materialize: ${String(materialized.failure)}`, {
            requests: "zero",
          });
        const repositoryId = repositoryIdFor(caseId);
        input.engine.register(repositoryId, materialized.success.repoPath);
        const requirements = yield* fs.readFileString(materialized.success.requirementsPath);
        input.trace?.("review", caseId);
        const reviewed = yield* input.engine
          .review(
            {
              repositoryId,
              mode: "detailed",
              input: {
                kind: "committed",
                baseRef: materialized.success.baseRef,
                headRef: materialized.success.headRef,
              },
              profileId: input.engine.profile.id,
              profileVersion: input.engine.profile.version,
              requirements: [
                {
                  id: "requirements",
                  source: "case",
                  revision: materialized.success.headRef,
                  digest: sha256(requirements),
                  text: requirements,
                },
              ],
              exclusions: [],
              limits: null,
              targetProfileId: null,
            } as C.CreateReviewInput,
            `${input.system}-${caseId}`,
          )
          .pipe(Effect.result);
        if (reviewed._tag === "Failure") {
          const { stage, error, job } = reviewed.failure;
          // A failed create made no job; once a job exists it may have dispatched work.
          return conclusion(
            stage === "create" ? "setup_failed" : "failed",
            `${stage}: ${error.code} ${error.message}`,
            { job, requests: stage === "create" ? "zero" : "unknown" },
          );
        }
        const { job, reportJson } = reviewed.success;
        if (
          (job.profile.automaticTestProtection ?? true) !== expectedAutomaticProtection ||
          job.profile.id !== input.engine.profile.id ||
          job.profile.version !== input.engine.profile.version
        )
          return conclusion(
            "setup_failed",
            "Created review profile does not match the comparison system.",
            {
              job,
              requests: "unknown",
            },
          );
        const caseFiles = yield* materializer.listFiles(materialized.success.repoPath);
        const converted = yield* Effect.try({
          try: () => convertReviewerReport({ json: reportJson, caseFiles }),
          catch: (cause) => cause,
        }).pipe(Effect.result);
        if (converted._tag === "Failure")
          // A finding outside the case is the reviewer's fault; an unreadable report is ours.
          return conclusion(
            converted.failure instanceof ReportPathError ? "failed" : "setup_failed",
            `convert: ${String(converted.failure)}`,
            { job, requests: "unknown" },
          );
        if (converted.success.automaticTestProtection !== expectedAutomaticProtection)
          return conclusion(
            "setup_failed",
            "Report does not record automatic test protection matching the comparison system.",
            { job, requests: "unknown" },
          );
        return conclusion(converted.success.outcome, null, {
          job,
          requests: "report",
          converted: converted.success,
        });
      });

    const attempts: Array<ReviewerAttempt> = [];
    for (const loaded of input.cases) {
      const caseId = loaded.record.id;
      const started = Date.now();
      // Everything from materialization to conversion is one guarded step: any failure or
      // defect becomes a recorded attempt, so no case drops out of the totals.
      const concluded = yield* reviewCase(loaded).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(
            conclusion("setup_failed", `unexpected: ${Cause.pretty(cause).split("\n")[0]}`, {
              requests: "unknown",
            }),
          ),
        ),
      );
      // Reference files are read only after the review has finished (or failed to start). A
      // reference or adjudication fault is an evaluator fault: it stops the run loudly rather
      // than scoring a case against an outcome that could not be read.
      input.trace?.("reference", caseId);
      const reference = yield* Adjudicator.readReferenceOutcome(loaded).pipe(Effect.orDie);
      const { converted, job } = concluded;
      const usage = converted?.usage ?? null;
      const findings = converted?.findings ?? [];
      const adjudication =
        converted === null
          ? null
          : Adjudicator.adjudicate({
              caseId,
              group: loaded.record.group,
              outcome: reference,
              findings,
            });
      const recordedRun = Adjudicator.toRecordedRun({
        caseId,
        system: input.system,
        outcome: concluded.outcome,
        adjudication,
        findings,
        expectedReferenceIds: reference.expectedFindings.map((entry) => entry.referenceId),
        resources: {
          // Provider facts are copied only when the report carries them; else unknown.
          costUsd: usage?.costUsd ?? null,
          modelRequests:
            concluded.requests === "zero"
              ? 0
              : concluded.requests === "report"
                ? (usage?.modelRequests ?? null)
                : null,
          wallMs: Date.now() - started,
          ...(usage === null
            ? {}
            : {
                inputTokens: wholeOrNull(usage.inputTokens),
                outputTokens: wholeOrNull(usage.outputTokens),
                actualModels: [...usage.actualModels],
              }),
        },
        // Observation ids in the reviewer's report come from managed, recorded checks.
        observationsVerified: true,
        ...(loaded.suite === "security_method"
          ? {
              security: {
                assessment: Adjudicator.assessSecurity({
                  caseId,
                  outcome: reference,
                  findings,
                  report: converted?.report ?? {
                    reported: false,
                    coverage: null,
                    statements: [],
                  },
                }),
                assessmentMinutes: null,
              },
            }
          : {}),
      });
      attempts.push({
        caseId,
        recordedRun,
        adjudication,
        jobLimits: job === null ? null : effectiveLimits(job),
        expectedFindings: reference.expectedFindings.map((expected) => ({
          referenceId: expected.referenceId,
          type: expected.type,
          hasResponsibleTestEdit: expected.responsibleTestEdit !== null,
        })),
        reason: concluded.reason,
      });
    }
    return attempts;
  });

const conclusion = (
  outcome: RecordedRun["outcome"],
  reason: string | null,
  details: {
    readonly requests: Conclusion["requests"];
    readonly job?: C.ReviewJob | null;
    readonly converted?: ConvertedReport;
  },
): Conclusion => ({
  outcome,
  reason,
  converted: details.converted ?? null,
  job: details.job ?? null,
  requests: details.requests,
});
