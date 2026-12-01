import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import * as C from "@t3tools/contracts";
import * as Targets from "./security/TargetService.ts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Store from "./ReviewStore.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Source from "./SourceAccess.ts";
import * as Policy from "./EvidencePolicy.ts";
import * as Reproducing from "./ReproducingEvidence.ts";
import * as Reports from "./ReportRenderer.ts";
import { derivePartialReason } from "./PartialReason.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Worker from "./worker/ManagedWorker.ts";
import * as Result from "./worker/VitestResult.ts";
import * as Input from "./input/ModelInput.ts";
import * as PreparationStore from "./input/SecretPreparationStore.ts";
import * as Preparation from "./input/SecretPreparation.ts";
import * as ProductionVariant from "./specialist/ProductionVariant.ts";
import * as ProtectionInvestigator from "./specialist/ProtectionInvestigator.ts";
import * as RequirementChallenge from "./specialist/RequirementChallenge.ts";
import * as TestIntervention from "./specialist/TestIntervention.ts";
import * as SecurityInvestigationService from "./security/SecurityInvestigation.ts";
import * as CoverageLedgerService from "./security/CoverageLedger.ts";
import * as CoverageReuseService from "./security/CoverageReuse.ts";
import * as EvidenceReferences from "./security/EvidenceReferences.ts";
import type { InputChildSink } from "./input/ScannerProcess.ts";

export class Profiles extends Context.Service<
  Profiles,
  {
    readonly resolve: (
      id: C.ProfileId,
      version: number,
    ) => Effect.Effect<C.ReviewProfile, C.ReviewError>;
  }
>()("t3/review/Profiles") {}
/** Construct the selected runner under the supplied durable budget; do not provide a second counter. */
export class RunnerDispatch extends Context.Service<
  RunnerDispatch,
  {
    readonly run: (
      task: C.RoleTask,
      tools: Runner.ReviewToolPorts,
      signal: AbortSignal,
      input: Input.ModelInput["Service"],
      owned?: Runner.OwnedResourceSink,
    ) => Effect.Effect<C.RunnerResult, C.ReviewError, Runner.RequestBudget>;
  }
>()("t3/review/RunnerDispatch") {}
/** Every new attempt captures its original capability history before dispatch authority exists. */
export class CapabilityBindings extends Context.Service<
  CapabilityBindings,
  {
    readonly bind: (task: C.RoleTask, attemptId: string) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/CapabilityBindings") {}
export interface FrozenExecution {
  readonly identity: string;
  readonly worker: Worker.ManagedWorker["Service"];
  readonly secretPreparation: Preparation.SecretPreparation["Service"];
  /**
   * Present only when this execution has a container runtime.
   * Uses that runtime's capacity. Omitted means diagnostics are not configured.
   */
  readonly diagnose?: (
    signal: AbortSignal,
    limits: C.ReviewLimits,
  ) => Effect.Effect<{ readonly partial: boolean }, C.ReviewError>;
}
/** Engine-held M4.1 plan state. It never becomes a model-selected value. */
interface SecurityPlanState {
  readonly contextId: C.ArtifactId;
  readonly coverageId: C.ArtifactId;
  readonly guidanceId: C.ArtifactId | null;
  readonly reserved: C.ReviewLimits;
  readonly unitCount: number;
  readonly reporting: { readonly cutoff: number; readonly jobDeadline: number };
}

/** Selection must freeze settings/runtime and resolve an original saved identity on recovery. */
export class ExecutionSelection extends Context.Service<
  ExecutionSelection,
  {
    readonly select: (
      job: C.ReviewJob,
      recordedIdentity: string | null,
    ) => Effect.Effect<FrozenExecution, C.ReviewError>;
  }
>()("t3/review/ExecutionSelection") {}
export class AutomatedReviewService extends Context.Service<
  AutomatedReviewService,
  {
    readonly create: (
      input: C.CreateReviewInput,
      principal: C.ReviewPrincipal,
      idempotencyKey: string,
    ) => Effect.Effect<C.ReviewJob, C.ReviewError>;
    readonly inspect: (
      id: C.ReviewId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<C.ReviewJob, C.ReviewError>;
    readonly list: (
      principal: C.ReviewPrincipal,
      cursor: string | null,
      limit: number,
    ) => Effect.Effect<C.ReviewPageResult, C.ReviewError>;
    readonly secretPreparation: (
      id: C.ReviewId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<C.SecretPreparationSummaryV1, C.ReviewError>;
    readonly findings: (
      id: C.ReviewId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<ReadonlyArray<C.ReviewFinding>, C.ReviewError>;
    /** A finite ordered replay. Transports resume using the last recorded sequence. */
    readonly events: (
      id: C.ReviewId,
      principal: C.ReviewPrincipal,
      afterSequence: number,
    ) => Stream.Stream<C.ReviewEvent, C.ReviewError>;
    readonly evidence: (
      id: C.ReviewId,
      artifactId: C.ArtifactId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<C.PublicReviewArtifact, C.ReviewError>;
    readonly prepareRequirements: (
      input: C.ReviewPreparationInput,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<C.PreparedReviewRequirements, C.ReviewError>;
    readonly cancel: (
      id: C.ReviewId,
      principal: C.ReviewPrincipal,
      reason: string,
    ) => Effect.Effect<C.ReviewJob, C.ReviewError>;
    readonly export: (
      id: C.ReviewId,
      principal: C.ReviewPrincipal,
      format: "json" | "markdown",
      projection?: "original" | "prepared-view-v1",
    ) => Effect.Effect<Reports.ExportArtifact, C.ReviewError>;
    /** Backend lifecycle/testing ports. Transport callers do not control paid dispatch. */
    readonly drain: () => Effect.Effect<void, C.ReviewError>;
    readonly dispatchPending: () => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/AutomatedReviewService") {}
const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const strict = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(() => error("INVALID_INPUT", "The review input is invalid.")),
  );
const isTargetProfileId = Schema.is(C.TargetProfileId);
const id = Schema.decodeUnknownSync(C.ReviewId);
const artifactId = Schema.decodeUnknownSync(C.ArtifactId);
const taskId = Schema.decodeUnknownSync(C.TaskId);
const CheckContent = Schema.Struct({
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65536)),
});
const decodeCheckContent = Schema.decodeUnknownEffect(CheckContent, { onExcessProperty: "error" });
const decodeManagedTestVariant = Schema.decodeUnknownEffect(C.ManagedTestVariant, {
  onExcessProperty: "error",
});
const decodeProductionVariant = Schema.decodeUnknownEffect(C.ProductionVariant, {
  onExcessProperty: "error",
});
const decodeCheckRequest = Schema.decodeUnknownEffect(C.CheckRequest, {
  onExcessProperty: "error",
});
const decodeReportedTests = Schema.decodeUnknownEffect(Result.TestDetails, {
  onExcessProperty: "error",
});
/** Public reads retain recorded facts, while removing backend-only metadata and known secrets. */
const publicValue = (value: unknown, roots: ReadonlyArray<string>): unknown => {
  if (typeof value === "string")
    return roots
      .reduce((text, root) => (root ? text.replaceAll(root, "[snapshot]") : text), value)
      .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+[^\s"']+)/g, "[redacted]");
  if (Array.isArray(value)) return value.map((item) => publicValue(item, roots));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key]) =>
            !/^(?:root|home|executable|dockerPath|dockerHost|handle|authorization|password|secret|apiKey|(?:private)?(?:access|bearer|transport|mcp)?Token|hiddenReasoning|reasoning)$/i.test(
              key,
            ),
        )
        .map(([key, item]) => [key, publicValue(item, roots)]),
    );
  return value;
};
const makeRequestBudget = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  return Runner.RequestBudget.of({
    reserve: (task, kind) => store.reserveRequest(task, kind).pipe(Effect.asVoid),
  });
});
/** Reusable accounting depends only on the durable store, including tool rounds and repairs. */
export const requestBudgetLayer = Layer.effect(Runner.RequestBudget, makeRequestBudget);
const authorize = (
  principal: C.ReviewPrincipal,
  repositoryId: string,
  scope: "create" | "read" | "cancel" | "evidence",
) =>
  principal.id.trim() &&
  principal.repositories.includes(repositoryId) &&
  principal.scopes.includes(scope)
    ? Effect.void
    : Effect.fail(
        error("FORBIDDEN", "The principal is not authorized for this repository and operation."),
      );
/**
 * How many candidate investigation/challenge chains may be in flight at once. Each chain stays
 * sequential; only separate candidates overlap. The durable store still enforces every aggregate
 * request, time, reserve and intervention limit, so this changes dispatch overlap alone.
 */
// Sequential: overlapping chains hit SQLite "database is locked" in a live run (19 Nov); revisit after the demo.
export const MAX_CONCURRENT_CANDIDATE_CHAINS = 1;
const candidateGroups = (candidates: ReadonlyArray<C.Candidate>) => {
  const groups = new Map<string, C.Candidate[]>();
  for (const candidate of candidates) {
    const key = Result.canonicalJson({
      type: candidate.type,
      claim: candidate.claim,
      conditions: candidate.conditions,
      expected: candidate.expected,
      path: candidate.path,
      line: candidate.line,
      requirementIds: [...candidate.requirementIds].sort(),
    });
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  // UUID/store order must not decide which source locations receive the bounded review budget.
  // Preserve duplicate membership and representatives. Visit each source location before
  // returning to additional distinct claims there, so one crowded location cannot consume
  // the budget before another location receives any investigation or challenge work.
  const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
  const sorted = [...groups.entries()]
    .sort(([leftKey, left], [rightKey, right]) => {
      const first = left[0]!;
      const second = right[0]!;
      return (
        compareText(first.path, second.path) ||
        first.line - second.line ||
        compareText(leftKey, rightKey)
      );
    })
    .map(([, group]) => group);
  const locations = new Map<string, C.Candidate[][]>();
  for (const group of sorted) {
    const candidate = group[0]!;
    const location = Result.canonicalJson({ path: candidate.path, line: candidate.line });
    const queue = locations.get(location) ?? [];
    queue.push(group);
    locations.set(location, queue);
  }
  const scheduled: C.Candidate[][] = [];
  for (let round = 0; scheduled.length < sorted.length; round++) {
    for (const queue of locations.values()) {
      const group = queue[round];
      if (group) scheduled.push(group);
    }
  }
  return scheduled;
};
const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const preparationStore = yield* PreparationStore.SecretPreparationStore;
  const configuration = yield* Effect.serviceOption(Configuration.ReviewConfigurationStore);
  const snapshots = yield* Snapshots.SnapshotService;
  const profiles = yield* Profiles;
  const targetRegistry = yield* Effect.serviceOption(Targets.TargetRegistry);
  const source = yield* Source.SourceAccess;
  const registeredSources = yield* Policy.RegisteredRequirementSources;
  const dispatch = yield* RunnerDispatch;
  const capabilityBindings = yield* CapabilityBindings;
  const execution = yield* ExecutionSelection;
  const evidence = yield* Policy.EvidencePolicy;
  const renderer = yield* Reports.ReportRenderer;
  // Specialist wiring is optional so reviews without protection candidates keep the original flow.
  const protectionInvestigator = yield* Effect.serviceOption(
    ProtectionInvestigator.ProtectionInvestigator,
  );
  const suppliedProtectionWorker = yield* Effect.serviceOption(
    ProtectionInvestigator.ProtectionWorker,
  );
  const suppliedRecordedEdits = yield* Effect.serviceOption(
    ProtectionInvestigator.RecordedTestEdits,
  );
  // M4.1 wiring is optional at this bound: current profiles never touch either service, while an
  // adapted profile without a planner is recorded as limited instead of silently changing method.
  const securityInvestigation = yield* Effect.serviceOption(
    SecurityInvestigationService.SecurityInvestigation,
  );
  const coverageLedger = yield* Effect.serviceOption(CoverageLedgerService.CoverageLedger);
  const coverageReuse = yield* Effect.serviceOption(CoverageReuseService.CoverageReuse);
  const rootsFor = (job: C.ReviewJob) =>
    Effect.all([store.getSnapshot(job.snapshotId), store.getSnapshot(job.baseSnapshotId)]).pipe(
      Effect.map((values) => values.flatMap((value) => (value ? [value.root] : []))),
    );
  const publicJob = (job: C.ReviewJob) =>
    Effect.gen(function* () {
      const roots = yield* rootsFor(job);
      const partialReason =
        job.state === "partial"
          ? derivePartialReason(job.state, yield* store.events(job.id))
          : undefined;
      return yield* strict(
        C.ReviewJob,
        publicValue(partialReason ? { ...job, partialReason } : job, roots),
      );
    });
  const budget = yield* Runner.RequestBudget.pipe(
    Effect.provide(requestBudgetLayer),
    Effect.provideService(Store.ReviewStore, store),
  );
  const scope = yield* Effect.scope;
  const scheduler = yield* Semaphore.make(1);
  const waiting = new Map<C.ReviewId, { job: C.ReviewJob; execution: FrozenExecution }>();
  const active = new Map<
    C.ReviewId,
    {
      job: C.ReviewJob;
      controller: AbortController;
      /** Tasks in this review that may still accept retained input or owned resources. */
      currentTasks: Set<C.TaskId>;
      pendingOwned: Set<C.TaskId>;
      pipelineFinished: boolean;
      nativeSettlementFailed: boolean;
      inputStopUnknown: boolean;
      execution: FrozenExecution;
      security?: SecurityPlanState;
    }
  >();
  let idle = yield* Deferred.make<void, C.ReviewError>();
  yield* Deferred.succeed(idle, undefined);
  const record = (job: C.ReviewJob, type: string, payload: C.JsonObject, intentId?: string) =>
    store.appendNext(job.id, {
      type,
      payload,
      handler: "information",
      at: new Date().toISOString(),
      ...(intentId === undefined ? {} : { intentId }),
    });
  const remaining = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    task?: C.RoleTask,
    needsModelRequest = true,
    at = Date.now(),
  ) {
    const events = yield* store.events(job.id);
    const limits = Store.effectiveLimits(job);
    const accepted = events.find((event) => event.type === "review.accepted");
    const jobMs = limits.jobMs - Math.max(0, at - Date.parse(accepted?.at ?? ""));
    const started = task
      ? events.find((event) => event.type === "task.dispatch" && event.payload.taskId === task.id)
      : null;
    const taskMs = started ? Store.taskDeadline(task!, started, limits.taskMs) - at : limits.taskMs;
    const requests = events.filter((event) => event.type === "model.request-reserved").length;
    if (!Number.isFinite(jobMs) || !Number.isFinite(taskMs) || jobMs <= 0 || taskMs <= 0)
      return yield* error("TIME_LIMIT", "The review or task time limit is exhausted.");
    if (needsModelRequest && requests >= limits.modelRequests)
      return yield* error("REQUEST_LIMIT", "The review model request limit is exhausted.");
    return {
      ...limits,
      jobMs: Math.max(1, jobMs),
      taskMs: Math.max(1, Math.min(jobMs, taskMs, 420000)),
      modelRequests: Math.max(1, limits.modelRequests - requests),
    };
  });
  /**
   * A shorter round is not worth starting: it cannot finish a check and its interpretation.
   * Short budgets (automatic feedback, 90 s in all) scale the minimum to a quarter of the job,
   * or no optional round could ever start before the reporting reserve.
   */
  const MINIMUM_ROUND_MS = 90_000;
  const minimumRoundMs = (job: C.ReviewJob) =>
    Math.min(MINIMUM_ROUND_MS, Math.floor(Store.effectiveLimits(job).jobMs / 4));
  /** The preparation allowance granted before a review's first scan, independent of the ceiling. */
  const initialPreparationMs = (job: C.ReviewJob) =>
    job.input.mode === "automatic" ? 10_000 : 30_000;
  /** Reporting needs its own input preparation plus one task, bounded by the job itself. */
  const reportingReserveMs = (job: C.ReviewJob) => {
    const limits = Store.effectiveLimits(job);
    const reserve = limits.taskMs + Math.min(limits.preparationMs, initialPreparationMs(job));
    // A reserve larger than the room one planned task leaves would forbid every round.
    return Math.max(0, Math.min(limits.jobMs, reserve, limits.jobMs - limits.taskMs));
  };
  /**
   * A further optional round starts only when at least a minimum round fits before the reporting
   * reserve; its deadline is then fenced at the reserve instead of the full task limit.
   * Adapted plans fence their own cutoff and keep that behaviour unchanged.
   */
  const reportingReserveHeld = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    role: C.ReviewRole,
    security: SecurityPlanState | null,
  ) {
    if (role === "reporting" || security) return false;
    const reserveMs = reportingReserveMs(job);
    if (reserveMs <= 0) return false;
    const available = yield* remaining(job, undefined, false).pipe(Effect.result);
    if (available._tag === "Failure") return false;
    return available.success.jobMs - reserveMs < minimumRoundMs(job);
  });
  /** An optional round's own deadline ends where the reporting reserve begins. */
  const fencedRoundMs = (job: C.ReviewJob, jobMs: number, taskMs: number) => {
    const reserveMs = reportingReserveMs(job);
    return reserveMs <= 0 ? taskMs : Math.max(1, Math.min(taskMs, jobMs - reserveMs));
  };
  const allocated = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    role: C.ReviewRole,
    task?: C.RoleTask,
    needsModelRequest = true,
    at = Date.now(),
  ) {
    const available = yield* remaining(job, task, needsModelRequest, at);
    const security = active.get(job.id)?.security;
    if (!security && (role === "investigation" || role === "challenge"))
      return { ...available, taskMs: fencedRoundMs(job, available.jobMs, available.taskMs) };
    if (!security || role === "reporting") return available;
    const workMs = security.reporting.cutoff - at;
    if (workMs <= 0 || (needsModelRequest && available.modelRequests <= 1)) {
      yield* record(
        job,
        "review.limited",
        {
          code: "SECURITY_REPORTING_RESERVE_HELD",
          reason: "Remaining security capacity is reserved for reporting.",
        },
        "security-reporting-reserve-held",
      );
      return yield* error(
        "SECURITY_REPORTING_RESERVE_HELD",
        "Remaining security capacity is reserved for reporting.",
      );
    }
    return {
      ...available,
      jobMs: Math.min(available.jobMs, workMs),
      taskMs: Math.min(available.taskMs, workMs),
      preparationMs: Math.min(available.preparationMs, workMs),
      modelRequests: Math.max(1, available.modelRequests - 1),
    };
  });
  const contextGrants = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    findingIds: ReadonlyArray<C.FindingId>,
    role: C.ReviewRole,
    security: SecurityPlanState | null,
  ) {
    const grants: C.ArtifactId[] = [];
    for (const candidate of yield* store.listCandidates(job.id))
      if (findingIds.includes(candidate.id)) grants.push(...candidate.sourceArtifactIds);
    const tasks = yield* store.listTasks(job.id);
    const applicableTasks: C.TaskId[] = [];
    for (const task of tasks) {
      const focus = yield* Tools.readTaskFocus(store, task);
      if (focus?.findingIds.some((id) => findingIds.includes(id)) || task.role === "discovery")
        applicableTasks.push(task.id);
    }
    if (security && ["discovery", "investigation", "challenge"].includes(role))
      grants.push(
        security.contextId,
        security.coverageId,
        ...(security.guidanceId === null ? [] : [security.guidanceId]),
      );
    // Challenge receives the hypothesis, granted context and recorded evidence, never the
    // investigator's transcript. Current profiles keep the original grant behavior.
    if (security && role === "challenge")
      for (const task of tasks) {
        const focus = yield* Tools.readTaskFocus(store, task);
        if (!focus?.findingIds.some((id) => findingIds.includes(id))) continue;
        const hypothesis = artifactId(`security-hypothesis-${task.id}`);
        if (yield* store.getArtifact(hypothesis)) grants.push(hypothesis);
      }
    for (const event of yield* store.events(job.id)) {
      if (
        event.type === "task.completed" &&
        applicableTasks.includes(event.payload.taskId as C.TaskId) &&
        typeof event.payload.artifactId === "string"
      ) {
        const producer = tasks.find((task) => task.id === event.payload.taskId);
        if (security && role === "challenge" && producer?.role === "investigation") continue;
        grants.push(artifactId(event.payload.artifactId));
      }
      if (
        role === "investigation" &&
        event.type === "diagnostic.leads" &&
        typeof event.payload.artifactId === "string"
      )
        grants.push(artifactId(event.payload.artifactId));
      if (event.type === "requirement.bound") {
        const applicability = yield* strict(
          Policy.RequirementApplicability,
          event.payload.applicability,
        );
        if (applicability.state === "continuing")
          grants.push(
            applicability.base.sourceArtifactId,
            applicability.submitted.sourceArtifactId,
          );
        else if (applicability.state === "current")
          grants.push(applicability.submitted.sourceArtifactId);
        else if (applicability.state === "unknown" || applicability.state === "conflict")
          grants.push(...applicability.sourceArtifactIds);
      }
    }
    for (const observation of yield* store.listObservations(job.id))
      if (applicableTasks.includes(observation.request.taskId)) {
        grants.push(
          artifactId(`check-request-${observation.request.checkId}`),
          observation.request.sourceArtifactId,
          ...(observation.request.variantArtifactId ? [observation.request.variantArtifactId] : []),
          ...(observation.resultArtifactId ? [observation.resultArtifactId] : []),
        );
      }
    return [...new Set(grants)];
  });
  const runCheck = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    frozen: FrozenExecution,
    signal: AbortSignal,
    request: C.CheckRequest,
  ) {
    const event = (yield* store.events(job.id)).find(
      (event) =>
        event.type === "check.requested" &&
        event.payload.checkId === request.checkId &&
        event.payload.handler === "dispatch",
    );
    const registration = yield* store.getArtifact(artifactId(`check-request-${request.checkId}`));
    if (
      !event ||
      event.payload.taskId !== request.taskId ||
      !registration ||
      registration.reviewId !== job.id ||
      registration.kind !== "check-request" ||
      Result.canonicalJson(registration.content) !== Result.canonicalJson(request)
    )
      return yield* error(
        "CHECK_DENIED",
        "The check dispatch is not a registered producer intent.",
      );
    const task = (yield* store.listTasks(job.id)).find((task) => task.id === request.taskId);
    if (!task) return yield* error("CHECK_DENIED", "The producer task is missing.");
    const claimed = yield* store.claimDispatch(job.id, event.sequence);
    if (!claimed) {
      if (
        (yield* store.listObservations(job.id)).some(
          (item) => item.request.checkId === request.checkId,
        )
      )
        return;
      return yield* error(
        "CHECK_RECONCILIATION",
        "The original check dispatch cannot be replayed.",
      );
    }
    const outcome = yield* Effect.gen(function* () {
      const available = yield* allocated(job, task.role, task, false);
      const jobMs = Math.min(available.jobMs, available.taskMs);
      return yield* frozen.worker.run(
        request,
        {
          ...available,
          jobMs,
          checkMs: Math.min(available.checkMs, jobMs),
          preparationMs: Math.min(available.preparationMs, jobMs),
        },
        signal,
      );
    }).pipe(Effect.result);
    yield* store.completeDispatch(job.id, event.sequence);
    if (outcome._tag === "Failure") {
      yield* record(job, "check.limited", { checkId: request.checkId, code: outcome.failure.code });
      return yield* outcome.failure;
    }
    yield* record(job, "check.completed", {
      checkId: request.checkId,
      observationId: outcome.success.id,
      resultArtifactId: outcome.success.resultArtifactId,
    });
  });
  const writeProtectionCheckArtifact = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    kind: "check-source" | "check-variant",
    content: typeof CheckContent.Type,
  ) {
    const serialized = JSON.stringify({ path: content.path, text: content.text });
    const artifact = artifactId(`protection-${kind}-${job.id}-${Result.digest(serialized)}`);
    const existing = yield* store.getArtifact(artifact);
    if (existing) {
      if (
        existing.kind !== kind ||
        existing.reviewId !== job.id ||
        existing.snapshotId !== job.snapshotId
      )
        return yield* error("CHECK_DENIED", "The protection check artifact is already bound.");
      return artifact;
    }
    yield* store.putArtifact({
      id: artifact,
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind,
      content: Runner.json(content),
      digest: Result.digest(serialized),
    });
    return artifact;
  });
  /** Recorded test edits come from checks the investigation already registered, never model prose. */
  const recordedTestEdits = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    candidate: C.Candidate,
    snapshotId: C.SnapshotId,
  ) {
    const snapshot = yield* store.getSnapshot(snapshotId);
    if (!snapshot) return [];
    const productionDigest = TestIntervention.productionDigest(snapshot);
    // The violating variant is replayed from the recorded earlier snapshot, never from model text.
    // When the diff still produced no violating variant, the engine derives bounded mutants of the
    // production files the candidate's source refs name.
    const productionVariantArtifactIds = yield* ProductionVariant.record(
      store,
      job,
      snapshot,
      candidate,
      (path) =>
        source.read(job.baseSnapshotId, path).pipe(
          Effect.map((artifact) => {
            const content = artifact.content;
            return typeof content.path === "string" &&
              content.path === path &&
              typeof content.text === "string"
              ? content.text
              : null;
          }),
          Effect.orElseSucceed(() => null),
        ),
    );
    const edits: ProtectionInvestigator.RecordedTestEdit[] = [];
    const seen = new Set<string>();
    for (const event of yield* store.events(job.id)) {
      if (event.type !== "check.requested" || !Array.isArray(event.payload.findingIds)) continue;
      if (event.payload.findingIds[0] !== candidate.id) continue;
      const checkId = typeof event.payload.checkId === "string" ? event.payload.checkId : "";
      if (!checkId || seen.has(checkId)) continue;
      seen.add(checkId);
      const saved = yield* store.getArtifact(artifactId(`check-request-${checkId}`));
      if (!saved || saved.kind !== "check-request") continue;
      const request = yield* decodeCheckRequest(saved.content).pipe(Effect.option);
      if (Option.isNone(request) || request.value.variantArtifactId === null) continue;
      if (request.value.snapshotId !== snapshotId) continue;
      const variant = yield* store.getArtifact(request.value.variantArtifactId);
      if (!variant || variant.kind !== "check-variant" || variant.snapshotId !== snapshotId)
        continue;
      const changed = yield* decodeCheckContent(variant.content).pipe(Effect.option);
      if (Option.isNone(changed) || !TestIntervention.isTestPath(changed.value.path)) continue;
      const source = yield* store.getArtifact(request.value.sourceArtifactId);
      if (!source || source.kind !== "check-source" || source.snapshotId !== snapshotId) continue;
      const sourceContent = yield* decodeCheckContent(source.content).pipe(Effect.option);
      if (Option.isNone(sourceContent) || !TestIntervention.isTestPath(sourceContent.value.path))
        continue;
      const patch = {
        version: 1 as const,
        productionDigest,
        changes: [{ path: changed.value.path, text: changed.value.text }],
      };
      const patchId = artifactId(`protection-test-intervention-patch-${job.id}-${checkId}`);
      yield* store.putArtifact({
        id: patchId,
        reviewId: job.id,
        snapshotId,
        kind: "test-intervention-patch",
        content: Runner.json(patch),
        digest: Result.digest(Result.canonicalJson(patch)),
      });
      // The recorded test edit is also the witness source that must detect the violating variant.
      const witnessArtifactId = yield* writeProtectionCheckArtifact(
        job,
        "check-source",
        changed.value,
      );
      edits.push({
        patchArtifactId: patchId,
        testArtifactId: request.value.sourceArtifactId,
        witnessArtifactId,
        productionVariantArtifactIds,
      });
    }
    return edits;
  });
  const runProtectionCheck = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    frozen: FrozenExecution,
    task: C.RoleTask,
    input: ProtectionInvestigator.ProtectionCheck,
    signal: AbortSignal,
  ) {
    yield* allocated(job, task.role, task, false);
    const snapshot = yield* store.getSnapshot(job.snapshotId);
    let productionDigest = snapshot ? TestIntervention.productionDigest(snapshot) : "";
    let productionVariantArtifactId: C.ArtifactId | null = null;
    if (input.productionVariantArtifactId !== null) {
      const production = yield* store.getArtifact(input.productionVariantArtifactId);
      if (
        !production ||
        production.kind !== "production-variant" ||
        production.reviewId !== job.id ||
        production.snapshotId !== job.snapshotId
      )
        return yield* error("CHECK_DENIED", "The recorded production variant is not registered.");
      const variant = yield* decodeProductionVariant(production.content).pipe(
        Effect.mapError(() => error("CHECK_DENIED", "The recorded production variant is invalid.")),
      );
      if (
        variant.sourceSnapshotId !== job.baseSnapshotId ||
        production.digest !== Result.digest(Result.canonicalJson(variant))
      )
        return yield* error("CHECK_DENIED", "The recorded production variant is invalid.");
      productionVariantArtifactId = input.productionVariantArtifactId;
      productionDigest = variant.productionDigest;
    }
    const savedSource = yield* store.getArtifact(input.testArtifactId);
    if (
      !snapshot ||
      !savedSource ||
      savedSource.reviewId !== job.id ||
      savedSource.snapshotId !== job.snapshotId
    )
      return yield* error("CHECK_DENIED", "The protection test source is not registered.");
    const savedContent = yield* decodeCheckContent(savedSource.content).pipe(
      Effect.mapError(() => error("CHECK_DENIED", "The protection test source is invalid.")),
    );
    let sourceContent = savedContent;
    let variantArtifactId: C.ArtifactId | null = null;
    if (input.interventionArtifactId !== null) {
      const intervention = yield* store.getArtifact(input.interventionArtifactId);
      if (
        !intervention ||
        intervention.kind !== "test-intervention" ||
        intervention.reviewId !== job.id ||
        intervention.snapshotId !== job.snapshotId
      )
        return yield* error("CHECK_DENIED", "The recorded test intervention is not registered.");
      const variant = yield* decodeManagedTestVariant(intervention.content).pipe(
        Effect.mapError(() => error("CHECK_DENIED", "The recorded test intervention is invalid.")),
      );
      if (variant.changes.length !== 1)
        return yield* error(
          "PROTECTION_INTERVENTION_UNAVAILABLE",
          "A multi-file recorded test edit cannot be represented by one managed test overlay.",
        );
      const change =
        variant.changes.find((item) => item.path !== savedContent.path) ?? variant.changes[0]!;
      if (change.path === savedContent.path) sourceContent = change;
      else variantArtifactId = yield* writeProtectionCheckArtifact(job, "check-variant", change);
    }
    const sourceArtifactId = yield* writeProtectionCheckArtifact(
      job,
      "check-source",
      sourceContent,
    );
    const request = {
      taskId: task.id,
      snapshotId: job.snapshotId,
      checkId: input.checkId,
      sourceArtifactId,
      variantArtifactId,
      productionVariantArtifactId,
      assertionRequirementIds: [...input.assertionRequirementIds],
      profile: "vitest" as const,
      targetId: null,
    };
    const registered = yield* decodeCheckRequest(request).pipe(
      Effect.mapError(() => error("CHECK_DENIED", "The protection check request is invalid.")),
    );
    const canonical = {
      taskId: registered.taskId,
      snapshotId: registered.snapshotId,
      checkId: registered.checkId,
      sourceArtifactId: registered.sourceArtifactId,
      variantArtifactId: registered.variantArtifactId,
      assertionRequirementIds: registered.assertionRequirementIds,
      profile: registered.profile,
      targetId: registered.targetId,
      ...(registered.productionVariantArtifactId
        ? { productionVariantArtifactId: registered.productionVariantArtifactId }
        : {}),
    };
    yield* store.putArtifact({
      id: artifactId(`check-request-${registered.checkId}`),
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: "check-request",
      content: Runner.json(registered),
      digest: Result.digest(JSON.stringify(canonical)),
    });
    yield* store.registerCheckIntent(task, registered);
    yield* runCheck(job, frozen, signal, registered);
    const observation = (yield* store.listObservations(job.id)).find(
      (item) => item.request.checkId === registered.checkId,
    );
    if (!observation)
      return yield* error("CHECK_DENIED", "The protection check produced no observation.");
    const resultArtifact =
      observation.resultArtifactId === null
        ? null
        : yield* store.getArtifact(observation.resultArtifactId);
    if (
      !resultArtifact ||
      resultArtifact.kind !== "check-result" ||
      resultArtifact.reviewId !== job.id
    )
      return yield* error("WORKER_RESULT", "The protection check result is not recorded.");
    const tests = yield* decodeReportedTests(resultArtifact.content.tests).pipe(
      Effect.mapError(() => error("WORKER_RESULT", "The protection check result is invalid.")),
    );
    return {
      observation,
      tests,
      productionDigest,
    } satisfies ProtectionInvestigator.ProtectionObservation;
  });
  const investigateProtection = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    frozen: FrozenExecution,
    task: C.RoleTask | null,
    candidate: C.Candidate,
  ) {
    if (job.profile.automaticTestProtection === false) return null;
    if (candidate.type !== "test_protection_loss" || Option.isNone(protectionInvestigator))
      return null;
    const unavailable = (code: string, message: string): C.ProtectionAssessment => ({
      kind: "inconclusive",
      scenario: "Bounded protection investigation unavailable",
      requirementIds: [...candidate.requirementIds],
      observationIds: [],
      interventionArtifactIds: [],
      limitations: [code, message],
    });
    let assessment: C.ProtectionAssessment;
    if (task === null) {
      assessment = unavailable(
        "PROTECTION_TASK_UNAVAILABLE",
        "No recorded investigation task can carry the protection checks.",
      );
    } else {
      const available = yield* allocated(job, task.role, task, false).pipe(Effect.result);
      if (available._tag === "Failure") {
        assessment = unavailable(
          available.failure.code,
          "The remaining review limits prevent a bounded protection investigation.",
        );
      } else {
        const underlyingWorker: ProtectionInvestigator.ProtectionWorker["Service"] = Option.isSome(
          suppliedProtectionWorker,
        )
          ? suppliedProtectionWorker.value
          : {
              run: (input, _limits, signal) => runProtectionCheck(job, frozen, task, input, signal),
            };
        const worker: ProtectionInvestigator.ProtectionWorker["Service"] = {
          run: (input, _limits, signal) =>
            Effect.gen(function* () {
              const available = yield* allocated(job, task.role, task, false);
              return yield* underlyingWorker.run(
                input,
                {
                  ...available,
                  checkMs: Math.min(available.checkMs, available.jobMs, available.taskMs),
                },
                signal,
              );
            }),
        };
        const edits: ProtectionInvestigator.RecordedTestEdits["Service"] = Option.isSome(
          suppliedRecordedEdits,
        )
          ? suppliedRecordedEdits.value
          : { list: (candidate, snapshotId) => recordedTestEdits(job, candidate, snapshotId) };
        const result = yield* protectionInvestigator.value
          .investigate(candidate, job.snapshotId, available.success)
          .pipe(
            Effect.provideService(ProtectionInvestigator.ProtectionWorker, worker),
            Effect.provideService(ProtectionInvestigator.RecordedTestEdits, edits),
            Effect.provideService(RequirementChallenge.ProtectionReview, {
              reviewId: job.id,
              taskId: task.id,
            }),
            Effect.result,
          );
        assessment =
          result._tag === "Success"
            ? result.success
            : unavailable(
                result.failure.code,
                "The bounded protection investigation could not complete.",
              );
      }
    }
    const assessmentId = ProtectionInvestigator.assessmentArtifactId(job.id, candidate.id);
    yield* store.putArtifact({
      id: assessmentId,
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: "protection-assessment",
      content: Runner.json(assessment),
      digest: Result.digest(Result.canonicalJson(assessment)),
    });
    yield* record(job, "finding.protection", {
      findingId: candidate.id,
      kind: assessment.kind,
      assessmentArtifactId: String(assessmentId),
    });
    return assessment;
  });

  const reuseSecurityCoverage = Effect.fnUntraced(function* (job: C.ReviewJob) {
    if (Option.isNone(coverageLedger) || Option.isNone(coverageReuse)) return null;
    // The store query records the decision; it is not inferred from list order or the current run.
    const previous = yield* store.findPreviousCompletedReview(job.input.repositoryId, job.id);
    if (!previous) return null;
    const result = yield* coverageReuse.value.carryForward(previous.id, job.snapshotId);
    const state = yield* coverageLedger.value.read(previous.id);
    const taskId = C.TaskId.make(`${job.id}-security-reuse`);
    const reused = new Set(result.reused);
    const reopened = new Set(result.reopened);
    const carried = new Set(result.carriedBlocked);
    const units: C.CoverageUnit[] = [];
    for (const unit of state.units) {
      const isReused = reused.has(unit.id);
      const isReopened = reopened.has(unit.id);
      const isCarried = carried.has(unit.id);
      if (!isReused && !isReopened && !isCarried) continue;
      units.push({
        ...unit,
        producerTaskId: taskId,
        disposition: isReopened ? "pending" : unit.disposition,
        checks: isReopened ? [] : unit.checks,
        // Reopened evidence stays recorded in the reuse result as historical, never current.
        evidenceRefs: isReopened ? [] : unit.evidenceRefs,
        claims: isReopened ? [] : (unit.claims ?? []),
        blockers: [...unit.blockers],
        remainingWork: [...unit.remainingWork],
      });
    }
    yield* coverageLedger.value.seed(job.id, taskId, units);
    yield* record(
      job,
      "security.reused",
      Runner.json({
        previousReviewId: previous.id,
        reused: result.reused,
        reopened: result.reopened,
        carriedBlocked: result.carriedBlocked,
        historical: result.historical,
        seeded: units.map((unit) => ({
          id: unit.id,
          disposition: unit.disposition,
          evidenceRefs: unit.evidenceRefs,
          blockers: unit.blockers,
        })),
      }),
    );
    return result;
  });
  const planSecurity = Effect.fnUntraced(function* (job: C.ReviewJob) {
    if (Option.isNone(securityInvestigation) || Option.isNone(coverageLedger))
      return yield* error(
        "SECURITY_PLAN_UNAVAILABLE",
        "The adapted security method has no registered planner.",
      );
    const snapshot = yield* store.getSnapshot(job.snapshotId);
    if (!snapshot) return yield* error("NOT_FOUND", "The accepted snapshot is missing.");
    const scope = snapshot.files
      .map((file) => file.path)
      .filter((path) => !job.input.exclusions.includes(path));
    const available = yield* remaining(job, undefined, false);
    const plan = yield* securityInvestigation.value.plan(job.snapshotId, scope, available, job.id);
    const contextContent = Runner.json(plan.context);
    yield* store.putArtifact({
      id: plan.context.id,
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: "security-context",
      content: contextContent,
      digest: Result.digest(Result.canonicalJson(contextContent)),
    });
    let guidanceId: C.ArtifactId | null = null;
    if (plan.guidance.length > 0) {
      guidanceId = artifactId(`security-guidance-${plan.context.producerTaskId}`);
      const guidanceContent = Runner.json({ entries: plan.guidance });
      yield* store.putArtifact({
        id: guidanceId,
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "security-guidance",
        content: guidanceContent,
        digest: Result.digest(Result.canonicalJson(guidanceContent)),
      });
    }
    const ledger = yield* coverageLedger.value.read(job.id);
    for (const unit of plan.units) {
      if (ledger.units.some((existing) => existing.id === unit.id)) continue;
      yield* coverageLedger.value.propose(job.id, plan.context.producerTaskId, {
        kind: "add_unit",
        unit: {
          id: unit.id,
          surface: unit.surface,
          boundary: unit.boundary,
          subsystem: unit.subsystem,
          attackClass: unit.attackClass,
          sourceVersion: unit.sourceVersion,
          blockers: unit.blockers,
          remainingWork: unit.remainingWork,
        },
      });
    }
    // The planning view reflects adopted units too, so a reuse keeps its conclusion visible
    // instead of reverting to a pending plan on the model's side.
    const coverageUnits = (yield* coverageLedger.value.read(job.id)).units;
    const coverageContent = Runner.json({ units: coverageUnits });
    const coverageDigest = Result.digest(Result.canonicalJson(coverageContent));
    const coverageId = artifactId(
      `security-coverage-current-${plan.context.producerTaskId}-${coverageDigest.slice(0, 16)}`,
    );
    yield* store.putArtifact({
      id: coverageId,
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: "coverage-view",
      content: coverageContent,
      digest: coverageDigest,
    });
    const accepted = (yield* store.events(job.id)).find(
      (event) => event.type === "review.accepted",
    );
    const jobDeadline = Date.parse(accepted?.at ?? "") + Store.effectiveLimits(job).jobMs;
    const state: SecurityPlanState = {
      contextId: plan.context.id,
      coverageId,
      guidanceId,
      reserved: plan.reserved,
      unitCount: coverageUnits.length,
      reporting: {
        jobDeadline,
        cutoff: jobDeadline - Math.ceil(plan.reserved.jobMs / 2),
      },
    };
    yield* record(
      job,
      "security.planned",
      Runner.json({
        contextId: state.contextId,
        coverageId: state.coverageId,
        guidanceId: state.guidanceId,
        reserved: state.reserved,
        reporting: state.reporting,
        unitCount: state.unitCount,
        guidance: plan.guidance.map((entry) => entry.id),
        unavailableProfiles: plan.unavailableProfiles,
      }),
    );
    return state;
  });
  const applySecurityProposal = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    task: C.RoleTask,
    proposal: C.SecurityProposal,
  ) {
    if (Option.isNone(coverageLedger))
      return yield* error(
        "SECURITY_LEDGER_UNAVAILABLE",
        "The adapted security method has no registered ledger.",
      );
    const coverageUnitIds: C.CoverageUnitId[] = [];
    for (const update of proposal.coverageUpdates) {
      const refs =
        update.kind === "update_unit"
          ? [...update.evidenceRefs, ...update.checks.flatMap((check) => check.evidenceRefs)]
          : [];
      if (refs.length > 0) yield* EvidenceReferences.validate(refs, job.id, null);
      const unit = yield* coverageLedger.value.propose(job.id, task.id, update);
      coverageUnitIds.push(unit.id);
    }
    for (const hypothesis of proposal.hypotheses) {
      // A missing actor, resource or violated rule was already rejected by the proposal schema.
      const content = Runner.json(hypothesis);
      yield* store.putArtifact({
        id: artifactId(`security-hypothesis-${task.id}`),
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "security-hypothesis",
        content,
        digest: Result.digest(Result.canonicalJson(content)),
      });
    }
    return { coverageUnitIds };
  });
  const runTask = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    frozen: FrozenExecution,
    signal: AbortSignal,
    role: C.ReviewRole,
    findingIds: ReadonlyArray<C.FindingId>,
    purpose: "initial" | "repair" | "fallback" | "retry",
    route: C.RouteAssignment,
    security: SecurityPlanState | null,
    repairDeadline?: number,
    repairReason?: string,
  ) {
    const limits = yield* allocated(job, role);
    if (repairDeadline !== undefined) {
      limits.taskMs = Math.min(limits.taskMs, repairDeadline - Date.now());
      if (limits.taskMs <= 0)
        return yield* error("TIME_LIMIT", "The original task deadline is exhausted.");
    }
    const task = yield* strict(C.RoleTask, {
      id: taskId(NodeCrypto.randomUUID()),
      reviewId: job.id,
      role,
      snapshotId: job.snapshotId,
      route,
      remaining: limits,
      contextArtifactIds: yield* contextGrants(job, findingIds, role, security),
      focusedFindingIds: [...findingIds],
      ...(repairReason === undefined ? {} : { repairReason }),
    });
    yield* store.putTask(task);
    yield* Tools.bindTaskFocus(store, task, findingIds);
    const attempt: Store.StoredAttempt = {
      id: `model-attempt-${task.id}`,
      taskId: task.id,
      state: "planned",
      requestDigest: Result.digest(Result.canonicalJson(task)),
      remoteStop: "confirmed",
    };
    yield* store.putAttempt(attempt);
    yield* capabilityBindings.bind(task, attempt.id);
    // Binding yields to persistence. Cancellation and the original deadline can win that milestone.
    const current = yield* store.get(job.id);
    if (
      signal.aborted ||
      !current ||
      current.state !== "running" ||
      current.cancellationReason !== null ||
      !active.has(job.id)
    )
      return yield* error("TASK_DENIED", "The review is not active.");
    const dispatchAt = Date.now();
    const available = yield* allocated(job, role, undefined, true, dispatchAt);
    if (repairDeadline !== undefined && repairDeadline <= dispatchAt)
      return yield* error("TIME_LIMIT", "The original task deadline is exhausted.");
    const deadline = Math.min(
      dispatchAt + task.remaining.taskMs,
      dispatchAt + available.taskMs,
      repairDeadline ?? Infinity,
      role === "reporting" ? Infinity : (security?.reporting.cutoff ?? Infinity),
    );
    const intent = yield* store.appendNext(job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      intentId: `task:${task.id}`,
      at: new Date(dispatchAt).toISOString(),
      payload: {
        deadline,
        taskId: task.id,
        role,
        purpose,
        findingIds: [...findingIds],
        attemptId: attempt.id,
      },
    });
    if (!(yield* store.claimDispatch(job.id, intent.sequence)))
      return yield* error("TASK_RECONCILIATION", "The original task dispatch cannot be replayed.");
    yield* store.putAttempt({ ...attempt, state: "running", remoteStop: "unknown" });
    let deadlineExpired = false;
    const taskController = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
        return { controller, abort };
      }),
      ({ controller, abort }) =>
        Effect.sync(() => {
          signal.removeEventListener("abort", abort);
          controller.abort();
        }),
    );
    const taskSignal = taskController.controller.signal;
    yield* Effect.forkScoped(
      Effect.sleep(Math.max(0, deadline - Date.now())).pipe(
        Effect.andThen(
          Effect.sync(() => {
            deadlineExpired = true;
            taskController.controller.abort();
          }),
        ),
      ),
    );
    const running = active.get(job.id);
    if (!running) return yield* error("TASK_DENIED", "The review is not active.");
    running.currentTasks.add(task.id);
    const ownedAck = yield* Deferred.make<void>();
    let retained = false;
    let acknowledged = false;
    let sealed = false;
    let inputPending = 0;
    // Capacity belongs to the aggregate; native stop acknowledgement has its own lane.
    running.pendingOwned.add(task.id);
    const releaseAggregate = Effect.gen(function* () {
      if (!sealed || inputPending > 0 || (retained && !acknowledged) || running.inputStopUnknown)
        return;
      running.pendingOwned.delete(task.id);
      if (running.pipelineFinished) yield* finish(job);
    });
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        sealed = true;
        running.currentTasks.delete(task.id);
        yield* releaseAggregate;
      }),
    );
    const inputOwned: InputChildSink = {
      retainUntil: (registeredTask, stopped) =>
        Effect.gen(function* () {
          if (
            registeredTask !== task.id ||
            sealed ||
            taskSignal.aborted ||
            !running.currentTasks.has(task.id) ||
            active.get(job.id) !== running ||
            running.pipelineFinished ||
            running.inputStopUnknown
          )
            return yield* error(
              "TASK_DENIED",
              "The input resources do not belong to this active task.",
            );
          inputPending++;
          yield* Effect.forkIn(
            stopped.pipe(
              Effect.matchCauseEffect({
                onFailure: () =>
                  Effect.sync(() => {
                    running.inputStopUnknown = true;
                    taskController.controller.abort();
                  }),
                onSuccess: () =>
                  Effect.gen(function* () {
                    inputPending--;
                    yield* releaseAggregate;
                  }),
              }),
            ),
            scope,
          );
        }).pipe(Effect.uninterruptible),
    };
    const owned: Runner.OwnedResourceSink = {
      retainUntil: (registeredTask, stopped) =>
        Effect.gen(function* () {
          if (
            registeredTask !== task.id ||
            !running.currentTasks.has(task.id) ||
            active.get(job.id) !== running ||
            running.pipelineFinished ||
            retained ||
            task.route.nativeContract !== "native-trusted-host-v1"
          )
            return yield* error(
              "TASK_DENIED",
              "The owned resources do not belong to this active task.",
            );
          retained = true;
          yield* Effect.forkIn(
            stopped.pipe(
              Effect.andThen(
                Effect.gen(function* () {
                  acknowledged = true;
                  yield* Deferred.succeed(ownedAck, undefined);
                  yield* releaseAggregate;
                }),
              ),
            ),
            scope,
          );
        }).pipe(Effect.uninterruptible),
    };
    const input = yield* Input.ModelInput.pipe(
      Effect.provide(
        Input.layer(task, {
          taskId: task.id,
          window: {
            taskId: task.id,
            taskDeadline: deadline,
            jobDeadline: dispatchAt + available.jobMs,
            preparationDeadline: Math.min(deadline, dispatchAt + available.preparationMs),
          },
          signal: taskSignal,
          inputOwned,
        }),
      ),
      Effect.provideService(Store.ReviewStore, store),
      Effect.provideService(Source.SourceAccess, source),
      Effect.provideService(Preparation.SecretPreparation, frozen.secretPreparation),
    );
    const toolsLayer =
      security && Option.isSome(coverageLedger)
        ? Tools.layerWithSecurityProposal({
            apply: (proposal) =>
              applySecurityProposal(job, task, proposal).pipe(
                Effect.provideService(Store.ReviewStore, store),
              ),
          })
        : Tools.layer;
    const tools = yield* Tools.ReviewTools.pipe(
      Effect.provide(toolsLayer),
      Effect.provideService(Store.ReviewStore, store),
      Effect.provideService(Input.ModelInput, input),
      Effect.provideService(Tools.CheckDispatch, {
        dispatch: (request) => runCheck(job, frozen, taskSignal, request),
      }),
    );
    const trusted = task.route.nativeContract === "native-trusted-host-v1";
    const requestAdmission = yield* Semaphore.make(1);
    const taskBudget = Runner.RequestBudget.of({
      reserve: (requested, kind) =>
        requestAdmission.withPermit(
          allocated(job, requested.role, requested).pipe(
            Effect.andThen(budget.reserve(requested, kind)),
          ),
        ),
    });
    let result = yield* (
      trusted
        ? dispatch.run(task, tools, taskSignal, input, owned)
        : dispatch.run(task, tools, taskSignal, input)
    ).pipe(Effect.provideService(Runner.RequestBudget, taskBudget), Effect.result);
    const reportingCutoff =
      role !== "reporting" && security !== null && deadline === security.reporting.cutoff;
    const canYieldReporting = () =>
      reportingCutoff &&
      Date.now() >= deadline &&
      Date.now() < security!.reporting.jobDeadline &&
      !signal.aborted &&
      !active.get(job.id)?.inputStopUnknown;
    if (deadlineExpired && !signal.aborted && !reportingCutoff)
      result = yield* Effect.result(
        Effect.fail(
          Runner.error(
            "DISPATCHED_TIME_LIMIT",
            "The original task deadline is exhausted.",
            (
              result._tag === "Failure"
                ? result.failure.retry === "uncertain"
                : result.success.status === "uncertain"
            )
              ? "uncertain"
              : "none",
          ),
        ),
      );
    return yield* Effect.gen(function* () {
      yield* store.completeDispatch(job.id, intent.sequence);
      const stored = (yield* store.listAttempts(job.id)).find((item) => item.id === attempt.id);
      const native = stored?.native;
      // Facts are accepted only from the store's monotonic writer and the original saved binding.
      const connection =
        trusted && Option.isSome(configuration)
          ? (yield* configuration.value.getConnection(task.route.connectionId))?.value
          : undefined;
      const claudeBound =
        trusted &&
        connection?.kind === "claude-native" &&
        "nativeContract" in connection &&
        connection.nativeContract === task.route.nativeContract &&
        native !== undefined &&
        native.taskId === task.id &&
        native.attemptId === attempt.id &&
        native.connectionIdentity === connection.identity &&
        native.providerInstanceId === connection.providerInstanceId &&
        native.providerBindingIdentity === connection.providerBindingIdentity &&
        native.expectedRuntimeVersion === connection.expectedRuntimeVersion &&
        native.expectedExecutableDigest === connection.executableDigest &&
        native.measuredExecutableDigest === connection.executableDigest &&
        native.descriptorId !== null &&
        native.compatibilityEvidenceId !== null;
      const claudeConfirmed =
        claudeBound &&
        retained &&
        native.childExited &&
        native.endpointClosed &&
        native.toolsSettled &&
        native.streamsClosed &&
        native.localStop === "confirmed-owned-resources" &&
        !native.disposalDeadlineExceeded;
      const claudeNormal =
        claudeConfirmed &&
        native.initialization === "accepted" &&
        native.observedRuntimeVersion === native.expectedRuntimeVersion &&
        native.cwdMatched === true &&
        native.inventoryMatched === true &&
        native.mcpSource === "dynamic" &&
        native.actualModel !== null &&
        native.actualModel !== "unknown" &&
        native.terminal === "normal" &&
        native.spawn === "attempted" &&
        native.reservationSequence !== null;
      const provider = stored?.providerReview;
      const t3 = connection?.kind === "t3-provider";
      const providerBound =
        trusted &&
        t3 &&
        provider !== undefined &&
        provider.taskId === task.id &&
        provider.attemptId === attempt.id &&
        provider.contract === task.route.nativeContract &&
        provider.connectionId === connection.id &&
        provider.connectionIdentity === connection.identity &&
        provider.providerInstanceId === connection.providerInstanceId &&
        provider.bindingIdentity === connection.bindingIdentity &&
        provider.reviewProfileId === connection.reviewProfileId &&
        provider.bridgeVersion === connection.bridgeVersion;
      const providerConfirmed =
        providerBound &&
        retained &&
        provider.ownedSession === "stopped" &&
        provider.pendingOwnedWork === "none" &&
        provider.toolAdmission === "closed" &&
        provider.toolsDrained === "drained";
      const providerNormal =
        providerConfirmed &&
        provider.initialization === "accepted" &&
        provider.observedRuntimeVersion !== null &&
        provider.qualificationEvidenceId !== null &&
        provider.actualModel === task.route.model &&
        provider.actualModel !== "unknown" &&
        provider.terminal === "completed" &&
        provider.dispatchCount === 1 &&
        provider.reservationSequence !== null;
      const bound = claudeBound || providerBound;
      const confirmed = claudeConfirmed || providerConfirmed;
      const normal = claudeNormal || providerNormal;
      const authoritativeUsage = provider
        ? {
            controllableDispatches: provider.dispatchCount,
            nativeInternalRequests: provider.internalRequests,
            nativeCost: provider.cost,
            inputTokens: provider.inputTokens,
            outputTokens: provider.outputTokens,
          }
        : null;
      if (result._tag === "Failure") {
        const paid = (yield* store.events(job.id)).some(
          (event) => event.type === "model.request-reserved" && event.payload.taskId === task.id,
        );
        const repairable = trusted && normal && result.failure.code === "DISPATCHED_INVALID_OUTPUT";
        if (trusted && confirmed && result.failure.retry !== "uncertain")
          yield* Deferred.await(ownedAck);
        const uncertain = trusted
          ? (retained && !acknowledged) ||
            result.failure.retry === "uncertain" ||
            (paid &&
              (!bound ||
                (native?.spawn === "attempted" &&
                  native.initialization !== "rejected" &&
                  [
                    "DISPATCHED_NATIVE_TRANSPORT",
                    "DISPATCHED_NATIVE_PROGRESS_UNAVAILABLE",
                  ].includes(result.failure.code))))
          : result.failure.retry === "uncertain";
        yield* store.putAttempt({
          ...attempt,
          state: uncertain
            ? "uncertain"
            : trusted &&
                ["DISPATCHED_TIME_LIMIT", "DISPATCHED_CANCELLED", "CANCELLED"].includes(
                  result.failure.code,
                )
              ? "cancelled"
              : "failed",
          remoteStop: t3 || paid ? "unknown" : "confirmed",
        });
        yield* record(job, "task.limited", {
          taskId: task.id,
          role,
          code: result.failure.code,
          reason: result.failure.message,
          ...(native === undefined ? {} : { native }),
          remoteStop: t3 || paid ? "unknown" : "confirmed",
        });
        // A confirmed-stopped provider attempt that ran to the task deadline without producing any
        // output is a stalled call, not spent work. It alone may be retried once; every other paid
        // failure keeps the stop below.
        const stalled =
          trusted &&
          providerConfirmed &&
          provider !== undefined &&
          !uncertain &&
          result.failure.code === "DISPATCHED_TIME_LIMIT" &&
          provider.terminal !== "completed" &&
          provider.outputTokens === null;
        return {
          artifact: null,
          failure: result.failure,
          deadline,
          interrupted: trusted && uncertain,
          stalled,
          stop: trusted
            ? uncertain || (paid && !repairable)
            : result.failure.retry === "uncertain" ||
              (paid && result.failure.code !== "DISPATCHED_INVALID_OUTPUT"),
        };
      }
      const decoded = yield* strict(C.RunnerResult, result.success).pipe(Effect.result);
      if (decoded._tag === "Failure") {
        if (!trusted) return yield* decoded.failure;
        yield* store.putAttempt({ ...attempt, state: "uncertain", remoteStop: "unknown" });
        yield* record(job, "task.limited", {
          taskId: task.id,
          role,
          code: "INVALID_OUTPUT",
          remoteStop: "unknown",
          ...(native === undefined ? {} : { native }),
        });
        return {
          artifact: null,
          failure: decoded.failure,
          deadline,
          stop: true,
          interrupted: true,
        };
      }
      const output = decoded.success;
      const identityMatches = output.actualConnectionId === task.route.connectionId;
      if (!trusted && !identityMatches)
        return yield* error("INVALID_OUTPUT", "The runner used an unassigned connection.");
      const nativeMatches =
        claudeBound &&
        NodeUtil.isDeepStrictEqual(output.native, native) &&
        output.actualModel === (native.actualModel ?? "unknown") &&
        identityMatches &&
        output.remoteStop === "unknown";
      const providerMatches =
        providerBound &&
        output.native === undefined &&
        NodeUtil.isDeepStrictEqual(output.providerReview, provider) &&
        output.actualModel === provider.actualModel &&
        identityMatches &&
        output.remoteStop === "unknown" &&
        NodeUtil.isDeepStrictEqual(output.usage, authoritativeUsage);
      const trustedMatches = nativeMatches || providerMatches;
      if (trusted && confirmed && trustedMatches && output.status !== "uncertain")
        yield* Deferred.await(ownedAck);
      const nativeCancelled =
        trusted &&
        confirmed &&
        trustedMatches &&
        acknowledged &&
        (output.status === "cancelled" || taskSignal.aborted);
      const nativeCompletion =
        trusted && trustedMatches && normal && acknowledged && !taskSignal.aborted;
      if (
        output.status !== "completed" ||
        output.artifact === null ||
        (trusted
          ? !nativeCompletion
          : output.remoteStop !== "confirmed" || output.native !== undefined)
      ) {
        // A rejected trusted envelope cannot supply retained provenance, usage or stop claims.
        const metadata =
          trusted && !trustedMatches
            ? {
                actualConnectionId: task.route.connectionId,
                actualModel: provider?.actualModel ?? native?.actualModel ?? "unknown",
                usage: t3 ? authoritativeUsage : null,
                remoteStop: "unknown" as const,
              }
            : {
                actualConnectionId: output.actualConnectionId,
                actualModel: output.actualModel,
                usage: output.usage,
                remoteStop: output.remoteStop,
              };
        yield* store.putAttempt({
          ...attempt,
          state: trusted
            ? nativeCancelled
              ? "cancelled"
              : "uncertain"
            : output.status === "uncertain" || output.remoteStop === "unknown"
              ? "uncertain"
              : output.status === "cancelled"
                ? "cancelled"
                : "failed",
          remoteStop: metadata.remoteStop,
        });
        yield* record(job, "task.limited", {
          taskId: task.id,
          role,
          code:
            output.status === "uncertain"
              ? "UNCERTAIN_DISPATCH"
              : !trusted && output.remoteStop === "confirmed" && canYieldReporting()
                ? "SECURITY_REPORTING_RESERVE_HELD"
                : "RUNNER_INCOMPLETE",
          ...(native === undefined ? {} : { native }),
          ...metadata,
        });
        return {
          artifact: null,
          failure: null,
          deadline,
          interrupted: trusted && !nativeCancelled,
          stop:
            trusted ||
            output.remoteStop === "unknown" ||
            (output.status === "cancelled" && !canYieldReporting()),
        };
      }
      const validated = yield* input
        .assertSafeOutput(task, "role-artifact", Runner.json(output.artifact))
        .pipe(Effect.andThen(Tools.validateFocusedArtifact(store, task, output.artifact)))
        .pipe(Effect.result);
      // Final validation yields to storage. An accepted parent stop remains distinct from expiry.
      if (!trusted && (signal.aborted || deadlineExpired || Date.now() >= deadline)) {
        yield* store.putAttempt({ ...attempt, state: "cancelled", remoteStop: output.remoteStop });
        yield* record(job, "task.limited", {
          taskId: task.id,
          role,
          code: signal.aborted
            ? "CANCELLED"
            : canYieldReporting()
              ? "SECURITY_REPORTING_RESERVE_HELD"
              : "TIME_LIMIT",
          requestedConnectionId: task.route.connectionId,
          requestedModel: task.route.model,
          actualConnectionId: output.actualConnectionId,
          actualModel: output.actualModel,
          usage: output.usage,
          remoteStop: output.remoteStop,
        });
        return { artifact: null, failure: null, deadline, stop: !canYieldReporting() };
      }
      if (validated._tag === "Failure") {
        yield* store.putAttempt({ ...attempt, state: "failed", remoteStop: output.remoteStop });
        yield* record(job, "task.limited", {
          taskId: task.id,
          role,
          code: validated.failure.code,
          reason: validated.failure.message,
          actualConnectionId: output.actualConnectionId,
          actualModel: output.actualModel,
          usage: output.usage,
          remoteStop: output.remoteStop,
        });
        return {
          artifact: null,
          failure: validated.failure,
          deadline,
          stop: false,
        };
      }
      const retain = <A>(operation: Effect.Effect<A, C.ReviewError>) =>
        input.mode === "legacy-unprepared"
          ? operation
          : store.withInputRetention(operation, () => {
              if (
                running.inputStopUnknown ||
                taskSignal.aborted ||
                signal.aborted ||
                deadlineExpired ||
                Date.now() >= deadline ||
                active.get(job.id) !== running ||
                !running.currentTasks.has(task.id)
              )
                throw Runner.error(
                  "INPUT_STOP_UNAVAILABLE",
                  "The task input no longer admits retained output.",
                );
            });
      const admission = yield* retain(
        trusted
          ? t3
            ? store.completeT3ProviderTask(task, attempt.id, {
                ...output,
                artifact: validated.success,
              })
            : store.completeNativeTask(task, attempt.id, { ...output, artifact: validated.success })
          : store.completeDirectTask(task, attempt.id, { ...output, artifact: validated.success }),
      ).pipe(Effect.result);
      if (admission._tag === "Failure") {
        if (admission.failure.code !== "INPUT_STOP_UNAVAILABLE") return yield* admission.failure;
        // Input-stop authority is independent from the observed native/remote facts.
        yield* store.putAttempt({ ...attempt, state: "failed", remoteStop: output.remoteStop });
        yield* record(job, "task.limited", {
          taskId: task.id,
          role,
          code: admission.failure.code,
          remoteStop: output.remoteStop,
          ...(native === undefined ? {} : { native }),
        });
        return { artifact: null, failure: admission.failure, deadline, stop: true };
      }
      return {
        artifact: admission.success === "completed" ? validated.success : null,
        failure: null,
        deadline,
        stop: admission.success !== "completed",
      };
    }).pipe(
      Effect.catch((failure) => {
        if (!trusted) return Effect.fail(failure);
        // Loss of settlement authority after dispatch cannot start another paid task.
        running.nativeSettlementFailed = true;
        return Effect.gen(function* () {
          yield* store.putAttempt({ ...attempt, state: "uncertain", remoteStop: "unknown" });
          yield* record(job, "task.limited", {
            taskId: task.id,
            role,
            code: "NATIVE_SETTLEMENT_UNAVAILABLE",
            remoteStop: "unknown",
          });
          return {
            artifact: null,
            failure,
            deadline,
            stop: true,
            interrupted: true,
          };
        });
      }),
      Effect.ensuring(
        Effect.gen(function* () {
          sealed = true;
          running.currentTasks.delete(task.id);
          yield* releaseAggregate;
        }),
      ),
    );
  }, Effect.scoped);
  // A provider only reports output when a call ends, so a timed-out call looks the same whether it
  // stalled or was slow. Retry only when the fresh attempt would get a window a normal call fits in.
  const minimumRetryWindowMs = 120_000;
  const retryWindowMs = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    role: C.ReviewRole,
    security: SecurityPlanState | null,
  ) {
    const available = yield* remaining(job).pipe(Effect.result);
    if (available._tag === "Failure") return 0;
    const now = Date.now();
    const cutoff = role === "reporting" ? Infinity : (security?.reporting.cutoff ?? Infinity);
    return Math.min(available.success.taskMs, available.success.jobMs, cutoff - now);
  });
  const runRole = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    frozen: FrozenExecution,
    signal: AbortSignal,
    role: C.ReviewRole,
    findingIds: ReadonlyArray<C.FindingId>,
    security: SecurityPlanState | null,
  ) {
    const route = job.profile.routes[role];
    let outcome = yield* runTask(job, frozen, signal, role, findingIds, "initial", route, security);
    if (
      !outcome.stop &&
      outcome.failure?.code === "DISPATCHED_INVALID_OUTPUT" &&
      !(yield* store.events(job.id)).some(
        (event) => event.type === "task.dispatch" && event.payload.purpose === "repair",
      )
    )
      outcome = yield* runTask(
        job,
        frozen,
        signal,
        role,
        findingIds,
        "repair",
        route,
        security,
        outcome.deadline,
        // Fixed validator text only; rejected model output never reaches the repair instruction.
        outcome.failure.message,
      );
    else if (
      outcome.failure &&
      !outcome.failure.code.startsWith("DISPATCHED_") &&
      !outcome.stop &&
      route.fallback &&
      ["CONNECTION_UNAVAILABLE", "CREDENTIAL_UNAVAILABLE", "NATIVE_UNAVAILABLE"].includes(
        outcome.failure.code,
      )
    )
      outcome = yield* runTask(
        job,
        frozen,
        signal,
        role,
        findingIds,
        "fallback",
        { ...route.fallback, fallback: null },
        security,
        outcome.deadline,
      );
    else if (
      "stalled" in outcome &&
      outcome.stalled &&
      (yield* retryWindowMs(job, role, security)) >= minimumRetryWindowMs &&
      !(yield* store.events(job.id)).some(
        (event) =>
          event.type === "task.dispatch" &&
          event.payload.purpose === "retry" &&
          event.payload.role === role,
      )
    )
      // One fresh-allocation retry per role. Budget, request and reserve checks run as for any task;
      // when they cannot fund it the error surfaces and the review ends partial with that record.
      outcome = yield* runTask(job, frozen, signal, role, findingIds, "retry", route, security);
    return outcome;
  });
  const runPipeline = Effect.fnUntraced(function* (
    initial: C.ReviewJob,
    frozen: FrozenExecution,
    controller: AbortController,
  ) {
    const start = (yield* store.events(initial.id)).find(
      (event) => event.type === "review.start" && event.payload.handler === "dispatch",
    );
    if (!start || !(yield* store.claimDispatch(initial.id, start.sequence))) return;
    const job = yield* store.updateJob(initial.id, { state: "running" });
    let partial = false;
    let stopped = false;
    let interrupted = false;
    let security: SecurityPlanState | null = null;
    let securityBudgetExhausted = false;
    const attemptRole = Effect.fnUntraced(function* (
      role: C.ReviewRole,
      findingIds: ReadonlyArray<C.FindingId>,
    ) {
      if (stopped || controller.signal.aborted || active.get(job.id)?.inputStopUnknown) {
        partial = true;
        return;
      }
      if (security && ["discovery", "investigation"].includes(role)) {
        // Challenge and reporting consume the reserved capacity; exploration stops before it.
        const available = yield* remaining(job, undefined, false).pipe(Effect.result);
        if (
          available._tag === "Failure" ||
          available.success.modelRequests <= security.reserved.modelRequests ||
          available.success.jobMs <= security.reserved.jobMs
        ) {
          securityBudgetExhausted = true;
          partial = true;
          yield* record(job, "review.limited", {
            role,
            code: "SECURITY_RESERVE_HELD",
            reason: "Exploratory security work stopped at the verification reserve.",
          });
          return;
        }
      }
      // Discovery establishes the review scope. Optional rounds stop before they would spend the
      // preparation and reporting window, and the skip is recorded rather than hidden.
      if (
        ["investigation", "challenge"].includes(role) &&
        (yield* reportingReserveHeld(job, role, security))
      ) {
        partial = true;
        yield* record(job, "review.limited", {
          role,
          code: "REPORTING_RESERVE_HELD",
          reason:
            "Remaining review time is reserved for input preparation and the final reporting task.",
          findingIds: [...findingIds],
        });
        return;
      }
      const outcome = yield* runRole(
        job,
        frozen,
        controller.signal,
        role,
        findingIds,
        security,
      ).pipe(Effect.result);
      if (outcome._tag === "Failure") {
        partial = true;
        if (
          security &&
          ["discovery", "investigation"].includes(role) &&
          ["REQUEST_LIMIT", "TIME_LIMIT", "DISPATCHED_TIME_LIMIT"].includes(outcome.failure.code)
        )
          securityBudgetExhausted = true;
        if (active.get(job.id)?.nativeSettlementFailed) {
          stopped = true;
          interrupted = true;
        }
        yield* record(job, "review.limited", { role, code: outcome.failure.code });
      } else {
        partial ||= outcome.success.artifact === null;
        stopped ||= outcome.success.stop;
        interrupted ||= "interrupted" in outcome.success && outcome.success.interrupted === true;
        if (outcome.success.artifact?.role === "discovery") {
          const snapshot = yield* store.getSnapshot(job.snapshotId);
          const discovery = outcome.success.artifact;
          if (!snapshot) return yield* error("NOT_FOUND", "The accepted snapshot is missing.");
          if (
            discovery.unreviewedPaths.length ||
            snapshot.files.some((file) => !discovery.reviewedPaths.includes(file.path))
          ) {
            partial = true;
            yield* record(job, "review.limited", {
              code: "UNREVIEWED_SCOPE",
              reason: "Captured paths remain unreviewed by discovery.",
            });
          }
        }
      }
    });
    const foldPreparation = Effect.gen(function* () {
      if (frozen.secretPreparation.mode !== "closed-model-text-v1") return;
      const summary = yield* frozen.secretPreparation.summary();
      if (summary.state === "partial" || summary.state === "blocked") {
        partial = true;
        yield* record(
          job,
          "review.limited",
          {
            code: "PREPARATION_SCOPE_WITHHELD",
            observationIds: summary.observationIds,
            reason: `Prepared input scope was withheld for ${summary.withheldUnits} of ${summary.observationIds.length} recorded observations. See preparation details for the recorded references.`,
          },
          `preparation-scope:${Result.digest(Result.canonicalJson(summary))}`,
        );
      }
    });
    /**
     * One candidate's chain. Limits, stop state and preparation folds stay shared with the review.
     * A stop observed by another chain only blocks this chain's later roles; work already in flight
     * settles normally so its task, attempt and limit records stay intact.
     */
    const runCandidateChain = (candidate: C.Candidate) =>
      Effect.gen(function* () {
        yield* attemptRole("investigation", [candidate.id]);
        yield* foldPreparation;
        yield* attemptRole("challenge", [candidate.id]);
        yield* foldPreparation;
      });
    const time = yield* remaining(job, undefined, false).pipe(Effect.result);
    const timer =
      time._tag === "Success" ? setTimeout(() => controller.abort(), time.success.jobMs) : null;
    yield* Effect.gen(function* () {
      if (frozen.diagnose && frozen.secretPreparation.mode === "closed-model-text-v1") {
        if (time._tag === "Failure") {
          // The accepted cutoff is already spent. Do not open a fresh full window.
          partial = true;
          yield* record(job, "review.limited", {
            code: "DIAGNOSTIC_FAILED",
            reason: time.failure.message,
          });
        } else {
          const diagnosed = yield* frozen
            .diagnose(controller.signal, time.success)
            .pipe(Effect.result);
          if (diagnosed._tag === "Failure") {
            partial = true;
            yield* record(job, "review.limited", {
              code: "DIAGNOSTIC_FAILED",
              reason: diagnosed.failure.message,
            });
          } else if (diagnosed.success.partial) {
            // A real scanner report was incomplete. An unavailable tool is not this case.
            partial = true;
            yield* record(job, "review.limited", {
              code: "DIAGNOSTIC_PARTIAL",
              reason: "A diagnostic scanner returned partial coverage.",
            });
          }
        }
      }
      if (job.profile.securityMethod === "adapted") {
        const reused = yield* reuseSecurityCoverage(job).pipe(Effect.result);
        if (reused._tag === "Failure") {
          partial = true;
          yield* record(job, "review.limited", {
            code: reused.failure.code,
            reason: reused.failure.message,
          });
        }
        const planned = yield* planSecurity(job).pipe(Effect.result);
        if (planned._tag === "Failure") {
          securityBudgetExhausted = true;
          partial = true;
          yield* record(job, "review.limited", {
            code: planned.failure.code,
            reason: planned.failure.message,
          });
        } else {
          security = planned.success;
          const running = active.get(job.id);
          if (running) running.security = security;
        }
      }
      yield* attemptRole("discovery", []);
      yield* foldPreparation;
      if (
        (yield* store.listCandidates(job.id)).length === 0 &&
        (yield* store.events(job.id)).some((event) => event.type === "diagnostic.leads")
      ) {
        // The lead is investigation input. It still has to be submitted as a candidate
        // before challenge or evidence will accept it.
        yield* attemptRole("investigation", []);
        yield* foldPreparation;
      }
      // Snapshot once after triage; new candidates then use ordinary immutable single-candidate tasks.
      const groups = candidateGroups(yield* store.listCandidates(job.id));
      const primaryIds: C.FindingId[] = [];
      const scheduled: C.Candidate[] = [];
      for (const group of groups) {
        const candidate = group[0]!;
        primaryIds.push(candidate.id);
        yield* record(
          job,
          "candidate.grouped",
          {
            findingId: candidate.id,
            duplicateFindingIds: group.slice(1).map((item) => item.id),
            path: candidate.path,
          },
          `group:${candidate.id}`,
        );
        if (primaryIds.length > 64) {
          partial = true;
          yield* record(job, "review.limited", { code: "CANDIDATE_LIMIT" });
          break;
        }
        scheduled.push(candidate);
      }
      // Each chain is sequential, but separate candidates may investigate and challenge at once.
      // Everything they share (deadline, request budget, reporting reserve, stop state) is unchanged
      // and enforced against the durable store, so overlap only shortens the critical path.
      yield* Effect.forEach(scheduled, runCandidateChain, {
        concurrency: MAX_CONCURRENT_CANDIDATE_CHAINS,
        discard: true,
      });
      // Protection and evidence decisions stay in candidate order so the recorded decision sequence
      // does not depend on which concurrent chain happened to finish first.
      for (const candidate of scheduled) {
        // A protection candidate reuses its investigation task and recorded check sources, so the
        // specialist runs under the same limits and the ordinary check dispatch.
        let protectionTask: C.RoleTask | null = null;
        for (const task of yield* store.listTasks(job.id)) {
          if (task.role !== "investigation") continue;
          const focus = yield* Tools.readTaskFocus(store, task);
          if (focus?.findingIds.length === 1 && focus.findingIds[0] === candidate.id)
            protectionTask = task;
        }
        yield* investigateProtection(job, frozen, protectionTask, candidate);
        const observations = yield* store.listObservations(job.id);
        const relevant: C.ObservationId[] = [];
        for (const observation of observations) {
          const producer = (yield* store.listTasks(job.id)).find(
            (task) => task.id === observation.request.taskId,
          );
          if (
            producer &&
            (yield* Tools.readTaskFocus(store, producer))?.findingIds.includes(candidate.id)
          )
            relevant.push(observation.id);
        }
        const decision = yield* evidence
          .decide(candidate, relevant, candidate.requirementIds)
          .pipe(Effect.provideService(Policy.EvidenceReview, { reviewId: job.id }), Effect.result);
        if (decision._tag === "Failure") {
          partial = true;
          yield* record(job, "finding.limited", {
            findingId: candidate.id,
            code: decision.failure.code,
          });
        } else yield* store.putDecision(job.id, decision.success);
      }
      yield* attemptRole("reporting", primaryIds.slice(0, 64));
      yield* foldPreparation;
      // Tools can register findings after discovery. Retain additions without starting an unbounded paid loop.
      const groupingEvents = yield* store.events(job.id);
      for (const group of candidateGroups(yield* store.listCandidates(job.id))) {
        const primary = group.find((candidate) => primaryIds.includes(candidate.id)) ?? group[0]!;
        const duplicateFindingIds = group
          .filter((candidate) => candidate.id !== primary.id)
          .map((candidate) => candidate.id);
        const previous = groupingEvents.findLast(
          (event) => event.type === "candidate.grouped" && event.payload.findingId === primary.id,
        );
        if (
          !previous ||
          Result.canonicalJson(previous.payload.duplicateFindingIds) !==
            Result.canonicalJson(duplicateFindingIds)
        )
          yield* record(job, "candidate.grouped", {
            findingId: primary.id,
            duplicateFindingIds,
            path: primary.path,
          });
        if (!primaryIds.includes(primary.id)) {
          partial = true;
          yield* record(job, "candidate.limited", {
            findingId: primary.id,
            code: "LATE_CANDIDATE",
            reason:
              "Backend-registered candidate is missing required investigation, challenge, decision and reporting work.",
          });
        }
      }
      if (security && Option.isSome(coverageLedger)) {
        // Backend closure records the real reason. Any still-open unit becomes unfinished work and
        // remains visible; exhaustion cannot masquerade as completed coverage.
        const availableAtClosure = yield* remaining(job, undefined, false).pipe(Effect.result);
        const exhaustedAtClosure =
          availableAtClosure._tag === "Failure" &&
          ["TIME_LIMIT", "REQUEST_LIMIT"].includes(availableAtClosure.failure.code);
        const reportingReserveHeld = groupingEvents.some(
          (event) => event.payload.code === "SECURITY_REPORTING_RESERVE_HELD",
        );
        const taskBudgetExhausted = groupingEvents.some(
          (event) =>
            event.type === "task.limited" &&
            [
              "TIME_LIMIT",
              "REQUEST_LIMIT",
              "DISPATCHED_TIME_LIMIT",
              "DISPATCHED_REQUEST_LIMIT",
            ].includes(String(event.payload.code)),
        );
        const closingJob = yield* store.get(job.id);
        const explicitlyCancelled = closingJob !== null && closingJob.cancellationReason !== null;
        const reason = explicitlyCancelled
          ? "cancelled"
          : securityBudgetExhausted ||
              reportingReserveHeld ||
              exhaustedAtClosure ||
              taskBudgetExhausted
            ? "budget_exhausted"
            : controller.signal.aborted
              ? "cancelled"
              : "complete";
        const closed = yield* coverageLedger.value.close(job.id, reason).pipe(Effect.result);
        if (closed._tag === "Failure") {
          partial = true;
          yield* record(job, "review.limited", {
            code: closed.failure.code,
            reason: closed.failure.message,
          });
        }
      }
      const current = yield* store.get(job.id);
      if (!current) return yield* error("NOT_FOUND", "The accepted review is missing.");
      const final = yield* store.updateJob(job.id, {
        state:
          current.cancellationReason !== null
            ? (active.get(job.id)?.pendingOwned.size ?? 0) > 0
              ? "cancelling"
              : "cancelled"
            : interrupted
              ? "interrupted"
              : partial || stopped || controller.signal.aborted
                ? "partial"
                : "completed",
      });
      yield* record(job, "review.finished", { state: final.state });
      const report = yield* renderer.render(final, "json");
      yield* store.putArtifact({
        id: artifactId(`review-report-${job.id}`),
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "review-report",
        content: { format: "json", content: report.content },
        digest: Result.digest(Result.canonicalJson({ format: "json", content: report.content })),
      });
      yield* store.completeDispatch(job.id, start.sequence);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (timer !== null) clearTimeout(timer);
        }),
      ),
    );
  });
  // Drain observes review-owned pipelines, not retained capacity. A terminal review whose remote
  // stop is still unknown keeps its active slot and pendingOwned task reserved; if drain waited for
  // that acknowledgement (as active.size===0 did) an uncertain dispatch would hang the engine
  // forever. A finished pipeline is therefore drained while retained capacity stays reserved, and
  // only an actual acknowledgement may free it.
  const quiescent = () => [...active.values()].every((running) => running.pipelineFinished);
  const settleIdle = Effect.suspend(() =>
    quiescent() ? Deferred.succeed(idle, undefined) : Effect.void,
  );
  const finish = Effect.fnUntraced(
    function* (job: C.ReviewJob) {
      const running = active.get(job.id);
      if (!running) return;
      running.pipelineFinished = true;
      if (running.pendingOwned.size > 0) {
        yield* settleIdle;
        return;
      }
      const current = yield* store.get(job.id);
      if (current?.state === "cancelling") yield* store.updateJob(job.id, { state: "cancelled" });
      yield* running.execution.secretPreparation.close();
      active.delete(job.id);
      yield* pump().pipe(
        Effect.catch((failure) => Deferred.fail(idle, failure)),
        Effect.asVoid,
      );
    },
    Effect.catch((failure) => Deferred.fail(idle, failure)),
    Effect.asVoid,
  );
  const pump = (): Effect.Effect<void, C.ReviewError> =>
    scheduler.withPermits(1)(
      Effect.gen(function* () {
        while (active.size < 2) {
          const queued = [...waiting.values()].sort(
            (left, right) =>
              Number(right.job.input.mode === "detailed") -
              Number(left.job.input.mode === "detailed"),
          );
          const chosen = queued.find(
            ({ job }) =>
              ![...active.values()].some(
                (running) =>
                  running.job.input.repositoryId === job.input.repositoryId &&
                  running.job.input.mode === job.input.mode,
              ),
          );
          if (!chosen) break;
          if (
            chosen.job.input.mode === "automatic" &&
            queued.some(({ job }) => job.input.mode === "detailed") &&
            active.size >= 1
          )
            break;
          waiting.delete(chosen.job.id);
          const current = yield* store.get(chosen.job.id);
          if (!current || current.cancellationReason !== null || current.state !== "queued") {
            yield* chosen.execution.secretPreparation.close();
            continue;
          }
          const controller = new AbortController();
          active.set(current.id, {
            job: current,
            controller,
            currentTasks: new Set(),
            pendingOwned: new Set(),
            pipelineFinished: false,
            nativeSettlementFailed: false,
            inputStopUnknown: false,
            execution: chosen.execution,
          });
          // Typed failures and unexpected defects both end the job in a recorded terminal state;
          // otherwise a defect would leave it `running` while `finish` reports the engine idle.
          const settle = (code: string) =>
            Effect.gen(function* () {
              const saved = yield* store.get(current.id);
              if (saved)
                yield* store.updateJob(current.id, {
                  state:
                    (active.get(current.id)?.pendingOwned.size ?? 0) > 0
                      ? saved.cancellationReason !== null
                        ? "cancelling"
                        : "interrupted"
                      : saved.cancellationReason !== null
                        ? "cancelled"
                        : "partial",
                });
              yield* record(current, "review.limited", { code });
            });
          const work = runPipeline(current, chosen.execution, controller).pipe(
            Effect.catch((failure) => settle(failure.code)),
            Effect.catchDefect((defect) =>
              Effect.logError("Review pipeline defect", defect).pipe(
                Effect.andThen(settle("INTERNAL_DEFECT")),
              ),
            ),
            Effect.ensuring(finish(current)),
          );
          yield* Effect.forkIn(work, scope);
        }
        if (quiescent()) yield* Deferred.succeed(idle, undefined);
      }),
    );
  const enqueue = Effect.fnUntraced(function* (job: C.ReviewJob, frozen: FrozenExecution) {
    yield* scheduler.withPermits(1)(
      Effect.gen(function* () {
        if (waiting.has(job.id) || active.has(job.id)) return;
        // A retained job can keep the engine non-empty after drain completed. New accepted work
        // reopens the idle gate before it is queued so a later drain observes this generation.
        if (yield* Deferred.isDone(idle)) idle = Deferred.makeUnsafe<void, C.ReviewError>();
        waiting.set(job.id, { job, execution: frozen });
      }),
    );
    yield* pump();
  });
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      for (const running of active.values()) running.controller.abort();
      for (const queued of waiting.values()) yield* queued.execution.secretPreparation.close();
    }),
  );
  const inspect = Effect.fn("AutomatedReviewService.inspect")(function* (
    reviewId: C.ReviewId,
    raw: C.ReviewPrincipal,
  ) {
    const principal = yield* strict(C.ReviewPrincipal, raw);
    const job = yield* store.get(yield* strict(C.ReviewId, reviewId));
    if (!job) return yield* error("NOT_FOUND", "The review does not exist.");
    yield* authorize(principal, job.input.repositoryId, "read");
    return yield* publicJob(job);
  });
  const list = Effect.fn("AutomatedReviewService.list")(function* (
    raw: C.ReviewPrincipal,
    cursor: string | null,
    limit: number,
  ) {
    const principal = yield* strict(C.ReviewPrincipal, raw);
    if (!principal.id.trim() || !principal.scopes.includes("read"))
      return yield* error("FORBIDDEN", "This session cannot read review history.");
    if (cursor !== null && (cursor.length > 512 || /[\r\n\0]/.test(cursor)))
      return yield* error("INVALID_INPUT", "The history cursor is invalid.");
    const page = yield* store.listJobs({ repositoryIds: principal.repositories, cursor, limit });
    return { ...page, jobs: yield* Effect.forEach(page.jobs, publicJob) };
  });
  const findings = Effect.fn("AutomatedReviewService.findings")(function* (
    reviewId: C.ReviewId,
    principal: C.ReviewPrincipal,
  ) {
    const inspected = yield* inspect(reviewId, principal);
    const job = yield* store.get(inspected.id);
    if (!job) return yield* error("NOT_FOUND", "The review does not exist.");
    const decisions = yield* strict(
      Schema.Array(C.FindingDecision),
      publicValue(yield* store.listDecisions(job.id), yield* rootsFor(job)),
    );
    return yield* strict(
      Schema.Array(C.ReviewFinding),
      yield* Effect.forEach(decisions, (decision) =>
        Reproducing.fromDecision(store, job, decision).pipe(
          Effect.map((reproducingTest) => ({
            ...decision,
            ...(reproducingTest ? { reproducingTest } : {}),
          })),
        ),
      ),
    );
  });
  const events = (reviewId: C.ReviewId, principal: C.ReviewPrincipal, afterSequence: number) =>
    Stream.fromEffect(
      Effect.gen(function* () {
        const job = yield* inspect(reviewId, principal);
        if (!Number.isSafeInteger(afterSequence) || afterSequence < 0)
          return yield* error("INVALID_INPUT", "The event sequence is invalid.");
        const recorded = (yield* store.events(job.id)).filter(
          (event) => event.sequence > afterSequence,
        );
        return yield* strict(
          Schema.Array(C.ReviewEvent),
          publicValue(recorded, yield* rootsFor(job)),
        );
      }),
    ).pipe(Stream.flatMap(Stream.fromIterable));
  const evidenceRead = Effect.fn("AutomatedReviewService.evidence")(function* (
    reviewId: C.ReviewId,
    requestedArtifact: C.ArtifactId,
    principal: C.ReviewPrincipal,
  ) {
    const job = yield* inspect(reviewId, principal);
    yield* authorize(principal, job.input.repositoryId, "evidence");
    const artifact = yield* store.getArtifact(yield* strict(C.ArtifactId, requestedArtifact));
    if (
      !artifact ||
      (artifact.reviewId !== null && artifact.reviewId !== job.id) ||
      ![job.snapshotId, job.baseSnapshotId].includes(artifact.snapshotId)
    )
      return yield* error("FORBIDDEN", "This artifact does not belong to the authorized review.");
    return yield* strict(C.PublicReviewArtifact, publicValue(artifact, yield* rootsFor(job)));
  });
  const prepareRequirements = Effect.fn("AutomatedReviewService.prepareRequirements")(function* (
    raw: C.ReviewPreparationInput,
    rawPrincipal: C.ReviewPrincipal,
  ) {
    const input = yield* strict(C.ReviewPreparationInput, raw);
    const principal = yield* strict(C.ReviewPrincipal, rawPrincipal);
    yield* authorize(principal, input.repositoryId, "read");
    yield* authorize(principal, input.repositoryId, "evidence");
    if (
      new Set(input.sourceIds).size !== input.sourceIds.length ||
      [input.input.baseRef, input.input.headRef].some((ref) => !ref.trim() || ref.length > 512)
    )
      return yield* error("INVALID_INPUT", "The registered requirement selection is invalid.");
    const mappings = yield* Effect.forEach(input.sourceIds, (sourceId) =>
      registeredSources
        .resolve(input.repositoryId, sourceId)
        .pipe(
          Effect.flatMap((mapping) =>
            mapping
              ? Effect.succeed({ sourceId, ...mapping })
              : Effect.fail(
                  error("SOURCE_DENIED", "The selected registered document is unavailable."),
                ),
          ),
        ),
    );
    // Capture once, then read these immutable bytes. Returning commits pins all later Create retries.
    const captured = yield* snapshots.capture(input.repositoryId, input.input, [], []);
    const current = captured.snapshot;
    if (!current.headCommit)
      return yield* error(
        "SOURCE_DENIED",
        "Committed requirement preparation requires a resolved submitted commit.",
      );
    const requirements = yield* Effect.forEach(mappings, (mapping) =>
      Effect.gen(function* () {
        const file = current.files.find(
          (file) => file.path === mapping.path && file.kind === "file",
        );
        if (!file)
          return yield* error(
            "SOURCE_DENIED",
            "The registered document is not an ordinary submitted file.",
          );
        const artifact = yield* source.read(current.id, mapping.path);
        if (typeof artifact.content.text !== "string")
          return yield* error(
            "SOURCE_DENIED",
            "The registered document must be complete UTF-8 text.",
          );
        const bytes = Buffer.from(artifact.content.text, "utf8");
        const digest = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
        if (digest !== file.digest)
          return yield* error(
            "SOURCE_DENIED",
            "The complete registered document does not match its captured manifest.",
          );
        const document = yield* Effect.try({
          try: () => Policy.decodeRegisteredDocument(bytes),
          catch: () =>
            error(
              "INVALID_INPUT",
              "The registered normative document is invalid or exceeds its bound.",
            ),
        });
        return {
          id: document.id,
          source: mapping.sourceId,
          revision: current.headCommit!,
          digest,
          text: artifact.content.text,
        };
      }),
    );
    if (new Set(requirements.map((ref) => ref.id)).size !== requirements.length)
      return yield* error("INVALID_INPUT", "Registered document identities must be distinct.");
    return {
      input: {
        kind: "committed" as const,
        baseRef: current.baseCommit,
        headRef: current.headCommit,
      },
      requirements,
    };
  });
  const create = Effect.fn("AutomatedReviewService.create")(function* (
    raw: C.CreateReviewInput,
    rawPrincipal: C.ReviewPrincipal,
    key: string,
  ) {
    const input = yield* strict(C.CreateReviewInput, raw);
    const principal = yield* strict(C.ReviewPrincipal, rawPrincipal);
    yield* authorize(principal, input.repositoryId, "create");
    if (
      !key.trim() ||
      key.length > 512 ||
      !input.repositoryId.trim() ||
      input.requirements.length > 64 ||
      new Set(input.requirements.map((ref) => ref.id)).size !== input.requirements.length ||
      Buffer.byteLength(Result.canonicalJson(input)) > 1024 * 1024 ||
      input.exclusions.some((path) => !Runner.safePath(path))
    )
      return yield* error(
        "INVALID_INPUT",
        "The review request exceeds its bounds or has duplicate requirement identities.",
      );
    const requestDigest = Result.digest(Result.canonicalJson({ principalId: principal.id, input }));
    const receipt = yield* store.findReceipt(principal.id, key);
    if (receipt) {
      if (receipt.requestDigest !== requestDigest)
        return yield* error("conflict", "The idempotency key has a different request.");
      const original = yield* store.get(receipt.reviewId);
      if (!original) return yield* error("NOT_FOUND", "The accepted review is missing.");
      return yield* publicJob(original);
    }
    if (input.targetProfileId !== null) {
      if (!isTargetProfileId(input.targetProfileId) || Option.isNone(targetRegistry))
        return yield* Targets.targetError();
      const target = yield* targetRegistry.value.get(input.targetProfileId);
      if (target.profile.id !== input.targetProfileId || target.repositoryId !== input.repositoryId)
        return yield* Targets.targetError();
    }
    const profile = yield* strict(
      C.ReviewProfile,
      yield* profiles.resolve(input.profileId, input.profileVersion),
    );
    if (
      profile.id !== input.profileId ||
      profile.version !== input.profileVersion ||
      Object.values(profile.routes).some(
        (route) =>
          Object.keys(route.options).length > 0 ||
          !route.model.trim() ||
          route.model.length > 512 ||
          /[\r\n\0]/.test(route.model) ||
          (route.fallback &&
            (Object.keys(route.fallback.options).length > 0 || !route.fallback.model.trim())),
      )
    )
      return yield* error("PROFILE_INVALID", "The exact saved profile or route is unavailable.");
    const trusted = Object.values(profile.routes).some(
      (route) =>
        route.nativeContract === "native-trusted-host-v1" ||
        route.fallback?.nativeContract === "native-trusted-host-v1",
    );
    if (trusted !== (input.nativeContractIntent === "native-trusted-host-v1"))
      return yield* error(
        "NATIVE_CONTRACT_INTENT",
        "Review start intent must match the selected profile's native contract.",
      );
    const cap = Store.effectiveLimits({ input, profile });
    if (
      input.limits &&
      Object.entries(input.limits).some(
        ([name, value]) =>
          value > profile.limits[name as keyof C.ReviewLimits] ||
          value > cap[name as keyof C.ReviewLimits],
      )
    )
      return yield* error(
        "LIMITS_EXCEEDED",
        "Requested limits may lower the saved profile limits, never raise them.",
      );
    const captured = yield* snapshots.capture(
      input.repositoryId,
      input.input,
      input.requirements,
      input.exclusions,
    );
    yield* store.putSnapshot(captured.baseSnapshot);
    yield* store.putSnapshot(captured.snapshot);
    const proposed: C.ReviewJob = {
      id: id(NodeCrypto.randomUUID()),
      state: "queued",
      input: structuredClone(input),
      profile: structuredClone(profile),
      snapshotId: captured.snapshot.id,
      baseSnapshotId: captured.baseSnapshot.id,
      cancellationReason: null,
    };
    const accepted = yield* store.accept(proposed, principal.id, key, requestDigest);
    if (accepted.id !== proposed.id) return yield* publicJob(accepted);
    // Acceptance is a durable receipt, not a second pipeline dispatch. Acknowledge its legacy outbox row explicitly.
    if (yield* store.claimDispatch(accepted.id, 1)) yield* store.completeDispatch(accepted.id, 1);
    yield* record(
      accepted,
      "dispatch.acknowledged",
      { sequence: 1, type: "review.accepted", meaning: "informational acceptance" },
      "acceptance-information",
    );
    yield* Policy.freezeRequirements(accepted).pipe(
      Effect.provideService(Store.ReviewStore, store),
      Effect.provideService(Source.SourceAccess, source),
      Effect.provideService(Policy.RegisteredRequirementSources, registeredSources),
    );
    const frozen = yield* execution.select(accepted, null).pipe(Effect.result);
    if (
      frozen._tag === "Failure" ||
      !frozen.success.identity.trim() ||
      frozen.success.identity.length > 512 ||
      /[\r\n\0/\\]/.test(frozen.success.identity)
    ) {
      if (frozen._tag === "Success") yield* frozen.success.secretPreparation.close();
      yield* record(accepted, "review.limited", {
        code: frozen._tag === "Failure" ? frozen.failure.code : "EXECUTION_CONFIGURATION_INVALID",
      });
      return yield* publicJob(yield* store.updateJob(accepted.id, { state: "partial" }));
    }
    yield* Effect.gen(function* () {
      yield* record(
        accepted,
        "execution.selected",
        { identity: frozen.success.identity },
        "execution-selection",
      );
      yield* store.appendNext(accepted.id, {
        type: "review.start",
        handler: "dispatch",
        intentId: "review-pipeline",
        at: new Date().toISOString(),
        payload: { operation: "review.pipeline", executionIdentity: frozen.success.identity },
      });
      yield* enqueue(accepted, frozen.success);
    }).pipe(Effect.onError(() => frozen.success.secretPreparation.close()));
    return yield* publicJob(accepted);
  });
  const cancel = Effect.fn("AutomatedReviewService.cancel")(function* (
    reviewId: C.ReviewId,
    rawPrincipal: C.ReviewPrincipal,
    reason: string,
  ) {
    const principal = yield* strict(C.ReviewPrincipal, rawPrincipal);
    const requestedId = yield* strict(C.ReviewId, reviewId);
    const owned = active.get(requestedId);
    let acceptedOwnedStop = false;
    if (owned) {
      // The accepted immutable repository grants only stopping this already-owned active entry.
      // Stop before a database read can queue behind completion; durable authority still follows.
      yield* authorize(principal, owned.job.input.repositoryId, "cancel");
      if (!reason.trim() || Buffer.byteLength(reason) > 8192)
        return yield* error("INVALID_INPUT", "A bounded cancellation reason is required.");
      if (active.get(requestedId) === owned) {
        owned.controller.abort();
        acceptedOwnedStop = true;
      }
    }
    const job = yield* store.get(requestedId);
    if (!job) return yield* error("NOT_FOUND", "The review does not exist.");
    yield* authorize(principal, job.input.repositoryId, "cancel");
    if (!reason.trim() || Buffer.byteLength(reason) > 8192)
      return yield* error("INVALID_INPUT", "A bounded cancellation reason is required.");
    if (!acceptedOwnedStop && !["queued", "running", "cancelling"].includes(job.state))
      return yield* publicJob(job);
    const current = active.get(job.id);
    const running = acceptedOwnedStop ? (current === owned ? current : undefined) : current;
    // Finish this accepted owned stop durably even if its pipeline finalized during the read.
    // Previously saved reports and completed attempts keep their original facts.
    // Authorized cancellation stops new effects while its durable state/event writes wait.
    running?.controller.abort();
    yield* store.updateJob(job.id, {
      state: running ? "cancelling" : "cancelled",
      cancellationReason: reason,
    });
    yield* record(job, "review.cancel-requested", { reason });
    // Finish may have read the pre-cancellation state while this durable write waited.
    // The captured owner remains authoritative for its finished/acknowledged resources.
    if (running?.pipelineFinished && running.pendingOwned.size === 0) {
      yield* store.updateJob(job.id, { state: "cancelled" });
      if (active.get(job.id) === running) yield* finish(job);
    }
    const queued = waiting.get(job.id);
    waiting.delete(job.id);
    if (queued) yield* queued.execution.secretPreparation.close();
    yield* pump();
    return yield* publicJob((yield* store.get(job.id))!);
  });
  const dispatchPending = Effect.fn("AutomatedReviewService.dispatchPending")(function* () {
    let cursor: string | null = null;
    do {
      const page: C.ReviewPageResult = yield* store.listJobs({ cursor, limit: 200 });
      for (const job of page.jobs) {
        if (active.has(job.id) || waiting.has(job.id) || !["queued", "running"].includes(job.state))
          continue;
        const events = yield* store.events(job.id);
        const start = events.find(
          (event) =>
            event.type === "review.start" &&
            event.payload.handler === "dispatch" &&
            event.payload.operation === "review.pipeline",
        );
        // Legacy pending events never supply paid-work authority. Any earlier task dispatch requires reconciliation.
        if (!start) continue;
        if (
          events.some(
            (event) => event.type === "task.dispatch" || event.type === "model.request-reserved",
          ) ||
          (yield* store.listAttempts(job.id)).length > 0
        ) {
          const tasks = yield* store.listTasks(job.id);
          const attempts = yield* store.listAttempts(job.id);
          for (const intent of events.filter(
            (event) => event.type === "task.dispatch" && event.payload.handler === "dispatch",
          )) {
            const task = tasks.find((task) => task.id === intent.payload.taskId);
            const attempt = attempts.find(
              (attempt) => attempt.id === intent.payload.attemptId && attempt.taskId === task?.id,
            );
            if (
              task &&
              attempt &&
              attempt.state === "running" &&
              attempt.requestDigest === Result.digest(Result.canonicalJson(task))
            )
              yield* store.putAttempt({ ...attempt, state: "uncertain", remoteStop: "unknown" });
          }
          yield* store.updateJob(job.id, { state: "interrupted" });
          yield* record(job, "review.limited", { code: "DISPATCH_RECONCILIATION" });
          continue;
        }
        const identity = start.payload.executionIdentity;
        if (typeof identity !== "string") {
          yield* store.updateJob(job.id, { state: "partial" });
          continue;
        }
        const frozen = yield* execution.select(job, identity);
        if (frozen.identity !== identity) {
          yield* frozen.secretPreparation.close();
          return yield* error(
            "EXECUTION_CONFIGURATION_INVALID",
            "The original execution configuration cannot be substituted.",
          );
        }
        yield* enqueue(job, frozen).pipe(Effect.onError(() => frozen.secretPreparation.close()));
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
  });
  return AutomatedReviewService.of({
    create,
    inspect,
    list,
    findings,
    secretPreparation: (reviewId, principal) =>
      inspect(reviewId, principal).pipe(Effect.andThen(preparationStore.summary(reviewId))),
    events,
    evidence: evidenceRead,
    prepareRequirements,
    cancel,
    dispatchPending,
    drain: () => Deferred.await(idle),
    export: (reviewId, principal, format, projection = "original") =>
      Effect.gen(function* () {
        yield* inspect(reviewId, principal);
        const job = yield* store.get(reviewId);
        if (!job) return yield* error("NOT_FOUND", "The review does not exist.");
        return yield* projection === "prepared-view-v1"
          ? renderer.renderPreparedView(job, format)
          : renderer.render(job, format);
      }),
  });
});
export const layer = Layer.effect(AutomatedReviewService, make);
