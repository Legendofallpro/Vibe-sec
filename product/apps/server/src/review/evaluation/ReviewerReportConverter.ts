import * as C from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  EmittedFinding,
  type EmittedFinding as Emitted,
  type RecordedRun,
  type RunReport,
} from "./EvaluationRecords.ts";
// Same spellings the baseline accepts: backslashes, ./, /workspace/ and repo/ prefixes.
import { repositoryPath } from "./BaselineAgentRunner.ts";

// Converts the JSON export of the real report renderer (ReportRenderer.render(job, "json")) into
// the findings the evaluation scores. The schemas below mirror only the fields read here and
// ignore every other field, so additions to the report (provider facts and the like) do not break
// conversion. A field that is read but missing or of another type fails loudly instead of
// silently scoring nothing.

export class ReportShapeError extends Schema.TaggedError<ReportShapeError>()("ReportShapeError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return `The reviewer report does not have the expected shape: ${this.detail}`;
  }
}

export class ReportPathError extends Schema.TaggedError<ReportPathError>()("ReportPathError", {
  path: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return `Finding path ${this.path} is refused: ${this.reason}`;
  }
}

// Entries of findings and checks are held back as unknown so a failure names its index.
const Envelope = Schema.Struct({
  version: Schema.Literal(1),
  state: C.ReviewState,
  findings: Schema.Array(Schema.Unknown),
  checks: Schema.Array(Schema.Unknown),
  // Provider facts. Absent today in older exports; each part is read defensively below.
  requestCount: Schema.optionalKey(Schema.Unknown),
  actualRoutes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ actualModel: Schema.String, usage: Schema.optionalKey(Schema.Unknown) }),
    ),
  ),
});

const FindingEntry = Schema.Struct({
  candidate: C.Candidate,
  decision: Schema.NullOr(C.FindingDecision),
  potentialImpact: Schema.Unknown,
  semanticAssessment: Schema.Unknown,
  groupedCandidateIds: Schema.Array(Schema.String),
});

const Output = Schema.Struct({
  text: Schema.String,
  bytes: Schema.Int,
  truncated: Schema.Boolean,
});
const Phase = Schema.NullOr(
  Schema.Struct({
    phase: Schema.Literals(["preparation", "check"]),
    termination: Schema.Literals(["exited", "timeout", "cancelled", "interrupted"]),
    exitCode: Schema.NullOr(Schema.Int),
    stopped: Schema.Boolean,
    // Only `completed` is read; the rest of the completion proof may grow.
    completion: Schema.NullOr(
      Schema.StructWithRest(Schema.Struct({ completed: Schema.Boolean }), [
        Schema.Record(Schema.String, Schema.Unknown),
      ]),
    ),
    stdout: Output,
    stderr: Output,
    result: Schema.NullOr(Output),
  }),
);
const VerifiedCheck = Schema.Struct({
  observationId: Schema.String,
  checkId: Schema.String,
  taskId: Schema.String,
  snapshotId: Schema.String,
  resultArtifactId: Schema.String,
  outcome: Schema.Literals(["completed", "setup_failed", "timeout", "cancelled", "interrupted"]),
  executionCompleteness: Schema.Literals(["executed", "inconclusive"]),
  tests: Schema.Unknown,
  limits: Schema.Unknown,
  environment: Schema.Unknown,
  preparationPlan: Schema.Unknown,
  phases: Schema.Array(Phase),
});
const UnverifiedCheck = Schema.Struct({
  observationId: Schema.optionalKey(Schema.String),
  checkId: Schema.NullOr(Schema.String),
  verified: Schema.Literal(false),
  limitation: Schema.String,
});
const CheckEntry = Schema.Union([VerifiedCheck, UnverifiedCheck]);

const decode = <S extends Schema.Decoder<unknown>>(schema: S, value: unknown, where: string) => {
  try {
    return Schema.decodeUnknownSync(schema)(value, { onExcessProperty: "ignore" }) as S["Type"];
  } catch (cause) {
    throw new ReportShapeError({
      detail: `${where}: ${cause instanceof Error ? cause.message : String(cause)}`,
    });
  }
};

/**
 * A reproduction is backed only by a check in the same report that finished and ran to the end:
 * completed outcome, executed, every phase that ran exited with a completion proof, and nothing
 * truncated. Anything else (missing, unverified, failed, inconclusive) backs nothing.
 */
const isBacked = (check: typeof CheckEntry.Type): check is typeof VerifiedCheck.Type =>
  "outcome" in check &&
  check.outcome === "completed" &&
  check.executionCompleteness === "executed" &&
  check.phases.every(
    (phase) =>
      phase === null ||
      (phase.termination === "exited" &&
        phase.completion?.completed === true &&
        !phase.stdout.truncated &&
        !phase.stderr.truncated &&
        phase.result?.truncated !== true),
  );

const casePath = (raw: string, files: ReadonlySet<string>) => {
  const path = repositoryPath(raw);
  if (path.split("/").includes("..") || raw.split(/[\\/]/).includes(".."))
    throw new ReportPathError({ path: raw, reason: "it leaves the repository" });
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path))
    throw new ReportPathError({ path: raw, reason: "it is an absolute path" });
  if (!files.has(path))
    throw new ReportPathError({ path: raw, reason: "it is not a file of the case" });
  return path;
};

/** What the report says the attempt used; null or empty when it does not say. */
export interface ReportUsage {
  readonly modelRequests: number | null;
  readonly costUsd: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  /** Sorted distinct models the report names, without "unknown". */
  readonly actualModels: ReadonlyArray<string>;
  /** False when any task's model is unknown, or the report names no task at all. */
  readonly actualModelsComplete: boolean;
}

const figure = (usage: unknown, names: ReadonlyArray<string>): number | null => {
  if (usage === null || typeof usage !== "object") return null;
  const record = usage as Record<string, unknown>;
  const provider = record.providerUsage;
  const sources = [
    record,
    ...(provider !== null && typeof provider === "object"
      ? [provider as Record<string, unknown>]
      : []),
  ];
  for (const source of sources)
    for (const name of names) {
      const value = source[name];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
    }
  return null;
};

/** A total is known only when every task reports the figure; a missing one is never zero. */
const total = (
  routes: ReadonlyArray<{ readonly usage?: unknown }>,
  names: ReadonlyArray<string>,
) => {
  if (routes.length === 0) return null;
  let sum = 0;
  for (const route of routes) {
    const value = figure(route.usage, names);
    if (value === null) return null;
    sum += value;
  }
  return sum;
};

const usageOf = (envelope: typeof Envelope.Type): ReportUsage => {
  const routes = envelope.actualRoutes ?? [];
  const models = routes.map((route) => route.actualModel);
  const requests = envelope.requestCount;
  return {
    modelRequests:
      typeof requests === "number" && Number.isInteger(requests) && requests >= 0 ? requests : null,
    costUsd: total(routes, ["costUsd", "cost_usd", "total_cost_usd"]),
    inputTokens: total(routes, ["inputTokens", "input_tokens"]),
    outputTokens: total(routes, ["outputTokens", "output_tokens"]),
    actualModels: [...new Set(models.filter((model) => model !== "unknown"))].sort(),
    actualModelsComplete: models.length > 0 && !models.includes("unknown"),
  };
};

export interface ConvertedReport {
  readonly outcome: RecordedRun["outcome"];
  readonly findings: ReadonlyArray<Emitted>;
  /** The reviewer's report has no coverage or summary channel yet, so both stay unknown. */
  readonly report: RunReport;
  /** Sorted, unique ids of observations in this report that back a reproduction. */
  readonly backedObservationIds: ReadonlyArray<string>;
  readonly usage: ReportUsage;
}

/**
 * Converts one renderer JSON export. `caseFiles` are the case's materialized head files as POSIX
 * relative paths. Throws ReportShapeError when the export is not the expected format or the
 * review had not finished, and ReportPathError when a finding points outside the case.
 */
export const convertReviewerReport = (input: {
  readonly json: string;
  readonly caseFiles: ReadonlyArray<string>;
}): ConvertedReport => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.json);
  } catch {
    throw new ReportShapeError({ detail: "the export is not valid JSON" });
  }
  const envelope = decode(Envelope, parsed, "report");
  if (["queued", "running", "cancelling"].includes(envelope.state))
    throw new ReportShapeError({ detail: `the review has not finished (state ${envelope.state})` });
  const entries = envelope.findings.map((entry, index) =>
    decode(FindingEntry, entry, `findings[${index}]`),
  );
  const checks = envelope.checks.map((entry, index) =>
    decode(CheckEntry, entry, `checks[${index}]`),
  );
  const backed = new Set(checks.flatMap((check) => (isBacked(check) ? [check.observationId] : [])));
  const files = new Set(input.caseFiles);
  const findings = entries.map(({ candidate, decision }) => {
    const finding = {
      findingId: candidate.id,
      type: candidate.type,
      claim: candidate.claim,
      path: casePath(candidate.path, files),
      lineStart: candidate.line,
      lineEnd: candidate.line,
      evidenceState: decision?.evidenceState ?? null,
      requirementIds: [...(decision?.requirementIds ?? candidate.requirementIds)],
      executedObservationIds: (decision?.observationIds ?? []).filter((id) => backed.has(id)),
    };
    try {
      return Schema.decodeUnknownSync(EmittedFinding)(finding);
    } catch (cause) {
      throw new ReportShapeError({
        detail: `finding ${candidate.id} is not a valid emitted finding: ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      });
    }
  });
  return {
    // Every finished state keeps its own name; unfinished ones were refused above.
    outcome: envelope.state as RecordedRun["outcome"],
    findings,
    report: { reported: false, coverage: null, statements: [] },
    backedObservationIds: [...backed].sort(),
    usage: usageOf(envelope),
  };
};
