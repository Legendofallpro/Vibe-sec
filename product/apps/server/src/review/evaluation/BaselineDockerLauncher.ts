import { spawn, spawnSync } from "node:child_process";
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

export const agentRunArgs = (input: {
  readonly name: string;
  readonly network: string;
  readonly proxyName: string;
  readonly image: string;
  readonly workspace: string;
  readonly prompt: string;
  readonly maxTurns: number;
}) => [
  "run",
  "--rm",
  "--name",
  input.name,
  "--network",
  input.network,
  "--env",
  `HTTPS_PROXY=http://${input.proxyName}:${PROXY_PORT}`,
  "--env",
  CREDENTIAL,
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
  "512",
  "--memory",
  "2g",
  "--user",
  "1000:1000",
  "--mount",
  `type=bind,source=${input.workspace},target=/workspace`,
  "--workdir",
  "/workspace/repo",
  input.image,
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

const runAgent = (args: ReadonlyArray<string>, name: string, timeoutMs: number) =>
  new Promise<LaunchResult>((resolve) => {
    const started = Date.now();
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length <= OUTPUT_LIMIT) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length <= 1 << 20) stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      timedOut = true;
      // Stop only the container this launch created, by the name it was given.
      docker(["rm", "--force", name]);
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut, durationMs: Date.now() - started });
    });
  });

/** Docker launcher for the given baseline image id. */
export const layer = (image: string) =>
  Layer.succeed(AgentLauncher, {
    launch: (input) =>
      Effect.tryPromise({
        try: async () => {
          if (process.env[CREDENTIAL] === undefined)
            throw new Error(`${CREDENTIAL} is not set in the launcher environment.`);
          const id = randomBytes(6).toString("hex");
          const network = `vibe-sec-baseline-${id}`;
          const proxyName = `vibe-sec-baseline-proxy-${id}`;
          const name = `vibe-sec-baseline-agent-${id}`;
          const created: Array<() => void> = [];
          try {
            const step = (args: ReadonlyArray<string>, what: string) => {
              const result = docker(args);
              if (result.status !== 0) throw new Error(`${what}: ${result.stderr.trim()}`);
            };
            step(["network", "create", "--internal", network], "create internal network");
            created.push(() => docker(["network", "rm", network]));
            step(
              [
                "run",
                "--detach",
                "--name",
                proxyName,
                "--network",
                network,
                "--read-only",
                "--cap-drop",
                "ALL",
                "--security-opt",
                "no-new-privileges",
                "--user",
                "1000:1000",
                image,
                "node",
                "/opt/baseline/proxy.ts",
              ],
              "start proxy",
            );
            created.unshift(() => docker(["rm", "--force", proxyName]));
            step(
              ["network", "connect", "bridge", proxyName],
              "connect proxy to the default network",
            );
            const result = await runAgent(
              agentRunArgs({
                name,
                network,
                proxyName,
                image,
                workspace: input.workspace,
                prompt: input.prompt,
                maxTurns: input.maxTurns,
              }),
              name,
              input.timeoutMs,
            );
            const secrets = [process.env[CREDENTIAL]];
            return {
              ...result,
              stdout: redact(result.stdout, secrets),
              stderr: redact(result.stderr, secrets),
            };
          } finally {
            for (const cleanup of created) cleanup();
          }
        },
        catch: (cause) => new LaunchError({ detail: String(cause).slice(0, 2000), cause }),
      }),
  });
