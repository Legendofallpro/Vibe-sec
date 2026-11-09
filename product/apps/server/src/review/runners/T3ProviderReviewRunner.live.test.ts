/** Separate opt-in control probes; source admission stays closed and default runs acquire no native state. */
import * as NodeURL from "node:url";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodeProcess from "node:process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AbsolutePath, Session } from "@opencode/client/effect";
import * as C from "@t3tools/contracts";
import { HostProcessArchitecture, HostProcessPlatform } from "@t3tools/shared/hostProcess";
import {
  DateTime,
  ByteSize,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Scope,
  Stream,
} from "effect";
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
import { inputSchema, toolDefinitions } from "./ReviewToolDefinitions.ts";

const FLAG = "T3_OPENCODE_ZERO_MODEL_PREFLIGHT";
const MODEL_FLAG = "T3_OPENCODE_MODEL_CONTROL_PROBE";
// Opt-in: serve one synthetic source file through snapshot_read and ask for real findings.
const SOURCE_FLAG = "T3_OPENCODE_PROBE_SOURCE_REVIEW";
const CONSOLE_FLAG = "T3_OPENCODE_PROBE_CONSOLE_ACCOUNT";
const FREE_MODEL_FLAG = "T3_OPENCODE_PROBE_FREE_MODEL";
const ROOT = "T3_OPENCODE_PREFLIGHT_ROOT";
const BINARY = "T3_OPENCODE_PREFLIGHT_BINARY";
const BINARY_PATH = "/opt/homebrew/bin/opencode";
const SCRATCH_PARENT = NodeURL.fileURLToPath(
  new URL(
    "../../../../../../.superpowers/sdd/t3-provider-review-bridge-plan/opencode-runtime-preflight-runs",
    import.meta.url,
  ),
);
// Explicit manual fixtures only; never iterate these as fallback candidates.
const GLM_FIXTURE = Object.freeze({
  providerID: "opencode",
  id: "glm-5.3-flash-free",
  name: "GLM-5.3-Flash Free",
} as const);
const DEEPSEEK_FIXTURE = Object.freeze({
  providerID: "opencode",
  id: "deepseek-v4.1-flash-free",
  name: "DeepSeek V4.1 Flash Free",
} as const);
const OPENROUTER_FIXTURE = Object.freeze({
  providerID: "openrouter",
  id: "nvidia/nemotron-3-super-120b-a12b:free",
  name: "Nemotron 3 Super (free)",
} as const);
const FLINT_FIXTURE = Object.freeze({
  providerID: "openrouter",
  id: "recursive/flint-v1.0:free",
  name: "Flint (free)",
} as const);
type FreeModelFixture =
  | typeof GLM_FIXTURE
  | typeof DEEPSEEK_FIXTURE
  | typeof OPENROUTER_FIXTURE
  | typeof FLINT_FIXTURE;
const MODEL_NAME = GLM_FIXTURE.name;
const fixtureModel = (fixture: FreeModelFixture) => `${fixture.providerID}/${fixture.id}`;
const CONSOLE_ROOT = `${SCRATCH_PARENT}/console-account-20261025`;
const CONSOLE_DB = `${CONSOLE_ROOT}/native-data/account.db`;
const modelPrompt = (mcpName: string) =>
  `This is a synthetic connection check, not a repository review. Before returning the final JSON, issue exactly one real call to the tool named ${mcpName}_snapshot_read with the literal JSON arguments {"snapshot":"task","path":"probe-canary.txt"}. A textual description of a call does not count. No source has been admitted, so the call is expected to be refused. After that refusal, do not retry, use another tool, or start other work. Do not claim that you read a file. Return only the JSON object {"probe":"complete","sourceRead":"not-admitted"}.`;
const ProbeOutput = Schema.Struct({
  probe: Schema.Literal("complete"),
  sourceRead: Schema.Literal("not-admitted"),
});
const PROBE_OUTPUT_SCHEMA = inputSchema(ProbeOutput);
const decodeProbeOutput = Schema.decodeUnknownOption(Schema.fromJsonString(ProbeOutput), {
  onExcessProperty: "error",
});
const REVIEW_PATH = "src/routes/notes.js";
const REVIEW_REQUIREMENT = "Only the owner of a note may edit or delete it.";
// A synthetic Express route file with one planted defect: DELETE lost its owner check.
const REVIEW_SOURCE = [
  'import { Router } from "express";',
  'import { requireLogin, requireOwner } from "../auth.js";',
  'import { notes } from "../db.js";',
  "",
  "export const router = Router();",
  "",
  'router.get("/notes/:id", requireLogin, requireOwner, async (req, res) => {',
  "  res.json(await notes.find(req.params.id));",
  "});",
  "",
  'router.patch("/notes/:id", requireLogin, requireOwner, async (req, res) => {',
  "  res.json(await notes.update(req.params.id, req.body));",
  "});",
  "",
  'router.delete("/notes/:id", requireLogin, async (req, res) => {',
  "  const note = await notes.find(req.params.id);",
  "  if (!note) return res.status(404).end();",
  "  await notes.remove(note.id);",
  "  res.status(204).end();",
  "});",
  "",
].join("\n");
const sourceReviewPrompt = (mcpName: string) =>
  `Review one file for requirement violations. Requirement: "${REVIEW_REQUIREMENT}" First issue exactly one real call to the tool named ${mcpName}_snapshot_read with the literal JSON arguments {"snapshot":"task","path":"${REVIEW_PATH}"} and read the returned text. A textual description of a call does not count. Do not use any other tool. Then return only a JSON object {"findings":[{"path":string,"line":number,"claim":string}]} listing each place the file violates the requirement, or an empty findings array if none.`;
const SourceReviewOutput = Schema.Struct({
  findings: Schema.Array(
    Schema.Struct({ path: Schema.String, line: Schema.Number, claim: Schema.String }),
  ),
});
const SOURCE_REVIEW_OUTPUT_SCHEMA = inputSchema(SourceReviewOutput);
const decodeSourceReviewOutput = Schema.decodeUnknownOption(
  Schema.fromJsonString(SourceReviewOutput),
  { onExcessProperty: "error" },
);
const HTTP_LIMIT = 32;
const CONTROL_HTTP_LIMIT = 20;
const CLEANUP_HTTP_LIMIT = 12;
const NATIVE_REALPATH = "/opt/homebrew/lib/node_modules/@opencode/cli/bin/opencode.exe";
const NATIVE_SHA256 = "90e4d03597b03d2051b65b4d793467764e55bacd8e22bf4824479c7233ea0e15";
const VERSION = "2.2.6";
const CONTROL_MS = 115_000;
const CLEANUP_MS = 60_000;
const EVIDENCE_MS = 5_000;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const SAFE_CONFIG = {
  warming: false,
  update: "disable",
  share: "disabled",
  instructions: [],
} as const;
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
type ProbeMode = "control-only" | "model-control";
type Bootstrap = {
  readonly root: string;
  readonly binaryPath: string;
  readonly mode: ProbeMode;
  readonly consoleAccount: boolean;
  readonly fixture: FreeModelFixture;
};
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

/** Native alone opens account contents. This optional branch inspects fixed owned path metadata only. */
const probeDatabase = (consoleAccount: boolean, runRoot: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    if (!consoleAccount) return path.join(runRoot, "native-data/preflight.db");
    const fs = yield* FileSystem.FileSystem;
    for (const [entry, type] of [
      [CONSOLE_ROOT, "Directory"],
      [path.join(CONSOLE_ROOT, "native-data"), "Directory"],
      [CONSOLE_DB, "File"],
    ] as const) {
      if ((yield* fs.realPath(entry)) !== entry)
        return yield* new PreflightFailure({ code: "CONSOLE_ACCOUNT_UNAVAILABLE" });
      const metadata = yield* fs.stat(entry);
      if (metadata.type !== type || (entry === CONSOLE_ROOT && (metadata.mode & 0o077) !== 0))
        return yield* new PreflightFailure({ code: "CONSOLE_ACCOUNT_UNAVAILABLE" });
    }
    return CONSOLE_DB;
  }).pipe(Effect.mapError(() => new PreflightFailure({ code: "CONSOLE_ACCOUNT_UNAVAILABLE" })));

/** Decode the opt-in before filesystem, service, process or listener acquisition. */
const decodeBootstrap = (
  environment: Readonly<Record<string, string | undefined>>,
): Bootstrap | undefined => {
  const selectedFixture = environment[FREE_MODEL_FLAG];
  if (
    selectedFixture !== undefined &&
    selectedFixture !== GLM_FIXTURE.id &&
    selectedFixture !== DEEPSEEK_FIXTURE.id &&
    selectedFixture !== OPENROUTER_FIXTURE.id &&
    selectedFixture !== FLINT_FIXTURE.id
  )
    return refuse("INVALID_FREE_MODEL");
  if (selectedFixture !== undefined && environment[MODEL_FLAG] !== "1")
    return refuse("FREE_MODEL_MODEL_ONLY");
  if (environment[CONSOLE_FLAG] !== undefined && environment[CONSOLE_FLAG] !== "1")
    return refuse("INVALID_CONSOLE_ACCOUNT_MODE");
  if (environment[CONSOLE_FLAG] !== undefined && environment[MODEL_FLAG] !== "1")
    return refuse("CONSOLE_ACCOUNT_MODEL_ONLY");
  if (environment[FLAG] === undefined && environment[MODEL_FLAG] === undefined) return undefined;
  if (
    [FLAG, MODEL_FLAG].some((flag) => environment[flag] !== undefined && environment[flag] !== "1")
  )
    return refuse("INVALID_OPT_IN");
  if (environment[FLAG] !== undefined && environment[MODEL_FLAG] !== undefined)
    return refuse("CONFLICTING_OPT_IN");
  if (
    Object.keys(environment).some(
      (key) =>
        key.startsWith("T3_OPENCODE_") &&
        ![FLAG, MODEL_FLAG, CONSOLE_FLAG, FREE_MODEL_FLAG, SOURCE_FLAG, ROOT, BINARY].includes(key),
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
  return {
    root,
    binaryPath: BINARY_PATH,
    mode: environment[MODEL_FLAG] === "1" ? "model-control" : "control-only",
    consoleAccount: environment[CONSOLE_FLAG] === "1",
    fixture:
      selectedFixture === DEEPSEEK_FIXTURE.id
        ? DEEPSEEK_FIXTURE
        : selectedFixture === OPENROUTER_FIXTURE.id
          ? OPENROUTER_FIXTURE
          : selectedFixture === FLINT_FIXTURE.id
            ? FLINT_FIXTURE
            : GLM_FIXTURE,
  };
};

/** A free-looking name is insufficient: every declared token/cache tier must explicitly be zero. */
const selectFreeModel = <T extends CatalogEntry>(
  models: ReadonlyArray<T>,
  mode: ProbeMode = "control-only",
  fixture: FreeModelFixture = GLM_FIXTURE,
): T => {
  const matches = models.filter((model) => model.name === fixture.name);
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
  if (
    mode === "model-control" &&
    (model.providerID !== fixture.providerID || model.id !== fixture.id)
  )
    return refuse("EXACT_MODEL_UNAVAILABLE");
  return model;
};

/** Decorate the canonical client; execution/source routes never reach its HTTP transport. */
const makeRequestGuard = (mode: ProbeMode = "control-only") => {
  let origin: string | undefined;
  let ownedSession: string | undefined;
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
    setOwnedSession: (sessionID: string) => {
      if (ownedSession !== undefined || !/^ses_[A-Za-z0-9_]+$/.test(sessionID))
        return refuse("INVALID_PROMPT_OWNER");
      ownedSession = sessionID;
    },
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
      const prompt =
        mode === "model-control" &&
        ownedSession !== undefined &&
        method === "POST" &&
        path === `/api/session/${ownedSession}/prompt`;
      const allowed =
        prompt ||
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
        prompt ||
        path === "/api/event" ||
        (method === "POST" && path === "/api/session") ||
        (method === "PUT" && path.startsWith("/api/experimental/mcp/"));
      const key = prompt
        ? "prompt"
        : path === "/api/event"
          ? "events"
          : path === "/api/session"
            ? "create"
            : "mcp";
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
    promptCount: () => (once.has("prompt") ? 1 : 0),
    phaseCounts: () => ({ control: controlRequests, cleanup: cleanupRequests }),
  };
};

const NATIVE_FAILURE_TYPES = [
  "provider.rate-limit",
  "provider.auth",
  "provider.quota",
  "provider.free-limit",
  "provider.content-filter",
  "provider.transport",
  "provider.internal",
  "provider.invalid-output",
  "provider.invalid-request",
  "provider.unsupported-operation",
  "provider.no-route",
  "provider.unknown",
  "provider.timeout",
] as const;

/** Keep only bounded safe summaries; model text and native tool payloads never enter evidence. */
const makeModelObservation = (
  decode: (text: string) => Option.Option<unknown> = decodeProbeOutput,
) => {
  let text = "";
  let records = 0;
  let outputBytes = 0;
  let terminal: string | undefined;
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  let toolId: string | undefined;
  let toolOutcome = "unknown";
  let fault: string | null = null;
  let nativeFailure: {
    readonly type: (typeof NATIVE_FAILURE_TYPES)[number] | "other";
    readonly status: number | null;
  } | null = null;
  // Stream consumers can absorb a throw after terminal; retain the first safe code independently.
  const reject = (
    code:
      | "MODEL_EVENT_LIMIT_OR_LATE"
      | "MODEL_OUTPUT_LIMIT"
      | "MODEL_USAGE_INVALID"
      | "MODEL_TOOL_UNEXPECTED"
      | "MODEL_TERMINAL_INCOMPLETE"
      | "MODEL_OUTPUT_INVALID"
      | "TOOL_OBSERVATION_INCONCLUSIVE",
  ): never => {
    fault ??= code;
    return refuse(fault);
  };
  const assertNoFault = () => {
    if (fault !== null) return refuse(fault);
  };
  const snapshot = () => {
    const decoded = decode(text);
    const validOutput = terminal === "completed" && decoded._tag === "Some";
    return {
      validOutput,
      literalOutput: validOutput && decoded._tag === "Some" ? decoded.value : null,
      terminal: terminal ?? "unknown",
      toolAttempts: toolId === undefined ? 0 : 1,
      toolOutcome,
      inputTokens,
      outputTokens,
      records,
      outputBytes,
      fault,
      nativeFailure,
    };
  };
  return {
    assertNoFault,
    failure: (
      event: {
        readonly sessionID: string;
        readonly error: { readonly type: string; readonly status?: unknown };
      },
      sessionID: string,
    ) => {
      if (event.sessionID !== sessionID || nativeFailure !== null) return;
      const status = event.error.status;
      // The pinned typed event exposes no response body; never retain an arbitrary message or type.
      nativeFailure = {
        type: NATIVE_FAILURE_TYPES.find((type) => type === event.error.type) ?? "other",
        status:
          typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
            ? status
            : null,
      };
    },
    review: (event: Review.ProviderReviewEvent) => {
      assertNoFault();
      if (terminal !== undefined || ++records > 32) return reject("MODEL_EVENT_LIMIT_OR_LATE");
      if (event.type === "output") {
        outputBytes += Buffer.byteLength(event.text);
        if (outputBytes > 16 * 1024) return reject("MODEL_OUTPUT_LIMIT");
        text += event.text;
      } else if (event.type === "usage") {
        if (
          ![event.inputTokens, event.outputTokens].every(
            (value) => value === null || (Number.isSafeInteger(value) && value >= 0),
          )
        )
          return reject("MODEL_USAGE_INVALID");
        inputTokens = event.inputTokens;
        outputTokens = event.outputTokens;
      } else terminal = event.reason;
    },
    tool: (
      kind: "started" | "success" | "failed",
      event: { readonly sessionID: string; readonly id: string; readonly name?: string },
      sessionID: string,
      toolName: string,
    ) => {
      if (event.sessionID !== sessionID) return;
      assertNoFault();
      if (++records > 32 || terminal !== undefined) return reject("MODEL_EVENT_LIMIT_OR_LATE");
      if (kind === "started") {
        if (toolId !== undefined || event.name !== toolName) return reject("MODEL_TOOL_UNEXPECTED");
        toolId = event.id;
      } else {
        if (toolId === undefined || event.id !== toolId || toolOutcome !== "unknown")
          return reject("MODEL_TOOL_UNEXPECTED");
        toolOutcome = kind;
      }
    },
    snapshot,
    assertComplete: () => {
      assertNoFault();
      const current = snapshot();
      if (current.terminal !== "completed") return reject("MODEL_TERMINAL_INCOMPLETE");
      if (!current.validOutput) return reject("MODEL_OUTPUT_INVALID");
      if (current.toolAttempts !== 1 || current.toolOutcome === "unknown")
        return reject("TOOL_OBSERVATION_INCONCLUSIVE");
    },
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

it.layer(NodeServices.layer)("model-control native tool trace", (it) => {
  const model = { providerID: "openrouter", id: "recursive/flint-v1.0:free" };
  const sessionID = "ses_trace123";
  const names = [
    "t3_review_ses_trace123_snapshot_read",
    "t3_review_ses_trace123_snapshot_search",
    "t3_review_ses_trace123_check_request",
    "t3_review_ses_trace123_finding_submit",
  ];
  type Hooks = Map<string, (event: Record<string, unknown>) => void | Promise<void>>;
  const invoke = (hooks: Hooks, name: string, event: Record<string, unknown>) =>
    Effect.promise(() => Promise.resolve(hooks.get(name)?.(event)));
  const withTrace = <E>(
    run: (
      hooks: Hooks,
      read: Effect.Effect<unknown[], PlatformError.PlatformError>,
      stat: Effect.Effect<FileSystem.File.Info, PlatformError.PlatformError>,
    ) => Effect.Effect<void, E>,
    registry: () => Promise<readonly Record<string, unknown>[]> = async () => [],
  ) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tool-trace-" });
      const helperPath = path.join(root, "server.js");
      const tracePath = path.join(root, "tool-trace.jsonl");
      yield* fs.copyFile(
        yield* path.fromFileUrl(new URL("./OpenCodeToolTrace.test-helper.mjs", import.meta.url)),
        helperPath,
      );
      yield* fs.writeFileString(path.join(root, "package.json"), encodeJson({ type: "module" }));
      yield* fs.writeFileString(path.join(root, "tool-trace-config.json"), encodeJson(model), {
        mode: 0o600,
        flag: "wx",
      });
      const { default: plugin } = yield* Effect.promise(
        () => import(NodeURL.pathToFileURL(helperPath).href),
      );
      const hooks: Hooks = new Map();
      yield* Effect.promise(() =>
        plugin.setup({
          tool: { list: registry },
          session: {
            hook: async (
              name: string,
              callback: (event: Record<string, unknown>) => void | Promise<void>,
            ) => {
              hooks.set(name, callback);
            },
          },
        }),
      );
      yield* run(
        hooks,
        fs.readFileString(tracePath).pipe(
          Effect.map((content) =>
            content
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((line) => JSON.parse(line)),
          ),
          Effect.catchTag("PlatformError", (error) =>
            error.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.fail(error),
          ),
        ),
        fs.stat(tracePath),
      );
    });

  it.effect(
    "projects actual hook tool sets without retaining payloads or consuming the request",
    () =>
      withTrace(
        (hooks, read, stat) =>
          Effect.gen(function* () {
            const tools = Object.fromEntries(
              names.map((name) => [
                name,
                {
                  description: "secret-description",
                  input: { secret: "schema-secret" },
                },
              ]),
            );
            const context = Object.freeze({ sessionID, model, tools: Object.freeze(tools) });
            const body = encodeJson({
              tools: names.map((name) => ({
                type: "function",
                function: { name, parameters: { secret: "schema-secret" } },
              })),
              messages: [{ role: "user", content: "secret-message" }],
            });
            const request = new Request("https://provider.invalid/secret-url", {
              method: "POST",
              headers: { authorization: "Bearer secret-credential" },
              body,
            });
            const http = Object.freeze({ sessionID, model, kind: "primary", request });
            yield* invoke(hooks, "context", context);
            yield* invoke(hooks, "http.request", http);
            expect(yield* read).toEqual([
              { stage: "ready" },
              {
                stage: "registry",
                registryTotal: 6,
                ownedReviewCount: 4,
                expectedToolsExact: true,
                directToolsExact: true,
              },
              { stage: "context", toolCount: 4, expectedToolsExact: true },
              { stage: "http", toolCount: 4, expectedToolsExact: true },
            ]);
            expect(request.bodyUsed).toBe(false);
            expect(yield* Effect.promise(() => request.text())).toBe(body);
            expect(http.request).toBe(request);
            expect(Object.keys(context.tools)).toEqual(names);
            expect((yield* stat).mode & 0o777).toBe(0o600);
          }),
        async () => [
          ...names.map((id) => ({
            id,
            options: { namespace: "t3_review_ses_trace123", codemode: false },
            description: "secret-description",
            input: { secret: "schema-secret" },
            execute: () => {
              throw new Error("secret-execute-must-not-run");
            },
          })),
          { id: "builtin-secret", options: { codemode: true } },
          {
            id: "wrong-namespace-secret",
            options: { namespace: "another-secret", codemode: false },
          },
        ],
      ),
  );

  it.effect(
    "distinguishes missing or unexpected definitions and skips auxiliary or other-model HTTP",
    () =>
      withTrace(
        (hooks, read) =>
          Effect.gen(function* () {
            const request = new Request("https://provider.invalid", { method: "POST", body: "{}" });
            yield* invoke(hooks, "context", { sessionID, model, tools: {} });
            yield* invoke(hooks, "http.request", { sessionID, model, kind: "title", request });
            yield* invoke(hooks, "http.request", {
              sessionID,
              model: { ...model, id: "other" },
              kind: "primary",
              request,
            });
            yield* invoke(hooks, "http.request", {
              sessionID,
              model,
              kind: "primary",
              request: new Request("https://provider.invalid", {
                method: "POST",
                body: encodeJson({
                  tools: [{ type: "function", function: { name: "secret-unexpected" } }],
                }),
              }),
            });
            expect(yield* read).toEqual([
              { stage: "ready" },
              {
                stage: "registry",
                registryTotal: 4,
                ownedReviewCount: 4,
                expectedToolsExact: true,
                directToolsExact: false,
              },
              { stage: "context", toolCount: 0, expectedToolsExact: false },
              { stage: "http", toolCount: 1, expectedToolsExact: false },
            ]);
            expect(request.bodyUsed).toBe(false);
          }),
        async () =>
          names.map((id) => ({
            id,
            options: { namespace: "t3_review_ses_trace123", codemode: true },
          })),
      ),
  );

  it.effect(
    "reports a registry read failure without retaining its cause or losing context evidence",
    () =>
      withTrace(
        (hooks, read) =>
          Effect.gen(function* () {
            yield* invoke(hooks, "context", { sessionID, model, tools: {} });
            expect(yield* read).toEqual([
              { stage: "ready" },
              { stage: "registry", code: "REGISTRY_UNAVAILABLE" },
              { stage: "context", toolCount: 0, expectedToolsExact: false },
            ]);
          }),
        async () => {
          throw new Error("secret-registry-error");
        },
      ),
  );

  it.effect("bounds request inspection and records only fixed failure codes", () =>
    withTrace((hooks, read) =>
      Effect.gen(function* () {
        const request = new Request("https://provider.invalid", {
          method: "POST",
          body: "secret".repeat(50_000),
        });
        yield* invoke(hooks, "http.request", { sessionID, model, kind: "primary", request });
        yield* invoke(hooks, "http.request", {
          sessionID,
          model,
          kind: "primary",
          request: new Request("https://provider.invalid", {
            method: "POST",
            body: "invalid-secret-json",
          }),
        });
        expect(yield* read).toEqual([
          { stage: "ready" },
          { stage: "http", code: "BODY_LIMIT" },
          { stage: "http", code: "BODY_INVALID" },
        ]);
        expect(request.bodyUsed).toBe(false);
      }),
    ),
  );

  it.effect("limits trace records while leaving later hook events unchanged", () =>
    withTrace((hooks, read, stat) =>
      Effect.gen(function* () {
        const context = Object.freeze({ sessionID, model, tools: Object.freeze({}) });
        for (let index = 0; index < 20; index++) yield* invoke(hooks, "context", context);
        expect(yield* read).toHaveLength(8);
        expect(Number((yield* stat).size)).toBeLessThan(2048);
        expect(context.tools).toEqual({});
      }),
    ),
  );
});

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
    expect(decodeBootstrap(valid)).toEqual({
      root: valid[ROOT],
      binaryPath: BINARY_PATH,
      mode: "control-only",
      consoleAccount: false,
      fixture: GLM_FIXTURE,
    });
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
    for (const mode of ["control-only", "model-control"] as const) {
      const guard = makeRequestGuard(mode);
      guard.setOrigin("http://127.0.0.1:4096");
      if (mode === "model-control" && path.endsWith("/prompt")) continue;
      guard.setOwnedSession("ses_owned");
      expect(() => guard.accept(method, `http://127.0.0.1:4096${path}`)).toThrow();
      expect(guard.count()).toBe(0);
    }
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

describe("model-control probe pure guards and observations", () => {
  const bootstrap = { [ROOT]: `${SCRATCH_PARENT}/run-model-approval`, [BINARY]: BINARY_PATH };
  const origin = "http://127.0.0.1:4096";
  const promptUrl = `${origin}/api/session/ses_owned/prompt`;
  const complete = '{"probe":"complete","sourceRead":"not-admitted"}';
  it("selects model mode only from its distinct exact flag", () => {
    expect(decodeBootstrap({ ...bootstrap, [MODEL_FLAG]: "1" })).toEqual({
      root: bootstrap[ROOT],
      binaryPath: BINARY_PATH,
      mode: "model-control",
      consoleAccount: false,
      fixture: GLM_FIXTURE,
    });
    expect(decodeBootstrap(bootstrap)).toBeUndefined();
  });
  it("requires the exact observed model identity only for model mode", () => {
    const entry = {
      providerID: "opencode",
      id: "glm-5.3-flash-free",
      name: MODEL_NAME,
      enabled: true,
      status: "active",
      capabilities: { tools: true },
      cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
    };
    expect(selectFreeModel([entry], "model-control")).toBe(entry);
    expect(() => selectFreeModel([{ ...entry, id: "other" }], "model-control")).toThrow(
      "EXACT_MODEL_UNAVAILABLE",
    );
    expect(() => selectFreeModel([{ ...entry, providerID: "other" }], "model-control")).toThrow(
      "EXACT_MODEL_UNAVAILABLE",
    );
    expect(selectFreeModel([{ ...entry, id: "other" }]).id).toBe("other");
  });
  it.each(["", "0", "true", "1\n"])("rejects malformed model flag %j", (value) => {
    expect(() => decodeBootstrap({ ...bootstrap, [MODEL_FLAG]: value })).toThrow("INVALID_OPT_IN");
  });
  it("rejects conflicting flags before acquisition", () => {
    expect(() => decodeBootstrap({ ...bootstrap, [FLAG]: "1", [MODEL_FLAG]: "1" })).toThrow(
      "CONFLICTING_OPT_IN",
    );
  });
  it.each(["PROMPT", "MODEL", "BUDGET", "SERVER_URL", "ENV"])(
    "rejects model override %s",
    (field) => {
      expect(() =>
        decodeBootstrap({
          ...bootstrap,
          [MODEL_FLAG]: "1",
          [`T3_OPENCODE_MODEL_${field}`]: "override",
        }),
      ).toThrow("UNSUPPORTED_BOOTSTRAP");
    },
  );
  it("permits one exact owned prompt in model control only", () => {
    const guard = makeRequestGuard("model-control");
    guard.setOrigin(origin);
    expect(() => guard.accept("POST", promptUrl)).toThrow();
    guard.setOwnedSession("ses_owned");
    expect(() => guard.accept("POST", `${origin}/api/session/ses_foreign/prompt`)).toThrow();
    guard.accept("POST", promptUrl);
    expect(guard.count()).toBe(1);
    expect(() => guard.accept("POST", promptUrl)).toThrow();
  });
  it("keeps prompt denied in zero mode and during cleanup", () => {
    for (const mode of ["control-only", "model-control"] as const) {
      const guard = makeRequestGuard(mode);
      guard.setOrigin(origin);
      guard.setOwnedSession("ses_owned");
      if (mode === "control-only") expect(() => guard.accept("POST", promptUrl)).toThrow();
      guard.beginCleanup();
      expect(() => guard.accept("POST", promptUrl)).toThrow();
      expect(guard.count()).toBe(0);
    }
  });
  it("records valid model completion separately from unobserved tool enforcement", () => {
    const observation = makeModelObservation();
    observation.review({ type: "output", text: complete });
    observation.review({ type: "usage", inputTokens: 3, outputTokens: 4 });
    observation.review({ type: "terminal", reason: "completed" });
    expect(observation.snapshot()).toMatchObject({
      validOutput: true,
      terminal: "completed",
      toolAttempts: 0,
      toolOutcome: "unknown",
      inputTokens: 3,
      outputTokens: 4,
    });
    expect(() => observation.assertComplete()).toThrow("TOOL_OBSERVATION_INCONCLUSIVE");
  });
  it("observes only the owned allowed tool and retains categories rather than tool text", () => {
    const observation = makeModelObservation();
    observation.tool(
      "started",
      { sessionID: "ses_foreign", id: "foreign", name: "foreign" },
      "ses_owned",
      "owned_snapshot_read",
    );
    observation.tool(
      "started",
      { sessionID: "ses_owned", id: "one", name: "owned_snapshot_read" },
      "ses_owned",
      "owned_snapshot_read",
    );
    observation.tool(
      "failed",
      { sessionID: "ses_owned", id: "one" },
      "ses_owned",
      "owned_snapshot_read",
    );
    observation.review({ type: "output", text: complete });
    observation.review({ type: "terminal", reason: "completed" });
    observation.assertComplete();
    expect(observation.snapshot()).toMatchObject({
      validOutput: true,
      toolAttempts: 1,
      toolOutcome: "failed",
    });
    expect(encodeJson(observation.snapshot())).not.toContain("owned_snapshot_read");
  });
  it.each([
    complete.slice(1),
    '{"probe":"wrong","sourceRead":"not-admitted"}',
    '{"probe":"complete","sourceRead":"not-admitted","extra":true}',
  ])("rejects nonexact output %j", (text) => {
    const observation = makeModelObservation();
    observation.review({ type: "output", text });
    observation.review({ type: "terminal", reason: "completed" });
    expect(observation.snapshot().validOutput).toBe(false);
    expect(() => observation.assertComplete()).toThrow("MODEL_OUTPUT_INVALID");
  });
  it("bounds output and refuses late events, unsafe usage and unexpected tool attempts", () => {
    const large = makeModelObservation();
    expect(() => large.review({ type: "output", text: "x".repeat(16 * 1024 + 1) })).toThrow();
    expect(large.snapshot().fault).toBe("MODEL_OUTPUT_LIMIT");
    expect(() => large.review({ type: "usage", inputTokens: -1, outputTokens: null })).toThrow(
      "MODEL_OUTPUT_LIMIT",
    );
    expect(large.snapshot().fault).toBe("MODEL_OUTPUT_LIMIT");
    const ended = makeModelObservation();
    ended.review({ type: "terminal", reason: "failed" });
    expect(() => ended.assertComplete()).toThrow("MODEL_TERMINAL_INCOMPLETE");
    expect(() => ended.review({ type: "output", text: complete })).toThrow();
    expect(() =>
      makeModelObservation().review({ type: "usage", inputTokens: -1, outputTokens: null }),
    ).toThrow();
    expect(() =>
      makeModelObservation().tool(
        "started",
        { sessionID: "ses_owned", id: "one", name: "forbidden" },
        "ses_owned",
        "owned_snapshot_read",
      ),
    ).toThrow();
    const records = makeModelObservation();
    Array.from({ length: 32 }, () =>
      records.review({ type: "usage", inputTokens: null, outputTokens: null }),
    );
    expect(() => records.review({ type: "usage", inputTokens: null, outputTokens: null })).toThrow(
      "MODEL_EVENT_LIMIT_OR_LATE",
    );
  });
});

describe("safe native failure evidence", () => {
  it("retains only the first own-session allowlisted type/status without private payloads", () => {
    const observation = makeModelObservation();
    const privateFailure = {
      sessionID: "ses_owned",
      error: {
        type: "provider.invalid-request",
        status: 400,
        message: "PRIVATE_SENTINEL",
        response: { body: "PRIVATE_SENTINEL" },
        headers: { authorization: "PRIVATE_SENTINEL" },
        cause: "PRIVATE_SENTINEL",
      },
    };
    observation.failure({ ...privateFailure, sessionID: "ses_foreign" }, "ses_owned");
    expect(observation.snapshot().nativeFailure).toBeNull();
    observation.failure(privateFailure, "ses_owned");
    observation.failure(
      { sessionID: "ses_owned", error: { type: "provider.auth", status: 401 } },
      "ses_owned",
    );
    expect(observation.snapshot().nativeFailure).toEqual({
      type: "provider.invalid-request",
      status: 400,
    });
    expect(encodeJson(observation.snapshot())).not.toContain("PRIVATE_SENTINEL");
  });
  it.each([undefined, "401", 99, 600, 400.5, Number.NaN])(
    "projects unknown type and invalid status %j conservatively",
    (status) => {
      const observation = makeModelObservation();
      observation.failure(
        { sessionID: "ses_owned", error: { type: "PRIVATE_UNKNOWN_TYPE", status } },
        "ses_owned",
      );
      expect(observation.snapshot().nativeFailure).toEqual({ type: "other", status: null });
      expect(encodeJson(observation.snapshot())).not.toContain("PRIVATE_UNKNOWN_TYPE");
    },
  );
});

describe("explicit free-model fixture guards", () => {
  const bootstrap = {
    [MODEL_FLAG]: "1",
    [ROOT]: `${SCRATCH_PARENT}/run-second-fixture`,
    [BINARY]: BINARY_PATH,
  };
  const deepseek = {
    ...DEEPSEEK_FIXTURE,
    enabled: true,
    status: "active",
    capabilities: { tools: true },
    cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
  };
  const openrouter = {
    providerID: "openrouter",
    id: "nvidia/nemotron-3-super-120b-a12b:free",
    name: "Nemotron 3 Super (free)",
  } as const;
  const openrouterEntry = { ...deepseek, ...openrouter };
  it.effect.each([
    { fixture: openrouter, expected: "openrouter/nvidia/nemotron-3-super-120b-a12b:free" },
    {
      fixture: { providerID: "openrouter", id: "recursive/flint-v1.0:free", name: "Flint (free)" },
      expected: "openrouter/recursive/flint-v1.0:free",
    },
  ])(
    "carries explicit $expected catalog model into the role task and evidence",
    ({ fixture, expected }) =>
      Effect.gen(function* () {
        const selected =
          decodeBootstrap({ ...bootstrap, [FREE_MODEL_FLAG]: fixture.id }) ??
          refuse("MISSING_FIXTURE_BOOTSTRAP");
        expect(selected.fixture).toEqual(fixture);
        const entry = { ...deepseek, ...fixture };
        const catalog = selectFreeModel([deepseek, entry], selected.mode, selected.fixture);
        expect(catalog).toBe(entry);
        const model = `${catalog.providerID}/${catalog.id}`;
        expect(model).toBe(expected);
        expect(isReviewModel(model)).toBe(true);
        const task = yield* decodeTask({
          id: "fixture-task",
          reviewId: "fixture-review",
          snapshotId: "fixture-snapshot",
          role: "discovery",
          route: { connectionId: "fixture-connection", model, options: {}, fallback: null },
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
        expect(task.route.model).toBe(expected);
        expect(fixtureModel(selected.fixture)).toBe(task.route.model);
      }),
  );
  it.each([
    { change: { providerID: "other" }, code: "EXACT_MODEL_UNAVAILABLE" },
    { change: { id: "nvidia/nemotron-3-super-120b-a12b" }, code: "EXACT_MODEL_UNAVAILABLE" },
    { change: { name: "Nemotron 3 Super" }, code: "FREE_TOOL_MODEL_UNAVAILABLE" },
    {
      change: { cost: [...deepseek.cost, { input: 0, output: 1, cache: { read: 0, write: 0 } }] },
      code: "FREE_TOOL_MODEL_UNAVAILABLE",
    },
  ])("refuses OpenRouter catalog identity/name/price near-matches %j", ({ change, code }) => {
    expect(() =>
      selectFreeModel([{ ...openrouterEntry, ...change }], "model-control", openrouter),
    ).toThrow(code);
  });
  it("keeps default GLM and explicitly selects DeepSeek consistently for dispatch/evidence", () => {
    expect(decodeBootstrap(bootstrap)?.fixture).toEqual(GLM_FIXTURE);
    expect(decodeBootstrap({ ...bootstrap, [FREE_MODEL_FLAG]: GLM_FIXTURE.id })?.fixture).toEqual(
      GLM_FIXTURE,
    );
    const selected =
      decodeBootstrap({ ...bootstrap, [FREE_MODEL_FLAG]: DEEPSEEK_FIXTURE.id }) ??
      refuse("MISSING_FIXTURE_BOOTSTRAP");
    expect(selected.fixture).toEqual(DEEPSEEK_FIXTURE);
    const catalog = selectFreeModel([deepseek], selected.mode, selected.fixture);
    expect(`${catalog.providerID}/${catalog.id}`).toBe("opencode/deepseek-v4.1-flash-free");
    expect(fixtureModel(selected.fixture)).toBe(`${catalog.providerID}/${catalog.id}`);
  });
  it.each([
    "",
    "other",
    "glm-5.3-flash",
    "deepseek-v4.1-flash",
    "opencode/deepseek-v4.1-flash-free",
    "deepseek-v4.1-flash-free\n",
    "nvidia/nemotron-3-super-120b-a12b",
    "nvidia/nemotron-3-super-120b-a12b:free\n",
    "openrouter/nvidia/nemotron-3-super-120b-a12b:free",
    "recursive/flint-v1.0",
  ])("rejects unsupported model selector %j before acquisition", (value) => {
    expect(() => decodeBootstrap({ ...bootstrap, [FREE_MODEL_FLAG]: value })).toThrow(
      "INVALID_FREE_MODEL",
    );
  });
  it.each([GLM_FIXTURE.id, DEEPSEEK_FIXTURE.id, openrouter.id, "recursive/flint-v1.0:free"])(
    "rejects selector %s outside model mode",
    (value) => {
      expect(() => decodeBootstrap({ [FREE_MODEL_FLAG]: value })).toThrow("FREE_MODEL_MODEL_ONLY");
      expect(() =>
        decodeBootstrap({
          ...bootstrap,
          [MODEL_FLAG]: undefined,
          [FLAG]: "1",
          [FREE_MODEL_FLAG]: value,
        }),
      ).toThrow("FREE_MODEL_MODEL_ONLY");
    },
  );
  it("never substitutes GLM when the explicitly selected DeepSeek is absent", () => {
    expect(() =>
      selectFreeModel([{ ...deepseek, ...GLM_FIXTURE }], "model-control", DEEPSEEK_FIXTURE),
    ).toThrow("FREE_TOOL_MODEL_UNAVAILABLE");
  });
  it.each([
    { change: { providerID: "other" }, code: "EXACT_MODEL_UNAVAILABLE" },
    { change: { id: "paid-or-other-model" }, code: "EXACT_MODEL_UNAVAILABLE" },
    { change: { name: GLM_FIXTURE.name }, code: "FREE_TOOL_MODEL_UNAVAILABLE" },
    {
      change: { cost: [...deepseek.cost, { input: 0, output: 0, cache: { read: 0, write: 1 } }] },
      code: "FREE_TOOL_MODEL_UNAVAILABLE",
    },
  ])("refuses selected fixture identity/name/nonzero tier %j", ({ change, code }) => {
    expect(() =>
      selectFreeModel([{ ...deepseek, ...change }], "model-control", DEEPSEEK_FIXTURE),
    ).toThrow(code);
  });
});

describe("fixed Console database guards", () => {
  const model = {
    [MODEL_FLAG]: "1",
    [ROOT]: `${SCRATCH_PARENT}/run-account-test`,
    [BINARY]: BINARY_PATH,
  };
  const info = (type: FileSystem.File.Type, mode = 0o700): FileSystem.File.Info => ({
    type,
    mode,
    dev: 1,
    size: ByteSize.bytes(0),
    mtime: Option.none(),
    atime: Option.none(),
    birthtime: Option.none(),
    ino: Option.none(),
    nlink: Option.none(),
    uid: Option.none(),
    gid: Option.none(),
    rdev: Option.none(),
    blksize: Option.none(),
    blocks: Option.none(),
  });
  it("accepts only the literal Console flag in model mode", () => {
    expect(decodeBootstrap({ ...model, [CONSOLE_FLAG]: "1" })?.consoleAccount).toBe(true);
  });
  it.each(["", "0", "true", "1\n"])("rejects invalid Console flag %j before metadata", (value) => {
    expect(() => decodeBootstrap({ ...model, [CONSOLE_FLAG]: value })).toThrow(
      "INVALID_CONSOLE_ACCOUNT_MODE",
    );
  });
  it("rejects Console selection with zero mode or no run mode", () => {
    expect(() => decodeBootstrap({ [FLAG]: "1", [CONSOLE_FLAG]: "1" })).toThrow(
      "CONSOLE_ACCOUNT_MODEL_ONLY",
    );
    expect(() => decodeBootstrap({ [CONSOLE_FLAG]: "1" })).toThrow("CONSOLE_ACCOUNT_MODEL_ONLY");
    expect(decodeBootstrap({})).toBeUndefined();
    expect(() => decodeBootstrap({ ...model, T3_OPENCODE_AUTH_DB: "/owner/db" })).toThrow(
      "UNSUPPORTED_BOOTSTRAP",
    );
  });
  it.effect("uses only fixed metadata for Console mode and no account metadata otherwise", () =>
    Effect.gen(function* () {
      const paths: string[] = [];
      const fs = FileSystem.makeNoop({
        realPath: (path) =>
          Effect.sync(() => {
            paths.push(path);
            return path;
          }),
        stat: (path) => Effect.succeed(info(path === CONSOLE_DB ? "File" : "Directory")),
      });
      expect(
        yield* probeDatabase(false, model[ROOT]).pipe(
          Effect.provide(Path.layer),
          Effect.provideService(FileSystem.FileSystem, fs),
        ),
      ).toBe(`${model[ROOT]}/native-data/preflight.db`);
      expect(paths).toEqual([]);
      expect(
        yield* probeDatabase(true, model[ROOT]).pipe(
          Effect.provide(Path.layer),
          Effect.provideService(FileSystem.FileSystem, fs),
        ),
      ).toBe(CONSOLE_DB);
      expect(paths).toEqual([CONSOLE_ROOT, `${CONSOLE_ROOT}/native-data`, CONSOLE_DB]);
    }),
  );
  it.effect.each([
    { path: CONSOLE_ROOT, fault: "symlink" },
    { path: `${CONSOLE_ROOT}/native-data`, fault: "symlink" },
    { path: CONSOLE_DB, fault: "symlink" },
    { path: CONSOLE_DB, fault: "missing" },
    { path: CONSOLE_DB, fault: "inconclusive" },
    { path: CONSOLE_ROOT, fault: "type" },
    { path: `${CONSOLE_ROOT}/native-data`, fault: "type" },
    { path: CONSOLE_DB, fault: "type" },
    { path: CONSOLE_ROOT, fault: "permissions" },
  ])("refuses unsafe fixed account metadata %j", (change) =>
    Effect.gen(function* () {
      const fs = FileSystem.makeNoop({
        realPath: (path) =>
          path === change.path && ["missing", "inconclusive"].includes(change.fault)
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: change.fault === "missing" ? "NotFound" : "PermissionDenied",
                  module: "FileSystem",
                  method: "realPath",
                }),
              )
            : Effect.succeed(
                path === change.path && change.fault === "symlink" ? "/external/target" : path,
              ),
        stat: (path) =>
          Effect.succeed(
            info(
              path === change.path && change.fault === "type"
                ? "Unknown"
                : path === CONSOLE_DB
                  ? "File"
                  : "Directory",
              path === change.path && change.fault === "permissions" ? 0o755 : 0o700,
            ),
          ),
      });
      const result = yield* probeDatabase(true, model[ROOT]).pipe(
        Effect.provide(Path.layer),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.result,
      );
      expect(result._tag).toBe("Failure");
    }),
  );
});

describe("sticky model observation faults", () => {
  it.effect.each([
    { kind: "started" as const, id: "late", name: "unexpected-private-name" },
    { kind: "failed" as const, id: "one", name: undefined },
  ])("keeps swallowed post-terminal owned metadata faulted through cleanup: %j", (late) =>
    Effect.gen(function* () {
      const observation = makeModelObservation();
      const completed = yield* Deferred.make<void>();
      const releaseLate = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void>();
      let ended = false;
      let stopping = false;
      observation.tool(
        "started",
        { sessionID: "ses_owned", id: "one", name: "owned_snapshot_read" },
        "ses_owned",
        "owned_snapshot_read",
      );
      observation.tool(
        "failed",
        { sessionID: "ses_owned", id: "one" },
        "ses_owned",
        "owned_snapshot_read",
      );
      observation.review({
        type: "output",
        text: '{"probe":"complete","sourceRead":"not-admitted"}',
      });
      // Mirror only the unchanged binding's ended/stopping stream-failure boundary.
      // This stream stays owned until its delayed event and finalizer have settled.
      const consumer = yield* Stream.concat(
        Stream.make("completed" as const),
        Stream.fromEffect(Deferred.await(releaseLate).pipe(Effect.as("late" as const))),
      ).pipe(
        Stream.tap((event) =>
          Effect.sync(() => {
            if (event === "late")
              observation.tool(
                late.kind,
                {
                  sessionID: "ses_owned",
                  id: late.id,
                  ...(late.name === undefined ? {} : { name: late.name }),
                },
                "ses_owned",
                "owned_snapshot_read",
              );
          }),
        ),
        Stream.runForEach((event) =>
          event === "completed"
            ? Effect.sync(() => {
                observation.review({ type: "terminal", reason: "completed" });
                ended = true;
              }).pipe(Effect.andThen(Deferred.succeed(completed, undefined)), Effect.asVoid)
            : Effect.void,
        ),
        Effect.matchCauseEffect({
          onFailure: () =>
            ended || stopping ? Effect.void : Effect.die("Unexpected pre-terminal stream failure"),
          onSuccess: () => Effect.void,
        }),
        Effect.ensuring(Deferred.succeed(closed, undefined)),
        Effect.forkChild,
      );
      yield* Deferred.await(completed);
      observation.assertComplete();
      expect(yield* Deferred.isDone(closed)).toBe(false);
      stopping = true;
      yield* Deferred.succeed(releaseLate, undefined);
      yield* Fiber.join(consumer);
      yield* Deferred.await(closed);
      const finalResult = yield* Effect.exit(Effect.try(() => observation.assertNoFault()));
      const evidence = { ...observation.snapshot(), controlSucceeded: Exit.isSuccess(finalResult) };
      expect(evidence).toMatchObject({
        validOutput: true,
        terminal: "completed",
        fault: "MODEL_EVENT_LIMIT_OR_LATE",
        controlSucceeded: false,
      });
      expect(() => observation.assertComplete()).toThrow("MODEL_EVENT_LIMIT_OR_LATE");
      expect(encodeJson(evidence)).not.toContain("unexpected-private-name");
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
    const guard = makeRequestGuard(bootstrap.mode);
    const sourceReview = process.env[SOURCE_FLAG] === "1";
    const modelObservation = makeModelObservation(
      sourceReview ? decodeSourceReviewOutput : decodeProbeOutput,
    );
    let sendAcknowledged = false;
    let dispatchedPromptSha256: string | null = null;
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
      const database = yield* probeDatabase(bootstrap.consoleAccount, root);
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
      let nativeConfig = encodeJson(SAFE_CONFIG);
      if (bootstrap.mode === "model-control") {
        const helper = yield* fs.readFile(
          yield* path.fromFileUrl(new URL("./OpenCodeToolTrace.test-helper.mjs", import.meta.url)),
        );
        const pluginRoot = path.join(root, "native-tool-trace");
        yield* fs.makeDirectory(pluginRoot, { mode: 0o700 });
        const helperPath = path.join(pluginRoot, "server.js");
        yield* fs.writeFile(helperPath, helper, { mode: 0o600, flag: "wx" });
        yield* fs.writeFileString(
          path.join(pluginRoot, "package.json"),
          encodeJson({ type: "module" }),
          { mode: 0o600, flag: "wx" },
        );
        yield* fs.writeFileString(
          path.join(pluginRoot, "tool-trace-config.json"),
          encodeJson({ providerID: bootstrap.fixture.providerID, id: bootstrap.fixture.id }),
          { mode: 0o600, flag: "wx" },
        );
        nativeConfig = encodeJson({ ...SAFE_CONFIG, plugins: [pluginRoot] });
        observations.toolTraceHelperSha256 = sha256(helper);
      }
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
        OPENCODE_DB: database,
        TMPDIR: path.join(root, "tmp"),
        OPENCODE_CONFIG_CONTENT: nativeConfig,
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
            const model = yield* Effect.try(() =>
              selectFreeModel(catalog.data, bootstrap.mode, bootstrap.fixture),
            );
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
                  invoke: (name, args) =>
                    Effect.suspend(() => {
                      toolInvocations++;
                      if (sourceReview && name === "snapshot.read" && args.path === REVIEW_PATH)
                        return Effect.succeed({ path: REVIEW_PATH, text: REVIEW_SOURCE });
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
            // Observe the same canonical subscription; never retain native tool arguments/results.
            const observedConnection =
              bootstrap.mode === "model-control"
                ? {
                    ...current,
                    events: current.events.pipe(
                      Effect.map((events) =>
                        events.pipe(
                          Stream.tap((event) =>
                            Effect.sync(() => {
                              if (guard.promptCount() !== 1 || !owned.sessionID || !owned.mcpName)
                                return;
                              const toolName = `${owned.mcpName}_snapshot_read`;
                              if (event.type === "session.execution.failed")
                                modelObservation.failure(event.data, owned.sessionID);
                              else if (event.type === "session.tool.input.started")
                                modelObservation.tool(
                                  "started",
                                  event.data,
                                  owned.sessionID,
                                  toolName,
                                );
                              else if (event.type === "session.tool.success")
                                modelObservation.tool(
                                  "success",
                                  event.data,
                                  owned.sessionID,
                                  toolName,
                                );
                              else if (event.type === "session.tool.failed")
                                modelObservation.tool(
                                  "failed",
                                  event.data,
                                  owned.sessionID,
                                  toolName,
                                );
                            }),
                          ),
                        ),
                      ),
                    ),
                  }
                : current;
            runtime = yield* OpenCode2Review.open(observedConnection, input).pipe(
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
            const ownedMcp = inventory.data.filter((entry) => entry.name === owned.mcpName);
            expect(ownedMcp.map((entry) => entry.status.status)).toEqual(["connected"]);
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
            if (bootstrap.mode === "model-control") {
              stage = "model-control-observation";
              guard.setOwnedSession(session.id);
              const currentRuntime = runtime;
              const monitor = yield* currentRuntime.events.pipe(
                Stream.takeUntil((event) => event.type === "terminal"),
                Stream.runForEach((event) => Effect.sync(() => modelObservation.review(event))),
                Effect.timeout("60 seconds"),
                Effect.forkIn(bindingScope, { startImmediately: true }),
              );
              const text = sourceReview
                ? sourceReviewPrompt(ownedMcp[0]!.name)
                : modelPrompt(ownedMcp[0]!.name);
              dispatchedPromptSha256 = sha256(text);
              // Like the production runner, open source access only right before dispatch.
              if (sourceReview) yield* lease!.admit;
              yield* currentRuntime.send({
                text,
                outputSchema: sourceReview ? SOURCE_REVIEW_OUTPUT_SCHEMA : PROBE_OUTPUT_SCHEMA,
              });
              sendAcknowledged = true;
              yield* Fiber.join(monitor);
              yield* Effect.try(() => modelObservation.assertComplete());
              expect(toolInvocations).toBe(sourceReview ? 1 : 0);
            }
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
    // Recheck after owned stream/scope cleanup, including faults swallowed by the binding consumer.
    const observationResult =
      bootstrap.mode === "model-control"
        ? yield* Effect.exit(Effect.try(() => modelObservation.assertNoFault()))
        : Exit.void;
    if (Exit.isFailure(observationResult)) stages.push("MODEL_OBSERVATION_FAULT");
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
            scope:
              bootstrap.mode === "model-control"
                ? "binding-model-control-observation-only"
                : "binding-control-host-only",
            mode: bootstrap.mode,
            consoleAccount: bootstrap.consoleAccount,
            directAccountDatabase: bootstrap.consoleAccount,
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
            submittedModelPrompts: guard.promptCount(),
            ...(bootstrap.mode === "model-control"
              ? {
                  modelObservation: {
                    fixedPromptSha256: dispatchedPromptSha256,
                    outputSchemaSha256: sha256(encodeJson(PROBE_OUTPUT_SCHEMA)),
                    exactModel: fixtureModel(bootstrap.fixture),
                    sendAcknowledged,
                    ...modelObservation.snapshot(),
                    enforcementClaim: "unqualified-native-tool-outcome-only",
                  },
                }
              : {}),
            toolInvocations,
            blockedRequests,
            spawns,
            httpRequests: guard.count(),
            httpPhaseRequests: guard.phaseCounts(),
            owned,
            observations,
            acknowledgments,
            stages,
            controlSucceeded: Exit.isSuccess(result) && Exit.isSuccess(observationResult),
            limitations: [
              "TRUSTED_HOST_POLICY",
              "INHERITED_PROCESS_CWD",
              "NATIVE_STARTUP_NETWORK_UNKNOWN",
              "NATIVE_INTERNAL_REQUESTS_UNKNOWN",
              "NATIVE_COST_UNKNOWN",
              "REMOTE_STOP_UNKNOWN",
              "DESCENDANT_STOP_UNKNOWN",
              "FULL_MANAGER_ENGINE_CLIENT_UNTESTED",
              ...(bootstrap.consoleAccount
                ? ["PERSISTENT_TASK_ACCOUNT_DATABASE", "TRUSTED_CONSOLE_POLICY"]
                : []),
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
      toolInvocations !== (process.env[SOURCE_FLAG] === "1" ? 1 : 0)
    )
      return yield* new PreflightFailure({ code: "PREFLIGHT_INCONCLUSIVE_SEE_OWNED_EVIDENCE" });
  });

// Keep bootstrap validation ahead of even the real platform-service acquisition.
const preflight = (expectedMode: ProbeMode) =>
  Effect.gen(function* () {
    const bootstrap = yield* Effect.try({
      try: () => decodeBootstrap(process.env),
      catch: () => new PreflightFailure({ code: "INVALID_BOOTSTRAP" }),
    });
    if (!bootstrap) return yield* new PreflightFailure({ code: "EXPLICIT_OPT_IN_REQUIRED" });
    if (bootstrap.mode !== expectedMode)
      return yield* new PreflightFailure({ code: "OPT_IN_MODE_MISMATCH" });
    return yield* runPreflight(bootstrap).pipe(Effect.provide(NodeServices.layer));
  });

describe.runIf(process.env[FLAG] !== undefined)(
  "opt-in native binding/control/host preflight",
  () => {
    it.live(
      "observes one exact pinned server without model or source work",
      () => preflight("control-only"),
      185_000,
    );
  },
);

describe.runIf(process.env[MODEL_FLAG] !== undefined)(
  "opt-in synthetic model-control observation",
  () => {
    it.live(
      "observes one exact model dispatch with source admission closed",
      () => preflight("model-control"),
      185_000,
    );
  },
);
