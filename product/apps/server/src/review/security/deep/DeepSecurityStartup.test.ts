import { assert, describe, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Capacity from "./DeepSecurityCapacity.ts";
import * as Containers from "../../worker/ContainerController.ts";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../../persistence/Migrations.ts";
import * as Settings from "../../ReviewSettingsService.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";
import * as Startup from "./DeepSecurityStartup.ts";
import * as Worker from "./DeepSecurityWorker.ts";

const decodeRequest = Schema.decodeSync(C.DeepSecurityRequest);
const request = decodeRequest({
  attemptId: "attempt-1",
  marker: "vibesec-attempt:attempt-1",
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

const identity = {
  serviceIdentity: `sha256:${"a".repeat(64)}`,
  targetIdentity: "snapshot:snapshot-1/target:target-1",
};

const fixture = (
  setting: string | null,
  mode: "none" | "many" | "finished" | "broken" | "read-failure" = "many",
) => {
  let credentialReads = 0;
  const calls: Array<string> = [];
  const client = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((req) => {
      calls.push(`${req.method} ${req.url}`);
      return Effect.succeed(HttpClientResponse.fromWeb(req, new Response("{}", { status: 404 })));
    }),
  );
  const access = Layer.succeed(Settings.CredentialAccess, {
    get: () => {
      credentialReads++;
      return Effect.succeed({
        put: () => Effect.void,
        resolve: () => Effect.succeed("token"),
        resolveExact: () => Effect.succeed({ state: "present" as const, value: "token" }),
        remove: () => Effect.void,
      });
    },
  });
  // An open attempt from before the restart, and the setting, are seeded before the layer builds.
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Migrations.runMigrations();
      const attempts = yield* Store.DeepSecurityAttemptStore.pipe(Effect.provide(Store.layer));
      if (mode === "many" || mode === "finished") {
        for (let index = 0; index < (mode === "many" ? 3 : 1); index++) {
          const attemptId = C.DeepSecurityAttemptId.make(`attempt-${index}`);
          yield* attempts.begin(
            { ...request, attemptId, marker: `vibesec-attempt:${attemptId}` },
            identity,
          );
          yield* attempts.append({
            attemptId,
            phase: mode === "finished" ? "finished" : "running",
            flowRef: String(index),
            capacityReleased: false,
          });
        }
      }
      if (mode === "broken")
        yield* sql`INSERT INTO review_deep_security_transitions (attempt_id,phase,at,body) VALUES ('orphan','running',0,'invalid')`;
      if (mode === "read-failure") yield* sql`DROP TABLE review_deep_security_attempts`;
      if (setting !== null)
        yield* sql`INSERT INTO review_deep_security_settings VALUES (1, ${setting})`;
    }),
  );
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const layer = Startup.makeLayer(client).pipe(
    Layer.provide(access),
    Layer.provideMerge(seeded.pipe(Layer.provideMerge(sqlite))),
  );
  return { calls, layer, reads: () => credentialReads };
};

const enabled = JSON.stringify({
  enabled: true,
  baseUrl: "http://deep.test",
  credentialRef: "deep-security-service",
});

describe("DeepSecurityStartup", () => {
  it.live("runs nothing and makes no call while the setting is off", () => {
    const test = fixture(null);
    const { calls, layer } = test;
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const failure = yield* Effect.flip(worker.start(request));
      assert.strictEqual(failure._tag, "DeepSecurityDisabledError");
      assert.deepStrictEqual(calls, []);
      assert.strictEqual(test.reads(), 0);
    }).pipe(Effect.provide(layer));
  });

  it.live("stays off for a disabled or invalid saved setting", () => {
    const disabled = fixture(JSON.stringify({ ...JSON.parse(enabled), enabled: false }));
    const invalid = fixture(JSON.stringify({ ...JSON.parse(enabled), baseUrl: "file:///x" }));
    return Effect.gen(function* () {
      for (const test of [disabled, invalid]) {
        const { calls, layer } = test;
        yield* Effect.gen(function* () {
          const worker = yield* Worker.DeepSecurityWorker;
          assert.strictEqual(
            (yield* Effect.flip(worker.start(request)))._tag,
            "DeepSecurityDisabledError",
          );
        }).pipe(Effect.provide(layer));
        assert.deepStrictEqual(calls, []);
        assert.strictEqual(test.reads(), 0);
      }
    });
  });

  it.live.each(["none", "many", "finished", "broken", "read-failure"] as const)(
    "restores local ownership before exposing capacity: %s",
    (mode) => {
      const test = fixture(enabled, mode);
      return Effect.gen(function* () {
        const worker = yield* Worker.DeepSecurityWorker;
        const capacity = yield* Containers.ExecutionCapacity;
        const status = yield* Capacity.DeepSecurityStartupStatus;
        const store = yield* Store.DeepSecurityAttemptStore;
        assert.strictEqual(
          (yield* Effect.flip(worker.start(request)))._tag,
          "DeepSecurityDisabledError",
        );
        assert.deepStrictEqual(test.calls, []);
        assert.strictEqual(test.reads(), 0);
        assert.strictEqual(status.quarantined, mode !== "none");
        assert.strictEqual(status.ownershipReadFailed, mode === "read-failure");
        assert.strictEqual(
          status.unresolved.length,
          mode === "many" ? 3 : mode === "finished" ? 1 : 0,
        );
        assert.deepStrictEqual(status.unreadable, mode === "broken" ? ["orphan"] : []);
        if (mode === "none") {
          const lease = yield* capacity.acquireContainer(2);
          assert.strictEqual(yield* capacity.containerSlots(lease), 2);
          yield* capacity.releaseContainer(lease);
        } else {
          assert.isTrue(yield* capacity.ownsContainer("deep-security:unresolved-ownership"));
          const waiting = yield* Effect.forkChild(capacity.acquireContainer());
          yield* Effect.yieldNow;
          assert.isUndefined(waiting.pollUnsafe());
          yield* Fiber.interrupt(waiting);
        }
        if (mode !== "read-failure") {
          const after = yield* store.listOpen();
          assert.deepStrictEqual(
            after.open.map((item) => item.request.attemptId),
            status.unresolved,
          );
          assert.isTrue(after.open.every((item) => !item.status.capacityReleased));
          if (mode === "finished") assert.strictEqual(after.open[0]?.status.phase, "finished");
        }
      }).pipe(Effect.provide(test.layer));
    },
  );
});
