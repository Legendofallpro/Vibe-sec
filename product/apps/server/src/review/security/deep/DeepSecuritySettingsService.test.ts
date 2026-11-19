import { assert, describe, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../../persistence/Migrations.ts";
import * as Settings from "../../ReviewSettingsService.ts";
import * as Service from "./DeepSecuritySettingsService.ts";

const TOKEN = "deep-token-canary-5521";
const codes = (status: C.DeepSecuritySettingsStatus) =>
  status.unmetRequirements?.map((requirement) => requirement.code);

/** The credential store is faked in memory; the real one is the macOS keyring. */
const makeFixture = (options: { readonly credentials?: "ok" | "broken" } = {}) => {
  const secrets = new Map<string, string>();
  let credentialReads = 0;
  const access = Layer.succeed(Settings.CredentialAccess, {
    get: () => {
      credentialReads++;
      if (options.credentials === "broken")
        return Effect.fail(
          new C.ReviewError({
            code: "CREDENTIAL_UNAVAILABLE",
            message: "unavailable",
            field: null,
            retry: "none",
          }),
        );
      return Effect.succeed({
        put: (id: string, secret: string) => Effect.sync(() => void secrets.set(id, secret)),
        resolve: (id: string) => Effect.succeed(secrets.get(id) ?? ""),
        resolveExact: (id: string) =>
          Effect.succeed(
            secrets.has(id)
              ? { state: "present" as const, value: secrets.get(id)! }
              : { state: "absent" as const },
          ),
        remove: (id: string) => Effect.sync(() => void secrets.delete(id)),
      });
    },
  });
  const layer = Service.layer.pipe(
    Layer.provide(access),
    Layer.provideMerge(Layer.effectDiscard(Migrations.runMigrations())),
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  );
  return { secrets, layer, reads: () => credentialReads };
};

describe("DeepSecuritySettingsService", () => {
  it.effect("is off by default and does not touch the credential store", () => {
    const fixture = makeFixture();
    return Effect.gen(function* () {
      const settings = yield* Service.DeepSecuritySettingsService;
      const status = yield* settings.status();
      const { unmetRequirements, ...rest } = status;
      assert.deepStrictEqual(rest, {
        enabled: false,
        baseUrl: null,
        credential: "none",
        ready: false,
        qualificationReason: "protocol-unqualified",
        appliesOn: "restart",
      });
      assert.deepStrictEqual(codes(status), [
        "endpoint-missing",
        "credential-missing",
        "model-route-missing",
        "image-unpinned",
        "runtime-unqualified",
        "network-confinement-unproven",
        "cleanup-unproven",
      ]);
      assert.isTrue(unmetRequirements!.every((requirement) => requirement.message.length > 0));
      assert.isTrue(Option.isNone(yield* settings.resolve()));
      assert.strictEqual(fixture.reads(), 0);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("stores the token only in the credential store and never returns it", () => {
    const fixture = makeFixture();
    return Effect.gen(function* () {
      const settings = yield* Service.DeepSecuritySettingsService;
      const saved = yield* settings.save({
        enabled: true,
        baseUrl: "http://deep.test:8080/",
        token: TOKEN,
      });
      const { unmetRequirements, ...storedStatus } = saved;
      assert.deepStrictEqual(storedStatus, {
        enabled: true,
        baseUrl: "http://deep.test:8080/",
        credential: "stored",
        ready: false,
        qualificationReason: "protocol-unqualified",
        appliesOn: "restart",
      });
      // A configured profile still lacks the model route; the image is not pinned.
      assert.deepStrictEqual(codes(saved), [
        "model-route-missing",
        "image-unpinned",
        "runtime-unqualified",
        "network-confinement-unproven",
        "cleanup-unproven",
      ]);
      assert.strictEqual(fixture.secrets.get("deep-security-service"), TOKEN);
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql`SELECT body FROM review_deep_security_settings`;
      assert.notInclude(JSON.stringify(rows), TOKEN);
      const serialized = JSON.stringify(yield* settings.status());
      assert.notInclude(serialized, TOKEN);
      assert.notInclude(JSON.stringify(unmetRequirements), "deep.test");
      assert.notInclude(JSON.stringify(unmetRequirements), "8080");
      const resolved = yield* settings.resolve();
      assert.isTrue(Option.isNone(resolved));
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("keeps, replaces and removes the token as asked", () => {
    const fixture = makeFixture();
    return Effect.gen(function* () {
      const settings = yield* Service.DeepSecuritySettingsService;
      yield* settings.save({ enabled: false, baseUrl: "http://deep.test", token: TOKEN });
      yield* settings.save({ enabled: true, baseUrl: "http://deep.test" });
      assert.strictEqual(fixture.secrets.get("deep-security-service"), TOKEN);
      const removed = yield* settings.save({
        enabled: true,
        baseUrl: "http://deep.test",
        token: null,
      });
      assert.strictEqual(removed.credential, "none");
      assert.isFalse(fixture.secrets.has("deep-security-service"));
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("stays disabled unless enabled with a valid http(s) url", () => {
    const fixture = makeFixture();
    return Effect.gen(function* () {
      const settings = yield* Service.DeepSecuritySettingsService;
      for (const baseUrl of [
        "file:///x",
        "http://u:p@deep.test",
        "deep.test",
        "http://deep.test/?q=1",
      ]) {
        const failure = yield* Effect.flip(settings.save({ enabled: true, baseUrl }));
        assert.strictEqual(failure.code, "CONFIGURATION_INVALID");
      }
      assert.strictEqual(
        (yield* Effect.flip(settings.save({ enabled: true, baseUrl: null }))).code,
        "CONFIGURATION_INVALID",
      );
      yield* settings.save({ enabled: false, baseUrl: "http://deep.test", token: TOKEN });
      assert.isTrue(Option.isNone(yield* settings.resolve()));
      assert.isFalse((yield* settings.status()).ready);
      // A hand-edited row cannot enable it either.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE review_deep_security_settings SET body = '{"enabled":true,"baseUrl":"file:///x","credentialRef":"deep-security-service"}'`;
      assert.isTrue(Option.isNone(yield* settings.resolve()));
      yield* sql`UPDATE review_deep_security_settings SET body = 'not json'`;
      assert.isTrue(Option.isNone(yield* settings.resolve()));
      assert.isFalse((yield* settings.status()).enabled);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("reports an unreadable credential store without failing", () => {
    const fixture = makeFixture({ credentials: "broken" });
    return Effect.gen(function* () {
      const settings = yield* Service.DeepSecuritySettingsService;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO review_deep_security_settings VALUES (1, '{"enabled":true,"baseUrl":"http://deep.test","credentialRef":"deep-security-service"}')`;
      const status = yield* settings.status();
      assert.strictEqual(status.credential, "unavailable");
      assert.include(codes(status)!, "credential-unavailable");
      const resolved = yield* settings.resolve();
      assert.isTrue(Option.isNone(resolved));
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect("reports a saved endpoint that cannot produce a service identity", () => {
    const fixture = makeFixture();
    return Effect.gen(function* () {
      const settings = yield* Service.DeepSecuritySettingsService;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO review_deep_security_settings VALUES (1, '{"enabled":true,"baseUrl":"file:///x","credentialRef":"deep-security-service"}')`;
      const status = yield* settings.status();
      assert.deepStrictEqual(codes(status), [
        "endpoint-invalid",
        "credential-missing",
        "model-route-missing",
        "image-unpinned",
        "runtime-unqualified",
        "network-confinement-unproven",
        "cleanup-unproven",
      ]);
      assert.notInclude(JSON.stringify(status.unmetRequirements), "file:///x");
    }).pipe(Effect.provide(fixture.layer));
  });
});
