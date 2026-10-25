/** Opt-in binding/control/host observation only. This file never submits model or source work. */
import * as NodeURL from "node:url";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodeProcess from "node:process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AbsolutePath, Session } from "@opencode/client/effect";
import * as C from "@t3tools/contracts";
import { HostProcessArchitecture, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import { DateTime, Effect, Exit, Fiber, FileSystem, Layer, Path, Schema, Scope } from "effect";
import * as PlatformError from "effect/PlatformError";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/unstable/http";
import * as OpenCode2Client from "../../provider/opencode2/OpenCode2Client.ts";
import * as OpenCode2Server from "../../provider/opencode2/OpenCode2Server.ts";
import * as OpenCodeRuntime from "../../provider/opencodeRuntime.ts";
import * as OpenCodeServerLedger from "../../provider/OpenCodeServerLedger.ts";
import * as OpenCode2Review from "../../orchestration-v2/Adapters/OpenCode2Review.ts";
import * as Review from "../../orchestration-v2/ProviderReview.ts";
import * as Host from "./ReviewMcpHost.ts";
import * as Runner from "./ReviewRunner.ts";
import { toolDefinitions } from "./ReviewToolDefinitions.ts";

const FLAG = "T3_OPENCODE_ZERO_MODEL_PREFLIGHT";
const ROOT = "T3_OPENCODE_PREFLIGHT_ROOT";
const BINARY = "T3_OPENCODE_PREFLIGHT_BINARY";
const BINARY_PATH = "/opt/homebrew/bin/opencode";
const SCRATCH_PARENT = NodeURL.fileURLToPath(
  new URL(
    "../../../../../../.superpowers/sdd/t3-provider-review-bridge-plan/opencode-runtime-preflight-runs",
    import.meta.url,
  ),
);
const MODEL_NAME = "GLM-5.3-Flash Free";
const HTTP_LIMIT = 32;
const CONTROL_HTTP_LIMIT = 20;
const CLEANUP_HTTP_LIMIT = 12;
const NATIVE_REALPATH = "/opt/homebrew/lib/node_modules/@opencode/cli/bin/opencode.exe";
const NATIVE_SHA256 = "d8a65dd253dbea759ae0dd829792ff219b40178c7decffea822430a4d1ccadb3";
const VERSION = "2.1.4";
const CONTROL_MS = 115_000;
const CLEANUP_MS = 60_000;
const EVIDENCE_MS = 5_000;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const SAFE_CONFIG = encodeJson({
  warming: false,
  update: "disable",
  share: "disabled",
  instructions: [],
});
const INSTRUCTIONS_SHA256 = "22d6b69f8d093388aa8bfb74fa36839615304be512c1be2fa4577aea651c9c4e";
const sha256 = (value: NodeCrypto.BinaryLike) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeTask = Schema.decodeUnknownEffect(C.RoleTask);
const decodeCreatedId = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
);
const isReviewModel = Schema.is(C.T3ProviderReviewModel);
class PreflightFailure extends Schema.TaggedError<PreflightFailure>()("PreflightFailure", {
  code: Schema.String,
}) {
  override get message() {
    return this.code;
  }
}
type Bootstrap = { readonly root: string; readonly binaryPath: string };
type CatalogEntry = {
  readonly providerID: string;
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly status: string;
  readonly capabilities: { readonly tools: boolean };
  readonly cost: ReadonlyArray<{
    readonly input: number;
    readonly output: number;
    readonly cache: { readonly read: number; readonly write: number };
  }>;
};
const refuse = (code: string): never => {
  throw new PreflightFailure({ code });
};

/** Decode the opt-in before filesystem, service, process or listener acquisition. */
const decodeBootstrap = (
  environment: Readonly<Record<string, string | undefined>>,
): Bootstrap | undefined => {
  if (environment[FLAG] === undefined) return undefined;
  if (environment[FLAG] !== "1") return refuse("INVALID_OPT_IN");
  if (
    Object.keys(environment).some(
      (key) => key.startsWith("T3_OPENCODE_") && ![FLAG, ROOT, BINARY].includes(key),
    )
  )
    return refuse("UNSUPPORTED_BOOTSTRAP");
  const root = environment[ROOT];
  if (
    !root ||
    !root.startsWith(`${SCRATCH_PARENT}/`) ||
    !/^run-[A-Za-z0-9_-]{1,80}$/.test(root.slice(SCRATCH_PARENT.length + 1))
  )
    return refuse("INVALID_RUN_ROOT");
  if (environment[BINARY] !== BINARY_PATH) return refuse("INVALID_BINARY_PATH");
  return { root, binaryPath: BINARY_PATH };
};

/** A free-looking name is insufficient: every declared token/cache tier must explicitly be zero. */
const selectFreeModel = <T extends CatalogEntry>(models: ReadonlyArray<T>): T => {
  const matches = models.filter((model) => model.name === MODEL_NAME);
  const model = matches[0];
  if (
    matches.length !== 1 ||
    !model ||
    !model.enabled ||
    !["alpha", "beta", "active"].includes(model.status) ||
    !model.capabilities.tools ||
    model.cost.length === 0 ||
    !model.cost.every((cost) =>
      [cost.input, cost.output, cost.cache.read, cost.cache.write].every(
        (price) => Number.isFinite(price) && price === 0,
      ),
    )
  )
    return refuse("FREE_TOOL_MODEL_UNAVAILABLE");
  return model;
};

/** Decorate the canonical client; execution/source routes never reach its HTTP transport. */
const makeRequestGuard = () => {
  let origin: string | undefined;
  let requests = 0;
  let controlRequests = 0;
  let cleanupRequests = 0;
  let cleaning = false;
  const once = new Set<string>();
  const loopback = (value: string) => {
    const url = new URL(value);
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      url.username ||
      url.password ||
      url.hash
    )
      return refuse("INVALID_SERVER_IDENTITY");
    return url;
  };
  return {
    beginCleanup: () => {
      cleaning = true;
    },
    setOrigin: (value: string) => {
      const url = loopback(value);
      if (url.pathname !== "/" || url.search || (origin !== undefined && origin !== url.origin))
        return refuse("INVALID_SERVER_IDENTITY");
      origin = url.origin;
    },
    accept: (method: string, value: string) => {
      const url = loopback(value);
      const path = url.pathname;
      if (!origin || url.origin !== origin) return refuse("UNOWNED_HTTP_ORIGIN");
      const allowed =
        (method === "GET" &&
          [
            "/api/info",
            "/api/model",
            "/api/event",
            "/api/session",
            "/api/session/active",
            "/api/mcp",
          ].includes(path)) ||
        (method === "POST" && path === "/api/session") ||
        (method === "GET" &&
          /^\/api\/session\/ses_[A-Za-z0-9_]+(?:\/(?:inbox|permission|form))?$/.test(path)) ||
        (method === "DELETE" && /^\/api\/session\/ses_[A-Za-z0-9_]+$/.test(path)) ||
        (method === "POST" && /^\/api\/session\/ses_[A-Za-z0-9_]+\/interrupt$/.test(path)) ||
        (method === "GET" &&
          /^\/api\/experimental\/session\/ses_[A-Za-z0-9_]+\/instructions\/entries$/.test(path)) ||
        (method === "PUT" &&
          /^\/api\/experimental\/session\/ses_[A-Za-z0-9_]+\/instructions\/entries\/t3-review$/.test(
            path,
          )) ||
        (["PUT", "DELETE"].includes(method) &&
          /^\/api\/experimental\/mcp\/t3_review_[A-Za-z0-9_]+$/.test(path));
      const single =
        path === "/api/event" ||
        (method === "POST" && path === "/api/session") ||
        (method === "PUT" && path.startsWith("/api/experimental/mcp/"));
      const key = path === "/api/event" ? "events" : path === "/api/session" ? "create" : "mcp";
      const cleanupAllowed =
        (method === "GET" && ["/api/session/active", "/api/mcp"].includes(path)) ||
        (method === "GET" &&
          /^\/api\/session\/ses_[A-Za-z0-9_]+(?:\/(?:inbox|permission|form))?$/.test(path)) ||
        (method === "DELETE" && /^\/api\/session\/ses_[A-Za-z0-9_]+$/.test(path)) ||
        (method === "POST" && /^\/api\/session\/ses_[A-Za-z0-9_]+\/interrupt$/.test(path)) ||
        (method === "DELETE" && /^\/api\/experimental\/mcp\/t3_review_[A-Za-z0-9_]+$/.test(path));
      if (
        !allowed ||
        requests >= HTTP_LIMIT ||
        (single && once.has(key)) ||
        (cleaning
          ? !cleanupAllowed || cleanupRequests >= CLEANUP_HTTP_LIMIT
          : controlRequests >= CONTROL_HTTP_LIMIT)
      )
        return refuse("HTTP_SCOPE_OR_BUDGET");
      if (single) once.add(key);
      requests++;
      if (cleaning) cleanupRequests++;
      else controlRequests++;
    },
    count: () => requests,
    phaseCounts: () => ({ control: controlRequests, cleanup: cleanupRequests }),
  };
};

/** Inspect after canonical URL/auth construction and delegate the permitted response effect unchanged. */
const guardNativeHttp = (
  client: HttpClient.HttpClient,
  inspect: (request: HttpClientRequest.HttpClientRequest) => void,
) =>
  HttpClient.transform(client, (response, request) =>
    Effect.try({
      try: () => inspect(request),
      catch: () =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            description: "Preflight request refused locally.",
          }),
        }),
    }).pipe(Effect.andThen(response)),
  );

describe("zero-model preflight pure launch guards", () => {
  const valid = { [FLAG]: "1", [ROOT]: `${SCRATCH_PARENT}/run-approval`, [BINARY]: BINARY_PATH };
  const free = {
    providerID: "opencode",
    id: "exact-catalog-id",
    name: MODEL_NAME,
    enabled: true,
    status: "active",
    capabilities: { tools: true },
    cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
  };

  it("does not enable native acquisition from a binary or root alone", () => {
    expect(decodeBootstrap({ [BINARY]: BINARY_PATH, [ROOT]: valid[ROOT] })).toBeUndefined();
  });
  it("accepts only the exact opt-in and owned run location", () => {
    expect(decodeBootstrap(valid)).toEqual({ root: valid[ROOT], binaryPath: BINARY_PATH });
  });
  it.each(["", "0", "true", "1\n"])("rejects invalid opt-in %j before acquisition", (flag) => {
    expect(() => decodeBootstrap({ ...valid, [FLAG]: flag })).toThrow();
  });
  it.each([
    { [ROOT]: "/tmp/run-approval" },
    { [ROOT]: `${SCRATCH_PARENT}/../run-approval` },
    { [ROOT]: `${SCRATCH_PARENT}/run-approval/nested` },
    { [ROOT]: `${SCRATCH_PARENT}/run-approval/` },
    { [ROOT]: undefined },
    { [BINARY]: "opencode" },
    { [BINARY]: "/other/opencode" },
    { T3_OPENCODE_PREFLIGHT_SERVER_URL: "http://127.0.0.1:4096" },
    { T3_OPENCODE_PREFLIGHT_ENV: "{}" },
    { T3_OPENCODE_PREFLIGHT_HTTP_LIMIT: "100" },
  ])("refuses unsupported bootstrap input %j", (change) => {
    expect(() => decodeBootstrap({ ...valid, ...change })).toThrow();
  });
  it("retains the unique exact catalog identity", () => {
    expect(selectFreeModel([{ ...free, name: "unrelated" }, free])).toBe(free);
  });
  it.each(
    [
      [],
      [{ ...free, name: "GLM-5.3-Flash" }],
      [free, free],
      [{ ...free, enabled: false }],
      [{ ...free, status: "deprecated" }],
      [{ ...free, capabilities: { tools: false } }],
      [{ ...free, cost: [] }],
      [{ ...free, cost: [...free.cost, { input: 0, output: 0, cache: { read: 0, write: 1 } }] }],
      [{ ...free, cost: [{ input: Number.NaN, output: 0, cache: { read: 0, write: 0 } }] }],
    ].map((models) => ({ models })),
  )("refuses absent, ambiguous or nonfree tool catalog %j", ({ models }) => {
    expect(() => selectFreeModel(models)).toThrow("FREE_TOOL_MODEL_UNAVAILABLE");
  });
  it("requires captured loopback identity before allowing HTTP", () => {
    const guard = makeRequestGuard();
    expect(() => guard.accept("GET", "http://127.0.0.1:4096/api/info")).toThrow();
  });
  it.each([
    ["POST", "/api/session/ses_owned/prompt"],
    ["POST", "/api/session/ses_owned/generate"],
    ["POST", "/api/session/ses_owned/command"],
    ["POST", "/api/session/ses_owned/shell"],
    ["POST", "/api/experimental/session/ses_owned/skill"],
    ["POST", "/api/session/ses_owned/synthetic"],
    ["GET", "/api/file"],
    ["POST", "/api/session/ses_owned/background"],
  ])("blocks execution/source route %s %s locally", (method, path) => {
    const guard = makeRequestGuard();
    guard.setOrigin("http://127.0.0.1:4096");
    expect(() => guard.accept(method, `http://127.0.0.1:4096${path}`)).toThrow();
    expect(guard.count()).toBe(0);
  });
  it("rejects credentials, other origins and nonloopback capture", () => {
    const guard = makeRequestGuard();
    expect(() => guard.setOrigin("http://localhost:4096")).toThrow();
    guard.setOrigin("http://127.0.0.1:4096");
    expect(() => guard.accept("GET", "http://127.0.0.1:4097/api/info")).toThrow();
    expect(() => guard.accept("GET", "http://user:secret@127.0.0.1:4096/api/info")).toThrow();
  });
  it("reserves 12 of 32 native requests for cleanup", () => {
    const guard = makeRequestGuard();
    guard.setOrigin("http://127.0.0.1:4096");
    Array.from({ length: CONTROL_HTTP_LIMIT }, () =>
      guard.accept("GET", "http://127.0.0.1:4096/api/info"),
    );
    expect(() => guard.accept("GET", "http://127.0.0.1:4096/api/info")).toThrow();
    guard.beginCleanup();
    Array.from({ length: CLEANUP_HTTP_LIMIT }, () =>
      guard.accept("GET", "http://127.0.0.1:4096/api/session/ses_owned"),
    );
    expect(guard.count()).toBe(HTTP_LIMIT);
    expect(() => guard.accept("GET", "http://127.0.0.1:4096/api/session/ses_owned")).toThrow();
  });
  it("seals setup routes when cleanup begins", () => {
    const guard = makeRequestGuard();
    guard.setOrigin("http://127.0.0.1:4096");
    guard.beginCleanup();
    expect(() => guard.accept("GET", "http://127.0.0.1:4096/api/model")).toThrow();
    expect(() => guard.accept("POST", "http://127.0.0.1:4096/api/session")).toThrow();
  });
  it("permits only one event subscription, session creation and MCP registration", () => {
    const guard = makeRequestGuard();
    guard.setOrigin("http://127.0.0.1:4096");
    guard.accept("GET", "http://127.0.0.1:4096/api/event");
    guard.accept("POST", "http://127.0.0.1:4096/api/session");
    guard.accept("PUT", "http://127.0.0.1:4096/api/experimental/mcp/t3_review_owned");
    expect(() => guard.accept("GET", "http://127.0.0.1:4096/api/event")).toThrow();
    expect(() => guard.accept("POST", "http://127.0.0.1:4096/api/session")).toThrow();
    expect(() =>
      guard.accept("PUT", "http://127.0.0.1:4096/api/experimental/mcp/t3_review_owned"),
    ).toThrow();
    expect(guard.count()).toBe(3);
  });
  it.effect("guards the canonical client's completed URL before a synthetic transport", () =>
    Effect.gen(function* () {
      const origin = "http://127.0.0.1:4096";
      const guard = makeRequestGuard();
      guard.setOrigin(origin);
      const inspected: string[] = [];
      const forwarded: string[] = [];
      const transport = HttpClient.make((request) => {
        forwarded.push(request.url);
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              encodeJson({
                version: VERSION,
                pid: 123,
                urls: [origin],
                paths: { tmp: "/owned/tmp" },
              }),
              { headers: { "Content-Type": "application/json" } },
            ),
          ),
        );
      });
      const guarded = guardNativeHttp(transport, (request) => {
        inspected.push(request.url);
        guard.accept(request.method, request.url);
      });
      const client = yield* OpenCode2Client.make.pipe(
        Effect.provideService(HttpClient.HttpClient, guarded),
      );
      const connection = yield* client.connect({
        baseUrl: origin,
        password: "synthetic-preflight-password",
      });
      expect((yield* connection.client.server.info()).version).toBe(VERSION);
      expect(inspected).toEqual([`${origin}/api/info`]);
      expect(forwarded).toEqual(inspected);
      const rejected = yield* guarded.get(`${origin}/api/file`).pipe(Effect.exit);
      expect(Exit.isFailure(rejected)).toBe(true);
      expect(forwarded).toHaveLength(1);
    }),
  );
  it.effect.each([
    { entries: ["opencode"], code: "HOST_POLICY_PRESENT" },
    { entries: ["unrelated"], code: null },
  ])("checks only exact policy-entry membership: %j", ({ entries, code }) =>
    Effect.gen(function* () {
      const fs = FileSystem.makeNoop({ readDirectory: () => Effect.succeed(entries) });
      const outcome = yield* requireAbsent("/Library/Application Support/opencode").pipe(
        Effect.provide(Path.layer),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.result,
      );
      if (code === null) expect(outcome._tag).toBe("Success");
      else {
        expect(outcome._tag).toBe("Failure");
        if (outcome._tag === "Failure") expect(outcome.failure.code).toBe(code);
      }
    }),
  );
  it.effect.each([
    { tag: "NotFound" as const, accepted: true },
    { tag: "PermissionDenied" as const, accepted: false },
    { tag: "Unknown" as const, accepted: false },
  ])("treats parent metadata failure %j conservatively", ({ tag, accepted }) =>
    Effect.gen(function* () {
      const fs = FileSystem.makeNoop({
        readDirectory: () =>
          Effect.fail(
            PlatformError.systemError({ _tag: tag, module: "FileSystem", method: "readDirectory" }),
          ),
      });
      const outcome = yield* requireAbsent("/Library/Application Support/opencode").pipe(
        Effect.provide(Path.layer),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.result,
      );
      expect(outcome._tag === "Success").toBe(accepted);
    }),
  );
});

/** Exact parent metadata membership also detects dangling symlinks; no policy contents are read. */
const requireAbsent = (entry: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const present = yield* fs.readDirectory(path.dirname(entry)).pipe(
      Effect.map((entries) => entries.includes(path.basename(entry))),
      Effect.catchTag("PlatformError", (error) =>
        error.reason._tag === "NotFound"
          ? Effect.succeed(false)
          : Effect.fail(new PreflightFailure({ code: "HOST_POLICY_METADATA_INCONCLUSIVE" })),
      ),
    );
    if (present) return yield* new PreflightFailure({ code: "HOST_POLICY_PRESENT" });
  });

const runPreflight = (bootstrap: Bootstrap) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { root, binaryPath } = bootstrap;
    const locationPath = path.join(root, "location");
    const location = { directory: AbsolutePath.make(locationPath) };
    const guard = makeRequestGuard();
    const stages: string[] = [];
    const acknowledgments: Record<string, string> = {
      providerSessionStopped: "not-acquired",
      sessionRemoved: "not-acquired",
      mcpRemoved: "not-acquired",
      listenerDrain: "not-acquired",
      listenerClosed: "not-acquired",
      serverExit: "not-acquired",
    };
    const observations: Record<string, unknown> = {};
    const owned: { pid?: number; port?: number; sessionID?: string; mcpName?: string } = {};
    let allocated = false;
    let spawns = 0;
    let toolInvocations = 0;
    let blockedRequests = 0;
    let stage = "bootstrap";
    let processHandle: OpenCodeRuntime.OpenCodeServerProcess | undefined;
    let connection: OpenCode2Server.OpenCode2Connection | undefined;
    let runtime: Review.ProviderReviewRuntime | undefined;
    let lease: Host.ReviewMcpLease | undefined;
    const instanceScope = yield* Scope.make();
    const bindingScope = yield* Scope.make();
    const hostScope = yield* Scope.make();
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const attempt = <A, E>(name: string, work: Effect.Effect<A, E>) =>
      work.pipe(
        Effect.timeout("5 seconds"),
        Effect.exit,
        Effect.map((result) => {
          acknowledgments[name] = Exit.isSuccess(result) ? "acknowledged" : "unknown";
          if (Exit.isFailure(result)) stages.push(`${name}_UNKNOWN`);
          return Exit.isSuccess(result) ? result.value : undefined;
        }),
      );

    // Cleanup has one independent coordinator. A timed-out observer never cancels its finalizers.
    const cleanup = yield* Effect.cached(
      Effect.gen(function* () {
        const coordinator = yield* Effect.forkDetach(
          Effect.gen(function* () {
            guard.beginCleanup();
            if (lease) yield* lease.seal;
            if (runtime) {
              const closure = yield* attempt("providerClose", runtime.close);
              observations.providerClosure = closure;
              acknowledgments.providerSessionStopped =
                closure?.ownedSession === "stopped" && closure.pendingOwnedWork === "none"
                  ? "acknowledged"
                  : "unknown";
            }
            yield* attempt("bindingScope", Scope.close(bindingScope, Exit.void));
            if (connection && owned.sessionID) {
              const sessionID = Session.ID.make(owned.sessionID);
              const absent = yield* attempt(
                "sessionReadback",
                connection.client.session.get({ sessionID }).pipe(
                  Effect.map(() => false),
                  Effect.catchTag("SessionNotFoundError", () => Effect.succeed(true)),
                ),
              );
              acknowledgments.sessionRemoved = absent === true ? "acknowledged" : "unknown";
            }
            if (connection && owned.mcpName) {
              const inventory = yield* attempt(
                "mcpReadback",
                connection.client.mcp.list({ location }),
              );
              acknowledgments.mcpRemoved =
                inventory &&
                inventory.location.directory === locationPath &&
                !inventory.data.some((entry) => entry.name === owned.mcpName)
                  ? "acknowledged"
                  : "unknown";
            }
            if (lease) {
              yield* attempt("listenerClose", lease.close);
              yield* attempt("listenerDrain", lease.drained);
              yield* attempt("listenerClosed", lease.closed);
            }
            yield* attempt("hostScope", Scope.close(hostScope, Exit.void));
            yield* attempt("instanceScope", Scope.close(instanceScope, Exit.void));
            if (processHandle) {
              const running = yield* attempt("serverRunningReadback", processHandle.isRunning);
              const absent = yield* attempt(
                "capturedPidReadback",
                Effect.sync(() => {
                  if (!owned.pid) return false;
                  try {
                    NodeProcess.kill(owned.pid, 0);
                    return false;
                  } catch (cause) {
                    return Boolean(
                      cause &&
                      typeof cause === "object" &&
                      "code" in cause &&
                      cause.code === "ESRCH",
                    );
                  }
                }),
              );
              acknowledgments.serverExit =
                running === false && absent === true ? "acknowledged" : "unknown";
              if (running === false && absent === true)
                yield* attempt("serverExitCode", processHandle.exitCode);
            }
          }),
        );
        const result = yield* Fiber.join(coordinator).pipe(Effect.timeout(CLEANUP_MS), Effect.exit);
        acknowledgments.cleanupCoordinator = Exit.isSuccess(result) ? "acknowledged" : "unknown";
        if (Exit.isFailure(result)) stages.push("CLEANUP_COORDINATOR_PENDING_OR_FAILED");
      }),
    );

    const controls = Effect.gen(function* () {
      stage = "host-and-binary-validation";
      const platform = yield* HostProcessPlatform;
      const architecture = yield* HostProcessArchitecture;
      if (platform !== "darwin" || architecture !== "arm64")
        return yield* new PreflightFailure({ code: "UNREVIEWED_PLATFORM" });
      const username = yield* Effect.try({
        try: () => NodeOS.userInfo().username,
        catch: () => new PreflightFailure({ code: "OS_USERNAME_UNAVAILABLE" }),
      });
      if (!/^[A-Za-z0-9._-]+$/.test(username)) return refuse("INVALID_OS_USERNAME");
      yield* requireAbsent("/Library/Application Support/opencode");
      yield* requireAbsent(`/Library/Managed Preferences/${username}/ai.opencode.managed.plist`);
      yield* requireAbsent("/Library/Managed Preferences/ai.opencode.managed.plist");
      if ((yield* fs.realPath(SCRATCH_PARENT)) !== SCRATCH_PARENT)
        return refuse("SCRATCH_PARENT_SYMLINK");
      if ((yield* fs.stat(SCRATCH_PARENT)).type !== "Directory")
        return refuse("INVALID_SCRATCH_PARENT");
      const resolved = yield* fs.realPath(binaryPath);
      if (resolved !== NATIVE_REALPATH || (yield* fs.stat(resolved)).type !== "File")
        return refuse("BINARY_IDENTITY_MISMATCH");
      if (sha256(yield* fs.readFile(resolved)) !== NATIVE_SHA256)
        return refuse("BINARY_HASH_MISMATCH");
      observations.sourceSha256 = sha256(
        yield* fs.readFile(yield* path.fromFileUrl(new URL(import.meta.url))),
      );
      yield* requireAbsent(root);
      yield* fs.makeDirectory(root, { mode: 0o700 });
      allocated = true;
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
        yield* fs.makeDirectory(path.join(root, name), { mode: 0o700 });
      const environment = {
        PATH: process.env.PATH,
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        OPENCODE_TEST_HOME: path.join(root, "native-home"),
        XDG_DATA_HOME: path.join(root, "native-data"),
        XDG_CACHE_HOME: path.join(root, "native-cache"),
        XDG_CONFIG_HOME: path.join(root, "native-xdg-config"),
        XDG_STATE_HOME: path.join(root, "native-state"),
        OPENCODE_CONFIG_DIR: path.join(root, "native-config"),
        OPENCODE_DB: path.join(root, "native-data/preflight.db"),
        TMPDIR: path.join(root, "tmp"),
        OPENCODE_CONFIG_CONTENT: SAFE_CONFIG,
        OPENCODE_DISABLE_PROJECT_CONFIG: "1",
        OPENCODE_DISABLE_CLAUDE_CODE: "1",
      };
      // Track only this new ledger. Its startup layer/orphan reaper must never run here.
      const ledgerLayer = Layer.effect(
        OpenCodeServerLedger.OpenCodeServerLedger,
        Effect.gen(function* () {
          const ledger = yield* OpenCodeServerLedger.make({
            stateDir: path.join(root, "t3-ledger"),
          });
          return OpenCodeServerLedger.OpenCodeServerLedger.of({
            track: (input) =>
              Effect.suspend(() => {
                if (owned.pid !== undefined)
                  return Effect.die(new PreflightFailure({ code: "SECOND_SERVER_REFUSED" }));
                owned.pid = input.pid;
                owned.port = input.port;
                acknowledgments.serverExit = "unknown";
                guard.setOrigin(`http://127.0.0.1:${input.port}`);
                return ledger.track(input);
              }),
          });
        }),
      );
      // Observe the canonical returned process unchanged; this is neither a spawner nor a kill port.
      const observedRuntimeLayer = Layer.effect(
        OpenCodeRuntime.OpenCodeRuntime,
        Effect.gen(function* () {
          const native = yield* OpenCodeRuntime.OpenCodeRuntime;
          return {
            ...native,
            startOpenCodeServerProcess: (
              input: Parameters<typeof native.startOpenCodeServerProcess>[0],
            ) =>
              Effect.suspend(() => {
                spawns++;
                if (spawns !== 1)
                  return Effect.die(new PreflightFailure({ code: "SECOND_SERVER_REFUSED" }));
                return native.startOpenCodeServerProcess(input).pipe(
                  Effect.tap((handle) =>
                    Effect.sync(() => {
                      processHandle = handle;
                    }),
                  ),
                );
              }),
          };
        }),
      ).pipe(Layer.provide(OpenCodeRuntime.OpenCodeRuntimeLive.pipe(Layer.provide(ledgerLayer))));
      const guardedHttpLayer = Layer.effect(
        HttpClient.HttpClient,
        Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient;
          return guardNativeHttp(client, (request) => {
            try {
              guard.accept(request.method, request.url);
              const path = new URL(request.url).pathname;
              if (request.method === "POST" && path === "/api/session") {
                if (request.body._tag !== "Uint8Array")
                  return refuse("UNREADABLE_SESSION_IDENTITY");
                const created = decodeCreatedId(Buffer.from(request.body.body).toString("utf8"));
                if (created._tag === "None") return refuse("UNREADABLE_SESSION_IDENTITY");
                owned.sessionID = created.value.id;
                acknowledgments.providerSessionStopped = "unknown";
                acknowledgments.sessionRemoved = "unknown";
              }
              if (request.method === "PUT" && path.startsWith("/api/experimental/mcp/")) {
                owned.mcpName = path.slice("/api/experimental/mcp/".length);
                acknowledgments.mcpRemoved = "unknown";
              }
            } catch {
              blockedRequests++;
              return refuse("PREFLIGHT_HTTP_REFUSED");
            }
          });
        }),
      ).pipe(Layer.provide(FetchHttpClient.layer));
      const services = Layer.mergeAll(
        OpenCode2Client.layer.pipe(Layer.provide(guardedHttpLayer)),
        observedRuntimeLayer,
        Host.layer.pipe(Layer.provide(Host.nodeTransportLayer)),
      ).pipe(Layer.provideMerge(NodeServices.layer));

      yield* Effect.gen(function* () {
        stage = "server-start";
        const server = yield* OpenCode2Server.make({
          binaryPath,
          directory: locationPath,
          serverUrl: "",
          serverPassword: "",
          environment,
        }).pipe(Effect.provideService(Scope.Scope, instanceScope));
        yield* server.withConnection((current) =>
          Effect.gen(function* () {
            connection = current;
            stage = "server-identity";
            const info = yield* current.client.server.info().pipe(Effect.timeout("5 seconds"));
            expect(current.external).toBe(false);
            expect(current.version).toBe(VERSION);
            expect(current.url).toBe(`http://127.0.0.1:${owned.port}`);
            expect(info.version).toBe(VERSION);
            expect(info.pid).toBe(owned.pid);
            expect(info.urls).toContain(current.url);
            expect(info.paths.tmp).toBe(path.join(root, "tmp/opencode"));
            observations.nativeVersion = info.version;
            observations.serverIdentityMatched = true;
            stage = "model-catalog";
            const catalog = yield* current.client.model
              .list({ location })
              .pipe(Effect.timeout("5 seconds"));
            expect(catalog.location.directory).toBe(locationPath);
            const model = yield* Effect.try(() => selectFreeModel(catalog.data));
            const modelSelection = {
              instanceId: C.ProviderInstanceId.make("preflight-instance"),
              model: `${model.providerID}/${model.id}`,
            };
            expect(isReviewModel(modelSelection.model)).toBe(true);
            expect(model.cost.length).toBeLessThanOrEqual(32);
            expect(model.variants.length).toBeLessThanOrEqual(64);
            expect(
              model.variants.every((variant) =>
                /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(variant.id),
              ),
            ).toBe(true);
            observations.catalog = {
              providerID: model.providerID,
              id: model.id,
              name: model.name,
              enabled: model.enabled,
              status: model.status,
              tools: model.capabilities.tools,
              variants: model.variants.map((variant) => variant.id),
              selectionVariant: "default",
              cost: model.cost.map((cost) => ({
                ...(cost.tier ? { tier: { type: cost.tier.type, size: cost.tier.size } } : {}),
                input: cost.input,
                output: cost.output,
                cache: { read: cost.cache.read, write: cost.cache.write },
              })),
            };
            const task = yield* decodeTask({
              id: "preflight-task",
              reviewId: "preflight-review",
              snapshotId: "preflight-snapshot",
              role: "discovery",
              route: {
                connectionId: "preflight-connection",
                model: modelSelection.model,
                options: {},
                fallback: null,
              },
              remaining: {
                jobMs: 1,
                taskMs: 1,
                checkMs: 1,
                preparationMs: 1,
                modelRequests: 1,
                interventionsPerCandidate: 1,
              },
              contextArtifactIds: [],
            });
            const owner = {
              kind: "review" as const,
              reviewId: task.reviewId,
              taskId: task.id,
              attemptId: "preflight-attempt",
            };
            const host = yield* Host.ReviewMcpHost;
            stage = "closed-admission-host";
            acknowledgments.listenerDrain = "unknown";
            acknowledgments.listenerClosed = "unknown";
            lease = yield* host
              .open({
                owner,
                task,
                signal: yield* Effect.abortSignal.pipe(
                  Effect.provideService(Scope.Scope, hostScope),
                ),
                tools: {
                  invoke: () =>
                    Effect.suspend(() => {
                      toolInvocations++;
                      return Effect.fail(
                        Runner.error(
                          "PREFLIGHT_TOOL_REFUSED",
                          "Preflight source admission is closed.",
                        ),
                      );
                    }),
                },
              })
              .pipe(Effect.provideService(Scope.Scope, hostScope));
            const input: Review.ProviderReviewOpenInput = {
              owner,
              providerSessionId: C.ProviderSessionId.make("preflight-session"),
              modelSelection,
              bindingIdentity: sha256("preflight-binding"),
              profileId: "opencode-2-review-v1",
              location: locationPath,
              tools: lease.tools,
            };
            expect(OpenCode2Review.accepts(input, modelSelection.instanceId)).toBe(true);
            stage = "review-binding";
            runtime = yield* OpenCode2Review.open(current, input).pipe(
              Effect.provideService(Scope.Scope, bindingScope),
            );
            const ready = yield* runtime.ready;
            expect(ready).toEqual({
              runtimeVersion: VERSION,
              actualModel: modelSelection.model,
              profileId: input.profileId,
              inventoryDigest: lease.tools.inventoryDigest,
              policy: "accepted",
            });
            expect(lease.initialized()).toBe(true);
            stage = "control-readbacks";
            const sessions = yield* current.client.session
              .list({ directory: location.directory, limit: 2 })
              .pipe(Effect.timeout("5 seconds"));
            expect(sessions.data).toHaveLength(1);
            const session = sessions.data[0]!;
            expect(session.id).toBe(owned.sessionID);
            expect(session.parentID).toBeUndefined();
            expect(session.location.directory).toBe(locationPath);
            expect(session.model?.providerID).toBe(model.providerID);
            expect(session.model?.id).toBe(model.id);
            expect(session.model?.variant ?? "default").toBe("default");
            const expectedRules = [
              { action: "*", resource: "*", effect: "deny" },
              ...toolDefinitions.map((tool) => ({
                action: `${owned.mcpName}_${tool.name}`,
                resource: "*",
                effect: "allow",
              })),
            ];
            expect(session.permissions).toEqual(expectedRules);
            const inventory = yield* current.client.mcp
              .list({ location })
              .pipe(Effect.timeout("5 seconds"));
            expect(inventory.location.directory).toBe(locationPath);
            expect(
              inventory.data
                .filter((entry) => entry.name === owned.mcpName)
                .map((entry) => entry.status.status),
            ).toEqual(["connected"]);
            const instructions = yield* current.client.session.instructions.entry
              .list({ sessionID: session.id })
              .pipe(Effect.timeout("5 seconds"));
            expect(instructions).toHaveLength(1);
            expect(instructions[0]?.key).toBe("t3-review");
            const instruction = instructions[0];
            if (!instruction || typeof instruction.value !== "string")
              return yield* new PreflightFailure({ code: "INSTRUCTION_READBACK_NOT_STRING" });
            expect(sha256(instruction.value)).toBe(INSTRUCTIONS_SHA256);
            observations.controls = {
              sessionMatched: true,
              modelMatched: true,
              permissionsMatched: true,
              permissions: expectedRules,
              mcpConnected: true,
              initialized: lease.initialized(),
              inventoryDigest: ready.inventoryDigest,
              instructionMatched: true,
              instructionSha256: INSTRUCTIONS_SHA256,
              relativeLocation: "location",
              locationSha256: sha256(locationPath),
            };
            expect(toolInvocations).toBe(0);
            stage = "control-complete";
          }).pipe(Effect.ensuring(cleanup)),
        );
      }).pipe(Effect.provide(services));
    });

    const result = yield* controls.pipe(
      Effect.timeout(CONTROL_MS),
      Effect.ensuring(cleanup),
      Effect.exit,
    );
    if (Exit.isFailure(result)) stages.push(`${stage}_FAILED_OR_TIMED_OUT`);
    for (const [name, acknowledgment] of Object.entries(acknowledgments))
      if (acknowledgment === "unknown") stages.push(`${name}_UNKNOWN`);
    if (allocated) {
      const finishedAt = DateTime.formatIso(yield* DateTime.now);
      yield* fs
        .writeFileString(
          path.join(root, "evidence.json"),
          encodeJson({
            schemaVersion: 1,
            scope: "binding-control-host-only",
            startedAt,
            finishedAt,
            binary: {
              path: BINARY_PATH,
              realpath: NATIVE_REALPATH,
              sha256: NATIVE_SHA256,
              expectedVersion: VERSION,
            },
            limits: {
              httpRequests: HTTP_LIMIT,
              controlHttpRequests: CONTROL_HTTP_LIMIT,
              cleanupHttpRequests: CLEANUP_HTTP_LIMIT,
              controlMs: CONTROL_MS,
              cleanupMs: CLEANUP_MS,
              evidenceMs: EVIDENCE_MS,
              overallMs: 180_000,
            },
            sourceAdmitted: false,
            submittedModelPrompts: 0,
            toolInvocations,
            blockedRequests,
            spawns,
            httpRequests: guard.count(),
            httpPhaseRequests: guard.phaseCounts(),
            owned,
            observations,
            acknowledgments,
            stages,
            controlSucceeded: Exit.isSuccess(result),
            limitations: [
              "TRUSTED_HOST_POLICY",
              "INHERITED_PROCESS_CWD",
              "NATIVE_STARTUP_NETWORK_UNKNOWN",
              "NATIVE_INTERNAL_REQUESTS_UNKNOWN",
              "NATIVE_COST_UNKNOWN",
              "REMOTE_STOP_UNKNOWN",
              "DESCENDANT_STOP_UNKNOWN",
              "FULL_MANAGER_ENGINE_CLIENT_UNTESTED",
            ],
          }) + "\n",
          { mode: 0o600, flag: "wx" },
        )
        .pipe(
          Effect.timeout(EVIDENCE_MS),
          Effect.mapError(() => new PreflightFailure({ code: "PREFLIGHT_EVIDENCE_WRITE_FAILED" })),
        );
    }
    // Only fixed stage codes leave this effect; raw startup/HTTP causes can contain private values.
    if (
      Exit.isFailure(result) ||
      stages.length > 0 ||
      blockedRequests !== 0 ||
      toolInvocations !== 0
    )
      return yield* new PreflightFailure({ code: "PREFLIGHT_INCONCLUSIVE_SEE_OWNED_EVIDENCE" });
  });

// Keep bootstrap validation ahead of even the real platform-service acquisition.
const preflight = Effect.gen(function* () {
  const bootstrap = yield* Effect.try({
    try: () => decodeBootstrap(process.env),
    catch: () => new PreflightFailure({ code: "INVALID_BOOTSTRAP" }),
  });
  if (!bootstrap) return yield* new PreflightFailure({ code: "EXPLICIT_OPT_IN_REQUIRED" });
  return yield* runPreflight(bootstrap).pipe(Effect.provide(NodeServices.layer));
});

describe.runIf(process.env[FLAG] !== undefined)(
  "opt-in native binding/control/host preflight",
  () => {
    it.live(
      "observes one exact 2.1.4 server without model or source work",
      () => preflight,
      185_000,
    );
  },
);
