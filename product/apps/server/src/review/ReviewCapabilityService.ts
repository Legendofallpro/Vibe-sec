import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import {
  ReviewError,
  type ConnectionId,
  type ReviewRole,
} from "../../../../packages/contracts/src/review/contracts.ts";
import type { EnvironmentAuthenticatedPrincipal } from "../../../../packages/contracts/src/environmentHttp.ts";
import { Context, Effect, Layer, Schema } from "effect";
import * as Authority from "./ReviewAuthority.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Store from "./ReviewCapabilityStore.ts";

const decodeInspection = Schema.decodeUnknownEffect(C.PublicCapabilityInspection);
const error = (code: string) =>
  new ReviewError({
    code,
    message: "The saved capability selection is unavailable.",
    field: null,
    retry: "none",
  });
/** Retained live-shaped rows are producer claims; this read never executes or creates one. */
export const project = (
  key: C.CapabilityKey,
  declared: ReturnType<typeof Key.declaration>,
  records: ReadonlyArray<C.CapabilityRecord>,
): C.PublicCapabilityInspection => {
  const ordered = [...records].sort((a, b) =>
    a.recordedAt < b.recordedAt
      ? -1
      : a.recordedAt > b.recordedAt
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
  const live = ordered.findLast((record) => record.source === "live");
  const complete =
    live?.outcome === "passed" &&
    live.evidenceArtifactIds.length > 0 &&
    declared.advertised.every((name) => live.observed.includes(name));
  const status =
    live?.outcome === "passed"
      ? complete
        ? "validated"
        : "unverified"
      : live?.outcome === "failed"
        ? "failed"
        : live?.outcome === "unsupported"
          ? "unsupported"
          : "unverified";
  return {
    keyDigest: Key.keyDigest(key),
    status,
    advertised: C.CapabilityName.literals.filter(
      (name) =>
        declared.advertised.includes(name) ||
        ordered.some((record) => record.advertised.includes(name)),
    ),
    observed:
      live && (complete || status === "failed" || status === "unsupported") ? live.observed : [],
    checkedAt: complete && live ? live.recordedAt : null,
    recordIds: ordered.map((record) => record.id),
    limitations: C.CapabilityLimitation.literals.filter(
      (name) =>
        declared.limitations.includes(name) ||
        ordered.some((record) => record.limitations.includes(name)) ||
        (name === "capability-evidence-incomplete" && live?.outcome === "passed" && !complete),
    ),
    records: ordered.map(({ id, source, outcome, recordedAt }) => ({
      id,
      source,
      outcome,
      recordedAt,
    })),
  };
};
export class ReviewCapabilityService extends Context.Service<
  ReviewCapabilityService,
  {
    readonly inspectSaved: (
      connectionId: ConnectionId,
      model: string,
      role: ReviewRole,
    ) => Effect.Effect<C.PublicCapabilityInspection, ReviewError>;
    readonly inspect: (
      connectionId: ConnectionId,
      model: string,
      role: ReviewRole,
    ) => Effect.Effect<
      C.PublicCapabilityInspection,
      ReviewError,
      EnvironmentAuthenticatedPrincipal
    >;
  }
>()("t3/review/ReviewCapabilityService") {}
const make = Effect.gen(function* () {
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const store = yield* Store.ReviewCapabilityStore;
  const authority = yield* Authority.ReviewAuthority;
  const inspectSaved = Effect.fn("ReviewCapabilityService.inspectSaved")(function* (
    connectionId: ConnectionId,
    model: string,
    role: ReviewRole,
  ) {
    const saved = yield* configuration.getConnection(connectionId);
    if (!saved) return yield* error("CONNECTION_UNAVAILABLE");
    const key = yield* Key.deriveKey(saved.value, model, role);
    const records = yield* store.listForKey(Key.keyDigest(key));
    if (records.length > 512) return yield* error("CAPABILITY_LIMIT");
    return yield* decodeInspection(project(key, Key.declaration(saved.value), records)).pipe(
      Effect.mapError(() => error("CAPABILITY_INVALID")),
    );
  });
  const inspect = Effect.fn("ReviewCapabilityService.inspect")(function* (
    id: ConnectionId,
    model: string,
    role: ReviewRole,
  ) {
    yield* authority.owner();
    return yield* inspectSaved(id, model, role);
  });
  return ReviewCapabilityService.of({ inspectSaved, inspect });
});
export const layer = Layer.effect(ReviewCapabilityService, make);
