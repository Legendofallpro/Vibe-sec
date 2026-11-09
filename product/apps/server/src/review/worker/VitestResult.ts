import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";

export const BASE_IMAGE =
  "node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2";
export const STREAM_LIMIT = 1024 * 1024;
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const shortText = Schema.String.check(Schema.isMaxLength(65536));
const sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
export const CapturedOutput = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(STREAM_LIMIT)),
  bytes: count,
  truncated: Schema.Boolean,
});
export type CapturedOutput = typeof CapturedOutput.Type;
export const MetadataGuard = Schema.Struct({
  method: Schema.Literal("landlock-pre-node-v1"),
  landlockAbi: Schema.Int.check(Schema.isGreaterThanOrEqualTo(6)),
  asyncWritesDenied: Schema.Literal(true),
  descendantsRestricted: Schema.Literal(true),
  inheritedFilesClosed: Schema.Literal(true),
  parentSignalsDenied: Schema.Literal(true),
  coordinatorPathWritesDenied: Schema.Literal(true),
  protectedResultHandle: Schema.Literal(true),
});
export const CompletionProof = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literals(["preparation", "check"]),
  guard: Schema.NullOr(MetadataGuard),
  snapshotDigest: sha256,
  overlayDigest: sha256,
  toolsDigest: sha256,
  resultDigest: Schema.NullOr(sha256),
  childExitCode: Schema.NullOr(Schema.Int),
  childSignal: Schema.NullOr(shortText),
  sourceVerified: Schema.Boolean,
  reporterComplete: Schema.Boolean,
  completed: Schema.Boolean,
  limit: Schema.NullOr(shortText),
  setupError: Schema.NullOr(shortText),
});
export type CompletionProof = typeof CompletionProof.Type;
export const RuntimeEnvironment = Schema.Struct({
  imageId: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
  baseImage: Schema.Literal(BASE_IMAGE),
  dockerVersion: shortText,
  platform: Schema.Literal("linux"),
  architecture: Schema.Literals(["arm64", "amd64"]),
  nodeVersion: Schema.Literal("v24.13.1"),
  npmVersion: shortText,
  pnpmVersion: Schema.Literal("11.10.0"),
  vitestVersion: Schema.NullOr(Schema.Literal("4.0.18")),
  metadataGuard: Schema.NullOr(MetadataGuard),
  preparationNetwork: Schema.Literal("bridge"),
  checkNetwork: Schema.Literal("none"),
});
export type RuntimeEnvironment = typeof RuntimeEnvironment.Type;
const TestCase = Schema.Struct({
  file: shortText,
  name: shortText,
  status: Schema.Literals(["passed", "failed", "skipped", "pending", "todo", "disabled"]),
  durationMs: Schema.NullOr(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  failureMessages: Schema.Array(shortText).check(Schema.isMaxLength(128)),
});
export const TestDetails = Schema.Struct({
  executed: count,
  passed: count,
  failed: count,
  setupErrors: Schema.Array(shortText).check(Schema.isMaxLength(1024)),
  runtimeErrors: Schema.Array(shortText).check(Schema.isMaxLength(1024)),
  emptySelection: Schema.Boolean,
  tests: Schema.Array(TestCase).check(Schema.isMaxLength(10000)),
});
export type TestDetails = typeof TestDetails.Type;
export const PhaseArtifact = Schema.Struct({
  phase: Schema.Literals(["preparation", "check"]),
  handle: shortText,
  termination: Schema.Literals(["exited", "timeout", "cancelled", "interrupted"]),
  exitCode: Schema.NullOr(Schema.Int),
  command: Schema.Array(shortText).check(Schema.isMaxLength(64)),
  stdout: CapturedOutput,
  stderr: CapturedOutput,
  result: Schema.NullOr(CapturedOutput),
  environment: Schema.NullOr(RuntimeEnvironment),
  integrity: Schema.NullOr(CompletionProof),
  stopped: Schema.Boolean,
});
export type PhaseArtifact = typeof PhaseArtifact.Type;
export const DependencyPlan = Schema.Struct({
  manager: Schema.Literals(["npm", "pnpm"]),
  registry: Schema.String.check(Schema.isMaxLength(2048)),
  commands: Schema.Array(
    Schema.Array(Schema.String.check(Schema.isMaxLength(4096))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(32),
    ),
  ).check(Schema.isMaxLength(8)),
});
export const PreparationDetails = Schema.Struct({
  verified: Schema.Boolean,
  limit: Schema.NullOr(shortText),
  setupError: Schema.NullOr(shortText),
});
const Overlay = Schema.Struct({
  artifactId: C.ArtifactId,
  path: shortText,
  digest: sha256,
  contentDigest: sha256,
  replacedDigest: Schema.NullOr(sha256),
});
/** Backend-issued content. Counts describe Vitest test cases, never individual expect calls. */
export const ExecutionResultArtifact = Schema.Struct({
  version: Schema.Literal(2),
  reviewId: C.ReviewId,
  taskId: C.TaskId,
  snapshotId: C.SnapshotId,
  request: C.CheckRequest,
  snapshotDigest: sha256,
  source: Overlay,
  variant: Schema.NullOr(Overlay),
  /** Recorded production files replayed as a variant; absent on legacy and test-only results. */
  production: Schema.optionalKey(Schema.NullOr(Schema.Array(Overlay))),
  environment: Schema.NullOr(RuntimeEnvironment),
  environmentDigest: sha256,
  preparationPlan: Schema.NullOr(DependencyPlan),
  preparation: Schema.NullOr(PhaseArtifact),
  check: Schema.NullOr(PhaseArtifact),
  outcome: C.CheckObservation.fields.outcome,
  evidence: Schema.Literals(["executed", "inconclusive"]),
  tests: TestDetails,
  limits: Schema.Array(shortText).check(Schema.isMaxLength(128)),
  startedAt: shortText,
  finishedAt: shortText,
});
export type ExecutionResultArtifact = typeof ExecutionResultArtifact.Type;

const rawAssertion = Schema.Struct({
  fullName: shortText,
  status: TestCase.fields.status,
  failureMessages: Schema.NullOr(Schema.Array(shortText)),
  duration: Schema.optional(Schema.NullOr(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)))),
});
const rawReporter = Schema.Struct({
  numTotalTests: count,
  numPassedTests: count,
  numFailedTests: count,
  numPendingTests: count,
  numTodoTests: count,
  testResults: Schema.Array(
    Schema.Struct({
      name: shortText,
      status: Schema.Literals(["passed", "failed"]),
      message: shortText,
      assertionResults: Schema.Array(rawAssertion),
    }),
  ),
  managedSetupErrors: Schema.optional(Schema.Array(shortText)),
  managedRuntimeErrors: Schema.optional(Schema.Array(shortText)),
});
const strict = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  raw: unknown,
) => Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(raw);
/** Stable sorted-object JSON encoding; arrays retain their producer order. */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([first], [second]) =>
            first < second ? -1 : first > second ? 1 : 0,
          ),
        )
      : item,
  );
export const artifactDigest = (artifact: ExecutionResultArtifact) =>
  NodeCrypto.createHash("sha256").update(canonicalJson(artifact)).digest("hex");
export const environmentDigest = (environment: RuntimeEnvironment | null) =>
  NodeCrypto.createHash("sha256").update(canonicalJson(environment)).digest("hex");
export const digest = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");
export const overlayDigest = (
  source: ExecutionResultArtifact["source"],
  variant: ExecutionResultArtifact["variant"],
  production: ExecutionResultArtifact["production"] = null,
) =>
  digest(
    canonicalJson(
      [source, ...(variant ? [variant] : []), ...(production ?? [])].map((overlay) => ({
        path: overlay.path,
        kind: "file",
        mode: 0o444,
        digest: overlay.contentDigest,
      })),
    ),
  );
export const toolsDigest = (environment: RuntimeEnvironment) =>
  digest(
    canonicalJson({
      nodeVersion: environment.nodeVersion,
      npmVersion: environment.npmVersion,
      pnpmVersion: environment.pnpmVersion,
      vitestVersion: environment.vitestVersion,
      metadataGuard: environment.metadataGuard,
    }),
  );
/** Protected completion proves the tool finished normally, not witness semantics. */
export const completionLimit = (
  phase: PhaseArtifact,
  snapshotDigest: string,
  overlaysDigest: string,
): string | null => {
  const proof = phase.integrity;
  if (!proof) return "Protected execution completion metadata is missing.";
  if (!phase.environment?.metadataGuard || !proof.guard)
    return proof.limit ?? "Managed metadata integrity is unavailable in this runtime.";
  if (proof.childSignal !== null)
    return "The producing child was interrupted by " + proof.childSignal + ".";
  if (!proof.completed || !proof.sourceVerified)
    return proof.limit ?? proof.setupError ?? "Protected execution completion is incomplete.";
  if (
    proof.phase !== phase.phase ||
    proof.snapshotDigest !== snapshotDigest ||
    proof.overlayDigest !== overlaysDigest ||
    proof.toolsDigest !== toolsDigest(phase.environment) ||
    canonicalJson(proof.guard) !== canonicalJson(phase.environment.metadataGuard) ||
    !phase.result ||
    phase.result.truncated ||
    proof.resultDigest !== digest(phase.result.text) ||
    phase.termination !== "exited" ||
    phase.exitCode !== proof.childExitCode ||
    (phase.phase === "preparation"
      ? phase.exitCode !== 0
      : ![0, 1].includes(phase.exitCode ?? -1) || !proof.reporterComplete)
  )
    return "Protected completion does not match its source, tools or result.";
  return null;
};
export const emptyDetails = (): TestDetails => ({
  executed: 0,
  passed: 0,
  failed: 0,
  setupErrors: [],
  runtimeErrors: [],
  emptySelection: true,
  tests: [],
});

export const decodeDetails = (raw: unknown): TestDetails => {
  // Extra standard reporter fields (coverage, snapshots, meta) are not evidence inputs.
  const report = Schema.decodeUnknownSync(rawReporter)(raw);
  const tests = report.testResults.flatMap((suite) =>
    suite.assertionResults.map((test) => ({
      file: suite.name,
      name: test.fullName,
      status: test.status,
      durationMs: test.duration ?? null,
      failureMessages: test.failureMessages ?? [],
    })),
  );
  const passed = tests.filter((test) => test.status === "passed").length;
  const failed = tests.filter((test) => test.status === "failed").length;
  const todo = tests.filter((test) => test.status === "todo").length;
  const pending = tests.length - passed - failed - todo;
  if (
    report.numTotalTests !== tests.length ||
    report.numPassedTests !== passed ||
    report.numFailedTests !== failed ||
    report.numPendingTests !== pending ||
    report.numTodoTests !== todo
  )
    throw new Error("Vitest reporter totals do not match its test cases.");
  const setupErrors = [
    ...report.testResults.filter((suite) => suite.message !== "").map((suite) => suite.message),
    ...(report.managedSetupErrors ?? []),
  ];
  return strict(TestDetails, {
    executed: passed + failed,
    passed,
    failed,
    setupErrors,
    runtimeErrors: report.managedRuntimeErrors ?? [],
    emptySelection: passed + failed === 0,
    tests,
  });
};
export const decode = (
  raw: unknown,
): { executed: number; passed: number; failed: number; setupErrors: string[] } => {
  const details = decodeDetails(raw);
  return {
    executed: details.executed,
    passed: details.passed,
    failed: details.failed,
    setupErrors: [...details.setupErrors, ...details.runtimeErrors],
  };
};

export const decodeArtifact = (raw: unknown): ExecutionResultArtifact => {
  const artifact = strict(ExecutionResultArtifact, raw);
  const { tests } = artifact;
  const passed = tests.tests.filter((test) => test.status === "passed").length;
  const failed = tests.tests.filter((test) => test.status === "failed").length;
  if (
    tests.passed !== passed ||
    tests.failed !== failed ||
    tests.executed !== passed + failed ||
    tests.emptySelection !== (tests.executed === 0)
  )
    throw new Error("Execution details have inconsistent test counts.");
  if (
    artifact.request.taskId !== artifact.taskId ||
    artifact.request.snapshotId !== artifact.snapshotId ||
    artifact.request.sourceArtifactId !== artifact.source.artifactId ||
    artifact.request.variantArtifactId !== (artifact.variant?.artifactId ?? null) ||
    (artifact.request.productionVariantArtifactId ?? null) !==
      (artifact.production?.[0]?.artifactId ?? null) ||
    (artifact.production ?? []).some(
      (overlay) => overlay.artifactId !== artifact.request.productionVariantArtifactId,
    ) ||
    artifact.environmentDigest !== environmentDigest(artifact.environment)
  )
    throw new Error("Execution details have inconsistent producing identity.");
  for (const phase of [artifact.preparation, artifact.check]) {
    if (!phase) continue;
    if (
      JSON.stringify(phase.command) !== JSON.stringify(["node", "/opt/review/run.mjs", phase.phase])
    )
      throw new Error("The execution command is not application-owned.");
    for (const stream of [phase.stdout, phase.stderr, phase.result]) {
      if (
        stream &&
        (Buffer.byteLength(stream.text) > STREAM_LIMIT ||
          (!stream.truncated && stream.bytes !== Buffer.byteLength(stream.text)))
      )
        throw new Error("Execution output does not match its bounds.");
    }
  }
  if (artifact.preparation?.phase !== undefined && artifact.preparation.phase !== "preparation")
    throw new Error("Preparation phase identity is invalid.");
  if (artifact.check?.phase !== undefined && artifact.check.phase !== "check")
    throw new Error("Check phase identity is invalid.");
  const producingEnvironment =
    artifact.check?.environment ?? artifact.preparation?.environment ?? null;
  if (environmentDigest(producingEnvironment) !== artifact.environmentDigest)
    throw new Error("The producing environment does not match its phase.");
  if (
    artifact.evidence === "executed" &&
    (artifact.outcome !== "completed" ||
      tests.emptySelection ||
      tests.setupErrors.length !== 0 ||
      tests.runtimeErrors.length !== 0 ||
      artifact.limits.length !== 0 ||
      !artifact.environment ||
      !artifact.environment.metadataGuard ||
      artifact.environment.vitestVersion !== "4.0.18" ||
      !artifact.preparationPlan ||
      !artifact.check ||
      !artifact.preparation ||
      completionLimit(
        artifact.preparation,
        artifact.snapshotDigest,
        overlayDigest(artifact.source, artifact.variant, artifact.production ?? null),
      ) !== null ||
      completionLimit(
        artifact.check,
        artifact.snapshotDigest,
        overlayDigest(artifact.source, artifact.variant, artifact.production ?? null),
      ) !== null ||
      artifact.check.termination !== "exited" ||
      ![0, 1].includes(artifact.check.exitCode ?? -1) ||
      (artifact.check.exitCode === 0 && tests.failed !== 0) ||
      (artifact.check.exitCode === 1 && tests.failed === 0) ||
      !artifact.check.stopped ||
      !artifact.preparation.stopped ||
      [artifact.preparation, artifact.check].some(
        (phase) => phase.stdout.truncated || phase.stderr.truncated || phase.result?.truncated,
      ))
  )
    throw new Error("Incomplete execution cannot support executed evidence.");
  if (artifact.evidence === "executed") {
    const prepared = strict(PreparationDetails, JSON.parse(artifact.preparation!.result!.text));
    const reported = JSON.parse(artifact.check!.result!.text);
    strict(
      Schema.Struct({
        version: Schema.Literal(1),
        vitestVersion: Schema.Literal("4.0.18"),
        completed: Schema.Literal(true),
      }),
      reported.managedReporterComplete,
    );
    if (
      !prepared.verified ||
      prepared.limit ||
      prepared.setupError ||
      canonicalJson(decodeDetails(reported)) !== canonicalJson(tests)
    )
      throw new Error("Protected result details do not match their execution evidence.");
  }
  return artifact;
};
