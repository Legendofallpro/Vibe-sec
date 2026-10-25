import { readFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "@effect/vitest";
import { spawn } from "node:child_process";
import {
  agentRunArgs,
  createOutputCollector,
  redact,
  superviseContainer,
} from "./BaselineDockerLauncher.ts";
import { isAllowedTarget, startProxy } from "./baseline/proxy.ts";

describe("baseline proxy", () => {
  it("allows_only_the_model_provider", () => {
    expect(isAllowedTarget("api.anthropic.com:443")).toBe(true);
    expect(isAllowedTarget("API.Anthropic.com:443")).toBe(true);
    for (const target of [
      "api.anthropic.com:80",
      "api.anthropic.com",
      "evil.com:443",
      "1.2.3.4:443",
      "[::1]:443",
      "api.anthropic.com.evil.com:443",
      "evil.com:443@api.anthropic.com:443",
      "",
    ])
      expect(isAllowedTarget(target), target).toBe(false);
  });

  it("refuses_a_disallowed_connect", async () => {
    const server = startProxy(0);
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const status = await new Promise<number>((resolve, reject) => {
        const connect = request({
          host: "127.0.0.1",
          port,
          method: "CONNECT",
          path: "example.com:443",
        });
        connect.on("connect", (response, socket) => {
          socket.destroy();
          resolve(response.statusCode ?? 0);
        });
        connect.on("error", reject);
        connect.end();
      });
      expect(status).toBe(403);
      const plain = await new Promise<number>((resolve, reject) => {
        const get = request({
          host: "127.0.0.1",
          port,
          method: "GET",
          path: "http://example.com/",
        });
        get.on("response", (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        });
        get.on("error", reject);
        get.end();
      });
      expect(plain).toBe(405);
    } finally {
      server.close();
    }
  });
});

describe("baseline container arguments", () => {
  const args = agentRunArgs({
    name: "agent-x",
    network: "net-x",
    proxyName: "proxy-x",
    image: "sha256:abc",
    workspace: "C:\\temp\\work",
    prompt: "Review the change.",
    maxTurns: 24,
  });

  it("isolates_the_agent_container", () => {
    const joined = args.join(" ");
    expect(args.slice(0, 2)).toEqual(["run", "--rm"]);
    expect(args).toEqual(expect.arrayContaining(["--name", "agent-x", "--network", "net-x"]));
    expect(args).toEqual(expect.arrayContaining(["--read-only", "--cap-drop", "ALL"]));
    expect(args).toEqual(expect.arrayContaining(["--security-opt", "no-new-privileges"]));
    expect(args).toEqual(expect.arrayContaining(["--user", "1000:1000"]));
    expect(args).toEqual(expect.arrayContaining(["--env", "HTTPS_PROXY=http://proxy-x:3128"]));
    // The key is passed by name; Docker reads its value from the launcher's environment.
    expect(args).toEqual(expect.arrayContaining(["--env", "ANTHROPIC_API_KEY"]));
    expect(args.some((arg) => arg.startsWith("ANTHROPIC_API_KEY="))).toBe(false);
    expect(joined).not.toMatch(/docker\.sock|--privileged|--network host/);
    expect(args).toEqual(
      expect.arrayContaining(["--mount", "type=bind,source=C:\\temp\\work,target=/workspace"]),
    );
  });

  it("applies_the_turn_budget", () => {
    const command = args.slice(args.indexOf("sha256:abc") + 1);
    expect(command.slice(0, 2)).toEqual(["claude", "-p"]);
    expect(command).toEqual(expect.arrayContaining(["--output-format", "json"]));
    expect(command).toEqual(expect.arrayContaining(["--max-turns", "24"]));
  });

  it("redacts_the_credential_from_captured_output", () => {
    expect(redact("key=sk-ant-secret and again sk-ant-secret", ["sk-ant-secret"])).toBe(
      "key=[REDACTED] and again [REDACTED]",
    );
    expect(redact("nothing here", [undefined, ""])).toBe("nothing here");
  });
});

describe("baseline environment review fixes", () => {
  const evaluationRoot = new URL(".", import.meta.url);
  const read = (path: string) => readFileSync(new URL(path, evaluationRoot), "utf8");
  const args = agentRunArgs({
    name: "agent-y",
    network: "net-y",
    proxyName: "proxy-y",
    image: "sha256:def",
    workspace: "/tmp/work",
    prompt: "Review.",
    maxTurns: 24,
  });

  it("runs_the_agent_inside_the_repository_with_git_allowed", () => {
    expect(args).toEqual(expect.arrayContaining(["--workdir", "/workspace/repo"]));
    // Bind mounts can appear owned by another uid; git must still read the repository.
    expect(args).toEqual(
      expect.arrayContaining([
        "--env",
        "GIT_CONFIG_COUNT=1",
        "--env",
        "GIT_CONFIG_KEY_0=safe.directory",
        "--env",
        "GIT_CONFIG_VALUE_0=/workspace/repo",
      ]),
    );
    expect(read("baseline/prompt.md")).toContain("../requirements.md");
  });

  it("gives_the_agent_the_same_test_toolchain_as_replay", () => {
    // The baseline must be able to run the project's tests offline, with the replay's Vitest.
    expect(read("baseline/image/toolchain/package-lock.json")).toBe(
      read("scripts/image/package-lock.json"),
    );
    expect(read("baseline/image/toolchain/package.json")).toBe(read("scripts/image/package.json"));
    const dockerfile = read("baseline/image/Dockerfile");
    expect(dockerfile).toContain("npm ci --prefix /opt/toolchain");
    expect(dockerfile).toMatch(/ln -s \/opt\/toolchain\/node_modules \/node_modules/);
  });

  it("gives_vite_writable_scratch_dirs_in_the_read_only_toolchain", () => {
    // Vite writes bundled configs to node_modules/.vite-temp and caches to node_modules/.vite of
    // the toolchain it resolves, which sits on the read-only root.
    for (const dir of [
      "/opt/toolchain/node_modules/.vite-temp",
      "/opt/toolchain/node_modules/.vite",
    ]) {
      expect(args).toEqual(
        expect.arrayContaining(["--tmpfs", `${dir}:rw,uid=1000,gid=1000,size=64m`]),
      );
      expect(read("baseline/image/Dockerfile")).toContain(dir);
    }
  });

  it("links_the_cli_native_binary_without_running_other_install_scripts", () => {
    // npm ci runs with --ignore-scripts; the CLI's own postinstall only links its pinned
    // platform binary (no network), so the image runs it explicitly.
    const dockerfile = read("baseline/image/Dockerfile");
    expect(dockerfile).toContain("npm ci --prefix /opt/baseline --ignore-scripts");
    expect(dockerfile).toContain(
      "node /opt/baseline/node_modules/@anthropic-ai/claude-code/install.cjs",
    );
  });
});

describe("output collection", () => {
  it("decodes_multi_byte_characters_split_across_chunks", () => {
    const bytes = Buffer.from("total €12.05 ✓", "utf8");
    const euro = bytes.indexOf(0xe2);
    const chunks = [
      bytes.subarray(0, euro + 1),
      bytes.subarray(euro + 1, euro + 2),
      bytes.subarray(euro + 2),
    ];
    const collector = createOutputCollector(1024);
    for (const chunk of chunks) collector.push(chunk);
    expect(collector.result()).toEqual({
      text: "total €12.05 ✓",
      bytes: bytes.length,
      truncated: false,
    });
  });

  it("caps_output_in_bytes_and_records_truncation", () => {
    const collector = createOutputCollector(4);
    collector.push(Buffer.from("€€", "utf8"));
    const result = collector.result();
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(4);
  });
});

describe("container supervision", () => {
  const sleeper = () =>
    spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: ["ignore", "pipe", "pipe"],
    });

  it("timeout_kills_the_client_and_confirms_the_container_is_gone", async () => {
    const removed: Array<string> = [];
    let client: ReturnType<typeof sleeper> | undefined;
    const result = await superviseContainer({
      name: "agent-t1",
      timeoutMs: 300,
      outputLimit: 1024,
      spawnClient: () => (client = sleeper()),
      removeContainer: (name) => removed.push(name),
      containerExists: () => false,
    });
    expect(result).toMatchObject({ timedOut: true, closure: "confirmed" });
    expect(removed).toEqual(["agent-t1"]);
    expect(client!.killed || client!.exitCode !== null || client!.signalCode !== null).toBe(true);
  });

  it("unconfirmed_removal_is_recorded_as_unknown", async () => {
    const result = await superviseContainer({
      name: "agent-t2",
      timeoutMs: 300,
      outputLimit: 1024,
      spawnClient: sleeper,
      removeContainer: () => {},
      containerExists: () => true,
    });
    expect(result).toMatchObject({ timedOut: true, closure: "unknown" });
  });

  it("normal_exit_still_checks_the_container_is_gone", async () => {
    const quick = () =>
      spawn(process.execPath, ["-e", "process.stdout.write('done')"], {
        stdio: ["ignore", "pipe", "pipe"],
      });
    const gone = await superviseContainer({
      name: "agent-t3",
      timeoutMs: 10_000,
      outputLimit: 1024,
      spawnClient: quick,
      removeContainer: () => {},
      containerExists: () => false,
    });
    expect(gone).toMatchObject({
      timedOut: false,
      exitCode: 0,
      stdout: "done",
      closure: "confirmed",
    });
    const lingering = await superviseContainer({
      name: "agent-t4",
      timeoutMs: 10_000,
      outputLimit: 1024,
      spawnClient: quick,
      removeContainer: () => {},
      containerExists: () => true,
    });
    expect(lingering.closure).toBe("unknown");
  });
});

describe("probe mode", () => {
  it("runs_a_probe_command_without_passing_any_credential", () => {
    const probe = agentRunArgs({
      name: "agent-p",
      network: "net-p",
      proxyName: "proxy-p",
      image: "sha256:abc",
      workspace: "/tmp/work",
      prompt: "unused",
      maxTurns: 24,
      command: ["node", "/workspace/probe.mjs"],
      credential: "none",
    });
    expect(probe.slice(probe.indexOf("sha256:abc") + 1)).toEqual(["node", "/workspace/probe.mjs"]);
    expect(probe.some((arg) => arg.includes("ANTHROPIC_API_KEY"))).toBe(false);
    // Everything else about the container is identical to the agent run.
    const agent = agentRunArgs({
      name: "agent-p",
      network: "net-p",
      proxyName: "proxy-p",
      image: "sha256:abc",
      workspace: "/tmp/work",
      prompt: "unused",
      maxTurns: 24,
    });
    // Container options before the image, with the credential pair (--env NAME) removed.
    const options = (args: ReadonlyArray<string>) => {
      const before = args.slice(0, args.indexOf("sha256:abc"));
      return before.filter(
        (arg, i) =>
          arg !== "ANTHROPIC_API_KEY" &&
          !(arg === "--env" && before[i + 1] === "ANTHROPIC_API_KEY"),
      );
    };
    expect(options(probe)).toEqual(options(agent));
    expect(agent).toEqual(expect.arrayContaining(["--env", "ANTHROPIC_API_KEY"]));
  });
});
