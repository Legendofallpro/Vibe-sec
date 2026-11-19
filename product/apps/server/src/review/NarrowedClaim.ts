import * as C from "@t3tools/contracts";

export interface NarrowedClaimObservation {
  readonly observationId: C.ObservationId;
  readonly sourcePath: string;
  readonly sourceText: string;
  readonly tests: ReadonlyArray<{
    readonly file: string;
    readonly name: string;
    readonly failureMessages: ReadonlyArray<string>;
  }>;
}

export interface NarrowedClaimRequest {
  readonly candidate: C.Candidate;
  readonly assessment: C.SemanticAssessment | null;
  readonly objections: ReadonlyArray<C.ChallengeObjection>;
  readonly narrowedClaim: C.NarrowedClaim;
  readonly observations: ReadonlyArray<NarrowedClaimObservation>;
}

export type NarrowedClaimValidation =
  | { readonly valid: true }
  | { readonly valid: false; readonly reason: string };

const invalid = (reason: string): NarrowedClaimValidation => ({ valid: false, reason });
const valid: NarrowedClaimValidation = { valid: true };
const normalized = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

const numberPattern = /\d+(?:\.\d+)?/g;
const identifierPattern = /[A-Za-z_$][A-Za-z0-9_$]*/g;
const pathPattern =
  /\b[a-z]+:\/\/[^\s]+|(?:[\w.@+-]+\/)+[\w.@+-]+|\b[\w.@+-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|markdown|py|go|rs|rb|java|kt|sql|yaml|yml|toml|sh|txt)\b/gi;

/** Function words and evidence-boundary wording; substantive behaviour must come from the records. */
const narrowingVocabulary = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "assert",
  "assertion",
  "asserts",
  "at",
  "base",
  "be",
  "been",
  "behavior",
  "behaviour",
  "being",
  "boundary",
  "but",
  "by",
  "call",
  "called",
  "calls",
  "candidate",
  "case",
  "cases",
  "check",
  "checked",
  "checks",
  "claim",
  "claims",
  "condition",
  "conditions",
  "current",
  "did",
  "direct",
  "directly",
  "do",
  "does",
  "evidence",
  "executed",
  "execution",
  "exercise",
  "exercised",
  "expect",
  "expected",
  "expects",
  "fail",
  "failed",
  "fails",
  "for",
  "from",
  "function",
  "functions",
  "had",
  "has",
  "have",
  "helper",
  "if",
  "in",
  "input",
  "inputs",
  "into",
  "invoke",
  "invoked",
  "invokes",
  "is",
  "it",
  "its",
  "method",
  "methods",
  "observation",
  "observations",
  "observe",
  "observed",
  "observes",
  "of",
  "on",
  "only",
  "or",
  "outcome",
  "pass",
  "passed",
  "passes",
  "path",
  "paths",
  "per",
  "ran",
  "record",
  "recorded",
  "records",
  "report",
  "reported",
  "reports",
  "result",
  "results",
  "run",
  "runs",
  "snapshot",
  "source",
  "sources",
  "status",
  "test",
  "tested",
  "tests",
  "than",
  "that",
  "the",
  "then",
  "these",
  "this",
  "those",
  "to",
  "value",
  "values",
  "via",
  "was",
  "were",
  "when",
  "where",
  "which",
  "while",
  "with",
  "within",
]);
const wordPattern = /[\p{L}\p{N}_$]+/gu;

/** Function words and generic evidence wording that do not identify the exercised case. */
const genericExerciseTokens = new Set([
  "afterall",
  "aftereach",
  "all",
  "an",
  "and",
  "assert",
  "async",
  "await",
  "beforeall",
  "beforeeach",
  "class",
  "const",
  "describe",
  "each",
  "expect",
  "export",
  "false",
  "fn",
  "for",
  "from",
  "function",
  "if",
  "import",
  "it",
  "let",
  "mock",
  "new",
  "node",
  "not",
  "null",
  "of",
  "only",
  "rejects",
  "resolves",
  "return",
  "skip",
  "test",
  "the",
  "this",
  "throw",
  "toBe",
  "toequal",
  "tothrow",
  "true",
  "undefined",
  "var",
  "vitest",
  "with",
]);

const identifiers = (value: string) => value.match(identifierPattern) ?? [];
const isDistinctive = (token: string) =>
  token.length > 1 &&
  (/[A-Z]/.test(token.slice(1)) || token.includes("_") || token.includes("$") || /\d/.test(token));

/**
 * A narrowed claim may only remove scope. It must stay inside the observations the challenge's
 * supports_claim assessment already selected, resolve every scope objection, and reuse recorded
 * words, values, paths and identifiers instead of introducing new ones.
 */
export const validateNarrowedClaim = (input: NarrowedClaimRequest): NarrowedClaimValidation => {
  const { assessment, candidate, narrowedClaim, observations, objections } = input;
  if (!assessment || assessment.interpretation !== "supports_claim")
    return invalid("A narrowed claim requires the challenge's supports_claim assessment.");
  if (objections.length === 0)
    return invalid("A narrowed claim requires at least one scope objection to resolve.");

  const assessmentObservationIds = new Set(assessment.checks.map((check) => check.observationId));
  if (
    narrowedClaim.observationIds.length === 0 ||
    new Set(narrowedClaim.observationIds).size !== narrowedClaim.observationIds.length ||
    narrowedClaim.observationIds.some((id) => !assessmentObservationIds.has(id))
  )
    return invalid(
      "A narrowed claim must cite only observations named by the supports_claim assessment.",
    );

  const indexes = narrowedClaim.resolvesObjections;
  if (
    indexes.length === 0 ||
    new Set(indexes).size !== indexes.length ||
    indexes.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= objections.length)
  )
    return invalid("The narrowed claim's resolved objection indexes are invalid.");
  if (indexes.some((index) => objections[index]!.classification !== "scope"))
    return invalid("A narrowed claim cannot resolve an objection that is not classified scope.");
  const scopeIndexes = objections.flatMap((objection, index) =>
    objection.classification === "scope" ? [index] : [],
  );
  if (
    scopeIndexes.length !== objections.length ||
    scopeIndexes.some((index) => !indexes.includes(index))
  )
    return invalid(
      "A narrowed claim must resolve every scope objection and no material objection.",
    );

  const selected = narrowedClaim.observationIds.map((id) =>
    observations.find((observation) => observation.observationId === id),
  );
  if (selected.some((observation) => observation === undefined))
    return invalid("A narrowed claim cites an observation whose recorded result is unavailable.");
  const cited = selected as NarrowedClaimObservation[];

  if (normalized(narrowedClaim.text) === normalized(candidate.claim))
    return invalid("The narrowed claim must remove scope from the recorded claim.");

  const recorded = [
    candidate.claim,
    candidate.conditions,
    candidate.expected,
    ...cited.flatMap((observation) => [
      observation.sourcePath,
      observation.sourceText,
      ...observation.tests.flatMap((test) => [test.file, test.name, ...test.failureMessages]),
    ]),
  ].join("\n");

  const recordedNumbers = new Set(recorded.match(numberPattern) ?? []);
  if ((narrowedClaim.text.match(numberPattern) ?? []).some((value) => !recordedNumbers.has(value)))
    return invalid(
      "The narrowed claim introduces a number that the recorded claim and cited checks do not report.",
    );

  if ((narrowedClaim.text.match(pathPattern) ?? []).some((value) => !recorded.includes(value)))
    return invalid(
      "The narrowed claim introduces a path that the recorded claim and cited checks do not report.",
    );

  const recordedIdentifiers = new Set(identifiers(recorded));
  if (
    identifiers(narrowedClaim.text)
      .filter(isDistinctive)
      .some((token) => !recordedIdentifiers.has(token))
  )
    return invalid(
      "The narrowed claim introduces an identifier that the recorded claim and cited checks do not report.",
    );

  const recordedWords = new Set(recorded.toLowerCase().match(wordPattern) ?? []);
  if (
    (narrowedClaim.text.toLowerCase().match(wordPattern) ?? []).some(
      (word) => !recordedWords.has(word) && !narrowingVocabulary.has(word),
    )
  )
    return invalid(
      "The narrowed claim introduces a term that the recorded claim and cited checks do not report.",
    );

  const claimTokens = new Set(identifiers(narrowedClaim.text).map((token) => token.toLowerCase()));
  const exerciseTokens = new Set(
    cited
      .flatMap((observation) => [
        ...identifiers(observation.tests.map((test) => test.name).join(" ")),
        ...identifiers(observation.sourceText),
      ])
      .map((token) => token.toLowerCase())
      .filter((token) => token.length >= 3 && !genericExerciseTokens.has(token)),
  );
  if (![...exerciseTokens].some((token) => claimTokens.has(token)))
    return invalid(
      "The narrowed claim must name an exercised function or check case from the recorded results.",
    );

  return valid;
};
