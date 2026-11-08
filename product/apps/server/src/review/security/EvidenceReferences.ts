import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Store from "../ReviewStore.ts";

const decodeReviewId = Schema.decodeUnknownEffect(C.ReviewId);
const decodeObservationId = Schema.decodeUnknownEffect(C.ObservationId);
const decodeTargetId = Schema.decodeUnknownEffect(C.TargetId);
const reject = (message: string) =>
  new C.ReviewError({
    code: "EVIDENCE_REFERENCE_INVALID",
    message,
    field: null,
    retry: "none",
  });

/**
 * Resolve observation references against the recorded evidence for one review. A reference is
 * accepted only when the observation exists in this review and, when a target is supplied, was
 * produced against that target. Unknown and foreign references reject the whole call rather than
 * being dropped, so a report cannot silently lose evidence it claims to cite.
 */
export const validate = Effect.fn("EvidenceReferences.validate")(function* (
  ids: ReadonlyArray<C.ObservationId>,
  reviewId: C.ReviewId,
  targetId: C.TargetId | null,
) {
  const store = yield* Store.ReviewStore;
  const review = yield* decodeReviewId(reviewId).pipe(
    Effect.mapError(() => reject("The review identifier is invalid.")),
  );
  const target =
    targetId === null
      ? null
      : yield* decodeTargetId(targetId).pipe(
          Effect.mapError(() => reject("The target identifier is invalid.")),
        );
  const observations = yield* store.listObservations(review);
  const verified: C.CheckObservation[] = [];
  for (const raw of ids) {
    const id = yield* decodeObservationId(raw).pipe(
      Effect.mapError(() => reject("An evidence reference identifier is invalid.")),
    );
    const observation = observations.find((item) => item.id === id);
    if (!observation) return yield* reject("An evidence reference does not exist in this review.");
    if (target !== null && observation.request.targetId !== target)
      return yield* reject("An evidence reference belongs to another target.");
    verified.push(observation);
  }
  return verified;
});
