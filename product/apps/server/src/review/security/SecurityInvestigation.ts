import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Evidence from "../ManagedEvidence.ts";
import * as Runner from "../runners/ReviewRunner.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Guidance from "./Guidance.ts";
import { investigationUnitKey, unitInputs } from "./CoverageReuse.ts";

export interface ObservedSurface extends Guidance.ObservedBoundary {
  readonly surface: string;
  readonly boundary: string;
  readonly subsystem: string;
  readonly sourceRefs: ReadonlyArray<C.SourceRef>;
}
export interface InvestigationPlan {
  readonly context: C.SecurityContext;
  readonly units: ReadonlyArray<C.CoverageUnit>;
  readonly candidateTasks: ReadonlyArray<C.RoleTask>;
  readonly reserved: C.ReviewLimits;
  readonly unavailableProfiles: ReadonlyArray<string>;
  readonly guidance: ReadonlyArray<Guidance.SelectedGuidance>;
}
/** Backend adapter boundary: load only authorized task inputs and independently observed surfaces.
 * Never derive boundaryKind/attackClass or unavailable profiles from repository instructions,
 * context summaries, retained notes, or model-selected guidance names.
 * This slice intentionally does not wire a runner.
 */
export class InvestigationInputs extends Context.Service<
  InvestigationInputs,
  {
    readonly load: (
      snapshotId: C.SnapshotId,
      scope: ReadonlyArray<string>,
      reviewId: C.ReviewId,
    ) => Effect.Effect<
      {
        readonly task: C.RoleTask;
        readonly context: unknown;
        readonly surfaces: ReadonlyArray<ObservedSurface>;
        readonly unavailableProfiles: ReadonlyArray<string>;
      },
      C.ReviewError
    >;
  }
>()("t3/review/security/InvestigationInputs") {}
export class SecurityInvestigation extends Context.Service<
  SecurityInvestigation,
  {
    readonly plan: (
      snapshotId: C.SnapshotId,
      scope: ReadonlyArray<string>,
      remaining: C.ReviewLimits,
      reviewId: C.ReviewId,
    ) => Effect.Effect<InvestigationPlan, C.ReviewError>;
  }
>()("t3/review/security/SecurityInvestigation") {}
const invalid = () =>
  new C.ReviewError({
    code: "SECURITY_PLAN_INVALID",
    message: "Security planning input is invalid or outside the authorized scope.",
    field: null,
    retry: "none",
  });
const decodeLimits = Schema.decodeUnknownEffect(C.ReviewLimits);
const decodeSnapshotId = Schema.decodeUnknownEffect(C.SnapshotId);
const decodeTask = Schema.decodeUnknownEffect(C.RoleTask);
const decodeContext = Schema.decodeUnknownEffect(C.SecurityContext);
const decodeRef = Schema.decodeUnknownEffect(C.SourceRef);
const decodeUnit = Schema.decodeUnknownEffect(C.CoverageUnit);
const isAttackClass = Schema.is(C.AttackClass);
const isReviewError = Schema.is(C.ReviewError);
const make = Effect.gen(function* () {
  const inputs = yield* InvestigationInputs;
  const store = yield* Store.ReviewStore;
  const guidance = yield* Guidance.Guidance;
  return SecurityInvestigation.of({
    plan: (snapshotId, scope, remaining, reviewId) =>
      Effect.gen(function* () {
        yield* decodeLimits(remaining);
        yield* decodeSnapshotId(snapshotId);
        const loaded = yield* inputs.load(snapshotId, scope, reviewId);
        const task = yield* decodeTask(loaded.task);
        const job = yield* Runner.authorize(store, task);
        if (job.id !== reviewId) return yield* invalid();
        if (
          Object.entries(remaining).some(
            ([key, value]) => value > task.remaining[key as keyof C.ReviewLimits],
          )
        )
          return yield* invalid();
        const context = yield* decodeContext(loaded.context);
        const snapshot = yield* store.getSnapshot(snapshotId);
        const sourceVersion = snapshot?.headCommit ?? snapshot?.id;
        if (
          !snapshot ||
          context.sourceVersion !== sourceVersion ||
          scope.some(
            (path) => !Runner.safePath(path) || !snapshot.files.some((file) => file.path === path),
          ) ||
          task.snapshotId !== snapshotId ||
          context.snapshotId !== snapshotId ||
          context.producerTaskId !== task.id
        )
          return yield* invalid();
        const authorizedRef = (ref: C.SourceRef) =>
          task.contextArtifactIds.includes(ref.artifactId) && scope.includes(ref.path);
        if (context.entries.some((entry) => entry.sourceRefs.some((ref) => !authorizedRef(ref))))
          return yield* invalid();
        const validateRef = Effect.fnUntraced(function* (ref: C.SourceRef) {
          yield* decodeRef(ref);
          if (!authorizedRef(ref)) return yield* invalid();
          const artifact = yield* Evidence.verifySourceArtifact(store, job, ref.artifactId);
          if (artifact.snapshotId !== snapshotId || artifact.content.path !== ref.path)
            return yield* invalid();
        });
        for (const entry of context.entries)
          for (const ref of entry.sourceRefs) yield* validateRef(ref);
        // Two requests (challenge + reporting), and a quarter of remaining wall time, are fenced
        // off before discovery. If either pool cannot leave capacity, no exploratory task is offered.
        const reserved: C.ReviewLimits = {
          ...remaining,
          modelRequests: Math.min(2, remaining.modelRequests),
          jobMs: Math.max(1, Math.ceil(remaining.jobMs / 4)),
          taskMs: Math.min(remaining.taskMs, Math.max(1, Math.ceil(remaining.jobMs / 4))),
        };
        const requests = remaining.modelRequests - reserved.modelRequests;
        const time = remaining.jobMs - reserved.jobMs;
        const unavailableProfiles = new Set(loaded.unavailableProfiles);
        const units: C.CoverageUnit[] = [];
        const observed: ObservedSurface[] = [];
        for (const surface of loaded.surfaces) {
          if (!isAttackClass(surface.attackClass)) {
            unavailableProfiles.add(surface.attackClass);
            continue;
          }
          if (!surface.sourceRefs.length || surface.sourceRefs.some((ref) => !authorizedRef(ref)))
            return yield* invalid();
          for (const ref of surface.sourceRefs) yield* validateRef(ref);
          // A supplied surface must be backed by an observed entry, not merely an assumption.
          if (
            !surface.sourceRefs.some((ref) =>
              context.entries.some(
                (entry) =>
                  entry.basis === "observation" &&
                  entry.sourceRefs.some(
                    (source) =>
                      source.artifactId === ref.artifactId &&
                      source.path === ref.path &&
                      source.startLine <= ref.endLine &&
                      source.endLine >= ref.startLine,
                  ),
              ),
            )
          )
            continue;
          const key = investigationUnitKey(surface);
          const id = C.CoverageUnitId.make(key);
          if (units.some((unit) => unit.id === id)) continue;
          const unit = yield* decodeUnit({
            id,
            key,
            inputs: unitInputs(snapshot, surface.sourceRefs, context.entries),
            surface: surface.surface,
            boundary: surface.boundary,
            subsystem: surface.subsystem,
            attackClass: surface.attackClass,
            sourceVersion: context.sourceVersion,
            producerTaskId: task.id,
            checks: [],
            evidenceRefs: [],
            disposition: "pending",
            blockers: [],
            remainingWork: ["Investigate the observed boundary and strongest preventing control."],
          });
          units.push(unit);
          observed.push(surface);
        }
        const count = Math.min(units.length, requests, time);
        const coverageId = C.ArtifactId.make(`security-coverage-${task.id}`);
        const candidateTasks: C.RoleTask[] = [];
        for (const unit of units.slice(0, count)) {
          const jobMs = Math.floor(time / count);
          candidateTasks.push({
            ...task,
            contextArtifactIds: [...new Set([...task.contextArtifactIds, context.id, coverageId])],
            id: C.TaskId.make(`${task.id}-security-${unit.id}`),
            role: "investigation",
            route: job.profile.routes.investigation,
            remaining: {
              ...remaining,
              modelRequests: 1,
              jobMs,
              taskMs: Math.min(remaining.taskMs, jobMs),
              checkMs: Math.min(remaining.checkMs, jobMs),
              preparationMs: Math.min(remaining.preparationMs, jobMs),
            },
          });
        }
        const plan: InvestigationPlan = {
          context,
          units,
          candidateTasks,
          reserved,
          unavailableProfiles: [...unavailableProfiles],
          guidance: yield* guidance.select(observed),
        };
        for (const [id, kind, content] of [
          [context.id, "security-context", Runner.json(context)],
          [coverageId, "coverage-view", Runner.json({ units })],
          [C.ArtifactId.make(`security-plan-${task.id}`), "security-plan", Runner.json(plan)],
        ] as const) {
          yield* store.putArtifact({
            id,
            kind,
            content,
            snapshotId,
            reviewId: task.reviewId,
            digest: Result.digest(Result.canonicalJson(content)),
          });
        }
        return plan;
      }).pipe(Effect.mapError((error) => (isReviewError(error) ? error : invalid()))),
  });
});
export const layer = Layer.effect(SecurityInvestigation, make);
