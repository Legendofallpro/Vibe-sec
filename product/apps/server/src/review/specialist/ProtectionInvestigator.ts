import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Challenge from "./RequirementChallenge.ts";
import * as Intervention from "./TestIntervention.ts";

/** Recorded assessment identity shared by the engine writer and the finding projection reader. */
export const assessmentArtifactId = (reviewId: C.ReviewId, findingId: C.FindingId) =>
  C.ArtifactId.make(`protection-assessment-${reviewId}-${findingId}`);

/** One bounded comparison. Production variants are explicit so test-only edits stay test-only. */
export interface ProtectionCheck {
  readonly taskId: C.TaskId;
  readonly snapshotId: C.SnapshotId;
  readonly checkId: string;
  readonly testArtifactId: C.ArtifactId;
  readonly interventionArtifactId: C.ArtifactId | null;
  readonly productionVariantArtifactId: C.ArtifactId | null;
  readonly assertionRequirementIds: ReadonlyArray<string>;
}

export interface ProtectionObservation {
  readonly observation: C.CheckObservation;
  readonly tests: Result.TestDetails;
  readonly productionDigest: string;
}

/** Backend adapter boundary: managed test execution, never model judgment. */
export class ProtectionWorker extends Context.Service<
  ProtectionWorker,
  {
    readonly run: (
      input: ProtectionCheck,
      remaining: C.ReviewLimits,
      signal: AbortSignal,
    ) => Effect.Effect<ProtectionObservation, C.ReviewError>;
  }
>()("t3/review/specialist/ProtectionInvestigator/ProtectionWorker") {}

/** Recorded test edits are loaded by an adapter; this slice does not invent them from model text. */
export interface RecordedTestEdit {
  readonly patchArtifactId: C.ArtifactId;
  readonly testArtifactId: C.ArtifactId;
  readonly witnessArtifactId: C.ArtifactId | null;
  readonly productionVariantArtifactIds: ReadonlyArray<C.ArtifactId>;
}
export class RecordedTestEdits extends Context.Service<
  RecordedTestEdits,
  {
    readonly list: (
      candidate: C.Candidate,
      snapshotId: C.SnapshotId,
    ) => Effect.Effect<ReadonlyArray<RecordedTestEdit>, C.ReviewError>;
  }
>()("t3/review/specialist/ProtectionInvestigator/RecordedTestEdits") {}

export class ProtectionInvestigator extends Context.Service<
  ProtectionInvestigator,
  {
    readonly investigate: (
      candidate: C.Candidate,
      snapshotId: C.SnapshotId,
      remaining: C.ReviewLimits,
    ) => Effect.Effect<
      C.ProtectionAssessment,
      C.ReviewError,
      ProtectionWorker | RecordedTestEdits | Challenge.ProtectionReview
    >;
  }
>()("t3/review/specialist/ProtectionInvestigator") {}

const denied = () =>
  new C.ReviewError({
    code: "PROTECTION_INVESTIGATION_DENIED",
    message: "The candidate or snapshot is not registered for this review.",
    field: null,
    retry: "none",
  });
const same = (first: unknown, second: unknown) =>
  Result.canonicalJson(first) === Result.canonicalJson(second);
const executed = (observation: ProtectionObservation) =>
  observation.observation.outcome === "completed" &&
  observation.tests.executed > 0 &&
  observation.tests.setupErrors.length === 0 &&
  observation.tests.runtimeErrors.length === 0;
const passed = (observation: ProtectionObservation) =>
  executed(observation) && observation.tests.failed === 0;
const failed = (observation: ProtectionObservation) =>
  executed(observation) && observation.tests.failed > 0;
const failedCase = (observation: ProtectionObservation) =>
  observation.tests.tests.find((test) => test.status === "failed")?.name ?? null;
const executionLimit = (observation: ProtectionObservation) =>
  observation.tests.setupErrors[0] ??
  observation.tests.runtimeErrors[0] ??
  "The recorded test edit could not be executed as a behavioral witness.";
const decodeCandidate = Schema.decodeUnknownEffect(C.Candidate, { onExcessProperty: "error" });
const decodeSnapshotId = Schema.decodeUnknownEffect(C.SnapshotId);
const decodeLimits = Schema.decodeUnknownEffect(C.ReviewLimits);
const decodeVariant = Schema.decodeUnknownEffect(C.ManagedTestVariant, {
  onExcessProperty: "error",
});

const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const interventions = yield* Intervention.TestIntervention;
  const challenge = yield* Challenge.RequirementChallenge;

  const investigate = Effect.fn("ProtectionInvestigator.investigate")(function* (
    rawCandidate: C.Candidate,
    rawSnapshotId: C.SnapshotId,
    rawRemaining: C.ReviewLimits,
  ) {
    // Per-review context and backend execution adapters are supplied by the engine for the
    // candidate under investigation; one constructed service can serve every review.
    const worker = yield* ProtectionWorker;
    const edits = yield* RecordedTestEdits;
    const { reviewId, taskId } = yield* Challenge.ProtectionReview;
    const candidate = yield* decodeCandidate(rawCandidate).pipe(Effect.mapError(denied));
    const snapshotId = yield* decodeSnapshotId(rawSnapshotId).pipe(Effect.mapError(denied));
    const remaining = yield* decodeLimits(rawRemaining).pipe(Effect.mapError(denied));
    const job = yield* store.get(reviewId);
    const snapshot = yield* store.getSnapshot(snapshotId);
    const candidates = yield* store.listCandidates(reviewId);
    if (
      !job ||
      !snapshot ||
      snapshot.repositoryId !== job.input.repositoryId ||
      snapshotId !== job.snapshotId ||
      !candidates.some((saved) => same(saved, candidate)) ||
      Object.entries(remaining).some(
        ([key, value]) => value > job.profile.limits[key as keyof C.ReviewLimits],
      )
    )
      return yield* denied();
    const requirementIds = [...candidate.requirementIds];
    const limitations: string[] = [];
    const assessment = yield* challenge.assess(candidate, snapshotId);
    limitations.push(...assessment.limitations);
    const finish = (
      kind: C.ProtectionKind,
      scenario: string,
      observationIds: ReadonlyArray<C.ObservationId>,
      interventionArtifactIds: ReadonlyArray<C.ArtifactId>,
      extra: ReadonlyArray<string> = [],
    ): C.ProtectionAssessment => ({
      kind,
      scenario,
      requirementIds,
      observationIds: [...new Set(observationIds)],
      interventionArtifactIds: [...new Set(interventionArtifactIds)],
      limitations: [...new Set([...limitations, ...extra])],
    });
    if (assessment.state === "intended_change")
      return finish(
        "inconclusive",
        "Intended policy change",
        [],
        [],
        ["An intended policy change is not a regression of the old expectation."],
      );
    if (assessment.state === "unknown")
      return finish("inconclusive", "Requirement applicability is unknown", [], []);
    const limit = Math.min(remaining.interventionsPerCandidate, Intervention.MAX_INTERVENTIONS);
    const recorded = (yield* edits.list(candidate, snapshotId)).slice(0, limit);
    const observationIds: C.ObservationId[] = [];
    const interventionArtifactIds: C.ArtifactId[] = [];
    // The caller owns cancellation and limits; this slice does not wire a live signal.
    const signal = yield* Effect.sync(() => new AbortController().signal);
    let runs = 0;
    // Every mutant comparison counts against the same bounded intervention budget.
    const exhausted = () => {
      if (runs < limit) return false;
      limitations.push("The bounded production-variant comparison limit was reached.");
      return true;
    };
    const run = (
      edit: RecordedTestEdit,
      testArtifactId: C.ArtifactId,
      interventionArtifactId: C.ArtifactId | null,
      productionVariantArtifactId: C.ArtifactId | null,
    ) => {
      runs += 1;
      return worker
        .run(
          {
            taskId,
            snapshotId,
            checkId: NodeCrypto.randomUUID(),
            testArtifactId,
            interventionArtifactId,
            productionVariantArtifactId,
            assertionRequirementIds: requirementIds,
          },
          remaining,
          signal,
        )
        .pipe(Effect.result);
    };
    for (const edit of recorded) {
      if (exhausted()) break;
      const variantId = yield* interventions.apply(snapshotId, edit.patchArtifactId);
      interventionArtifactIds.push(variantId);
      const variantArtifact = yield* store.getArtifact(variantId);
      if (!variantArtifact) return yield* denied();
      const variant = yield* decodeVariant(variantArtifact.content).pipe(Effect.mapError(denied));
      const submitted = yield* run(edit, edit.testArtifactId, variantId, null);
      if (submitted._tag === "Failure") {
        limitations.push(submitted.failure.message);
        continue;
      }
      observationIds.push(submitted.success.observation.id);
      if (submitted.success.productionDigest !== variant.productionDigest) {
        limitations.push(
          "The intervention did not run against the recorded fixed production digest.",
        );
        continue;
      }
      if (failed(submitted.success))
        return finish(
          "current_defect",
          failedCase(submitted.success) ?? "A recorded test edit exposes the same defect",
          observationIds,
          interventionArtifactIds,
          ["One small observed intervention is not a claim of global minimality."],
        );
      if (!passed(submitted.success)) {
        limitations.push(executionLimit(submitted.success));
        continue;
      }
      if (edit.productionVariantArtifactIds.length === 0 || !edit.witnessArtifactId) {
        limitations.push(
          "A violating production variant is required to establish loss of test protection.",
        );
        continue;
      }
      if (exhausted()) break;
      const witnessSubmitted = yield* run(edit, edit.witnessArtifactId, null, null);
      if (witnessSubmitted._tag === "Failure") {
        limitations.push(witnessSubmitted.failure.message);
        continue;
      }
      observationIds.push(witnessSubmitted.success.observation.id);
      if (failed(witnessSubmitted.success))
        return finish(
          "current_defect",
          failedCase(witnessSubmitted.success) ??
            "The submitted production violates the requirement",
          observationIds,
          interventionArtifactIds,
          ["The witness failed on submitted production before any test-only comparison."],
        );
      if (!passed(witnessSubmitted.success)) {
        limitations.push(executionLimit(witnessSubmitted.success));
        continue;
      }
      for (const productionVariantArtifactId of edit.productionVariantArtifactIds) {
        if (exhausted()) break;
        const witnessVariant = yield* run(
          edit,
          edit.witnessArtifactId,
          null,
          productionVariantArtifactId,
        );
        if (witnessVariant._tag === "Failure") {
          limitations.push(witnessVariant.failure.message);
          continue;
        }
        observationIds.push(witnessVariant.success.observation.id);
        if (!failed(witnessVariant.success)) {
          limitations.push(
            `The production variant ${productionVariantArtifactId} was not killed by the submitted-before tests.`,
          );
          continue;
        }
        const variantDigest = witnessVariant.success.productionDigest;
        if (exhausted()) break;
        const currentVariant = yield* run(
          edit,
          edit.testArtifactId,
          null,
          productionVariantArtifactId,
        );
        if (currentVariant._tag === "Failure") {
          limitations.push(currentVariant.failure.message);
          continue;
        }
        observationIds.push(currentVariant.success.observation.id);
        if (currentVariant.success.productionDigest !== variantDigest) {
          limitations.push(
            "The compared checks did not run against the same violating production variant.",
          );
          continue;
        }
        if (!passed(currentVariant.success)) {
          limitations.push(
            "The submitted checks still detect the violating production variant; protection is retained.",
          );
          continue;
        }
        if (exhausted()) break;
        const interventionVariant = yield* run(
          edit,
          edit.testArtifactId,
          variantId,
          productionVariantArtifactId,
        );
        if (interventionVariant._tag === "Failure") {
          limitations.push(interventionVariant.failure.message);
          continue;
        }
        observationIds.push(interventionVariant.success.observation.id);
        if (interventionVariant.success.productionDigest !== variantDigest) {
          limitations.push(
            "The compared checks did not run against the same violating production variant.",
          );
          continue;
        }
        if (!failed(interventionVariant.success)) {
          limitations.push(
            "The recorded test edit does not detect the violating production variant.",
          );
          continue;
        }
        return finish(
          "protection_only",
          "Observed loss of test protection",
          observationIds,
          interventionArtifactIds,
          ["One small recorded comparison is not a claim of global minimality."],
        );
      }
    }
    return finish(
      "inconclusive",
      "No supported protection scenario",
      observationIds,
      interventionArtifactIds,
      [
        "No bounded intervention established a current defect or an observed loss of test protection.",
      ],
    );
  });
  return ProtectionInvestigator.of({ investigate });
});

export const layer = Layer.effect(ProtectionInvestigator, make);
