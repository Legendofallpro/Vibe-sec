import * as NodeServices from "@effect/platform-node/NodeServices";
import * as C from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/unstable/http";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import * as Etag from "effect/unstable/http/Etag";
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Secrets from "../auth/ServerSecretStore.ts";
import { authHttpApiLayer, environmentAuthenticatedAuthLayer } from "../auth/http.ts";
import * as Config from "../config.ts";
import * as Environment from "../environment/ServerEnvironment.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Store from "./ReviewStore.ts";
import * as Http from "./http.ts";
import * as AttemptStore from "./security/deep/DeepSecurityAttemptStore.ts";
import { sha256Digest } from "./security/deep/DeepSecurityEvidence.ts";
import * as Handoff from "./security/deep/DeepSecurityHandoff.ts";
import * as DeepSettings from "./security/deep/DeepSecuritySettingsService.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

const decodeRepository = Schema.decodeUnknownSync(
  Configuration.RepositoryRegistrationConfiguration,
);
const decodeRequest = Schema.decodeSync(C.DeepSecurityRequest);
const decodeLead = Schema.decodeSync(C.DeepSecurityLead);
const decodeView = Schema.decodeUnknownSync(C.DeepSecurityJobView);

const TOKEN = "http-deep-token-canary-8842";
const identity = (snapshotId: string) => ({
  serviceIdentity: `sha256:${"a".repeat(64)}`,
  targetIdentity: `snapshot:${snapshotId}/target:target-1`,
});

class TestApi extends HttpApi.make("environment")
  .add(C.EnvironmentHttpApi.groups.auth)
  .add(C.EnvironmentHttpApi.groups.deepSecurity) {}

const request = (method: "GET" | "POST", path: string, token: string, body?: unknown) =>
  new Request(`http://review.test${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const setup = Effect.gen(function* () {
  const secrets = new Map<string, string>();
  const credentials = Layer.succeed(Settings.CredentialAccess, {
    get: () =>
      Effect.succeed({
        put: (id: string, secret: string) => Effect.sync(() => void secrets.set(id, secret)),
        resolve: (id: string) => Effect.succeed(secrets.get(id) ?? ""),
        resolveExact: (id: string) =>
          Effect.succeed(
            secrets.has(id)
              ? { state: "present" as const, value: secrets.get(id)! }
              : { state: "absent" as const },
          ),
        remove: (id: string) => Effect.sync(() => void secrets.delete(id)),
      }),
  });
  const authLayer = Auth.layer.pipe(
    Layer.provideMerge(Secrets.layer),
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(Environment.identityLayer),
    Layer.provideMerge(Config.layerTest("/fixture", { prefix: "deep-http-" })),
  );
  const domain = Handoff.layer.pipe(
    Layer.provideMerge(DeepSettings.layer),
    Layer.provideMerge(AttemptStore.layer),
    Layer.provideMerge(credentials),
    Layer.provideMerge(Authority.layer),
    Layer.provideMerge(Layer.mergeAll(Configuration.layer, Store.layer)),
    Layer.provideMerge(authLayer),
    Layer.provideMerge(NodeServices.layer),
  );
  const context = yield* Layer.build(domain);
  const run = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
    operation.pipe(Effect.provide(context));
  const routes = HttpRouter.toWebHandler(
    HttpApiBuilder.layer(TestApi).pipe(
      Layer.provide(authHttpApiLayer),
      Layer.provide(Http.deepSecurityHttpApiLayer),
      Layer.provide(environmentAuthenticatedAuthLayer),
      Layer.provide(Layer.succeedContext(context)),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(Etag.layerWeak),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
    { disableLogger: true },
  );
  const auth = yield* run(Auth.EnvironmentAuth);
  const owner = yield* run(auth.issueSession({ subject: "owner", scopes: ["access:write"] }));
  const reviewOnly = yield* run(
    auth.issueSession({ subject: "reviewer", scopes: ["review:write"] }),
  );
  const send = (...args: Parameters<typeof request>) =>
    Effect.promise(() => routes.handler(request(...args), context));
  return { run, secrets, owner, reviewOnly, send, context, dispose: () => routes.dispose() };
});

it.live("only an owner can read or change the setting, and the token is never echoed", () =>
  Effect.gen(function* () {
    const fixture = yield* setup;
    try {
      const edit = { enabled: true, baseUrl: "http://deep.test:8080", token: TOKEN };
      const denied = yield* fixture.send(
        "POST",
        "/api/reviews/settings/deep-security",
        fixture.reviewOnly.token,
        edit,
      );
      expect(denied.status).toBe(403);
      expect(yield* Effect.promise(() => denied.text())).not.toContain(TOKEN);
      expect(fixture.secrets.size).toBe(0);
      const deniedRead = yield* fixture.send(
        "GET",
        "/api/reviews/settings/deep-security",
        fixture.reviewOnly.token,
      );
      expect(deniedRead.status).toBe(403);
      const settings = yield* fixture.run(DeepSettings.DeepSecuritySettingsService);
      expect((yield* fixture.run(settings.status())).enabled).toBe(false);

      const saved = yield* fixture.send(
        "POST",
        "/api/reviews/settings/deep-security",
        fixture.owner.token,
        edit,
      );
      expect(saved.status).toBe(200);
      const savedText = yield* Effect.promise(() => saved.text());
      expect(savedText).not.toContain(TOKEN);
      const savedStatus = JSON.parse(savedText) as C.DeepSecuritySettingsStatus;
      expect(savedStatus).toMatchObject({
        enabled: true,
        baseUrl: "http://deep.test:8080",
        credential: "stored",
        ready: false,
        qualificationReason: "protocol-unqualified",
        appliesOn: "restart",
      });
      expect(savedStatus.unmetRequirements?.map((requirement) => requirement.code)).toEqual([
        "model-route-missing",
        "image-unpinned",
        "runtime-unqualified",
        "network-confinement-unproven",
        "cleanup-unproven",
      ]);
      const status = yield* fixture.send(
        "GET",
        "/api/reviews/settings/deep-security",
        fixture.owner.token,
      );
      expect(status.status).toBe(200);
      expect(yield* Effect.promise(() => status.text())).not.toContain(TOKEN);
      expect(fixture.secrets.get("deep-security-service")).toBe(TOKEN);

      const invalid = yield* fixture.send(
        "POST",
        "/api/reviews/settings/deep-security",
        fixture.owner.token,
        { enabled: true, baseUrl: "file:///etc/passwd", token: TOKEN },
      );
      expect(invalid.status).toBe(400);
      expect(yield* Effect.promise(() => invalid.text())).not.toContain(TOKEN);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("lists a job's attempts and unverified leads only with the job's read grant", () =>
  Effect.gen(function* () {
    const fixture = yield* setup;
    const rig = yield* Effect.promise(() => makeReviewRig());
    try {
      const configuration = yield* fixture.run(Configuration.ReviewConfigurationStore);
      const store = yield* fixture.run(Store.ReviewStore);
      const attempts = yield* fixture.run(AttemptStore.DeepSecurityAttemptStore);
      const handoff = yield* fixture.run(Handoff.DeepSecurityHandoffService);
      yield* fixture.run(
        configuration.putRepository(
          decodeRepository({
            id: "repo",
            projectId: "project",
            version: 1,
            projectPath: "/fixture/project",
            root: "/fixture/project",
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        ),
      );
      yield* fixture.run(store.putSnapshot(rig.snapshot()));
      const job = yield* fixture.run(store.accept(rig.job(), "principal", "key", "digest"));
      const attemptId = C.DeepSecurityAttemptId.make("attempt-1");
      yield* fixture.run(
        attempts.begin(
          decodeRequest({
            attemptId,
            marker: `vibesec-attempt:${attemptId}`,
            reviewId: job.id,
            snapshotId: job.snapshotId,
            targetId: "target-1",
            scope: {
              kind: "authorization",
              targetUrl: "http://target:3000",
              actorIds: ["alice", "bob"],
              question: "Can a non-owner read another user's note?",
            },
            budgets: {
              deadlineMs: 60_000,
              outputBytes: 2048,
              modelRequests: { mode: "unknown-internal" },
            },
          }),
          identity(job.snapshotId),
        ),
      );
      const claim = "CONFIRMED vulnerability: GET /notes/42 as bob leaks alice's note";
      yield* fixture.run(
        handoff.record({
          reviewId: job.id,
          attemptId,
          observations: [],
          leads: [
            decodeLead({
              kind: "deep-security-lead",
              claim,
              endpoint: "/notes/42",
              method: "GET",
              actor: "bob",
              excerptDigest: sha256Digest(claim),
              status: "unverified",
            }),
          ],
          activeState: "Inconclusive",
          limitations: ["AGENT_AUTHORED"],
        }),
      );
      const path = `/api/v1/reviews/${job.id}/deep-security`;
      // The owner session has no read grant for this repository yet.
      expect((yield* fixture.send("GET", path, fixture.owner.token)).status).toBe(403);
      yield* fixture.run(
        configuration.replaceGrants(fixture.owner.sessionId, [
          { repositoryId: "repo", operations: ["read"] },
        ]),
      );
      const settings = yield* fixture.run(DeepSettings.DeepSecuritySettingsService);
      yield* fixture.run(settings.save({ enabled: true, baseUrl: "http://changed-service.test" }));
      const response = yield* fixture.send("GET", path, fixture.owner.token);
      expect(response.status).toBe(200);
      const view = decodeView(yield* Effect.promise(() => response.json()));
      expect(view.attempts.map((attempt) => [attempt.attemptId, attempt.phase])).toEqual([
        ["attempt-1", "planned"],
      ]);
      expect(view.attempts[0]?.state).toBe("waiting");
      expect(view.availability).toBe("unavailable");
      expect(view.handoffs[0]).toMatchObject({ outcome: "leads", activeState: "Inconclusive" });
      expect(view.handoffs[0]?.leads[0]?.status).toBe("unverified");
      expect(JSON.stringify(view)).not.toContain("marker");
      expect((yield* fixture.send("GET", path, fixture.reviewOnly.token)).status).toBe(403);
    } finally {
      yield* Effect.promise(() => rig.dispose());
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("public_dto_has_no_endpoint_or_path", () =>
  Effect.gen(function* () {
    const fixture = yield* setup;
    const rig = yield* Effect.promise(() => makeReviewRig());
    try {
      const configuration = yield* fixture.run(Configuration.ReviewConfigurationStore);
      const store = yield* fixture.run(Store.ReviewStore);
      const attempts = yield* fixture.run(AttemptStore.DeepSecurityAttemptStore);
      const settings = yield* fixture.run(DeepSettings.DeepSecuritySettingsService);
      yield* fixture.run(
        settings.save({ enabled: true, baseUrl: "http://deep.test:8080", token: TOKEN }),
      );
      yield* fixture.run(
        configuration.putRepository(
          decodeRepository({
            id: "repo",
            projectId: "project",
            version: 1,
            projectPath: "/fixture/project",
            root: "/fixture/project",
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        ),
      );
      yield* fixture.run(store.putSnapshot(rig.snapshot()));
      const job = yield* fixture.run(store.accept(rig.job(), "principal", "key", "digest"));
      yield* fixture.run(
        attempts.begin(
          decodeRequest({
            attemptId: "attempt-1",
            marker: "vibesec-attempt:attempt-1",
            reviewId: job.id,
            snapshotId: job.snapshotId,
            targetId: "target-1",
            scope: {
              kind: "authorization",
              targetUrl: "http://target:3000",
              actorIds: ["alice", "bob"],
              question: "Can a non-owner read another user's note?",
            },
            budgets: {
              deadlineMs: 60_000,
              outputBytes: 2048,
              modelRequests: { mode: "unknown-internal" },
            },
          }),
          identity(job.snapshotId),
        ),
      );
      yield* fixture.run(
        configuration.replaceGrants(fixture.owner.sessionId, [
          { repositoryId: "repo", operations: ["read"] },
        ]),
      );
      const response = yield* fixture.send(
        "GET",
        `/api/v1/reviews/${job.id}/deep-security`,
        fixture.owner.token,
      );
      expect(response.status).toBe(200);
      const text = yield* Effect.promise(() => response.text());
      const parsed = JSON.parse(text);
      expect(Object.keys(parsed).sort()).toEqual([
        "attempts",
        "availability",
        "handoffs",
        "reviewId",
        "unmetRequirements",
      ]);
      expect(Object.keys(parsed.attempts[0]).sort()).toEqual([
        "attemptId",
        "capacityReleased",
        "phase",
        "startedAt",
        "state",
      ]);
      expect(parsed.availability).toBe("unavailable");
      for (const hidden of [
        "deep.test",
        TOKEN,
        "baseUrl",
        "flowRef",
        "marker",
        "targetUrl",
        "http://target",
        "/fixture",
      ])
        expect(text).not.toContain(hidden);
    } finally {
      yield* Effect.promise(() => rig.dispose());
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);
