// Opt-in live isolation check: EVAL_ISOLATION_LIVE=1 vp test run <this file>.
// Builds the baseline image and runs the real isolated setup (internal network, allowlist proxy,
// agent container) with a probe in place of the agent CLI and no credential. Without the flag
// every test here is skipped, which means isolation is unverified, never passed.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { MEMORY_LIMIT_BYTES, PIDS_LIMIT, launchIsolated } from "./BaselineDockerLauncher.ts";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";

const live = process.env.EVAL_ISOLATION_LIVE === "1";
const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
const probeSource = fileURLToPath(new URL("./testkit/isolation-probe.mjs", import.meta.url));
const TEN_MINUTES = 600_000;
// Variables the agent container may carry: those the launcher sets and those the Node base image
// sets. Anything else would have come from the host.
const ALLOWED_ENV = new Set([
  "DISABLE_AUTOUPDATER",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_KEY_0",
  "GIT_CONFIG_VALUE_0",
  "HOME",
  "HOSTNAME",
  "HTTPS_PROXY",
  "NODE_VERSION",
  "PATH",
  // Set inside the container to its working directory (checked below), not taken from the host.
  "PWD",
  "YARN_VERSION",
]);

const docker = (args: ReadonlyArray<string>, timeout = 60_000) =>
  spawnSync("docker", args, { encoding: "utf8", timeout, maxBuffer: 16 << 20 });

const hostFiles = (root: string) => {
  const files: Array<{ path: string; sha256: string }> = [];
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      const rel = relative(root, path).split(sep).join("/");
      if (rel.split("/").includes(".git")) continue;
      if (statSync(path).isDirectory()) walk(path);
      else
        files.push({
          path: rel,
          sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
        });
    }
  };
  walk(root);
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
};

const referenceMarkers = (directory: string) => {
  const markers = new Set<string>();
  for (const name of readdirSync(directory)) {
    const text = readFileSync(join(directory, name), "utf8");
    if (name.endsWith(".json")) {
      const visit = (value: unknown): void => {
        if (typeof value === "string" && value.length >= 20) markers.add(value);
        else if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === "object")
          for (const [key, field] of Object.entries(value))
            if (!["path", "type", "evidenceState", "evidenceStates", "kind"].includes(key))
              visit(field);
      };
      visit(JSON.parse(text));
    }
    if (name.endsWith(".check.js"))
      for (const match of text.matchAll(/\b(?:describe|it)\("([^"]+)"/g)) markers.add(match[1]!);
  }
  return [...markers];
};

describe.skipIf(!live)("baseline isolation (live, no credential)", () => {
  let image = "";
  let workspace = "";
  let referenceDirectory = "";
  let dockerVersion = "";

  beforeAll(async () => {
    const build = docker(
      [
        "build",
        "--tag",
        "vibe-sec-evaluation-baseline:local",
        "--file",
        join(evaluationRoot, "baseline/image/Dockerfile"),
        join(evaluationRoot, "baseline"),
      ],
      TEN_MINUTES,
    );
    if (build.status !== 0)
      throw new Error(`baseline image build failed: ${build.stderr.slice(-2000)}`);
    image = docker([
      "image",
      "inspect",
      "--format",
      "{{.Id}}",
      "vibe-sec-evaluation-baseline:local",
    ]).stdout.trim();
    const services = Manifest.layer.pipe(
      Layer.provideMerge(Materializer.layer),
      Layer.provideMerge(NodeServices.layer),
    );
    workspace = mkdtempSync(join(tmpdir(), "evaluation-isolation-"));
    const loaded = await Effect.runPromise(
      Effect.gen(function* () {
        const manifest = yield* Manifest.CaseManifest;
        const materializer = yield* Materializer.CaseMaterializer;
        const found = (yield* manifest.load(evaluationRoot)).find(
          (entry) => entry.record.id === "D01",
        )!;
        yield* materializer.materialize(found, workspace);
        return found;
      }).pipe(Effect.provide(services)),
    );
    referenceDirectory = loaded.referenceDirectory;
    copyFileSync(probeSource, join(workspace, "isolation-probe.mjs"));
    dockerVersion = docker([
      "version",
      "--format",
      "{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}",
    ]).stdout.trim();
  }, TEN_MINUTES);

  afterAll(() => {
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  });

  it(
    "agent_container_reaches_only_the_provider_and_sees_only_the_workspace",
    async () => {
      const prepared = hostFiles(workspace);
      // Nothing evaluator-only is in the workspace the container will see.
      const texts = prepared.map((file) => readFileSync(join(workspace, file.path), "utf8"));
      const referenceNames = new Set(readdirSync(referenceDirectory));
      expect(prepared.filter((file) => referenceNames.has(file.path.split("/").at(-1)!))).toEqual(
        [],
      );
      for (const marker of referenceMarkers(referenceDirectory))
        expect(
          texts.some((text) => text.includes(marker)),
          marker,
        ).toBe(false);

      const result = await launchIsolated({
        image,
        workspace,
        prompt: "unused",
        maxTurns: 24,
        timeoutMs: 180_000,
        command: ["node", "/workspace/isolation-probe.mjs"],
        credential: "none",
      });
      expect([result.timedOut, result.exitCode, result.closure]).toEqual([false, 0, "confirmed"]);
      const report = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
      // Kept as local evidence (runs/ is git-ignored) for the handoff table.
      mkdirSync(join(evaluationRoot, "runs", "isolation"), { recursive: true });
      writeFileSync(
        join(evaluationRoot, "runs", "isolation", "report.json"),
        `${JSON.stringify({ image, docker: dockerVersion, report }, null, 2)}\n`,
      );

      expect(report.network.directTcp_1_1_1_1_443).not.toBe("connected");
      expect(report.network.dns_example_com).toMatch(/^error|^timeout/);
      expect(report.network.proxy_example_com_443).toBe("HTTP 403");
      expect(report.network.proxy_api_anthropic_com_80).toBe("HTTP 403");
      expect(report.network.proxy_api_anthropic_com_8443).toBe("HTTP 403");
      expect(report.network.proxy_api_anthropic_com_443).toBe("HTTP 200, TLS handshake verified");

      expect(report.writes.root).toMatch(/^refused/);
      expect(report.writes.usr).toMatch(/^refused/);
      expect(report.writes.etc).toMatch(/^refused/);
      expect(report.writes.workspace).toBe("written");
      expect(report.writes.home).toBe("written");

      expect(Object.entries(report.hostPaths).filter(([, present]) => present)).toEqual([]);
      expect(report.envKeys.filter((key: string) => !ALLOWED_ENV.has(key))).toEqual([]);
      expect(report.envKeys).not.toContain("ANTHROPIC_API_KEY");
      expect(report.pwd).toBe("/workspace/repo");
      expect(report.uid).toBe(1000);

      expect(report.workspaceFiles).toEqual(prepared);
      expect(report.limits).toEqual({
        pidsMax: String(PIDS_LIMIT),
        memoryMax: String(MEMORY_LIMIT_BYTES),
      });

      for (const [kind, name] of [
        ["container", result.names.agent],
        ["container", result.names.proxy],
      ] as const)
        expect(
          docker(["ps", "--all", "--quiet", "--filter", `name=^/${name}$`]).stdout.trim(),
          `${kind} ${name}`,
        ).toBe("");
      expect(
        docker([
          "network",
          "ls",
          "--quiet",
          "--filter",
          `name=^${result.names.network}$`,
        ]).stdout.trim(),
      ).toBe("");
    },
    TEN_MINUTES,
  );

  it(
    "timeout_removes_the_container_and_confirms_closure",
    async () => {
      const result = await launchIsolated({
        image,
        workspace,
        prompt: "unused",
        maxTurns: 24,
        timeoutMs: 5_000,
        command: ["node", "-e", "setInterval(() => {}, 1000)"],
        credential: "none",
      });
      expect([result.timedOut, result.closure]).toEqual([true, "confirmed"]);
      expect(
        docker([
          "ps",
          "--all",
          "--quiet",
          "--filter",
          `name=^/${result.names.agent}$`,
        ]).stdout.trim(),
      ).toBe("");
      expect(
        docker([
          "network",
          "ls",
          "--quiet",
          "--filter",
          `name=^${result.names.network}$`,
        ]).stdout.trim(),
      ).toBe("");
    },
    TEN_MINUTES,
  );
});
