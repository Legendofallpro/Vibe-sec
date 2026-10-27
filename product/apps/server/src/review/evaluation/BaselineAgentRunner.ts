import { fileURLToPath } from "node:url";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Adjudicator from "./Adjudicator.ts";
import * as Materializer from "./CaseMaterializer.ts";
import {
  EMPTY_RUN_REPORT,
  EmittedFinding,
  RunCoverage,
  type EmittedFinding as Emitted,
  type LoadedCase,
  type RecordedRun,
  type RunReport,
} from "./EvaluationRecords.ts";

// The baseline gets the same budget as the reviewer's detailed mode: 15 minutes per case and at
// most 24 agent turns. The CLI reports turns, not model requests, so requests stay unknown.
export const TIMEOUT_MS = 900_000;
export const MAX_TURNS = 24;
export const OUTPUT_LIMIT = 4 * 1024 * 1024;

const promptTemplatePath = fileURLToPath(new URL("./baseline/prompt.md", import.meta.url));

export interface LaunchResult {
  readonly exitCode: number | null;
  /** Captured stdout, decoded once from bytes and capped at OUTPUT_LIMIT bytes. */
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdoutBytes: number;
  /** True when stdout reached OUTPUT_LIMIT bytes and the rest was dropped. */
  readonly truncated: boolean;
  /** "confirmed" only after the container was checked to be gone. */
  readonly closure: "confirmed" | "unknown";
}

export class LaunchError extends Schema.TaggedError<LaunchError>()("LaunchError", {
  detail: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `The baseline agent could not be launched: ${this.detail}`;
  }
}

/**
 * Starts the agent CLI against a prepared workspace (repo/, requirements.md, prompt.md). The
 * production launcher runs it in an isolated container; tests substitute a fake agent.
 */
export class AgentLauncher extends Context.Service<
  AgentLauncher,
  {
    readonly launch: (input: {
      readonly workspace: string;
      readonly prompt: string;
      readonly timeoutMs: number;
      readonly maxTurns: number;
    }) => Effect.Effect<LaunchResult, LaunchError>;
  }
>()("t3/review/evaluation/AgentLauncher") {}

export interface BaselineAttempt {
  readonly caseId: string;
  readonly outcome: RecordedRun["outcome"];
  readonly reason: string | null;
  readonly findings: ReadonlyArray<Emitted>;
  /** The agent's coverage record and statements; empty when it gave none or did not complete. */
  readonly report: RunReport;
  /** Agent turns as the CLI reported them; not a model request count. */
  readonly turns: number | null;
  /** The CLI's own cost estimate. Kept here only; the recorded run's cost stays unknown. */
  readonly reportedCostUsd: number | null;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Whether the agent container was confirmed gone; not_started when none was launched. */
  readonly closure: LaunchResult["closure"] | "not_started";
  /** The adjudication of the findings; null when the attempt produced none to adjudicate. */
  readonly adjudication: Adjudicator.Adjudication | null;
  readonly recordedRun: RecordedRun;
}

export class BaselineAgentRunner extends Context.Service<
  BaselineAgentRunner,
  {
    /** Runs the baseline on one case. Every attempt yields a record, including failures. */
    readonly runCase: (
      loaded: LoadedCase,
      options: { readonly runId: string; readonly timeoutMs?: number },
    ) => Effect.Effect<BaselineAttempt>;
  }
>()("t3/review/evaluation/BaselineAgentRunner") {}

export const renderPrompt = (
  template: string,
  refs: { readonly baseRef: string; readonly headRef: string },
) => template.replaceAll("{{BASE_REF}}", refs.baseRef).replaceAll("{{HEAD_REF}}", refs.headRef);

type Parsed =
  | {
      readonly kind: "findings";
      readonly findings: ReadonlyArray<Emitted>;
      readonly report: RunReport;
    }
  | { readonly kind: "refusal"; readonly reason: string }
  | { readonly kind: "error"; readonly reason: string }
  | { readonly kind: "unparsable"; readonly reason: string };

const Envelope = Schema.Struct({
  is_error: Schema.optionalKey(Schema.Boolean),
  subtype: Schema.optionalKey(Schema.String),
  result: Schema.optionalKey(Schema.String),
  num_turns: Schema.optionalKey(Schema.Number),
  total_cost_usd: Schema.optionalKey(Schema.Number),
});
const AgentFindings = Schema.Struct({
  findings: Schema.Array(Schema.Unknown),
  refusal: Schema.optionalKey(Schema.String),
  coverage: Schema.optionalKey(Schema.Unknown),
  statements: Schema.optionalKey(Schema.Unknown),
});
const Statements = Schema.Array(Schema.String.check(Schema.isMinLength(1)));

const decodeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const envelopeOf = (stdout: string) => {
  const decoded = Schema.decodeUnknownOption(Envelope)(decodeJson(stdout.trim()));
  return decoded._tag === "Some" ? decoded.value : null;
};

/**
 * Names a CLI result that did not succeed. The README lists this mapping; every one of these is
 * recorded as a failed attempt with the reason below.
 */
const cliResultReason = (subtype: string) =>
  subtype === "error_max_turns"
    ? "turn budget exhausted (error_max_turns)"
    : subtype === "error_during_execution"
      ? "agent error during execution (error_during_execution)"
      : subtype === "success"
        ? "agent reported an error (success)"
        : `agent ended without a result (${subtype})`;

/** Top-level `{…}` spans of `text`, skipping braces inside JSON strings. */
const topLevelObjects = (text: string) => {
  const spans: Array<string> = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"' && depth > 0) inString = true;
    else if (char === "{") {
      if (depth === 0) start = index;
      depth += 1;
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0) spans.push(text.slice(start, index + 1));
    }
  }
  return spans;
};

/** Agent paths are relative to repo/, but agents sometimes include the workspace prefix. */
export const repositoryPath = (path: string) =>
  path
    .replaceAll("\\", "/")
    .replace(/^\/?workspace\//, "")
    .replace(/^(\.\/)+/, "")
    .replace(/^repo\//, "");

/**
 * Reads the CLI's JSON envelope and the findings JSON in its result text. Fenced blocks (any or no
 * language label; the closing fence starts a line) are tried last first, then top-level objects in
 * the prose, last first; the first that decodes as findings wins. Anything else is unparsable.
 */
export const parseAgentOutput = (stdout: string): Parsed => {
  if (Buffer.byteLength(stdout, "utf8") > OUTPUT_LIMIT)
    return { kind: "unparsable", reason: "output limit exceeded" };
  const envelope = envelopeOf(stdout);
  if (envelope === null)
    return { kind: "unparsable", reason: "stdout is not a CLI result envelope" };
  if (
    envelope.is_error === true ||
    (envelope.subtype !== undefined && envelope.subtype !== "success")
  )
    return { kind: "error", reason: cliResultReason(envelope.subtype ?? "unknown") };
  const text = envelope.result ?? "";
  const fences = [...text.matchAll(/```[A-Za-z]*[ \t]*\n([\s\S]*?)\n```[ \t]*(?=\n|$)/g)].map(
    (match) => match[1]!,
  );
  const candidates = [...fences.reverse(), ...topLevelObjects(text).reverse()];
  const payload =
    candidates
      .map((candidate) => Schema.decodeUnknownOption(AgentFindings)(decodeJson(candidate.trim())))
      .find((decoded) => decoded._tag === "Some") ?? Option.none();
  if (payload._tag === "None")
    return { kind: "unparsable", reason: "no findings JSON in the result" };
  if (payload.value.refusal !== undefined)
    return { kind: "refusal", reason: `refusal: ${payload.value.refusal}` };
  const findings: Array<Emitted> = [];
  for (const [index, raw] of payload.value.findings.entries()) {
    const withId =
      raw !== null && typeof raw === "object"
        ? {
            ...("findingId" in raw ? {} : { findingId: `finding-${index + 1}` }),
            ...raw,
            ...("path" in raw && typeof raw.path === "string"
              ? { path: repositoryPath(raw.path) }
              : {}),
          }
        : raw;
    const decoded = Schema.decodeUnknownOption(EmittedFinding)(withId, {
      onExcessProperty: "error",
    });
    if (decoded._tag === "None")
      return { kind: "unparsable", reason: `finding ${index + 1} does not match the schema` };
    findings.push(decoded.value);
  }
  // Coverage and statements are optional, but present and malformed is never read as a claim.
  const { coverage, statements } = payload.value;
  const decodedCoverage =
    coverage === undefined || coverage === null
      ? Option.some(null)
      : Schema.decodeUnknownOption(RunCoverage)(coverage, { onExcessProperty: "error" });
  if (decodedCoverage._tag === "None")
    return { kind: "unparsable", reason: "coverage does not match the schema" };
  const decodedStatements =
    statements === undefined ? Option.some([]) : Schema.decodeUnknownOption(Statements)(statements);
  if (decodedStatements._tag === "None")
    return { kind: "unparsable", reason: "statements does not match the schema" };
  return {
    kind: "findings",
    findings,
    report: {
      reported: true,
      coverage: decodedCoverage.value,
      statements: decodedStatements.value,
    },
  };
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const materializer = yield* Materializer.CaseMaterializer;
  const launcher = yield* AgentLauncher;

  const runCase = (
    loaded: LoadedCase,
    options: { readonly runId: string; readonly timeoutMs?: number },
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
        const work = yield* fs.makeTempDirectoryScoped({
          prefix: `evaluation-baseline-${options.runId}-${loaded.record.id}-`,
        });
        // The workspace holds exactly what our reviewer receives; materialize refuses any input
        // that contains reference text.
        const prepared = yield* materializer.materialize(loaded, work).pipe(
          Effect.flatMap((materialized) =>
            Effect.gen(function* () {
              const template = yield* fs.readFileString(promptTemplatePath);
              const prompt = renderPrompt(template, materialized);
              yield* fs.writeFileString(path.join(work, "prompt.md"), prompt);
              return prompt;
            }),
          ),
          Effect.map((prompt) => ({ ok: true as const, prompt })),
          Effect.catch((cause) => Effect.succeed({ ok: false as const, reason: String(cause) })),
        );
        const launched = prepared.ok
          ? yield* launcher
              .launch({ workspace: work, prompt: prepared.prompt, timeoutMs, maxTurns: MAX_TURNS })
              .pipe(
                Effect.map((result) => ({ ok: true as const, result })),
                Effect.catch((error) =>
                  Effect.succeed({ ok: false as const, reason: `launch failed: ${error.detail}` }),
                ),
              )
          : null;

        // Reference files are read only after the agent has finished.
        const outcome = yield* Adjudicator.readReferenceOutcome(loaded).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.orDie,
        );
        const expectedReferenceIds = outcome.expectedFindings.map((entry) => entry.referenceId);
        const result = launched?.ok === true ? launched.result : null;
        const envelope = result === null ? null : envelopeOf(result.stdout);
        const parsed = result === null ? null : parseAgentOutput(result.stdout);
        const [attemptOutcome, reason]: [RecordedRun["outcome"], string | null] = !prepared.ok
          ? ["setup_failed", `workspace preparation failed: ${prepared.reason}`]
          : launched === null || !launched.ok
            ? // A launch that never started the agent is an evaluator setup problem.
              ["setup_failed", launched?.ok === false ? launched.reason : "not launched"]
            : result!.timedOut
              ? ["timeout", `no result within ${timeoutMs} ms`]
              : result!.truncated
                ? [
                    "setup_failed",
                    `output limit exceeded: truncated at ${result!.stdoutBytes} bytes`,
                  ]
                : result!.exitCode !== 0 && envelope === null
                  ? ["failed", `agent exited with ${result!.exitCode} without a result`]
                  : parsed!.kind === "unparsable"
                    ? ["setup_failed", parsed!.reason]
                    : parsed!.kind === "refusal" || parsed!.kind === "error"
                      ? ["failed", parsed!.reason]
                      : result!.exitCode !== 0
                        ? ["failed", `agent exited with ${result!.exitCode}`]
                        : ["completed", null];
        const findings =
          attemptOutcome === "completed" && parsed?.kind === "findings" ? parsed.findings : [];
        const report =
          attemptOutcome === "completed" && parsed?.kind === "findings"
            ? parsed.report
            : EMPTY_RUN_REPORT;
        const adjudication =
          attemptOutcome === "completed"
            ? Adjudicator.adjudicate({
                caseId: loaded.record.id,
                group: loaded.record.group,
                outcome,
                findings,
              })
            : null;
        const durationMs = result?.durationMs ?? 0;
        return {
          caseId: loaded.record.id,
          outcome: attemptOutcome,
          reason,
          findings,
          report,
          turns: envelope?.num_turns ?? null,
          reportedCostUsd: envelope?.total_cost_usd ?? null,
          durationMs,
          stdout: result?.stdout.slice(0, OUTPUT_LIMIT) ?? "",
          stderr: result?.stderr.slice(0, 64 * 1024) ?? "",
          closure: result?.closure ?? ("not_started" as const),
          adjudication,
          recordedRun: Adjudicator.toRecordedRun({
            caseId: loaded.record.id,
            system: "agent",
            outcome: attemptOutcome,
            adjudication,
            findings,
            expectedReferenceIds,
            // The agent reports its own observation ids; nothing managed recorded them.
            observationsVerified: false,
            ...(loaded.suite === "security_method"
              ? {
                  security: {
                    assessment: Adjudicator.assessSecurity({
                      caseId: loaded.record.id,
                      outcome,
                      findings,
                      report,
                    }),
                    // Filled in by a person after assessing the output.
                    assessmentMinutes: null,
                  },
                }
              : {}),
            resources: {
              costUsd: null,
              modelRequests: null,
              wallMs: result === null ? null : durationMs,
            },
          }),
        };
      }),
    ).pipe(
      // A temporary-directory failure is an evaluator environment problem, not an agent result.
      Effect.orDie,
    );

  return BaselineAgentRunner.of({ runCase });
});

/** Requires an AgentLauncher, plus CaseMaterializer and platform services. */
export const layer = Layer.effect(BaselineAgentRunner, make);
