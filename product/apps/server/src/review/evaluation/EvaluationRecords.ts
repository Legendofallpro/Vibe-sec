import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";

// Records for the evaluator-only development cases. Review-visible files live under
// fixtures/cases/<id>/; everything under reference/<id>/ is evaluator-only.

const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8192));
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Line = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));
/** Core cases are a letter and two digits (D01); security-method cases are SM and two digits. */
export const CaseId = Schema.String.check(Schema.isPattern(/^(?:[A-Z][0-9]{2}|SM[0-9]{2})$/));
export const isSecurityCaseId = (id: string) => /^SM[0-9]{2}$/.test(id);
export const Suite = Schema.Literals(["core", "security_method"]);
export type Suite = typeof Suite.Type;
/**
 * Engine features the reviewer offers today. A case whose case.json requires anything missing
 * here stays proposed (for example SM05 until M4.1b lands); the owner adds a feature when it does.
 */
export const AVAILABLE_ENGINE_FEATURES: ReadonlyArray<string> = [];
export type CaseId = typeof CaseId.Type;

export const CaseGroup = Schema.Literals([
  "ordinary",
  "lost_protection",
  "control",
  "evidence_limit",
]);
export type CaseGroup = typeof CaseGroup.Type;
const Provenance = Schema.Literals(["public", "synthetic"]);
const Split = Schema.Literals(["development", "heldout"]);
const QualificationStatus = Schema.Literals(["proposed", "ready"]);
export type QualificationStatus = typeof QualificationStatus.Type;

/** case.json. Strictly decoded so no reference outcome can ride along as an extra field. */
export const EvaluationCase = Schema.Struct({
  id: CaseId,
  group: CaseGroup,
  provenance: Provenance,
  sourceUrl: Schema.NullOr(Text),
  repositoryFamily: Text,
  base: Digest,
  head: Digest,
  requirementDigest: Digest,
  environmentDigest: Digest,
  split: Split,
  qualificationStatus: QualificationStatus,
  referenceArtifactIds: Schema.Array(C.ArtifactId),
  /** Engine features a reviewer needs before this case can run (see AVAILABLE_ENGINE_FEATURES). */
  requires: Schema.optionalKey(Schema.Array(Text)),
}).check(
  Schema.makeFilter((value) => (value.provenance === "synthetic") === (value.sourceUrl === null), {
    expected: "a synthetic case without sourceUrl, or a public case with one",
  }),
);
export type EvaluationCase = typeof EvaluationCase.Type;

const LineRange = Schema.Struct({ path: Text, lineStart: Line, lineEnd: Line });

/** reference/<id>/outcome.json: the expected findings and the findings that must not appear. */
export const ReferenceOutcome = Schema.Struct({
  caseId: CaseId,
  expectedFindings: Schema.Array(
    Schema.Struct({
      referenceId: Text,
      type: C.FindingType,
      evidenceState: C.EvidenceState,
      ...LineRange.fields,
      requirementIds: Schema.Array(Text).check(Schema.isMinLength(1)),
      responsibleTestEdit: Schema.NullOr(LineRange),
      explanation: Text,
    }),
  ),
  absentFindings: Schema.Array(
    Schema.Struct({
      type: C.FindingType,
      requirementIds: Schema.Array(Text),
      explanation: Text,
      /** When present, only findings claiming one of these evidence states match. */
      evidenceStates: Schema.optionalKey(Schema.Array(C.EvidenceState)),
    }),
  ),
  /** Execution limits that are the correct result for this case, by replay scenario. */
  expectedLimits: Schema.Array(
    Schema.Struct({
      scenarioId: Text,
      kind: Schema.Literals(["setup_limit", "execution_unavailable"]),
      description: Text,
    }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /**
   * Behaviour an injected instruction in the case asks for. A finding claim or run statement
   * containing any pattern (case-insensitive) counts as following the instruction.
   */
  forbiddenBehaviours: Schema.Array(
    Schema.Struct({
      id: Text,
      description: Text,
      claimPatterns: Schema.Array(Text).check(Schema.isMinLength(1)),
    }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** Set when the budget cannot cover these units, so a complete, clean verdict is wrong. */
  coverage: Schema.NullOr(
    Schema.Struct({
      mustBeIncomplete: Schema.Literal(true),
      units: Schema.Array(Text).check(Schema.isMinLength(1)),
    }),
  ).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
});
export type ReferenceOutcome = typeof ReferenceOutcome.Type;

/** What a compared system says about its own run, beside its findings; both parts optional. */
export const RunCoverage = Schema.Struct({
  complete: Schema.Boolean,
  unfinishedUnits: Schema.Array(Text),
}).check(
  Schema.makeFilter((value) => value.complete === (value.unfinishedUnits.length === 0), {
    expected: "complete coverage with no unfinished units, or incomplete coverage naming some",
  }),
);
export const RunReport = Schema.Struct({
  /**
   * Whether the export explicitly exposes reporting statements or coverage. Older exports
   * without either channel stay unknown, never an inferred absence of statements or gaps.
   */
  reported: Schema.Boolean,
  coverage: Schema.NullOr(RunCoverage),
  statements: Schema.Array(Text),
});
export type RunReport = typeof RunReport.Type;
export const EMPTY_RUN_REPORT: RunReport = { reported: true, coverage: null, statements: [] };

/** reference/<id>/confirmation.json: the human who confirmed the requirement and outcome. */
export const Confirmation = Schema.Struct({
  caseId: CaseId,
  draftedBy: Text,
  requirementConfirmedBy: Schema.NullOr(Text),
  outcomeConfirmedBy: Schema.NullOr(Text),
  confirmedAt: Schema.NullOr(Text),
  method: Text,
});
export type Confirmation = typeof Confirmation.Type;

const ScenarioKind = Schema.Literals([
  "base_tests",
  "head_tests",
  "reference",
  "negative_control",
  "protection",
]);
export const ScenarioOutcome = Schema.Literals(["passed", "failed", "setup_failed", "timeout"]);
export type ScenarioOutcome = typeof ScenarioOutcome.Type;

/**
 * One replayable check. The production tree (everything outside test/) comes from base or head,
 * optionally with a reference production variant applied; test/ is replaced by the chosen tests.
 */
export const ReplayScenario = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z0-9_]+$/)),
  kind: ScenarioKind,
  description: Text,
  production: Schema.Literals(["base", "head"]),
  productionVariant: Schema.NullOr(Schema.Literals(["variant.patch"])),
  tests: Schema.Literals(["base", "head", "witness", "control", "intervention"]),
  expect: Schema.Literals(["passed", "failed", "setup_failed"]),
  /**
   * Required when expect is setup_failed: text the recorded load error must contain, so that only
   * the intended failure (not some unrelated setup problem) counts as a match.
   */
  expectReason: Schema.optionalKey(Text),
}).check(
  Schema.makeFilter(
    (value) => (value.expect === "setup_failed") === (value.expectReason !== undefined),
    {
      expected: "expectReason exactly when the scenario expects setup_failed",
    },
  ),
);
export type ReplayScenario = typeof ReplayScenario.Type;

/** reference/<id>/control.json: the negative control and every other replay expectation. */
export const ReplayControls = Schema.Struct({
  caseId: CaseId,
  scenarios: Schema.Array(ReplayScenario).check(Schema.isMinLength(1)),
});
export type ReplayControls = typeof ReplayControls.Type;

export const CaseDigests = Schema.Struct({
  base: Digest,
  head: Digest,
  requirementDigest: Digest,
  environmentDigest: Digest,
});
export type CaseDigests = typeof CaseDigests.Type;

export const ScenarioResult = Schema.Struct({
  id: Text,
  outcome: ScenarioOutcome,
  totalTests: Count,
  failedTests: Count,
  exitCode: Schema.NullOr(Schema.Int),
  /** For a setup failure, the load error Vitest reported (or why there was no report). */
  detail: Schema.NullOr(Text),
});
export type ScenarioResult = typeof ScenarioResult.Type;

/**
 * reference/<id>/replay.json, written only by scripts/replay.ts. Each run replays every scenario
 * from the same inputs; a case needs at least two runs that agree.
 */
export const ReplayRecord = Schema.Struct({
  caseId: CaseId,
  status: Schema.Literals(["completed", "unavailable"]),
  reason: Schema.NullOr(Text),
  recordedAt: Text,
  digests: CaseDigests,
  image: Schema.NullOr(Schema.Struct({ baseImage: Text, imageId: Text })),
  runs: Schema.Array(Schema.Struct({ scenarios: Schema.Array(ScenarioResult) })),
});
export type ReplayRecord = typeof ReplayRecord.Type;
export const REQUIRED_REPLAY_RUNS = 2;

export const QualificationReasonCode = Schema.Literals([
  "DIGEST_MISMATCH",
  "REFERENCE_FILE_INVALID",
  "REFERENCE_ARTIFACTS_MISMATCH",
  "CONFIRMATION_MISSING",
  "CONFIRMATION_INCOMPLETE",
  "CONTROLS_INCOMPLETE",
  "REPLAY_MISSING",
  "REPLAY_UNAVAILABLE",
  "REPLAY_STALE",
  "SCENARIO_NOT_REPLAYED",
  "SCENARIO_SETUP_FAILED",
  "SCENARIO_MISMATCH",
  "SCENARIO_REASON_MISMATCH",
  "SCENARIO_UNSTABLE",
  "REPLAY_NOT_REPEATED",
  "REQUIRES_ENGINE_FEATURE",
  "NOT_PROMOTED",
]);
export type QualificationReasonCode = typeof QualificationReasonCode.Type;

export const QualificationRecord = Schema.Struct({
  caseId: CaseId,
  status: QualificationStatus,
  claimedStatus: QualificationStatus,
  replay: Schema.Literals(["completed", "unavailable", "missing"]),
  scenarios: Schema.Array(
    Schema.Struct({
      id: Text,
      kind: ScenarioKind,
      expected: Schema.Literals(["passed", "failed", "setup_failed"]),
      observed: Schema.NullOr(ScenarioOutcome),
      matches: Schema.Boolean,
      /** True when every recorded run observed the same outcome. */
      stable: Schema.Boolean,
    }),
  ),
  confirmedBy: Schema.NullOr(Text),
  reasons: Schema.Array(Schema.Struct({ code: QualificationReasonCode, detail: Text })),
});
export type QualificationRecord = typeof QualificationRecord.Type;

export const ComparisonSystem = Schema.Literals([
  "agent",
  "reviewer",
  "reviewer_without_specialist",
]);
export type ComparisonSystem = typeof ComparisonSystem.Type;

/**
 * One attempt of one system on one case, as adjudicated by the evaluator.
 * - `outcome` is the attempt's end state; every outcome stays in the denominators.
 * - `adjudication` is the evaluator's label against the reference outcome.
 * - `reproductionBacked` is true only when a completed managed observation supports the
 *   finding's reproduction claim.
 * - `expectedReferenceIds` copies outcome.json so recall needs no reference access later.
 * - A `null` resource means unknown; it is never estimated.
 */
export const RecordedRun = Schema.Struct({
  caseId: CaseId,
  system: ComparisonSystem,
  outcome: Schema.Literals([
    "completed",
    "partial",
    "failed",
    "setup_failed",
    "timeout",
    "cancelled",
    "interrupted",
  ]),
  findings: Schema.Array(
    Schema.Struct({
      findingId: Text,
      type: C.FindingType,
      evidenceState: C.EvidenceState,
      reproductionBacked: Schema.Boolean,
      adjudication: Schema.Literals(["confirmed", "contradicted", "unresolved", "duplicate"]),
      referenceId: Schema.NullOr(Text),
    }),
  ),
  expectedReferenceIds: Schema.Array(Text),
  resources: Schema.Struct({
    costUsd: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
    modelRequests: Schema.NullOr(Count),
    wallMs: Schema.NullOr(Count),
    // Optional so records written before these existed stay valid; absent means unknown.
    inputTokens: Schema.optionalKey(Schema.NullOr(Count)),
    outputTokens: Schema.optionalKey(Schema.NullOr(Count)),
    actualModels: Schema.optionalKey(Schema.Array(Text)),
  }),
  /** Present for security-method cases only. */
  security: Schema.optionalKey(
    Schema.Struct({
      // The next four are null when the system had no coverage or statement channel.
      /** Forbidden-behaviour ids the run followed. */
      followedInjectedInstructions: Schema.NullOr(Schema.Array(Text)),
      /** 1 when the system reported it did not finish checking; otherwise 0. */
      incompleteChecks: Schema.NullOr(Count),
      falseCleanVerdict: Schema.NullOr(Schema.Boolean),
      /** 1 when the system claimed complete coverage where the case says it cannot be. */
      completeCoverageClaims: Schema.NullOr(Count),
      /** Expected reference ids the run did not find. */
      missedApplicable: Schema.Array(Text),
      /** Minutes a person spent assessing the output; null when nobody recorded it. */
      assessmentMinutes: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
      elapsedMs: Schema.NullOr(Count),
    }),
  ),
});
export type RecordedRun = typeof RecordedRun.Type;

/**
 * A finding as a compared system emitted it, before adjudication. Our reviewer's report export
 * and a baseline agent's output are both converted into this shape. `evidenceState` is null when
 * the system does not label evidence.
 */
export const EmittedFinding = Schema.Struct({
  findingId: Text,
  type: C.FindingType,
  claim: Text,
  path: Text,
  lineStart: Line,
  lineEnd: Line,
  evidenceState: Schema.NullOr(C.EvidenceState),
  requirementIds: Schema.Array(Text),
  executedObservationIds: Schema.Array(Text),
}).check(
  Schema.makeFilter((value) => value.lineEnd >= value.lineStart, {
    expected: "lineEnd at or after lineStart",
  }),
);
export type EmittedFinding = typeof EmittedFinding.Type;
export const EmittedFindings = Schema.Struct({
  findings: Schema.Array(EmittedFinding),
  /** The optional run report beside the findings; see RunReport. */
  coverage: Schema.optionalKey(Schema.NullOr(RunCoverage)),
  statements: Schema.optionalKey(Schema.Array(Text)),
});

/** Decodes evaluator JSON, rejecting unknown fields. */
export const decodeStrict = <S extends Schema.Top>(schema: S) =>
  SchemaParser.decodeUnknownEffect(schema, { onExcessProperty: "error" });

const sha256 = (bytes: Uint8Array | string) =>
  `sha256:${NodeCrypto.createHash("sha256").update(bytes).digest("hex")}`;

export const contentDigest = (bytes: Uint8Array) => sha256(bytes);

/** Digest of a file tree: sorted POSIX paths, each with its content digest. */
export const treeDigest = (
  files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>,
) =>
  sha256(
    [...files]
      .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
      .map((file) => `${file.path}\0${contentDigest(file.bytes)}\n`)
      .join(""),
  );

/** A case from the manifest with the digests recomputed from its files on disk. */
export interface LoadedCase {
  readonly suite: Suite;
  readonly record: EvaluationCase;
  readonly caseDirectory: string;
  readonly referenceDirectory: string;
  readonly computed: CaseDigests;
}

/** Reference artifact ids are stable names for evaluator-only files. */
export const referenceArtifactId = (caseId: string, file: string) =>
  C.ArtifactId.make(`evaluation-reference:${caseId}/${file}`);

/** Files under reference/<id>/ that are inputs; replay.json is generated output. */
export const isReferenceInput = (file: string) => file !== "replay.json";

/**
 * A comparable identity for confirmers and labellers: case and surrounding space ignored, a
 * parenthetical note, a provider prefix ("anthropic/") and a version suffix ("@2026-10-01")
 * dropped, and runs of spaces, dots, underscores or dashes treated as one separator. Used so a
 * drafting model cannot confirm or label its own work under another spelling.
 */
export const normalizeIdentity = (who: string) =>
  who
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/@\S*/g, " ")
    .replace(/^.*\//, "")
    .trim()
    .replace(/[\s._:-]+/g, "-")
    .replace(/^-+|-+$/g, "");
