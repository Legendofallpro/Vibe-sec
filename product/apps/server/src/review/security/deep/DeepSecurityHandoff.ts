import * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Store from "../../ReviewStore.ts";
import * as AttemptStore from "./DeepSecurityAttemptStore.ts";
import { sha256Digest } from "./DeepSecurityEvidence.ts";

export const HANDOFF_EVENT = "security.deep.leads";
export const HANDOFF_ARTIFACT_KIND = "deep-security-leads";

const decodeHandoff = Schema.decodeUnknownOption(C.DeepSecurityHandoff, {
  onExcessProperty: "error",
});
const encodeHandoff = Schema.encodeSync(C.DeepSecurityHandoff);
const decodeLead = Schema.decodeUnknownOption(C.DeepSecurityLead, { onExcessProperty: "error" });
const decodeLimitation = Schema.decodeUnknownOption(C.DeepSecurityLimitation);
const decodeObservation = Schema.decodeUnknownOption(C.DeepSecurityObservation, {
  onExcessProperty: "error",
});
const toJson = Schema.decodeUnknownSync(C.JsonObject);

/**
 * Handoffs recorded in a job's events. Each payload is decoded again, so an event that does not
 * satisfy the contract (a forged state, a lead that is not "unverified") is dropped, never shown.
 */
export const handoffsFromEvents = (events: ReadonlyArray<C.ReviewEvent>) =>
  events.flatMap((event) => {
    if (event.type !== HANDOFF_EVENT) return [];
    const { handler: _handler, intentId: _intentId, ...payload } = event.payload;
    const decoded = decodeHandoff(payload);
    return decoded._tag === "Some" ? [decoded.value] : [];
  });

const denied = (message: string) =>
  new C.ReviewError({ code: "HANDOFF_DENIED", message, field: null, retry: "none" });

export interface DeepSecurityHandoffInput {
  readonly reviewId: C.ReviewId;
  readonly attemptId: C.DeepSecurityAttemptId;
  readonly observations: ReadonlyArray<C.DeepSecurityObservation>;
  readonly leads: ReadonlyArray<C.DeepSecurityLead>;
  readonly activeState: string;
  readonly limitations: ReadonlyArray<string>;
}

/** Puts a collected attempt into a review job as unverified leads. It never creates a finding. */
export class DeepSecurityHandoffService extends Context.Service<
  DeepSecurityHandoffService,
  {
    readonly record: (
      input: DeepSecurityHandoffInput,
    ) => Effect.Effect<C.DeepSecurityHandoff, C.ReviewError>;
  }
>()("t3/review/security/deep/DeepSecurityHandoffService") {}

const make = Effect.gen(function* () {
  const reviews = yield* Store.ReviewStore;
  const attempts = yield* AttemptStore.DeepSecurityAttemptStore;

  const record = Effect.fn("DeepSecurityHandoff.record")(function* (
    input: DeepSecurityHandoffInput,
  ) {
    const job = yield* reviews.get(input.reviewId);
    if (!job) return yield* denied("The review job is unavailable.");
    const attempt = yield* attempts
      .get(input.attemptId)
      .pipe(Effect.mapError(() => denied("The deep security attempt is unavailable.")));
    if (
      attempt === null ||
      attempt.request.reviewId !== job.id ||
      attempt.request.snapshotId !== job.snapshotId
    )
      return yield* denied("The deep security attempt does not belong to this review.");

    const flowRef = attempt.status.flowRef;
    const flowId = flowRef === null ? null : Number(flowRef);
    const observations = input.observations.flatMap((item) => {
      const decoded = decodeObservation(item);
      return decoded._tag === "Some" ? [decoded.value] : [];
    });
    if (
      observations.length !== input.observations.length ||
      observations.some(
        (item) =>
          item.attemptId !== input.attemptId ||
          item.snapshotId !== job.snapshotId ||
          item.targetId !== attempt.request.targetId ||
          item.flowId !== flowId ||
          item.serviceIdentity !== attempt.serviceIdentity ||
          item.targetIdentity !== attempt.targetIdentity,
      )
    )
      return yield* denied("The observations do not match the attempt's flow and identity.");

    const leads = input.leads.flatMap((item) => {
      const decoded = decodeLead(item);
      return decoded._tag === "Some" ? [decoded.value] : [];
    });
    if (leads.length !== input.leads.length || leads.length > 16)
      return yield* denied("Only unverified deep security leads can be recorded.");

    // An unknown limitation is dropped, not trusted. The ones below are added by this service.
    const limitations = new Set<C.DeepSecurityLimitation>(
      input.limitations.flatMap((item) => {
        const decoded = decodeLimitation(item);
        return decoded._tag === "Some" ? [decoded.value] : [];
      }),
    );
    limitations.add(leads.length > 0 ? "REPLAY_REQUIRED" : "QUIET_RUN_NOT_CLEAN");
    // Nothing here can be reproduced: only these two states exist, and any lead means inconclusive.
    const activeState: C.DeepSecurityLeadState =
      leads.length === 0 && input.activeState === "Not reproduced"
        ? "Not reproduced"
        : "Inconclusive";

    const artifactId = `deep-security-leads-${input.attemptId}`;
    const handoff: C.DeepSecurityHandoff = {
      version: 1,
      attemptId: input.attemptId,
      outcome: leads.length > 0 ? "leads" : "no-leads",
      activeState,
      leads,
      limitations: [...limitations],
      observationIds: observations.map((item) => item.id),
      artifactId,
    };
    const content = toJson(encodeHandoff(handoff));
    yield* reviews.putArtifact({
      id: C.ArtifactId.make(artifactId),
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: HANDOFF_ARTIFACT_KIND,
      content,
      digest: sha256Digest(JSON.stringify(content)),
    });
    yield* reviews.appendNext(job.id, {
      type: HANDOFF_EVENT,
      payload: content,
      handler: "information",
      intentId: `deep-security:${input.attemptId}`,
      at: new Date().toISOString(),
    });
    return handoff;
  });

  return DeepSecurityHandoffService.of({ record });
});

export const layer = Layer.effect(DeepSecurityHandoffService, make);
