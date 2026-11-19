import * as NodeCrypto from "node:crypto";
import * as PreparationStore from "./input/SecretPreparationStore.ts";
import * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Store from "./ReviewStore.ts";
import * as CoverageLedgerService from "./security/CoverageLedger.ts";
import { securityCoverageView } from "./security/CoverageView.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Capabilities from "./ReviewCapabilityStore.ts";
import * as Evidence from "./ManagedEvidence.ts";
import * as Reproducing from "./ReproducingEvidence.ts";
import * as Result from "./worker/VitestResult.ts";
import * as Policy from "./EvidencePolicy.ts";
import { handoffsFromEvents } from "./security/deep/DeepSecurityHandoff.ts";
import * as DeepAttempts from "./security/deep/DeepSecurityAttemptStore.ts";
import * as Protection from "./specialist/ProtectionInvestigator.ts";
import { derivePartialReason } from "./PartialReason.ts";

const decodeProtectionAssessment = Schema.decodeUnknownEffect(C.ProtectionAssessment, {
  onExcessProperty: "error",
});
const decodeManagedTestVariant = Schema.decodeUnknownEffect(C.ManagedTestVariant, {
  onExcessProperty: "error",
});

export interface ExportArtifact {
  readonly format: "json" | "markdown";
  readonly mediaType: string;
  readonly filename: string;
  readonly content: string;
}
export class ReportRenderer extends Context.Service<
  ReportRenderer,
  {
    readonly renderPreparedView: (
      job: C.ReviewJob,
      format: "json" | "markdown",
    ) => Effect.Effect<ExportArtifact, C.ReviewError>;
    readonly render: (
      job: C.ReviewJob,
      format: "json" | "markdown",
    ) => Effect.Effect<ExportArtifact, C.ReviewError>;
  }
>()("t3/review/ReportRenderer") {}
/** Exports carry public identities and recorded facts, never backend roots or credential fields. */
const sanitize = (value: unknown, roots: ReadonlyArray<string>): unknown => {
  if (typeof value === "string") {
    const text = roots.reduce(
      (text, root) => (root ? text.replaceAll(root, "[snapshot]") : text),
      value,
    );
    return text.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[^\s"']+)/g, "[redacted]");
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item, roots));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) =>
            !/^(?:root|home|executable|dockerPath|dockerHost|handle|authorization|password|secret|apiKey|accessToken)$/i.test(
              key,
            ),
        )
        .map(([key, item]) => [key, sanitize(item, roots)]),
    );
  return value;
};
type PublicProviderReviewFacts = Omit<
  C.T3ProviderExecutionFacts,
  "bindingIdentity" | "connectionIdentity" | "reservationSequence"
>;
/** Copy the closed public fact list; private binding and runtime authority stay in backend records. */
const publicProviderReview = (facts: C.T3ProviderExecutionFacts): PublicProviderReviewFacts => ({
  schemaVersion: facts.schemaVersion,
  contract: facts.contract,
  taskId: facts.taskId,
  attemptId: facts.attemptId,
  connectionId: facts.connectionId,
  providerInstanceId: facts.providerInstanceId,
  driver: facts.driver,
  reviewProfileId: facts.reviewProfileId,
  bridgeVersion: facts.bridgeVersion,
  actualModel: facts.actualModel,
  observedRuntimeVersion: facts.observedRuntimeVersion,
  qualificationEvidenceId: facts.qualificationEvidenceId,
  dispatchCount: facts.dispatchCount,
  initialization: facts.initialization,
  terminal: facts.terminal,
  internalRequests: facts.internalRequests,
  cost: facts.cost,
  inputTokens: facts.inputTokens,
  outputTokens: facts.outputTokens,
  ownedSession: facts.ownedSession,
  pendingOwnedWork: facts.pendingOwnedWork,
  remoteStop: facts.remoteStop,
  descendants: facts.descendants,
  toolAdmission: facts.toolAdmission,
  toolsDrained: facts.toolsDrained,
  limitations: facts.limitations,
});
/** Closed native facts are copied explicitly; private attempt fields never enter the export tree. */
const publicNative = (facts: C.NativeExecutionFacts) => ({
  schemaVersion: facts.schemaVersion,
  contract: facts.contract,
  inventoryContract: facts.inventoryContract,
  launchBuilderVersion: facts.launchBuilderVersion,
  taskId: facts.taskId,
  attemptId: facts.attemptId,
  connectionIdentity: facts.connectionIdentity,
  providerInstanceId: facts.providerInstanceId,
  providerBindingIdentity: facts.providerBindingIdentity,
  descriptorId: facts.descriptorId,
  compatibilityEvidenceId: facts.compatibilityEvidenceId,
  expectedRuntimeVersion: facts.expectedRuntimeVersion,
  expectedExecutableDigest: facts.expectedExecutableDigest,
  measuredExecutableDigest: facts.measuredExecutableDigest,
  observedRuntimeVersion: facts.observedRuntimeVersion,
  actualModel: facts.actualModel,
  checkedAt: facts.checkedAt,
  reservationSequence: facts.reservationSequence,
  spawn: facts.spawn,
  initialization: facts.initialization,
  cwdMatched: facts.cwdMatched,
  inventoryMatched: facts.inventoryMatched,
  mcpSource: facts.mcpSource,
  terminal: facts.terminal,
  localStop: facts.localStop,
  childExited: facts.childExited,
  endpointClosed: facts.endpointClosed,
  toolsSettled: facts.toolsSettled,
  streamsClosed: facts.streamsClosed,
  disposalDeadlineExceeded: facts.disposalDeadlineExceeded,
  descendantStop: facts.descendantStop,
  limitations: facts.limitations,
});
const isJsonObject = Schema.is(C.JsonObject);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const decodeRoleArtifact = Schema.decodeUnknownEffect(C.RoleArtifact);
const isNativeIdentifier = Schema.is(C.NativeSafeIdentifier);
const decodePublicNative = Schema.decodeUnknownOption(C.NativeExecutionFacts);
const nativeUsage = (facts: C.NativeExecutionFacts, value: unknown) => {
  const usage = isJsonObject(value) ? value : {};
  const provider = isJsonObject(usage.providerUsage) ? usage.providerUsage : {};
  return {
    controllableDispatches: facts.reservationSequence === null ? 0 : 1,
    nativeInternalRequests: "unknown",
    nativeCost: "unknown",
    providerUsage: Object.fromEntries(
      [
        "input_tokens",
        "output_tokens",
        "cache_creation_input_tokens",
        "cache_read_input_tokens",
      ].flatMap((key) => {
        const value = provider[key];
        return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
          ? [[key, value]]
          : [];
      }),
    ),
  };
};
/** Inline report values cannot open headings, links, HTML or additional records. */
const prose = (value: unknown): string =>
  String(value)
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(/[\\`*_[\]<>#|~]/g, "\\$&")
    .replace(/^(\s*)([-+=]|\d+[.)])/, "$1\\$2");
const literalBlock = (text: string, language: "json" | "text") => {
  let longest = 2;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  const fence = "`".repeat(longest + 1);
  return [`${fence}${language}`, text, fence];
};
const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
/** Historical policy semantics are immutable; a future policy must use a new mapping key. */
const closedModelTextV1Limits = Object.freeze({
  unitBytes: 65536,
  lineBytes: 32768,
  units: 256,
  originalBytes: 4194304,
  findingsPerUnit: 256,
  spansPerJob: 4096,
  stdoutBytes: 262144,
  stderrBytes: 65536,
  automaticMs: 10000,
  detailedMs: 30000,
  processMs: 2000,
});
const nominalPreparationLimits = (policy: string) =>
  policy === "closed-model-text-v1" ? closedModelTextV1Limits : null;
const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const preparation = yield* PreparationStore.SecretPreparationStore;
  const capabilities = yield* Capabilities.ReviewCapabilityStore;
  const coverageLedger = yield* Effect.serviceOption(CoverageLedgerService.CoverageLedger);
  const preparationLimits = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    summary: C.SecretPreparationSummaryV1,
    observations: ReadonlyArray<C.SecretPreparationObservationV1>,
  ) {
    const unavailable = (reason: string) => ({
      schemaVersion: 1,
      state: "unavailable",
      executionId: summary.executionId,
      policyDigest: summary.policyDigest,
      nominal: null,
      effective: null,
      limitations: [reason],
    });
    if (summary.state === "legacy-unprepared") return unavailable("legacy-unprepared");
    const profile = yield* configuration.getProfile(job.input.profileId, job.input.profileVersion);
    if (
      !profile ||
      Result.canonicalJson(profile.value.profile) !== Result.canonicalJson(job.profile) ||
      profile.value.executionId !== summary.executionId
    )
      return unavailable("producing-policy-unavailable");
    const saved = yield* configuration.getExecution(profile.value.executionId);
    if (!saved || !("schemaVersion" in saved.value))
      return unavailable("producing-policy-unavailable");
    const execution = saved.value;
    const digests = PreparationStore.preparationDigests(execution);
    if (
      execution.id !== summary.executionId ||
      execution.secretPreparation.mode !== summary.mode ||
      digests.policyDigest !== summary.policyDigest ||
      observations.some(
        (entry) =>
          entry.policyDigest !== digests.policyDigest ||
          entry.configurationDigest !== digests.configurationDigest,
      )
    )
      return unavailable("producing-policy-unavailable");
    const nominal = nominalPreparationLimits(execution.secretPreparation.modelInputPolicy);
    if (!nominal) return unavailable("unsupported-producing-policy");
    return {
      schemaVersion: 1,
      state: "recorded-policy",
      modelInputPolicy: execution.secretPreparation.modelInputPolicy,
      executionId: execution.id,
      ...digests,
      nominal,
      effective: {
        initialSharedAllowanceUpperBoundMs: Math.min(
          job.input.mode === "automatic" ? nominal.automaticMs : nominal.detailedMs,
          Store.effectiveLimits(job).preparationMs,
        ),
        remainingAllowanceMs: null,
        deadlineBoundedAllowanceMs: null,
      },
      limitations: [
        "Historical remaining and deadline-bounded allowances were not recorded; actual allowance may have been smaller than the initial shared upper bound.",
      ],
    };
  });
  const preparationSection = Effect.fnUntraced(function* (job: C.ReviewJob) {
    const summary = yield* preparation.summary(job.id);
    const observations =
      summary.state === "legacy-unprepared"
        ? []
        : (yield* preparation.list(job.id)).filter((entry) =>
            summary.observationIds.includes(entry.id),
          );
    return {
      schemaVersion: 1,
      summary,
      producingProfile: { id: job.profile.id, version: job.profile.version },
      limits: yield* preparationLimits(job, summary, observations),
      observations: observations.map((entry) => ({
        id: entry.id,
        rawDigest: entry.rawDigest,
        scannerInputDigest: entry.scannerInputDigest,
        viewArtifactId: entry.viewArtifactId,
        viewDigest: entry.viewDigest,
        state: entry.state,
        originalBytes: entry.originalBytes,
        maskedSpans: entry.spans.length,
        configurationDigest: entry.configurationDigest,
        policyDigest: entry.policyDigest,
        provenance: entry.provenance,
        reasons: entry.reasons,
        limitations: entry.limitations,
      })),
    };
  });
  const render = Effect.fn("ReportRenderer.render")(function* (
    requested: C.ReviewJob,
    format: "json" | "markdown",
  ) {
    if (format !== "json" && format !== "markdown")
      return yield* error("INVALID_FORMAT", "The requested report format is unsupported.");
    const job = yield* store.get(requested.id);
    if (
      !job ||
      Result.canonicalJson(job.input) !== Result.canonicalJson(requested.input) ||
      job.snapshotId !== requested.snapshotId ||
      job.baseSnapshotId !== requested.baseSnapshotId
    )
      return yield* error("EVIDENCE_DENIED", "The report job does not match the accepted review.");
    const snapshot = yield* store.getSnapshot(job.snapshotId);
    const base = yield* store.getSnapshot(job.baseSnapshotId);
    if (!snapshot || !base)
      return yield* error("EVIDENCE_DENIED", "The report snapshots are unavailable.");
    const events = yield* store.events(job.id);
    const partialReason = derivePartialReason(job.state, events);
    const tasks = yield* store.listTasks(job.id);
    const attempts = yield* store.listAttempts(job.id);
    const providerConnections = new Set<C.ConnectionId>();
    for (const connectionId of new Set(tasks.map((task) => task.route.connectionId))) {
      const saved = yield* configuration.getConnection(connectionId);
      if (saved?.value.kind === "t3-provider") providerConnections.add(connectionId);
    }
    const capabilityAttempts = yield* Effect.forEach(attempts, (attempt) =>
      Effect.gen(function* () {
        const task = tasks.find((task) => task.id === attempt.taskId);
        if (!task)
          return yield* error("CAPABILITY_STORAGE", "Retained capability evidence is unavailable.");
        const binding = yield* capabilities.getAttemptBinding(attempt.id);
        const inspection = binding?.inspection;
        return {
          attemptId: attempt.id,
          taskId: task.id,
          role: task.role,
          state: attempt.state,
          recordedAt: binding?.recordedAt ?? null,
          inspection: inspection
            ? {
                keyDigest: inspection.keyDigest,
                status: inspection.status,
                advertised: inspection.advertised,
                observed: inspection.observed,
                checkedAt: inspection.checkedAt,
                recordIds: inspection.recordIds,
                limitations: inspection.limitations,
                records: inspection.records.map(({ id, source, outcome, recordedAt }) => ({
                  id,
                  source,
                  outcome,
                  recordedAt,
                })),
              }
            : null,
          evidence: inspection
            ? "original planned snapshot; capture time does not prove live support"
            : "unverified: capability evidence not recorded",
        };
      }),
    );
    const candidates = yield* store.listCandidates(job.id);
    const decisions = yield* store.listDecisions(job.id);
    const limitations = [
      "No review result certifies repository safety.",
      "M1 execution is limited to captured Node 24 source, image-owned Vitest 4.0.18 and test-file-only overlays; production variants and broader environments remain unavailable.",
      "Source capture retains pathname/no-follow limitations; broader saved symbolic-link capture needs a contained native adapter.",
      "Preparation source validation is not a general egress firewall. Runtime composition and live provider/native-account eligibility are separate integration gates.",
    ];
    const completed: { task: C.RoleTask; artifact: C.RoleArtifact; event: C.ReviewEvent }[] = [];
    for (const event of events) {
      if (event.type !== "task.completed" || event.payload.handler !== "information") continue;
      const task = tasks.find((task) => task.id === event.payload.taskId);
      const reference =
        typeof event.payload.artifactId === "string"
          ? decodeArtifactId(event.payload.artifactId)
          : null;
      const artifact = reference ? yield* store.getArtifact(reference) : null;
      if (
        !task ||
        !artifact ||
        artifact.reviewId !== job.id ||
        artifact.snapshotId !== task.snapshotId ||
        artifact.kind !== "role-artifact" ||
        artifact.digest !== Result.digest(Result.canonicalJson(artifact.content))
      ) {
        limitations.push(
          "A completed role output is missing or does not match its stored task binding.",
        );
        continue;
      }
      const decoded = yield* decodeRoleArtifact(artifact.content).pipe(Effect.result);
      if (decoded._tag === "Failure") {
        limitations.push("A recorded role output has an invalid schema.");
        continue;
      }
      completed.push({ task, artifact: decoded.success, event });
    }
    const missingWork: string[] = [];
    for (const role of ["discovery", "reporting"] as const)
      if (!completed.some((item) => item.task.role === role))
        missingWork.push(`${role} output is missing`);
    const duplicateIds = events.flatMap((event) =>
      event.type === "candidate.grouped" && Array.isArray(event.payload.duplicateFindingIds)
        ? event.payload.duplicateFindingIds.filter((id): id is string => typeof id === "string")
        : [],
    );
    const duplicateIdSet = new Set(duplicateIds);
    const primary = candidates.filter((candidate) => !duplicateIdSet.has(candidate.id));
    const managedObservations = yield* store.listObservations(job.id);
    const readProtectionAssessment = Effect.fnUntraced(function* (candidate: C.Candidate) {
      if (candidate.type !== "test_protection_loss") return null;
      const unavailable = () => ({
        status: "unavailable" as const,
        limitation: "A current, bound specialist protection assessment is unavailable.",
      });
      const id = Protection.assessmentArtifactId(job.id, candidate.id);
      const artifact = yield* store.getArtifact(id);
      if (
        !artifact ||
        artifact.kind !== "protection-assessment" ||
        artifact.reviewId !== job.id ||
        artifact.snapshotId !== job.snapshotId ||
        artifact.digest !== Result.digest(Result.canonicalJson(artifact.content))
      )
        return unavailable();
      const decoded = yield* decodeProtectionAssessment(artifact.content).pipe(Effect.result);
      if (decoded._tag === "Failure") return unavailable();
      const assessment = decoded.success;
      if (
        assessment.requirementIds.some((id) => !candidate.requirementIds.includes(id)) ||
        assessment.observationIds.some(
          (id) =>
            !managedObservations.some(
              (observation) =>
                observation.id === id && observation.request.snapshotId === job.snapshotId,
            ),
        )
      )
        return unavailable();
      for (const id of assessment.interventionArtifactIds) {
        const intervention = yield* store.getArtifact(id);
        if (
          !intervention ||
          intervention.kind !== "test-intervention" ||
          intervention.reviewId !== job.id ||
          intervention.snapshotId !== job.snapshotId ||
          intervention.digest !== Result.digest(Result.canonicalJson(intervention.content))
        )
          return unavailable();
        const variant = yield* decodeManagedTestVariant(intervention.content).pipe(Effect.result);
        if (variant._tag === "Failure" || variant.success.snapshotId !== job.snapshotId)
          return unavailable();
      }
      // This is the specialist's recorded assessment, not an EvidencePolicy decision or
      // an upgrade of the execution evidence shown separately under recorded checks.
      return { status: "recorded" as const, artifactId: id, assessment };
    });
    const findings = yield* Effect.forEach(
      primary,
      Effect.fnUntraced(function* (candidate) {
        const decision = decisions.find((decision) => decision.findingId === candidate.id);
        const investigation = completed.find(
          (item) =>
            item.artifact.role === "investigation" &&
            !("candidateIds" in item.artifact) &&
            item.artifact.findingId === candidate.id,
        )?.artifact;
        const challenge = completed.find(
          (item) => item.artifact.role === "challenge" && item.artifact.findingId === candidate.id,
        )?.artifact;
        if (!investigation) missingWork.push(`investigation for ${candidate.id} is missing`);
        if (!challenge) missingWork.push(`challenge for ${candidate.id} is missing`);
        if (!decision) missingWork.push(`evidence decision for ${candidate.id} is missing`);
        if (
          !completed.some(
            (item) =>
              item.artifact.role === "reporting" && item.artifact.findingIds.includes(candidate.id),
          )
        )
          missingWork.push(`reporting for ${candidate.id} is missing`);
        const impact =
          investigation?.role === "investigation" && !("candidateIds" in investigation)
            ? (investigation.impactAssessment ?? null)
            : null;
        const group = events.findLast(
          (event) => event.type === "candidate.grouped" && event.payload.findingId === candidate.id,
        );
        const reproducingTest = decision
          ? yield* Reproducing.fromDecision(store, job, decision)
          : null;
        return {
          candidate,
          decision: decision ?? null,
          potentialImpact: impact
            ? { ...impact, kind: "model estimate" }
            : { severity: "unknown", impact: null, kind: "unavailable" },
          semanticAssessment:
            challenge?.role === "challenge" ? (challenge.semanticAssessment ?? null) : null,
          protectionAssessment: yield* readProtectionAssessment(candidate),
          groupedCandidateIds: group?.payload.duplicateFindingIds ?? [],
          ...(reproducingTest ? { reproducingTest } : {}),
        };
      }),
    );
    // Adapted reviews report recorded coverage facts. A missing ledger is stated as a limitation,
    // never rendered as empty or complete coverage.
    const adapted = job.profile.securityMethod === "adapted";
    const coverageState =
      adapted && Option.isSome(coverageLedger) ? yield* coverageLedger.value.read(job.id) : null;
    const coverage =
      adapted && coverageState
        ? securityCoverageView({
            reviewId: job.id,
            method: job.profile.securityMethod,
            units: coverageState.units,
            closedReason: coverageState.closedReason,
            events,
          })
        : null;
    if (adapted && !coverageState)
      limitations.push(
        "The adapted security method has no recorded coverage ledger; coverage is unreported.",
      );
    const checks: C.JsonObject[] = [];
    for (const observation of managedObservations) {
      const verified = yield* Evidence.verifyObservation(store, job, observation).pipe(
        Effect.result,
      );
      if (verified._tag === "Failure") {
        checks.push({
          observationId: observation.id,
          checkId: observation.request.checkId,
          verified: false,
          limitation: "Stored execution evidence is unavailable or invalid.",
        });
        continue;
      }
      const result = verified.success.result;
      checks.push(
        decodeJsonObject({
          observationId: observation.id,
          checkId: observation.request.checkId,
          taskId: result.taskId,
          snapshotId: result.snapshotId,
          resultArtifactId: observation.resultArtifactId,
          outcome: result.outcome,
          executionCompleteness: result.evidence,
          tests: result.tests,
          limits: result.limits,
          environment: result.environment,
          preparationPlan: result.preparationPlan,
          phases: [result.preparation, result.check].map((phase) =>
            phase
              ? {
                  phase: phase.phase,
                  termination: phase.termination,
                  exitCode: phase.exitCode,
                  stopped: phase.stopped,
                  completion: phase.integrity,
                  stdout: phase.stdout,
                  stderr: phase.stderr,
                  result: phase.result,
                }
              : null,
          ),
        }),
      );
    }
    for (const event of events.filter((event) => event.type === "check.requested"))
      if (!checks.some((check) => check.checkId === event.payload.checkId))
        checks.push({
          checkId: event.payload.checkId ?? null,
          verified: false,
          limitation: "A requested check has no completed observation.",
        });
    const discoveries = completed.flatMap((item) =>
      item.artifact.role === "discovery" ? [item.artifact] : [],
    );
    const reviewedPaths = [...new Set(discoveries.flatMap((artifact) => artifact.reviewedPaths))];
    const unreviewedPaths = [
      ...new Set([
        ...discoveries.flatMap((artifact) => artifact.unreviewedPaths),
        ...snapshot.files.map((file) => file.path).filter((path) => !reviewedPaths.includes(path)),
      ]),
    ];
    const secretPreparation = yield* preparationSection(job);
    const prepared = secretPreparation.summary.state !== "legacy-unprepared";
    const observations = prepared
      ? (yield* preparation.list(job.id)).filter((entry) =>
          secretPreparation.summary.observationIds.includes(entry.id),
        )
      : [];
    const retained = yield* Effect.forEach(observations, (entry) =>
      preparation.get(job.id, entry.id),
    );
    const requirementField = (index: number, field: "id" | "source" | "revision" | "text") =>
      retained.find(
        ({ observation }) =>
          observation.origin.kind === "requirement" &&
          observation.origin.requirementIndex === index &&
          observation.origin.field === field,
      );
    const preparedRequirements = job.input.requirements.map((ref, index) => {
      const id = requirementField(index, "id");
      const source = requirementField(index, "source");
      const revision = requirementField(index, "revision");
      const text = requirementField(index, "text");
      const usable =
        id?.view?.text === ref.id &&
        source?.view?.text === ref.source &&
        revision?.view?.text === ref.revision &&
        text?.view?.text !== null &&
        text?.view?.text !== undefined;
      return {
        id: usable ? ref.id : null,
        source: source?.view?.text ?? null,
        revision: revision?.view?.text ?? null,
        digest: ref.digest,
        expectation: usable ? text.view!.text : null,
        text: usable ? text.view!.text : null,
        scope: usable ? "prepared-view" : "withheld",
        observationIds: [id, source, revision, text].flatMap((entry) =>
          entry ? [entry.observation.id] : [],
        ),
        viewArtifactId: text?.observation.viewArtifactId ?? null,
        viewDigest: text?.observation.viewDigest ?? null,
      };
    });
    const visiblePath = (path: string) =>
      retained.some(({ observation, view }) => {
        const origin = observation.origin;
        return (
          origin.kind === "source" &&
          origin.field === "path" &&
          origin.snapshotId === job.snapshotId &&
          view?.text === path &&
          snapshot.files.some((file) => file.path === path && file.digest === origin.fileDigest)
        );
      });
    const preparedScope = {
      reviewedPaths: reviewedPaths.filter(visiblePath),
      unreviewedPaths: unreviewedPaths.filter(visiblePath),
      exclusions: {
        state: job.input.exclusions.length ? "withheld" : "none",
        count: job.input.exclusions.length,
        references: job.input.exclusions.map((_, exclusionIndex) => ({
          reviewId: job.id,
          exclusionIndex,
        })),
        limitations: job.input.exclusions.length ? ["capture-exclusions-withheld"] : [],
      },
      withheldPathCount: snapshot.files.filter((file) => !visiblePath(file.path)).length,
      observationIds: retained
        .filter(
          ({ observation }) =>
            observation.origin.kind === "source" && observation.origin.field === "path",
        )
        .map(({ observation }) => observation.id),
    };
    // Leads are context for a person to replay. They are never findings and carry no evidence state
    // above "Inconclusive"; null means no deep security attempt or hand-off was recorded for this job.
    const deepHandoffs = handoffsFromEvents(events);
    const deepAttemptStore = yield* Effect.serviceOption(DeepAttempts.DeepSecurityAttemptStore);
    let deepAttempts: ReadonlyArray<DeepAttempts.StoredDeepSecurityAttempt> = [];
    if (Option.isSome(deepAttemptStore)) {
      const read = yield* Effect.result(deepAttemptStore.value.listForReview(job.id));
      if (read._tag === "Success") deepAttempts = read.success;
      else limitations.push("Deep security attempt records could not be read.");
    }
    const deepSecurity =
      deepHandoffs.length === 0 && deepAttempts.length === 0
        ? null
        : {
            statement:
              "Unverified leads from an external agent. They are not findings and are not reproduced.",
            attempts: deepAttempts.map((attempt) => ({
              attemptId: attempt.request.attemptId,
              phase: attempt.status.phase,
              state: C.deepSecurityAttemptState({
                phase: attempt.status.phase,
                capacityReleased: attempt.status.capacityReleased,
                startUncertain: attempt.status.flowRef === null,
                reviewCancelled: job.state === "cancelled",
              }),
              capacityReleased: attempt.status.capacityReleased,
              startedAt: attempt.startedAt,
              scope: {
                targetId: attempt.request.targetId,
                actorIds: attempt.request.scope.actorIds,
                question: attempt.request.scope.question,
              },
            })),
            // Only the recorded authorization question was selected; everything else stays
            // visible as unexamined instead of being implied by a quiet run.
            unexaminedScope: {
              statement:
                "Only the recorded target, actors and question were selected for this attempt. Other endpoints, actors, paths and attack classes were not examined.",
              paths: unreviewedPaths,
              attackClasses: coverage?.unexaminedAttackClasses ?? [],
            },
            handoffs: deepHandoffs.map((handoff) => ({
              attemptId: handoff.attemptId,
              outcome: handoff.outcome,
              evidenceState: handoff.activeState,
              summary:
                handoff.outcome === "leads"
                  ? `${handoff.leads.length} unverified lead(s). Replay is required before any finding.`
                  : "No leads. This is not a clean result.",
              mappedEvidence: {
                observationIds: handoff.observationIds,
                artifactId: handoff.artifactId,
              },
              leads: handoff.leads,
              limitations: handoff.limitations,
            })),
          };
    const output = sanitize(
      {
        version: 1,
        reviewId: job.id,
        state: job.state,
        ...(partialReason ? { partialReason } : {}),
        mode: job.input.mode,
        repositoryId: job.input.repositoryId,
        snapshotId: job.snapshotId,
        baseSnapshotId: job.baseSnapshotId,
        baseCommit: base.headCommit,
        submittedCommit: snapshot.headCommit,
        profile: {
          id: job.profile.id,
          version: job.profile.version,
          automaticTestProtection: job.profile.automaticTestProtection !== false,
        },
        routes: Object.entries(job.profile.routes).map(([role, route]) => ({
          role,
          connectionId: route.connectionId,
          model: route.model,
          ...(route.nativeContract ? { nativeContract: route.nativeContract } : {}),
          fallback: route.fallback
            ? {
                connectionId: route.fallback.connectionId,
                model: route.fallback.model,
                ...(route.fallback.nativeContract
                  ? { nativeContract: route.fallback.nativeContract }
                  : {}),
              }
            : null,
        })),
        actualRoutes: tasks.map((task) => {
          const event = events.find(
            (event) =>
              ["task.completed", "task.limited"].includes(event.type) &&
              event.payload.taskId === task.id,
          );
          const attempt = attempts.findLast((attempt) => attempt.taskId === task.id);
          const native =
            task.route.nativeContract === "native-trusted-host-v1" ? attempt?.native : undefined;
          const provider = attempt?.providerReview;
          return {
            taskId: task.id,
            role: task.role,
            requestedConnectionId: task.route.connectionId,
            requestedModel: task.route.model,
            actualConnectionId: provider
              ? provider.connectionId
              : native
                ? task.route.connectionId
                : (event?.payload.actualConnectionId ?? null),
            actualModel: provider
              ? provider.actualModel
              : native
                ? (native.actualModel ?? "unknown")
                : (event?.payload.actualModel ?? "unknown"),
            usage: provider
              ? {
                  controllableDispatches: provider.dispatchCount,
                  nativeInternalRequests: provider.internalRequests,
                  nativeCost: provider.cost,
                  inputTokens: provider.inputTokens,
                  outputTokens: provider.outputTokens,
                }
              : native
                ? nativeUsage(native, event?.payload.usage)
                : (event?.payload.usage ?? null),
            remoteStop: event?.payload.remoteStop ?? attempt?.remoteStop ?? "unknown",
            native: native ? publicNative(native) : null,
            nativeFacts: provider
              ? "provider review facts recorded"
              : native
                ? "recorded"
                : "original contract / native facts not recorded",
            ...(providerConnections.has(task.route.connectionId)
              ? { providerReview: provider ? publicProviderReview(provider) : null }
              : {}),
          };
        }),
        capabilityAttempts,
        providerAttempts: attempts.flatMap((attempt) => {
          const task = tasks.find((task) => task.id === attempt.taskId);
          if (!task || !providerConnections.has(task.route.connectionId)) return [];
          return [
            {
              taskId: task.id,
              attemptId: attempt.id,
              state: attempt.state,
              connectionId: task.route.connectionId,
              requestedModel: task.route.model,
              providerReview: attempt.providerReview
                ? publicProviderReview(attempt.providerReview)
                : null,
              facts: attempt.providerReview ? "recorded" : "facts not recorded",
            },
          ];
        }),
        nativeAttempts: attempts.flatMap((attempt) => {
          const task = tasks.find((task) => task.id === attempt.taskId);
          if (
            !task ||
            task.route.nativeContract !== "native-trusted-host-v1" ||
            providerConnections.has(task.route.connectionId)
          )
            return [];
          return [
            {
              taskId: task.id,
              attemptId: attempt.id,
              connectionId: task.route.connectionId,
              role: task.role,
              requestedModel: isNativeIdentifier(task.route.model) ? task.route.model : "unknown",
              state: attempt.state,
              remoteStop: attempt.remoteStop,
              native: attempt.native ? publicNative(attempt.native) : null,
              facts: attempt.native ? "recorded" : "facts not recorded",
              lifecycle: events.flatMap((event) => {
                if (
                  event.type !== "native.progress" ||
                  event.payload.attemptId !== attempt.id ||
                  event.payload.taskId !== task.id
                )
                  return [];
                const decoded = decodePublicNative(event.payload.native);
                if (decoded._tag === "None") return [];
                return [
                  {
                    sequence: event.sequence,
                    at: event.at,
                    phase: [
                      "prepared",
                      "spawn-attempted",
                      "initialized",
                      "terminal",
                      "disposed",
                    ].includes(String(event.payload.phase))
                      ? event.payload.phase
                      : "unknown",
                    late: event.payload.late === true,
                    native: publicNative(decoded.value),
                  },
                ];
              }),
            },
          ];
        }),
        executionConfiguration:
          events.find((event) => event.type === "execution.selected")?.payload.identity ?? null,
        requirementBindings: events
          .filter((event) => event.type === "requirement.bound")
          .map((event) => event.payload),
        ...(prepared ? { secretPreparation } : {}),
        requirements: prepared
          ? preparedRequirements
          : job.input.requirements.map((ref) => {
              let expectation = ref.text;
              const binding = events.find(
                (event) =>
                  event.type === "requirement.bound" &&
                  event.payload.requirementId === ref.id &&
                  typeof event.payload.path === "string",
              );
              try {
                if (binding && ref.digest === Result.digest(ref.text)) {
                  const document = Policy.decodeRegisteredDocument(Buffer.from(ref.text));
                  if (document.id === ref.id) expectation = document.expectation;
                }
              } catch {
                /* Manual expectations remain literal submitted text. */
              }
              return {
                id: ref.id,
                source: ref.source,
                revision: ref.revision,
                digest: ref.digest,
                expectation,
                text: ref.text,
              };
            }),
        limits: Store.effectiveLimits(job),
        requestCount: events.filter((event) => event.type === "model.request-reserved").length,
        repairAttempts: events.filter(
          (event) => event.type === "task.dispatch" && event.payload.purpose === "repair",
        ).length,
        scope: prepared
          ? preparedScope
          : { reviewedPaths, unreviewedPaths, exclusions: job.input.exclusions },
        findings,
        deepSecurity,
        ...(coverage ? { securityCoverage: coverage } : {}),
        checks,
        missingWork,
        cancellationReason: job.cancellationReason,
        narrative: completed.flatMap((item) =>
          item.artifact.role === "reporting" ? [item.artifact.narrative] : [],
        ),
        limitations: [
          ...limitations,
          ...events
            .filter((event) => event.type.endsWith(".limited"))
            .map(
              (event) =>
                `${event.type}: ${String(event.payload.code ?? "unavailable")}${event.payload.reason ? ` — ${String(event.payload.reason)}` : ""}`,
            ),
        ],
        safetyCertified: false,
      },
      [snapshot.root, base.root],
    );
    const json = decodeJsonObject(output);
    let content: string;
    if (format === "json") content = JSON.stringify(json, null, 2);
    else {
      // Markdown presents the same sanitized records as JSON; formatting never derives evidence labels.
      const publicProfile = json.profile as C.JsonObject;
      const publicScope = json.scope as C.JsonObject;
      const lines = [
        `# Review ${prose(json.reviewId)}`,
        `State: ${prose(json.state)}. Profile: ${prose(publicProfile.id)} v${prose(publicProfile.version)}.`,
        ...(partialReason ? [C.partialReasonText(partialReason)] : []),
        `Automatic test-protection investigation: ${publicProfile.automaticTestProtection ? "enabled" : "disabled"}.`,
        `No review result certifies repository safety. This report does not certify repository safety.`,
        `Reviewed paths: ${(publicScope.reviewedPaths as string[]).length}; unreviewed paths: ${(publicScope.unreviewedPaths as string[]).length}.`,
        "",
        "## Scope",
      ];
      const writeRecord = (label: string, value: unknown) => {
        lines.push(
          `${label}:`,
          ...literalBlock(JSON.stringify(value, null, 2) ?? "null", "json"),
          "",
        );
      };
      writeRecord("Repository and snapshot identity", {
        repositoryId: json.repositoryId,
        snapshotId: json.snapshotId,
        baseSnapshotId: json.baseSnapshotId,
        baseCommit: json.baseCommit,
        submittedCommit: json.submittedCommit,
        mode: json.mode,
      });
      writeRecord(
        prepared
          ? "Recorded reviewed scope and withheld capture exclusions"
          : "Exact reviewed scope and exclusions",
        publicScope,
      );
      if (json.secretPreparation) {
        // An unavailable selection still retains its producing trust boundary.
        const preparationHeading =
          secretPreparation.summary.mode === "trusted-static-host-v1"
            ? "## Static secret preparation · trusted host"
            : "## Recorded secret preparation · managed container";
        lines.push(
          preparationHeading,
          "Rule matches masked; some material withheld. Detection can miss secrets.",
        );
        writeRecord("Versioned preparation scope and producing identity", json.secretPreparation);
      }
      lines.push("## Requirements");
      const publicRequirements = json.requirements as C.JsonObject[];
      const bindings = json.requirementBindings as C.JsonObject[];
      if (publicRequirements.length === 0) lines.push("None recorded.", "");
      for (const [requirementIndex, requirement] of publicRequirements.entries()) {
        const binding = bindings.find((item) => item.requirementId === requirement.id);
        if (prepared) {
          lines.push(`### Prepared requirement ${requirementIndex + 1}`);
          writeRecord("Prepared requirement identity and scope", {
            id: requirement.id,
            source: requirement.source,
            revision: requirement.revision,
            originalDigest: requirement.digest,
            scope: requirement.scope,
            observationIds: requirement.observationIds,
            viewArtifactId: requirement.viewArtifactId,
            viewDigest: requirement.viewDigest,
          });
          if (requirement.scope === "prepared-view" && typeof requirement.text === "string")
            writeRecord(
              "Prepared requirement text (masked view; original submitted text retained privately)",
              requirement.text,
            );
          else
            lines.push(
              "Requirement text withheld or unavailable; this does not establish a fulfilled or reproduced requirement.",
              "",
            );
          if (binding) writeRecord("Recorded publication binding and history limits", binding);
          else lines.push("No verified historical publication binding is recorded.", "");
          continue;
        }
        const form =
          binding && requirement.expectation !== requirement.text
            ? "registered parsed expectation"
            : "literal submitted expectation";
        lines.push(
          `### ${prose(requirement.id)}`,
          `Expectation (${form}): ${prose(requirement.expectation)}`,
          `Source: ${prose(requirement.source)}. Revision: ${prose(requirement.revision)}. Digest: ${prose(requirement.digest)}.`,
        );
        writeRecord("Complete submitted text", requirement.text);
        if (binding) writeRecord("Recorded publication binding and history limits", binding);
        else lines.push("No verified historical publication binding is recorded.", "");
      }
      lines.push(
        "## Attempt capability history",
        "Capture time records planning, not a completed request or live support check.",
        "",
      );
      for (const attempt of json.capabilityAttempts as C.JsonObject[]) {
        lines.push(
          `${prose(attempt.role)}: attempt ${prose(attempt.attemptId)}; state ${prose(attempt.state)}; ${prose(attempt.evidence)}.`,
          "",
        );
        writeRecord("Original attempt capability snapshot", attempt);
      }
      lines.push("## Findings");
      const publicFindings = json.findings as C.JsonObject[];
      if (publicFindings.length === 0)
        lines.push(
          "No findings were recorded. This does not establish that the repository is safe.",
        );
      for (const finding of publicFindings) {
        const candidate = finding.candidate as C.JsonObject;
        const decision = finding.decision as C.JsonObject | null;
        const impact = finding.potentialImpact as C.JsonObject;
        const narrowedClaim =
          decision && isJsonObject(decision.narrowedClaim) ? decision.narrowedClaim : null;
        const claim =
          narrowedClaim && typeof narrowedClaim.text === "string"
            ? narrowedClaim.text
            : candidate.claim;
        lines.push(
          `### ${prose(claim)}`,
          ...(narrowedClaim
            ? [`Original claim (narrowed to the cited executed checks): ${prose(candidate.claim)}.`]
            : []),
          `${prose(candidate.path)}:${prose(candidate.line)}`,
          `Evidence: ${prose(decision?.evidenceState ?? "Inconclusive")}.`,
          `Estimated potential impact: ${prose(impact.severity)}${impact.impact ? ` — ${prose(impact.impact)}` : " (assessment unavailable)"}.`,
          `Conditions: ${prose(candidate.conditions)}. Expected: ${prose(candidate.expected)}.`,
          ...(Array.isArray(decision?.limitations) ? decision.limitations.map(prose) : []),
          "",
        );
        const reproducing = finding.reproducingTest as C.JsonObject | undefined;
        if (reproducing) {
          lines.push(
            "#### Test the reviewer ran — fails on this change, passes before it",
            `Test path: ${prose(reproducing.testPath ?? "not recorded")}.`,
          );
          const runtime = reproducing.runtime as C.JsonObject | null;
          if (runtime) {
            const command = runtime.command as string[] | null;
            lines.push(
              `Command: ${command ? command.map(prose).join(" ") : "not recorded"}.`,
              `Runtime: Node ${prose(runtime.nodeVersion ?? "not recorded")}, Vitest ${prose(runtime.vitestVersion ?? "not recorded")}, image ${prose(runtime.imageId ?? "not recorded")}, ${prose(runtime.architecture ?? "not recorded")}.`,
            );
          } else lines.push("Command and runtime: not recorded.");
          const writeOutcome = (label: string, value: C.JsonObject | null) => {
            if (!value) {
              lines.push(`${label}: not recorded.`);
              return;
            }
            lines.push(
              `${label}: ${prose(value.status)}${value.exitCode === null ? "" : ` (exit code ${prose(value.exitCode)})`}. Case: ${prose(value.testName)}. Observation: ${prose(value.observationId)}.`,
            );
            for (const failure of (value.failureMessages as string[] | undefined) ?? [])
              lines.push(`Assertion: ${prose(failure)}`);
          };
          writeOutcome(
            "Outcome on this change",
            (reproducing.onChange as C.JsonObject | null) ?? null,
          );
          writeOutcome(
            "Outcome on the base snapshot",
            (reproducing.onBase as C.JsonObject | null) ?? null,
          );
          for (const reason of (reproducing.missing as string[] | undefined) ?? [])
            lines.push(`Not recorded: ${prose(reason)}`);
          if (typeof reproducing.testSource === "string")
            lines.push(
              "Recorded test source (secrets masked):",
              ...literalBlock(reproducing.testSource, "text"),
            );
          else lines.push("Recorded test source: withheld or unavailable.");
          lines.push("");
        }
        writeRecord("Recorded finding and evidence references", finding);
        const protection = finding.protectionAssessment as C.JsonObject | null;
        if (protection) {
          lines.push("Specialist protection assessment (separate from the finding evidence state)");
          if (protection.status === "recorded") {
            const recorded = protection.assessment as C.JsonObject;
            lines.push(
              `Recorded kind: ${prose(recorded.kind)}. Scenario: ${prose(recorded.scenario)}.`,
              "This recorded assessment does not change the finding evidence state; execution evidence is listed separately under recorded checks.",
            );
          } else lines.push(prose(protection.limitation));
          writeRecord("Recorded specialist protection assessment and references", protection);
        }
        const assessment = finding.semanticAssessment as C.JsonObject | null;
        const controls = assessment?.controls as C.JsonObject | undefined;
        if (assessment) {
          lines.push(
            `Model interpretation (fallible judgment): ${prose(assessment.interpretation)}. ${prose(assessment.explanation)}`,
          );
          for (const check of assessment.checks as C.JsonObject[]) {
            lines.push(
              `Claim check: ${prose(check.file)} :: ${prose(check.name)}. Observation: ${prose(check.observationId)}. Result: ${prose(check.resultArtifactId)}.`,
              `assertion locator: ${prose(check.assertion)}. Inputs: ${prose(check.inputs)}. Setup: ${prose(check.setup)}.`,
            );
          }
        }
        if (controls) {
          for (const kind of ["positive", "negative"]) {
            const control = controls[kind] as C.JsonObject;
            lines.push(
              `Control meaning (model judgment), ${kind}: ${prose(control.name)}. Expected: ${prose(control.expected)}. Inputs: ${prose(control.inputs)}. Setup: ${prose(control.setup)}.`,
              `Control locator: ${prose(control.file)} :: ${prose(control.name)}. Observation: ${prose(control.observationId)}. Result: ${prose(control.resultArtifactId)}. assertion locator: ${prose(control.assertion)}.`,
              `Expectation source artifacts: ${(control.expectationSourceArtifactIds as string[]).map(prose).join(", ")}.`,
            );
          }
          lines.push("");
        }
      }
      const coverageReport = json.securityCoverage as C.JsonObject | undefined;
      if (coverageReport) {
        lines.push(
          "## Security coverage",
          prose(coverageReport.methodStatement),
          prose(coverageReport.investigatedStatement),
          `Unexamined attack classes: ${(coverageReport.unexaminedAttackClasses as string[])
            .map(prose)
            .join(", ")}.`,
          ...(coverageReport.closedReason
            ? [`Coverage closed: ${prose(coverageReport.closedReason)}.`]
            : []),
          "",
        );
        for (const unit of coverageReport.units as C.JsonObject[]) {
          lines.push(
            `### ${prose(unit.surface)} · ${prose(unit.boundary)} · ${prose(unit.attackClass)}`,
            `Disposition: ${prose(unit.disposition)}. Subsystem: ${prose(unit.subsystem)}.`,
            `Blockers: ${(unit.blockers as string[]).map(prose).join(", ") || "None recorded."}`,
            `Remaining work: ${(unit.remainingWork as string[]).map(prose).join(", ") || "None recorded."}`,
            "",
          );
        }
      }
      const deepReport = json.deepSecurity as C.JsonObject | null;
      if (deepReport) {
        lines.push("## Deep security leads (unverified)", prose(deepReport.statement), "");
        const deepAttempts = deepReport.attempts as C.JsonObject[];
        if (deepAttempts.length > 0) {
          lines.push("### Attempts");
          for (const attempt of deepAttempts) {
            lines.push(
              `Attempt ${prose(attempt.attemptId)}: ${prose(attempt.state)}; phase ${prose(attempt.phase)}; capacity released: ${prose(attempt.capacityReleased)}.`,
              "",
            );
            writeRecord("Recorded attempt scope", attempt.scope);
          }
        }
        const unexamined = deepReport.unexaminedScope as C.JsonObject;
        lines.push(
          "### Unexamined scope",
          prose(unexamined.statement),
          `Unreviewed paths: ${(unexamined.paths as string[]).map(prose).join(", ") || "None recorded."}`,
          `Unexamined attack classes: ${(unexamined.attackClasses as string[]).map(prose).join(", ") || "None recorded."}`,
          "",
          "### Unverified leads",
        );
        if ((deepReport.handoffs as C.JsonObject[]).length === 0)
          lines.push("No unverified leads were recorded. This is not a clean result.", "");
        for (const handoff of deepReport.handoffs as C.JsonObject[]) {
          const evidence = handoff.mappedEvidence as C.JsonObject;
          lines.push(
            `#### Attempt ${prose(handoff.attemptId)}`,
            `Evidence state: ${prose(handoff.evidenceState)}. ${prose(handoff.summary)}`,
            `Mapped evidence: observations ${(evidence.observationIds as string[]).map(prose).join(", ") || "none recorded"}; artifact ${prose(evidence.artifactId)}.`,
            `Limitations: ${(handoff.limitations as string[]).map(prose).join(", ") || "none recorded"}.`,
            "",
          );
          if ((handoff.leads as C.JsonObject[]).length === 0)
            lines.push("No unverified leads were recorded. This is not a clean result.", "");
          for (const lead of handoff.leads as C.JsonObject[])
            writeRecord("Unverified lead (agent-authored text, not a finding)", lead);
        }
      }
      lines.push("## Checks");
      for (const check of json.checks as C.JsonObject[]) {
        writeRecord("Recorded check", check);
        lines.push(
          `### ${prose(check.checkId)}`,
          `Outcome: ${prose(check.outcome ?? "unavailable")}; execution completeness: ${prose(check.executionCompleteness ?? "inconclusive")}.`,
          `Observation: ${prose(check.observationId ?? "unavailable")}. Result: ${prose(check.resultArtifactId ?? "unavailable")}. Snapshot: ${prose(check.snapshotId ?? "unavailable")}.`,
        );
        if (check.limitation) lines.push(prose(check.limitation));
        const details = check.tests as C.JsonObject | undefined;
        if (details) {
          lines.push(
            `Reported cases: ${prose(details.executed)} executed, ${prose(details.passed)} passed, ${prose(details.failed)} failed. Empty selection: ${prose(details.emptySelection)}.`,
          );
          for (const test of details.tests as C.JsonObject[]) {
            lines.push(`- ${prose(test.file)} :: ${prose(test.name)}: ${prose(test.status)}`);
            for (const failure of test.failureMessages as string[])
              lines.push(`  Failure: ${prose(failure)}`);
          }
          for (const error of details.setupErrors as string[])
            lines.push(`Setup error: ${prose(error)}`);
          for (const error of details.runtimeErrors as string[])
            lines.push(`Runtime error: ${prose(error)}`);
        }
        for (const limit of (check.limits as string[] | undefined) ?? [])
          lines.push(`Execution limit: ${prose(limit)}`);
        writeRecord("Actual environment (Node/Vitest and guard)", check.environment ?? null);
        writeRecord("Recorded preparation plan", check.preparationPlan ?? null);
        for (const phase of (check.phases as (C.JsonObject | null)[] | undefined) ?? []) {
          if (!phase) continue;
          lines.push(
            `Phase ${prose(phase.phase)}: ${prose(phase.termination)}, exit code: ${prose(phase.exitCode)}, stopped: ${prose(phase.stopped)}.`,
          );
          writeRecord("Completion and exclusion facts", phase.completion);
          for (const name of ["stdout", "stderr", "result"] as const) {
            const stream = phase[name] as C.JsonObject | null;
            if (stream)
              lines.push(
                `${name}: ${prose(stream.bytes)} bytes, truncated: ${prose(stream.truncated)}.`,
                ...literalBlock(String(stream.text), "text"),
              );
          }
        }
        lines.push("");
      }
      writeRecord("Reporting narrative", json.narrative);
      writeRecord("Cancellation reason", json.cancellationReason);
      writeRecord("Requested routes including fallback", json.routes);
      writeRecord("Actual producing routes and original stop facts", json.actualRoutes);
      if ((json.nativeAttempts as C.JsonObject[]).length) {
        lines.push(
          "Trusted host v1: host and administrator settings trusted; internal requests, cost, remote and detached-process stop unknown.",
        );
        writeRecord(
          "Recorded native attempts and later lifecycle facts (later disposal does not change the original outcome)",
          json.nativeAttempts,
        );
      }
      if ((json.providerAttempts as C.JsonObject[]).length) {
        lines.push(
          "## T3 provider attempts",
          "The provider reports token counts. Internal request counts and cost are unknown. The app records closure of its owned session and tools. Remote work and detached processes may continue.",
          "Scanner leads require investigation and validated evidence before they can support a finding.",
        );
        for (const attempt of json.providerAttempts as C.JsonObject[]) {
          const facts = attempt.providerReview as C.JsonObject | null;
          lines.push(
            `Task ${prose(attempt.taskId)}, attempt ${prose(attempt.attemptId)}: ${prose(attempt.state)}; connection ${prose(attempt.connectionId)}; requested model ${prose(attempt.requestedModel)}.`,
          );
          if (facts)
            lines.push(
              `Instance ${prose(facts.providerInstanceId)}, driver ${prose(facts.driver)}, observed model ${prose(facts.actualModel)}, runtime ${prose(facts.observedRuntimeVersion ?? "unknown")}.`,
              `Review configuration ${prose(facts.reviewProfileId)}; bridge ${prose(facts.bridgeVersion)}.`,
              `Native dispatches: ${prose(facts.dispatchCount)}. Reported input tokens: ${prose(facts.inputTokens ?? "unknown")}; reported output tokens: ${prose(facts.outputTokens ?? "unknown")}. Internal requests: ${prose(facts.internalRequests)}; cost: ${prose(facts.cost)}.`,
              `Owned session: ${prose(facts.ownedSession)}; pending owned work: ${prose(facts.pendingOwnedWork)}; tool admission: ${prose(facts.toolAdmission)}; tools: ${prose(facts.toolsDrained)}. Remote stop: ${prose(facts.remoteStop)}; detached descendants: ${prose(facts.descendants)}.`,
            );
          else
            lines.push(
              "T3 provider facts were not recorded. Dispatches, reported tokens, internal requests, cost and closure remain unknown.",
            );
        }
      }
      lines.push(
        "## Routes and configuration",
        ...(json.routes as C.JsonObject[]).map(
          (route) =>
            `- ${prose(route.role)}: ${prose(route.connectionId)}, requested model ${prose(route.model)}.`,
        ),
        ...(json.actualRoutes as C.JsonObject[]).map(
          (route) =>
            `- ${prose(route.role)} task ${prose(route.taskId)}: observed model ${prose(route.actualModel)}, connection ${prose(route.actualConnectionId ?? "unknown")}, stop ${prose(route.remoteStop)}.\nUsage for task ${prose(route.taskId)}: ${prose(JSON.stringify(route.usage ?? null))}`,
        ),
        `Execution configuration: ${prose(json.executionConfiguration ?? "unavailable")}.`,
        `Engine-controllable dispatch reservations: ${prose(json.requestCount)}; repairs: ${prose(json.repairAttempts)}.`,
        "",
        "## Missing work",
        ...((json.missingWork as string[]).length
          ? (json.missingWork as string[]).map((item) => `- ${prose(item)}`)
          : ["None recorded."]),
        "",
        "## Effective limits",
        `Job time limit: ${prose((json.limits as C.JsonObject).jobMs)} ms; task time limit: ${prose((json.limits as C.JsonObject).taskMs)} ms.`,
        `Check time limit: ${prose((json.limits as C.JsonObject).checkMs)} ms; preparation time limit: ${prose((json.limits as C.JsonObject).preparationMs)} ms.`,
        `Model request limit: ${prose((json.limits as C.JsonObject).modelRequests)}; candidate intervention limit: ${prose((json.limits as C.JsonObject).interventionsPerCandidate)}.`,
        "",
        "## Limitations",
        ...(json.limitations as string[]).map((limit) => `- ${prose(limit)}`),
      );
      content = sanitize(lines.join("\n"), [snapshot.root, base.root]) as string;
    }
    return {
      format,
      mediaType: format === "json" ? "application/json" : "text/markdown",
      filename: `review-${job.id.replace(/[^A-Za-z0-9_.-]/g, "_")}.${format === "json" ? "json" : "md"}`,
      content,
    };
  });
  const renderPreparedView = Effect.fn("ReportRenderer.renderPreparedView")(function* (
    requested: C.ReviewJob,
    format: "json" | "markdown",
  ) {
    if (format !== "json" && format !== "markdown")
      return yield* error("INVALID_FORMAT", "The requested report format is unsupported.");
    const unavailable = () =>
      error("REPORT_UNAVAILABLE", "The original producing report is unavailable.");
    const job = yield* store.get(requested.id);
    if (!job || Result.canonicalJson(job) !== Result.canonicalJson(requested))
      return yield* unavailable();
    const sourceId = C.ArtifactId.make(`review-report-${job.id}`);
    const source = yield* store.getArtifact(sourceId);
    if (
      !source ||
      source.id !== sourceId ||
      source.reviewId !== job.id ||
      source.snapshotId !== job.snapshotId ||
      source.kind !== "review-report" ||
      source.content.format !== "json" ||
      typeof source.content.content !== "string" ||
      Object.keys(source.content).length !== 2 ||
      source.digest !== Result.digest(Result.canonicalJson(source.content))
    )
      return yield* unavailable();
    const decoded = yield* Effect.try({
      try: () => JSON.parse(source.content.content as string) as unknown,
      catch: unavailable,
    });
    if (
      !isJsonObject(decoded) ||
      decoded.reviewId !== job.id ||
      decoded.snapshotId !== job.snapshotId ||
      decoded.baseSnapshotId !== job.baseSnapshotId ||
      decoded.repositoryId !== job.input.repositoryId ||
      decoded.mode !== job.input.mode ||
      !isJsonObject(decoded.profile) ||
      decoded.profile.id !== job.profile.id ||
      decoded.profile.version !== job.profile.version ||
      decoded.version !== 1
    )
      return yield* unavailable();
    const viewId = `prepared-export-${NodeCrypto.randomUUID()}`;
    const envelope = {
      schemaVersion: 2,
      viewId,
      sourceReportArtifactId: source.id,
      sourceReportDigest: source.digest,
      secretPreparation: yield* preparationSection(job),
      report: decoded,
    };
    const viewDigest = Result.digest(Result.canonicalJson(envelope));
    const output = { ...envelope, viewDigest };
    return {
      format,
      mediaType: format === "json" ? "application/json" : "text/markdown",
      filename: `review-${job.id.replace(/[^A-Za-z0-9_.-]/g, "_")}-${viewId}.${format === "json" ? "json" : "md"}`,
      content:
        format === "json"
          ? JSON.stringify(output, null, 2)
          : [
              "# Separately identified prepared report view",
              ...literalBlock(JSON.stringify(output, null, 2), "json"),
            ].join("\n"),
    };
  });
  return ReportRenderer.of({ render, renderPreparedView });
});
export const layer = Layer.effect(ReportRenderer, make);
