import * as C from "@t3tools/contracts";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const CloseReason = Schema.Literals(["complete", "budget_exhausted", "cancelled", "failed"]);
type CloseReason = typeof CloseReason.Type;
const HistoryEvent = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("proposal"), taskId: C.TaskId, unit: C.CoverageUnit }),
  Schema.Struct({ kind: Schema.Literal("unfinished"), reason: CloseReason, unit: C.CoverageUnit }),
  Schema.Struct({ kind: Schema.Literal("closed"), reason: CloseReason }),
  // A carried unit was adopted from a prior review. It is not a model proposal and keeps its
  // recorded conclusion, checks and evidence even though this review produced none of them.
  Schema.Struct({ kind: Schema.Literal("carried"), taskId: C.TaskId, unit: C.CoverageUnit }),
]);
type HistoryEvent = typeof HistoryEvent.Type;
interface HistoryEntry {
  readonly sequence: number;
  readonly at: number;
  readonly event: HistoryEvent;
}
interface CoverageView {
  readonly units: ReadonlyArray<C.CoverageUnit>;
  readonly closedReason: CloseReason | null;
  readonly history: ReadonlyArray<HistoryEntry>;
}

export class CoverageLedger extends Context.Service<
  CoverageLedger,
  {
    readonly propose: (
      reviewId: C.ReviewId,
      taskId: C.TaskId,
      update: C.CoverageUpdateProposal,
    ) => Effect.Effect<C.CoverageUnit, C.ReviewError>;
    readonly close: (
      reviewId: C.ReviewId,
      reason: CloseReason,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly read: (reviewId: C.ReviewId) => Effect.Effect<CoverageView, C.ReviewError>;
    /** Adopt units assessed by cross-review reuse. Backend-only, idempotent by unit id. */
    readonly seed: (
      reviewId: C.ReviewId,
      taskId: C.TaskId,
      units: ReadonlyArray<C.CoverageUnit>,
    ) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/security/CoverageLedger") {}

/** `unfinished` is backend closure only. Terminal units cannot be reopened in this snapshot. */
const transitions: Readonly<Record<C.CoverageDisposition, ReadonlyArray<C.CoverageDisposition>>> = {
  pending: ["in_progress", "blocked", "not_applicable", "unfinished"],
  in_progress: ["in_progress", "investigated", "blocked", "not_applicable", "unfinished"],
  blocked: ["in_progress", "blocked", "not_applicable", "unfinished"],
  investigated: [],
  not_applicable: [],
  unfinished: [],
};
const isOpen = (unit: C.CoverageUnit) =>
  ["pending", "in_progress", "blocked"].includes(unit.disposition);
const fail = (code: string) =>
  new C.ReviewError({
    code: `COVERAGE_${code}`,
    message: `Security coverage operation rejected (${code}).`,
    field: null,
    retry: "none",
  });
const isReviewError = Schema.is(C.ReviewError);
const mapError = (cause: unknown) => (isReviewError(cause) ? cause : fail("STORAGE"));
const decodeReview = Schema.decodeEffect(C.ReviewId);
const decodeTask = Schema.decodeEffect(C.TaskId);
const decodeProposal = Schema.decodeEffect(C.CoverageUpdateProposal);
const decodeUnit = Schema.decodeUnknownEffect(C.CoverageUnit);
const decodeReason = Schema.decodeEffect(CloseReason);
const encode = Schema.encodeSync(Schema.fromJsonString(HistoryEvent));
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryEvent), {
  onExcessProperty: "error",
});
const encodeUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const same = (a: unknown, b: unknown) => encodeUnknown(a) === encodeUnknown(b);
const prefix = (a: ReadonlyArray<unknown>, b: ReadonlyArray<unknown>) =>
  a.length <= b.length && a.every((value, i) => same(value, b[i]));
const identity = (unit: C.CoverageUnit) => [
  unit.id,
  unit.surface,
  unit.boundary,
  unit.subsystem,
  unit.attackClass,
  unit.sourceVersion,
  unit.key,
];
interface Row {
  readonly seq: number;
  readonly at: number;
  readonly body: string;
}
const MAX_EVENT_BYTES = 1024 * 1024;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Reconstruct from validated immutable snapshots; malformed history never yields partial coverage.
  const load = Effect.fn("CoverageLedger.load")(function* (reviewId: C.ReviewId) {
    yield* decodeReview(reviewId).pipe(Effect.mapError(() => fail("INVALID_REVIEW")));
    const rows =
      yield* sql<Row>`SELECT seq, at, body FROM review_security_coverage_history WHERE review_id = ${reviewId} ORDER BY seq`;
    const units = new Map<C.CoverageUnitId, C.CoverageUnit>();
    const history: HistoryEntry[] = [];
    let closedReason: CloseReason | null = null;
    let closingReason: CloseReason | null = null;
    for (const row of rows) {
      if (closedReason !== null || Buffer.byteLength(row.body) > MAX_EVENT_BYTES)
        return yield* fail("MALFORMED_HISTORY");
      const event = yield* decode(row.body).pipe(Effect.mapError(() => fail("MALFORMED_HISTORY")));
      if (event.kind === "closed") {
        if (
          [...units.values()].some(isOpen) ||
          (closingReason !== null && closingReason !== event.reason)
        )
          return yield* fail("MALFORMED_HISTORY");
        closedReason = event.reason;
      } else {
        const unit = event.unit;
        const previous = units.get(unit.id);
        if (event.kind === "unfinished") {
          if (
            previous === undefined ||
            !isOpen(previous) ||
            !same(unit, { ...previous, disposition: "unfinished" }) ||
            (closingReason !== null && closingReason !== event.reason)
          )
            return yield* fail("MALFORMED_HISTORY");
          closingReason = event.reason;
        } else if (event.kind === "carried") {
          if (closingReason !== null || previous !== undefined)
            return yield* fail("MALFORMED_HISTORY");
        } else {
          if (
            closingReason !== null ||
            unit.producerTaskId !== event.taskId ||
            unit.disposition === "unfinished"
          )
            return yield* fail("MALFORMED_HISTORY");
          if (previous === undefined) {
            if (
              unit.disposition !== "pending" ||
              unit.checks.length !== 0 ||
              unit.evidenceRefs.length !== 0
            )
              return yield* fail("MALFORMED_HISTORY");
          } else {
            if (
              !same(identity(previous), identity(unit)) ||
              !transitions[previous.disposition].includes(unit.disposition) ||
              !prefix(previous.checks, unit.checks) ||
              !prefix(previous.evidenceRefs, unit.evidenceRefs) ||
              (previous.inputs !== undefined && !same(previous.inputs, unit.inputs)) ||
              !prefix(previous.claims ?? [], unit.claims ?? []) ||
              unit.checks
                .slice(previous.checks.length)
                .some((check) => check.producerTaskId !== event.taskId)
            )
              return yield* fail("MALFORMED_HISTORY");
          }
          if (new Set(unit.checks.map((check) => check.id)).size !== unit.checks.length)
            return yield* fail("MALFORMED_HISTORY");
          const claims = unit.claims ?? [];
          if (new Set(claims.map((claim) => claim.rootCauseId)).size !== claims.length)
            return yield* fail("MALFORMED_HISTORY");
          if (unit.key !== undefined && claims.some((claim) => claim.unitKey !== unit.key))
            return yield* fail("MALFORMED_HISTORY");
        }
        units.set(unit.id, unit);
      }
      history.push({ sequence: row.seq, at: row.at, event });
    }
    if (closingReason !== null && closedReason === null) return yield* fail("MALFORMED_HISTORY");
    return { units: [...units.values()], history, closedReason } satisfies CoverageView;
  });

  const append = Effect.fn("CoverageLedger.append")(function* (
    reviewId: C.ReviewId,
    event: HistoryEvent,
  ) {
    const body = encode(event);
    if (Buffer.byteLength(body) > MAX_EVENT_BYTES) return yield* fail("LIMIT");
    const at = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO review_security_coverage_history (review_id, at, body) VALUES (${reviewId}, ${at}, ${body})`;
  });

  const propose: CoverageLedger["Service"]["propose"] = (reviewId, taskId, input) =>
    Effect.gen(function* () {
      yield* decodeReview(reviewId).pipe(Effect.mapError(() => fail("INVALID_REVIEW")));
      const producerTaskId = yield* decodeTask(taskId).pipe(
        Effect.mapError(() => fail("INVALID_TASK")),
      );
      const update = yield* decodeProposal(input).pipe(
        Effect.mapError(() => fail("INVALID_PROPOSAL")),
      );
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const state = yield* load(reviewId);
          if (state.closedReason !== null) return yield* fail("CLOSED");
          let unit: C.CoverageUnit;
          if (update.kind === "add_unit") {
            if (state.units.some((unit) => unit.id === update.unit.id))
              return yield* fail("DUPLICATE_UNIT");
            const claims = update.unit.claims ?? [];
            if (new Set(claims.map((claim) => claim.rootCauseId)).size !== claims.length)
              return yield* fail("DUPLICATE_CLAIM");
            if (
              update.unit.key !== undefined &&
              claims.some((claim) => claim.unitKey !== update.unit.key)
            )
              return yield* fail("INVALID_CLAIM");
            unit = {
              ...update.unit,
              producerTaskId,
              disposition: "pending",
              checks: [],
              evidenceRefs: [],
            };
          } else {
            const previous = state.units.find((unit) => unit.id === update.unitId);
            if (previous === undefined) return yield* fail("UNKNOWN_UNIT");
            if (
              update.requestedDisposition === "unfinished" ||
              !transitions[previous.disposition].includes(update.requestedDisposition)
            )
              return yield* fail("ILLEGAL_TRANSITION");
            if (
              previous.inputs !== undefined &&
              update.inputs !== undefined &&
              !same(previous.inputs, update.inputs)
            )
              return yield* fail("INPUT_MISMATCH");
            const checks = [
              ...previous.checks,
              ...update.checks.map((check) => ({ ...check, producerTaskId })),
            ];
            if (new Set(checks.map((check) => check.id)).size !== checks.length)
              return yield* fail("DUPLICATE_CHECK");
            if (update.requestedDisposition === "investigated" && checks.length === 0)
              return yield* fail("CHECK_REQUIRED");
            const claims = [...(previous.claims ?? []), ...(update.claims ?? [])];
            if (new Set(claims.map((claim) => claim.rootCauseId)).size !== claims.length)
              return yield* fail("DUPLICATE_CLAIM");
            if (
              previous.key !== undefined &&
              claims.some((claim) => claim.unitKey !== previous.key)
            )
              return yield* fail("INVALID_CLAIM");
            const inputs = previous.inputs ?? update.inputs;
            unit = {
              ...previous,
              producerTaskId,
              disposition: update.requestedDisposition,
              checks,
              evidenceRefs: [...previous.evidenceRefs, ...update.evidenceRefs],
              ...(inputs === undefined ? {} : { inputs }),
              claims,
              blockers: update.blockers,
              remainingWork: update.remainingWork,
            };
          }
          yield* append(reviewId, { kind: "proposal", taskId: producerTaskId, unit });
          return unit;
        }),
      );
    }).pipe(Effect.mapError(mapError));

  const close: CoverageLedger["Service"]["close"] = (reviewId, input) =>
    Effect.gen(function* () {
      const reason = yield* decodeReason(input).pipe(Effect.mapError(() => fail("INVALID_REASON")));
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const state = yield* load(reviewId);
          if (state.closedReason !== null) {
            if (state.closedReason !== reason) return yield* fail("CLOSED");
            return;
          }
          for (const unit of state.units) {
            if (isOpen(unit))
              yield* append(reviewId, {
                kind: "unfinished",
                reason,
                unit: { ...unit, disposition: "unfinished" },
              });
          }
          yield* append(reviewId, { kind: "closed", reason });
        }),
      );
    }).pipe(Effect.mapError(mapError));

  const read: CoverageLedger["Service"]["read"] = (reviewId) =>
    load(reviewId).pipe(Effect.mapError(mapError));

  const seed: CoverageLedger["Service"]["seed"] = (reviewId, taskId, input) =>
    Effect.gen(function* () {
      yield* decodeReview(reviewId).pipe(Effect.mapError(() => fail("INVALID_REVIEW")));
      const producerTaskId = yield* decodeTask(taskId).pipe(
        Effect.mapError(() => fail("INVALID_TASK")),
      );
      const units = yield* Effect.forEach(input, (unit) =>
        decodeUnit(unit).pipe(Effect.mapError(() => fail("INVALID_UNIT"))),
      );
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const state = yield* load(reviewId);
          if (state.closedReason !== null) return yield* fail("CLOSED");
          const existing = new Set(state.units.map((unit) => unit.id));
          for (const unit of units) {
            if (existing.has(unit.id)) continue;
            yield* append(reviewId, {
              kind: "carried",
              taskId: producerTaskId,
              unit: { ...unit, producerTaskId },
            });
            existing.add(unit.id);
          }
        }),
      );
    }).pipe(Effect.mapError(mapError));
  return CoverageLedger.of({ propose, close, read, seed });
});

export const layer = Layer.effect(CoverageLedger, make);
