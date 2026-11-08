import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../persistence/Migrations.ts";
import * as Ledger from "./CoverageLedger.ts";

const database = Ledger.layer.pipe(
  Layer.provideMerge(Layer.effectDiscard(Migrations.runMigrations())),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);
const review = C.ReviewId.make("review");
const task = C.TaskId.make("task");
const add = {
  kind: "add_unit",
  unit: {
    id: "unit",
    surface: "GET /notes/:id",
    boundary: "owner",
    subsystem: "notes",
    attackClass: "object_ownership",
    sourceVersion: "head",
    blockers: ["missing fixture"],
    remainingWork: ["test second actor"],
  },
};
const check = {
  id: "source-check",
  kind: "source_assessment",
  summary: "Followed the owner predicate",
  sourceRefs: [{ artifactId: "source", path: "route.ts", startLine: 1, endLine: 4 }],
  evidenceRefs: [],
};
const decode = Schema.decodeUnknownSync(C.CoverageUpdateProposal);
const encodeUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeUnit = Schema.decodeUnknownSync(C.CoverageUnit);
const update = (requestedDisposition: string, checks: unknown[] = []) =>
  decode({
    kind: "update_unit",
    unitId: "unit",
    requestedDisposition,
    checks,
    evidenceRefs: [],
    blockers: [],
    remainingWork: [],
  });
const test = <E>(
  name: string,
  body: (
    ledger: Ledger.CoverageLedger["Service"],
    sql: SqlClient.SqlClient,
  ) => Effect.Effect<void, E>,
) =>
  it.effect(name, () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger.CoverageLedger;
      const sql = yield* SqlClient.SqlClient;
      yield* body(ledger, sql);
    }).pipe(Effect.provide(database)),
  );

test("model_cannot_set_ledger_state_directly", (ledger) =>
  Effect.gen(function* () {
    expect("set" in ledger).toBe(false);
    for (const input of [
      { ...add, disposition: "investigated" },
      { ...add, unit: { ...add.unit, disposition: "investigated" } },
      { kind: "update_unit", unitId: "unit", disposition: "investigated" },
    ]) {
      expect(() => decode(input)).toThrow();
      expect(
        (yield* Effect.result(
          ledger.propose(review, task, input as unknown as C.CoverageUpdateProposal),
        ))._tag,
      ).toBe("Failure");
    }
    expect((yield* ledger.read(review)).units).toEqual([]);
  }));

test("investigated_requires_a_recorded_check", (ledger) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    yield* ledger.propose(review, task, update("in_progress"));
    expect((yield* Effect.result(ledger.propose(review, task, update("investigated"))))._tag).toBe(
      "Failure",
    );
    expect((yield* ledger.read(review)).units[0]?.disposition).toBe("in_progress");
    expect(
      (yield* Effect.result(
        ledger.propose(review, "" as C.TaskId, update("investigated", [check])),
      ))._tag,
    ).toBe("Failure");
    const investigated = yield* ledger.propose(review, task, update("investigated", [check]));
    expect(investigated.checks[0]?.producerTaskId).toBe(task);
  }));

test("illegal_transition_is_rejected", (ledger) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    expect(
      (yield* Effect.result(ledger.propose(review, task, update("investigated", [check]))))._tag,
    ).toBe("Failure");
    yield* ledger.propose(review, task, update("not_applicable"));
    expect((yield* Effect.result(ledger.propose(review, task, update("in_progress"))))._tag).toBe(
      "Failure",
    );
  }));

test("budget_exhaustion_leaves_units_unfinished", (ledger) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    yield* ledger.propose(review, task, decode({ ...add, unit: { ...add.unit, id: "blocked" } }));
    yield* ledger.propose(
      review,
      task,
      decode({
        ...update("blocked"),
        unitId: "blocked",
        blockers: ["target unavailable"],
        remainingWork: ["retry target"],
      }),
    );
    const before = yield* ledger.read(review);
    yield* ledger.close(review, "budget_exhausted");
    const after = yield* ledger.read(review);
    expect(after.closedReason).toBe("budget_exhausted");
    expect(after.units).toEqual(
      before.units.map((unit) => ({ ...unit, disposition: "unfinished" })),
    );
    expect((yield* Effect.result(ledger.propose(review, task, update("in_progress"))))._tag).toBe(
      "Failure",
    );
    expect(
      (yield* Effect.result(
        ledger.propose(review, task, decode({ ...add, unit: { ...add.unit, id: "late" } })),
      ))._tag,
    ).toBe("Failure");
    yield* ledger.close(review, "budget_exhausted");
    expect(yield* ledger.read(review)).toEqual(after);
  }));

test("ledger_history_is_append_only", (ledger, sql) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    const before = (yield* ledger.read(review)).history;
    yield* ledger.propose(review, task, update("in_progress", [check]));
    yield* ledger.close(review, "cancelled");
    const history = (yield* ledger.read(review)).history;
    expect(history.slice(0, before.length)).toEqual(before);
    expect(history.length).toBe(4);
    for (const operation of [
      sql`UPDATE review_security_coverage_history SET body = '{}'`,
      sql`DELETE FROM review_security_coverage_history`,
    ]) {
      expect((yield* Effect.result(operation))._tag).toBe("Failure");
    }
    expect((yield* ledger.read(review)).history).toEqual(history);
  }));

test("investigated_unit_is_not_reported_secure", (ledger) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    yield* ledger.propose(review, task, update("in_progress"));
    yield* ledger.propose(review, task, update("investigated", [check]));
    yield* ledger.close(review, "complete");
    const state = yield* ledger.read(review);
    expect(state.units[0]?.disposition).toBe("investigated");
    expect(encodeUnknown(state)).not.toMatch(/"secure"|"safe"|"clean"/);
    expect(() => decodeUnit({ ...state.units[0], disposition: "secure" })).toThrow();
  }));

test("invalid_review_ids_are_rejected_at_every_entry_point", (ledger) =>
  Effect.gen(function* () {
    const invalid = "" as C.ReviewId;
    expect((yield* Effect.result(ledger.read(invalid)))._tag).toBe("Failure");
    expect((yield* Effect.result(ledger.close(invalid, "failed")))._tag).toBe("Failure");
  }));

test("reviews_are_isolated_and_closed_empty_reviews_stay_closed", (ledger) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    const other = C.ReviewId.make("other");
    expect((yield* ledger.read(other)).units).toEqual([]);
    expect((yield* Effect.flip(ledger.propose(other, task, update("in_progress")))).code).toBe(
      "COVERAGE_UNKNOWN_UNIT",
    );
    yield* ledger.close(other, "failed");
    expect((yield* Effect.flip(ledger.propose(other, task, decode(add)))).code).toBe(
      "COVERAGE_CLOSED",
    );
    expect((yield* ledger.read(review)).closedReason).toBeNull();
  }));

test("checks_and_evidence_are_retained_across_tasks_and_duplicate_checks_are_rejected", (ledger) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    const proposal = {
      ...update("in_progress", [check]),
      evidenceRefs: [C.ObservationId.make("observation")],
    };
    yield* ledger.propose(review, task, decode(proposal));
    const before = yield* ledger.read(review);
    expect(
      (yield* Effect.flip(ledger.propose(review, task, update("investigated", [check])))).code,
    ).toBe("COVERAGE_DUPLICATE_CHECK");
    expect(yield* ledger.read(review)).toEqual(before);
    const secondTask = C.TaskId.make("challenge");
    const unit = yield* ledger.propose(review, secondTask, update("investigated"));
    expect(unit.checks[0]?.producerTaskId).toBe(task);
    expect(unit.producerTaskId).toBe(secondTask);
    expect(unit.evidenceRefs).toEqual(["observation"]);
  }));

test("models_cannot_close_units_or_redefine_their_surface", (ledger) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    expect((yield* Effect.flip(ledger.propose(review, task, update("unfinished")))).code).toBe(
      "COVERAGE_ILLEGAL_TRANSITION",
    );
    expect(
      (yield* Effect.flip(
        ledger.propose(
          review,
          task,
          decode({ ...add, unit: { ...add.unit, surface: "another route" } }),
        ),
      )).code,
    ).toBe("COVERAGE_DUPLICATE_UNIT");
  }));

test("malformed_or_inconsistent_history_fails_closed", (ledger, sql) =>
  Effect.gen(function* () {
    yield* ledger.propose(review, task, decode(add));
    yield* sql`INSERT INTO review_security_coverage_history (review_id, at, body) VALUES (${review}, 1, 'not-json')`;
    for (const operation of [
      ledger.read(review),
      ledger.propose(review, task, update("in_progress")),
      ledger.close(review, "failed"),
    ]) {
      expect((yield* Effect.flip(operation)).code).toBe("COVERAGE_MALFORMED_HISTORY");
    }
    const other = C.ReviewId.make("inconsistent");
    const unit = yield* ledger.propose(other, task, decode(add));
    const body = encodeUnknown({
      kind: "proposal",
      taskId: "wrong-task",
      unit: { ...unit, disposition: "in_progress" },
    });
    yield* sql`INSERT INTO review_security_coverage_history (review_id, at, body) VALUES (${other}, 1, ${body})`;
    expect((yield* Effect.flip(ledger.read(other))).code).toBe("COVERAGE_MALFORMED_HISTORY");
  }));

test("all_close_reasons_preserve_terminal_units_and_remaining_work", (ledger) =>
  Effect.gen(function* () {
    for (const reason of ["complete", "budget_exhausted", "cancelled", "failed"] as const) {
      const id = C.ReviewId.make(reason);
      yield* ledger.propose(id, task, decode(add));
      yield* ledger.propose(id, task, decode({ ...add, unit: { ...add.unit, id: "irrelevant" } }));
      yield* ledger.propose(
        id,
        task,
        decode({ ...update("not_applicable"), unitId: "irrelevant" }),
      );
      const before = yield* ledger.read(id);
      yield* ledger.close(id, reason);
      const after = yield* ledger.read(id);
      expect(after.units[0]).toEqual({ ...before.units[0], disposition: "unfinished" });
      expect(after.units[1]).toEqual(before.units[1]);
      const conflicting = reason === "failed" ? "cancelled" : "failed";
      expect((yield* Effect.flip(ledger.close(id, conflicting))).code).toBe("COVERAGE_CLOSED");
    }
  }));
