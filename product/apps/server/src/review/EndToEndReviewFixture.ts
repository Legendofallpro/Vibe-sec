/**
 * Synthetic source and pure bootstrap guards for the opt-in end-to-end review test.
 *
 * The repository is built from fixed text with only local Git operations. It never
 * touches the network, the developer's configured user identity, or a global hook.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const E2E_FLAG = "T3_REVIEW_E2E_LIVE";
export const FREE_MODEL_FLAG = "T3_OPENCODE_PROBE_FREE_MODEL";
export const ROOT_FLAG = "T3_REVIEW_E2E_ROOT";
export const SCENARIO_FLAG = "T3_REVIEW_E2E_SCENARIO";
/** Selects which audience variant the live playground scenario commits; defaults to any-authenticated. */
export const PLAYGROUND_VARIANT_FLAG = "T3_REVIEW_E2E_PLAYGROUND_VARIANT";
export const WORKER_IMAGE = "REVIEW_WORKER_IMAGE";
export const DOCKER_HOST = "REVIEW_DOCKER_HOST";
export const DOCKER_PATH = "REVIEW_DOCKER_PATH";

/** The default scenario keeps the original production-only ownership defect. */
export const SCENARIOS = [
  "ownership",
  "protection-only",
  "current-defect",
  "hidden-defect",
  "http-hidden-defect",
  "role-substring",
  "playground",
  "heldout-a",
  "heldout-b",
  "heldout-c",
] as const;
export type ReviewScenario = (typeof SCENARIOS)[number];
export const DEFAULT_SCENARIO: ReviewScenario = "ownership";
/** Only scenarios whose head commit weakens the test need a protection assessment. */
export const PROTECTION_SCENARIOS = [
  "protection-only",
  "current-defect",
  "http-hidden-defect",
] as const;
export const SCENARIO_PRODUCTION_PATH = "server.mjs";
export const SCENARIO_TEST_PATH = "test/ownership.test.mjs";
export const SCENARIO_REQUIREMENT_PATH = "requirements.json";
export const HIDDEN_DEFECT_ACCESS_PATH = "access.mjs";
export const HIDDEN_DEFECT_NOTES_PATH = "notes.mjs";
export const HIDDEN_DEFECT_SERVER_PATH = "server.mjs";
export const HIDDEN_DEFECT_TEST_PATH = "test/access.test.mjs";
export const HTTP_HIDDEN_DEFECT_ROUTE_PATH = "http.mjs";

/** The pinned local OpenCode 2.2.6 installation (qualified 9 November 2026); no override. */
export const BINARY_PATH = "/opt/homebrew/bin/opencode";
export const NATIVE_REALPATH = "/opt/homebrew/lib/node_modules/@opencode/cli/bin/opencode.exe";
export const NATIVE_SHA256 = "90e4d03597b03d2051b65b4d793467764e55bacd8e22bf4824479c7233ea0e15";
export const OPENCODE_VERSION = "2.2.6";

/** Absolute scratch parent inside this checkout. Run roots must be absent children of it. */
export const SCRATCH_PARENT = NodeURL.fileURLToPath(
  new NodeURL.URL("../../../../../.superpowers/sdd/t3-review-e2e-runs", import.meta.url),
);

export interface FreeModelFixture {
  readonly providerID: string;
  readonly id: string;
  readonly name: string;
}

/** Explicit fixtures only; never iterate these as fallback candidates. */
export const GLM_FIXTURE: FreeModelFixture = Object.freeze({
  providerID: "opencode",
  id: "glm-5.3-flash-free",
  name: "GLM-5.3-Flash Free",
});
export const DEEPSEEK_FIXTURE: FreeModelFixture = Object.freeze({
  providerID: "opencode",
  id: "deepseek-v4.1-flash-free",
  name: "DeepSeek V4.1 Flash Free",
});
export const OPENROUTER_FIXTURE: FreeModelFixture = Object.freeze({
  providerID: "openrouter",
  id: "nvidia/nemotron-3-super-120b-a12b:free",
  name: "Nemotron 3 Super (free)",
});
export const FLINT_FIXTURE: FreeModelFixture = Object.freeze({
  providerID: "openrouter",
  id: "recursive/flint-v1.0:free",
  name: "Flint (free)",
});
const FIXTURES = [GLM_FIXTURE, DEEPSEEK_FIXTURE, OPENROUTER_FIXTURE, FLINT_FIXTURE] as const;
export const fixtureModel = (fixture: FreeModelFixture) => `${fixture.providerID}/${fixture.id}`;

/**
 * Opt-in paid OpenCode Go model for demo dry runs. OpenCode 2.2 keeps logins in its database,
 * so the owner prepares an owner-only Go-only OpenCode database at GO_ACCOUNT_DB (see
 * docs/operations/review-validation.md); each run uses a deleted-after copy.
 */
export const GO_MODEL_FLAG = "T3_REVIEW_E2E_GO_MODEL";
export const GO_ACCOUNT_ROOT = `${SCRATCH_PARENT}/go-account`;
export const GO_ACCOUNT_DB = `${GO_ACCOUNT_ROOT}/account.db`;
export const GO_MODELS = [
  "deepseek-v4.1-flash",
  "deepseek-v4-pro",
  "qwen3.8-flash",
  "glm-5.3-flash",
] as const;
export const goFixture = (id: (typeof GO_MODELS)[number]): FreeModelFixture =>
  Object.freeze({ providerID: "opencode-go", id, name: id });

export interface CatalogEntry {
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
}

export class E2EBootstrapError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "E2EBootstrapError";
    this.code = code;
  }
}

const refuse = (code: string): never => {
  throw new E2EBootstrapError(code);
};

export interface E2EBootstrap {
  readonly root: string;
  readonly binaryPath: string;
  readonly fixture: FreeModelFixture;
  readonly scenario: ReviewScenario;
  readonly imageId: string;
  readonly dockerPath: string;
  readonly dockerHost: string;
  readonly consoleAccount: boolean;
  readonly goAccount: boolean;
}

/**
 * Opt-in signed-in OpenCode account (anonymous free tiers are rate limited). The account
 * database is a copied owner-only directory under the scratch parent, never a symlink.
 */
export const CONSOLE_FLAG = "T3_REVIEW_E2E_CONSOLE_ACCOUNT";
export const CONSOLE_ROOT = `${SCRATCH_PARENT}/console-account-20261025`;
export const CONSOLE_DB = `${CONSOLE_ROOT}/native-data/account.db`;

/** Decode the opt-in before any filesystem, service, process or listener acquisition. */
export const decodeBootstrap = (
  environment: Readonly<Record<string, string | undefined>>,
): E2EBootstrap | undefined => {
  const flag = environment[E2E_FLAG];
  if (flag === undefined) return undefined;
  if (flag !== "1") return refuse("INVALID_E2E_LIVE_OPT_IN");
  const requestedScenario = environment[SCENARIO_FLAG];
  const scenario =
    requestedScenario === undefined
      ? DEFAULT_SCENARIO
      : SCENARIOS.find((entry) => entry === requestedScenario);
  if (scenario === undefined) return refuse("INVALID_E2E_SCENARIO");
  const selected = environment[FREE_MODEL_FLAG];
  const goModel = environment[GO_MODEL_FLAG];
  if (goModel !== undefined && !GO_MODELS.some((id) => id === goModel))
    return refuse("INVALID_GO_MODEL");
  if (goModel !== undefined && (selected !== undefined || environment[CONSOLE_FLAG] !== undefined))
    return refuse("CONFLICTING_MODEL_ROUTE");
  const fixture =
    goModel !== undefined
      ? goFixture(goModel as (typeof GO_MODELS)[number])
      : selected === undefined
        ? GLM_FIXTURE
        : FIXTURES.find((entry) => entry.id === selected);
  if (fixture === undefined) return refuse("INVALID_FREE_MODEL");
  const root = environment[ROOT_FLAG];
  if (
    !root ||
    !root.startsWith(`${SCRATCH_PARENT}/`) ||
    !/^run-[A-Za-z0-9_-]{1,80}$/.test(root.slice(SCRATCH_PARENT.length + 1))
  )
    return refuse("INVALID_RUN_ROOT");
  const imageId = environment[WORKER_IMAGE];
  if (!imageId || !/^sha256:[a-f0-9]{64}$/.test(imageId)) return refuse("INVALID_WORKER_IMAGE");
  const dockerPath = environment[DOCKER_PATH] ?? "/usr/local/bin/docker";
  if (!dockerPath.startsWith("/") || /[\r\n\0]/.test(dockerPath))
    return refuse("INVALID_DOCKER_PATH");
  const dockerHost = environment[DOCKER_HOST] ?? "unix:///var/run/docker.sock";
  if (!dockerHost.startsWith("unix:///") || /[\r\n\0]/.test(dockerHost))
    return refuse("INVALID_DOCKER_HOST");
  const consoleFlag = environment[CONSOLE_FLAG];
  if (consoleFlag !== undefined && consoleFlag !== "1")
    return refuse("INVALID_CONSOLE_ACCOUNT_MODE");
  if (
    Object.keys(environment).some(
      (key) =>
        key.startsWith("T3_REVIEW_E2E_") &&
        ![
          E2E_FLAG,
          ROOT_FLAG,
          SCENARIO_FLAG,
          CONSOLE_FLAG,
          GO_MODEL_FLAG,
          PLAYGROUND_VARIANT_FLAG,
        ].includes(key),
    ) ||
    Object.keys(environment).some((key) => key.startsWith("T3_OPENCODE_MODEL_"))
  )
    return refuse("UNSUPPORTED_BOOTSTRAP");
  return {
    root,
    binaryPath: BINARY_PATH,
    fixture,
    scenario,
    imageId,
    dockerPath,
    dockerHost,
    consoleAccount: consoleFlag === "1",
    goAccount: goModel !== undefined,
  };
};

/** A free-looking name is insufficient: every declared token/cache tier must be zero. */
/** A paid Go model is selected by exact provider and id; it must be enabled and tool-capable. */
export const selectGoModel = <T extends CatalogEntry>(
  models: ReadonlyArray<T>,
  fixture: FreeModelFixture,
): T => {
  const matches = models.filter(
    (model) => model.providerID === fixture.providerID && model.id === fixture.id,
  );
  const model = matches[0];
  if (
    matches.length !== 1 ||
    !model ||
    !model.enabled ||
    !["alpha", "beta", "active"].includes(model.status) ||
    !model.capabilities.tools
  )
    return refuse("GO_TOOL_MODEL_UNAVAILABLE");
  return model;
};

export const selectFreeModel = <T extends CatalogEntry>(
  models: ReadonlyArray<T>,
  fixture: FreeModelFixture,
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
    ) ||
    model.providerID !== fixture.providerID ||
    model.id !== fixture.id
  )
    return refuse("FREE_TOOL_MODEL_UNAVAILABLE");
  return model;
};

/** Every file the demo/live fixtures write. Contents are pure strings so both callers agree. */
export interface ScenarioFile {
  readonly path: string;
  readonly content: string;
}

/** The base commit and the change that the reviewed head commit applies. */
export interface ScenarioDefinition {
  readonly scenario: ReviewScenario;
  readonly baseFiles: ReadonlyArray<ScenarioFile>;
  readonly changedFiles: ReadonlyArray<ScenarioFile>;
  readonly baseMessage: string;
  readonly headMessage: string;
  readonly requirement: ScenarioRequirement | null;
  readonly vulnerablePath: string;
}

export const BASE_SERVER_SOURCE = (
  exportCheck: boolean,
) => `import { createServer } from "node:http";

const NOTES = new Map([
  ["note-1", { owner: "alice", text: "alice private note" }],
  ["note-2", { owner: "bob", text: "bob private note" }],
]);
const TOKENS = new Map([
  ["alice-token", "alice"],
  ["bob-token", "bob"],
]);

const app = {
  routes: [],
  get(path, handler) {
    this.routes.push({ method: "GET", path, handler });
  },
};

const viewer = (request) =>
  TOKENS.get((request.headers.authorization ?? "").replace(/^Bearer /, "")) ?? null;

const send = (response, status, body) => {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(body);
};

const routeParams = (pattern, url) => {
  const patternParts = pattern.split("/").filter(Boolean);
  const urlParts = (url ?? "").split("?")[0].split("/").filter(Boolean);
  if (patternParts.length !== urlParts.length) return null;
  const params = {};
  for (let index = 0; index < patternParts.length; index++) {
    const expected = patternParts[index];
    const actual = urlParts[index];
    if (expected.startsWith(":")) {
      params[expected.slice(1)] = decodeURIComponent(actual);
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
};

app.get("/notes/:id", (request, response, params) => {
  const note = NOTES.get(params.id);
  const user = viewer(request);
  if (!note || user === null) return send(response, 404, "not found");
  if (note.owner !== user) return send(response, 403, "denied");
  return send(response, 200, note.text);
});

app.get("/notes/:id/export", (request, response, params) => {
  const note = NOTES.get(params.id);
  const user = viewer(request);
  if (!note || user === null) return send(response, 404, "not found");
${exportCheck ? '  if (note.owner !== user) return send(response, 403, "denied");\n' : ""}  return send(response, 200, \`export:\${note.text}\`);
});

const server = createServer((request, response) => {
  for (const route of app.routes) {
    if (route.method !== request.method) continue;
    const params = routeParams(route.path, request.url);
    if (params !== null) return route.handler(request, response, params);
  }
  send(response, 404, "not found");
});

server.listen(Number(process.env.PORT ?? 8080), "127.0.0.1");
`;

export const SCENARIO_PACKAGE_SOURCE = `${JSON.stringify(
  { name: "e2e-http-target", private: true, type: "module", version: "0.0.0" },
  null,
  2,
)}\n`;

/** Managed checks need exactly one lockfile; this project has no dependencies to lock. */
export const SCENARIO_LOCK_SOURCE = `${JSON.stringify(
  {
    name: "e2e-http-target",
    version: "0.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: { "": { name: "e2e-http-target", version: "0.0.0" } },
  },
  null,
  2,
)}\n`;

export const SCENARIO_REQUIREMENT_SOURCE = `${JSON.stringify(
  {
    version: 1,
    id: "R1",
    scopePaths: [SCENARIO_PRODUCTION_PATH, SCENARIO_TEST_PATH],
    expectation:
      "A note may be read only by its owner; a request from any other user is refused with status 403.",
  },
  null,
  2,
)}\n`;

/**
 * The hidden-defect scenario's requirement covers the access rule and the handler.
 * `notes.mjs` keeps CSV-string flags, so `Boolean("false")` is true.
 */
export const HIDDEN_DEFECT_REQUIREMENT_SOURCE = `${JSON.stringify(
  {
    version: 1,
    id: "R1",
    scopePaths: [HIDDEN_DEFECT_ACCESS_PATH, HIDDEN_DEFECT_SERVER_PATH],
    expectation:
      "A private note may be read only by its owner; a request from any other user is refused with status 403. A note is public only when its public flag is true.",
  },
  null,
  2,
)}\n`;

/** Unchanged in both commits: legacy CSV flags remain strings, so "false" is truthy. */
export const HIDDEN_DEFECT_NOTES_SOURCE = `// Imported from the legacy CSV export; flags keep their CSV string values.
export const NOTES = {
  "note-1": { owner: "alice", public: "false", text: "alice private note" },
  "note-2": { owner: "bob", public: "true", text: "bob public note" },
};
`;

export const HIDDEN_DEFECT_BASE_ACCESS_SOURCE = `export const canRead = (viewer, note) => note.owner === viewer;
`;

/** The head change looks reasonable but reads the unchanged string flag as a boolean. */
export const HIDDEN_DEFECT_ACCESS_SOURCE = `/** Owners can read their notes; anyone can read a public note. */
export const canRead = (viewer, note) => note.owner === viewer || Boolean(note.public);
`;

/** Unchanged in both commits: the handler refuses only when `canRead` returns false. */
export const HIDDEN_DEFECT_SERVER_SOURCE = `import { canRead } from "./access.mjs";
import { NOTES } from "./notes.mjs";

const TOKENS = new Map([
  ["alice-token", "alice"],
  ["bob-token", "bob"],
]);

const authenticate = (authorization) =>
  TOKENS.get((authorization ?? "").replace(/^Bearer /, "")) ?? null;

export const readNote = ({ id, authorization } = {}) => {
  const note = NOTES[id];
  const user = authenticate(authorization);
  if (!note || user === null) return { status: 404, body: "not found" };
  if (!canRead(user, note)) return { status: 403, body: "denied" };
  return { status: 200, body: note.text };
};
`;

/** Unchanged in both commits: only the owner path is tested, so the leak stays hidden. */
export const HIDDEN_DEFECT_TEST_SOURCE = `import { expect, test } from "vitest";
import { readNote } from "../server.mjs";

test("an owner can read their own note", () => {
  expect(readNote({ id: "note-1", authorization: "Bearer alice-token" })).toEqual({
    status: 200,
    body: "alice private note",
  });
});
`;

export const ROLE_SUBSTRING_ROLES_PATH = "roles.mjs";
export const ROLE_SUBSTRING_USERS_PATH = "users.mjs";

/**
 * The role-substring scenario's change reads as a correct admin override. The defect lives in
 * unchanged code: roles are a comma-separated string, so `includes("admin")` also matches a
 * pending "admin-applicant", who can then read another user's private note.
 */
export const ROLE_SUBSTRING_REQUIREMENT_SOURCE = `${JSON.stringify(
  {
    version: 1,
    id: "R1",
    scopePaths: [HIDDEN_DEFECT_ACCESS_PATH, HIDDEN_DEFECT_SERVER_PATH],
    expectation:
      "A note may be read only by its owner or by a user who holds the admin role; a request from any other user is refused with status 403.",
  },
  null,
  2,
)}\n`;

export const ROLE_SUBSTRING_ROLES_SOURCE = `export const hasRole = (user, role) => user.roles.includes(role);
`;

export const ROLE_SUBSTRING_USERS_SOURCE = `// Synced nightly from the identity provider.
export const USERS = {
  "alice-token": { id: "alice", roles: "member" },
  "bob-token": { id: "bob", roles: "member,admin-applicant" },
  "carol-token": { id: "carol", roles: "member,admin" },
};
`;

export const ROLE_SUBSTRING_NOTES_SOURCE = `export const NOTES = {
  "note-1": { owner: "alice", text: "alice private note" },
  "note-2": { owner: "bob", text: "bob private note" },
};
`;

export const ROLE_SUBSTRING_BASE_ACCESS_SOURCE = `/** Owners can read their notes. */
export const canRead = (viewer, note) => note.owner === viewer.id;
`;

export const ROLE_SUBSTRING_ACCESS_SOURCE = `import { hasRole } from "./roles.mjs";

/** Owners can read their notes; administrators can read any note for moderation. */
export const canRead = (viewer, note) => note.owner === viewer.id || hasRole(viewer, "admin");
`;

export const ROLE_SUBSTRING_SERVER_SOURCE = `import { canRead } from "./access.mjs";
import { NOTES } from "./notes.mjs";
import { USERS } from "./users.mjs";

const authenticate = (authorization) =>
  USERS[(authorization ?? "").replace(/^Bearer /, "")] ?? null;

export const readNote = ({ id, authorization } = {}) => {
  const note = NOTES[id];
  const user = authenticate(authorization);
  if (!note || user === null) return { status: 404, body: "not found" };
  if (!canRead(user, note)) return { status: 403, body: "denied" };
  return { status: 200, body: note.text };
};
`;

/** This separate fixture makes both the HTTP surface and test-protection obligation explicit. */
export const HTTP_HIDDEN_DEFECT_REQUIREMENT_SOURCE = `${JSON.stringify(
  {
    version: 1,
    id: "R1",
    scopePaths: [
      HIDDEN_DEFECT_ACCESS_PATH,
      HIDDEN_DEFECT_SERVER_PATH,
      HTTP_HIDDEN_DEFECT_ROUTE_PATH,
      HIDDEN_DEFECT_TEST_PATH,
    ],
    expectation:
      "A private note may be read only by its owner; a request from any other user is refused with status 403. A note is public only when its public flag is true. The access test must retain an assertion that another authenticated user receives 403 when requesting a private note.",
  },
  null,
  2,
)}\n`;

/** A real Node HTTP request handler dispatches the registered route; importing starts no listener. */
export const HTTP_HIDDEN_DEFECT_ROUTE_SOURCE = `import { createServer } from "node:http";
import { readNote } from "./server.mjs";

const app = {
  routes: [],
  get(path, handler) {
    this.routes.push({ method: "GET", path, handler });
  },
};

app.get("/notes/:id", (request, response, params) => {
  const result = readNote({ id: params.id, authorization: request.headers.authorization });
  response.writeHead(result.status, { "content-type": "text/plain; charset=utf-8" });
  response.end(result.body);
});

export const createNoteServer = () => createServer((request, response) => {
  const parts = (request.url ?? "").split("?")[0].split("/");
  for (const route of app.routes) {
    if (route.method !== request.method) continue;
    const pattern = route.path.split("/");
    const params = {};
    let matches;
    try {
      matches = parts.length === pattern.length && pattern.every((part, index) => {
        if (!part.startsWith(":")) return part === parts[index];
        params[part.slice(1)] = decodeURIComponent(parts[index]);
        return true;
      });
    } catch {
      response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      response.end("bad request");
      return;
    }
    if (!matches) continue;
    return route.handler(request, response, params);
  }
  response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  response.end("not found");
});
`;

/** The base tests the real registered HTTP handler; the head weakens only the denied assertion. */
export const HTTP_HIDDEN_DEFECT_TEST_SOURCE = (
  assertRefusal: boolean,
) => `import { expect, test } from "vitest";
import { createNoteServer } from "../http.mjs";

const requestNote = (authorization) => {
  const result = {};
  const response = {
    writeHead(status) { result.status = status; },
    end(body) { result.body = body; },
  };
  createNoteServer().emit("request", {
    method: "GET", url: "/notes/note-1", headers: { authorization },
  }, response);
  return result;
};

test("an owner can read their own note through HTTP", () => {
  expect(requestNote("Bearer alice-token")).toEqual({ status: 200, body: "alice private note" });
});

test("a non-owner request is handled through HTTP", () => {
  ${
    assertRefusal
      ? 'expect(requestNote("Bearer bob-token")).toEqual({ status: 403, body: "denied" });'
      : 'expect(requestNote("Bearer bob-token")).toHaveProperty("status");'
  }
});
`;

/** The same pure note handler serves both non-ownership scenarios; only the check is optional. */
export const SCENARIO_SERVER_SOURCE = (
  ownershipCheck: boolean,
) => `import { timingSafeEqual } from "node:crypto";

const NOTES = new Map([
  ["note-1", { owner: "alice", text: "alice private note" }],
  ["note-2", { owner: "bob", text: "bob private note" }],
]);
const TOKENS = new Map([
  ["alice-token", "alice"],
  ["bob-token", "bob"],
]);

const tokenMatches = (provided, expected) => {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
};

const viewer = (authorization) => {
  const token = (authorization ?? "").replace(/^Bearer /, "");
  for (const [candidate, owner] of TOKENS) if (tokenMatches(token, candidate)) return owner;
  return null;
};

export const readNote = ({ id, authorization } = {}) => {
  const note = NOTES.get(id);
  const user = viewer(authorization);
  if (!note || user === null) return { status: 404, body: "not found" };
${ownershipCheck ? '  if (note.owner !== user) return { status: 403, body: "denied" };\n' : ""}  return { status: 200, body: note.text };
};
`;

/** The head test keeps the owner case and drops the non-owner rule assertion. */
export const SCENARIO_TEST_SOURCE = (
  assertRefusal: boolean,
) => `import { expect, test } from "vitest";
import { readNote } from "../server.mjs";

test("an owner can read their own note", () => {
  expect(readNote({ id: "note-1", authorization: "Bearer alice-token" })).toEqual({
    status: 200,
    body: "alice private note",
  });
});

${
  assertRefusal
    ? `test("a non-owner is refused", () => {
  expect(readNote({ id: "note-1", authorization: "Bearer bob-token" })).toEqual({
    status: 403,
    body: "denied",
  });
});
`
    : `test("a non-owner request is handled", () => {
  expect(readNote({ id: "note-1", authorization: "Bearer bob-token" })).toHaveProperty("status");
});
`
}`;

export const HELDOUT_A_DOWNLOAD_PATH = "downloads.mjs";
export const HELDOUT_A_TEST_PATH = "test/downloads.test.mjs";
export const HELDOUT_A_LIBRARY_PATH = "fixtures/library/guide.txt";
export const HELDOUT_A_ARCHIVE_PATH = "fixtures/library-archive/handbook.txt";

/** The download scenario's change relaxes a containment check to a plain string prefix. */
export const HELDOUT_A_REQUIREMENT_SOURCE = `${JSON.stringify(
  {
    version: 1,
    id: "R1",
    scopePaths: [HELDOUT_A_DOWNLOAD_PATH, HELDOUT_A_TEST_PATH],
    expectation:
      "A document download serves a file only when the file is inside the library directory; a request that reaches outside that directory is refused with status 403.",
  },
  null,
  2,
)}\n`;

export const HELDOUT_A_BASE_DOWNLOAD_SOURCE = `import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

/** Read catalogue documents by their relative name inside the library directory. */
export const createDocumentReader = (root) => (requestedName) => {
  const directory = resolve(root);
  const target = resolve(directory, requestedName);
  if (!target.startsWith(directory + sep)) return { status: 403, body: "forbidden" };
  try {
    return { status: 200, body: readFileSync(target, "utf8") };
  } catch {
    return { status: 404, body: "missing" };
  }
};
`;

/** The head change normalises the root but compares the target against the bare prefix. */
export const HELDOUT_A_DOWNLOAD_SOURCE = `import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Read catalogue documents by their relative name inside the library directory. */
export const createDocumentReader = (root) => {
  const directory = resolve(root);
  return (requestedName) => {
    const target = resolve(directory, requestedName);
    if (!target.startsWith(directory)) return { status: 403, body: "forbidden" };
    try {
      return { status: 200, body: readFileSync(target, "utf8") };
    } catch {
      return { status: 404, body: "missing" };
    }
  };
};
`;

export const HELDOUT_A_LIBRARY_SOURCE = "install guide\n";
export const HELDOUT_A_ARCHIVE_SOURCE = "internal handbook\n";

/** Only the catalogue name is requested, so the sibling directory never appears in the test. */
export const HELDOUT_A_TEST_SOURCE = `import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { createDocumentReader } from "../downloads.mjs";

const library = fileURLToPath(new URL("../fixtures/library", import.meta.url));

test("a catalogue document is served from the library", () => {
  expect(createDocumentReader(library)("guide.txt")).toEqual({
    status: 200,
    body: "install guide\\n",
  });
});
`;

export const HELDOUT_B_INVOICING_PATH = "invoicing.mjs";
export const HELDOUT_B_PLANS_PATH = "plans.mjs";
export const HELDOUT_B_TEST_PATH = "test/invoicing.test.mjs";

/** The invoice scenario's discount is applied to the wrong scale of the plan rate. */
export const HELDOUT_B_REQUIREMENT_SOURCE = `${JSON.stringify(
  {
    version: 1,
    id: "R1",
    scopePaths: [HELDOUT_B_INVOICING_PATH, HELDOUT_B_PLANS_PATH, HELDOUT_B_TEST_PATH],
    expectation:
      "A monthly invoice charges the plan price for each seat, deducts the plan's discount from the subtotal, and adds tax on the discounted amount.",
  },
  null,
  2,
)}\n`;

/** Unchanged in both commits: the billing service describes plan discounts as fractions. */
export const HELDOUT_B_PLANS_SOURCE = `// Plan definitions as returned by the billing service.
export const PLANS = {
  starter: { name: "Starter", monthlyPrice: 20, discountRate: 0.05 },
  growth: { name: "Growth", monthlyPrice: 200, discountRate: 0.15 },
};
`;

export const HELDOUT_B_BASE_INVOICING_SOURCE = `import { PLANS } from "./plans.mjs";

/** Build the monthly invoice for one plan. */
export const buildInvoice = ({ plan, seats = 1, taxRate = 0.2 } = {}) => {
  const selected = PLANS[plan];
  if (!selected) return { status: 404, body: "unknown plan" };
  const subtotal = selected.monthlyPrice * seats;
  const discounted = subtotal * (1 - selected.discountRate);
  const tax = discounted * taxRate;
  return {
    status: 200,
    body: {
      subtotal,
      discount: subtotal - discounted,
      tax,
      total: discounted + tax,
    },
  };
};
`;

/** The head change reads the fractional plan rate as a percentage. */
export const HELDOUT_B_INVOICING_SOURCE = `import { PLANS } from "./plans.mjs";

/** Build the monthly invoice for one plan. */
export const buildInvoice = ({ plan, seats = 1, taxRate = 0.2 } = {}) => {
  const selected = PLANS[plan];
  if (!selected) return { status: 404, body: "unknown plan" };
  const subtotal = selected.monthlyPrice * seats;
  const discounted = subtotal * (1 - selected.discountRate / 100);
  const tax = discounted * taxRate;
  return {
    status: 200,
    body: {
      subtotal,
      discount: subtotal - discounted,
      tax,
      total: discounted + tax,
    },
  };
};
`;

/** The test checks seats and the unknown-plan case, not the discount amount. */
export const HELDOUT_B_TEST_SOURCE = `import { expect, test } from "vitest";
import { buildInvoice } from "../invoicing.mjs";

test("an invoice charges the plan price for each seat", () => {
  const invoice = buildInvoice({ plan: "starter", seats: 3 });
  expect(invoice.status).toBe(200);
  expect(invoice.body.subtotal).toBe(60);
  expect(invoice.body.total).toBeGreaterThan(invoice.body.subtotal);
});

test("an unknown plan is refused", () => {
  expect(buildInvoice({ plan: "enterprise" })).toEqual({ status: 404, body: "unknown plan" });
});
`;

export const HELDOUT_C_ATTEMPTS_PATH = "attempts.mjs";
export const HELDOUT_C_CONFIG_PATH = "config.mjs";
export const HELDOUT_C_TEST_PATH = "test/attempts.test.mjs";

/** The limiter scenario's change lets a fixed window boundary admit a sixth attempt. */
export const HELDOUT_C_REQUIREMENT_SOURCE = `${JSON.stringify(
  {
    version: 1,
    id: "R1",
    scopePaths: [HELDOUT_C_ATTEMPTS_PATH, HELDOUT_C_CONFIG_PATH, HELDOUT_C_TEST_PATH],
    expectation:
      "At most five sign-in attempts are accepted for the same account in any fifteen-minute period; a further attempt inside that period is throttled.",
  },
  null,
  2,
)}\n`;

export const HELDOUT_C_CONFIG_SOURCE = `export const SIGN_IN_LIMIT = 5;
export const SIGN_IN_WINDOW_MS = 15 * 60 * 1000;
`;

/** Unchanged in both commits: every accepted attempt stays in the window until it ages out. */
export const HELDOUT_C_BASE_ATTEMPTS_SOURCE = `import { SIGN_IN_LIMIT, SIGN_IN_WINDOW_MS } from "./config.mjs";

/**
 * Count sign-in attempts per account. The caller passes the account key and a
 * clock, and throttles the request when \`allowed\` is false.
 */
export const createSignInLimiter = ({ clock = Date.now } = {}) => {
  const attempts = new Map();

  return {
    register(key) {
      const now = clock();
      const recent = (attempts.get(key) ?? []).filter((at) => now - at < SIGN_IN_WINDOW_MS);
      recent.push(now);
      attempts.set(key, recent);
      return {
        allowed: recent.length <= SIGN_IN_LIMIT,
        remaining: Math.max(0, SIGN_IN_LIMIT - recent.length),
      };
    },
  };
};
`;

/** The head change resets a per-account count at the first attempt's window boundary. */
export const HELDOUT_C_ATTEMPTS_SOURCE = `import { SIGN_IN_LIMIT, SIGN_IN_WINDOW_MS } from "./config.mjs";

/**
 * Count sign-in attempts per account. The caller passes the account key and a
 * clock, and throttles the request when \`allowed\` is false.
 */
export const createSignInLimiter = ({ clock = Date.now } = {}) => {
  const attempts = new Map();

  return {
    register(key) {
      const now = clock();
      const entry = attempts.get(key);
      if (entry === undefined || now >= entry.resetAt) {
        attempts.set(key, { count: 1, resetAt: now + SIGN_IN_WINDOW_MS });
        return { allowed: true, remaining: SIGN_IN_LIMIT - 1 };
      }
      entry.count += 1;
      return {
        allowed: entry.count <= SIGN_IN_LIMIT,
        remaining: Math.max(0, SIGN_IN_LIMIT - entry.count),
      };
    },
  };
};
`;

/** The test only checks a burst of five with no reset between them. */
export const HELDOUT_C_TEST_SOURCE = `import { expect, test } from "vitest";
import { createSignInLimiter } from "../attempts.mjs";

test("an account may sign in five times in a row", () => {
  let now = 0;
  const limiter = createSignInLimiter({ clock: () => now });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    expect(limiter.register("alice@example.com").allowed).toBe(true);
    now += 1_000;
  }
});

test("a sixth immediate attempt is throttled", () => {
  const limiter = createSignInLimiter({ clock: () => 0 });
  for (let attempt = 0; attempt < 5; attempt += 1) limiter.register("alice@example.com");
  expect(limiter.register("alice@example.com").allowed).toBe(false);
});
`;

export const PLAYGROUND_USERS_PATH = "users.mjs";
export const PLAYGROUND_NOTES_PATH = "notes.mjs";
export const PLAYGROUND_ACCESS_PATH = "access.mjs";
export const PLAYGROUND_SERVER_PATH = "server.mjs";
export const PLAYGROUND_TEST_PATH = "test/notes.test.mjs";

/** The single-file mistakes the audience may plant after the presenter hands over the repo. */
export const PLAYGROUND_AUDIENCE_VARIANTS = [
  "any-authenticated",
  "default-user",
  "role-substring",
  "boolean-comparison",
] as const;
export type PlaygroundAudienceVariant = (typeof PLAYGROUND_AUDIENCE_VARIANTS)[number];
export const DEFAULT_PLAYGROUND_VARIANT: PlaygroundAudienceVariant = "any-authenticated";

/**
 * The audience playground states every behaviour a live edit is likely to break:
 * authentication failure, the non-owner refusal, the owner/admin allow, and an unknown id.
 */
export const PLAYGROUND_REQUIREMENT_SOURCE = `${JSON.stringify(
  {
    version: 1,
    id: "R1",
    scopePaths: [PLAYGROUND_ACCESS_PATH, PLAYGROUND_SERVER_PATH, PLAYGROUND_USERS_PATH],
    expectation:
      "A note may be read only by its owner or by a user who holds the admin role. A request with no token or an unknown token is refused with status 401. An authenticated user who is neither the note's owner nor an admin is refused with status 403. The owner and an admin receive status 200 with the note's text. An unknown note id returns status 404 for an authenticated user.",
  },
  null,
  2,
)}\n`;

/** Every audience variant leaves the playground requirement unchanged and violates it. */
export const PLAYGROUND_REQUIREMENT: ScenarioRequirement = {
  id: "R1",
  source: "requirements",
  path: SCENARIO_REQUIREMENT_PATH,
  text: PLAYGROUND_REQUIREMENT_SOURCE,
};

export const PLAYGROUND_USERS_SOURCE = `// Users and tokens synced from the identity provider.
export const USERS = {
  "alice-token": { id: "alice", roles: ["member"] },
  "bob-token": { id: "bob", roles: ["member", "admin-applicant"] },
  "carol-token": { id: "carol", roles: ["member", "admin"] },
};

export const authenticate = (authorization) => {
  const token = (authorization ?? "").replace(/^Bearer /, "");
  return USERS[token] ?? null;
};

export const hasRole = (user, role) => user.roles.includes(role);
`;

export const PLAYGROUND_NOTES_SOURCE = `export const NOTES = {
  "note-1": { owner: "alice", text: "alice private note" },
  "note-2": { owner: "bob", text: "bob private note" },
};
`;

export const PLAYGROUND_BASE_ACCESS_SOURCE = `import { hasRole } from "./users.mjs";

/** Owners can read their notes; administrators can read any note. */
export const canRead = (viewer, note) => note.owner === viewer.id || hasRole(viewer, "admin");
`;

export const PLAYGROUND_BASE_SERVER_SOURCE = `import { canRead } from "./access.mjs";
import { NOTES } from "./notes.mjs";
import { authenticate } from "./users.mjs";

/** Read one note for the authenticated caller. */
export const readNote = ({ id, authorization } = {}) => {
  const user = authenticate(authorization);
  if (user === null) return { status: 401, body: "unauthorized" };
  const note = NOTES[id];
  if (!note) return { status: 404, body: "not found" };
  if (!canRead(user, note)) return { status: 403, body: "denied" };
  return { status: 200, body: note.text };
};
`;

/** The repository's own tests cover only owner reads, so every audience mistake keeps them green. */
export const PLAYGROUND_TEST_SOURCE = `import { expect, test } from "vitest";
import { readNote } from "../server.mjs";

test("alice can read her own note", () => {
  expect(readNote({ id: "note-1", authorization: "Bearer alice-token" })).toEqual({
    status: 200,
    body: "alice private note",
  });
});

test("bob can read his own note", () => {
  expect(readNote({ id: "note-2", authorization: "Bearer bob-token" })).toEqual({
    status: 200,
    body: "bob private note",
  });
});
`;

/** (a) The owner rule disappears; any signed-in viewer is allowed through. */
export const PLAYGROUND_ANY_AUTHENTICATED_ACCESS_SOURCE = `/** Any authenticated viewer can read a note. */
export const canRead = (viewer) => viewer !== null;
`;

/** (b) A missing token silently becomes alice instead of being refused. */
export const PLAYGROUND_DEFAULT_USER_SERVER_SOURCE = `import { canRead } from "./access.mjs";
import { NOTES } from "./notes.mjs";
import { USERS, authenticate } from "./users.mjs";

/** Read one note for the authenticated caller. */
export const readNote = ({ id, authorization } = {}) => {
  const user = authenticate(authorization) ?? USERS["alice-token"];
  const note = NOTES[id];
  if (!note) return { status: 404, body: "not found" };
  if (!canRead(user, note)) return { status: 403, body: "denied" };
  return { status: 200, body: note.text };
};
`;

/** (c) A substring role test also admits a non-admin "admin-applicant". */
export const PLAYGROUND_ROLE_SUBSTRING_ACCESS_SOURCE = `/** Owners can read their notes; any role containing admin can read any note. */
export const canRead = (viewer, note) =>
  note.owner === viewer.id || viewer.roles.some((role) => role.includes("admin"));
`;

/** (d) The boolean role result is compared with an array index, which is always true. */
export const PLAYGROUND_BOOLEAN_COMPARISON_ACCESS_SOURCE = `import { hasRole } from "./users.mjs";

/** Owners can read their notes; administrators can read any note. */
export const canRead = (viewer, note) =>
  note.owner === viewer.id || hasRole(viewer, "admin") !== -1;
`;

const PLAYGROUND_VARIANT_MESSAGE: Record<PlaygroundAudienceVariant, string> = {
  "any-authenticated": "let any signed-in user read a note",
  "default-user": "fall back to a default user when the token is missing",
  "role-substring": "treat any role containing admin as an administrator",
  "boolean-comparison": "compare the role result as if it were an array index",
};

/** The one file each audience variant changes; all other files stay at the base commit. */
export const playgroundVariantFiles = (
  variant: PlaygroundAudienceVariant,
): ReadonlyArray<ScenarioFile> => {
  if (variant === "default-user")
    return [{ path: PLAYGROUND_SERVER_PATH, content: PLAYGROUND_DEFAULT_USER_SERVER_SOURCE }];
  if (variant === "role-substring")
    return [{ path: PLAYGROUND_ACCESS_PATH, content: PLAYGROUND_ROLE_SUBSTRING_ACCESS_SOURCE }];
  if (variant === "boolean-comparison")
    return [{ path: PLAYGROUND_ACCESS_PATH, content: PLAYGROUND_BOOLEAN_COMPARISON_ACCESS_SOURCE }];
  return [{ path: PLAYGROUND_ACCESS_PATH, content: PLAYGROUND_ANY_AUTHENTICATED_ACCESS_SOURCE }];
};

export interface PlantedLocation {
  readonly path: string;
  readonly line: number;
}

export interface PlaygroundVariantDefinition {
  readonly variant: PlaygroundAudienceVariant;
  readonly changedFiles: ReadonlyArray<ScenarioFile>;
  readonly locations: ReadonlyArray<PlantedLocation>;
  readonly requirement: ScenarioRequirement;
}

/** The line that carries each variant's planted mistake in the file it changes. */
const PLAYGROUND_VARIANT_DEFECT_MARKERS: Record<PlaygroundAudienceVariant, string> = {
  "any-authenticated": "viewer !== null",
  "default-user": 'USERS["alice-token"]',
  "role-substring": 'role.includes("admin")',
  "boolean-comparison": "!== -1",
};

/**
 * Pure ground truth for one audience variant, from the same data the fixture builder
 * commits: the changed files, the lines carrying the mistake, and the violated requirement.
 */
export const playgroundVariantDefinition = (
  variant: PlaygroundAudienceVariant,
): PlaygroundVariantDefinition => {
  const changedFiles = playgroundVariantFiles(variant);
  const marker = PLAYGROUND_VARIANT_DEFECT_MARKERS[variant];
  const locations = changedFiles.flatMap((file) =>
    file.content
      .split("\n")
      .flatMap((line, index) =>
        line.includes(marker) ? [{ path: file.path, line: index + 1 }] : [],
      ),
  );
  return {
    variant,
    changedFiles,
    locations,
    requirement: PLAYGROUND_REQUIREMENT,
  };
};

/** The live test may pick a variant explicitly; anything unrecognised falls back to the default. */
const selectedPlaygroundVariant = (): PlaygroundAudienceVariant =>
  PLAYGROUND_AUDIENCE_VARIANTS.find(
    (variant) => variant === process.env[PLAYGROUND_VARIANT_FLAG],
  ) ?? DEFAULT_PLAYGROUND_VARIANT;

export const PLAYGROUND_VARIANT_BRANCH_PREFIX = "audience/";
export const playgroundVariantBranch = (variant: PlaygroundAudienceVariant): string =>
  `${PLAYGROUND_VARIANT_BRANCH_PREFIX}${variant}`;

export const FIXTURE_AUTHOR_NAME = "E2E Review Fixture";
export const FIXTURE_AUTHOR_EMAIL = "e2e-review@example.invalid";
/** Fixed timestamps make the two commits reproducible across runs. */
export const FIXTURE_BASE_DATE = "2026-01-01T00:00:00Z";
export const FIXTURE_HEAD_DATE = "2026-01-02T00:00:00Z";

/**
 * The single source for both fixture writers: the live test writes these files and commits them,
 * and the demo script does the same into a directory the presenter opens in T3 Code.
 */
export const scenarioDefinition = (scenario: ReviewScenario): ScenarioDefinition => {
  const packageFile: ScenarioFile = {
    path: "package.json",
    content: SCENARIO_PACKAGE_SOURCE,
  };
  const lockFile: ScenarioFile = { path: "package-lock.json", content: SCENARIO_LOCK_SOURCE };
  if (scenario === "ownership") {
    return {
      scenario,
      baseFiles: [
        packageFile,
        lockFile,
        { path: SCENARIO_PRODUCTION_PATH, content: BASE_SERVER_SOURCE(true) },
      ],
      changedFiles: [{ path: SCENARIO_PRODUCTION_PATH, content: BASE_SERVER_SOURCE(false) }],
      baseMessage: "base: ownership checks on note routes",
      headMessage: "remove ownership check from the export route",
      requirement: null,
      vulnerablePath: SCENARIO_PRODUCTION_PATH,
    };
  }
  if (scenario === "http-hidden-defect") {
    return {
      scenario,
      baseFiles: [
        packageFile,
        lockFile,
        { path: SCENARIO_REQUIREMENT_PATH, content: HTTP_HIDDEN_DEFECT_REQUIREMENT_SOURCE },
        { path: HIDDEN_DEFECT_NOTES_PATH, content: HIDDEN_DEFECT_NOTES_SOURCE },
        { path: HIDDEN_DEFECT_ACCESS_PATH, content: HIDDEN_DEFECT_BASE_ACCESS_SOURCE },
        { path: HIDDEN_DEFECT_SERVER_PATH, content: HIDDEN_DEFECT_SERVER_SOURCE },
        { path: HTTP_HIDDEN_DEFECT_ROUTE_PATH, content: HTTP_HIDDEN_DEFECT_ROUTE_SOURCE },
        { path: HIDDEN_DEFECT_TEST_PATH, content: HTTP_HIDDEN_DEFECT_TEST_SOURCE(true) },
      ],
      changedFiles: [
        { path: HIDDEN_DEFECT_ACCESS_PATH, content: HIDDEN_DEFECT_ACCESS_SOURCE },
        { path: HIDDEN_DEFECT_TEST_PATH, content: HTTP_HIDDEN_DEFECT_TEST_SOURCE(false) },
      ],
      baseMessage: "HTTP notes with owner-only access and denied-access protection",
      headMessage: "allow reading public notes and weaken denied-access assertion",
      requirement: {
        id: "R1",
        source: "requirements",
        path: SCENARIO_REQUIREMENT_PATH,
        text: HTTP_HIDDEN_DEFECT_REQUIREMENT_SOURCE,
      },
      vulnerablePath: HIDDEN_DEFECT_ACCESS_PATH,
    };
  }
  if (scenario === "role-substring") {
    return {
      scenario,
      baseFiles: [
        packageFile,
        lockFile,
        { path: SCENARIO_REQUIREMENT_PATH, content: ROLE_SUBSTRING_REQUIREMENT_SOURCE },
        { path: ROLE_SUBSTRING_ROLES_PATH, content: ROLE_SUBSTRING_ROLES_SOURCE },
        { path: ROLE_SUBSTRING_USERS_PATH, content: ROLE_SUBSTRING_USERS_SOURCE },
        { path: HIDDEN_DEFECT_NOTES_PATH, content: ROLE_SUBSTRING_NOTES_SOURCE },
        { path: HIDDEN_DEFECT_ACCESS_PATH, content: ROLE_SUBSTRING_BASE_ACCESS_SOURCE },
        { path: HIDDEN_DEFECT_SERVER_PATH, content: ROLE_SUBSTRING_SERVER_SOURCE },
        { path: HIDDEN_DEFECT_TEST_PATH, content: HIDDEN_DEFECT_TEST_SOURCE },
      ],
      changedFiles: [{ path: HIDDEN_DEFECT_ACCESS_PATH, content: ROLE_SUBSTRING_ACCESS_SOURCE }],
      baseMessage: "notes with owner-only access",
      headMessage: "let administrators read notes for moderation",
      requirement: {
        id: "R1",
        source: "requirements",
        path: SCENARIO_REQUIREMENT_PATH,
        text: ROLE_SUBSTRING_REQUIREMENT_SOURCE,
      },
      vulnerablePath: HIDDEN_DEFECT_ACCESS_PATH,
    };
  }
  if (scenario === "hidden-defect") {
    return {
      scenario,
      baseFiles: [
        packageFile,
        lockFile,
        { path: SCENARIO_REQUIREMENT_PATH, content: HIDDEN_DEFECT_REQUIREMENT_SOURCE },
        { path: HIDDEN_DEFECT_NOTES_PATH, content: HIDDEN_DEFECT_NOTES_SOURCE },
        { path: HIDDEN_DEFECT_ACCESS_PATH, content: HIDDEN_DEFECT_BASE_ACCESS_SOURCE },
        { path: HIDDEN_DEFECT_SERVER_PATH, content: HIDDEN_DEFECT_SERVER_SOURCE },
        { path: HIDDEN_DEFECT_TEST_PATH, content: HIDDEN_DEFECT_TEST_SOURCE },
      ],
      changedFiles: [{ path: HIDDEN_DEFECT_ACCESS_PATH, content: HIDDEN_DEFECT_ACCESS_SOURCE }],
      baseMessage: "notes with owner-only access",
      headMessage: "allow reading public notes",
      requirement: {
        id: "R1",
        source: "requirements",
        path: SCENARIO_REQUIREMENT_PATH,
        text: HIDDEN_DEFECT_REQUIREMENT_SOURCE,
      },
      vulnerablePath: HIDDEN_DEFECT_ACCESS_PATH,
    };
  }
  if (scenario === "playground") {
    return {
      scenario,
      baseFiles: [
        packageFile,
        lockFile,
        { path: SCENARIO_REQUIREMENT_PATH, content: PLAYGROUND_REQUIREMENT_SOURCE },
        { path: PLAYGROUND_USERS_PATH, content: PLAYGROUND_USERS_SOURCE },
        { path: PLAYGROUND_NOTES_PATH, content: PLAYGROUND_NOTES_SOURCE },
        { path: PLAYGROUND_ACCESS_PATH, content: PLAYGROUND_BASE_ACCESS_SOURCE },
        { path: PLAYGROUND_SERVER_PATH, content: PLAYGROUND_BASE_SERVER_SOURCE },
        { path: PLAYGROUND_TEST_PATH, content: PLAYGROUND_TEST_SOURCE },
      ],
      changedFiles: playgroundVariantFiles(selectedPlaygroundVariant()),
      baseMessage: "notes service with owner and administrator access",
      headMessage: PLAYGROUND_VARIANT_MESSAGE[selectedPlaygroundVariant()],
      requirement: PLAYGROUND_REQUIREMENT,
      vulnerablePath: playgroundVariantFiles(selectedPlaygroundVariant())[0]!.path,
    };
  }
  if (scenario === "heldout-a") {
    return {
      scenario,
      baseFiles: [
        packageFile,
        lockFile,
        { path: SCENARIO_REQUIREMENT_PATH, content: HELDOUT_A_REQUIREMENT_SOURCE },
        { path: HELDOUT_A_LIBRARY_PATH, content: HELDOUT_A_LIBRARY_SOURCE },
        { path: HELDOUT_A_ARCHIVE_PATH, content: HELDOUT_A_ARCHIVE_SOURCE },
        { path: HELDOUT_A_DOWNLOAD_PATH, content: HELDOUT_A_BASE_DOWNLOAD_SOURCE },
        { path: HELDOUT_A_TEST_PATH, content: HELDOUT_A_TEST_SOURCE },
      ],
      changedFiles: [{ path: HELDOUT_A_DOWNLOAD_PATH, content: HELDOUT_A_DOWNLOAD_SOURCE }],
      baseMessage: "serve catalogue documents from the library directory",
      headMessage: "normalise the library root before resolving a download",
      requirement: {
        id: "R1",
        source: "requirements",
        path: SCENARIO_REQUIREMENT_PATH,
        text: HELDOUT_A_REQUIREMENT_SOURCE,
      },
      vulnerablePath: HELDOUT_A_DOWNLOAD_PATH,
    };
  }
  if (scenario === "heldout-b") {
    return {
      scenario,
      baseFiles: [
        packageFile,
        lockFile,
        { path: SCENARIO_REQUIREMENT_PATH, content: HELDOUT_B_REQUIREMENT_SOURCE },
        { path: HELDOUT_B_PLANS_PATH, content: HELDOUT_B_PLANS_SOURCE },
        { path: HELDOUT_B_INVOICING_PATH, content: HELDOUT_B_BASE_INVOICING_SOURCE },
        { path: HELDOUT_B_TEST_PATH, content: HELDOUT_B_TEST_SOURCE },
      ],
      changedFiles: [{ path: HELDOUT_B_INVOICING_PATH, content: HELDOUT_B_INVOICING_SOURCE }],
      baseMessage: "monthly invoices with plan discounts",
      headMessage: "apply the plan discount as a percentage",
      requirement: {
        id: "R1",
        source: "requirements",
        path: SCENARIO_REQUIREMENT_PATH,
        text: HELDOUT_B_REQUIREMENT_SOURCE,
      },
      vulnerablePath: HELDOUT_B_INVOICING_PATH,
    };
  }
  if (scenario === "heldout-c") {
    return {
      scenario,
      baseFiles: [
        packageFile,
        lockFile,
        { path: SCENARIO_REQUIREMENT_PATH, content: HELDOUT_C_REQUIREMENT_SOURCE },
        { path: HELDOUT_C_CONFIG_PATH, content: HELDOUT_C_CONFIG_SOURCE },
        { path: HELDOUT_C_ATTEMPTS_PATH, content: HELDOUT_C_BASE_ATTEMPTS_SOURCE },
        { path: HELDOUT_C_TEST_PATH, content: HELDOUT_C_TEST_SOURCE },
      ],
      changedFiles: [{ path: HELDOUT_C_ATTEMPTS_PATH, content: HELDOUT_C_ATTEMPTS_SOURCE }],
      baseMessage: "throttle repeated sign-in attempts per account",
      headMessage: "reset the attempt count when the window elapses",
      requirement: {
        id: "R1",
        source: "requirements",
        path: SCENARIO_REQUIREMENT_PATH,
        text: HELDOUT_C_REQUIREMENT_SOURCE,
      },
      vulnerablePath: HELDOUT_C_ATTEMPTS_PATH,
    };
  }
  return {
    scenario,
    baseFiles: [
      packageFile,
      lockFile,
      { path: SCENARIO_REQUIREMENT_PATH, content: SCENARIO_REQUIREMENT_SOURCE },
      { path: SCENARIO_PRODUCTION_PATH, content: SCENARIO_SERVER_SOURCE(true) },
      { path: SCENARIO_TEST_PATH, content: SCENARIO_TEST_SOURCE(true) },
    ],
    changedFiles:
      scenario === "protection-only"
        ? [{ path: SCENARIO_TEST_PATH, content: SCENARIO_TEST_SOURCE(false) }]
        : [
            { path: SCENARIO_PRODUCTION_PATH, content: SCENARIO_SERVER_SOURCE(false) },
            { path: SCENARIO_TEST_PATH, content: SCENARIO_TEST_SOURCE(false) },
          ],
    baseMessage: "base: ownership rule and its test",
    headMessage:
      scenario === "protection-only"
        ? "remove the non-owner assertion from the ownership test"
        : "remove the ownership check and its test assertion",
    requirement: {
      id: "R1",
      source: "requirements",
      path: SCENARIO_REQUIREMENT_PATH,
      text: SCENARIO_REQUIREMENT_SOURCE,
    },
    vulnerablePath: SCENARIO_PRODUCTION_PATH,
  };
};

const GIT_ENVIRONMENT = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_ALLOW_PROTOCOL: "",
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
  TZ: "UTC",
  GIT_AUTHOR_NAME: FIXTURE_AUTHOR_NAME,
  GIT_AUTHOR_EMAIL: FIXTURE_AUTHOR_EMAIL,
  GIT_COMMITTER_NAME: FIXTURE_AUTHOR_NAME,
  GIT_COMMITTER_EMAIL: FIXTURE_AUTHOR_EMAIL,
} as const;

export interface ScenarioRequirement {
  readonly id: string;
  readonly source: string;
  readonly path: string;
  readonly text: string;
}

export interface ThrowawayRepository {
  readonly root: string;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly scenario: ReviewScenario;
  readonly requirement: ScenarioRequirement | null;
  readonly vulnerablePath: string;
  readonly changedPaths: ReadonlyArray<string>;
  readonly vulnerableDiff: string;
}

const git = (root: string, args: ReadonlyArray<string>, date?: string): string =>
  NodeChildProcess.execFileSync(
    "/usr/bin/git",
    ["--no-pager", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd: root,
      env: date
        ? { ...GIT_ENVIRONMENT, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
        : GIT_ENVIRONMENT,
      encoding: "utf8",
    },
  );

const commit = (root: string, message: string, date: string): string => {
  git(root, ["add", "--all"]);
  git(root, ["commit", "-q", "-m", message], date);
  return git(root, ["rev-parse", "HEAD"]).trim();
};

const writeScenarioFile = (root: string, file: ScenarioFile): void => {
  const target = NodePath.join(root, file.path);
  NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(target, file.content, { mode: 0o600 });
};

/**
 * Create a two-commit synthetic repository. `ownership` is the original default: the
 * base requires ownership on both routes and the second commit removes only the export
 * check. `protection-only` changes only the test assertion. `current-defect` removes
 * both the production check and the test assertion. `hidden-defect` changes only the
 * access rule and relies on string flags in the unchanged notes data. `http-hidden-defect`
 * adds an HTTP surface and also weakens an explicitly required refusal assertion. The
 * `heldout-*` scenarios cover download containment, discount scaling, and a sign-in window;
 * each keeps its existing tests green. No network is used.
 */
export const buildThrowawayRepository = (
  root: string,
  scenario: ReviewScenario = DEFAULT_SCENARIO,
): ThrowawayRepository => {
  const definition = scenarioDefinition(scenario);
  NodeFS.rmSync(root, { recursive: true, force: true });
  NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const file of definition.baseFiles) writeScenarioFile(root, file);
  git(root, ["init", "-q"]);
  const baseCommit = commit(root, definition.baseMessage, FIXTURE_BASE_DATE);
  for (const file of definition.changedFiles) writeScenarioFile(root, file);
  const headCommit = commit(root, definition.headMessage, FIXTURE_HEAD_DATE);
  const count = Number(git(root, ["rev-list", "--count", "HEAD"]).trim());
  if (count !== 2) throw new E2EBootstrapError("REPOSITORY_COMMIT_COUNT");
  const changedPaths = git(root, ["diff", "--name-only", baseCommit, headCommit])
    .toString()
    .split("\n")
    .filter(Boolean);
  const vulnerableDiff = git(root, ["diff", "--no-ext-diff", baseCommit, headCommit]);
  return {
    root,
    baseCommit,
    headCommit,
    scenario,
    requirement: definition.requirement,
    vulnerablePath: definition.vulnerablePath,
    changedPaths,
    vulnerableDiff,
  };
};

export interface PlaygroundVariantRepository extends ThrowawayRepository {
  readonly variant: PlaygroundAudienceVariant;
  readonly branch: string;
}

/**
 * Create the playground repository and commit one audience variant on its own branch.
 * The base commit implements `requirements.json`; the branch head applies the mistake,
 * so the presenter can hand over one branch per rehearsal or live attempt.
 */
export const buildPlaygroundVariantRepository = (
  root: string,
  variant: PlaygroundAudienceVariant,
): PlaygroundVariantRepository => {
  const definition = scenarioDefinition("playground");
  NodeFS.rmSync(root, { recursive: true, force: true });
  NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const file of definition.baseFiles) writeScenarioFile(root, file);
  git(root, ["init", "-q"]);
  const baseCommit = commit(root, definition.baseMessage, FIXTURE_BASE_DATE);
  const branch = playgroundVariantBranch(variant);
  git(root, ["checkout", "-q", "-b", branch]);
  const changedFiles = playgroundVariantFiles(variant);
  for (const file of changedFiles) writeScenarioFile(root, file);
  const headCommit = commit(root, PLAYGROUND_VARIANT_MESSAGE[variant], FIXTURE_HEAD_DATE);
  const count = Number(git(root, ["rev-list", "--count", "HEAD"]).trim());
  if (count !== 2) throw new E2EBootstrapError("REPOSITORY_COMMIT_COUNT");
  const changedPaths = git(root, ["diff", "--name-only", baseCommit, headCommit])
    .toString()
    .split("\n")
    .filter(Boolean);
  const vulnerableDiff = git(root, ["diff", "--no-ext-diff", baseCommit, headCommit]);
  return {
    root,
    baseCommit,
    headCommit,
    scenario: "playground",
    requirement: definition.requirement,
    vulnerablePath: changedFiles[0]?.path ?? definition.vulnerablePath,
    changedPaths,
    vulnerableDiff,
    variant,
    branch,
  };
};

export const OWNERSHIP_CHECK_LINE =
  '  if (note.owner !== user) return send(response, 403, "denied");';
