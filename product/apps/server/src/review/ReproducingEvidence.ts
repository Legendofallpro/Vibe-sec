import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Evidence from "./ManagedEvidence.ts";
import * as Store from "./ReviewStore.ts";
import * as Result from "./worker/VitestResult.ts";

const reproducedStates = new Set<C.EvidenceState>([
  "Reproduced regression",
  "Reproduced requirement violation",
]);

export const isReproducedState = (state: C.EvidenceState) => reproducedStates.has(state);

type RecordedCase = {
  readonly verified: Evidence.VerifiedObservation;
  readonly test: Result.TestDetails["tests"][number];
};

/** Keep the export's existing secret pattern handling without introducing a second policy. */
const maskPreparedText = (text: string) =>
  text.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[^\s"']+)/g, "[redacted]");

const testCases = (values: ReadonlyArray<Evidence.VerifiedObservation>): RecordedCase[] =>
  values.flatMap((verified) => verified.result.tests.tests.map((test) => ({ verified, test })));

const sameCheck = (left: RecordedCase, right: RecordedCase) =>
  left.test.file === right.test.file &&
  left.test.name === right.test.name &&
  left.verified.result.source.path === right.verified.result.source.path &&
  left.verified.result.source.contentDigest === right.verified.result.source.contentDigest;

const runtimeOf = (
  result: Result.ExecutionResultArtifact | null,
): C.ReproducingTestRuntime | null => {
  if (!result) return null;
  const environment =
    result.check?.environment ?? result.preparation?.environment ?? result.environment;
  if (!environment) return null;
  return {
    command: result.check?.command ?? result.preparation?.command ?? null,
    nodeVersion: environment.nodeVersion,
    vitestVersion: environment.vitestVersion,
    imageId: environment.imageId,
    architecture: environment.architecture,
  };
};

const outcomeOf = (
  recorded: RecordedCase,
  status: "passed" | "failed",
): C.ReproducingTestOutcome => ({
  observationId: recorded.verified.observation.id,
  snapshotId: recorded.verified.result.snapshotId,
  testName: recorded.test.name,
  status,
  exitCode:
    recorded.verified.result.check?.exitCode ??
    recorded.verified.result.preparation?.exitCode ??
    null,
  failureMessages: recorded.test.failureMessages.map(maskPreparedText),
});

const missingBlock = (reason: string): C.ReproducingTest => ({
  testPath: null,
  testSource: null,
  runtime: null,
  onChange: null,
  onBase: null,
  missing: [reason],
});

/**
 * Project the exact recorded test behind a reproduced decision. The only inputs are the
 * decision's cited observations and their verified artifacts; nothing is re-executed or inferred.
 */
export const fromDecision = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  decision: C.FindingDecision,
) {
  if (!isReproducedState(decision.evidenceState)) return null;
  if (decision.observationIds.length === 0)
    return missingBlock("The decision cites no observation for the reproducing test.");

  const missing: string[] = [];
  const saved = yield* store.listObservations(job.id);
  const verified: Evidence.VerifiedObservation[] = [];
  for (const id of decision.observationIds) {
    const observation = saved.find((entry) => entry.id === id);
    if (!observation) {
      missing.push(`Observation ${id} cited by the decision is unavailable.`);
      continue;
    }
    const result = yield* Evidence.verifyObservation(store, job, observation).pipe(Effect.result);
    if (result._tag === "Failure") {
      missing.push(`The recorded check for observation ${id} is unavailable or withheld.`);
      continue;
    }
    verified.push(result.success);
  }

  const changedCases = testCases(
    verified.filter(
      (entry) => entry.result.snapshotId === job.snapshotId && entry.result.evidence === "executed",
    ),
  ).filter((entry) => entry.test.status === "failed");
  const baseCases = testCases(
    verified.filter(
      (entry) =>
        entry.result.snapshotId === job.baseSnapshotId && entry.result.evidence === "executed",
    ),
  ).filter((entry) => entry.test.status === "passed");

  const paired = changedCases
    .map((changed) => ({
      changed,
      base: baseCases.find((candidate) => sameCheck(candidate, changed)),
    }))
    .find((entry) => entry.base !== undefined);
  const changed = paired?.changed ?? changedCases[0] ?? null;
  const base = paired?.base ?? null;
  if (!changed)
    missing.push("No failed outcome on the changed snapshot was recorded for this decision.");
  if (changed && !base)
    missing.push(
      decision.evidenceState === "Reproduced requirement violation"
        ? "No passing base outcome applies; this reproduction used recorded current-snapshot controls."
        : "No identical passing base outcome was recorded for the failed check.",
    );

  const source = changed?.verified ?? base?.verified ?? null;
  const testPath = source?.result.source.path ?? null;
  if (!testPath) missing.push("The recorded test path is unavailable.");
  const testSource = source ? maskPreparedText(source.sourceText) : null;
  if (testSource === null) missing.push("The recorded test source is withheld or unavailable.");

  const runtime = runtimeOf((changed ?? base)?.verified.result ?? verified[0]?.result ?? null);
  if (!runtime) missing.push("The recorded command and runtime are unavailable.");

  const block: C.ReproducingTest = {
    testPath,
    testSource,
    runtime,
    onChange: changed ? outcomeOf(changed, "failed") : null,
    onBase: base ? outcomeOf(base, "passed") : null,
    missing: [...new Set(missing)],
  };
  return block;
});
