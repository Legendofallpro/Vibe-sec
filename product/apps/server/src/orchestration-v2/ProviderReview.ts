import * as C from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import { Context, Effect, Schema, Stream } from "effect";
import type * as Scope from "effect/Scope";
import { ProviderAdapterProtocolError, type ProviderAdapterV2Error } from "./ProviderAdapter.ts";

/** Private authority: never include this owner or its tools in model prose or public DTOs. */
export interface ReviewOwner {
  readonly kind: "review";
  readonly reviewId: C.ReviewId;
  readonly taskId: C.TaskId;
  readonly attemptId: string;
}
export interface ProviderReviewOpenInput {
  readonly owner: ReviewOwner;
  readonly providerSessionId: C.ProviderSessionId;
  readonly modelSelection: C.ModelSelection;
  readonly bindingIdentity: string;
  readonly profileId: string;
  readonly location: string;
  readonly tools: {
    readonly endpoint: string;
    readonly authorizationHeader: string;
    readonly inventoryDigest: string;
  };
}
export interface ProviderReviewReady {
  readonly runtimeVersion: string;
  readonly actualModel: string;
  readonly profileId: string;
  readonly inventoryDigest: string;
  readonly policy: "accepted" | "unsupported";
}
export interface ProviderReviewClosure {
  readonly ownedSession: "stopped" | "unknown";
  readonly pendingOwnedWork: "none" | "unknown";
  readonly remoteStop: "unknown";
  readonly descendants: "unknown";
}
const tokenCount = Schema.NullOr(C.NonNegativeInt.check(Schema.makeFilter(Number.isSafeInteger)));
export const ProviderReviewEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("output"),
    text: Schema.String.check(Schema.makeFilter((text) => Buffer.byteLength(text) <= 1024 * 1024)),
  }),
  Schema.Struct({
    type: Schema.Literal("usage"),
    inputTokens: tokenCount,
    outputTokens: tokenCount,
  }),
  Schema.Struct({
    type: Schema.Literal("terminal"),
    reason: Schema.Literals(["completed", "failed", "cancelled", "unknown"]),
  }),
]);
export type ProviderReviewEvent = typeof ProviderReviewEvent.Type;
export interface ProviderReviewRuntime {
  readonly ready: Effect.Effect<ProviderReviewReady, ProviderAdapterV2Error>;
  readonly send: (input: {
    readonly text: string;
    readonly outputSchema: C.JsonObject;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly events: Stream.Stream<ProviderReviewEvent, ProviderAdapterV2Error>;
  readonly stop: Effect.Effect<ProviderReviewClosure, ProviderAdapterV2Error>;
  readonly close: Effect.Effect<ProviderReviewClosure, ProviderAdapterV2Error>;
}
export interface ProviderReviewOperations {
  readonly open: (
    input: ProviderReviewOpenInput,
  ) => Effect.Effect<ProviderReviewRuntime, ProviderAdapterV2Error, Scope.Scope>;
}
export interface ReviewQualification {
  readonly driver: C.ProviderDriverKind;
  readonly runtimeVersion: string;
  readonly model: string;
  readonly role: C.ReviewRole;
  readonly profileId: typeof C.ReviewConfigurationId.Type;
  readonly evidenceId: typeof C.ReviewConfigurationId.Type;
}
/** Synthetic fixtures may inject evidence; production stays empty until physical qualification. */
export class ReviewQualifications extends Context.Reference<ReadonlyArray<ReviewQualification>>(
  "t3/orchestration-v2/ProviderReview/ReviewQualifications",
  { defaultValue: () => [] },
) {}
const identifier = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$/));
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const readySchema = Schema.Struct({
  runtimeVersion: C.T3ProviderRuntimeVersion,
  actualModel: C.T3ProviderReviewModel,
  profileId: identifier,
  inventoryDigest: digest,
  policy: Schema.Literals(["accepted", "unsupported"]),
});
const closureSchema = Schema.Struct({
  ownedSession: Schema.Literals(["stopped", "unknown"]),
  pendingOwnedWork: Schema.Literals(["none", "unknown"]),
  remoteStop: Schema.Literal("unknown"),
  descendants: Schema.Literal("unknown"),
});
export const unknownClosure: ProviderReviewClosure = {
  ownedSession: "unknown",
  pendingOwnedWork: "unknown",
  remoteStop: "unknown",
  descendants: "unknown",
};
const encodeBinding = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
/** Stable order binds the canonical continuation identity without retaining its private value. */
export const bindingIdentity = (input: {
  readonly instanceId: C.ProviderInstanceId;
  readonly driver: C.ProviderDriverKind;
  readonly continuationKey: string;
  readonly profileId: string;
}): string =>
  NodeCrypto.createHash("sha256")
    .update(
      encodeBinding([
        input.instanceId,
        input.driver,
        input.continuationKey,
        input.profileId,
        "t3-review-bridge-v1",
      ]),
    )
    .digest("hex");
const isIdentifier = Schema.is(identifier);
const isDigest = Schema.is(digest);
const isModel = Schema.is(C.T3ProviderReviewModel);
const decodeReady = Schema.decodeUnknownEffect(readySchema, { onExcessProperty: "error" });
const decodeClosure = Schema.decodeUnknownEffect(closureSchema, { onExcessProperty: "error" });
const decodeEvent = Schema.decodeUnknownEffect(ProviderReviewEvent, { onExcessProperty: "error" });
const invalid = (driver: C.ProviderDriverKind) =>
  new ProviderAdapterProtocolError({ driver, detail: "Review runtime facts are unavailable" });

/** Reject unsupported exact spellings before role input or private tool authority reaches an adapter. */
export const validOpenInput = (input: ProviderReviewOpenInput): boolean =>
  input.owner.kind === "review" &&
  [input.owner.reviewId, input.owner.taskId, input.owner.attemptId, input.profileId].every(
    isIdentifier,
  ) &&
  isDigest(input.bindingIdentity) &&
  isDigest(input.tools.inventoryDigest) &&
  isModel(input.modelSelection.model);

/** Bindings must qualify exact runtime/model/role entries before returning an accepted control response. */
export const validateRuntime = (
  input: ProviderReviewOpenInput,
  runtime: ProviderReviewRuntime,
  driver: C.ProviderDriverKind,
): ProviderReviewRuntime => {
  let outputBytes = 0;
  return {
    ready: runtime.ready.pipe(
      Effect.flatMap(decodeReady),
      Effect.filterOrFail(
        (ready) =>
          ready.actualModel === input.modelSelection.model &&
          ready.profileId === input.profileId &&
          ready.inventoryDigest === input.tools.inventoryDigest,
        () => invalid(driver),
      ),
      Effect.mapError(() => invalid(driver)),
    ),
    send: (message) =>
      Effect.suspend(() => runtime.send(message)).pipe(Effect.mapError(() => invalid(driver))),
    events: runtime.events.pipe(
      Stream.mapEffect((event) =>
        decodeEvent(event).pipe(
          Effect.flatMap((fact) => {
            if (fact.type === "output") outputBytes += Buffer.byteLength(fact.text);
            return outputBytes <= 1024 * 1024 ? Effect.succeed(fact) : Effect.fail(invalid(driver));
          }),
        ),
      ),
      Stream.mapError(() => invalid(driver)),
    ),
    stop: runtime.stop.pipe(
      Effect.flatMap(decodeClosure),
      Effect.mapError(() => invalid(driver)),
    ),
    close: runtime.close.pipe(
      Effect.flatMap(decodeClosure),
      Effect.mapError(() => invalid(driver)),
    ),
  };
};
