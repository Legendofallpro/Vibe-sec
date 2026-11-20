import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as ScannerProcess from "./input/ScannerProcess.ts";
import * as SecretPreparationStore from "./input/SecretPreparationStore.ts";
import * as PreparationRig from "./testkit/PreparationRig.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as C from "@t3tools/contracts";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import type { ProviderInstance } from "../provider/ProviderDriver.ts";
import { expect, it, vi } from "@effect/vitest";
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Queue,
  Schema,
  Stream,
} from "effect";
import { HttpRouter } from "effect/unstable/http";
import { ChildProcessSpawner } from "effect/unstable/process";
import * as CapabilityKey from "./ReviewCapabilityKey.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import * as Etag from "effect/unstable/http/Etag";
import { HttpApi, HttpApiBuilder } from "effect/unstable/httpapi";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Secrets from "../auth/ServerSecretStore.ts";
import * as Sessions from "../auth/SessionStore.ts";
import { authHttpApiLayer, environmentAuthenticatedAuthLayer } from "../auth/http.ts";
import * as Config from "../config.ts";
import * as Environment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Instances from "../provider/Services/ProviderInstanceRegistry.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Capabilities from "./ReviewCapabilityService.ts";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import * as Store from "./ReviewStore.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Http from "./http.ts";
import * as Engine from "./AutomatedReviewService.ts";
import * as FindingProjection from "./FindingProjection.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as TargetSettings from "./security/TargetProfileSettingsService.ts";
import * as CoverageLedger from "./security/CoverageLedger.ts";
import * as Policy from "./EvidencePolicy.ts";
import * as Reports from "./ReportRenderer.ts";
import * as Source from "./SourceAccess.ts";
import * as Reader from "./ContainedSourceReader.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Responses from "./runners/OpenAIResponsesRunner.ts";
import * as Messages from "./runners/AnthropicMessagesRunner.ts";
import * as Chat from "./runners/ChatCompletionsRunner.ts";
import * as Native from "./runners/ClaudeReviewRunner.ts";
import * as Application from "./ReviewApplication.ts";
import * as Containers from "./worker/ContainerController.ts";
import * as Resolver from "./ReviewRunnerResolver.ts";
import * as Result from "./worker/VitestResult.ts";

const decodeFixtureSourceSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeFixtureRepositoryRegistrationConfiguration = Schema.decodeUnknownSync(
  Configuration.RepositoryRegistrationConfiguration,
);
const decodeFixturePreparedReviewRequirements = Schema.decodeUnknownSync(
  C.PreparedReviewRequirements,
);
const decodeFixtureReviewEvent = Schema.decodeUnknownSync(C.ReviewEvent);
const decodeFixtureReviewEventArray = Schema.decodeUnknownSync(Schema.Array(C.ReviewEvent));
const decodeFixtureJsonObjectArray = Schema.decodeUnknownSync(Schema.Array(C.JsonObject));
const decodeFixtureJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const decodeFixtureCandidate = Schema.decodeUnknownSync(C.Candidate);
const decodeFixtureCandidateArray = Schema.decodeUnknownSync(Schema.Array(C.Candidate));
const decodeFixtureFindingViews = Schema.decodeUnknownSync(Schema.Array(C.FindingView));
const decodeFixtureReviewFindings = Schema.decodeUnknownSync(Schema.Array(C.ReviewFinding));
const decodeFixturePreparationArtifacts = Schema.decodeUnknownSync(
  Schema.Struct({
    manifest: Schema.Array(C.JsonObject),
    overlays: Schema.Array(C.JsonObject),
    plan: Result.DependencyPlan,
  }),
);
const decodeFixtureRoleTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeFixtureCheckRequest = Schema.decodeUnknownSync(C.CheckRequest);
const decodeFixtureCheckObservation = Schema.decodeUnknownSync(C.CheckObservation);

const decodePreparationSettings = Schema.decodeUnknownSync(C.PublicReviewSettingsV2);
const decodePreparationToken = Schema.decodeUnknownSync(C.IssuedReviewToken);
const decodePreparationExport = Schema.decodeUnknownSync(C.ReviewExport);
const decodeSavedHttpProfile = Schema.decodeUnknownSync(C.SavedReviewProfile);
const decodeFixtureHttpConnection = Schema.decodeUnknownSync(
  Configuration.ResponsesConnectionConfiguration,
);
const decodePreparedScopePrincipal = Schema.decodeUnknownSync(C.ReviewPrincipal);
const decodeFixtureHttpExecution = Schema.decodeUnknownSync(Configuration.ExecutionConfiguration);
const decodeCapabilityRecord = Schema.decodeUnknownSync(C.CapabilityRecord);
const decodeCapabilityInspection = Schema.decodeUnknownSync(C.PublicCapabilityInspection);
const decodeCapabilityNative = Schema.decodeUnknownSync(
  Configuration.NativeConnectionConfiguration,
);
const decodeCapabilityRepository = Schema.decodeUnknownSync(
  Configuration.RepositoryRegistrationConfiguration,
);
const decodeCapabilityToken = Schema.decodeUnknownSync(C.ReviewTokenInput);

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
// Only declared metadata is needed; these fixtures must never construct an ordinary runtime.
const nativeSelectionFixtures = Layer.mergeAll(
  ServerSettings.layerTest({ providerInstances: {} }),
  Layer.mock(Instances.ProviderInstanceRegistry)({
    getInstance: () => Effect.succeed(undefined),
    listInstances: Effect.succeed([]),
  }),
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
const setup = (
  options: { mismatchedCaptureDigest?: boolean; discoveryGate?: Effect.Effect<void> } = {},
) =>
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
              const snapshot = decodeFixtureSourceSnapshot({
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
              return {
                baseSnapshot: base,
                snapshot: options.mismatchedCaptureDigest
                  ? {
                      ...snapshot,
                      files: snapshot.files.map((file) =>
                        file.path === "requirements.json"
                          ? { ...file, digest: "0".repeat(64) }
                          : file,
                      ),
                    }
                  : snapshot,
              };
            }),
        };
      }),
    );
    const boundaries = Layer.mergeAll(
      Layer.succeed(CoverageLedger.CoverageLedger, {
        propose: () => Effect.die("unused coverage proposal"),
        close: () => Effect.void,
        read: () => Effect.succeed({ units: [], closedReason: null, history: [] }),
        seed: () => Effect.die("unused coverage seed"),
      }),
      sources,
      Layer.succeed(Engine.Profiles, { resolve: () => Effect.succeed(profile) }),
      Layer.succeed(Engine.ExecutionSelection, {
        select: () =>
          Effect.succeed({
            secretPreparation: PreparationRig.legacySession,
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
            resolveExact: () =>
              Effect.succeed({ state: "present", value: "synthetic-direct-secret" }),
            remove: () => Effect.void,
          }),
      }),
      Layer.succeed(Engine.RunnerDispatch, {
        run: (task) =>
          Effect.gen(function* () {
            providerCalls++;
            const budget = yield* Runner.RequestBudget;
            yield* budget.reserve(task, "responses-request");
            if (task.role === "discovery" && options.discoveryGate) yield* options.discoveryGate;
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
      Layer.provideMerge(
        Layer.effect(
          Engine.CapabilityBindings,
          Effect.map(Capabilities.ReviewCapabilityService, (capabilities) =>
            Engine.CapabilityBindings.of({ bind: capabilities.bindTask }),
          ),
        ),
      ),
      Layer.provideMerge(Reports.layer),
      Layer.provideMerge(SecretPreparationStore.layer),
      Layer.provideMerge(Policy.layer),
      Layer.provideMerge(Policy.requirementVerificationLayer),
      Layer.provideMerge(Source.layer),
      Layer.provideMerge(snapshots),
      Layer.provideMerge(
        TargetSettings.layer.pipe(
          Layer.provide(
            Layer.succeed(TargetSettings.TargetPreparationActions, {
              commands: { start: ["node", "app.js"], reset: ["node", "reset.js"] },
              accounts: {
                alice: {
                  repositoryId: "repo-one",
                  actorId: "alice",
                  credentialRef: C.ConnectionId.make("target-test-alice"),
                },
              },
            }),
          ),
        ),
      ),
      Layer.provideMerge(Settings.layer),
      Layer.provideMerge(PreparationConfiguration.layer),
      Layer.provideMerge(Capabilities.layer),
      Layer.provideMerge(CapabilityStore.layer),
      Layer.provideMerge(nativeSelectionFixtures),
      Layer.provideMerge(boundaries),
      Layer.provideMerge(domainLayer),
      Layer.provideMerge(FindingProjection.layer.pipe(Layer.provide(domainLayer))),
    );
    const context = yield* Layer.build(engineLayer);
    const run = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
      operation.pipe(Effect.provide(context));

    const auth = yield* run(Auth.EnvironmentAuth);
    const configuration = yield* run(Configuration.ReviewConfigurationStore);
    // The configured binder validates immutable originals even with this controlled runner port.
    yield* run(
      configuration.putConnection(
        decodeFixtureHttpConnection({
          id: route.connectionId,
          identity: "synthetic-http-original",
          label: "Synthetic HTTP original",
          kind: "openai-responses",
          endpoint: "https://synthetic-http.invalid/responses",
        }),
      ),
    );
    yield* run(
      configuration.putExecution(
        decodeFixtureHttpExecution({
          id: "frozen-source-only",
          runtime: null,
          preparation: { registry: "https://registry.npmjs.org/", commands: [] },
          scripts: false,
        }),
      ),
    );
    yield* run(
      configuration.appendProfile(
        { profile: decodeSavedHttpProfile(profile), executionId: "frozen-source-only" },
        0,
      ),
    );
    for (const id of ["repo-one", "repo-two"])
      yield* run(
        configuration.putRepository(
          decodeFixtureRepositoryRegistrationConfiguration({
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
          new Request("http://review.test/api/v1/reviews/known/evidence/foreign", {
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

it.live("coverage_requires_scope", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          new Request("http://review.test/api/v1/reviews/known/coverage", {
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
        post("/api/v1/reviews", { input: body, idempotencyKey: key }, fixture.owner.token),
        fixture.context,
      ),
    );
    expect(response.status).toBe(200);
    return decodeCreatedJob(yield* Effect.promise(() => response.json()));
  });

it.live("authorized_review_records_and_one_time_tokens_are_not_http_cached", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const list = yield* Effect.promise(() =>
        fixture.routes.handler(get("/api/v1/reviews", fixture.owner.token), fixture.context),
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

it.live("coverage_reads_recorded_ledger_for_an_authorized_review", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const created = yield* create(fixture, input, "coverage-key");
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/v1/reviews/${created.id}/coverage`, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        schemaVersion: 1,
        reviewId: created.id,
        method: "current",
        units: [],
        closedReason: null,
      });
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("finding_views_require_repository_read_and_return_recorded_views", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const created = yield* create(fixture, input, "finding-views-key");
      yield* fixture.run(fixture.reviews.drain());
      const store = yield* fixture.run(Store.ReviewStore);
      const job = yield* fixture.run(store.get(created.id));
      expect(job).not.toBeNull();
      const candidate = decodeFixtureCandidate({
        id: "finding-view-fixture",
        type: "production_defect",
        claim: "The empty-input branch returns null.",
        conditions: "Input is empty.",
        expected: "Return an array.",
        path: "app.ts",
        line: 1,
        requirementIds: [],
        sourceArtifactIds: [],
      });
      yield* fixture.run(store.putCandidate(job!.id, candidate));
      yield* fixture.run(
        store.putDecision(job!.id, {
          findingId: candidate.id,
          type: "production_defect",
          severity: "high",
          evidenceState: "Supported by source evidence",
          requirementIds: [],
          observationIds: [],
          limitations: [],
        }),
      );
      const projection = yield* fixture.run(FindingProjection.FindingProjection);
      yield* fixture.run(projection.apply(job!.id, job!.snapshotId, []));
      const refused = yield* Effect.promise(() =>
        fixture.routes.handler(
          get("/api/v1/review-findings?repositoryId=repo-one", fixture.other.token),
          fixture.context,
        ),
      );
      expect(refused.status).toBe(403);
      const authorized = yield* Effect.promise(() =>
        fixture.routes.handler(
          get("/api/v1/review-findings?repositoryId=repo-one", fixture.owner.token),
          fixture.context,
        ),
      );
      expect(authorized.status).toBe(200);
      const views = decodeFixtureFindingViews(yield* Effect.promise(() => authorized.json()));
      expect(views).toHaveLength(1);
      expect(views[0]).toMatchObject({
        applicability: "current",
        currentDecision: { evidenceState: "Supported by source evidence" },
      });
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
              "/api/v1/reviews",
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
            post(
              "/api/v1/reviews",
              { input, idempotencyKey: "wrong-session" },
              fixture.other.token,
            ),
            fixture.context,
          ),
        )).status,
      ).toBe(403);
      const own = yield* create(fixture);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/v1/reviews/${own.id}/evidence/known`, fixture.owner.token),
            fixture.context,
          ),
        )).status,
      ).toBe(403);
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(get("/api/v1/reviews", fixture.owner.token), fixture.context),
        )).status,
      ).toBe(200);
      const history = yield* Effect.promise(() =>
        fixture.routes.handler(get("/api/v1/reviews", fixture.owner.token), fixture.context),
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
      const token = decodeNativeIssuedToken(yield* Effect.promise(() => issued.json()));
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(get(`/api/v1/reviews/${job.id}`, token.token), fixture.context),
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
              `/api/v1/reviews/${job.id}/cancel`,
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
          fixture.routes.handler(get(`/api/v1/reviews/${job.id}`, token.token), fixture.context),
        )).status,
      ).toBe(401);
      const expired = yield* fixture.run(
        fixture.auth.issueSession({ subject: "review-api", scopes: [], ttl: Duration.zero }),
      );
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(get("/api/v1/reviews", expired.token), fixture.context),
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
              "/api/v1/reviews/requirements/prepare",
              { repositoryId: "repo-one", input: input.input, sourceIds: ["normative"] },
              fixture.owner.token,
            ),
            fixture.context,
          ),
        );
        expect(preparedResponse.status).toBe(200);
        const prepared = decodeFixturePreparedReviewRequirements(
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
                "/api/v1/reviews",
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

it.live("public_errors_identify_safe_fields_without_echoing_invalid_request_secrets", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const secret = "sk-invalid-request-private-canary";
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/v1/reviews",
            {
              input: {
                ...input,
                limits: { ...limits, modelRequests: 25 },
                requirements: [
                  {
                    id: "manual",
                    source: "manual",
                    revision: "submitted",
                    digest: "fixture",
                    text: `/private/invalid/root Bearer request-secret ${secret}`,
                  },
                ],
              },
              idempotencyKey: "invalid-request",
            },
            fixture.owner.token,
          ),
          fixture.context,
        ),
      );
      expect(response.status).toBe(400);
      const text = yield* Effect.promise(() => response.text());
      expect(text).not.toContain(secret);
      expect(text).not.toContain("/private/invalid/root");
      expect(text).not.toContain("request-secret");
      expect(JSON.parse(text)).toMatchObject({
        code: "LIMITS_EXCEEDED",
        locator: { kind: "field", field: "limits" },
      });
      const hidden = yield* Effect.promise(() =>
        fixture.routes.handler(
          get("/api/v1/reviews/hidden-review", fixture.other.token),
          fixture.context,
        ),
      );
      expect(hidden.status).toBe(403);
      expect(yield* Effect.promise(() => hidden.json())).toMatchObject({ locator: null });
      const job = yield* create(fixture);
      const domainFailure = vi.spyOn(fixture.reviews, "cancel").mockImplementation(() =>
        Effect.fail(
          new C.ReviewError({
            code: "INVALID_INPUT",
            field: "/private/field sk-invalid-field-canary",
            message: "Bearer invalid-message-canary",
            retry: "safe",
          }),
        ),
      );
      try {
        const invalid = yield* Effect.promise(() =>
          fixture.routes.handler(
            post(`/api/v1/reviews/${job.id}/cancel`, { reason: "fixture" }, fixture.owner.token),
            fixture.context,
          ),
        );
        const body = yield* Effect.promise(() => invalid.text());
        expect(JSON.parse(body)).toMatchObject({ locator: null, retry: "safe" });
        expect(body).not.toContain("/private/field");
        expect(body).not.toContain("invalid-field-canary");
        expect(body).not.toContain("invalid-message-canary");
      } finally {
        domainFailure.mockRestore();
      }
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("canonical_v1_review_family_uses_the_authenticated_engine", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          post("/api/v1/reviews", { input, idempotencyKey: "versioned" }, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(response.status).toBe(200);
      const job = decodeCreatedJob(yield* Effect.promise(() => response.json()));
      for (const suffix of [
        "",
        `/${job.id}`,
        `/${job.id}/findings`,
        `/${job.id}/export?format=json`,
      ]) {
        const read = yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/v1/reviews${suffix}`, fixture.owner.token),
            fixture.context,
          ),
        );
        expect(read.status).toBe(200);
      }
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("detailed_findings_return_the_reproducing_test_only_for_reproduced_decisions", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const created = yield* create(fixture, input, "reproducing-findings-key");
      yield* fixture.run(fixture.reviews.drain());
      const store = yield* fixture.run(Store.ReviewStore);
      const job = yield* fixture.run(store.get(created.id));
      expect(job).not.toBeNull();
      const sourceContent = decodeFixtureJsonObject({
        path: "test/access.test.ts",
        text: "test('denies', () => expect(deny()).toBe(true));",
      });
      const sourceId = C.ArtifactId.make("reproducing-source");
      yield* fixture.run(
        store.putArtifact({
          id: sourceId,
          reviewId: job!.id,
          snapshotId: job!.snapshotId,
          kind: "check-source",
          content: sourceContent,
          digest: hash(JSON.stringify(sourceContent)),
        }),
      );
      const task = decodeFixtureRoleTask({
        id: "reproducing-task",
        reviewId: job!.id,
        snapshotId: job!.snapshotId,
        role: "investigation",
        route: job!.profile.routes.investigation,
        remaining: job!.profile.limits,
        contextArtifactIds: [],
      });
      yield* fixture.run(store.putTask(task));
      const request = decodeFixtureCheckRequest({
        taskId: task.id,
        snapshotId: job!.snapshotId,
        checkId: "reproducing",
        sourceArtifactId: sourceId,
        variantArtifactId: null,
        assertionRequirementIds: [],
        profile: "vitest",
        targetId: null,
      });
      yield* fixture.run(
        store.putArtifact({
          id: C.ArtifactId.make("check-request-reproducing"),
          reviewId: job!.id,
          snapshotId: job!.snapshotId,
          kind: "check-request",
          content: decodeFixtureJsonObject(request),
          digest: hash(JSON.stringify(request)),
        }),
      );
      const observation = decodeFixtureCheckObservation({
        id: "observation-reproducing",
        request,
        outcome: "interrupted",
        exitCode: null,
        resultArtifactId: null,
        environmentDigest: "fixture-environment",
        truncated: false,
      });
      yield* fixture.run(store.putObservation(job!.id, observation));
      const candidate = (id: string) =>
        decodeFixtureCandidate({
          id,
          type: "production_defect",
          claim: "Empty input returns null.",
          conditions: "Input is empty.",
          expected: "Return an array.",
          path: "app.ts",
          line: 1,
          requirementIds: [],
          sourceArtifactIds: [],
        });
      const reproduced = candidate("reproduced-finding");
      const inconclusive = candidate("inconclusive-finding");
      yield* fixture.run(store.putCandidate(job!.id, reproduced));
      yield* fixture.run(store.putCandidate(job!.id, inconclusive));
      yield* fixture.run(
        store.putDecision(job!.id, {
          findingId: reproduced.id,
          type: reproduced.type,
          severity: "high",
          evidenceState: "Reproduced regression",
          requirementIds: [],
          observationIds: [observation.id],
          limitations: [],
        }),
      );
      yield* fixture.run(
        store.putDecision(job!.id, {
          findingId: inconclusive.id,
          type: inconclusive.type,
          severity: "low",
          evidenceState: "Inconclusive",
          requirementIds: [],
          observationIds: [],
          limitations: ["Checks unavailable"],
        }),
      );
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/v1/reviews/${created.id}/findings`, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(response.status).toBe(200);
      const findings = decodeFixtureReviewFindings(yield* Effect.promise(() => response.json()));
      const reproducedFinding = findings.find((finding) => finding.findingId === reproduced.id)!;
      expect(reproducedFinding.reproducingTest).toBeDefined();
      expect(reproducedFinding.reproducingTest?.missing.join(" ")).toContain(
        "unavailable or withheld",
      );
      const inconclusiveFinding = findings.find(
        (finding) => finding.findingId === inconclusive.id,
      )!;
      expect(inconclusiveFinding).not.toHaveProperty("reproducingTest");
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

// Parse wire frames independently of the typed client used by GUI tests.
const sseFrames = (reader: ReadableStreamDefaultReader<Uint8Array>) => {
  const decoder = new TextDecoder();
  let pending = "";
  return async () => {
    for (;;) {
      const boundary = pending.indexOf("\n\n");
      if (boundary >= 0) {
        const frame = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        return frame;
      }
      const next = await reader.read();
      if (next.done) {
        expect(pending).toBe("");
        return null;
      }
      pending += decoder.decode(next.value, { stream: true }).replaceAll("\r\n", "\n");
    }
  };
};
const eventFrame = (frame: string) => {
  const id = frame
    .split("\n")
    .find((line) => line.startsWith("id:"))
    ?.slice(3)
    .trim();
  const data = frame
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  const event = decodeFixtureReviewEvent(JSON.parse(data));
  expect(id).toBe(String(event.sequence));
  expect(frame).toContain("event: review");
  return event;
};

it.live("sse_delivers_recorded_events_after_initial_response_and_finishes_with_the_job", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const fixture = yield* setup({
      discoveryGate: Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      ),
    });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      yield* grant(fixture);
      const job = yield* create(fixture);
      yield* Deferred.await(entered);
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/v1/reviews/${job.id}/events?afterSequence=0`, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      expect(response.headers.get("cache-control")).toBe("no-store");
      reader = response.body!.getReader();
      const next = sseFrames(reader);
      const first = eventFrame((yield* Effect.promise(next))!);
      expect(first).toMatchObject({ reviewId: job.id, sequence: 1, type: "review.accepted" });
      const store = yield* fixture.run(Store.ReviewStore);
      const privateSnapshot = (yield* fixture.run(store.getSnapshot(job.snapshotId)))!;
      const appended = yield* fixture.run(
        store.appendNext(job.id, {
          type: "review.fixture-progress",
          handler: "information",
          at: "2026-10-15T00:00:00Z",
          payload: { message: `${privateSnapshot.root}/app.ts Bearer synthetic-progress-secret` },
        }),
      );
      let sequence = first.sequence;
      let continued: C.ReviewEvent;
      do {
        const frame = (yield* Effect.promise(next))!;
        expect(frame).not.toContain(privateSnapshot.root);
        expect(frame).not.toContain("synthetic-progress-secret");
        continued = eventFrame(frame);
        expect(continued.sequence).toBe(++sequence);
      } while (continued.sequence < appended.sequence);
      expect(continued.type).toBe("review.fixture-progress");
      yield* Deferred.succeed(release, undefined);
      yield* fixture.run(fixture.reviews.drain());
      let frame: string | null;
      while ((frame = yield* Effect.promise(next)) !== null) {
        expect(eventFrame(frame).sequence).toBe(++sequence);
      }
      expect(sequence).toBe((yield* fixture.run(store.events(job.id))).at(-1)!.sequence);
    } finally {
      yield* Deferred.succeed(release, undefined);
      if (reader) yield* Effect.promise(() => reader!.cancel());
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("sse_resume_honors_last_event_id_and_rejects_conflicting_or_out_of_bounds_cursors", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const job = yield* create(fixture);
      yield* fixture.run(fixture.reviews.drain());
      const store = yield* fixture.run(Store.ReviewStore);
      const events = yield* fixture.run(store.events(job.id));
      const middle = events[2]!.sequence;
      for (const query of ["", `?afterSequence=${middle}`]) {
        const response = yield* Effect.promise(() =>
          fixture.routes.handler(
            new Request(`http://review.test/api/v1/reviews/${job.id}/events${query}`, {
              headers: {
                authorization: `Bearer ${fixture.owner.token}`,
                "last-event-id": String(middle),
              },
            }),
            fixture.context,
          ),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/event-stream");
        const text = yield* Effect.promise(() => response.text());
        expect(
          text
            .trim()
            .split("\n\n")
            .map(eventFrame)
            .map((event) => event.sequence),
        ).toEqual(events.filter((event) => event.sequence > middle).map((event) => event.sequence));
      }
      for (const [cursor, header] of [
        ["-1", undefined],
        ["1.5", undefined],
        [String(Number.MAX_SAFE_INTEGER + 1), undefined],
        [String(events.at(-1)!.sequence + 1), undefined],
        [String(middle), String(middle + 1)],
        [undefined, "invalid-id"],
      ]) {
        const response = yield* Effect.promise(() =>
          fixture.routes.handler(
            new Request(
              `http://review.test/api/v1/reviews/${job.id}/events${cursor === undefined ? "" : `?afterSequence=${cursor}`}`,
              {
                headers: {
                  authorization: `Bearer ${fixture.owner.token}`,
                  ...(header === undefined ? {} : { "last-event-id": header }),
                },
              },
            ),
            fixture.context,
          ),
        );
        expect(response.status).toBe(400);
      }
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live.each(["grants", "session", "expiry"] as const)(
  "open_sse_stops_when_%s_authority_expires",
  (change) =>
    Effect.gen(function* () {
      const release = yield* Deferred.make<void>();
      const fixture = yield* setup({ discoveryGate: Deferred.await(release) });
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        yield* grant(fixture);
        const job = yield* create(fixture);
        const issued = yield* fixture.run(
          fixture.auth.issueSession({
            subject: "sse-reader",
            scopes: [],
            ttl: Duration.minutes(1),
          }),
        );
        yield* fixture.run(
          fixture.configuration.replaceGrants(issued.sessionId, [
            { repositoryId: "repo-one", operations: ["read"] },
          ]),
        );
        const liveClock = yield* Clock.Clock;
        let now = yield* Clock.currentTimeMillis;
        const clock: Clock.Clock = {
          sleep: (duration) => liveClock.sleep(duration),
          monotonicTimeNanos: liveClock.monotonicTimeNanos,
          monotonicTimeNanosUnsafe: () => liveClock.monotonicTimeNanosUnsafe(),
          currentTimeMillis: Effect.sync(() => now),
          currentTimeMillisUnsafe: () => now,
          currentTimeNanos: Effect.sync(() => BigInt(now) * 1_000_000n),
          currentTimeNanosUnsafe: () => BigInt(now) * 1_000_000n,
        };
        const response = yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/v1/reviews/${job.id}/events`, issued.token),
            Context.add(fixture.context, Clock.Clock, clock),
          ),
        );
        expect(response.status).toBe(200);
        reader = response.body!.getReader();
        const next = sseFrames(reader);
        expect(eventFrame((yield* Effect.promise(next))!).sequence).toBe(1);
        if (change === "grants")
          yield* fixture.run(fixture.configuration.replaceGrants(issued.sessionId, []));
        else if (change === "session")
          yield* fixture.run(fixture.auth.revokeSession(issued.sessionId));
        else now = issued.expiresAt.epochMilliseconds;
        let last: string | null;
        do {
          last = yield* Effect.promise(next);
        } while (last !== null && !last.includes("effect/httpapi/stream/failure"));
        expect(last).toContain("FORBIDDEN");
        expect(last).not.toContain(issued.token);
        expect(last).not.toContain("/private/");
        expect(yield* Effect.promise(next)).toBeNull();
      } finally {
        if (reader) yield* Effect.promise(() => reader!.cancel());
        yield* Deferred.succeed(release, undefined);
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it.live("client_disconnect_interrupts_the_active_server_sse_follow_scope", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const held = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    const neverRelease = yield* Deferred.make<void>();
    const fixture = yield* setup({ discoveryGate: Deferred.await(release) });
    const original = fixture.reviews.events.bind(fixture.reviews);
    let reads = 0;
    const observe = vi.spyOn(fixture.reviews, "events").mockImplementation((...args) => {
      const stream = original(...args);
      if (++reads !== 3) return stream;
      // Hold only the following read boundary, delegating all real recorded-event work unchanged.
      return stream.pipe(
        Stream.concat(
          Stream.fromEffect(
            Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(neverRelease))),
          ).pipe(Stream.drain),
        ),
        Stream.ensuring(Deferred.succeed(cleaned, undefined)),
      );
    });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      yield* grant(fixture);
      const job = yield* create(fixture);
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/v1/reviews/${job.id}/events`, fixture.owner.token),
          fixture.context,
        ),
      );
      reader = response.body!.getReader();
      const next = sseFrames(reader);
      expect(eventFrame((yield* Effect.promise(next))!).sequence).toBe(1);
      yield* Deferred.await(held);
      yield* Effect.promise(() => reader!.cancel());
      yield* Deferred.await(cleaned);
      expect(reads).toBe(3);
    } finally {
      yield* Deferred.succeed(neverRelease, undefined);
      yield* Deferred.succeed(release, undefined);
      observe.mockRestore();
      if (reader) yield* Effect.promise(() => reader!.cancel());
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
        fixture.routes.handler(
          get(`/api/v1/reviews/${job.id}`, fixture.owner.token),
          fixture.context,
        ),
      );
      const publicJob = yield* Effect.promise(() => inspected.json());
      expect(publicJob).toMatchObject({ id: job.id, input: { requirements: [manual] } });
      const replay = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/v1/reviews/${job.id}/events/replay?afterSequence=0`, fixture.owner.token),
          fixture.context,
        ),
      );
      const events = decodeFixtureReviewEventArray(yield* Effect.promise(() => replay.json()));
      expect(events.map((event) => event.sequence)).toEqual(
        Array.from({ length: events.length }, (_, index) => index + 1),
      );
      const middle = events[2]!.sequence;
      const resumed = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(
            `/api/v1/reviews/${job.id}/events/replay?afterSequence=${middle}`,
            fixture.owner.token,
          ),
          fixture.context,
        ),
      );
      expect(yield* Effect.promise(() => resumed.json())).toEqual(events.slice(3));
      expect(
        (yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/v1/reviews/${job.id}/events/replay?afterSequence=-1`, fixture.owner.token),
            fixture.context,
          ),
        )).status,
      ).toBe(400);
      yield* grant(fixture, ["read"]);
      const reportResponse = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/v1/reviews/${job.id}/export?format=json`, fixture.owner.token),
          fixture.context,
        ),
      );
      expect(reportResponse.status).toBe(200);
      const report = decodeReviewExport(yield* Effect.promise(() => reportResponse.json()));
      const exported = JSON.parse(report.content);
      const sharedJob = decodeCreatedJob(publicJob);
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
            get(`/api/v1/reviews/${job.id}/evidence/anything`, fixture.owner.token),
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
            "/api/v1/reviews/requirements/prepare",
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
      const foreignSnapshot = decodeFixtureSourceSnapshot({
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
          get(`/api/v1/reviews/${job.id}/evidence/foreign-known`, fixture.owner.token),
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
  options: {
    nativeSelection?: boolean;
    preparedScopeLoss?: boolean;
    inspectionOnly?: boolean;
    nativeTrusted?: NonNullable<Native.NativeProcess["Service"]["runTrusted"]>;
    crash?: "acceptance" | "start";
    requestedCheck?: boolean;
    rawDocument?: Uint8Array;
    workerFiles?: boolean;
    dockerCommands?: Containers.DockerCommands["Service"];
    messagesHttp?: Messages.MessagesHttp["Service"];
    chatHttp?: Chat.ChatHttp["Service"];
    credentialResolve?: (id: C.ConnectionId) => Effect.Effect<string, C.ReviewError>;
  } = {},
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
    if (options.preparedScopeLoss)
      NodeFS.writeFileSync(
        NodePath.join(root, "private-scope-canary.ts"),
        "export const hidden = true;\n",
      );
    if (options.rawDocument)
      NodeFS.writeFileSync(NodePath.join(root, "spec.json"), options.rawDocument);
    if (options.workerFiles) {
      NodeFS.writeFileSync(
        NodePath.join(root, "package.json"),
        JSON.stringify({
          name: "synthetic",
          packageManager: "npm@11.8.0",
          engines: { node: "^24.0.0" },
          devDependencies: { vitest: "4.0.18" },
        }),
      );
      NodeFS.writeFileSync(
        NodePath.join(root, "package-lock.json"),
        JSON.stringify({ name: "synthetic", lockfileVersion: 3, packages: {} }),
      );
    }
    git("add", ".");
    git("commit", "-qm", "synthetic source");
    const commit = git("rev-parse", "HEAD");
    const baseContext = yield* Layer.build(domainLayer);
    const runBase = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
      operation.pipe(Effect.provide(baseContext));

    const reviews = yield* runBase(Store.ReviewStore);
    const configuration = yield* runBase(Configuration.ReviewConfigurationStore);
    let original: C.ReviewJob | null = null;
    if (options.crash) {
      const snapshot = decodeFixtureSourceSnapshot({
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
      original = decodeCreatedJob({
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
    let preparationCalls = 0;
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
    const inspectionPort = () => {
      if (options.inspectionOnly)
        throw new Error("Inspection must not touch an execution, network or credential port");
    };
    let applicationCapabilities: CapabilityStore.ReviewCapabilityStore["Service"] | undefined;
    const boundaryLayer = Layer.mergeAll(
      options.preparedScopeLoss
        ? Layer.mergeAll(
            Layer.succeed(PreparationConfiguration.PreparationConfiguration, {
              resolve: (execution) => Effect.succeed(PreparationRig.qualified(execution)),
              declarations: () => Effect.succeed([]),
            }),
            Layer.succeed(ScannerProcess.ScannerProcessIO, {
              acquire: (invocation) =>
                Effect.sync(() => {
                  preparationCalls++;
                  return {
                    writeInput: () => Effect.void,
                    closeInput: () => Effect.void,
                    stdout: Stream.make(
                      Buffer.from(
                        Buffer.from(invocation.input)
                          .toString("utf8")
                          .includes("private-scope-canary")
                          ? "{}"
                          : "[]",
                      ),
                    ),
                    stderr: Stream.empty,
                    terminate: () => Effect.void,
                    kill: () => Effect.void,
                    closed: Effect.succeed({ exitCode: 0 }),
                  };
                }),
            }),
          )
        : Layer.empty,
      options.inspectionOnly
        ? Layer.mock(ChildProcessSpawner.ChildProcessSpawner)({
            spawn: () => Effect.die("Inspection cannot spawn"),
            exitCode: () => Effect.die("Inspection cannot execute"),
            streamString: () => Stream.die("Inspection cannot stream a process"),
            streamLines: () => Stream.die("Inspection cannot stream a process"),
            lines: () => Effect.die("Inspection cannot execute"),
            string: () => Effect.die("Inspection cannot execute"),
          })
        : Layer.empty,
      Layer.succeed(Settings.ActiveProjects, {
        get: () => Effect.succeed({ path: root, active: true }),
      }),
      Layer.succeed(Reader.ContainedSourceReader, {
        assertRoot: () => Effect.sync(inspectionPort),
        read: (sourceRoot, relative) =>
          Effect.try({
            try: () => {
              inspectionPort();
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
          inspectionPort();
          credentialAcquisitions++;
          return Effect.succeed({
            put: () => Effect.void,
            remove: () => Effect.void,
            resolveExact: (id) =>
              (options.credentialResolve ?? (() => Effect.succeed("synthetic-provider-secret")))(
                id,
              ).pipe(
                Effect.map((value) => ({ state: "present" as const, value })),
                Effect.catch(() => Effect.succeed({ state: "unavailable" as const })),
              ),
            resolve:
              options.credentialResolve ?? (() => Effect.succeed("synthetic-provider-secret")),
          });
        },
      }),
      Layer.succeed(Native.NativePolicy, {
        inspect: () => {
          inspectionPort();
          nativeCalls++;
          return Effect.succeed({
            status: "unknown" as const,
            reason: "Synthetic unverified native policy.",
          });
        },
      }),
      Layer.succeed(Native.NativeProcess, {
        ...(options.nativeTrusted ? { runTrusted: options.nativeTrusted } : {}),
        run: () => {
          inspectionPort();
          nativeCalls++;
          return Effect.fail(Runner.error("NATIVE_UNAVAILABLE", "No native process allowed."));
        },
      }),
      Layer.succeed(Containers.DockerCommands, {
        run: (args, input, timeoutMs, signal) => {
          inspectionPort();
          dockerCalls++;
          if (options.dockerCommands)
            return options.dockerCommands.run(args, input, timeoutMs, signal);
          return Effect.fail(Runner.error("EXECUTION_LIMIT", "No Docker boundary allowed."));
        },
      }),
      Layer.succeed(
        Chat.ChatHttp,
        options.chatHttp ?? { post: () => Effect.die("No Chat branch") },
      ),
      Layer.succeed(
        Messages.MessagesHttp,
        options.messagesHttp ?? {
          post: () => Effect.die("This fixture must not select Messages"),
        },
      ),
      Layer.succeed(Responses.ResponsesHttp, {
        post: (request) =>
          Effect.gen(function* () {
            // The real Application binder must have committed before any synthetic HTTP effect.
            const capabilityStore = applicationCapabilities;
            if (!capabilityStore)
              return yield* Effect.die("Application capability graph is unavailable");
            const jobs = yield* runBase(reviews.listJobs({ cursor: null, limit: 200 }));
            const running = jobs.jobs.filter((job) => job.state === "running");
            for (const job of running) {
              const attempts = yield* runBase(reviews.listAttempts(job.id));
              for (const attempt of attempts.filter((attempt) => attempt.state === "running")) {
                const binding = yield* runBase(capabilityStore.getAttemptBinding(attempt.id));
                expect(binding).toMatchObject({
                  attemptId: attempt.id,
                  taskId: attempt.taskId,
                  requestDigest: attempt.requestDigest,
                });
              }
            }
            return yield* Effect.sync(() => {
              inspectionPort();
              requests++;
              const history = decodeFixtureJsonObjectArray(request.body.input);
              const assigned = JSON.parse(String(history[0]!.content)) as {
                role: C.ReviewRole;
                snapshot: { files: ReadonlyArray<{ path: string }> };
              };
              const outputs = history
                .filter((item) => item.type === "function_call_output")
                .map((item) => decodeFixtureJsonObject(JSON.parse(String(item.output))));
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
                  : decodeFixtureJsonObject(outputs[0]!.taskContext);
              const candidates =
                assigned.role === "discovery"
                  ? [decodeFixtureCandidate(outputs[1])]
                  : decodeFixtureCandidateArray(context!.candidates);
              if (
                options.requestedCheck &&
                assigned.role === "investigation" &&
                outputs.length === 1
              )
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
                  reviewedPaths: assigned.snapshot.files.map((file) => file.path),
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
                  narrative:
                    "The recorded source returns null. Execution support is not certified.",
                  findingIds: candidates.map((candidate) => candidate.id),
                  observationIds: [],
                };
              return frames([
                {
                  type: "message",
                  id: `message-${requests}`,
                  role: "assistant",
                  status: "completed",
                  content: [
                    { type: "output_text", text: JSON.stringify(artifact), annotations: [] },
                  ],
                },
              ]);
            });
          }),
      }),
    );
    const nativeExecutable = NodePath.join(directory, "private-native-executable-canary");
    NodeFS.writeFileSync(nativeExecutable, "disposable executable bytes; never invoked", {
      mode: 0o700,
    });
    let selectedNative = true;
    const nativeInstance: ProviderInstance = {
      instanceId: C.ProviderInstanceId.make("claude-work"),
      driverKind: C.ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      displayName: "Claude fixture",
      continuationIdentity: {
        driverKind: C.ProviderDriverKind.make("claudeAgent"),
        continuationKey: "private-continuation-canary",
      },
      get snapshot(): never {
        throw new Error("No status acquisition");
      },
      get orchestrationAdapter(): never {
        throw new Error("No ordinary session");
      },
      get textGeneration(): never {
        throw new Error("No generation");
      },
    };
    const selection = options.nativeSelection
      ? Layer.mergeAll(
          ServerSettings.layerTest({
            providerInstances: {
              [nativeInstance.instanceId]: {
                driver: "claudeAgent",
                enabled: true,
                config: {
                  binaryPath: nativeExecutable,
                  homePath: NodePath.join(directory, "private-config-canary"),
                },
              },
            },
          }),
          Layer.mock(Instances.ProviderInstanceRegistry)({
            getInstance: () => Effect.sync(() => (selectedNative ? nativeInstance : undefined)),
            listInstances: Effect.sync(() => (selectedNative ? [nativeInstance] : [])),
          }),
          Layer.succeed(HostProcessPlatform, "darwin"),
          Layer.succeed(HostProcessEnvironment, { HOME: directory, PATH: "/usr/bin:/bin" }),
        )
      : nativeSelectionFixtures;
    const context = yield* Layer.build(
      Application.layer.pipe(
        Layer.provide(selection),
        Layer.provide(boundaryLayer),
        Layer.provideMerge(Layer.succeedContext(baseContext)),
      ),
    );
    applicationCapabilities = Context.get(context, CapabilityStore.ReviewCapabilityStore);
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
      removeNativeSelection: () => {
        selectedNative = false;
      },
      counts: () => ({
        sourceReads,
        credentialAcquisitions,
        nativeCalls,
        dockerCalls,
        requests,
        preparationCalls,
      }),
      dispose: async () => {
        await routes.dispose();

        NodeFS.rmSync(directory, { recursive: true });
      },
    };
  });

it.live("registered_preparation_refuses_bytes_that_disagree_with_captured_manifest", () =>
  Effect.gen(function* () {
    const fixture = yield* setup({ mismatchedCaptureDigest: true });
    try {
      yield* grant(fixture);
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/v1/reviews/requirements/prepare",
            { repositoryId: "repo-one", input: input.input, sourceIds: ["normative"] },
            fixture.owner.token,
          ),
          fixture.context,
        ),
      );
      expect(response.status).toBe(403);
      expect(yield* Effect.promise(() => response.text())).toContain("SOURCE_DENIED");
      expect(fixture.captures).toBe(1);
      expect(fixture.providerCalls).toBe(0);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("bom_prepare_create_freezes_raw_publication_and_renders_parsed_expectation", () =>
  Effect.gen(function* () {
    const rawDocument = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(documentText)]);
    const fixture = yield* applicationFixture({ rawDocument });
    const captured: C.SourceSnapshot[] = [];
    const putSnapshot = fixture.reviews.putSnapshot.bind(fixture.reviews);
    const observeSnapshot = vi
      .spyOn(fixture.reviews, "putSnapshot")
      .mockImplementation((snapshot) => {
        captured.push(snapshot);
        return putSnapshot(snapshot);
      });
    try {
      const repository = yield* fixture.asOwner(
        fixture.settings.registerRepository({
          projectId: C.ProjectId.make("project"),
          untrackedPaths: [],
          capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
        }),
      );
      yield* fixture.asOwner(fixture.settings.activateSources());
      yield* fixture.asOwner(
        fixture.settings.saveSource({
          repositoryId: repository.id,
          sourceId: "normative",
          expectedVersion: 0,
          path: "spec.json",
        }),
      );
      yield* fixture.run(
        fixture.configuration.replaceGrants(fixture.principal.sessionId, [
          { repositoryId: repository.id, operations: ["create", "read", "evidence"] },
        ]),
      );
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/v1/reviews/requirements/prepare",
            {
              repositoryId: repository.id,
              input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
              sourceIds: ["normative"],
            },
            fixture.issued.token,
          ),
          fixture.context,
        ),
      );
      expect(response.status).toBe(200);
      const prepared = decodeFixturePreparedReviewRequirements(
        yield* Effect.promise(() => response.json()),
      );
      const requirement = prepared.requirements[0]!;
      const rawDigest = NodeCrypto.createHash("sha256").update(rawDocument).digest("hex");
      expect(prepared.input).toEqual({
        kind: "committed",
        baseRef: fixture.commit,
        headRef: fixture.commit,
      });
      expect(requirement).toEqual({
        id: "empty-result",
        source: "normative",
        revision: fixture.commit,
        text: `\ufeff${documentText}`,
        digest: rawDigest,
      });
      expect(Buffer.from(requirement.text, "utf8")).toEqual(rawDocument);
      expect(captured).toHaveLength(1);
      expect(captured[0]!.files.find((file) => file.path === "spec.json")).toMatchObject({
        kind: "file",
        digest: rawDigest,
      });
      expect(Policy.decodeRegisteredDocument(Buffer.from(requirement.text, "utf8"))).toEqual(
        Policy.decodeRegisteredDocument(rawDocument),
      );
      expect(fixture.counts().requests).toBe(0);
      expect(fixture.counts().nativeCalls).toBe(0);
      expect(fixture.counts().dockerCalls).toBe(0);
      const connection = yield* fixture.asOwner(
        fixture.settings.saveConnection({
          kind: "openai-responses",
          label: "BOM publication fixture",
          endpoint: "https://api.example.invalid/v1/responses",
        }),
      );
      const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
      const assigned = {
        connectionId: connection.id,
        model: "fixture",
        options: {},
        fallback: null,
      };
      yield* fixture.asOwner(
        fixture.settings.saveProfile({
          securityMethod: "current",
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
      const created = yield* Effect.promise(() =>
        fixture.routes.handler(
          post(
            "/api/v1/reviews",
            {
              input: {
                ...input,
                repositoryId: repository.id,
                input: prepared.input,
                requirements: prepared.requirements,
              },
              idempotencyKey: "bom-publication",
            },
            fixture.issued.token,
          ),
          fixture.context,
        ),
      );
      expect(created.status).toBe(200);
      const job = decodeCreatedJob(yield* Effect.promise(() => created.json()));
      expect(job.input.requirements).toEqual(prepared.requirements);
      const events = yield* fixture.run(fixture.reviews.events(job.id));
      const binding = events.find((event) => event.type === "requirement.bound")!;
      expect(binding.payload).toMatchObject({
        path: "spec.json",
        registrationVersion: 1,
        applicability: {
          state: "continuing",
          base: { snapshotId: job.baseSnapshotId, fileDigest: rawDigest, revision: fixture.commit },
          submitted: {
            snapshotId: job.snapshotId,
            fileDigest: rawDigest,
            revision: fixture.commit,
          },
        },
      });
      const references = binding.payload.applicability as C.JsonObject;
      for (const side of ["base", "submitted"]) {
        const source = yield* fixture.run(
          fixture.reviews.getArtifact(
            C.ArtifactId.make(String((references[side] as C.JsonObject).sourceArtifactId)),
          ),
        );
        expect(source?.content.text).toBe(`\ufeff${documentText}`);
      }
      const exported = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(`/api/v1/reviews/${job.id}/export?format=json`, fixture.issued.token),
          fixture.context,
        ),
      );
      expect(exported.status).toBe(200);
      const report = JSON.parse(
        decodeReviewExport(yield* Effect.promise(() => exported.json())).content,
      );
      expect(report.requirements[0]).toMatchObject({
        expectation: "Return an array for empty input.",
        text: `\ufeff${documentText}`,
        digest: rawDigest,
      });
    } finally {
      observeSnapshot.mockRestore();
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

// Only Docker's external command protocol is synthetic. The graph constructs its real workers.
const configuredDockerBoundary = Effect.fn(function* () {
  type HeldPhase = {
    id: string;
    name: string;
    image: string;
    phase: string;
    outputVolume: string;
    release: Deferred.Deferred<void>;
  };
  const started = yield* Queue.unbounded<HeldPhase>();
  const records: HeldPhase[] = [];
  const live = new Set<string>();
  const running = new Set<string>();
  const volumes = new Set<string>();
  const decodeControl = decodeFixturePreparationArtifacts;
  const controls = new Map<string, ReturnType<typeof decodeControl>>();
  let maximum = 0;
  const guard = {
    method: "landlock-pre-node-v1",
    landlockAbi: 6,
    asyncWritesDenied: true,
    descendantsRestricted: true,
    inheritedFilesClosed: true,
    parentSignalsDenied: true,
    coordinatorPathWritesDenied: true,
    protectedResultHandle: true,
  };
  const cli = (text = ""): Containers.DockerCommandResult => ({
    exitCode: 0,
    termination: "exited",
    stdout: { data: Buffer.from(text), bytes: Buffer.byteLength(text), truncated: false },
    stderr: { data: new Uint8Array(), bytes: 0, truncated: false },
  });
  const copiedFile = (text: string): Containers.DockerCommandResult => {
    const header = Buffer.alloc(512);
    header.write("result.json");
    header.write(`${Buffer.byteLength(text).toString(8).padStart(11, "0")}\0`, 124);
    header.write("0", 156);
    const bytes = Buffer.concat([header, Buffer.from(text), Buffer.alloc(1024)]);
    return { ...cli(), stdout: { data: bytes, bytes: bytes.length, truncated: false } };
  };
  const commands = Containers.DockerCommands.of({
    run: (args, input) =>
      Effect.gen(function* () {
        if (args[0] === "ps")
          return cli(
            records
              .filter((record) => live.has(record.id))
              .map((record) => JSON.stringify({ ID: record.id, Names: record.name }))
              .join("\n"),
          );
        if (args[0] === "image")
          return cli(
            JSON.stringify([
              {
                Id: args[2],
                Os: "linux",
                Architecture: "arm64",
                Config: {
                  Labels: {
                    "t3.review.base": Result.BASE_IMAGE,
                    "t3.review.vitest": "4.0.18",
                    "t3.review.guard": guard.method,
                  },
                },
              },
            ]),
          );
        if (args[0] === "version") return cli("29.4.3");
        if (args[0] === "volume") {
          if (args[1] === "create") volumes.add(args.at(-1)!);
          if (args[1] === "rm") for (const volume of args.slice(2)) volumes.delete(volume);
          return cli();
        }
        if (args[0] === "create") {
          const name = args[args.indexOf("--name") + 1]!;
          const record = {
            id: hash(name),
            name,
            image: args[args.indexOf("node") - 1]!,
            phase: args.at(-1)!,
            outputVolume: args.find((argument) => argument.endsWith("target=/output"))!,
            release: yield* Deferred.make<void>(),
          };
          records.push(record);
          live.add(record.id);
          maximum = Math.max(maximum, live.size);
          return cli(record.id);
        }
        if (args[0] === "inspect")
          return cli(args[2] === "{{.State.Running}}" ? String(running.has(args[3]!)) : "0");
        if (args[0] === "kill") running.delete(args[1]!);
        if (args[0] === "rm") live.delete(args.at(-1)!);
        if (args[0] === "start") {
          const record = records.find((item) => item.id === args[2])!;
          running.add(record.id);
          yield* Queue.offer(started, record);
          yield* Deferred.await(record.release).pipe(
            Effect.ensuring(Effect.sync(() => running.delete(record.id))),
          );
          return cli();
        }
        if (args[0] === "cp" && input) {
          const archive = Buffer.from(input);
          for (let offset = 0; offset + 512 <= archive.length;) {
            const name = archive
              .subarray(offset, offset + 100)
              .toString()
              .split("\0")[0];
            const size = Number.parseInt(
              archive
                .subarray(offset + 124, offset + 136)
                .toString()
                .replace(/\0/g, ""),
              8,
            );
            if (!name || !Number.isSafeInteger(size)) break;
            if (name === ".review-input.json") {
              const record = records.find((item) => item.id === args.at(-1)!.split(":")[0])!;
              controls.set(
                record.outputVolume,
                decodeControl(
                  JSON.parse(archive.subarray(offset + 512, offset + 512 + size).toString()),
                ),
              );
            }
            offset += 512 + Math.ceil(size / 512) * 512;
          }
        }
        if (args[0] === "cp" && !input) {
          const record = records.find((item) => item.id === args[1]!.split(":")[0])!;
          const tools = {
            nodeVersion: "v24.13.1",
            npmVersion: "11.8.0",
            pnpmVersion: "11.10.0",
            vitestVersion: record.phase === "check" ? "4.0.18" : null,
            metadataGuard: guard,
          };
          const rawResult =
            record.phase === "preparation"
              ? JSON.stringify({ verified: true, limit: null, setupError: null })
              : JSON.stringify({
                  numTotalTests: 1,
                  numPassedTests: 1,
                  numFailedTests: 0,
                  numPendingTests: 0,
                  numTodoTests: 0,
                  testResults: [
                    {
                      name: "/job/check.test.ts",
                      status: "passed",
                      message: "",
                      assertionResults: [
                        {
                          title: "works",
                          fullName: "works",
                          ancestorTitles: [],
                          status: "passed",
                          failureMessages: [],
                          duration: 2,
                        },
                      ],
                    },
                  ],
                  managedSetupErrors: [],
                  managedReporterComplete: { version: 1, vitestVersion: "4.0.18", completed: true },
                });
          if (args[1]!.endsWith("environment.json")) return copiedFile(JSON.stringify(tools));
          if (args[1]!.endsWith("completion.json")) {
            const control = controls.get(record.outputVolume)!;
            return copiedFile(
              JSON.stringify({
                version: 1,
                phase: record.phase,
                guard,
                snapshotDigest: hash(Result.canonicalJson(control.manifest)),
                overlayDigest: hash(Result.canonicalJson(control.overlays)),
                toolsDigest: hash(Result.canonicalJson(tools)),
                resultDigest: hash(rawResult),
                childExitCode: 0,
                childSignal: null,
                sourceVerified: true,
                reporterComplete: record.phase === "check",
                completed: true,
                limit: null,
                setupError: null,
              }),
            );
          }
          return copiedFile(rawResult);
        }
        return cli();
      }),
  });
  return { commands, started, records, controls, live, volumes, maximum: () => maximum };
});

it.live(
  "actual_configured_factory_preserves_two_identities_and_shares_capacity_across_jobs_and_phases",
  () =>
    Effect.gen(function* () {
      const docker = yield* configuredDockerBoundary();
      const fixture = yield* applicationFixture({
        workerFiles: true,
        dockerCommands: docker.commands,
      });
      const capacity = yield* fixture.run(Containers.ExecutionCapacity);
      const resolver = yield* fixture.run(Resolver.ReviewRunnerResolver);
      const thirdAttempt = yield* Deferred.make<void>();
      const acquire = capacity.acquireContainer.bind(capacity);
      let attempts = 0;
      const observeCapacity = vi.spyOn(capacity, "acquireContainer").mockImplementation(() =>
        Effect.gen(function* () {
          if (++attempts === 3) yield* Deferred.succeed(thirdAttempt, undefined);
          return yield* acquire();
        }),
      );
      const fibers: Fiber.Fiber<C.CheckObservation, C.ReviewError>[] = [];
      try {
        const connection = yield* fixture.asOwner(
          fixture.settings.saveConnection({
            kind: "openai-responses",
            label: "configured synthetic",
            endpoint: "https://api.example.invalid/v1/responses",
          }),
        );
        const first = {
          runtime: {
            imageId: `sha256:${"a".repeat(64)}`,
            dockerPath: "/synthetic/docker-a",
            dockerHost: "unix:///synthetic-a.sock",
          },
          preparation: {
            registry: "https://registry-a.example.invalid/",
            commands: [["node", "--version"]],
          },
          scripts: false as const,
        };
        const second = {
          runtime: {
            imageId: `sha256:${"b".repeat(64)}`,
            dockerPath: "/synthetic/docker-b",
            dockerHost: "unix:///synthetic-b.sock",
          },
          preparation: {
            registry: "https://registry-b.example.invalid/",
            commands: [["npm", "--version"]],
          },
          scripts: false as const,
        };
        const configurations = [first, second];
        const executionIds = yield* Effect.forEach(configurations, (configuration) =>
          fixture.asOwner(fixture.settings.saveExecution(configuration)),
        );
        const assigned = {
          connectionId: connection.id,
          model: "owner-selected",
          options: {},
          fallback: null,
        };
        const profiles = yield* Effect.forEach(executionIds, (executionId, index) =>
          fixture.asOwner(
            fixture.settings.saveProfile({
              securityMethod: "current",
              id: C.ProfileId.make(`configured-${index}`),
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
          ),
        );
        const jobs: C.ReviewJob[] = [];
        const requests: C.CheckRequest[] = [];
        for (const [index, profileIndex] of [0, 1, 0].entries()) {
          const producing = profiles[profileIndex]!;
          const snapshot = decodeFixtureSourceSnapshot({
            id: `configured-snapshot-${index}`,
            repositoryId: input.repositoryId,
            baseCommit: fixture.commit,
            headCommit: fixture.commit,
            root: fixture.root,
            files: ["app.ts", "package.json", "package-lock.json"].map((path) => ({
              path,
              kind: "file",
              mode: 0o100644,
              digest: NodeCrypto.createHash("sha256")
                .update(NodeFS.readFileSync(NodePath.join(fixture.root, path)))
                .digest("hex"),
            })),
            requirementsDigest: hash("[]"),
            configDigest: "synthetic-configured-graph",
          });
          yield* fixture.run(fixture.reviews.putSnapshot(snapshot));
          const job = decodeCreatedJob({
            id: `configured-job-${index}`,
            state: "queued",
            input: {
              ...input,
              profileId: producing.id,
              input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
            },
            profile: producing,
            snapshotId: snapshot.id,
            baseSnapshotId: snapshot.id,
            cancellationReason: null,
          });
          yield* fixture.run(
            fixture.reviews.accept(
              job,
              fixture.principal.sessionId,
              `configured-key-${index}`,
              `configured-digest-${index}`,
            ),
          );
          const task = decodeFixtureRoleTask({
            id: `configured-task-${index}`,
            reviewId: job.id,
            role: "investigation",
            snapshotId: snapshot.id,
            route: job.profile.routes.investigation,
            remaining: limits,
            contextArtifactIds: [],
          });
          yield* fixture.run(fixture.reviews.putTask(task));
          const request = decodeFixtureCheckRequest({
            taskId: task.id,
            snapshotId: snapshot.id,
            checkId: NodeCrypto.randomUUID(),
            sourceArtifactId: `configured-source-${index}`,
            variantArtifactId: null,
            assertionRequirementIds: [],
            profile: "vitest",
            targetId: null,
          });
          const content = {
            path: "check.test.ts",
            text: "import {test,expect} from 'vitest'; test('works',()=>expect(1).toBe(1));",
          };
          yield* fixture.run(
            fixture.reviews.putArtifact({
              id: request.sourceArtifactId,
              reviewId: job.id,
              snapshotId: snapshot.id,
              kind: "check-source",
              content,
              digest: hash(JSON.stringify(content)),
            }),
          );
          yield* fixture.run(
            fixture.reviews.putArtifact({
              id: C.ArtifactId.make(`check-request-${request.checkId}`),
              reviewId: job.id,
              snapshotId: snapshot.id,
              kind: "check-request",
              content: request,
              digest: hash(JSON.stringify(request)),
            }),
          );
          jobs.push(job);
          requests.push(request);
        }
        const selected = yield* Effect.forEach(jobs, (job) =>
          fixture.run(resolver.select(job, null)),
        );
        expect(selected.map((selection) => selection.identity)).toEqual([
          executionIds[0],
          executionIds[1],
          executionIds[0],
        ]);
        expect(selected[0]!.worker).toBe(selected[2]!.worker);
        expect(selected[0]!.worker).not.toBe(selected[1]!.worker);
        expect(Object.isFrozen(selected[0]!.worker)).toBe(true);
        yield* fixture.asOwner(
          fixture.settings.saveProfile({
            securityMethod: "current",
            id: profiles[0]!.id,
            expectedVersion: 1,
            executionId: executionIds[1]!,
            routes: profiles[0]!.routes,
            limits,
          }),
        );
        expect(yield* fixture.run(resolver.select(jobs[0]!, null))).toBe(selected[0]);
        for (const [index, configuration] of configurations.entries())
          expect(
            (yield* fixture.run(fixture.configuration.getExecution(executionIds[index]!)))!.value,
          ).toEqual({ id: executionIds[index], ...configuration });

        const launch = (index: number) =>
          fixture
            .run(
              selected[index]!.worker.run(requests[index]!, limits, new AbortController().signal),
            )
            .pipe(Effect.forkChild);
        fibers.push(yield* launch(0));
        const preparationA = yield* Queue.take(docker.started);
        fibers.push(yield* launch(1));
        const preparationB = yield* Queue.take(docker.started);
        expect([preparationA.phase, preparationB.phase]).toEqual(["preparation", "preparation"]);
        expect([preparationA.image, preparationB.image]).toEqual([
          first.runtime.imageId,
          second.runtime.imageId,
        ]);
        for (const record of [preparationA, preparationB])
          expect(yield* capacity.ownsContainer(record.id)).toBe(true);
        fibers.push(yield* launch(2));
        // A concurrent identical check waits in the actual same-job permit, then uses the retained result.
        fibers.push(yield* launch(0));
        yield* Deferred.await(thirdAttempt);
        expect(docker.records).toHaveLength(2);
        expect(docker.live.size).toBe(2);
        yield* Deferred.succeed(preparationA.release, undefined);
        let held = [preparationB, yield* Queue.take(docker.started)];
        let phaseCount = 3;
        let overlappingPreparationAndCheck = false;
        // A released permit may go to either an awaiting job or this job's next phase.
        // Release held preparation first; observe each real start without assuming FIFO scheduling.
        while (phaseCount <= 6) {
          expect(docker.live.size).toBe(2);
          for (const record of held) {
            expect(docker.live.has(record.id)).toBe(true);
            expect(yield* capacity.ownsContainer(record.id)).toBe(true);
          }
          if (
            held.some((record) => record.phase === "preparation") &&
            held.some((record) => record.phase === "check")
          )
            overlappingPreparationAndCheck = true;
          if (phaseCount === 6) break;
          const released = held.find((record) => record.phase === "preparation") ?? held[0]!;
          yield* Deferred.succeed(released.release, undefined);
          held = [
            ...held.filter((record) => record !== released),
            yield* Queue.take(docker.started),
          ];
          phaseCount++;
        }
        expect(overlappingPreparationAndCheck).toBe(true);
        for (const record of held) yield* Deferred.succeed(record.release, undefined);
        const observations = yield* Fiber.joinAll(fibers);
        expect(observations.every((observation) => observation.outcome === "completed")).toBe(true);
        expect(observations[0]).toEqual(observations[3]);
        expect(attempts).toBe(6);
        expect(docker.records).toHaveLength(6);
        expect(docker.records.filter((record) => record.phase === "preparation")).toHaveLength(3);
        expect(docker.records.filter((record) => record.phase === "check")).toHaveLength(3);
        expect(
          docker.records.filter((record) => record.image === first.runtime.imageId),
        ).toHaveLength(4);
        expect(
          docker.records.filter((record) => record.image === second.runtime.imageId),
        ).toHaveLength(2);
        expect(docker.maximum()).toBe(2);
        expect(docker.live.size).toBe(0);
        expect(docker.volumes.size).toBe(0);
        for (const record of docker.records)
          expect(yield* capacity.ownsContainer(record.id)).toBe(false);
        for (const record of docker.records.filter((item) => item.phase === "preparation")) {
          const expected = record.image === first.runtime.imageId ? first : second;
          expect(docker.controls.get(record.outputVolume)!.plan).toEqual({
            manager: "npm",
            ...expected.preparation,
          });
        }
        expect(fixture.counts().nativeCalls).toBe(0);
        expect(fixture.counts().requests).toBe(0);
        expect(fixture.counts().credentialAcquisitions).toBe(0);
      } finally {
        for (const record of docker.records) yield* Deferred.succeed(record.release, undefined);
        yield* Fiber.interruptAll(fibers);
        observeCapacity.mockRestore();
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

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
          preparationCalls: 0,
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
          preparationCalls: 0,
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
            securityMethod: "current",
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
              "/api/v1/reviews",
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
          preparationCalls: 0,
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
            securityMethod: "current",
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
              "/api/v1/reviews",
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
        const job = decodeCreatedJob(yield* Effect.promise(() => created.json()));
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
            get(`/api/v1/reviews/${job.id}/export?format=json`, fixture.issued.token),
            fixture.context,
          ),
        );
        expect(reportResponse.status).toBe(200);
        const report = decodeReviewExport(yield* Effect.promise(() => reportResponse.json()));
        expect(report.content).toContain("Empty input returns null");
        expect(report.content).toContain("observed-direct-model");
        const capabilities = JSON.parse(report.content).capabilityAttempts;
        const attempts = yield* fixture.run(fixture.reviews.listAttempts(job.id));
        expect(capabilities).toHaveLength(attempts.length);
        for (const attempt of capabilities)
          expect(attempt).toMatchObject({
            recordedAt: expect.any(String),
            inspection: { status: "unverified", checkedAt: null, recordIds: [] },
          });
        const beforeExport = fixture.counts();
        const markdownResponse = yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/v1/reviews/${job.id}/export?format=markdown`, fixture.issued.token),
            fixture.context,
          ),
        );
        expect(markdownResponse.status).toBe(200);
        const markdown = decodeReviewExport(yield* Effect.promise(() => markdownResponse.json()));
        expect(markdown.content).toContain("## Attempt capability history");
        expect(fixture.counts()).toEqual(beforeExport);
        expect(fixture.counts().nativeCalls).toBe(0);
        expect(fixture.counts().dockerCalls).toBe(0);
        expect(fixture.counts().requests).toBeGreaterThan(0);
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

const decodeNativeStatus = Schema.decodeUnknownSync(C.PublicReviewSettings);
const decodeHttpNativeProgress = Schema.decodeUnknownSync(Store.NativeProgress);
const decodeNativeIssuedToken = Schema.decodeUnknownSync(C.IssuedReviewToken);
const decodeReviewExport = Schema.decodeUnknownSync(C.ReviewExport);
const decodePublicConnection = Schema.decodeUnknownSync(C.PublicReviewConnection);
const decodeCreatedJob = Schema.decodeUnknownSync(C.ReviewJob);
const messagesMetadataCases = [
  {
    name: "ordinary identifiers",
    model: "reported-http-messages",
    id: "msg_01Synthetic",
    privateCanary: null,
    rejectedId: false,
  },
  {
    name: "endpoint in reported model",
    model: "https://api.example.invalid/v1/messages",
    id: "msg_01Synthetic",
    privateCanary: "https://api.example.invalid/v1/messages",
    rejectedId: false,
  },
  {
    name: "host path in reported model",
    model: "/private/messages-metadata-path-canary",
    id: "msg_01Synthetic",
    privateCanary: "/private/messages-metadata-path-canary",
    rejectedId: false,
  },
  {
    name: "endpoint in reported id",
    model: "reported-http-messages",
    id: "https://api.example.invalid/v1/messages",
    privateCanary: "https://api.example.invalid/v1/messages",
    rejectedId: true,
  },
  {
    name: "host path in reported id",
    model: "reported-http-messages",
    id: "/private/messages-metadata-path-canary",
    privateCanary: "/private/messages-metadata-path-canary",
    rejectedId: true,
  },
];
it.live.each(messagesMetadataCases)(
  "owner HTTP saves Messages with $name and keeps stored/public metadata private",
  ({ model, id, privateCanary, rejectedId }) =>
    Effect.gen(function* () {
      const requests: Array<{ endpoint: string; key: string; body: C.JsonObject }> = [];
      const fixture = yield* applicationFixture({
        messagesHttp: {
          post: (request) =>
            Effect.sync(() => {
              requests.push(structuredClone(request));
              const history = request.body.messages as C.JsonObject[];
              const assigned = JSON.parse(String(history[0]!.content)) as {
                role: C.ReviewRole;
                snapshot: { files: ReadonlyArray<{ path: string }> };
              };
              const output =
                assigned.role === "discovery"
                  ? {
                      role: "discovery",
                      candidates: [],
                      reviewedPaths: assigned.snapshot.files.map((file) => file.path),
                      unreviewedPaths: [],
                    }
                  : {
                      role: "reporting",
                      narrative: "Synthetic protocol result only.",
                      findingIds: [],
                      observationIds: [],
                    };
              const events = [
                {
                  type: "message_start",
                  message: {
                    id,
                    type: "message",
                    role: "assistant",
                    model,
                    content: [],
                    usage: { input_tokens: 3 },
                  },
                },
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "text", text: "" },
                },
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "text_delta", text: JSON.stringify(output) },
                },
                { type: "content_block_stop", index: 0 },
                {
                  type: "message_delta",
                  delta: { stop_reason: "end_turn", stop_sequence: null },
                  usage: { output_tokens: 2 },
                },
                { type: "message_stop" },
              ];
              return Stream.fromIterable(
                events.map((event) =>
                  Buffer.from(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`),
                ),
              );
            }),
        },
      });
      try {
        const send = (path: string, body: unknown) =>
          Effect.promise(() =>
            fixture.routes.handler(post(path, body, fixture.issued.token), fixture.context),
          );
        const auth = yield* fixture.run(Auth.EnvironmentAuth);
        const restricted = yield* fixture.run(
          auth.issueSession({ subject: "review-only", scopes: ["review:write"] }),
        );
        const denied = yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews/settings/connections",
              {
                connection: {
                  kind: "anthropic-messages",
                  label: "Denied",
                  endpoint: "https://api.example.invalid/v1/messages",
                },
                secret: "denied-secret-canary",
              },
              restricted.token,
            ),
            fixture.context,
          ),
        );
        expect(denied.status).toBe(403);
        expect(yield* fixture.run(fixture.configuration.listConnections())).toHaveLength(0);
        expect(requests).toHaveLength(0);
        const saved = yield* send("/api/reviews/settings/connections", {
          connection: {
            kind: "anthropic-messages",
            label: "Messages owner",
            endpoint: "https://api.example.invalid/v1/messages",
          },
          secret: "synthetic-provider-secret",
        });
        expect(saved.status).toBe(200);
        const connection = decodePublicConnection(yield* Effect.promise(() => saved.json()));
        expect(connection.kind).toBe("anthropic-messages");
        expect(connection.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
        expect(JSON.stringify(connection)).not.toMatch(
          /synthetic-provider-secret|endpoint|api.example/,
        );
        const repository = yield* fixture.asOwner(
          fixture.settings.registerRepository({
            projectId: C.ProjectId.make("project"),
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        );
        yield* fixture.asOwner(fixture.settings.activateSources());
        yield* fixture.run(
          fixture.configuration.replaceGrants(fixture.principal.sessionId, [
            { repositoryId: repository.id, operations: ["create", "read", "evidence"] },
          ]),
        );
        const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
        const assigned = {
          connectionId: connection.id,
          model: "exact-http-owner-model",
          options: {},
          fallback: null,
        };
        const profile = yield* send("/api/reviews/settings/profiles", {
          id: "profile",
          expectedVersion: 0,
          executionId,
          routes: {
            discovery: assigned,
            investigation: assigned,
            challenge: assigned,
            reporting: assigned,
          },
          limits,
        });
        expect(profile.status).toBe(200);
        const created = yield* send("/api/v1/reviews", {
          input: {
            ...input,
            repositoryId: repository.id,
            input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
          },
          idempotencyKey: "messages-http",
        });
        expect(created.status).toBe(200);
        const job = decodeCreatedJob(yield* Effect.promise(() => created.json()));
        yield* fixture.run(fixture.engine.drain());
        const completed = yield* fixture.run(fixture.reviews.get(job.id));
        const events = yield* fixture.run(fixture.reviews.events(job.id));
        const replay = yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/v1/reviews/${job.id}/events/replay?afterSequence=0`, fixture.issued.token),
            fixture.context,
          ),
        );
        expect(replay.status).toBe(200);
        const publicEvents = yield* Effect.promise(() => replay.text());
        if (privateCanary !== null)
          expect({
            stored: JSON.stringify(events).includes(privateCanary),
            public: publicEvents.includes(privateCanary),
          }).toEqual({ stored: false, public: false });
        expect(completed?.state).toBe(rejectedId ? "partial" : "completed");
        expect(requests).toHaveLength(rejectedId ? 1 : 2);
        expect(
          requests.every(
            (request) =>
              request.endpoint === "https://api.example.invalid/v1/messages" &&
              request.key === "synthetic-provider-secret" &&
              request.body.model === "exact-http-owner-model",
          ),
        ).toBe(true);
        expect(JSON.stringify(requests.map((request) => request.body))).not.toContain(
          "synthetic-provider-secret",
        );
        expect(fixture.counts().nativeCalls).toBe(0);
        expect(
          events
            .filter((event) => event.type === "model.request-reserved")
            .map((event) => event.payload.kind),
        ).toEqual(Array.from({ length: rejectedId ? 1 : 2 }, () => "messages-request"));
        expect(JSON.stringify(events)).not.toMatch(/synthetic-provider-secret|api.example/);
        const attempts = yield* fixture.run(fixture.reviews.listAttempts(job.id));
        expect(attempts).toHaveLength(rejectedId ? 1 : 2);
        expect(
          attempts.every((attempt) =>
            rejectedId
              ? attempt.state === "failed" && attempt.remoteStop === "unknown"
              : attempt.state === "completed" && attempt.remoteStop === "confirmed",
          ),
        ).toBe(true);
        const produced = events.filter((event) => event.type === "task.completed");
        expect(produced).toHaveLength(rejectedId ? 0 : 2);
        expect(
          produced.every(
            (event) =>
              event.payload.actualConnectionId === connection.id &&
              event.payload.actualModel === (privateCanary === null ? model : "unknown"),
          ),
        ).toBe(true);
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

const chatMetadataCases: ReadonlyArray<{
  name: string;
  model: string;
  id: string;
  privateCanary: string | null;
  rejectedId: boolean;
  reflection?: "search" | "artifact";
}> = [
  {
    name: "ordinary identifiers and a registered tool",
    model: "reported-http-chat",
    id: "chat_safe",
    privateCanary: null,
    rejectedId: false,
  },
  {
    name: "endpoint in reported model",
    model: "https://api.example.invalid/v1/chat/completions",
    id: "chat_safe",
    privateCanary: "https://api.example.invalid/v1/chat/completions",
    rejectedId: false,
  },
  {
    name: "host path in reported model",
    model: "/private/chat-metadata-canary",
    id: "chat_safe",
    privateCanary: "/private/chat-metadata-canary",
    rejectedId: false,
  },
  {
    name: "relative host path in reported model",
    model: "private/chat-metadata-canary",
    id: "chat_safe",
    privateCanary: "private/chat-metadata-canary",
    rejectedId: false,
  },
  {
    name: "selected key in reported model",
    model: "synthetic-provider-secret",
    id: "chat_safe",
    privateCanary: "synthetic-provider-secret",
    rejectedId: false,
  },
  {
    name: "control character in reported model",
    model: "private\u0001model",
    id: "chat_safe",
    privateCanary: "private\u0001model",
    rejectedId: false,
  },
  {
    name: "overlong reported model",
    model: "x".repeat(257),
    id: "chat_safe",
    privateCanary: "x".repeat(257),
    rejectedId: false,
  },
  {
    name: "endpoint in completion id",
    model: "reported-http-chat",
    id: "https://api.example.invalid/v1/chat/completions",
    privateCanary: "https://api.example.invalid/v1/chat/completions",
    rejectedId: true,
  },
  {
    name: "host path in completion id",
    model: "reported-http-chat",
    id: "/private/chat-metadata-canary",
    privateCanary: "/private/chat-metadata-canary",
    rejectedId: true,
  },
  {
    name: "reflected selected key in search query",
    model: "reported-http-chat",
    id: "chat_safe",
    privateCanary: "synthetic-provider-secret",
    rejectedId: false,
    reflection: "search",
  },
  {
    name: "reflected selected key in final artifact",
    model: "reported-http-chat",
    id: "chat_safe",
    privateCanary: "synthetic-provider-secret",
    rejectedId: false,
    reflection: "artifact",
  },
];
it.live.each(chatMetadataCases)(
  "owner HTTP saves Chat with $name and keeps stored/public metadata private",
  ({ model, id, privateCanary, rejectedId, reflection }) =>
    Effect.gen(function* () {
      const requests: Array<{ endpoint: string; key: string; body: C.JsonObject }> = [];
      const fixture = yield* applicationFixture({
        chatHttp: {
          post: (request) =>
            Effect.sync(() => {
              requests.push(structuredClone(request));
              const history = request.body.messages as C.JsonObject[];
              const assigned = JSON.parse(String(history[1]!.content)) as {
                role: C.ReviewRole;
                snapshot: { files: ReadonlyArray<{ path: string }> };
              };
              const output =
                assigned.role === "discovery"
                  ? {
                      role: "discovery",
                      candidates: [],
                      reviewedPaths: assigned.snapshot.files.map((file) => file.path),
                      unreviewedPaths: [],
                    }
                  : {
                      role: "reporting",
                      narrative: "Synthetic protocol result only.",
                      findingIds: [],
                      observationIds: [],
                    };
              const toolTurn =
                assigned.role === "discovery" &&
                !history.some((message) => message.role === "tool");
              const reflected = reflection === "search" ? "synthetic-provider-secret" : "ordinary";
              const delta = toolTurn
                ? {
                    role: "assistant",
                    ...(privateCanary === null ? { content: "Source 🦊 is inert" } : {}),
                    tool_calls: [
                      {
                        index: 0,
                        id: `call_${requests.length}`,
                        type: "function",
                        function: {
                          name: reflection === "search" ? "snapshot_search" : "snapshot_read",
                          arguments: JSON.stringify(
                            reflection === "search"
                              ? { snapshot: "task", query: reflected }
                              : { snapshot: "task", path: "app.ts" },
                          ).replaceAll("s", "\\u0073"),
                        },
                      },
                    ],
                  }
                : {
                    role: "assistant",
                    content: JSON.stringify(
                      assigned.role === "reporting" && reflection === "artifact"
                        ? { ...output, narrative: "synthetic-provider-secret" }
                        : output,
                    ).replaceAll("s", "\\u0073"),
                  };
              const event = {
                id: `${id}_${requests.length}`,
                object: "chat.completion.chunk",
                model,
                choices: [{ index: 0, delta, finish_reason: toolTurn ? "tool_calls" : "stop" }],
                usage: { prompt_tokens: 3, completion_tokens: 2, private: "ignored" },
              };
              return Stream.fromIterable([
                Buffer.from(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`),
              ]);
            }),
        },
      });
      try {
        const send = (path: string, body: unknown) =>
          Effect.promise(() =>
            fixture.routes.handler(post(path, body, fixture.issued.token), fixture.context),
          );
        const auth = yield* fixture.run(Auth.EnvironmentAuth);
        const restricted = yield* fixture.run(
          auth.issueSession({ subject: "review-only", scopes: ["review:write"] }),
        );
        const denied = yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews/settings/connections",
              {
                connection: {
                  kind: "chat-completions",
                  dialect: "openai-strict",
                  label: "Denied",
                  endpoint: "https://api.example.invalid/v1/chat/completions",
                },
                secret: "denied-secret-canary",
              },
              restricted.token,
            ),
            fixture.context,
          ),
        );
        expect(denied.status).toBe(403);
        expect(yield* fixture.run(fixture.configuration.listConnections())).toHaveLength(0);
        expect(requests).toHaveLength(0);
        const saved = yield* send("/api/reviews/settings/connections", {
          connection: {
            kind: "chat-completions",
            dialect: "openai-strict",
            label: "Chat owner",
            endpoint: "https://api.example.invalid/v1/chat/completions",
          },
          secret: "synthetic-provider-secret",
        });
        expect(saved.status).toBe(200);
        const connection = decodePublicConnection(yield* Effect.promise(() => saved.json()));
        expect(connection.kind).toBe("chat-completions");
        expect(connection.dialect).toBe("openai-strict");
        expect(
          (yield* fixture.run(fixture.configuration.getConnection(connection.id)))?.value,
        ).toMatchObject({
          kind: "chat-completions",
          dialect: "openai-strict",
          endpoint: "https://api.example.invalid/v1/chat/completions",
        });
        expect(connection.availability.code).toBe("CREDENTIAL_NOT_CHECKED");
        expect(JSON.stringify(connection)).not.toMatch(
          /synthetic-provider-secret|endpoint|api.example/,
        );
        const repository = yield* fixture.asOwner(
          fixture.settings.registerRepository({
            projectId: C.ProjectId.make("project"),
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        );
        yield* fixture.asOwner(fixture.settings.activateSources());
        yield* fixture.run(
          fixture.configuration.replaceGrants(fixture.principal.sessionId, [
            { repositoryId: repository.id, operations: ["create", "read", "evidence"] },
          ]),
        );
        const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
        const assigned = {
          connectionId: connection.id,
          model: "exact-http-owner-model",
          options: {},
          fallback: null,
        };
        const profile = yield* send("/api/reviews/settings/profiles", {
          id: "profile",
          expectedVersion: 0,
          executionId,
          routes: {
            discovery: assigned,
            investigation: assigned,
            challenge: assigned,
            reporting: assigned,
          },
          limits,
        });
        expect(profile.status).toBe(200);
        const created = yield* send("/api/v1/reviews", {
          input: {
            ...input,
            repositoryId: repository.id,
            input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
          },
          idempotencyKey: "chat-http",
        });
        expect(created.status).toBe(200);
        const job = decodeCreatedJob(yield* Effect.promise(() => created.json()));
        yield* fixture.run(fixture.engine.drain());
        const completed = yield* fixture.run(fixture.reviews.get(job.id));
        const events = yield* fixture.run(fixture.reviews.events(job.id));
        const replay = yield* Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/v1/reviews/${job.id}/events/replay?afterSequence=0`, fixture.issued.token),
            fixture.context,
          ),
        );
        expect(replay.status).toBe(200);
        const publicEvents = yield* Effect.promise(() => replay.text());
        if (privateCanary !== null)
          expect({
            stored: JSON.stringify(events).includes(privateCanary),
            public: publicEvents.includes(privateCanary),
          }).toEqual({ stored: false, public: false });
        expect(completed?.state).toBe(
          rejectedId || reflection !== undefined ? "partial" : "completed",
        );
        expect(requests).toHaveLength(rejectedId || reflection === "search" ? 1 : 3);
        if (privateCanary === null)
          expect((requests[1]!.body.messages as C.JsonObject[])[2]).toMatchObject({
            role: "assistant",
            content: "Source 🦊 is inert",
          });
        expect(
          requests.every(
            (request) =>
              request.endpoint === "https://api.example.invalid/v1/chat/completions" &&
              request.key === "synthetic-provider-secret" &&
              request.body.model === "exact-http-owner-model",
          ),
        ).toBe(true);
        expect(JSON.stringify(requests.map((request) => request.body))).not.toContain(
          "synthetic-provider-secret",
        );
        expect(fixture.counts().nativeCalls).toBe(0);
        expect(
          events
            .filter((event) => event.type === "model.request-reserved")
            .map((event) => event.payload.kind),
        ).toEqual(
          Array.from(
            { length: rejectedId || reflection === "search" ? 1 : 3 },
            () => "chat-completions-request",
          ),
        );
        expect(JSON.stringify(events)).not.toMatch(/synthetic-provider-secret|api.example/);
        const attempts = yield* fixture.run(fixture.reviews.listAttempts(job.id));
        expect(attempts).toHaveLength(rejectedId || reflection === "search" ? 1 : 2);
        expect(
          attempts.every(
            (attempt) =>
              attempt.remoteStop === (attempt.state === "completed" ? "confirmed" : "unknown"),
          ),
        ).toBe(true);
        expect(JSON.stringify([events, publicEvents, attempts])).not.toContain(
          "synthetic-provider-secret",
        );
        if (reflection !== undefined) {
          const artifacts = yield* fixture.run(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              return yield* sql<{ body: string }>`SELECT body FROM review_artifacts`;
            }),
          );
          expect(JSON.stringify(artifacts)).not.toContain("synthetic-provider-secret");
          expect(events.filter((event) => event.type === "task.source-granted")).toHaveLength(
            reflection === "search" ? 0 : 1,
          );
        }
        const produced = events.filter((event) => event.type === "task.completed");
        expect(produced).toHaveLength(
          rejectedId || reflection === "search" ? 0 : reflection === "artifact" ? 1 : 2,
        );
        expect(
          produced.every(
            (event) =>
              event.payload.actualConnectionId === connection.id &&
              event.payload.actualModel ===
                (reflection !== undefined || privateCanary === null ? model : "unknown"),
          ),
        ).toBe(true);
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it.live.each([
  {
    dialect: "openai-strict" as const,
    endpoint: "https://api.example.invalid/v1/chat/completions",
  },
  {
    dialect: "deepseek-nonthinking-json-v1" as const,
    endpoint: "https://api.deepseek.com/beta/chat/completions" as const,
  },
])(
  "actual engine $dialect Chat preflight fallback and Responses followups share the durable automatic budget",
  ({ dialect, endpoint }) =>
    Effect.gen(function* () {
      let unavailable: C.ConnectionId | undefined;
      let chatPosts = 0;
      const fixture = yield* applicationFixture({
        credentialResolve: (id) =>
          id === unavailable
            ? Effect.fail(
                Runner.error("CREDENTIAL_UNAVAILABLE", "The selected credential is unavailable."),
              )
            : Effect.succeed("synthetic-provider-secret"),
        chatHttp: {
          post: () => {
            chatPosts++;
            return Effect.die("Unkeyed Chat must not dispatch");
          },
        },
      });
      try {
        const repository = yield* fixture.asOwner(
          fixture.settings.registerRepository({
            projectId: C.ProjectId.make("project"),
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        );
        yield* fixture.asOwner(fixture.settings.activateSources());
        const chat = yield* fixture.asOwner(
          fixture.settings.saveConnection(
            dialect === "deepseek-nonthinking-json-v1"
              ? {
                  kind: "chat-completions",
                  dialect,
                  label: "Chat unavailable",
                  endpoint: "https://api.deepseek.com/beta/chat/completions",
                }
              : { kind: "chat-completions", dialect, label: "Chat unavailable", endpoint },
          ),
        );
        const fallback = yield* fixture.asOwner(
          fixture.settings.saveConnection({
            kind: "openai-responses",
            label: "Fallback",
            endpoint: "https://api.example.invalid/v1/responses",
          }),
        );
        unavailable = chat.id;
        const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
        const direct = {
          connectionId: fallback.id,
          model: "exact-responses-fallback",
          options: {},
          fallback: null,
        };
        yield* fixture.asOwner(
          fixture.settings.saveProfile({
            securityMethod: "current",
            id: C.ProfileId.make("profile"),
            expectedVersion: 0,
            executionId,
            routes: {
              discovery: {
                connectionId: chat.id,
                model: "exact-unkeyed-chat",
                options: {},
                fallback: { connectionId: fallback.id, model: direct.model, options: {} },
              },
              investigation: direct,
              challenge: direct,
              reporting: direct,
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
              "/api/v1/reviews",
              {
                input: {
                  ...input,
                  mode: "automatic",
                  repositoryId: repository.id,
                  input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
                },
                idempotencyKey: "chat-preflight-fallback",
              },
              fixture.issued.token,
            ),
            fixture.context,
          ),
        );
        expect(created.status).toBe(200);
        const job = decodeCreatedJob(yield* Effect.promise(() => created.json()));
        yield* fixture.run(fixture.engine.drain());
        const events = yield* fixture.run(fixture.reviews.events(job.id));
        expect(chatPosts).toBe(0);
        expect(fixture.counts().requests).toBe(6);
        expect(
          events
            .filter((event) => event.type === "model.request-reserved")
            .map((event) => event.payload.kind),
        ).toEqual(Array.from({ length: 6 }, () => "responses-request"));
        expect(
          events.some(
            (event) => event.type === "task.dispatch" && event.payload.purpose === "fallback",
          ),
        ).toBe(true);
        expect(
          events
            .filter((event) => event.type === "task.completed")
            .every((event) => event.payload.actualConnectionId === fallback.id),
        ).toBe(true);
        expect((yield* fixture.run(fixture.reviews.get(job.id)))?.state).toBe("partial");
        expect([fixture.counts().nativeCalls, fixture.counts().dockerCalls]).toEqual([0, 0]);
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it.live(
  "trusted native setup saves through owner HTTP and separates missing binding from credentials and compatibility",
  () =>
    Effect.gen(function* () {
      const fixture = yield* applicationFixture({ nativeSelection: true });
      try {
        const send = (path: string, body: unknown) =>
          Effect.promise(() =>
            fixture.routes.handler(post(path, body, fixture.issued.token), fixture.context),
          );
        const saved = yield* send("/api/reviews/settings/connections", {
          connection: {
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: "claude-work",
            expectedRuntimeVersion: "2.1.295",
            label: "Trusted native",
          },
        });
        expect(saved.status).toBe(200);
        const connection = decodePublicConnection(yield* Effect.promise(() => saved.json()));
        expect(connection.native).toMatchObject({
          contract: "native-trusted-host-v1",
          credential: { mechanism: "native", status: "unknown" },
          compatibility: [],
        });
        const direct = yield* fixture.asOwner(
          fixture.settings.saveConnection({
            kind: "openai-responses",
            label: "Direct",
            endpoint: "https://api.example.invalid/v1/responses",
          }),
        );
        const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
        const trusted = {
          connectionId: connection.id,
          model: "claude-model",
          options: {},
          nativeContract: "native-trusted-host-v1",
          fallback: null,
        };
        const plain = {
          connectionId: direct.id,
          model: "direct-model",
          options: {},
          fallback: null,
        };
        const profile = yield* send("/api/reviews/settings/profiles", {
          id: "mixed",
          expectedVersion: 0,
          executionId,
          limits,
          routes: {
            discovery: trusted,
            investigation: plain,
            challenge: plain,
            reporting: { ...plain, fallback: { ...trusted, fallback: undefined } },
          },
        });
        expect(profile.status).toBe(200);
        fixture.removeNativeSelection();
        const response = yield* Effect.promise(() =>
          fixture.routes.handler(
            get("/api/reviews/settings/status", fixture.issued.token),
            fixture.context,
          ),
        );
        expect(response.status).toBe(200);
        const status = decodeNativeStatus(yield* Effect.promise(() => response.json()));
        expect(status.connections.find((item) => item.id === connection.id)?.native).toMatchObject({
          configuration: { code: "NATIVE_BINDING_UNAVAILABLE" },
          credential: { mechanism: "native", status: "unknown" },
          compatibility: [],
        });
        expect(JSON.stringify(status)).not.toMatch(
          /private-native-executable-canary|private-config-canary|private-continuation-canary/,
        );
        expect(fixture.counts()).toMatchObject({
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
  "trusted native API retains producing facts and privacy across inspect replay status exports (unsafe later model: %s)",
  (unsafe) =>
    Effect.gen(function* () {
      const rejectedErrors: C.ReviewError[] = [];
      const fixture = yield* applicationFixture({
        nativeSelection: true,
        nativeTrusted: (binding, task, _tools, _signal, control) =>
          Effect.gen(function* () {
            let native = yield* Store.initialNativeFacts(binding, task.id, control.attemptId);
            const record = (progress: Store.NativeProgress) =>
              Effect.gen(function* () {
                yield* control.record(progress);
                native = yield* Store.applyNativeProgress(native, progress);
              });
            yield* control.owned.retainUntil(task.id, Effect.void);
            yield* record(
              decodeHttpNativeProgress({
                phase: "prepared",
                descriptorId: "synthetic-http-descriptor",
                compatibilityEvidenceId: "synthetic-http-evidence",
                measuredExecutableDigest: binding.executableDigest,
                checkedAt: "2026-10-17T12:00:00.000Z",
                private: {
                  schemaVersion: 1,
                  configuredExecutable: binding.executable,
                  resolvedExecutable: binding.executable,
                  device: "1",
                  inode: "2",
                  sizeBytes: 40,
                  mtimeMs: 10,
                },
              }),
            );
            yield* record({
              phase: "spawn-attempted",
              reservationSequence: yield* control.reserve(),
            });
            for (const privateCanary of [
              binding.executable,
              "http://127.0.0.1/private-endpoint-canary",
              "private/key-canary",
              "private\\windows-canary",
              "private-token-canary\n",
            ]) {
              const rejected = yield* Effect.result(
                control.record({
                  phase: "initialized",
                  initialization: "accepted",
                  observedRuntimeVersion: "2.1.295",
                  actualModel: privateCanary,
                  cwdMatched: true,
                  inventoryMatched: true,
                  mcpSource: "dynamic",
                } as unknown as Store.NativeProgress),
              );
              expect(rejected._tag).toBe("Failure");
              if (rejected._tag === "Failure") rejectedErrors.push(rejected.failure);
            }
            yield* record(
              decodeHttpNativeProgress({
                phase: "initialized",
                initialization: "accepted",
                observedRuntimeVersion: "2.1.295",
                actualModel: "safe-native-model",
                cwdMatched: true,
                inventoryMatched: true,
                mcpSource: "dynamic",
              }),
            );
            yield* record({
              phase: "terminal",
              terminal: unsafe ? "transport-error" : "normal",
              reportedModelUnsafe: unsafe,
            });
            yield* record({
              phase: "disposed",
              childExited: true,
              endpointClosed: true,
              toolsSettled: true,
              streamsClosed: true,
              disposalDeadlineExceeded: false,
            });
            return {
              artifact: unsafe
                ? null
                : {
                    role: "discovery",
                    candidates: [],
                    reviewedPaths: ["app.ts"],
                    unreviewedPaths: [],
                  },
              actualModel: native.actualModel ?? "unknown",
              usage: { input_tokens: 3, output_tokens: 2 },
              native,
              failure: unsafe
                ? Runner.error(
                    "NATIVE_TRANSPORT",
                    "The native review transport did not complete.",
                    "uncertain",
                  )
                : null,
            };
          }),
      });
      try {
        const send = (path: string, body: unknown, token = fixture.issued.token) =>
          Effect.promise(() => fixture.routes.handler(post(path, body, token), fixture.context));
        const native = yield* fixture.asOwner(
          fixture.settings.saveConnection({
            kind: "claude-native",
            nativeContract: "native-trusted-host-v1",
            providerInstanceId: C.ProviderInstanceId.make("claude-work"),
            expectedRuntimeVersion: C.NativeRuntimeVersion.make("2.1.295"),
            label: "Native",
          }),
        );
        const direct = yield* fixture.asOwner(
          fixture.settings.saveConnection({
            kind: "openai-responses",
            endpoint: "https://api.example.invalid/v1/responses",
            label: "Direct",
          }),
        );
        const repository = yield* fixture.asOwner(
          fixture.settings.registerRepository({
            projectId: C.ProjectId.make("project"),
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        );
        yield* fixture.asOwner(fixture.settings.activateSources());
        const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
        const assigned = {
          connectionId: direct.id,
          model: "owner-model",
          options: {},
          fallback: null,
        };
        yield* fixture.asOwner(
          fixture.settings.saveProfile({
            securityMethod: "current",
            id: C.ProfileId.make("profile"),
            expectedVersion: 0,
            executionId,
            limits,
            routes: {
              discovery: {
                ...assigned,
                connectionId: native.id,
                nativeContract: "native-trusted-host-v1",
              },
              investigation: assigned,
              challenge: assigned,
              reporting: assigned,
            },
          }),
        );
        const issued = yield* send("/api/reviews/tokens", {
          label: "Native API fixture",
          ttlMs: 60000,
          grants: [{ repositoryId: repository.id, operations: ["create", "read", "evidence"] }],
        });
        const token = decodeNativeIssuedToken(yield* Effect.promise(() => issued.json()));
        expect(
          (yield* Effect.promise(() =>
            fixture.routes.handler(
              get("/api/reviews/settings/status", token.token),
              fixture.context,
            ),
          )).status,
        ).toBe(403);
        const submitted = {
          ...input,
          repositoryId: repository.id,
          input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
          nativeContractIntent: "native-trusted-host-v1",
        };
        const missingIntent = { ...submitted };
        delete (missingIntent as Partial<typeof submitted>).nativeContractIntent;
        expect(
          (yield* send(
            "/api/v1/reviews",
            { input: missingIntent, idempotencyKey: "missing-native-intent" },
            token.token,
          )).status,
        ).toBe(400);
        const created = yield* send(
          "/api/v1/reviews",
          { input: submitted, idempotencyKey: "native-api" },
          token.token,
        );
        expect(created.status).toBe(200);
        const job = decodeCreatedJob(yield* Effect.promise(() => created.json()));
        yield* fixture.run(fixture.engine.drain());
        const storedEvents = yield* fixture.run(fixture.reviews.events(job.id));
        const retained = yield* fixture.run(fixture.reviews.listAttempts(job.id));
        expect(retained.find((item) => item.native)?.native?.actualModel).toBe(
          unsafe ? "unknown" : "safe-native-model",
        );
        expect(retained.find((item) => item.native)?.nativePrivate?.resolvedExecutable).toContain(
          "private-native-executable-canary",
        );
        fixture.removeNativeSelection();
        const status = yield* fixture.asOwner(fixture.settings.status());
        expect(status.connections.find((item) => item.id === native.id)?.native).toMatchObject({
          configuration: { code: "NATIVE_BINDING_UNAVAILABLE" },
          credential: { mechanism: "native", status: "unknown" },
          compatibility: [
            {
              connectionId: native.id,
              role: "discovery",
              requestedModel: "owner-model",
              state: unsafe ? "failed" : "compatible-at-last-attempt",
              native: { actualModel: unsafe ? "unknown" : "safe-native-model" },
            },
          ],
        });
        const publicValues: unknown[] = [status, storedEvents, rejectedErrors];
        for (const suffix of [
          "",
          "/events/replay?afterSequence=0",
          "/export?format=json",
          "/export?format=markdown",
        ]) {
          const response = yield* Effect.promise(() =>
            fixture.routes.handler(
              get(`/api/v1/reviews/${job.id}${suffix}`, token.token),
              fixture.context,
            ),
          );
          expect(response.status).toBe(200);
          publicValues.push(yield* Effect.promise(() => response.text()));
        }
        expect(JSON.stringify(publicValues)).not.toMatch(
          /private-native-executable-canary|private-endpoint-canary|private\/key-canary|windows-canary|private-token-canary|nativePrivate|discarded-usage-canary/,
        );
        // Current profile edits cannot replace an old job or its replay body and producing routes.
        yield* fixture.asOwner(
          fixture.settings.saveProfile({
            securityMethod: "current",
            id: C.ProfileId.make("profile"),
            expectedVersion: 1,
            executionId,
            limits,
            routes: {
              discovery: assigned,
              investigation: assigned,
              challenge: assigned,
              reporting: assigned,
            },
          }),
        );
        const replay = yield* send(
          "/api/v1/reviews",
          { input: submitted, idempotencyKey: "native-api" },
          token.token,
        );
        expect(replay.status).toBe(200);
        expect(
          decodeCreatedJob(yield* Effect.promise(() => replay.json())).profile.routes.discovery
            .connectionId,
        ).toBe(native.id);
        expect(fixture.counts().nativeCalls).toBe(0);
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it.live.each([
  {
    name: "DeepSeek",
    dialect: "deepseek-nonthinking-json-v1" as const,
    endpoint: "https://api.deepseek.com/beta/chat/completions" as const,
    model: "exact-deepseek-owner-model",
    routing: undefined,
  },
  {
    name: "OpenRouter",
    dialect: "openrouter-strict-v1" as const,
    endpoint: "https://openrouter.ai/api/v1/chat/completions" as const,
    model: "vendor/owner-model",
    routing: { selection: "only" as const, providerSlug: "Provider/region-1" },
  },
])(
  "$name owner HTTP save profile and resolver keep the explicit dialect and original evidence authority",
  ({ dialect, endpoint, model, routing }) =>
    Effect.gen(function* () {
      const requests: Array<{ endpoint: string; key: string; body: C.JsonObject }> = [];
      const fixture = yield* applicationFixture({
        chatHttp: {
          post: (request) =>
            Effect.sync(() => {
              requests.push(structuredClone(request));
              const history = request.body.messages as C.JsonObject[];
              const assigned = JSON.parse(String(history[1]!.content)) as {
                role: C.ReviewRole;
                snapshot: { files: ReadonlyArray<{ path: string }> };
              };
              const toolTurn =
                assigned.role === "discovery" && !history.some((entry) => entry.role === "tool");
              const output =
                assigned.role === "discovery"
                  ? {
                      role: "discovery",
                      candidates: [],
                      reviewedPaths: assigned.snapshot.files.map((file) => file.path),
                      unreviewedPaths: [],
                    }
                  : {
                      role: "reporting",
                      narrative: "Source review only.",
                      findingIds: [],
                      observationIds: [],
                    };
              const delta = toolTurn
                ? {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: `call_${requests.length}`,
                        type: "function",
                        function: {
                          name: "snapshot_read",
                          arguments: '{"snapshot":"task","path":"app.ts"}',
                        },
                      },
                    ],
                  }
                : { role: "assistant", content: JSON.stringify(output) };
              const event = (value: C.JsonObject, finish: string | null) => ({
                id: `deepseek_${requests.length}`,
                object: "chat.completion.chunk",
                ...(routing
                  ? {
                      provider: toolTurn ? request.key : "Actual Provider/region-2",
                      model: toolTurn ? endpoint : "vendor/reported-model",
                    }
                  : {}),
                choices: [
                  {
                    index: 0,
                    delta: value,
                    finish_reason: finish,
                    ...(routing
                      ? {
                          native_finish_reason:
                            finish === null ? null : toolTurn ? request.key : "end_turn",
                        }
                      : {}),
                  },
                ],
              });
              const finish = toolTurn ? "tool_calls" : "stop";
              const terminal = event(
                routing ? {} : { role: null, content: "", reasoning_content: null },
                finish,
              );
              const accounting = {
                ...terminal,
                usage: {
                  prompt_tokens: 3,
                  completion_tokens: 2,
                  ...(routing
                    ? { cost: 999, private: "discarded-usage-canary" }
                    : { prompt_cache_hit_tokens: 1 }),
                },
              };
              const frames = routing
                ? [event(delta, null), terminal, accounting]
                : [event(delta, null), accounting];
              return Stream.fromIterable([
                Buffer.from(
                  frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
                    "data: [DONE]\n\n",
                ),
              ]);
            }),
        },
      });
      try {
        const saved = yield* Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews/settings/connections",
              {
                connection: {
                  kind: "chat-completions",
                  dialect,
                  ...(routing ? { routing } : {}),
                  label: "Selected owner",
                  endpoint,
                },
                secret: "deepseek-http-canary",
              },
              fixture.issued.token,
            ),
            fixture.context,
          ),
        );
        expect(saved.status).toBe(200);
        const connection = decodePublicConnection(yield* Effect.promise(() => saved.json()));
        expect(connection.dialect).toBe(dialect);
        if (routing) expect(connection.routing).toEqual(routing);
        expect(
          (yield* fixture.run(fixture.configuration.getConnection(connection.id)))?.value,
        ).toMatchObject({
          dialect,
          endpoint,
        });
        expect(JSON.stringify(connection)).not.toMatch(
          /deepseek-http-canary|endpoint|api.deepseek/,
        );
        const send = (path: string, body: unknown) =>
          Effect.promise(() =>
            fixture.routes.handler(post(path, body, fixture.issued.token), fixture.context),
          );
        for (const extra of [
          { thinking: { type: "enabled" } },
          { dialect: "future" },
          { endpoint: "https://api.deepseek.com/chat/completions" },
        ]) {
          const denied = yield* send("/api/reviews/settings/connections", {
            connection: {
              kind: "chat-completions",
              dialect,
              ...(routing ? { routing } : {}),
              label: "Denied",
              endpoint,
              ...extra,
            },
          });
          expect(denied.status).toBe(400);
        }
        expect(yield* fixture.run(fixture.configuration.listConnections())).toHaveLength(1);
        const repository = yield* fixture.asOwner(
          fixture.settings.registerRepository({
            projectId: C.ProjectId.make("project"),
            untrackedPaths: [],
            capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
          }),
        );
        yield* fixture.asOwner(fixture.settings.activateSources());
        yield* fixture.run(
          fixture.configuration.replaceGrants(fixture.principal.sessionId, [
            { repositoryId: repository.id, operations: ["create", "read", "evidence"] },
          ]),
        );
        const executionId = yield* fixture.asOwner(fixture.settings.saveExecution({}));
        const assigned = {
          connectionId: connection.id,
          model,
          options: {},
          fallback: null,
        };
        const profile = yield* send("/api/reviews/settings/profiles", {
          id: "profile",
          expectedVersion: 0,
          executionId,
          routes: {
            discovery: assigned,
            investigation: assigned,
            challenge: assigned,
            reporting: assigned,
          },
          limits,
        });
        expect(profile.status).toBe(200);
        const retained = yield* fixture.run(
          fixture.configuration.getProfile(C.ProfileId.make("profile"), 1),
        );
        for (const role of ["discovery", "investigation", "challenge", "reporting"] as const)
          expect(retained?.value.profile.routes[role]).toEqual(assigned);
        const created = yield* send("/api/v1/reviews", {
          input: {
            ...input,
            repositoryId: repository.id,
            input: { kind: "committed", baseRef: fixture.commit, headRef: fixture.commit },
          },
          idempotencyKey: "deepseek-http",
        });
        expect(created.status).toBe(200);
        const job = decodeCreatedJob(yield* Effect.promise(() => created.json()));
        yield* fixture.run(fixture.engine.drain());
        expect((yield* fixture.run(fixture.reviews.get(job.id)))?.state).toBe("completed");
        expect(requests).toHaveLength(3);
        expect(
          requests.every(
            (request) => request.endpoint === endpoint && request.body.model === model,
          ),
        ).toBe(true);
        const events = yield* fixture.run(fixture.reviews.events(job.id));
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(3);
        expect(JSON.stringify(events)).not.toMatch(/deepseek-http-canary|api.deepseek/);
        const completed = events.filter((event) => event.type === "task.completed");
        expect(completed).toHaveLength(2);
        for (const event of completed)
          expect(event.payload.actualModel).toBe(routing ? "vendor/reported-model" : "unknown");
        if (routing) {
          for (const event of completed)
            expect(event.payload.usage).toMatchObject({
              requestedRouting: routing,
              providerMessages: expect.arrayContaining([
                expect.objectContaining({
                  reportedProvider: "Actual Provider/region-2",
                  reportedModel: "vendor/reported-model",
                  nativeFinishReason: "end_turn",
                  usage: { prompt_tokens: 3, completion_tokens: 2 },
                }),
              ]),
            });
          expect(completed[0]?.payload.usage).toMatchObject({
            providerMessages: [
              {
                reportedProvider: "unknown",
                reportedModel: "unknown",
                nativeFinishReason: "unknown",
              },
              {
                reportedProvider: "Actual Provider/region-2",
                reportedModel: "vendor/reported-model",
                nativeFinishReason: "end_turn",
              },
            ],
          });
          const revised = yield* fixture.asOwner(
            fixture.settings.putCredential(connection.id, "revised-http-private-canary"),
          );
          const fallbackConnection = yield* fixture.asOwner(
            fixture.settings.saveConnection({
              kind: "chat-completions",
              dialect: "openrouter-strict-v1",
              label: "retained-http-private-label",
              endpoint,
              routing: { selection: "router-selected" },
            }),
          );
          const referenced = {
            ...assigned,
            fallback: {
              connectionId: fallbackConnection.id,
              model: "vendor/fallback",
              options: {},
            },
          };
          yield* fixture.asOwner(
            fixture.settings.saveProfile({
              securityMethod: "current",
              id: C.ProfileId.make("profile"),
              expectedVersion: 1,
              executionId,
              limits,
              routes: {
                discovery: referenced,
                investigation: referenced,
                challenge: referenced,
                reporting: referenced,
              },
            }),
          );
          yield* fixture.asOwner(fixture.settings.retireConnection(connection.id));
          yield* fixture.asOwner(fixture.settings.retireConnection(fallbackConnection.id));
          const retainedResponse = yield* Effect.promise(() =>
            fixture.routes.handler(
              get("/api/reviews/settings/status", fixture.issued.token),
              fixture.context,
            ),
          );
          expect(retainedResponse.status).toBe(200);
          const retainedStatus = decodeNativeStatus(
            yield* Effect.promise(() => retainedResponse.json()),
          );
          expect(retainedStatus).toMatchObject({
            retainedConnections: expect.arrayContaining([
              { id: connection.id, kind: "chat-completions", dialect, routing },
              {
                id: fallbackConnection.id,
                kind: "chat-completions",
                dialect,
                routing: { selection: "router-selected" },
              },
            ]),
          });
          expect(retainedStatus.retainedConnections).toHaveLength(2);
          expect(
            retainedStatus.connections.some(
              (item) => item.id === connection.id || item.id === fallbackConnection.id,
            ),
          ).toBe(false);
          expect(JSON.stringify(retainedStatus.retainedConnections)).not.toMatch(
            /label|endpoint|native|availability|deepseek-http-canary|retained-http-private-label|openrouter.ai/,
          );
          expect(
            (yield* fixture.run(fixture.configuration.getConnection(connection.id)))?.value,
          ).toMatchObject({ routing });
          expect(
            (yield* fixture.run(fixture.configuration.getConnection(revised.id)))?.value,
          ).toMatchObject({ routing });
          const successor = { ...assigned, connectionId: revised.id, model: "other/model" };
          yield* fixture.asOwner(
            fixture.settings.saveProfile({
              securityMethod: "current",
              id: C.ProfileId.make("profile"),
              expectedVersion: 2,
              executionId,
              limits,
              routes: {
                discovery: successor,
                investigation: successor,
                challenge: successor,
                reporting: successor,
              },
            }),
          );
          const successorResponse = yield* Effect.promise(() =>
            fixture.routes.handler(
              get("/api/reviews/settings/status", fixture.issued.token),
              fixture.context,
            ),
          );
          expect(successorResponse.status).toBe(200);
          const status = decodeNativeStatus(yield* Effect.promise(() => successorResponse.json()));
          expect(status.retainedConnections).toEqual([]);
          expect(status.connections.some((item) => item.id === connection.id)).toBe(false);
          expect(status.connections.find((item) => item.id === revised.id)).toMatchObject({
            retired: false,
            dialect,
            routing,
          });
          const publicValues: unknown[] = [retainedStatus, status, events];
          for (const suffix of [
            "",
            "/events/replay?afterSequence=0",
            "/export?format=json",
            "/export?format=markdown",
          ]) {
            const response = yield* Effect.promise(() =>
              fixture.routes.handler(
                get(`/api/v1/reviews/${job.id}${suffix}`, fixture.issued.token),
                fixture.context,
              ),
            );
            expect(response.status).toBe(200);
            const text = yield* Effect.promise(() => response.text());
            publicValues.push(text);
            if (suffix.includes("export")) {
              const exported = decodeReviewExport(JSON.parse(text));
              expect(exported.content).toContain("Provider/region-1");
              expect(exported.content).toContain("Actual Provider/region-2");
              expect(exported.content).toContain("vendor/reported-model");
              expect(exported.content).toContain("end_turn");
              expect(exported.content).not.toContain("other/model");
            }
          }
          expect(JSON.stringify(publicValues)).not.toMatch(
            /deepseek-http-canary|synthetic-provider-secret|revised-http-private-canary|openrouter.ai|discarded-usage-canary|cost/,
          );
          expect(JSON.stringify(publicValues)).not.toContain(requests[0]!.key);
          expect(
            (yield* fixture.run(fixture.reviews.get(job.id)))?.profile.routes.discovery,
          ).toEqual(assigned);
        }
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it.live("capability inspection owner GET reads declarations without execution", () =>
  Effect.gen(function* () {
    const fixture = yield* applicationFixture({ inspectionOnly: true });
    try {
      const saved = yield* fixture.asOwner(
        fixture.settings.saveConnection({
          kind: "openai-responses",
          label: "Inspection",
          endpoint: "https://private-endpoint-canary.invalid/v1/responses",
        }),
      );
      const before = fixture.counts();
      const response = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(
            `/api/reviews/settings/connections/${saved.id}/capabilities?model=exact-inspection-model&role=discovery`,
            fixture.issued.token,
          ),
          fixture.context,
        ),
      );
      expect(response.status).toBe(200);
      const body = yield* Effect.promise(() => response.json());
      expect(body).toMatchObject({
        status: "unverified",
        observed: [],
        checkedAt: null,
        recordIds: [],
        records: [],
      });
      expect(JSON.stringify(body)).not.toContain("private-endpoint-canary");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const savedRecord = (yield* fixture.run(fixture.configuration.getConnection(saved.id)))!
        .value;
      const key = yield* CapabilityKey.deriveKey(
        savedRecord,
        "exact-inspection-model",
        "discovery",
      );
      const capabilityStore = yield* fixture.run(CapabilityStore.ReviewCapabilityStore);
      const synthetic = decodeCapabilityRecord({
        id: "http-synthetic-pass",
        key,
        source: "synthetic",
        outcome: "passed",
        recordedAt: "2026-10-18T00:00:00.000Z",
        advertised: CapabilityKey.declaration(savedRecord).advertised,
        observed: CapabilityKey.declaration(savedRecord).advertised,
        limitations: ["live-support-unverified"],
        evidenceArtifactIds: [],
      });
      yield* fixture.run(capabilityStore.appendEvidence(synthetic));
      const repeated = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(
            `/api/reviews/settings/connections/${saved.id}/capabilities?model=exact-inspection-model&role=discovery`,
            fixture.issued.token,
          ),
          fixture.context,
        ),
      );
      expect(yield* Effect.promise(() => repeated.json())).toMatchObject({
        status: "unverified",
        observed: [],
        checkedAt: null,
        records: [
          {
            id: synthetic.id,
            source: "synthetic",
            outcome: "passed",
            recordedAt: synthetic.recordedAt,
          },
        ],
      });
      yield* fixture.asOwner(fixture.settings.retireConnection(saved.id));
      const retained = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(
            `/api/reviews/settings/connections/${saved.id}/capabilities?model=exact-inspection-model&role=discovery`,
            fixture.issued.token,
          ),
          fixture.context,
        ),
      );
      expect(retained.status).toBe(200);
      expect(yield* fixture.run(capabilityStore.listForKey(CapabilityKey.keyDigest(key)))).toEqual([
        synthetic,
      ]);
      const missing = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(
            "/api/reviews/settings/connections/missing-private-canary/capabilities?model=exact&role=discovery",
            fixture.issued.token,
          ),
          fixture.context,
        ),
      );
      expect(missing.status).toBe(400);
      const missingBody = yield* Effect.promise(() => missing.text());
      expect(missingBody).toContain("CONNECTION_UNAVAILABLE");
      expect(missingBody).not.toContain("missing-private-canary");
      const native = decodeCapabilityNative({
        id: "inspection-native",
        identity: "native-revision",
        label: "private-native-label-canary",
        kind: "claude-native",
        executable: "/private/native-path-canary",
        home: "/private/native-home-canary",
        runtimeVersion: "retained-version",
        executableDigest: "a".repeat(64),
      });
      yield* fixture.run(fixture.configuration.putConnection(native));
      const nativeResponse = yield* Effect.promise(() =>
        fixture.routes.handler(
          get(
            `/api/reviews/settings/connections/${native.id}/capabilities?model=exact-native-model&role=reporting`,
            fixture.issued.token,
          ),
          fixture.context,
        ),
      );
      expect(nativeResponse.status).toBe(200);
      const nativeBody = decodeCapabilityInspection(
        yield* Effect.promise(() => nativeResponse.json()),
      );
      expect(nativeBody).toMatchObject({
        status: "unverified",
        observed: [],
        checkedAt: null,
        records: [],
      });
      expect(nativeBody.advertised).toContain("native-dispatch-accounting-v1");
      expect(nativeBody.limitations).toContain("native-runtime-disabled");
      expect(JSON.stringify(nativeBody)).not.toMatch(
        /private-native|native-path|native-home|runtimePolicyDigest|configurationIdentity/,
      );
      expect(fixture.counts()).toEqual(before);
    } finally {
      yield* Effect.promise(fixture.dispose);
    }
  }).pipe(Effect.scoped),
);

it.live(
  "capability inspection rejects caller authority and review grants cannot administer settings",
  () =>
    Effect.gen(function* () {
      const fixture = yield* applicationFixture({ inspectionOnly: true });
      try {
        const saved = yield* fixture.asOwner(
          fixture.settings.saveConnection({
            kind: "openai-responses",
            label: "Inspection",
            endpoint: "https://private-endpoint-canary.invalid/responses",
          }),
        );
        const url = `/api/reviews/settings/connections/${saved.id}/capabilities?model=exact&role=discovery`;
        for (const suffix of [
          "&keyDigest=private-query-canary",
          "&source=live",
          "&status=validated",
          "&evidence=private-query-canary",
          "&endpoint=private-query-canary",
          "&model=other",
          "&role=reporting",
        ]) {
          const response = yield* Effect.promise(() =>
            fixture.routes.handler(get(url + suffix, fixture.issued.token), fixture.context),
          );
          expect(response.status).toBe(400);
          expect(yield* Effect.promise(() => response.text())).not.toContain(
            "private-query-canary",
          );
        }
        for (const query of [
          "role=discovery",
          "model=exact",
          "model=%20extra&role=discovery",
          "model=exact&role=unknown",
        ]) {
          const response = yield* Effect.promise(() =>
            fixture.routes.handler(
              get(
                `/api/reviews/settings/connections/${saved.id}/capabilities?${query}`,
                fixture.issued.token,
              ),
              fixture.context,
            ),
          );
          expect(response.status).toBe(400);
        }
        yield* fixture.run(
          fixture.configuration.putRepository(
            decodeCapabilityRepository({
              id: "inspection-repo",
              projectId: "project",
              version: 1,
              projectPath: fixture.root,
              root: fixture.root,
              untrackedPaths: [],
              capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
            }),
          ),
        );
        const authority = yield* fixture.run(Authority.ReviewAuthority);
        const token = yield* fixture.asOwner(
          authority.issueToken(
            decodeCapabilityToken({
              label: "Inspection restricted",
              ttlMs: 60000,
              grants: [{ repositoryId: "inspection-repo", operations: ["read", "evidence"] }],
            }),
          ),
        );
        const readSession = yield* fixture.run(
          (yield* fixture.run(Auth.EnvironmentAuth)).issueSession({
            subject: "owner",
            scopes: ["access:read"],
          }),
        );
        for (const tokenValue of [
          token.token,
          readSession.token,
          "invalid-private-session-canary",
        ]) {
          const response = yield* Effect.promise(() =>
            fixture.routes.handler(get(url, tokenValue), fixture.context),
          );
          expect([401, 403]).toContain(response.status);
          expect(yield* Effect.promise(() => response.text())).not.toMatch(
            /private-endpoint-canary|private-session-canary/,
          );
        }
        const auth = yield* fixture.run(Auth.EnvironmentAuth);
        yield* fixture.run(auth.revokeSession(fixture.issued.sessionId));
        const revoked = yield* Effect.promise(() =>
          fixture.routes.handler(get(url, fixture.issued.token), fixture.context),
        );
        expect(revoked.status).toBe(401);
        expect(fixture.counts()).toEqual({
          sourceReads: 0,
          credentialAcquisitions: 0,
          nativeCalls: 0,
          dockerCalls: 0,
          requests: 0,
          preparationCalls: 0,
        });
      } finally {
        yield* Effect.promise(fixture.dispose);
      }
    }).pipe(Effect.scoped),
);

it.live("backend_preparation_loss_overrules_model_complete_scope_in_application", () =>
  Effect.gen(function* () {
    let nativeCalls = 0;
    const viewed: C.JsonObject[] = [];
    const fixture = yield* applicationFixture({
      nativeSelection: true,
      preparedScopeLoss: true,
      nativeTrusted: (binding, task, tools, _signal, control) =>
        Effect.gen(function* () {
          yield* control.preflight();
          const context = yield* tools.invoke(
            "snapshot.search",
            { snapshot: "task", query: "__review_context__" },
            task,
          );
          viewed.push(context);
          let native = yield* Store.initialNativeFacts(binding, task.id, control.attemptId);
          const record = (progress: Store.NativeProgress) =>
            Effect.gen(function* () {
              yield* control.record(progress);
              native = yield* Store.applyNativeProgress(native, progress);
            });
          yield* control.owned.retainUntil(task.id, Effect.void);
          yield* record(
            decodeHttpNativeProgress({
              phase: "prepared",
              descriptorId: "synthetic-http-descriptor",
              compatibilityEvidenceId: "synthetic-http-evidence",
              measuredExecutableDigest: binding.executableDigest,
              checkedAt: new Date().toISOString(),
              private: {
                schemaVersion: 1,
                configuredExecutable: binding.executable,
                resolvedExecutable: binding.executable,
                device: "1",
                inode: "2",
                sizeBytes: 40,
                mtimeMs: 10,
              },
            }),
          );
          yield* record({
            phase: "spawn-attempted",
            reservationSequence: yield* control.reserve(),
          });
          nativeCalls++;
          yield* record(
            decodeHttpNativeProgress({
              phase: "initialized",
              initialization: "accepted",
              observedRuntimeVersion: "2.1.295",
              actualModel: "synthetic-prepared-native",
              cwdMatched: true,
              inventoryMatched: true,
              mcpSource: "dynamic",
            }),
          );
          yield* record({ phase: "terminal", terminal: "normal", reportedModelUnsafe: false });
          yield* record({
            phase: "disposed",
            childExited: true,
            endpointClosed: true,
            toolsSettled: true,
            streamsClosed: true,
            disposalDeadlineExceeded: false,
          });
          return {
            artifact:
              task.role === "discovery"
                ? {
                    role: "discovery",
                    candidates: [],
                    reviewedPaths: ["app.ts", "private-scope-canary.ts"],
                    unreviewedPaths: [],
                  }
                : {
                    role: "reporting",
                    narrative: "Synthetic complete-scope claim.",
                    findingIds: [],
                    observationIds: [],
                  },
            actualModel: native.actualModel ?? "unknown",
            usage: {},
            native,
            failure: null,
          };
        }),
    });
    try {
      const native = yield* fixture.asOwner(
        fixture.settings.saveConnection({
          kind: "claude-native",
          nativeContract: "native-trusted-host-v1",
          providerInstanceId: C.ProviderInstanceId.make("claude-work"),
          expectedRuntimeVersion: C.NativeRuntimeVersion.make("2.1.295"),
          label: "Synthetic prepared native",
        }),
      );
      const repository = yield* fixture.asOwner(
        fixture.settings.registerRepository({
          projectId: C.ProjectId.make("project"),
          untrackedPaths: [],
          capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
        }),
      );
      yield* fixture.asOwner(fixture.settings.activateSources());
      const execution = {
        ...PreparationRig.execution,
        id: C.ReviewConfigurationId.make("prepared-http-execution"),
      };
      yield* fixture.run(fixture.configuration.putExecution(execution));
      const route = {
        connectionId: native.id,
        nativeContract: "native-trusted-host-v1" as const,
        model: "owner-model",
        options: {},
        fallback: null,
      };
      yield* fixture.asOwner(
        fixture.settings.saveProfile({
          securityMethod: "current",
          id: C.ProfileId.make("profile"),
          expectedVersion: 0,
          executionId: execution.id,
          limits,
          routes: { discovery: route, investigation: route, challenge: route, reporting: route },
        }),
      );
      const principal = decodePreparedScopePrincipal({
        id: "synthetic-owner",
        repositories: [repository.id],
        scopes: ["create", "read", "evidence"],
      });
      const submitted = {
        ...input,
        repositoryId: repository.id,
        input: { kind: "committed" as const, baseRef: fixture.commit, headRef: fixture.commit },
        nativeContractIntent: "native-trusted-host-v1" as const,
      };
      const accepted = yield* fixture.run(
        fixture.engine.create(submitted, principal, "prepared-http-scope"),
      );
      yield* fixture.run(fixture.engine.drain());
      const final = yield* fixture.run(fixture.reviews.get(accepted.id));
      expect(final?.state).toBe("partial");
      const preparation = yield* fixture.run(
        SecretPreparationStore.SecretPreparationStore.pipe(
          Effect.provide(SecretPreparationStore.layer),
        ),
      );
      const summary = yield* fixture.run(preparation.summary(accepted.id));
      expect(summary.state).toBe("partial");
      expect(summary.withheldUnits).toBeGreaterThan(0);
      const events = yield* fixture.run(fixture.reviews.events(accepted.id));
      const losses = events.filter(
        (event) =>
          event.type === "review.limited" && event.payload.code === "PREPARATION_SCOPE_WITHHELD",
      );
      expect(losses.length).toBeGreaterThan(0);
      expect(JSON.stringify(losses)).not.toContain("private-scope-canary");
      const report = yield* fixture.run(
        fixture.reviews.getArtifact(C.ArtifactId.make(`review-report-${accepted.id}`)),
      );
      expect(JSON.stringify(report?.content)).toContain("PREPARATION_SCOPE_WITHHELD");
      expect(JSON.stringify(report?.content)).toContain(
        `Prepared input scope was withheld for ${summary.withheldUnits} of ${summary.observationIds.length} recorded observations.`,
      );
      expect(losses.at(-1)?.payload.observationIds).toEqual(summary.observationIds);
      expect(JSON.stringify(viewed)).not.toContain("private-scope-canary");
      expect(
        events.filter((event) => event.type === "task.limited").map((event) => event.payload),
      ).toEqual([]);
      expect(nativeCalls).toBe(2);
      expect(fixture.counts().preparationCalls).toBeGreaterThan(0);
      expect(fixture.counts().credentialAcquisitions).toBe(0);
      expect(fixture.counts().dockerCalls).toBe(0);
      expect(fixture.counts().requests).toBe(0);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("explicit_preparation_status_projection_is_negotiated", () =>
  Effect.gen(function* () {
    const fixture = yield* applicationFixture({ inspectionOnly: true });
    try {
      const read = (suffix: string) =>
        Effect.promise(() =>
          fixture.routes.handler(
            get("/api/reviews/settings/status" + suffix, fixture.issued.token),
            fixture.context,
          ),
        );
      const legacy = yield* read("");
      expect(legacy.status).toBe(200);
      const originalLegacyProjection = yield* Effect.promise(() => legacy.text());
      const before = fixture.counts();
      const explicit = yield* read("?projection=secret-preparation-v1");
      expect(explicit.status).toBe(200);
      const body = decodePreparationSettings(yield* Effect.promise(() => explicit.json()));
      expect(body.schemaVersion).toBe(2);
      expect(body.secretPreparation.limits.processMs).toBe(2000);
      expect(explicit.headers.get("cache-control")).toBe("no-store");
      const again = yield* read("");
      expect(yield* Effect.promise(() => again.text())).toBe(originalLegacyProjection);
      expect(fixture.counts()).toEqual(before);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("preparation_summary_requires_read_and_detail_requires_evidence", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const job = yield* create(fixture);
      yield* fixture.run(fixture.reviews.drain());
      const issue = (operations: string[]) =>
        Effect.promise(() =>
          fixture.routes.handler(
            post(
              "/api/reviews/tokens",
              {
                label: "Preparation read",
                ttlMs: 60000,
                grants: [{ repositoryId: job.input.repositoryId, operations }],
              },
              fixture.owner.token,
            ),
            fixture.context,
          ),
        ).pipe(
          Effect.flatMap((response) => Effect.promise(() => response.json())),
          Effect.map(decodePreparationToken),
        );
      const reader = yield* issue(["read"]);
      const denied = yield* issue(["evidence"]);
      const read = (suffix: string, token: string) =>
        Effect.promise(() =>
          fixture.routes.handler(get(`/api/v1/reviews/${job.id}${suffix}`, token), fixture.context),
        );
      const summary = yield* read("/secret-preparation", reader.token);
      expect(summary.status).toBe(200);
      expect(yield* Effect.promise(() => summary.json())).toMatchObject({
        state: "legacy-unprepared",
        mode: null,
        policyDigest: null,
      });
      expect(summary.headers.get("cache-control")).toBe("no-store");
      expect((yield* read("/secret-preparation", denied.token)).status).toBe(403);
      expect((yield* read(`/evidence/review-report-${job.id}`, reader.token)).status).toBe(403);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("legacy_saved_and_rendered_report_identity_is_preserved", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      yield* grant(fixture);
      const job = yield* create(fixture);
      yield* fixture.run(fixture.reviews.drain());
      const store = yield* fixture.run(Store.ReviewStore);
      const sourceId = C.ArtifactId.make(`review-report-${job.id}`);
      const before = yield* fixture.run(store.getArtifact(sourceId));
      const read = (projection = "") =>
        Effect.promise(() =>
          fixture.routes.handler(
            get(`/api/v1/reviews/${job.id}/export?format=json${projection}`, fixture.owner.token),
            fixture.context,
          ),
        );
      const original = yield* read();
      const originalBody = decodePreparationExport(yield* Effect.promise(() => original.json()));
      expect(JSON.parse(originalBody.content)).not.toHaveProperty("secretPreparation");
      const explicit = yield* read("&projection=prepared-view-v1");
      expect(explicit.status).toBe(200);
      const body = decodePreparationExport(yield* Effect.promise(() => explicit.json()));
      const envelope = JSON.parse(body.content);
      expect(envelope).toMatchObject({
        schemaVersion: 2,
        sourceReportArtifactId: sourceId,
        sourceReportDigest: before!.digest,
        secretPreparation: {
          summary: {
            state: "legacy-unprepared",
            mode: null,
            executionId: null,
            policyDigest: null,
          },
        },
      });
      expect(envelope.viewId).toMatch(/^prepared-export-/);
      expect(body.filename).not.toBe(originalBody.filename);
      const { viewDigest, ...unsigned } = envelope;
      expect(viewDigest).toBe(Result.digest(Result.canonicalJson(unsigned)));
      expect(envelope.report).toEqual(JSON.parse(before!.content.content as string));
      const second = yield* read("&projection=prepared-view-v1");
      expect(
        JSON.parse(decodePreparationExport(yield* Effect.promise(() => second.json())).content)
          .viewId,
      ).not.toBe(envelope.viewId);
      expect(yield* fixture.run(store.getArtifact(sourceId))).toEqual(before);
      const after = yield* read();
      expect(yield* Effect.promise(() => after.json())).toEqual(originalBody);
      expect(fixture.providerCalls).toBe(2);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("unknown_projection_and_acknowledgment_fail_closed", () =>
  Effect.gen(function* () {
    const fixture = yield* applicationFixture({ inspectionOnly: true });
    try {
      const before = yield* fixture.run(fixture.configuration.listExecutions());
      const send = (request: Request) =>
        Effect.promise(() => fixture.routes.handler(request, fixture.context));
      const status = yield* send(
        get("/api/reviews/settings/status?projection=secret-preparation-v1", fixture.issued.token),
      );
      const displayed = decodePreparationSettings(yield* Effect.promise(() => status.json()));
      const good = {
        schemaVersion: 2,
        secretPreparation: {
          ...PreparationRig.execution.secretPreparation,
          trustAcknowledgement: displayed.secretPreparation.contract,
        },
      };
      const command = {
        ...good,
        secretPreparation: {
          ...good.secretPreparation,
          trustAcknowledgement: {
            contractId: displayed.secretPreparation.contract.contractId,
            contractDigest: "0".repeat(64),
          },
        },
      };
      for (const request of [
        get("/api/reviews/settings/status?projection=unknown", fixture.issued.token),
        get("/api/reviews/settings/status?projection=legacy&raw=true", fixture.issued.token),
        post("/api/reviews/settings/execution", command, fixture.issued.token),
        post(
          "/api/reviews/settings/execution",
          { ...command, schemaVersion: 3 },
          fixture.issued.token,
        ),
        post("/api/reviews/settings/execution", { extra: true }, fixture.issued.token),
      ]) {
        const response = yield* send(request);
        expect(response.status).toBe(400);
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
      expect(yield* fixture.run(fixture.configuration.listExecutions())).toEqual(before);
      expect(fixture.counts()).toEqual({
        sourceReads: 0,
        credentialAcquisitions: 0,
        nativeCalls: 0,
        dockerCalls: 0,
        requests: 0,
        preparationCalls: 0,
      });
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("prepared_owner_origin_and_unauthenticated_failures_are_private", () =>
  Effect.gen(function* () {
    const fixture = yield* setup();
    try {
      const send = (request: Request) =>
        Effect.promise(() => fixture.routes.handler(request, fixture.context));
      const unauthenticated = yield* send(
        new Request(
          "http://review.test/api/reviews/settings/status?projection=secret-preparation-v1",
        ),
      );
      expect(unauthenticated.status).toBe(401);
      expect(unauthenticated.headers.get("cache-control")).toBe("no-store");
      const command = {
        schemaVersion: 2,
        secretPreparation: {
          mode: "trusted-static-host-v1",
          installationId: "missing",
          rulesId: "missing",
          modelInputPolicy: "closed-model-text-v1",
          trustAcknowledgement: {
            contractId: "trusted-host-secret-preparation-v1",
            contractDigest: PreparationConfiguration.trustedHostPreparationContractDigest,
          },
        },
      };
      const before = yield* fixture.run(fixture.configuration.listExecutions());
      const denied = yield* send(
        post("/api/reviews/settings/execution", command, fixture.owner.token, {
          cookie: "ordinary=present",
        }),
      );
      expect(denied.status).toBe(403);
      expect(denied.headers.get("cache-control")).toBe("no-store");
      expect(yield* fixture.run(fixture.configuration.listExecutions())).toEqual(before);
      const accepted = yield* send(
        post("/api/reviews/settings/execution", command, fixture.owner.token, {
          cookie: "ordinary=present",
          origin: "http://review.test",
        }),
      );
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get("cache-control")).toBe("no-store");
      const status = yield* send(
        get("/api/reviews/settings/status?projection=secret-preparation-v1", fixture.owner.token),
      );
      const projected = decodePreparationSettings(yield* Effect.promise(() => status.json()));
      expect(projected.secretPreparation.installations).toEqual([]);
      expect(
        projected.secretPreparation.executions.find(
          (entry) => entry.selection?.mode === "trusted-static-host-v1",
        )?.availability.code,
      ).toBe("PREPARATION_UNAVAILABLE");
      expect(fixture.providerCalls).toBe(0);
      expect(fixture.captures).toBe(0);
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live("recovery_never_rescans_replays_or_rebills_at_application_startup", () =>
  Effect.gen(function* () {
    const fixture = yield* applicationFixture({ crash: "start", inspectionOnly: true });
    try {
      expect(yield* fixture.run(fixture.reviews.get(fixture.original!.id))).toEqual({
        ...fixture.original!,
        state: "interrupted",
      });
      yield* fixture.run(fixture.engine.dispatchPending());
      yield* fixture.run(fixture.engine.drain());
      expect(
        yield* fixture.run(fixture.reviews.findReceipt("crash-session", "crash-key")),
      ).toMatchObject({ reviewId: fixture.original!.id, requestDigest: "original-digest" });
      expect(fixture.counts()).toEqual({
        sourceReads: 0,
        credentialAcquisitions: 0,
        nativeCalls: 0,
        dockerCalls: 0,
        requests: 0,
        preparationCalls: 0,
      });
    } finally {
      yield* Effect.promise(() => fixture.dispose());
    }
  }).pipe(Effect.scoped),
);

it.live(
  "target_settings_are_authenticated_scoped_and_secret_free_and_create_validates_profiles",
  () =>
    Effect.gen(function* () {
      const fixture = yield* setup();
      const registration = {
        repositoryId: "repo-one",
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
      const send = (request: Request) =>
        Effect.promise(() => fixture.routes.handler(request, fixture.context));
      try {
        yield* grant(fixture);
        const unauthenticated = yield* send(
          new Request("http://review.test/api/reviews/settings/targets?repositoryId=repo-one"),
        );
        expect(unauthenticated.status).toBe(401);
        const reader = yield* fixture.run(
          fixture.auth.issueSession({ subject: "reader", scopes: [] }),
        );
        expect(
          (yield* send(post("/api/reviews/settings/targets", registration, reader.token))).status,
        ).toBe(403);
        expect(
          (yield* send(get("/api/reviews/settings/targets?repositoryId=repo-one", reader.token)))
            .status,
        ).toBe(403);
        const saved = yield* send(
          post("/api/reviews/settings/targets", registration, fixture.owner.token),
        );
        expect(saved.status).toBe(200);
        expect(yield* Effect.promise(() => saved.json())).toEqual(registration);
        for (const [repositoryId, expected] of [
          ["repo-one", [registration]],
          ["repo-two", []],
        ] as const) {
          const response = yield* send(
            get(`/api/reviews/settings/targets?repositoryId=${repositoryId}`, fixture.owner.token),
          );
          expect(response.status).toBe(200);
          expect(response.headers.get("cache-control")).toBe("no-store");
          const body = yield* Effect.promise(() => response.json());
          expect(body).toEqual(expected);
          expect(JSON.stringify(body)).not.toContain("synthetic-direct-secret");
        }
        for (const targetProfileId of ["missing", "bad id", "", "x".repeat(129)]) {
          const response = yield* send(
            post(
              "/api/v1/reviews",
              { input: { ...input, targetProfileId }, idempotencyKey: `target-${targetProfileId}` },
              fixture.owner.token,
            ),
          );
          expect(response.status).toBe(400);
          expect(yield* Effect.promise(() => response.json())).toMatchObject({
            code: "TARGET_DENIED",
            locator: null,
            retry: "none",
          });
        }
        expect(fixture.captures).toBe(0);
        const foreign = {
          ...registration,
          repositoryId: "repo-two",
          profile: { ...registration.profile, id: "foreign", accountRefs: [] },
        };
        expect(
          (yield* send(post("/api/reviews/settings/targets", foreign, fixture.owner.token))).status,
        ).toBe(200);
        const denied = yield* send(
          post(
            "/api/v1/reviews",
            { input: { ...input, targetProfileId: "foreign" }, idempotencyKey: "foreign-target" },
            fixture.owner.token,
          ),
        );
        expect(denied.status).toBe(400);
        expect(yield* Effect.promise(() => denied.json())).toMatchObject({ code: "TARGET_DENIED" });
        const job = yield* create(fixture, { ...input, targetProfileId: "http" }, "saved-target");
        expect(job.input.targetProfileId).toBe("http");
        const removed = yield* send(
          post(
            "/api/reviews/settings/targets/remove",
            { repositoryId: "repo-one", profileId: "http" },
            fixture.owner.token,
          ),
        );
        expect(removed.status).toBe(200);
      } finally {
        yield* Effect.promise(() => fixture.dispose());
      }
    }).pipe(Effect.scoped),
);

it("a missing native contract intent tells the user to load the saved profile", () => {
  const mapped = Http.failure({
    code: "NATIVE_CONTRACT_INTENT",
    message: "Review start intent must match the selected profile's native contract.",
    retry: "none",
  } as never);
  expect(mapped.message).toBe(
    "Load the saved profile version with Load saved profile, then create the review.",
  );
});
