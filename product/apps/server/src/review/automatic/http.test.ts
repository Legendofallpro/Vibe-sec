import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/unstable/http";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import * as Etag from "effect/unstable/http/Etag";
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi";
import * as Config from "../../config.ts";
import * as MonitorService from "./MonitorService.ts";
import * as Authority from "../ReviewAuthority.ts";
import { monitorHttpApiLayer } from "./http.ts";

const monitorId = Schema.decodeUnknownSync(C.MonitorId);
const sessionId = Schema.decodeUnknownSync(C.AuthSessionId);
const config = Schema.decodeUnknownSync(C.MonitorConfig)({
  repositoryId: "repo",
  baseRef: "main",
  profileId: "profile",
  profileVersion: 1,
  requirements: [],
  exclusions: [],
});
const record = Schema.decodeUnknownSync(C.MonitorRecord)({
  ...config,
  id: monitorId("monitor-1"),
  state: "enabled",
  lastSnapshotId: null,
});
const principal = (scope: string): C.ReviewPrincipal => ({
  id: "session",
  repositories: ["repo"],
  scopes: scope === "read" ? ["read"] : ["create", "cancel", "read"],
});
const forbidden = () =>
  new C.ReviewError({
    code: "FORBIDDEN",
    message: "Not authorized.",
    field: null,
    retry: "none",
  });

class TestApi extends HttpApi.make("environment").add(C.EnvironmentHttpApi.groups.monitors) {}

const post = (path: string, body: unknown) =>
  new Request(`http://monitor.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const setup = (scopes: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const authority = Layer.succeed(Authority.ReviewAuthority, {
      forRepository: (repositoryId, operation) =>
        scopes.has(operation) ? Effect.succeed(principal(operation)) : Effect.fail(forbidden()),
      owner: () => Effect.fail(forbidden()),
      forJob: () => Effect.fail(forbidden()),
      readList: () => Effect.succeed(principal("read")),
      grantCurrentSession: () => Effect.fail(forbidden()),
      issueToken: () => Effect.fail(forbidden()),
      revokeToken: () => Effect.fail(forbidden()),
    } as Authority.ReviewAuthority["Service"]);
    const monitors = Layer.succeed(MonitorService.MonitorService, {
      create: (input) => Effect.succeed({ ...record, ...input }),
      list: () => Effect.succeed([record]),
      inspect: () => Effect.succeed(record),
      pause: () => Effect.succeed({ ...record, state: "paused" }),
      resume: () => Effect.succeed(record),
      remove: () => Effect.void,
      observe: () => Effect.succeed(null),
      repositoryOf: () => Effect.succeed("repo"),
    } as MonitorService.MonitorService["Service"]);
    const auth = Layer.succeed(C.EnvironmentAuthenticatedAuth, (httpEffect) =>
      httpEffect.pipe(
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, {
          sessionId: sessionId("session"),
          subject: "owner",
          method: "bearer-access-token",
          scopes: new Set<C.AuthEnvironmentScope>(["access:write"]),
        }),
      ),
    );
    const context = yield* Layer.build(
      Config.layerTest("/fixture", { prefix: "monitor-http-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    );
    const routes = HttpRouter.toWebHandler(
      HttpApiBuilder.layer(TestApi).pipe(
        Layer.provide(monitorHttpApiLayer),
        Layer.provide(Layer.merge(monitors, authority)),
        Layer.provide(auth),
        // The handler needs the same config instance the routes were built against.
        Layer.provide(Layer.succeedContext(context)),
        Layer.provide(
          HttpPlatform.layer.pipe(
            Layer.provideMerge(Etag.layerWeak),
            Layer.provide(NodeServices.layer),
          ),
        ),
        Layer.provide(NodeServices.layer),
      ),
      { disableLogger: true },
    );
    return { routes, context };
  });

describe("monitor routes", () => {
  it.live("admin routes require create and cancel authority", () =>
    Effect.gen(function* () {
      const denied = yield* setup(new Set(["create", "read"]));
      const response = yield* Effect.promise(() =>
        denied.routes.handler(post("/api/v1/review-monitors", config), denied.context),
      );
      expect(response.status).toBe(403);
      yield* Effect.promise(() => denied.routes.dispose());
    }).pipe(Effect.scoped),
  );

  it.live("authorized monitor administration reaches the service", () =>
    Effect.gen(function* () {
      const allowed = yield* setup(new Set(["create", "cancel", "read"]));
      const response = yield* Effect.promise(() =>
        allowed.routes.handler(post("/api/v1/review-monitors", config), allowed.context),
      );
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        id: "monitor-1",
        state: "enabled",
      });
      yield* Effect.promise(() => allowed.routes.dispose());
    }).pipe(Effect.scoped),
  );
});
