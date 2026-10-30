import { assert, describe, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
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

const fixture = (setting: string | null) => {
  const calls: Array<string> = [];
  const client = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((req) => {
      calls.push(`${req.method} ${req.url}`);
      return Effect.succeed(HttpClientResponse.fromWeb(req, new Response("{}", { status: 404 })));
    }),
  );
  const access = Layer.succeed(Settings.CredentialAccess, {
    get: () =>
      Effect.succeed({
        put: () => Effect.void,
        resolve: () => Effect.succeed("token"),
        resolveExact: () => Effect.succeed({ state: "present" as const, value: "token" }),
        remove: () => Effect.void,
      }),
  });
  // An open attempt from before the restart, and the setting, are seeded before the layer builds.
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Migrations.runMigrations();
      const attempts = yield* Store.DeepSecurityAttemptStore.pipe(Effect.provide(Store.layer));
      yield* attempts.begin(request);
      const status = (phase: C.DeepSecurityAttemptPhase, flowRef: string | null) => ({
        attemptId: request.attemptId,
        phase,
        flowRef,
        capacityReleased: false,
      });
      yield* attempts.append(status("creating", null));
      yield* attempts.append(status("running", "7"));
      if (setting !== null)
        yield* sql`INSERT INTO review_deep_security_settings VALUES (1, ${setting})`;
    }),
  );
  const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
  const layer = Startup.makeLayer(client).pipe(
    Layer.provide(access),
    Layer.provideMerge(seeded.pipe(Layer.provideMerge(sqlite))),
  );
  return { calls, layer };
};

const enabled = JSON.stringify({
  enabled: true,
  baseUrl: "http://deep.test",
  credentialRef: "deep-security-service",
});

describe("DeepSecurityStartup", () => {
  it.live("runs nothing and makes no call while the setting is off", () => {
    const { calls, layer } = fixture(null);
    return Effect.gen(function* () {
      const worker = yield* Worker.DeepSecurityWorker;
      const failure = yield* Effect.flip(worker.start(request));
      assert.strictEqual(failure._tag, "DeepSecurityDisabledError");
      assert.deepStrictEqual(calls, []);
    }).pipe(Effect.provide(layer));
  });

  it.live("stays off for a disabled or invalid saved setting", () => {
    const disabled = fixture(JSON.stringify({ ...JSON.parse(enabled), enabled: false }));
    const invalid = fixture(JSON.stringify({ ...JSON.parse(enabled), baseUrl: "file:///x" }));
    return Effect.gen(function* () {
      for (const { calls, layer } of [disabled, invalid]) {
        yield* Effect.gen(function* () {
          const worker = yield* Worker.DeepSecurityWorker;
          assert.strictEqual(
            (yield* Effect.flip(worker.start(request)))._tag,
            "DeepSecurityDisabledError",
          );
        }).pipe(Effect.provide(layer));
        assert.deepStrictEqual(calls, []);
      }
    });
  });

  it.live("reconciles open attempts at startup only when enabled", () => {
    const { calls, layer } = fixture(enabled);
    return Effect.gen(function* () {
      yield* Worker.DeepSecurityWorker;
      assert.isTrue(calls.some((call) => call.startsWith("PUT ")));
      assert.isTrue(calls.every((call) => call.includes("http://deep.test")));
    }).pipe(Effect.provide(layer));
  });
});
