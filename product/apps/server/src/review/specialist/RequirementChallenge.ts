import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as Policy from "../EvidencePolicy.ts";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";

/** The investigation runs for one accepted review and focused specialist task. */
export class ProtectionReview extends Context.Service<
  ProtectionReview,
  { readonly reviewId: C.ReviewId; readonly taskId: C.TaskId }
>()("t3/review/specialist/RequirementChallenge/ProtectionReview") {}

export const RequirementChallengeAssessment = Schema.Struct({
  state: Schema.Literals(["continuing", "intended_change", "unknown"]),
  requirementIds: Schema.Array(Schema.String),
  limitations: Schema.Array(Schema.String),
});
export type RequirementChallengeAssessment = typeof RequirementChallengeAssessment.Type;

export class RequirementChallenge extends Context.Service<
  RequirementChallenge,
  {
    /** Decide whether the old expectation is still a continuing obligation. */
    readonly assess: (
      candidate: C.Candidate,
      snapshotId: C.SnapshotId,
    ) => Effect.Effect<RequirementChallengeAssessment, C.ReviewError, ProtectionReview>;
  }
>()("t3/review/specialist/RequirementChallenge") {}

const denied = () =>
  new C.ReviewError({
    code: "REQUIREMENT_CHALLENGE_DENIED",
    message: "The candidate, snapshot or requirements are not registered for this review.",
    field: null,
    retry: "none",
  });
const same = (first: unknown, second: unknown) =>
  Result.canonicalJson(first) === Result.canonicalJson(second);
const decodeCandidate = Schema.decodeUnknownEffect(C.Candidate, { onExcessProperty: "error" });
const decodeSnapshotId = Schema.decodeUnknownEffect(C.SnapshotId);

const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const verification = yield* Policy.RequirementVerification;
  const assess = Effect.fn("RequirementChallenge.assess")(function* (
    rawCandidate: C.Candidate,
    rawSnapshotId: C.SnapshotId,
  ) {
    const { reviewId } = yield* ProtectionReview;
    const candidate = yield* decodeCandidate(rawCandidate).pipe(Effect.mapError(denied));
    const snapshotId = yield* decodeSnapshotId(rawSnapshotId).pipe(Effect.mapError(denied));
    const job = yield* store.get(reviewId);
    const snapshot = yield* store.getSnapshot(snapshotId);
    const candidates = yield* store.listCandidates(reviewId);
    if (
      !job ||
      !snapshot ||
      snapshot.repositoryId !== job.input.repositoryId ||
      snapshotId !== job.snapshotId ||
      !candidates.some((saved) => same(saved, candidate))
    )
      return yield* denied();
    const requirements = candidate.requirementIds.map((id) =>
      job.input.requirements.find((ref) => ref.id === id),
    );
    if (requirements.some((ref) => !ref)) return yield* denied();
    if (requirements.length === 0)
      return {
        state: "unknown",
        requirementIds: [],
        limitations: ["The candidate has no applicable registered requirement."],
      } satisfies RequirementChallengeAssessment;
    const applicability: Policy.RequirementApplicability[] = [];
    for (const ref of requirements) applicability.push(yield* verification.verify(job, ref!));
    const limitations = applicability.map((item) => item.reason);
    if (applicability.some((item) => item.state === "continuing"))
      return {
        state: "continuing",
        requirementIds: [...candidate.requirementIds],
        limitations,
      } satisfies RequirementChallengeAssessment;
    if (
      applicability.some(
        (item) =>
          item.state === "current" &&
          (item.base.state === "changed" || item.base.state === "absent"),
      )
    )
      return {
        state: "intended_change",
        requirementIds: [...candidate.requirementIds],
        limitations: [
          ...limitations,
          "The applicable obligation changed intentionally; the old expectation is not a continuing requirement.",
        ],
      } satisfies RequirementChallengeAssessment;
    return {
      state: "unknown",
      requirementIds: [...candidate.requirementIds],
      limitations: [
        ...limitations,
        "A continuing registered obligation could not be established for the old expectation.",
      ],
    } satisfies RequirementChallengeAssessment;
  });
  return RequirementChallenge.of({ assess });
});

export const layer = Layer.effect(RequirementChallenge, make);
