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

  // Ordinary words may be rephrased; quoted literals are values and must already be recorded.
  const quoted = (value: string) =>
    [...value.matchAll(/"([^"\n]{1,200})"|'([^'\n]{1,200})'|`([^`\n]{1,200})`/g)].map(
      (match) => (match[1] ?? match[2] ?? match[3])!,
    );
  if (quoted(narrowedClaim.text).some((literal) => !recorded.includes(literal)))
    return invalid(
      "The narrowed claim introduces a quoted value that the recorded claim and cited checks do not report.",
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
