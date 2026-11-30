/**
 * One opt-in end-to-end review through the real review engine.
 *
 * Skipped unless T3_REVIEW_E2E_LIVE=1. See EndToEndReviewFixture.ts for the
 * synthetic two-commit repository and the pure bootstrap guards. This test
 * starts the real local OpenCode server and drives every review role with the
 * selected free model; it never substitutes a recorded fixture result.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AbsolutePath } from "@opencode/client/effect";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { HostProcessEnvironment, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { Context, Deferred, Effect, Exit, Layer, Option, Schema, Scope, Stream } from "effect";
import { FetchHttpClient } from "effect/unstable/http";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as OpenCode2Review from "../orchestration-v2/Adapters/OpenCode2Review.ts";
import type { ProviderAdapterV2Shape } from "../orchestration-v2/ProviderAdapter.ts";
import * as Registry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Manager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderReview from "../orchestration-v2/ProviderReview.ts";
import * as Instances from "../provider/Services/ProviderInstanceRegistry.ts";
import * as OpenCodeServerLedger from "../provider/OpenCodeServerLedger.ts";
import * as OpenCode2Client from "../provider/opencode2/OpenCode2Client.ts";
import * as OpenCode2Server from "../provider/opencode2/OpenCode2Server.ts";
import * as OpenCodeRuntime from "../provider/opencodeRuntime.ts";
import type { ProviderInstance } from "../provider/ProviderDriver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Engine from "./AutomatedReviewService.ts";
import * as Application from "./ReviewApplication.ts";
import * as Store from "./ReviewStore.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as Scanner from "./input/ScannerProcess.ts";
import * as CoverageLedger from "./security/CoverageLedger.ts";
import * as PreparationRig from "./testkit/PreparationRig.ts";
import * as ReviewChat from "./runners/ChatCompletionsRunner.ts";
import * as ReviewMessages from "./runners/AnthropicMessagesRunner.ts";
import * as ReviewNative from "./runners/ClaudeReviewRunner.ts";
import * as ReviewResponses from "./runners/OpenAIResponsesRunner.ts";
import {
  BINARY_PATH,
  CONSOLE_DB,
  CONSOLE_ROOT,
  DEEPSEEK_FIXTURE,
  GO_ACCOUNT_DB,
  GO_ACCOUNT_ROOT,
  E2E_FLAG,
  FLINT_FIXTURE,
  GLM_FIXTURE,
  NATIVE_REALPATH,
  NATIVE_SHA256,
  OPENCODE_VERSION,
  OPENROUTER_FIXTURE,
  PROTECTION_SCENARIOS,
  ROOT_FLAG,
  SCENARIO_FLAG,
  SCENARIO_PRODUCTION_PATH,
  SCENARIO_REQUIREMENT_PATH,
  SCENARIO_TEST_PATH,
  SCENARIOS,
  SCRATCH_PARENT,
  buildThrowawayRepository,
  decodeBootstrap,
  fixtureModel,
  selectFreeModel,
  selectGoModel,
} from "./EndToEndReviewFixture.ts";
import * as ProtectionInvestigator from "./specialist/ProtectionInvestigator.ts";
import * as TestIntervention from "./specialist/TestIntervention.ts";
import { runMigrations } from "../persistence/Migrations.ts";

const PROFILE_ID = "opencode-2-review-v1";
const PROJECT_ID = C.ProjectId.make("e2e-review-project");
const INSTANCE_ID = C.ProviderInstanceId.make("e2e-opencode");
const OPENCODE_DRIVER = C.ProviderDriverKind.make("opencode");
const CONTINUATION_KEY = "e2e-review-continuation";
const OWNER_SESSION_ID = Schema.decodeUnknownSync(C.AuthSessionId)("e2e-review-owner");
const decodeReviewPrincipal = Schema.decodeUnknownSync(C.ReviewPrincipal);
const decodeReviewConfigurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const decodeProtectionAssessment = Schema.decodeUnknownEffect(C.ProtectionAssessment, {
  onExcessProperty: "error",
});
const decodeManagedTestVariant = Schema.decodeUnknownEffect(C.ManagedTestVariant, {
  onExcessProperty: "error",
});
const ENCODED = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const SAFE_CONFIG = {
  warming: false,
  update: "disable",
  share: "disabled",
  instructions: [],
} as const;
const CLEANUP_GRACE_MS = 120_000;
const LIVE_TIMEOUT_MS = 1_800_000;

const refuse = (code: string): never => {
  throw new Error(code);
};
const sha256 = (value: NodeCrypto.BinaryLike) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

/** The same pinned-binary, scratch-parent and absent-root checks as the preflight live test. */
const assertOwnedBootstrap = (bootstrap: ReturnType<typeof decodeBootstrap>) =>
  Effect.try({
    try: () => {
      if (!bootstrap) return refuse("EXPLICIT_E2E_LIVE_OPT_IN_REQUIRED");
      if (NodeProcess.platform !== "darwin" || NodeProcess.arch !== "arm64")
        return refuse("UNREVIEWED_PLATFORM");
      NodeFS.mkdirSync(SCRATCH_PARENT, { recursive: true, mode: 0o700 });
      if (NodeFS.realpathSync(SCRATCH_PARENT) !== SCRATCH_PARENT)
        return refuse("SCRATCH_PARENT_SYMLINK");
      if (!NodeFS.statSync(SCRATCH_PARENT).isDirectory()) return refuse("INVALID_SCRATCH_PARENT");
      if (NodeFS.existsSync(bootstrap.root)) return refuse("RUN_ROOT_EXISTS");
      const resolved = NodeFS.realpathSync(bootstrap.binaryPath);
      if (resolved !== NATIVE_REALPATH || !NodeFS.statSync(resolved).isFile())
        return refuse("BINARY_IDENTITY_MISMATCH");
      if (sha256(NodeFS.readFileSync(resolved)) !== NATIVE_SHA256)
        return refuse("BINARY_HASH_MISMATCH");
      if (bootstrap.consoleAccount) {
        for (const entry of [CONSOLE_ROOT, `${CONSOLE_ROOT}/native-data`, CONSOLE_DB]) {
          const metadata = NodeFS.lstatSync(entry);
          if (metadata.isSymbolicLink()) return refuse("CONSOLE_ACCOUNT_SYMLINK");
        }
        if ((NodeFS.statSync(CONSOLE_ROOT).mode & 0o077) !== 0)
          return refuse("CONSOLE_ACCOUNT_NOT_OWNER_ONLY");
        if (!NodeFS.statSync(CONSOLE_DB).isFile()) return refuse("CONSOLE_ACCOUNT_UNAVAILABLE");
      }
      NodeFS.mkdirSync(bootstrap.root, { mode: 0o700 });
      if (NodeFS.realpathSync(bootstrap.root) !== bootstrap.root) return refuse("RUN_ROOT_SYMLINK");
      if (bootstrap.goAccount) {
        // The owner prepares this Go-only OpenCode database; the test never reads their login.
        for (const entry of [GO_ACCOUNT_ROOT, GO_ACCOUNT_DB]) {
          if (NodeFS.lstatSync(entry).isSymbolicLink()) return refuse("GO_ACCOUNT_SYMLINK");
        }
        if ((NodeFS.statSync(GO_ACCOUNT_ROOT).mode & 0o077) !== 0)
          return refuse("GO_ACCOUNT_NOT_OWNER_ONLY");
        if (!NodeFS.statSync(GO_ACCOUNT_DB).isFile()) return refuse("GO_ACCOUNT_UNAVAILABLE");
        NodeFS.copyFileSync(GO_ACCOUNT_DB, NodePath.join(bootstrap.root, "go-account.db"));
        NodeFS.chmodSync(NodePath.join(bootstrap.root, "go-account.db"), 0o600);
      }
      return bootstrap;
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error("INVALID_E2E_LIVE_BOOTSTRAP")),
  });

const makeOpenCodeServer = (bootstrap: NonNullable<ReturnType<typeof decodeBootstrap>>) =>
  Effect.gen(function* () {
    const path = NodePath;
    for (const name of [
      "location",
      "native-home",
      "native-data",
      "native-cache",
      "native-xdg-config",
      "native-state",
      "native-config",
      "tmp",
      "t3-ledger",
    ])
      NodeFS.mkdirSync(path.join(bootstrap.root, name), { recursive: true, mode: 0o700 });
    const clientLayer = OpenCode2Client.layer.pipe(Layer.provide(FetchHttpClient.layer));
    const runtimeLayer = OpenCodeRuntime.OpenCodeRuntimeLive.pipe(
      Layer.provide(OpenCodeServerLedger.layerTest),
    );
    const layer = Layer.mergeAll(clientLayer, runtimeLayer).pipe(
      Layer.provideMerge(NodeServices.layer),
    );
    return yield* OpenCode2Server.make({
      binaryPath: bootstrap.binaryPath,
      directory: path.join(bootstrap.root, "location"),
      serverUrl: "",
      serverPassword: "",
      environment: {
        PATH: NodeProcess.env.PATH,
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        OPENCODE_TEST_HOME: path.join(bootstrap.root, "native-home"),
        XDG_DATA_HOME: path.join(bootstrap.root, "native-data"),
        XDG_CACHE_HOME: path.join(bootstrap.root, "native-cache"),
        XDG_CONFIG_HOME: path.join(bootstrap.root, "native-xdg-config"),
        XDG_STATE_HOME: path.join(bootstrap.root, "native-state"),
        OPENCODE_CONFIG_DIR: path.join(bootstrap.root, "native-config"),
        OPENCODE_DB: bootstrap.consoleAccount
          ? CONSOLE_DB
          : bootstrap.goAccount
            ? path.join(bootstrap.root, "go-account.db")
            : path.join(bootstrap.root, "native-data/account.db"),
        TMPDIR: path.join(bootstrap.root, "tmp"),
        OPENCODE_CONFIG_CONTENT: ENCODED(SAFE_CONFIG),
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_CLAUDE_CODE: "1",
      },
    }).pipe(Effect.provide(layer));
  });

const makeScannerIO = (): Scanner.ScannerProcessIO["Service"] => ({
  acquire: () =>
    Effect.succeed({
      writeInput: () => Effect.void,
      closeInput: () => Effect.void,
      stdout: Stream.make(Buffer.from("[]")),
      stderr: Stream.empty,
      terminate: () => Effect.void,
      kill: () => Effect.void,
      closed: Effect.succeed({ exitCode: 0 }),
    }),
});

const makeCredentialAccess = (): Settings.CredentialAccess["Service"] => {
  const unavailable = () =>
    new C.ReviewError({
      code: "CREDENTIAL_UNAVAILABLE",
      message: "The end-to-end test uses native provider review connections only.",
      field: null,
      retry: "none",
    });
  return {
    get: () =>
      Effect.succeed({
        put: () => Effect.fail(unavailable()),
        resolveExact: () => Effect.succeed({ state: "absent" as const }),
        resolve: () => Effect.fail(unavailable()),
        remove: () => Effect.void,
      }),
  };
};

const makeApplicationLayer = (input: {
  readonly sql: SqlClient.SqlClient;
  readonly repositoryRoot: string;
  readonly server: OpenCode2Server.OpenCode2Server["Service"];
  readonly runtimeVersion: string;
  readonly model: string;
  readonly statePrefix: string;
}) => {
  const adapter = {
    instanceId: INSTANCE_ID,
    driver: OPENCODE_DRIVER,
    getCapabilities: () => Effect.succeed({} as never),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("The end-to-end review never opens a chat session."),
    review: { open: () => Effect.die("The test supplies the server-backed review runtime.") },
  } as unknown as ProviderAdapterV2Shape;
  const instance: ProviderInstance = {
    instanceId: INSTANCE_ID,
    driverKind: OPENCODE_DRIVER,
    continuationIdentity: {
      driverKind: OPENCODE_DRIVER,
      continuationKey: CONTINUATION_KEY,
    },
    displayName: "E2E OpenCode",
    enabled: true,
    get snapshot(): never {
      throw new Error("The end-to-end review never probes a provider account.");
    },
    orchestrationAdapter: adapter,
    get textGeneration(): never {
      throw new Error("The end-to-end review never generates chat text.");
    },
  };
  const registry = Layer.succeed(Registry.ProviderAdapterRegistryV2, {
    get: () => Effect.succeed(adapter),
    list: () => Effect.succeed([INSTANCE_ID]),
    getMetadata: () =>
      Effect.succeed({
        driver: OPENCODE_DRIVER,
        continuationKey: CONTINUATION_KEY,
        enabled: true,
        capabilities: {} as never,
      }),
  });
  const manager = Layer.mock(Manager.ProviderSessionManagerV2)({
    // Mirrors OpenCode2Adapter's `borrow`: the server lease lives as long as the review scope,
    // so a spawned server is not idle-stopped between open and the first prompt.
    openReview: (open) =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const lent = yield* Deferred.make<OpenCode2Server.OpenCode2Connection, unknown>();
        yield* input.server
          .withConnection((connection) =>
            Deferred.succeed(lent, connection).pipe(Effect.andThen(Effect.never)),
          )
          .pipe(
            Effect.catch((error) => Deferred.fail(lent, error)),
            Effect.forkIn(scope),
          );
        const runtime = yield* Deferred.await(lent).pipe(
          Effect.flatMap((connection) =>
            OpenCode2Review.open(connection, open).pipe(Effect.provideService(Scope.Scope, scope)),
          ),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        );
        return {
          ...runtime,
          close: runtime.close.pipe(Effect.ensuring(Scope.close(scope, Exit.void))),
        };
      }).pipe(
        Effect.mapError(
          (cause) =>
            new Manager.ProviderSessionOpenError({
              instanceId: open.modelSelection.instanceId,
              providerSessionId: open.providerSessionId,
              cause,
            }),
        ),
      ),
  });
  const serverSettings = ServerSettings.layerTest({
    providerInstances: {
      [INSTANCE_ID]: {
        driver: "opencode",
        enabled: true,
        config: { binaryPath: BINARY_PATH },
      },
    },
  });
  const qualification = (role: C.ReviewRole): ProviderReview.ReviewQualification => ({
    driver: OPENCODE_DRIVER,
    runtimeVersion: input.runtimeVersion,
    model: input.model,
    role,
    profileId: PROFILE_ID,
    evidenceId: decodeReviewConfigurationId("e2e-live-qualification"),
  });
  const qualifications = Layer.succeed(ProviderReview.ReviewQualifications, [
    qualification("discovery"),
    qualification("investigation"),
    qualification("challenge"),
    qualification("reporting"),
  ]);
  const preparation = Layer.succeed(PreparationConfiguration.PreparationConfiguration, {
    resolve: (execution) => Effect.succeed(PreparationRig.qualified(execution)),
    declarations: () => Effect.succeed([]),
  });
  const environment = Layer.mergeAll(
    NodeServices.layer,
    Layer.succeed(SqlClient.SqlClient, input.sql),
    ServerConfig.layerTest(NodeProcess.cwd(), { prefix: input.statePrefix }),
    serverSettings,
    Layer.mock(Instances.ProviderInstanceRegistry)({
      getInstance: (id) => Effect.succeed(id === INSTANCE_ID ? instance : undefined),
      listInstances: Effect.succeed([instance]),
    }),
    Layer.mock(Auth.EnvironmentAuth)({}),
    Layer.succeed(Settings.CredentialAccess, makeCredentialAccess()),
    Layer.succeed(Settings.ActiveProjects, {
      get: (projectId) =>
        Effect.succeed(
          projectId === PROJECT_ID ? { path: input.repositoryRoot, active: true } : null,
        ),
    }),
    preparation,
    Layer.succeed(Scanner.ScannerProcessIO, makeScannerIO()),
    qualifications,
    manager,
    registry,
    Layer.succeed(HostProcessPlatform, "darwin"),
    Layer.succeed(HostProcessEnvironment, {
      HOME: NodeProcess.env.HOME ?? NodeOS.homedir(),
      PATH: NodeProcess.env.PATH,
    }),
    Application.sourceReaderLayer,
    ReviewResponses.httpLayer,
    ReviewMessages.httpLayer,
    ReviewChat.httpLayer,
    ReviewNative.unverifiedPolicyLayer,
    ReviewNative.nodeProcessLayer,
  );
  return Application.layer.pipe(Layer.provide(environment));
};

const ownerPrincipal = C.EnvironmentAuthenticatedPrincipal.of({
  sessionId: OWNER_SESSION_ID,
  subject: "e2e-review-owner",
  method: "bearer-access-token",
  scopes: new Set<C.AuthEnvironmentScope>(["access:write"]),
});

const reviewPrincipal = (repositoryId: string): C.ReviewPrincipal =>
  decodeReviewPrincipal({
    id: "e2e-review-owner",
    repositories: [repositoryId],
    scopes: ["create", "read", "cancel", "evidence"],
  });

describe("end-to-end live bootstrap", () => {
  it("skips without the flag and refuses invalid opt-ins before acquisition", () => {
    const valid = {
      [E2E_FLAG]: "1",
      [ROOT_FLAG]: `${SCRATCH_PARENT}/run-e2e-valid`,
      REVIEW_WORKER_IMAGE: `sha256:${"a".repeat(64)}`,
    };
    expect(decodeBootstrap({})).toBeUndefined();
    for (const value of ["", "0", "true", "1\n"])
      expect(() => decodeBootstrap({ ...valid, [E2E_FLAG]: value })).toThrow(
        "INVALID_E2E_LIVE_OPT_IN",
      );
    expect(() => decodeBootstrap({ ...valid, T3_OPENCODE_PROBE_FREE_MODEL: "unknown" })).toThrow(
      "INVALID_FREE_MODEL",
    );
    expect(() => decodeBootstrap({ ...valid, [ROOT_FLAG]: "/tmp/run-e2e" })).toThrow(
      "INVALID_RUN_ROOT",
    );
    expect(() => decodeBootstrap({ ...valid, REVIEW_WORKER_IMAGE: "sha256:short" })).toThrow(
      "INVALID_WORKER_IMAGE",
    );
    expect(() => decodeBootstrap({ ...valid, REVIEW_DOCKER_HOST: "tcp://localhost:2375" })).toThrow(
      "INVALID_DOCKER_HOST",
    );
    expect(() => decodeBootstrap({ ...valid, T3_OPENCODE_MODEL_PROMPT: "override" })).toThrow(
      "UNSUPPORTED_BOOTSTRAP",
    );
    for (const fixture of [GLM_FIXTURE, DEEPSEEK_FIXTURE, OPENROUTER_FIXTURE, FLINT_FIXTURE]) {
      expect(
        decodeBootstrap({ ...valid, T3_OPENCODE_PROBE_FREE_MODEL: fixture.id })?.fixture,
      ).toEqual(fixture);
    }
    expect(decodeBootstrap(valid)?.fixture).toEqual(GLM_FIXTURE);
    expect(decodeBootstrap(valid)?.scenario).toBe("ownership");
    for (const scenario of SCENARIOS)
      expect(decodeBootstrap({ ...valid, [SCENARIO_FLAG]: scenario })?.scenario).toBe(scenario);
    for (const value of ["", "Ownership", "protection", "current_defect", "current-defect\n"])
      expect(() => decodeBootstrap({ ...valid, [SCENARIO_FLAG]: value })).toThrow(
        "INVALID_E2E_SCENARIO",
      );
  });
});

describe("end-to-end throwaway repository", () => {
  it("builds exactly two commits with only the export ownership check removed", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-e2e-repo-"));
    try {
      const repository = buildThrowawayRepository(directory);
      expect(repository.changedPaths).toEqual(["server.mjs"]);
      expect(repository.baseCommit).not.toBe(repository.headCommit);
      const removed = repository.vulnerableDiff
        .split("\n")
        .filter((line) => line.startsWith("-") && line.includes("note.owner !== user"));
      expect(removed).toHaveLength(1);
      expect(repository.vulnerableDiff).toContain("export:");
      expect(
        NodeChildProcess.execFileSync("/usr/bin/git", ["rev-list", "--count", "HEAD"], {
          cwd: directory,
          encoding: "utf8",
        }).trim(),
      ).toBe("2");
      const baseSource = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.baseCommit}:server.mjs`],
        { cwd: directory, encoding: "utf8" },
      );
      const headSource = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.headCommit}:server.mjs`],
        { cwd: directory, encoding: "utf8" },
      );
      expect(baseSource.split("note.owner !== user")).toHaveLength(3);
      expect(headSource.split("note.owner !== user")).toHaveLength(2);
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });

  it("protection-only changes only the test and keeps the production file identical", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-e2e-repo-"));
    try {
      const repository = buildThrowawayRepository(directory, "protection-only");
      expect(repository.scenario).toBe("protection-only");
      expect(repository.changedPaths).toEqual([SCENARIO_TEST_PATH]);
      expect(repository.requirement).toMatchObject({ id: "R1", path: SCENARIO_REQUIREMENT_PATH });
      expect(repository.vulnerableDiff).toContain("-  expect(readNote(");
      expect(repository.vulnerableDiff).toContain("status: 403");
      expect(
        NodeChildProcess.execFileSync("/usr/bin/git", ["rev-list", "--count", "HEAD"], {
          cwd: directory,
          encoding: "utf8",
        }).trim(),
      ).toBe("2");
      const baseProduction = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.baseCommit}:${SCENARIO_PRODUCTION_PATH}`],
        { cwd: directory, encoding: "utf8" },
      );
      const headProduction = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.headCommit}:${SCENARIO_PRODUCTION_PATH}`],
        { cwd: directory, encoding: "utf8" },
      );
      expect(headProduction).toBe(baseProduction);
      expect(baseProduction).toContain("note.owner !== user");
      const baseTest = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.baseCommit}:${SCENARIO_TEST_PATH}`],
        { cwd: directory, encoding: "utf8" },
      );
      const headTest = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.headCommit}:${SCENARIO_TEST_PATH}`],
        { cwd: directory, encoding: "utf8" },
      );
      expect(baseTest).toContain("status: 403");
      expect(headTest).not.toContain("status: 403");
      expect(headTest).toContain("toHaveProperty");
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });

  it("current-defect removes the production check and weakens the test", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-e2e-repo-"));
    try {
      const repository = buildThrowawayRepository(directory, "current-defect");
      expect(repository.scenario).toBe("current-defect");
      expect(repository.changedPaths).toEqual([SCENARIO_PRODUCTION_PATH, SCENARIO_TEST_PATH]);
      expect(repository.requirement).toMatchObject({ id: "R1", path: SCENARIO_REQUIREMENT_PATH });
      const removed = repository.vulnerableDiff.split("\n").filter((line) => line.startsWith("-"));
      expect(removed.some((line) => line.includes("note.owner !== user"))).toBe(true);
      expect(removed.some((line) => line.includes("status: 403"))).toBe(true);
      const baseProduction = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.baseCommit}:${SCENARIO_PRODUCTION_PATH}`],
        { cwd: directory, encoding: "utf8" },
      );
      const headProduction = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.headCommit}:${SCENARIO_PRODUCTION_PATH}`],
        { cwd: directory, encoding: "utf8" },
      );
      expect(baseProduction).toContain("note.owner !== user");
      expect(headProduction).not.toContain("note.owner !== user");
      const headTest = NodeChildProcess.execFileSync(
        "/usr/bin/git",
        ["show", `${repository.headCommit}:${SCENARIO_TEST_PATH}`],
        { cwd: directory, encoding: "utf8" },
      );
      expect(headTest).not.toContain("status: 403");
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });
});

describe.runIf(process.env[E2E_FLAG] !== undefined)("opt-in end-to-end live review", () => {
  it.live(
    "runs current and adapted reviews of the same vulnerable commit through the real engine",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const bootstrap = yield* assertOwnedBootstrap(decodeBootstrap(NodeProcess.env));
          // The per-run copy of the Go account database, and SQLite's side files, never outlive the run.
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              for (const suffix of ["", "-wal", "-shm", "-journal"])
                NodeFS.rmSync(NodePath.join(bootstrap.root, `go-account.db${suffix}`), {
                  force: true,
                });
            }),
          );
          const repositoryRoot = NodePath.join(bootstrap.root, "repository");
          const repository = buildThrowawayRepository(repositoryRoot, bootstrap.scenario);
          const repositoryPhysical = NodeFS.realpathSync(repositoryRoot);

          const server = yield* makeOpenCodeServer(bootstrap);
          const catalog = yield* server.withConnection((connection) =>
            Effect.gen(function* () {
              const location = {
                directory: AbsolutePath.make(NodePath.join(bootstrap.root, "location")),
              };
              const listed = yield* connection.client.model
                .list({ location })
                .pipe(Effect.timeout("30 seconds"));
              expect(listed.location.directory).toBe(location.directory);
              const model = bootstrap.goAccount
                ? selectGoModel(listed.data, bootstrap.fixture)
                : selectFreeModel(listed.data, bootstrap.fixture);
              return {
                version: connection.version,
                model: fixtureModel(bootstrap.fixture),
                providerID: model.providerID,
                id: model.id,
                name: model.name,
              };
            }),
          );
          expect(catalog.version).toBe(OPENCODE_VERSION);

          const sqliteFile = NodePath.join(bootstrap.root, "review.sqlite");
          const sqlContext = yield* Layer.build(NodeSqliteClient.layer({ filename: sqliteFile }));
          const sql = Context.get(sqlContext, SqlClient.SqlClient);
          yield* runMigrations().pipe(Effect.provideService(SqlClient.SqlClient, sql));

          const graph = yield* Layer.build(
            makeApplicationLayer({
              sql,
              repositoryRoot: repositoryPhysical,
              server,
              runtimeVersion: catalog.version,
              model: catalog.model,
              statePrefix: "t3-e2e-review-state-",
            }),
          );
          const engine = Context.get(graph, Engine.AutomatedReviewService);
          const store = Context.get(graph, Store.ReviewStore);
          const settings = Context.get(graph, Settings.ReviewSettingsService);
          const coverageContext = yield* Layer.build(
            CoverageLedger.layer.pipe(Layer.provide(Layer.succeed(SqlClient.SqlClient, sql))),
          );
          const coverage = Context.get(coverageContext, CoverageLedger.CoverageLedger);
          const asOwner = <A, E>(
            effect: Effect.Effect<A, E, C.EnvironmentAuthenticatedPrincipal>,
          ) =>
            effect.pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, ownerPrincipal));

          yield* asOwner(settings.activateSources());
          const registered = yield* asOwner(
            settings.registerRepository({
              projectId: PROJECT_ID,
              untrackedPaths: [],
              capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
            }),
          );
          // A requirement is only continuing when its complete registered document is identical
          // at the base and submitted commits; the scenario keeps requirements.json unchanged.
          if (repository.requirement)
            yield* asOwner(
              settings.saveSource({
                repositoryId: registered.id,
                sourceId: decodeReviewConfigurationId(repository.requirement.source),
                expectedVersion: 0,
                path: repository.requirement.path,
              }),
            );
          const requirements =
            repository.requirement === null
              ? []
              : [
                  {
                    id: repository.requirement.id,
                    source: repository.requirement.source,
                    revision: repository.headCommit,
                    digest: sha256(repository.requirement.text),
                    text: repository.requirement.text,
                  },
                ];
          const connection = yield* asOwner(
            settings.saveConnection({
              kind: "t3-provider",
              providerInstanceId: INSTANCE_ID,
              reviewProfileId: PROFILE_ID,
              nativeContract: "native-trusted-host-v1",
              label: "E2E OpenCode",
            }),
          );
          const executionId = yield* asOwner(
            settings.saveExecution({
              schemaVersion: 2,
              runtime: {
                imageId: bootstrap.imageId,
                dockerPath: bootstrap.dockerPath,
                dockerHost: bootstrap.dockerHost,
              },
              preparation: { registry: "https://registry.npmjs.org/", commands: [] },
              scripts: false,
              secretPreparation: {
                mode: "trusted-static-host-v1",
                installationId: "synthetic-installation",
                rulesId: "synthetic-rules",
                modelInputPolicy: "closed-model-text-v1",
                trustAcknowledgement: {
                  contractId: "trusted-host-secret-preparation-v1",
                  contractDigest: PreparationConfiguration.trustedHostPreparationContractDigest,
                },
              },
            }),
          );
          const route = {
            connectionId: connection.id,
            model: catalog.model,
            options: {},
            nativeContract: "native-trusted-host-v1" as const,
            fallback: null,
          };
          // The app's detailed-review ceilings (ReviewStore.effectiveLimits), so a live run
          // measures what a developer's detailed review is allowed to do.
          const limits = {
            jobMs: 1_200_000,
            taskMs: 420_000,
            checkMs: 60_000,
            preparationMs: 240_000,
            modelRequests: 24,
            interventionsPerCandidate: 4,
          };
          const saveProfile = (id: C.ProfileId, securityMethod: "current" | "adapted") =>
            asOwner(
              settings.saveProfile({
                id,
                expectedVersion: 0,
                executionId,
                securityMethod,
                routes: {
                  discovery: route,
                  investigation: route,
                  challenge: route,
                  reporting: route,
                },
                limits,
              }),
            );
          const currentProfile = yield* saveProfile(
            C.ProfileId.make("e2e-live-current"),
            "current",
          );
          const adaptedProfile = yield* saveProfile(
            C.ProfileId.make("e2e-live-adapted"),
            "adapted",
          );
          const principal = reviewPrincipal(registered.id);

          const run = (label: string, profile: C.SavedReviewProfile) =>
            Effect.gen(function* () {
              const startedAt = Date.now();
              const job = yield* engine.create(
                {
                  repositoryId: registered.id,
                  mode: "detailed",
                  input: {
                    kind: "committed",
                    baseRef: repository.baseCommit,
                    headRef: repository.headCommit,
                  },
                  profileId: profile.id,
                  profileVersion: profile.version,
                  requirements,
                  exclusions: [],
                  limits: null,
                  targetProfileId: null,
                  nativeContractIntent: "native-trusted-host-v1",
                },
                principal,
                `e2e-live-${label}-${startedAt}`,
              );
              const waitMs = Store.effectiveLimits(job).jobMs + CLEANUP_GRACE_MS;
              const drained = yield* engine.drain().pipe(Effect.timeoutOption(waitMs));
              if (Option.isNone(drained))
                return yield* Effect.fail(
                  new Error(`E2E_DRAIN_TIMEOUT: ${label} exceeded ${String(waitMs)}ms`),
                );
              const finishedAt = Date.now();
              const inspected = yield* engine.inspect(job.id, principal);
              if (!["completed", "partial"].includes(inspected.state))
                return yield* Effect.fail(
                  new Error(`E2E_TERMINAL_STATE: ${label} ended as ${inspected.state}`),
                );
              const events = yield* store.events(job.id);
              const observations = yield* store.listObservations(job.id);
              const managed = new Set(observations.map((observation) => observation.id));
              const decisions = yield* engine.findings(job.id, principal);
              for (const decision of decisions) {
                for (const id of decision.observationIds)
                  if (!managed.has(id))
                    return yield* Effect.fail(
                      new Error(`E2E_UNMANAGED_OBSERVATION: ${label} ${id}`),
                    );
                if (
                  [
                    "Reproduced regression",
                    "Reproduced requirement violation",
                    "Observed loss of test protection",
                  ].includes(decision.evidenceState) &&
                  decision.observationIds.length === 0
                )
                  return yield* Effect.fail(
                    new Error(`E2E_EVIDENCE_WITHOUT_OBSERVATION: ${label} ${decision.findingId}`),
                  );
              }
              const protectionAssessments: Array<{
                findingId: string;
                kind: C.ProtectionKind;
                limitations: ReadonlyArray<string>;
                interventionCount: number;
              }> = [];
              if (PROTECTION_SCENARIOS.some((scenario) => scenario === bootstrap.scenario)) {
                const candidates = yield* store.listCandidates(job.id);
                const protectionCandidates = candidates.filter(
                  (candidate) => candidate.type === "test_protection_loss",
                );
                if (protectionCandidates.length === 0)
                  return yield* Effect.fail(new Error(`E2E_NO_PROTECTION_CANDIDATE: ${label}`));
                const submittedSnapshot = yield* store.getSnapshot(job.snapshotId);
                if (!submittedSnapshot)
                  return yield* Effect.fail(new Error(`E2E_SUBMITTED_SNAPSHOT_MISSING: ${label}`));
                const submittedProductionDigest =
                  TestIntervention.productionDigest(submittedSnapshot);
                const expectedKind: C.ProtectionKind =
                  bootstrap.scenario === "protection-only" ? "protection_only" : "current_defect";
                for (const candidate of protectionCandidates) {
                  const artifact = yield* store.getArtifact(
                    ProtectionInvestigator.assessmentArtifactId(job.id, candidate.id),
                  );
                  if (!artifact || artifact.kind !== "protection-assessment")
                    return yield* Effect.fail(
                      new Error(`E2E_PROTECTION_ASSESSMENT_MISSING: ${label} ${candidate.id}`),
                    );
                  const assessment = yield* decodeProtectionAssessment(artifact.content).pipe(
                    Effect.mapError(
                      () =>
                        new Error(`E2E_PROTECTION_ASSESSMENT_INVALID: ${label} ${candidate.id}`),
                    ),
                  );
                  if (
                    assessment.kind !== expectedKind &&
                    !(assessment.kind === "inconclusive" && assessment.limitations.length > 0)
                  )
                    return yield* Effect.fail(
                      new Error(
                        `E2E_PROTECTION_KIND_UNSUPPORTED: ${label} ${candidate.id} ${assessment.kind}`,
                      ),
                    );
                  if (
                    !events.some(
                      (event) =>
                        event.type === "finding.protection" &&
                        event.payload.findingId === candidate.id &&
                        event.payload.kind === assessment.kind,
                    )
                  )
                    return yield* Effect.fail(
                      new Error(`E2E_PROTECTION_EVENT_MISSING: ${label} ${candidate.id}`),
                    );
                  if (
                    assessment.kind === expectedKind &&
                    (assessment.observationIds.length === 0 ||
                      assessment.interventionArtifactIds.length === 0)
                  )
                    return yield* Effect.fail(
                      new Error(`E2E_PROTECTION_EVIDENCE_MISSING: ${label} ${candidate.id}`),
                    );
                  // Test-only comparisons must keep the submitted production digest; only the
                  // test overlay may differ from the reviewed source.
                  for (const interventionId of assessment.interventionArtifactIds) {
                    const intervention = yield* store.getArtifact(interventionId);
                    if (!intervention || intervention.kind !== "test-intervention")
                      return yield* Effect.fail(
                        new Error(`E2E_TEST_INTERVENTION_MISSING: ${label} ${interventionId}`),
                      );
                    const variant = yield* decodeManagedTestVariant(intervention.content).pipe(
                      Effect.mapError(
                        () =>
                          new Error(`E2E_TEST_INTERVENTION_INVALID: ${label} ${interventionId}`),
                      ),
                    );
                    if (variant.productionDigest !== submittedProductionDigest)
                      return yield* Effect.fail(
                        new Error(
                          `E2E_TEST_INTERVENTION_PRODUCTION_DRIFT: ${label} ${interventionId}`,
                        ),
                      );
                  }
                  protectionAssessments.push({
                    findingId: String(candidate.id),
                    kind: assessment.kind,
                    limitations: [...assessment.limitations],
                    interventionCount: assessment.interventionArtifactIds.length,
                  });
                }
              }
              const jsonExport = yield* engine.export(job.id, principal, "json");
              const markdownExport = yield* engine.export(job.id, principal, "markdown");
              const report = JSON.parse(jsonExport.content) as {
                readonly findings: ReadonlyArray<{
                  readonly candidate: { readonly id: string; readonly claim: string };
                  readonly decision: {
                    readonly findingId: string;
                    readonly evidenceState: C.EvidenceState;
                    readonly observationIds: ReadonlyArray<string>;
                  } | null;
                }>;
                readonly limitations: ReadonlyArray<string>;
                readonly securityCoverage?: {
                  readonly units: ReadonlyArray<unknown>;
                  readonly closedReason: string | null;
                };
              };
              const decisionById = new Map(
                decisions.map((decision) => [String(decision.findingId), decision] as const),
              );
              // A partial review may leave a finding undecided, but only with recorded limits.
              const undecided = report.findings.filter((finding) => !finding.decision);
              if (undecided.length > 0 && report.limitations.length === 0)
                throw new Error(
                  `E2E_UNDECIDED_FINDING_WITHOUT_LIMITATION: ${label} ${undecided[0]!.candidate.id}`,
                );
              const reportFindings = report.findings.flatMap((finding) => {
                const decision = finding.decision;
                if (!decision) return [];
                const recorded = decisionById.get(decision.findingId);
                if (!recorded || recorded.evidenceState !== decision.evidenceState)
                  throw new Error(`E2E_FINDING_STATE_MISMATCH: ${label} ${decision.findingId}`);
                if (!markdownExport.content.includes(decision.findingId))
                  throw new Error(`E2E_MARKDOWN_FINDING_MISSING: ${label} ${decision.findingId}`);
                if (!markdownExport.content.includes(decision.evidenceState))
                  throw new Error(`E2E_MARKDOWN_STATE_MISSING: ${label} ${decision.findingId}`);
                return [
                  {
                    findingId: decision.findingId,
                    claim: finding.candidate.claim,
                    evidenceState: decision.evidenceState,
                    observationIds: [...decision.observationIds],
                  },
                ];
              });
              const limited = events.filter((event) => event.type.endsWith(".limited"));
              if (reportFindings.length === 0 && limited.length === 0)
                return yield* Effect.fail(new Error(`E2E_NO_FINDING_OR_LIMITATION: ${label}`));
              const coverageState =
                profile.securityMethod === "adapted" ? yield* coverage.read(job.id) : null;
              if (profile.securityMethod === "adapted") {
                if (
                  bootstrap.scenario === "http-hidden-defect" &&
                  !coverageState?.units.some((unit) => unit.surface === "GET /notes/:id")
                )
                  return yield* Effect.fail(new Error(`E2E_HTTP_COVERAGE_EMPTY: ${label}`));
                if (!report.securityCoverage)
                  return yield* Effect.fail(new Error(`E2E_COVERAGE_SECTION_MISSING: ${label}`));
                if (!events.some((event) => event.type === "security.planned"))
                  return yield* Effect.fail(new Error(`E2E_COVERAGE_LEDGER_MISSING: ${label}`));
                if (!markdownExport.content.includes("## Security coverage"))
                  return yield* Effect.fail(new Error(`E2E_MARKDOWN_COVERAGE_MISSING: ${label}`));
              }
              return {
                label,
                securityMethod: profile.securityMethod,
                profileId: profile.id,
                profileVersion: profile.version,
                jobId: job.id,
                state: inspected.state,
                startedAt: new Date(startedAt).toISOString(),
                finishedAt: new Date(finishedAt).toISOString(),
                durationMs: finishedAt - startedAt,
                modelRequests: events.filter((event) => event.type === "model.request-reserved")
                  .length,
                findings: reportFindings,
                protection: protectionAssessments,
                limitations: [
                  ...new Set([
                    ...report.limitations,
                    ...limited.map(
                      (event) => `${event.type}: ${String(event.payload.code ?? "unavailable")}`,
                    ),
                  ]),
                ],
                coverage: coverageState
                  ? {
                      unitCount: coverageState.units.length,
                      closedReason: coverageState.closedReason,
                    }
                  : null,
              };
            });

          const current = yield* run("current", currentProfile);
          const adapted = yield* run("adapted", adaptedProfile);
          const summary = {
            schemaVersion: 1,
            binary: { path: BINARY_PATH, version: catalog.version },
            model: {
              providerID: catalog.providerID,
              id: catalog.id,
              name: catalog.name,
            },
            image: {
              imageId: bootstrap.imageId,
              dockerPath: bootstrap.dockerPath,
              dockerHost: bootstrap.dockerHost,
            },
            repository: {
              root: repositoryPhysical,
              scenario: repository.scenario,
              baseCommit: repository.baseCommit,
              headCommit: repository.headCommit,
              changedPaths: repository.changedPaths,
              requirement:
                repository.requirement === null
                  ? null
                  : {
                      id: repository.requirement.id,
                      source: repository.requirement.source,
                      path: repository.requirement.path,
                    },
            },
            runs: [current, adapted],
          };
          const summaryPath = NodePath.join(bootstrap.root, "run-summary.json");
          yield* Effect.sync(() => {
            NodeFS.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, {
              mode: 0o600,
              flag: "wx",
            });
            console.log(`[e2e-live] run summary: ${summaryPath}`);
          });
          expect(summary.runs).toHaveLength(2);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
    LIVE_TIMEOUT_MS,
  );
});
