import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  AgentLauncher,
  LaunchError,
  OUTPUT_LIMIT,
  type LaunchResult,
} from "./BaselineAgentRunner.ts";
import { PROXY_PORT } from "./baseline/proxy.ts";

// Production AgentLauncher: Claude Code CLI in a container on an internal Docker network whose
// only way out is the allowlist proxy. Nothing from the host is mounted except the temporary
// workspace copy; the provider key is passed by name and redacted from captured output.

const CREDENTIAL = "ANTHROPIC_API_KEY";

/** Limits the agent container runs with; the live isolation test checks them from inside. */
export const PIDS_LIMIT = 512;
export const MEMORY_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;

/**
 * The agent container's docker run arguments. A probe can replace the CLI command and drop the
 * credential (`credential: "none"` passes no key name at all); every other option is the same.
 */
export const agentRunArgs = (input: {
  readonly name: string;
  readonly network: string;
  readonly proxyName: string;
  readonly image: string;
  readonly workspace: string;
  readonly prompt: string;
  readonly maxTurns: number;
  readonly command?: ReadonlyArray<string>;
  readonly credential?: "required" | "none";
}) => [
  "run",
  "--rm",
  "--name",
  input.name,
  "--network",
  input.network,
  "--env",
  `HTTPS_PROXY=http://${input.proxyName}:${PROXY_PORT}`,
  ...(input.credential === "none" ? [] : ["--env", CREDENTIAL]),
  "--env",
  "HOME=/home/agent",
  "--env",
  "DISABLE_AUTOUPDATER=1",
  // Bind mounts can appear owned by another uid; let git read the repository anyway.
  "--env",
  "GIT_CONFIG_COUNT=1",
  "--env",
  "GIT_CONFIG_KEY_0=safe.directory",
  "--env",
  "GIT_CONFIG_VALUE_0=/workspace/repo",
  "--read-only",
  "--tmpfs",
  "/home/agent:rw,uid=1000,gid=1000,size=256m",
  "--tmpfs",
  "/tmp:rw,size=256m",
  // Vite writes bundled configs and caches under the toolchain it resolves (read-only here).
  "--tmpfs",
  "/opt/toolchain/node_modules/.vite-temp:rw,uid=1000,gid=1000,size=64m",
  "--tmpfs",
  "/opt/toolchain/node_modules/.vite:rw,uid=1000,gid=1000,size=64m",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--pids-limit",
  String(PIDS_LIMIT),
  "--memory",
  `${MEMORY_LIMIT_BYTES}b`,
  "--user",
  "1000:1000",
  "--mount",
  `type=bind,source=${input.workspace},target=/workspace`,
  "--workdir",
  "/workspace/repo",
  input.image,
  ...(input.command ?? [
    "claude",
    "-p",
    input.prompt,
    "--output-format",
    "json",
    "--max-turns",
    String(input.maxTurns),
    // The container is the sandbox: a throwaway workspace copy and egress to the provider only.
    "--permission-mode",
    "bypassPermissions",
  ]),
];

export const redact = (text: string, secrets: ReadonlyArray<string | undefined>) =>
  secrets.reduce<string>(
    (current, secret) =>
      secret === undefined || secret.length === 0
        ? current
        : current.split(secret).join("[REDACTED]"),
    text,
  );

const docker = (args: ReadonlyArray<string>, timeout = 60_000) =>
  spawnSync("docker", args, { encoding: "utf8", timeout, maxBuffer: 16 << 20 });

/**
 * Collects a stream as bytes and decodes it once, so multi-byte characters split across chunks
 * survive. Keeps at most `limit` bytes and records whether anything was dropped.
 */
export const createOutputCollector = (limit: number) => {
  const chunks: Array<Buffer> = [];
  let kept = 0;
  let truncated = false;
  return {
    push: (chunk: Buffer) => {
      if (kept >= limit) {
        truncated ||= chunk.length > 0;
        return;
      }
      const room = limit - kept;
      if (chunk.length > room) truncated = true;
      const part = chunk.subarray(0, room);
      chunks.push(part);
      kept += part.length;
    },
    result: () => ({ text: Buffer.concat(chunks).toString("utf8"), bytes: kept, truncated }),
  };
};

/**
 * Runs one container through its `docker run` client. On timeout it kills the client and
 * force-removes the container by the name this launch gave it. On every exit it checks that the
 * container is gone; closure is "confirmed" only when that check succeeds.
 */
export const superviseContainer = (input: {
  readonly name: string;
  readonly timeoutMs: number;
  readonly outputLimit: number;
  readonly spawnClient: () => ChildProcess;
  readonly removeContainer: (name: string) => void;
  readonly containerExists: (name: string) => boolean;
}) =>
  new Promise<LaunchResult>((resolve) => {
    const started = Date.now();
    const child = input.spawnClient();
    const stdout = createOutputCollector(input.outputLimit);
    const stderr = createOutputCollector(1 << 20);
    let timedOut = false;
    child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      input.removeContainer(input.name);
    }, input.timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      const out = stdout.result();
      resolve({
        exitCode: timedOut ? null : code,
        stdout: out.text,
        stderr: stderr.result().text,
        timedOut,
        durationMs: Date.now() - started,
        stdoutBytes: out.bytes,
        truncated: out.truncated,
        closure: input.containerExists(input.name) ? "unknown" : "confirmed",
      });
    });
  });

/** True when `docker ps -a` still lists a container with exactly this name, or cannot answer. */
const dockerContainerExists = (name: string) => {
  const listed = docker(["ps", "--all", "--quiet", "--filter", `name=^/${name}$`]);
  return listed.status !== 0 || listed.stdout.trim().length > 0;
};

/**
 * Runs one command in the isolated agent setup: an internal network, the allowlist proxy on that
 * network and the default one, and the agent container (see agentRunArgs). Everything it created
 * is removed afterwards, by name. The live isolation test drives this with a probe command and no
 * credential; the launcher layer drives it with the CLI.
 */
export const launchIsolated = async (input: {
  readonly image: string;
  readonly workspace: string;
  readonly prompt: string;
  readonly maxTurns: number;
  readonly timeoutMs: number;
  readonly command?: ReadonlyArray<string>;
  readonly credential: "required" | "none";
}): Promise<
  LaunchResult & { readonly names: { network: string; proxy: string; agent: string } }
> => {
  if (input.credential === "required" && process.env[CREDENTIAL] === undefined)
    throw new Error(`${CREDENTIAL} is not set in the launcher environment.`);
  const id = randomBytes(6).toString("hex");
  const names = {
    network: `vibe-sec-baseline-${id}`,
    proxy: `vibe-sec-baseline-proxy-${id}`,
    agent: `vibe-sec-baseline-agent-${id}`,
  };
  const created: Array<() => void> = [];
  try {
    const step = (args: ReadonlyArray<string>, what: string) => {
      const result = docker(args);
      if (result.status !== 0) throw new Error(`${what}: ${result.stderr.trim()}`);
    };
    step(["network", "create", "--internal", names.network], "create internal network");
    created.push(() => docker(["network", "rm", names.network]));
    step(
      [
        "run",
        "--detach",
        "--name",
        names.proxy,
        "--network",
        names.network,
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--user",
        "1000:1000",
        input.image,
        "node",
        "/opt/baseline/proxy.ts",
      ],
      "start proxy",
    );
    created.unshift(() => docker(["rm", "--force", names.proxy]));
    step(["network", "connect", "bridge", names.proxy], "connect proxy to the default network");
    const args = agentRunArgs({
      name: names.agent,
      network: names.network,
      proxyName: names.proxy,
      image: input.image,
      workspace: input.workspace,
      prompt: input.prompt,
      maxTurns: input.maxTurns,
      credential: input.credential,
      ...(input.command === undefined ? {} : { command: input.command }),
    });
    const result = await superviseContainer({
      name: names.agent,
      timeoutMs: input.timeoutMs,
      outputLimit: OUTPUT_LIMIT,
      spawnClient: () => spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] }),
      // Stop only the container this launch created, by the name it was given.
      removeContainer: (container) => docker(["rm", "--force", container]),
      containerExists: dockerContainerExists,
    });
    const secrets = [process.env[CREDENTIAL]];
    return {
      ...result,
      stdout: redact(result.stdout, secrets),
      stderr: redact(result.stderr, secrets),
      names,
    };
  } finally {
    for (const cleanup of created) cleanup();
  }
};

/** Docker launcher for the given baseline image id. */
export const layer = (image: string) =>
  Layer.succeed(AgentLauncher, {
    launch: (input) =>
      Effect.tryPromise({
        try: async () => {
          const { names: _names, ...result } = await launchIsolated({
            image,
            credential: "required",
            ...input,
          });
          return result;
        },
        catch: (cause) => new LaunchError({ detail: String(cause).slice(0, 2000), cause }),
      }),
  });
