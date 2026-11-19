import { assert, describe, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../../persistence/Migrations.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";

const database = Store.layer.pipe(
  Layer.provideMerge(Layer.effectDiscard(Migrations.runMigrations())),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

const decodeRequest = Schema.decodeSync(C.DeepSecurityRequest);
const request = (attemptId = "attempt-1") =>
  decodeRequest({
    attemptId,
    marker: `vibesec-attempt:${attemptId}`,
    reviewId: "review-1",
    snapshotId: "snapshot-1",
    targetId: "target-1",
    scope: {
      kind: "authorization",
      targetUrl: "http://target:3000",
      actorIds: ["alice", "bob"],
      question: "Can a non-owner read another user's note?",
    },
    budgets: { deadlineMs: 60_000, outputBytes: 2048, modelRequests: { mode: "unknown-internal" } },
  });
const status = (
  attemptId: string,
  phase: C.DeepSecurityAttemptPhase,
  flowRef: string | null = null,
  capacityReleased = false,
): C.DeepSecurityAttemptStatus => ({
  attemptId: C.DeepSecurityAttemptId.make(attemptId),
  phase,
  flowRef,
  capacityReleased,
});
const encodeRequest = Schema.encodeSync(C.DeepSecurityRequest);
const good = Schema.encodeSync(Schema.fromJsonString(C.DeepSecurityRequest));
const identity = {
  serviceIdentity: `sha256:${"a".repeat(64)}`,
  targetIdentity: "snapshot:snapshot-1/target:target-1",
};
const flip = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.flip(effect);

describe("DeepSecurityAttemptStore", () => {
  it.effect("round-trips intent and the latest status, and lists only open attempts", () =>
    Effect.gen(function* () {
      const store = yield* Store.DeepSecurityAttemptStore;
      const begun = yield* store.begin(request("a"), identity);
      assert.strictEqual(begun.status.phase, "planned");
      yield* store.append(status("a", "creating"));
      yield* store.append(status("a", "running", "12"));
      const got = yield* store.get(C.DeepSecurityAttemptId.make("a"));
      assert.deepStrictEqual(got?.request, request("a"));
      assert.deepStrictEqual(got?.status, status("a", "running", "12"));
      assert.strictEqual(got?.startedAt, begun.startedAt);
      assert.strictEqual(got?.serviceIdentity, identity.serviceIdentity);
      assert.strictEqual(got?.targetIdentity, identity.targetIdentity);
      yield* store.begin(request("b"), identity);
      yield* store.append(status("b", "finished", null, true));
      const listed = yield* store.listOpen();
      assert.deepStrictEqual(
        listed.open.map((entry) => entry.request.attemptId),
        ["a"],
      );
      assert.deepStrictEqual(listed.unreadable, []);
      assert.isNull(yield* store.get(C.DeepSecurityAttemptId.make("missing")));
    }).pipe(Effect.provide(database)),
  );

  it.effect("lists every attempt of one review, finished or not", () =>
    Effect.gen(function* () {
      const store = yield* Store.DeepSecurityAttemptStore;
      yield* store.begin(request("a"), identity);
      yield* store.begin(request("b"), identity);
      yield* store.append(status("b", "finished", null, true));
      yield* store.begin(
        decodeRequest({
          ...encodeRequest(request("c")),
          reviewId: "other",
        }),
        identity,
      );
      const listed = yield* store.listForReview(C.ReviewId.make("review-1"));
      assert.deepStrictEqual(
        listed.map((entry) => [entry.request.attemptId, entry.status.phase]),
        [
          ["a", "planned"],
          ["b", "finished"],
        ],
      );
      assert.deepStrictEqual(yield* store.listForReview(C.ReviewId.make("none")), []);
    }).pipe(Effect.provide(database)),
  );

  it.effect("begin is idempotent for the same intent and refuses a different one", () =>
    Effect.gen(function* () {
      const store = yield* Store.DeepSecurityAttemptStore;
      yield* store.begin(request("a"), identity);
      yield* store.append(status("a", "creating"));
      const again = yield* store.begin(request("a"), identity);
      assert.strictEqual(again.status.phase, "creating");
      const other = { ...request("a"), reviewId: C.ReviewId.make("review-2") };
      assert.strictEqual((yield* flip(store.begin(other, identity))).reason, "conflict");
    }).pipe(Effect.provide(database)),
  );

  it.effect("accepts nothing for an unknown or finished attempt, or an invalid status", () =>
    Effect.gen(function* () {
      const store = yield* Store.DeepSecurityAttemptStore;
      assert.strictEqual((yield* flip(store.append(status("nope", "running")))).reason, "unknown");
      yield* store.begin(request("a"), identity);
      // Capacity may only be released by a finished attempt.
      assert.strictEqual(
        (yield* flip(store.append(status("a", "running", "1", true)))).reason,
        "malformed",
      );
      yield* store.append(status("a", "finished", "1", true));
      assert.strictEqual((yield* flip(store.append(status("a", "running", "1")))).reason, "closed");
    }).pipe(Effect.provide(database)),
  );

  it.effect("history is append-only", () =>
    Effect.gen(function* () {
      const store = yield* Store.DeepSecurityAttemptStore;
      const sql = yield* SqlClient.SqlClient;
      yield* store.begin(request("a"), identity);
      yield* store.append(status("a", "creating"));
      for (const operation of [
        sql`UPDATE review_deep_security_transitions SET phase = 'finished'`,
        sql`DELETE FROM review_deep_security_transitions`,
        sql`UPDATE review_deep_security_attempts SET body = '{}'`,
        sql`DELETE FROM review_deep_security_attempts`,
      ]) {
        assert.strictEqual((yield* Effect.result(operation))._tag, "Failure");
      }
      const rows = yield* sql<{
        phase: string;
      }>`SELECT phase FROM review_deep_security_transitions ORDER BY seq`;
      assert.deepStrictEqual(
        rows.map((row) => row.phase),
        ["planned", "creating"],
      );
    }).pipe(Effect.provide(database)),
  );

  it.effect("fails closed on rows that do not decode or agree", () =>
    Effect.gen(function* () {
      const store = yield* Store.DeepSecurityAttemptStore;
      const sql = yield* SqlClient.SqlClient;
      const body = (id: string, phase: string, extra: Record<string, unknown> = {}) =>
        JSON.stringify({ attemptId: id, phase, flowRef: null, capacityReleased: false, ...extra });
      const attemptRow = (id: string, text: string, marker = `vibesec-attempt:${id}`) =>
        sql`INSERT INTO review_deep_security_attempts (attempt_id, review_id, marker, body) VALUES (${id}, 'review-1', ${marker}, ${text})`;
      const transition = (id: string, phase: string, text: string) =>
        sql`INSERT INTO review_deep_security_transitions (attempt_id, phase, at, body) VALUES (${id}, ${phase}, 1, ${text})`;

      yield* attemptRow("garbage", "not json");
      yield* transition("garbage", "planned", body("garbage", "planned"));
      yield* attemptRow("wrong-marker", good(request("wrong-marker")), "vibesec-attempt:other");
      yield* transition("wrong-marker", "planned", body("wrong-marker", "planned"));
      yield* attemptRow("no-history", good(request("no-history")));
      yield* attemptRow("bad-phase", good(request("bad-phase")));
      yield* transition("bad-phase", "planned", body("bad-phase", "planned"));
      yield* transition("bad-phase", "running", body("bad-phase", "creating"));
      yield* attemptRow("not-planned", good(request("not-planned")));
      yield* transition("not-planned", "running", body("not-planned", "running"));
      yield* attemptRow("after-finish", good(request("after-finish")));
      yield* transition("after-finish", "planned", body("after-finish", "planned"));
      yield* transition(
        "after-finish",
        "finished",
        body("after-finish", "finished", { capacityReleased: true }),
      );
      yield* transition("after-finish", "running", body("after-finish", "running"));
      yield* transition("orphan", "running", body("orphan", "running"));
      yield* store.begin(request("fine"), identity);

      const broken = [
        "garbage",
        "wrong-marker",
        "no-history",
        "bad-phase",
        "not-planned",
        "after-finish",
      ];
      for (const id of broken) {
        assert.strictEqual(
          (yield* flip(store.get(C.DeepSecurityAttemptId.make(id)))).reason,
          "malformed",
          id,
        );
        assert.strictEqual(
          (yield* flip(store.append(status(id, "running")))).reason,
          "malformed",
          id,
        );
      }
      const listed = yield* store.listOpen();
      assert.deepStrictEqual(
        listed.open.map((entry) => entry.request.attemptId),
        ["fine"],
      );
      assert.deepStrictEqual([...listed.unreadable].sort(), [...broken, "orphan"].sort());
    }).pipe(Effect.provide(database)),
  );
});
