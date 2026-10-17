import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Store from "./ReviewStore.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Source from "./SourceAccess.ts";
import * as Policy from "./EvidencePolicy.ts";
import * as Reports from "./ReportRenderer.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Worker from "./worker/ManagedWorker.ts";
import * as Result from "./worker/VitestResult.ts";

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
      owned?: Runner.OwnedResourceSink,
    ) => Effect.Effect<C.RunnerResult, C.ReviewError, Runner.RequestBudget>;
  }
>()("t3/review/RunnerDispatch") {}
export interface FrozenExecution {
  readonly identity: string;
  readonly worker: Worker.ManagedWorker["Service"];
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
    readonly findings: (
      id: C.ReviewId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<ReadonlyArray<C.FindingDecision>, C.ReviewError>;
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
const id = Schema.decodeUnknownSync(C.ReviewId);
const artifactId = Schema.decodeUnknownSync(C.ArtifactId);
const taskId = Schema.decodeUnknownSync(C.TaskId);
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
  return [...groups.values()];
};
const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const snapshots = yield* Snapshots.SnapshotService;
  const profiles = yield* Profiles;
  const source = yield* Source.SourceAccess;
  const registeredSources = yield* Policy.RegisteredRequirementSources;
  const dispatch = yield* RunnerDispatch;
  const execution = yield* ExecutionSelection;
  const evidence = yield* Policy.EvidencePolicy;
  const renderer = yield* Reports.ReportRenderer;
  const rootsFor = (job: C.ReviewJob) =>
    Effect.all([store.getSnapshot(job.snapshotId), store.getSnapshot(job.baseSnapshotId)]).pipe(
      Effect.map((values) => values.flatMap((value) => (value ? [value.root] : []))),
    );
  const publicJob = (job: C.ReviewJob) =>
    rootsFor(job).pipe(Effect.flatMap((roots) => strict(C.ReviewJob, publicValue(job, roots))));
  const budget = yield* Runner.RequestBudget.pipe(
    Effect.provide(requestBudgetLayer),
    Effect.provideService(Store.ReviewStore, store),
  );
  const scope = yield* Effect.scope;
  const scheduler = yield* Semaphore.make(1);
  const waiting = new Map<C.ReviewId, { job: C.ReviewJob; execution: FrozenExecution }>();
  const active = new Map<C.ReviewId, { job: C.ReviewJob; controller: AbortController }>();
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
  ) {
    const events = yield* store.events(job.id);
    const limits = Store.effectiveLimits(job);
    const accepted = events.find((event) => event.type === "review.accepted");
    const jobMs = limits.jobMs - Math.max(0, Date.now() - Date.parse(accepted?.at ?? ""));
    const started = task
      ? events.find((event) => event.type === "task.dispatch" && event.payload.taskId === task.id)
      : null;
    const taskMs = started
      ? task!.remaining.taskMs - Math.max(0, Date.now() - Date.parse(started.at))
      : limits.taskMs;
    const requests = events.filter((event) => event.type === "model.request-reserved").length;
    if (!Number.isFinite(jobMs) || jobMs <= 0 || taskMs <= 0)
      return yield* error("TIME_LIMIT", "The review or task time limit is exhausted.");
    if (needsModelRequest && requests >= limits.modelRequests)
      return yield* error("REQUEST_LIMIT", "The review model request limit is exhausted.");
    return {
      ...limits,
      jobMs: Math.max(1, jobMs),
      taskMs: Math.max(1, Math.min(jobMs, taskMs, 300000)),
      modelRequests: Math.max(1, limits.modelRequests - requests),
    };
  });
  const contextGrants = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    findingIds: ReadonlyArray<C.FindingId>,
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
    for (const event of yield* store.events(job.id)) {
      if (
        event.type === "task.completed" &&
        applicableTasks.includes(event.payload.taskId as C.TaskId) &&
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
      const available = yield* remaining(job, task, false);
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
  const runTask = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    frozen: FrozenExecution,
    signal: AbortSignal,
    role: C.ReviewRole,
    findingIds: ReadonlyArray<C.FindingId>,
    purpose: "initial" | "repair" | "fallback",
    route: C.RouteAssignment,
    repairDeadline?: number,
  ) {
    const limits = yield* remaining(job);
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
      contextArtifactIds: yield* contextGrants(job, findingIds),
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
    const intent = yield* store.appendNext(job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      intentId: `task:${task.id}`,
      at: new Date().toISOString(),
      payload: {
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
    const tools = yield* Tools.ReviewTools.pipe(
      Effect.provide(Tools.layer),
      Effect.provideService(Store.ReviewStore, store),
      Effect.provideService(Source.SourceAccess, source),
      Effect.provideService(Tools.CheckDispatch, {
        dispatch: (request) => runCheck(job, frozen, signal, request),
      }),
    );
    const result = yield* dispatch
      .run(task, tools, signal)
      .pipe(Effect.provideService(Runner.RequestBudget, budget), Effect.result);
    yield* store.completeDispatch(job.id, intent.sequence);
    if (result._tag === "Failure") {
      const paid = (yield* store.events(job.id)).some(
        (event) => event.type === "model.request-reserved" && event.payload.taskId === task.id,
      );
      yield* store.putAttempt({
        ...attempt,
        state: result.failure.retry === "uncertain" ? "uncertain" : "failed",
        remoteStop: paid ? "unknown" : "confirmed",
      });
      yield* record(job, "task.limited", {
        taskId: task.id,
        role,
        code: result.failure.code,
        reason: result.failure.message,
        remoteStop: paid ? "unknown" : "confirmed",
      });
      return {
        artifact: null,
        failure: result.failure,
        deadline: Date.parse(intent.at) + task.remaining.taskMs,
        stop:
          result.failure.retry === "uncertain" ||
          (paid && result.failure.code !== "DISPATCHED_INVALID_OUTPUT"),
      };
    }
    const output = yield* strict(C.RunnerResult, result.success);
    if (output.actualConnectionId !== task.route.connectionId)
      return yield* error("INVALID_OUTPUT", "The runner used an unassigned connection.");
    if (
      output.status !== "completed" ||
      output.artifact === null ||
      output.remoteStop !== "confirmed"
    ) {
      yield* store.putAttempt({
        ...attempt,
        state:
          output.status === "uncertain" || output.remoteStop === "unknown"
            ? "uncertain"
            : output.status === "cancelled"
              ? "cancelled"
              : "failed",
        remoteStop: output.remoteStop,
      });
      yield* record(job, "task.limited", {
        taskId: task.id,
        role,
        code: output.status === "uncertain" ? "UNCERTAIN_DISPATCH" : "RUNNER_INCOMPLETE",
        actualConnectionId: output.actualConnectionId,
        actualModel: output.actualModel,
        usage: output.usage,
        remoteStop: output.remoteStop,
      });
      return {
        artifact: null,
        failure: null,
        deadline: Date.parse(intent.at) + task.remaining.taskMs,
        stop: output.remoteStop === "unknown" || output.status === "cancelled",
      };
    }
    const validated = yield* Tools.validateFocusedArtifact(store, task, output.artifact).pipe(
      Effect.result,
    );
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
        deadline: Date.parse(intent.at) + task.remaining.taskMs,
        stop: false,
      };
    }
    const outputId = artifactId(`role-output-${task.id}`);
    yield* store.putArtifact({
      id: outputId,
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: "role-artifact",
      content: Schema.decodeUnknownSync(C.JsonObject)(validated.success),
      digest: Result.digest(Result.canonicalJson(validated.success)),
    });
    yield* store.putAttempt({ ...attempt, state: "completed", remoteStop: output.remoteStop });
    yield* record(job, "task.completed", {
      taskId: task.id,
      role,
      artifactId: outputId,
      requestedConnectionId: task.route.connectionId,
      requestedModel: task.route.model,
      actualConnectionId: output.actualConnectionId,
      actualModel: output.actualModel,
      usage: output.usage,
      remoteStop: output.remoteStop,
    });
    return {
      artifact: validated.success,
      failure: null,
      deadline: Date.parse(intent.at) + task.remaining.taskMs,
      stop: false,
    };
  });
  const runRole = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    frozen: FrozenExecution,
    signal: AbortSignal,
    role: C.ReviewRole,
    findingIds: ReadonlyArray<C.FindingId>,
  ) {
    const route = job.profile.routes[role];
    let outcome = yield* runTask(job, frozen, signal, role, findingIds, "initial", route);
    if (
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
        outcome.deadline,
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
        outcome.deadline,
      );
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
    const attemptRole = Effect.fnUntraced(function* (
      role: C.ReviewRole,
      findingIds: ReadonlyArray<C.FindingId>,
    ) {
      if (stopped || controller.signal.aborted) {
        partial = true;
        return;
      }
      const outcome = yield* runRole(job, frozen, controller.signal, role, findingIds).pipe(
        Effect.result,
      );
      if (outcome._tag === "Failure") {
        partial = true;
        yield* record(job, "review.limited", { role, code: outcome.failure.code });
      } else {
        partial ||= outcome.success.artifact === null;
        stopped ||= outcome.success.stop;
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
    const time = yield* remaining(job).pipe(Effect.result);
    const timer =
      time._tag === "Success" ? setTimeout(() => controller.abort(), time.success.jobMs) : null;
    yield* Effect.gen(function* () {
      yield* attemptRole("discovery", []);
      const groups = candidateGroups(yield* store.listCandidates(job.id));
      const primaryIds: C.FindingId[] = [];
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
        yield* attemptRole("investigation", [candidate.id]);
        yield* attemptRole("challenge", [candidate.id]);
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
      const current = yield* store.get(job.id);
      if (!current) return yield* error("NOT_FOUND", "The accepted review is missing.");
      const final = yield* store.updateJob(job.id, {
        state:
          current.cancellationReason !== null
            ? "cancelled"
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
  const finish = Effect.fnUntraced(function* (job: C.ReviewJob) {
    active.delete(job.id);
    yield* pump().pipe(
      Effect.catch((failure) => Deferred.fail(idle, failure)),
      Effect.asVoid,
    );
  });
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
          if (!current || current.cancellationReason !== null || current.state !== "queued")
            continue;
          const controller = new AbortController();
          active.set(current.id, { job: current, controller });
          const work = runPipeline(current, chosen.execution, controller).pipe(
            Effect.catch((failure) =>
              Effect.gen(function* () {
                const saved = yield* store.get(current.id);
                if (saved)
                  yield* store.updateJob(current.id, {
                    state: saved.cancellationReason !== null ? "cancelled" : "partial",
                  });
                yield* record(current, "review.limited", { code: failure.code });
              }),
            ),
            Effect.ensuring(finish(current)),
          );
          yield* Effect.forkIn(work, scope);
        }
        if (active.size === 0 && waiting.size === 0) yield* Deferred.succeed(idle, undefined);
      }),
    );
  const enqueue = Effect.fnUntraced(function* (job: C.ReviewJob, frozen: FrozenExecution) {
    yield* scheduler.withPermits(1)(
      Effect.sync(() => {
        if (waiting.has(job.id) || active.has(job.id)) return;
        if (waiting.size === 0 && active.size === 0)
          idle = Deferred.makeUnsafe<void, C.ReviewError>();
        waiting.set(job.id, { job, execution: frozen });
      }),
    );
    yield* pump();
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const running of active.values()) running.controller.abort();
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
    const job = yield* inspect(reviewId, principal);
    return yield* strict(
      Schema.Array(C.FindingDecision),
      publicValue(yield* store.listDecisions(job.id), yield* rootsFor(job)),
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
      yield* record(accepted, "review.limited", {
        code: frozen._tag === "Failure" ? frozen.failure.code : "EXECUTION_CONFIGURATION_INVALID",
      });
      return yield* publicJob(yield* store.updateJob(accepted.id, { state: "partial" }));
    }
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
    return yield* publicJob(accepted);
  });
  const cancel = Effect.fn("AutomatedReviewService.cancel")(function* (
    reviewId: C.ReviewId,
    rawPrincipal: C.ReviewPrincipal,
    reason: string,
  ) {
    const principal = yield* strict(C.ReviewPrincipal, rawPrincipal);
    const job = yield* store.get(yield* strict(C.ReviewId, reviewId));
    if (!job) return yield* error("NOT_FOUND", "The review does not exist.");
    yield* authorize(principal, job.input.repositoryId, "cancel");
    if (!reason.trim() || Buffer.byteLength(reason) > 8192)
      return yield* error("INVALID_INPUT", "A bounded cancellation reason is required.");
    if (!["queued", "running", "cancelling"].includes(job.state)) return yield* publicJob(job);
    const running = active.get(job.id);
    const cancelled = yield* store.updateJob(job.id, {
      state: running ? "cancelling" : "cancelled",
      cancellationReason: reason,
    });
    yield* record(job, "review.cancel-requested", { reason });
    running?.controller.abort();
    waiting.delete(job.id);
    yield* pump();
    return yield* publicJob(cancelled);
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
        if (frozen.identity !== identity)
          return yield* error(
            "EXECUTION_CONFIGURATION_INVALID",
            "The original execution configuration cannot be substituted.",
          );
        yield* enqueue(job, frozen);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);
  });
  return AutomatedReviewService.of({
    create,
    inspect,
    list,
    findings,
    events,
    evidence: evidenceRead,
    prepareRequirements,
    cancel,
    dispatchPending,
    drain: () => Deferred.await(idle),
    export: (reviewId, principal, format) =>
      Effect.gen(function* () {
        yield* inspect(reviewId, principal);
        const job = yield* store.get(reviewId);
        if (!job) return yield* error("NOT_FOUND", "The review does not exist.");
        return yield* renderer.render(job, format);
      }),
  });
});
export const layer = Layer.effect(AutomatedReviewService, make);
