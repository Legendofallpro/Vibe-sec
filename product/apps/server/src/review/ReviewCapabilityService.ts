import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import {
  ReviewError,
  type ConnectionId,
  type ReviewRole,
  type RoleTask,
} from "../../../../packages/contracts/src/review/contracts.ts";
import type { EnvironmentAuthenticatedPrincipal } from "../../../../packages/contracts/src/environmentHttp.ts";
import { Context, DateTime, Effect, Layer, Schema } from "effect";
import * as Authority from "./ReviewAuthority.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Store from "./ReviewCapabilityStore.ts";
import * as Projection from "./ReviewCapabilityProjection.ts";
import * as Result from "./worker/VitestResult.ts";

const decodeInspection = Schema.decodeUnknownEffect(C.PublicCapabilityInspection);
const error = (code: string) =>
  new ReviewError({
    code,
    message: "The saved capability selection is unavailable.",
    field: null,
    retry: "none",
  });
export { project } from "./ReviewCapabilityProjection.ts";
export class ReviewCapabilityService extends Context.Service<
  ReviewCapabilityService,
  {
    readonly bindTask: (task: RoleTask, attemptId: string) => Effect.Effect<void, ReviewError>;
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
  const savedSelection = Effect.fnUntraced(function* (
    connectionId: ConnectionId,
    model: string,
    role: ReviewRole,
  ) {
    const saved = yield* configuration.getConnection(connectionId);
    if (!saved) return yield* error("CONNECTION_UNAVAILABLE");
    const key = yield* Key.deriveKey(saved.value, model, role);
    const records = yield* store.listForKey(Key.keyDigest(key));
    if (records.length > 512) return yield* error("CAPABILITY_LIMIT");
    const inspection = yield* decodeInspection(
      Projection.project(key, Key.declaration(saved.value), records),
    ).pipe(Effect.mapError(() => error("CAPABILITY_INVALID")));
    return { key, inspection };
  });
  const inspectSaved = Effect.fn("ReviewCapabilityService.inspectSaved")(function* (
    connectionId: ConnectionId,
    model: string,
    role: ReviewRole,
  ) {
    return (yield* savedSelection(connectionId, model, role)).inspection;
  });
  const bindTask = Effect.fn("ReviewCapabilityService.bindTask")(function* (
    task: RoleTask,
    attemptId: string,
  ) {
    const { key, inspection } = yield* savedSelection(
      task.route.connectionId,
      task.route.model,
      task.role,
    );
    yield* store.bindAttempt({
      attemptId,
      taskId: task.id,
      reviewId: task.reviewId,
      requestDigest: Result.digest(Result.canonicalJson(task)),
      key,
      keyDigest: Key.keyDigest(key),
      recordedAt: DateTime.formatIso(yield* DateTime.now),
      inspection,
    });
  });
  const inspect = Effect.fn("ReviewCapabilityService.inspect")(function* (
    id: ConnectionId,
    model: string,
    role: ReviewRole,
  ) {
    yield* authority.owner();
    return yield* inspectSaved(id, model, role);
  });
  return ReviewCapabilityService.of({ bindTask, inspectSaved, inspect });
});
export const layer = Layer.effect(ReviewCapabilityService, make);
