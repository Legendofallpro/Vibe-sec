import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as C from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { Duration, Effect, Layer, Schema, Stream } from "effect";
import { HttpRouter } from "effect/unstable/http";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import * as Etag from "effect/unstable/http/Etag";
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Secrets from "../auth/ServerSecretStore.ts";
import * as Sessions from "../auth/SessionStore.ts";
import { authHttpApiLayer, environmentAuthenticatedAuthLayer } from "../auth/http.ts";
import * as Config from "../config.ts";
import * as Environment from "../environment/ServerEnvironment.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Store from "./ReviewStore.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Http from "./http.ts";
import * as Engine from "./AutomatedReviewService.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Policy from "./EvidencePolicy.ts";
import * as Reports from "./ReportRenderer.ts";
import * as Source from "./SourceAccess.ts";
import * as Reader from "./ContainedSourceReader.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Responses from "./runners/OpenAIResponsesRunner.ts";
import * as Native from "./runners/ClaudeReviewRunner.ts";
import * as Application from "./ReviewApplication.ts";
import * as Containers from "./worker/ContainerController.ts";

class TestApi extends HttpApi.make("environment")
  .add(C.EnvironmentHttpApi.groups.auth)
  .add(C.EnvironmentHttpApi.groups.reviews) {}
// HTTP requests and session issuance share the live clock; zero-TTL expiry needs no sleep.
const configLayer = Config.layerTest("/fixture", { prefix: "task6b-http-" });
const authLayer = Auth.layer.pipe(
  Layer.provideMerge(Secrets.layer),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provideMerge(Environment.identityLayer),
  Layer.provideMerge(configLayer),
);
const domainLayer = Authority.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Configuration.layer, Store.layer)),
  Layer.provideMerge(authLayer),
  Layer.provideMerge(NodeServices.layer),
);
const post = (path: string, body: unknown, token: string, extra?: Record<string, string>) =>
  new Request(`http://review.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...extra },
    body: JSON.stringify(body),
  });
const limits = {
  jobMs: 900000,
  taskMs: 300000,
  checkMs: 60000,
  preparationMs: 300000,
  modelRequests: 24,
  interventionsPerCandidate: 8,
};
const route = {
  connectionId: "connection",
  model: "owner-selected-model",
  options: {},
  fallback: null,
};
const profile = Schema.decodeUnknownSync(C.ReviewProfile)({
  id: "profile",
  version: 1,
  routes: { discovery: route, investigation: route, challenge: route, reporting: route },
  limits,
});
const input = Schema.decodeUnknownSync(C.CreateReviewInput)({
  repositoryId: "repo-one",
  mode: "detailed",
  input: { kind: "committed", baseRef: "main", headRef: "feature" },
  profileId: "profile",
  profileVersion: 1,
  requirements: [],
  exclusions: [],
  limits: null,
  targetProfileId: null,
});
const hash = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const documentText =
  '{\n  "version": 1, "id": "empty-result", "scopePaths": ["app.ts"], "expectation": "Return an array for empty input."\n}\n';
const setup = () =>
  Effect.gen(function* () {
    let head = "a".repeat(40);
    let sourcePath = "requirements.json";
    let captures = 0;
    let providerCalls = 0;
    const files = new Map<string, string>();
    const sources = Layer.succeed(Policy.RegisteredRequirementSources, {
      resolve: () => Effect.succeed({ path: sourcePath, registrationVersion: 1 }),
    });
    const snapshots = Layer.effect(
      Snapshots.SnapshotService,
      Effect.gen(function* () {
        const store = yield* Store.ReviewStore;
        return {
          capture: (
            repositoryId: string,
            requested: C.ReviewInput,
            requirements: ReadonlyArray<C.RequirementRef>,
          ) =>
            Effect.gen(function* () {
              captures++;
              const resolvedHead =
                requested.kind === "committed" && /^[a-f0-9]{40}$/.test(requested.headRef)
                  ? requested.headRef
                  : head;
              const baseCommit = "b".repeat(40);
              const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
                id: `capture-${repositoryId}-${resolvedHead}-${hash(JSON.stringify(requirements))}`,
                repositoryId,
                baseCommit,
                headCommit: resolvedHead,
                root: `/private/fixture/${repositoryId}/${resolvedHead}`,
                files: [
                  {
                    path: "app.ts",
                    digest: hash("export const empty = () => null;\n"),
                    mode: 0o100644,
                    kind: "file",
                  },
                  {
                    path: "requirements.json",
                    digest: hash(documentText),
                    mode: 0o100644,
                    kind: "file",
                  },
                ],
                requirementsDigest: hash(JSON.stringify(requirements)),
                configDigest: "fixture-config",
              });
              files.set(`${snapshot.root}/app.ts`, "export const empty = () => null;\n");
              files.set(`${snapshot.root}/requirements.json`, documentText);
              const base = {
                ...snapshot,
                id: C.SnapshotId.make(`base-${snapshot.id}`),
                headCommit: baseCommit,
              };
              yield* store.putSnapshot(base);
              yield* store.putSnapshot(snapshot);
              return { baseSnapshot: base, snapshot };
            }),
        };
      }),
    );
    const boundaries = Layer.mergeAll(
      sources,
      Layer.succeed(Engine.Profiles, { resolve: () => Effect.succeed(profile) }),
      Layer.succeed(Engine.ExecutionSelection, {
        select: () =>
          Effect.succeed({
            identity: "frozen-source-only",
            worker: {
              run: () =>
                Effect.fail(
                  new C.ReviewError({
                    code: "EXECUTION_LIMIT",
                    message: "Checks are unconfigured.",
                    field: null,
                    retry: "none",
                  }),
                ),
            },
          }),
      }),
      Layer.succeed(Reader.ContainedSourceReader, {
        assertRoot: () => Effect.void,
        read: (root, path) =>
          Effect.succeed(
            files.has(`${root}/${path}`)
              ? { bytes: Buffer.from(files.get(`${root}/${path}`)!), mode: 0o100644 }
              : null,
          ),
      }),
      Layer.succeed(Settings.ActiveProjects, {
        get: () => Effect.succeed({ path: "/fixture/project", active: true }),
      }),
      Layer.succeed(Settings.CredentialAccess, {
        get: () =>
          Effect.succeed({
            put: () => Effect.void,
            resolve: () => Effect.succeed("synthetic-direct-secret"),
            remove: () => Effect.void,
          }),
      }),
      Layer.succeed(Engine.RunnerDispatch, {
        run: (task) =>
          Effect.gen(function* () {
            providerCalls++;
            const budget = yield* Runner.RequestBudget;
            yield* budget.reserve(task, "responses-request");
            const artifact: C.RoleArtifact =
              task.role === "discovery"
                ? {
                    role: "discovery",
                    candidates: [],
                    reviewedPaths: ["app.ts", "requirements.json"],
                    unreviewedPaths: [],
                  }
                : {
                    role: "reporting",
                    narrative: "No findings do not certify safety.",
                    findingIds: [],
                    observationIds: [],
                  };
            return {
              status: "completed" as const,
              artifact,
              actualConnectionId: task.route.connectionId,
              actualModel: "actual-fixture-model",
              usage: { controllableRequests: 1 },
              remoteStop: "confirmed" as const,
            };
          }),
      }),
    );
    const engineLayer = Engine.layer.pipe(
      Layer.provideMerge(Reports.layer),
      Layer.provideMerge(Policy.layer),
      Layer.provideMerge(Policy.requirementVerificationLayer),
      Layer.provideMerge(Source.layer),
      Layer.provideMerge(snapshots),
      Layer.provideMerge(Settings.layer),
      Layer.provideMerge(boundaries),
      Layer.provideMerge(domainLayer),
    );
    const context = yield* Layer.build(engineLayer);
    const run = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
      operation.pipe(Effect.provide(context));

    const auth = yield* run(Auth.EnvironmentAuth);
    const configuration = yield* run(Configuration.ReviewConfigurationStore);
    for (const id of ["repo-one", "repo-two"])
      yield* run(
        configuration.putRepository(
          Schema.decodeUnknownSync(Configuration.RepositoryRegistrationConfiguration)({
            id,
            projectId: "project",
            version: 1,
            projectPath: "/fixture/project",
            root: "/fixture/project",
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        ),
      );
    const owner = yield* run(
      auth.issueSession({ subject: "same-owner", scopes: ["access:write"] }),
    );
    const other = yield* run(
      auth.issueSession({ subject: "same-owner", scopes: ["access:write"] }),
    );
    const routes = HttpRouter.toWebHandler(
      HttpApiBuilder.layer(TestApi).pipe(
        Layer.provide(authHttpApiLayer),
        Layer.provide(Http.reviewHttpApiLayer),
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
    const reviews = yield* run(Engine.AutomatedReviewService);
    return {
      run,
      context,
      auth,
      configuration,
      owner,
      other,
      routes,
      reviews,
      move: () => {
        head = "c".repeat(40);
        sourcePath = "moved.json";
      },
      get captures() {
        return captures;
      },
      get providerCalls() {
        return providerCalls;
      },
      dispose: async () => {
        await routes.dispose();
      },
    };
  });

it.live("owner_grants_bind_only_the_verified_http_session", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/reviews/grants",
            [{ repositoryId: "repo-one", operations: ["read"] }],
            fixture.owner.token,
          ),
          fixture.context,
        ),
      );
      expect(response.status).toBe(200);
      expect(yield* fixture.run(fixture.configuration.grants(fixture.owner.sessionId))).toEqual([
        { repositoryId: "repo-one", operations: ["read"] },
      ]);
      expect(yield* fixture.run(fixture.configuration.grants(fixture.other.sessionId))).toEqual([]);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("evidence_requires_scope", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          new Request("http://review.test/api/reviews/known/evidence/foreign", {
            headers: { authorization: `Bearer ${fixture.other.token}` },
          }),
          fixture.context,
        ),
      );
      expect(response.status).toBe(403);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

const grant = (
  fixture: Effect.Success<ReturnType<typeof setup>>,
  operations: C.ReviewOperation[] = ["create", "read", "cancel", "evidence"],
) =>
  Effect.gen(function* () {
    const response = yield* Effect.promise(() =>
      fixture.routes.handler(
        post(
          "/api/reviews/grants",
          [{ repositoryId: "repo-one", operations }],
          fixture.owner.token,
        ),
        fixture.context,
      ),
    );
    expect(response.status).toBe(200);
  });
const get = (path: string, token: string) =>
  new Request(`http://review.test${path}`, { headers: { authorization: `Bearer ${token}` } });
const create = (
  fixture: Effect.Success<ReturnType<typeof setup>>,
  body = input,
  key = "create-key",
) =>
  Effect.gen(function* () {
    const response = yield* Effect.promise(() =>
      fixture.routes.handler(
        post("/api/reviews", { input: body, idempotencyKey: key }, fixture.owner.token),
        fixture.context,
      ),
    );
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(C.ReviewJob)(yield* Effect.promise(() => response.json()));
  });

it.live("authorized_review_records_and_one_time_tokens_are_not_http_cached", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const list = yield* Effect.promise(() =>
        fixture.routes.handler(get("/api/reviews", fixture.owner.token), fixture.context),
      );
      expect(list.status).toBe(200);
      expect(list.headers.get("cache-control")).toBe("no-store");
      const token = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/reviews/tokens",
            { label: "disposable", ttlMs: 60000, grants: [] },
            fixture.owner.token,
          ),
          fixture.context,
        ),
      );
      expect(token.status).toBe(200);
      expect(token.headers.get("cache-control")).toBe("no-store");
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("mixed_grants_and_same_subject_sessions_never_expand_repository_operations", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      const body = [
        { repositoryId: "repo-one", operations: ["create", "evidence"] },
        { repositoryId: "repo-two", operations: ["read"] },
      ];
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            post("/api/reviews/grants", body, fixture.owner.token),
            fixture.context,
          ),
        )).status,
      ).toBe(200);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews",
              { input: { ...input, repositoryId: "repo-two" }, idempotencyKey: "wrong-repo" },
              fixture.owner.token,
            ),
            fixture.context,
          ),
        )).status,
      ).toBe(403);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            post("/api/reviews", { input, idempotencyKey: "wrong-session" }, fixture.other.token),
            fixture.context,
          ),
        )).status,
      ).toBe(403);
      const own = yield* create(fixture);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/reviews/${own.id}/evidence/known`, fixture.owner.token),
            fixture.context,
          ),
        )).status,
      ).toBe(403);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(get("/api/reviews", fixture.owner.token), fixture.context),
        )).status,
      ).toBe(200);
      const history = yield* Effect.promise(() =>
        fixture.routes.handler(get("/api/reviews", fixture.owner.token), fixture.context),
      );
      expect(yield* Effect.promise(() => history.json())).toEqual({ jobs: [], nextCursor: null });
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("restricted_tokens_are_http_authenticated_but_cannot_delegate_terminal_or_use_admin", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const job = yield* create(fixture);
      const issued = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/reviews/tokens",
            {
              label: "review bot",
              ttlMs: 60000,
              grants: [{ repositoryId: "repo-one", operations: ["read"] }],
            },
            fixture.owner.token,
          ),
          fixture.context,
        ),
      );
      expect(issued.status).toBe(200);
      const token = Schema.decodeUnknownSync(C.IssuedReviewToken)(
        yield* Effect.promise(() => issued.json()),
      );
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(get(`/api/reviews/${job.id}`, token.token), fixture.context),
        )).status,
      ).toBe(200);
      const verified = yield* fixture.run(
        Effect.flatMap(Sessions.SessionStore, (sessions) => sessions.verify(token.token)),
      );
      expect(verified.scopes).toEqual([]);
      for (const request of [
        get("/api/auth/clients", token.token),
        post("/api/auth/pairing-token", { scopes: ["terminal:operate"] }, token.token),
        post("/api/reviews/settings/execution", {}, token.token),
      ])
        expect(
          (yield* Effect.promise(() => fixture.routes.handler(request, fixture.context))).status,
        ).toBe(403);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              `/api/reviews/${job.id}/cancel`,
              { reason: "Unauthorized cancellation" },
              token.token,
            ),
            fixture.context,
          ),
        )).status,
      ).toBe(403);
      const revoked = yield* Effect.promise(() =>
        fixture.routes.handler(
          post("/api/reviews/tokens/revoke", { sessionId: token.sessionId }, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(revoked.status).toBe(200);
      expect(yield* fixture.run(fixture.configuration.grants(token.sessionId))).toEqual([]);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(get(`/api/reviews/${job.id}`, token.token), fixture.context),
        )).status,
      ).toBe(401);
      const expired = yield* fixture.run(
        fixture.auth.issueSession({ subject: "review-api", scopes: [], ttl: Duration.zero }),
      );
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(get("/api/reviews", expired.token), fixture.context),
        )).status,
      ).toBe(401);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("cookie_mutation_origin_cannot_be_bypassed_by_session_method_or_mixed_headers", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      const sessions = yield* fixture.run(Sessions.SessionStore);
      const cookie = `${sessions.cookieName}=${fixture.owner.token}`;
      for (const extra of [
        { cookie },
        { cookie, origin: "https://evil.test" },
        { cookie, origin: "null" },
        { cookie, origin: "http://review.test/" },
      ]) {
        const response = yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews/grants",
              [{ repositoryId: "repo-one", operations: ["read"] }],
              fixture.other.token,
              extra,
            ),
            fixture.context,
          ),
        );
        expect(response.status).toBe(403);
        expect(yield* fixture.run(fixture.configuration.grants(fixture.owner.sessionId))).toEqual(
          [],
        );
      }
      const accepted = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/reviews/grants",
            [{ repositoryId: "repo-one", operations: ["read"] }],
            fixture.other.token,
            { cookie, origin: "http://review.test" },
          ),
          fixture.context,
        ),
      );
      expect(accepted.status).toBe(200);
      expect(yield* fixture.run(fixture.configuration.grants(fixture.owner.sessionId))).toEqual([
        { repositoryId: "repo-one", operations: ["read"] },
      ]);
      expect(yield* fixture.run(fixture.configuration.grants(fixture.other.sessionId))).toEqual([]);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            post("/api/reviews/grants", [], fixture.other.token),
            fixture.context,
          ),
        )).status,
      ).toBe(200);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live(
  "moving_refs_do_not_break_idempotency_and_registered_preparation_keeps_whole_document",
  () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      try {
        yield* grant(fixture);
        const preparedResponse = yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews/requirements/prepare",
              { repositoryId: "repo-one", input: input.input, sourceIds: ["normative"] },
              fixture.owner.token,
            ),
            fixture.context,
          ),
        );
        expect(preparedResponse.status).toBe(200);
        const prepared = Schema.decodeUnknownSync(C.PreparedReviewRequirements)(
          yield* Effect.promise(() => preparedResponse.json()),
        );
        expect(prepared).toEqual({
          input: { kind: "committed", baseRef: "b".repeat(40), headRef: "a".repeat(40) },
          requirements: [
            {
              id: "empty-result",
              source: "normative",
              revision: "a".repeat(40),
              digest: hash(documentText),
              text: documentText,
            },
          ],
        });
        fixture.move();
        const body = { ...input, input: prepared.input, requirements: prepared.requirements };
        const first = yield* create(fixture, body);
        yield* fixture.run(fixture.reviews.drain());
        const retried = yield* create(fixture, body);
        expect(retried.id).toBe(first.id);
        expect(retried.input).toEqual(body);
        expect(fixture.captures).toBe(2);
        expect(
          (yield* Effect.promise(() =>
            fixture.routes.handler(
              post(
                "/api/reviews",
                {
                  input: { ...body, input: { ...prepared.input, headRef: "c".repeat(40) } },
                  idempotencyKey: "create-key",
                },
                fixture.owner.token,
              ),
              fixture.context,
            ),
          )).status,
        ).toBe(400);
        const store = yield* fixture.run(Store.ReviewStore);
        expect((yield* fixture.run(store.getSnapshot(first.snapshotId)))?.headCommit).toBe(
          "a".repeat(40),
        );
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it.live("ordered_replay_public_reads_and_exports_preserve_literal_manual_expectations", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const manual = {
        id: "manual",
        source: "manual",
        revision: "submitted",
        digest: hash(documentText),
        text: documentText,
      };
      const job = yield* create(fixture, { ...input, requirements: [manual] });
      yield* fixture.run(fixture.reviews.drain());
      const inspected = yield* Effect.promise(() =>
        fixture.routes.handler(get(`/api/reviews/${job.id}`, fixture.owner.token), fixture.context),
      );
      const publicJob = yield* Effect.promise(() => inspected.json());
      expect(publicJob).toMatchObject({ id: job.id, input: { requirements: [manual] } });
      const replay = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/reviews/${job.id}/events?afterSequence=0`, fixture.owner.token),
          fixture.context,
        ),
      );
      const events = Schema.decodeUnknownSync(Schema.Array(C.ReviewEvent))(
        yield* Effect.promise(() => replay.json()),
      );
      expect(events.map((event) => event.sequence)).toEqual(
        Array.from({ length: events.length }, (_, index) => index + 1),
      );
      const middle = events[2]!.sequence;
      const resumed = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/reviews/${job.id}/events?afterSequence=${middle}`, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(yield* Effect.promise(() => resumed.json())).toEqual(events.slice(3));
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/reviews/${job.id}/events?afterSequence=-1`, fixture.owner.token),
            fixture.context,
          ),
        )).status,
      ).toBe(400);
      yield* grant(fixture, ["read"]);
      const reportResponse = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/reviews/${job.id}/export?format=json`, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(reportResponse.status).toBe(200);
      const report = Schema.decodeUnknownSync(C.ReviewExport)(
        yield* Effect.promise(() => reportResponse.json()),
      );
      const exported = JSON.parse(report.content);
      const sharedJob = Schema.decodeUnknownSync(C.ReviewJob)(publicJob);
      expect(exported).toMatchObject({
        reviewId: sharedJob.id,
        state: sharedJob.state,
        repositoryId: sharedJob.input.repositoryId,
        snapshotId: sharedJob.snapshotId,
        profile: { id: sharedJob.profile.id, version: sharedJob.profile.version },
      });
      expect(report.content).toContain("submitted");
      expect(report.content).not.toContain("/private/fixture/");
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/reviews/${job.id}/evidence/anything`, fixture.owner.token),
            fixture.context,
          ),
        )).status,
      ).toBe(403);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("source_read_denies_before_capture_and_foreign_artifacts_deny_even_when_known", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture, ["create", "read"]);
      const denied = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/reviews/requirements/prepare",
            { repositoryId: "repo-one", input: input.input, sourceIds: ["normative"] },
            fixture.owner.token,
          ),
          fixture.context,
        ),
      );
      expect(denied.status).toBe(403);
      expect(fixture.captures).toBe(0);
      yield* grant(fixture);
      const job = yield* create(fixture);
      const store = yield* fixture.run(Store.ReviewStore);
      const foreignSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
        ...(yield* fixture.run(store.getSnapshot(job.snapshotId))),
        id: "foreign-snapshot",
        repositoryId: "repo-two",
      });
      yield* fixture.run(store.putSnapshot(foreignSnapshot));
      yield* fixture.run(
        store.putArtifact({
          id: C.ArtifactId.make("foreign-known"),
          reviewId: null,
          snapshotId: foreignSnapshot.id,
          kind: "source",
          content: { path: "app.ts", text: "FOREIGN" },
          digest: hash("FOREIGN"),
        }),
      );
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/reviews/${job.id}/evidence/foreign-known`, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(response.status).toBe(403);
      expect(yield* Effect.promise(() => response.text())).not.toContain("FOREIGN");
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

const applicationFixture = (
  options: { crash?: "acceptance" | "start"; requestedCheck?: boolean } = {},
) =>
  Effect.gen(function* () {
    const directory = NodeFS.realpathSync(NodeFS.mkdtempSync("/private/tmp/task6b-application-"));
    const root = NodePath.join(directory, "repository");
    NodeFS.mkdirSync(root);
    const git = (...args: string[]) =>
      NodeChildProcess.execFileSync("/usr/bin/git", args, {
        cwd: root,
        env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      })
        .toString()
        .trim();
    git("init", "-q");
    git("config", "user.name", "Disposable fixture");
    git("config", "user.email", "fixture@example.invalid");
    NodeFS.writeFileSync(NodePath.join(root, "app.ts"), "export const empty = () => null;\n");
    git("add", "app.ts");
    git("commit", "-qm", "synthetic source");
    const commit = git("rev-parse", "HEAD");
    const baseContext = yield* Layer.build(domainLayer);
    const runBase = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
      operation.pipe(Effect.provide(baseContext));

    const reviews = yield* runBase(Store.ReviewStore);
    const configuration = yield* runBase(Configuration.ReviewConfigurationStore);
    let original: C.ReviewJob | null = null;
    if (options.crash) {
      const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
        id: "crash-snapshot",
        repositoryId: "repo-one",
        baseCommit: commit,
        headCommit: commit,
        files: [],
        root,
        requirementsDigest: "original-requirements",
        configDigest: "original-config",
      });
      yield* runBase(reviews.putSnapshot(snapshot));
      original = Schema.decodeUnknownSync(C.ReviewJob)({
        id: "crash-job",
        state: "queued",
        input,
        profile,
        snapshotId: snapshot.id,
        baseSnapshotId: snapshot.id,
        cancellationReason: null,
      });
      yield* runBase(reviews.accept(original, "crash-session", "crash-key", "original-digest"));
      if (options.crash === "start") {
        yield* runBase(
          reviews.appendNext(original.id, {
            type: "execution.selected",
            at: new Date().toISOString(),
            handler: "information",
            payload: { identity: "original-execution" },
          }),
        );
        const start = yield* runBase(
          reviews.appendNext(original.id, {
            type: "review.start",
            at: new Date().toISOString(),
            handler: "dispatch",
            intentId: "review-pipeline",
            payload: { operation: "review.pipeline", executionIdentity: "original-execution" },
          }),
        );
        yield* runBase(reviews.claimDispatch(original.id, start.sequence));
        yield* runBase(reviews.updateJob(original.id, { state: "running" }));
      }
    }
    let sourceReads = 0;
    let credentialAcquisitions = 0;
    let nativeCalls = 0;
    let dockerCalls = 0;
    let requests = 0;
    const frames = (output: C.JsonObject[]) =>
      Stream.fromIterable([
        Buffer.from(
          `data: ${JSON.stringify({ type: "response.completed", response: { id: `response-${requests}`, status: "completed", model: "observed-direct-model", usage: { input_tokens: 3 }, output } })}\n\n`,
        ),
      ]);
    const boundaryLayer = Layer.mergeAll(
      Layer.succeed(Settings.ActiveProjects, {
        get: () => Effect.succeed({ path: root, active: true }),
      }),
      Layer.succeed(Reader.ContainedSourceReader, {
        assertRoot: () => Effect.void,
        read: (sourceRoot, relative) =>
          Effect.try({
            try: () => {
              sourceReads++;
              return {
                bytes: NodeFS.readFileSync(NodePath.join(sourceRoot, relative)),
                mode: 0o100644,
              };
            },
            catch: () => Runner.error("SOURCE_DENIED", "Synthetic file unavailable."),
          }),
      }),
      Layer.succeed(Settings.CredentialAccess, {
        get: () => {
          credentialAcquisitions++;
          return Effect.succeed({
            put: () => Effect.void,
            remove: () => Effect.void,
            resolve: () => Effect.succeed("synthetic-provider-secret"),
          });
        },
      }),
      Layer.succeed(Native.NativePolicy, {
        inspect: () => {
          nativeCalls++;
          return Effect.succeed({
            status: "unknown" as const,
            reason: "Synthetic unverified native policy.",
          });
        },
      }),
      Layer.succeed(Native.NativeProcess, {
        run: () => {
          nativeCalls++;
          return Effect.fail(Runner.error("NATIVE_UNAVAILABLE", "No native process allowed."));
        },
      }),
      Layer.succeed(Containers.DockerCommands, {
        run: () => {
          dockerCalls++;
          return Effect.fail(Runner.error("EXECUTION_LIMIT", "No Docker boundary allowed."));
        },
      }),
      Layer.succeed(Responses.ResponsesHttp, {
        post: (request) =>
          Effect.sync(() => {
            requests++;
            const history = Schema.decodeUnknownSync(Schema.Array(C.JsonObject))(
              request.body.input,
            );
            const assigned = JSON.parse(String(history[0]!.content)) as {
              role: C.ReviewRole;
              paths: string[];
            };
            const outputs = history
              .filter((item) => item.type === "function_call_output")
              .map((item) =>
                Schema.decodeUnknownSync(C.JsonObject)(JSON.parse(String(item.output))),
              );
            const tool = (name: string, args: C.JsonObject) =>
              frames([
                {
                  type: "function_call",
                  id: `item-${requests}`,
                  call_id: `call-${requests}`,
                  name,
                  arguments: JSON.stringify(args),
                  status: "completed",
                },
              ]);
            if (assigned.role === "discovery" && outputs.length === 0)
              return tool("snapshot_read", { snapshot: "task", path: "app.ts" });
            if (assigned.role === "discovery" && outputs.length === 1)
              return tool("finding_submit", {
                type: "production_defect",
                claim: "Empty input returns null.",
                conditions: "Input is empty.",
                expected: "An array is expected.",
                path: "app.ts",
                line: 1,
                requirementIds: [],
                sourceArtifactIds: [String(outputs[0]!.artifactId)],
              });
            if (assigned.role !== "discovery" && outputs.length === 0)
              return tool("snapshot_search", { snapshot: "task", query: "__review_context__" });
            const context =
              assigned.role === "discovery"
                ? null
                : Schema.decodeUnknownSync(C.JsonObject)(outputs[0]!.taskContext);
            const candidates =
              assigned.role === "discovery"
                ? [Schema.decodeUnknownSync(C.Candidate)(outputs[1])]
                : Schema.decodeUnknownSync(Schema.Array(C.Candidate))(context!.candidates);
            if (options.requestedCheck && assigned.role === "investigation" && outputs.length === 1)
              return tool("check_request", {
                snapshot: "task",
                source: {
                  path: "check.test.ts",
                  text: "test('empty', () => expect(empty()).toEqual([]));",
                },
                variant: null,
                assertionRequirementIds: [],
                profile: "vitest",
              });
            let artifact: C.RoleArtifact;
            if (assigned.role === "discovery")
              artifact = {
                role: "discovery",
                candidates,
                reviewedPaths: assigned.paths,
                unreviewedPaths: [],
              };
            else if (assigned.role === "investigation")
              artifact = {
                role: "investigation",
                findingId: candidates[0]!.id,
                requirementIds: [],
                sourceArtifactIds: candidates[0]!.sourceArtifactIds,
                checkRequests: [],
                assumptions: [],
                conflicts: [],
              };
            else if (assigned.role === "challenge")
              artifact = { role: "challenge", findingId: candidates[0]!.id, objections: [] };
            else
              artifact = {
                role: "reporting",
                narrative: "The recorded source returns null. Execution support is not certified.",
                findingIds: candidates.map((candidate) => candidate.id),
                observationIds: [],
              };
            return frames([
              {
                type: "message",
                id: `message-${requests}`,
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: JSON.stringify(artifact), annotations: [] }],
              },
            ]);
          }),
      }),
    );
    const context = yield* Layer.build(
      Application.layer.pipe(
        Layer.provide(boundaryLayer),
        Layer.provideMerge(Layer.succeedContext(baseContext)),
      ),
    );
    const run = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
      operation.pipe(Effect.provide(context));

    const engine = yield* run(Engine.AutomatedReviewService);
    const settings = yield* run(Settings.ReviewSettingsService);
    const auth = yield* run(Auth.EnvironmentAuth);
    const issued = yield* run(auth.issueSession({ subject: "owner", scopes: ["access:write"] }));
    const principal = {
      sessionId: issued.sessionId,
      subject: "owner",
      method: "bearer-access-token" as const,
      scopes: new Set<C.AuthEnvironmentScope>(["access:write"]),
    };
    const asOwner = <A, E>(operation: Effect.Effect<A, E, C.EnvironmentAuthenticatedPrincipal>) =>
      run(operation.pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal)));
    const routes = HttpRouter.toWebHandler(
      HttpApiBuilder.layer(TestApi).pipe(
        Layer.provide(authHttpApiLayer),
        Layer.provide(Http.reviewHttpApiLayer),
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
    return {
      run,
      engine,
      settings,
      configuration,
      reviews,
      original,
      principal,
      root,
      commit,
      asOwner,
      routes,
      context,
      issued,
      counts: () => ({ sourceReads, credentialAcquisitions, nativeCalls, dockerCalls, requests }),
      dispose: async () => {
        await routes.dispose();

        NodeFS.rmSync(directory, { recursive: true });
      },
    };
  });

it.live.each(["acceptance", "start"] as const)(
  "startup_interrupts_%s_crash_without_replaying_or_reinterpreting_original_facts",
  (crash) =>
    Effect.gen(function* () {
      const fixture = yield* applicationFixture({ crash });
      try {
        const original = fixture.original!;
        const recovered = yield* fixture.run(fixture.reviews.get(original.id));
        expect(recovered).toEqual({ ...original, state: "interrupted" });
        expect(
          yield* fixture.run(fixture.reviews.findReceipt("crash-session", "crash-key")),
        ).toMatchObject({ reviewId: original.id, requestDigest: "original-digest" });
        yield* fixture.run(fixture.engine.dispatchPending());
        expect(fixture.counts()).toEqual({
          sourceReads: 0,
          credentialAcquisitions: 0,
          nativeCalls: 0,
          dockerCalls: 0,
          requests: 0,
        });
        expect(
          (yield* Effect.promise(() =>
            fixture.routes.handler(
              new Request("http://review.test/api/auth/session", {
                headers: { authorization: `Bearer ${fixture.issued.token}` },
              }),
              fixture.context,
            ),
          )).status,
        ).toBe(200);
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it.live(
  "unactivated_and_mismatched_storage_keep_status_and_http_available_without_optional_probes",
  () =>
    Effect.gen(function* () {
      const fixture = yield* applicationFixture();
      try {
        const status = yield* fixture.asOwner(fixture.settings.status());
        expect(status.storage.status).toBe("limited");
        expect(fixture.counts()).toEqual({
          sourceReads: 0,
          credentialAcquisitions: 0,
          nativeCalls: 0,
          dockerCalls: 0,
          requests: 0,
        });
        const repositories = yield* fixture.asOwner(
          fixture.settings.registerRepository({
            projectId: C.ProjectId.make("project"),
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        );
        yield* fixture.run(
          fixture.configuration
            .replaceGrants(fixture.principal.sessionId, [
              { repositoryId: repositories.id, operations: ["create", "read"] },
            ])
            .pipe(
              Effect.provideService(Configuration.ReviewConfigurationStore, fixture.configuration),
            ),
        );
        const connection = yield* fixture.asOwner(
          fixture.settings.saveConnection({
            kind: "openai-responses",
            label: "direct",
            endpoint: "https://api.example.invalid/v1/responses",
          }),
        );
        const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
        const assigned = {
          connectionId: connection.id,
          model: "owner-model",
          options: {},
          fallback: null,
        };
        yield* fixture.asOwner(
          fixture.settings.saveProfile({
            id: C.ProfileId.make("profile"),
            expectedVersion: 0,
            executionId,
            routes: {
              discovery: assigned,
              investigation: assigned,
              challenge: assigned,
              reporting: assigned,
            },
            limits,
          }),
        );
        const missing = yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews",
              {
                input: {
                  ...input,
                  repositoryId: repositories.id,
                  input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
                },
                idempotencyKey: "no-storage",
              },
              fixture.issued.token,
            ),
            fixture.context,
          ),
        );
        expect(missing.status).toBe(400);
        expect(yield* Effect.promise(() => missing.text())).toContain("SOURCE_NOT_ACTIVATED");
        yield* fixture.run(
          fixture.configuration.initializeStorage({
            configuredPath: "/private/incorrect-review-binding",
            root: "/private/incorrect-review-binding",
          }),
        );
        const mismatched = yield* fixture.asOwner(fixture.settings.status());
        expect(mismatched.storage.status).toBe("limited");
        expect(fixture.counts()).toEqual({
          sourceReads: 0,
          credentialAcquisitions: 0,
          nativeCalls: 0,
          dockerCalls: 0,
          requests: 0,
        });
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it.live.each([false, true])(
  "actual_application_source_only_discovery_reports_and_requested_check_%s_stays_unexecuted",
  (requestedCheck) =>
    Effect.gen(function* () {
      const fixture = yield* applicationFixture({ requestedCheck });
      try {
        const repository = yield* fixture.asOwner(
          fixture.settings.registerRepository({
            projectId: C.ProjectId.make("project"),
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        );
        yield* fixture.asOwner(fixture.settings.activateSources());
        const connection = yield* fixture.asOwner(
          fixture.settings.saveConnection({
            kind: "openai-responses",
            label: "direct",
            endpoint: "https://api.example.invalid/v1/responses",
          }),
        );
        const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
        const assigned = {
          connectionId: connection.id,
          model: "owner-model",
          options: {},
          fallback: null,
        };
        yield* fixture.asOwner(
          fixture.settings.saveProfile({
            id: C.ProfileId.make("profile"),
            expectedVersion: 0,
            executionId,
            routes: {
              discovery: assigned,
              investigation: assigned,
              challenge: assigned,
              reporting: assigned,
            },
            limits,
          }),
        );
        yield* fixture.run(
          fixture.configuration.replaceGrants(fixture.principal.sessionId, [
            { repositoryId: repository.id, operations: ["create", "read", "evidence"] },
          ]),
        );
        const created = yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews",
              {
                input: {
                  ...input,
                  repositoryId: repository.id,
                  input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
                },
                idempotencyKey: "source-only",
              },
              fixture.issued.token,
            ),
            fixture.context,
          ),
        );
        expect(created.status).toBe(200);
        const job = Schema.decodeUnknownSync(C.ReviewJob)(
          yield* Effect.promise(() => created.json()),
        );
        yield* fixture.run(fixture.engine.drain());
        const events = yield* fixture.run(fixture.reviews.events(job.id));
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(
          fixture.counts().requests,
        );
        expect(yield* fixture.run(fixture.reviews.listCandidates(job.id))).toHaveLength(1);
        expect(events.some((event) => event.type === "check.limited")).toBe(requestedCheck);
        expect(yield* fixture.run(fixture.reviews.listObservations(job.id))).toEqual([]);
        const reportResponse = yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/reviews/${job.id}/export?format=json`, fixture.issued.token),
            fixture.context,
          ),
        );
        expect(reportResponse.status).toBe(200);
        const report = Schema.decodeUnknownSync(C.ReviewExport)(
          yield* Effect.promise(() => reportResponse.json()),
        );
        expect(report.content).toContain("Empty input returns null");
        expect(report.content).toContain("observed-direct-model");
        expect(fixture.counts().nativeCalls).toBe(0);
        expect(fixture.counts().dockerCalls).toBe(0);
        expect(fixture.counts().requests).toBeGreaterThan(0);
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);
