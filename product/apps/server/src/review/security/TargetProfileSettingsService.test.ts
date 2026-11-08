import { assert, describe, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrations from "../../persistence/Migrations.ts";
import * as Authority from "../ReviewAuthority.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Service from "./TargetProfileSettingsService.ts";
import * as Targets from "./TargetService.ts";

const toJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const secret = "target-account-secret-canary";
const edit = {
  repositoryId: "repo",
  port: 3000,
  seedDigest: `sha256:${"a".repeat(64)}`,
  profile: {
    id: "http",
    startCommandId: "start",
    resetCommandId: "reset",
    readinessPath: "/ready",
    accountRefs: ["alice"],
    rules: [],
  },
};
const fixture = () => {
  let reads = 0;
  const commands: Record<string, ReadonlyArray<string>> = {
    start: ["node", "app.js"],
    reset: ["node", "reset.js"],
  };
  const layer = Service.layer.pipe(
    Layer.provide(
      Layer.succeed(Service.TargetPreparationActions, {
        commands,
        accounts: {
          alice: {
            repositoryId: "repo",
            actorId: "alice",
            credentialRef: C.ConnectionId.make("target-test-alice"),
          },
        },
      }),
    ),
    Layer.provide(
      Layer.mock(Authority.ReviewAuthority)({
        owner: () => Effect.succeed({} as C.EnvironmentAuthenticatedPrincipal["Service"]),
      }),
    ),
    Layer.provide(
      Layer.mock(Settings.CredentialAccess)({
        get: () => {
          reads++;
          return Effect.succeed({ resolve: () => Effect.succeed(secret) } as never);
        },
      }),
    ),
    Layer.provideMerge(
      Layer.succeed(C.EnvironmentAuthenticatedPrincipal, {
        sessionId: C.AuthSessionId.make("owner"),
        subject: "owner",
        method: "bearer-access-token",
        scopes: new Set<C.AuthEnvironmentScope>(["access:write"]),
      }),
    ),
    Layer.provideMerge(Configuration.layer),
    Layer.provideMerge(Layer.effectDiscard(Migrations.runMigrations())),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  );
  return {
    layer,
    reads: () => reads,
    revokeCommands: () => {
      delete commands.start;
    },
  };
};
const register = Effect.gen(function* () {
  const store = yield* Configuration.ReviewConfigurationStore;
  for (const id of ["repo", "other"])
    yield* store.putRepository({
      id,
      projectId: C.ProjectId.make(id),
      version: 1,
      projectPath: "/fixture",
      root: "/fixture",
      untrackedPaths: [],
      capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
    });
});
describe("target profile settings", () => {
  it.effect("target_profile_is_repository_scoped", () => {
    const f = fixture();
    return Effect.gen(function* () {
      yield* register;
      const settings = yield* Service.TargetProfileSettingsService;
      yield* settings.save(edit);
      assert.lengthOf(yield* settings.list("repo"), 1);
      assert.deepStrictEqual(yield* settings.list("other"), []);
      assert.strictEqual(
        (yield* Effect.flip(settings.validate("other", "http"))).code,
        "TARGET_DENIED",
      );
      const registry = yield* Targets.TargetRegistry;
      assert.strictEqual((yield* registry.get("http")).repositoryId, "repo");
      assert.strictEqual(
        (yield* Effect.flip(
          settings.save({
            ...edit,
            repositoryId: "other",
            profile: { ...edit.profile, accountRefs: [] },
          }),
        )).code,
        "TARGET_DENIED",
      );
    }).pipe(Effect.provide(f.layer));
  });
  it.effect("target_settings_never_return_secret_values", () => {
    const f = fixture();
    return Effect.gen(function* () {
      yield* register;
      const settings = yield* Service.TargetProfileSettingsService;
      const saved = yield* settings.save(edit);
      assert.notInclude(toJson([saved, yield* settings.list("repo")]), secret);
      assert.strictEqual(f.reads(), 0);
      const registry = yield* Targets.TargetRegistry;
      assert.deepStrictEqual(yield* registry.account("alice"), {
        actorId: "alice",
        headers: { Authorization: `Bearer ${secret}` },
      });
      const sql = yield* SqlClient.SqlClient;
      assert.notInclude(toJson(yield* sql`SELECT * FROM review_target_profiles`), secret);
    }).pipe(Effect.provide(f.layer));
  });
  it.effect("profiles_can_be_removed_after_backend_actions_are_withdrawn", () => {
    const f = fixture();
    return Effect.gen(function* () {
      yield* register;
      const settings = yield* Service.TargetProfileSettingsService;
      yield* settings.save(edit);
      f.revokeCommands();
      assert.strictEqual(
        (yield* Effect.flip(settings.remove("other", "http"))).code,
        "TARGET_DENIED",
      );
      yield* settings.remove("repo", "http");
      assert.deepStrictEqual(yield* settings.list("repo"), []);
      assert.strictEqual(
        (yield* Effect.flip(settings.validate("repo", "http"))).code,
        "TARGET_DENIED",
      );
    }).pipe(Effect.provide(f.layer));
  });
  it.effect("profile_commands_are_registered_ids_only", () => {
    const f = fixture();
    return Effect.gen(function* () {
      yield* register;
      const settings = yield* Service.TargetProfileSettingsService;
      for (const command of ["node app.js", "start; rm -rf /", "unregistered"])
        assert.strictEqual(
          (yield* Effect.flip(
            settings.save({ ...edit, profile: { ...edit.profile, startCommandId: command } }),
          )).code,
          "TARGET_DENIED",
        );
      assert.deepStrictEqual(yield* settings.list("repo"), []);
    }).pipe(Effect.provide(f.layer));
  });
});
