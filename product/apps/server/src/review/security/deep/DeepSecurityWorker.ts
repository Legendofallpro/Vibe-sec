import type * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { DeepSecurityActiveState } from "./DeepSecurityEvidence.ts";

export class DeepSecurityDisabledError extends Schema.TaggedError<DeepSecurityDisabledError>()(
  "DeepSecurityDisabledError",
  {},
) {
  override get message(): string {
    return "Deep security testing is not enabled.";
  }
}

export class DeepSecurityRequestRejectedError extends Schema.TaggedError<DeepSecurityRequestRejectedError>()(
  "DeepSecurityRequestRejectedError",
  { attemptId: Schema.String, httpStatus: Schema.Int },
) {
  override get message(): string {
    return "The deep security service refused to start the attempt.";
  }
}

export class DeepSecurityUnknownAttemptError extends Schema.TaggedError<DeepSecurityUnknownAttemptError>()(
  "DeepSecurityUnknownAttemptError",
  { attemptId: Schema.String },
) {
  override get message(): string {
    return "No deep security attempt was started with this id.";
  }
}

export class DeepSecurityServiceError extends Schema.TaggedError<DeepSecurityServiceError>()(
  "DeepSecurityServiceError",
  {
    reason: Schema.Literals([
      "transport",
      "status",
      "malformed",
      "storage",
      "capacity",
      "configuration",
    ]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `The deep security service could not return its output (${this.reason}).`;
  }
}

export type DeepSecurityError =
  | DeepSecurityDisabledError
  | DeepSecurityRequestRejectedError
  | DeepSecurityUnknownAttemptError
  | DeepSecurityServiceError;

/** Facts Vibe-sec established itself. The service's own output is never the source of these. */
export interface DeepSecurityCollectContext {
  /** The review that is asking. It must own the attempt or nothing is collected. */
  readonly reviewId: C.ReviewId;
  readonly targetMatches: boolean;
  readonly reset: "ok" | "failed" | "unknown";
  readonly build: "match" | "mismatch" | "unknown";
  readonly learnedSecrets: ReadonlyArray<string>;
}

/** What a restart found. Unreadable rows are kept holding capacity and need an operator. */
export interface DeepSecurityRecovery {
  readonly statuses: ReadonlyArray<C.DeepSecurityAttemptStatus>;
  readonly unreadable: ReadonlyArray<string>;
}

export interface DeepSecurityCollection {
  readonly status: C.DeepSecurityAttemptStatus;
  readonly observations: ReadonlyArray<C.DeepSecurityObservation>;
  /** Rows the collection refused or could not retain, with the reason. Carries no row text. */
  readonly omissions: ReadonlyArray<C.DeepSecurityObservationOmission>;
  /** Masked text addressed by the matching observation's digest. */
  readonly artifacts: ReadonlyArray<{
    readonly observationId: C.ObservationId;
    readonly text: string;
  }>;
  readonly leads: ReadonlyArray<C.DeepSecurityLead>;
  /** Never a reproduced state: that needs a managed replay. */
  readonly activeState: DeepSecurityActiveState;
  readonly limitations: ReadonlyArray<C.DeepSecurityLimitation>;
}

export class DeepSecurityWorker extends Context.Service<
  DeepSecurityWorker,
  {
    /** Creates the attempt once. A lost acknowledgment is reconciled, never repeated. */
    readonly start: (
      request: C.DeepSecurityRequest,
    ) => Effect.Effect<C.DeepSecurityAttemptStatus, DeepSecurityError>;
    /** Polls until the attempt is closed or can no longer be tracked. A gap is never completion. */
    readonly progress: (
      attemptId: C.DeepSecurityAttemptId,
    ) => Stream.Stream<C.DeepSecurityAttemptStatus, DeepSecurityError>;
    /** Stops and finishes the attempt. Capacity is released only after a terminal read-back. */
    readonly stop: (
      attemptId: C.DeepSecurityAttemptId,
    ) => Effect.Effect<C.DeepSecurityAttemptStatus, DeepSecurityError>;
    readonly collect: (
      attemptId: C.DeepSecurityAttemptId,
      context: DeepSecurityCollectContext,
    ) => Effect.Effect<DeepSecurityCollection, DeepSecurityError>;
    /**
     * Run once at startup. Drives every non-terminal attempt through stop and read-back.
     * Only a confirmed terminal state closes an attempt; the rest keep holding capacity.
     */
    readonly recover: () => Effect.Effect<DeepSecurityRecovery, DeepSecurityError>;
  }
>()("t3/review/security/deep/DeepSecurityWorker") {}

const disabled = Effect.fail(new DeepSecurityDisabledError());

export const disabledWorker = DeepSecurityWorker.of({
  start: () => disabled,
  progress: () => Stream.fail(new DeepSecurityDisabledError()),
  stop: () => disabled,
  collect: () => disabled,
  recover: () => Effect.succeed({ statuses: [], unreadable: [] }),
});

/** The default wiring: every method refuses, and nothing touches the network. */
export const disabledLayer = Layer.succeed(DeepSecurityWorker, disabledWorker);
