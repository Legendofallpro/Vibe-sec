// Container replay for qualification. Run from product/:
//   node apps/server/src/review/evaluation/scripts/replay.ts [--prepare-only] [--image <id>] [--suite <suite>] [<id>...]
// --suite security_method replays the security-method suite instead of the core one.
// --prepare-only builds every scenario tree on the host, lists its files and writes nothing;
// it never starts a container or executes fixture code. --image reuses an existing replay image
// instead of building one. Every scenario is replayed twice from the same prepared inputs.
// The host only prepares file trees with Git; fixture code runs only inside the replay image,
// with --network none, a read-only root, the prepared tree mounted read-only and a tmpfs work
// directory. Results go to reference/<id>/replay.json. When Docker or the image is unavailable
// the record says so and the case cannot become ready. Nothing is ever recorded as passed
// without a Vitest report from the container.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Manifest from "../CaseManifest.ts";
import * as Materializer from "../CaseMaterializer.ts";
import { classifyVitestRun } from "../ReplayOutcome.ts";
import {
  REQUIRED_REPLAY_RUNS,
  ReplayControls,
  ReplayRecord,
  Suite,
  type LoadedCase,
  type ReplayScenario,
  type ScenarioResult,
} from "../EvaluationRecords.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const imageDirectory = join(root, "scripts", "image");
const SCENARIO_TIMEOUT_MS = 120_000;
const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);

const docker = (args: ReadonlyArray<string>, timeout = 60_000) => {
  const result = spawnSync("docker", args, { encoding: "utf8", timeout, maxBuffer: 64 << 20 });
  return {
    ok: result.status === 0 && result.error === undefined,
    stdout: result.stdout ?? "",
    stderr: `${result.stderr ?? ""}${result.error ? String(result.error) : ""}`,
    timedOut: (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT",
  };
};

const baseImage = () => {
  const from = readFileSync(join(imageDirectory, "Dockerfile"), "utf8").match(/^FROM (\S+)/m);
  if (!from) throw new Error("scripts/image/Dockerfile has no FROM line.");
  return from[1]!;
};

/** Builds the replay image once; returns null and a reason when Docker cannot provide it. */
const prepareImage = (tag: string): { imageId: string } | { unavailable: string } => {
  const engine = docker(["version", "--format", "{{.Server.Version}}"], 20_000);
  if (!engine.ok) return { unavailable: `Docker engine unavailable: ${engine.stderr.trim()}` };
  const build = docker(["build", "--tag", tag, imageDirectory], 30 * 60_000);
  if (!build.ok)
    return { unavailable: `Replay image build failed: ${build.stderr.trim().slice(-2000)}` };
  const inspect = docker(["image", "inspect", "--format", "{{.Id}}", tag]);
  if (!inspect.ok) return { unavailable: `Replay image not inspectable: ${inspect.stderr.trim()}` };
  return { imageId: inspect.stdout.trim() };
};

const runScenario = (image: string, tree: string) => {
  const name = `evaluation-replay-${randomBytes(6).toString("hex")}`;
  const result = docker(
    [
      "run",
      "--rm",
      "--name",
      name,
      "--network",
      "none",
      "--read-only",
      "--tmpfs",
      "/work:rw,exec,uid=1000,gid=1000,size=256m",
      "--tmpfs",
      "/tmp:rw,size=64m",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--pids-limit",
      "256",
      "--memory",
      "1g",
      "--mount",
      `type=bind,source=${tree},target=/case,readonly`,
      image,
    ],
    SCENARIO_TIMEOUT_MS,
  );
  if (result.timedOut) {
    // Stop only the container this run created, by the name it was given.
    docker(["rm", "--force", name]);
    return {
      outcome: "timeout" as const,
      totalTests: 0,
      failedTests: 0,
      exitCode: null,
      detail: `no result within ${SCENARIO_TIMEOUT_MS} ms`,
    };
  }
  const line = result.stdout.trim().split("\n").at(-1) ?? "";
  let parsed: { exitCode?: unknown; report?: unknown } | null = null;
  try {
    parsed = JSON.parse(line);
  } catch {
    parsed = null;
  }
  const exitCode = typeof parsed?.exitCode === "number" ? parsed.exitCode : null;
  const classified = classifyVitestRun(exitCode, parsed?.report ?? null);
  if (classified.outcome === "setup_failed") process.stderr.write(result.stderr.slice(-4000));
  return { ...classified, exitCode };
};

const program = Effect.gen(function* () {
  const manifest = yield* Manifest.CaseManifest;
  const materializer = yield* Materializer.CaseMaterializer;
  const args = process.argv.slice(2);
  const prepareOnly = args.includes("--prepare-only");
  const imageIndex = args.indexOf("--image");
  const reuseImage = imageIndex >= 0 ? args[imageIndex + 1] : undefined;
  if (imageIndex >= 0 && (reuseImage === undefined || !/^sha256:[a-f0-9]{64}$/.test(reuseImage)))
    throw new Error(
      "--image needs a full image id (sha256:<64 hex>) printed by an earlier replay.",
    );
  const suiteIndex = args.indexOf("--suite");
  const suite = Schema.decodeUnknownSync(Suite)(suiteIndex >= 0 ? args[suiteIndex + 1] : "core");
  // Positions taken by option names and their values; only present options take any.
  const optionPositions = new Set(
    [imageIndex, suiteIndex].filter((index) => index >= 0).flatMap((index) => [index, index + 1]),
  );
  const requested = args.filter(
    (arg, index) => arg !== "--prepare-only" && !optionPositions.has(index),
  );
  const cases = (yield* manifest.load(root, { suite })).filter(
    (loaded) => requested.length === 0 || requested.includes(loaded.record.id),
  );
  if (cases.length === 0) throw new Error("No matching cases.");
  if (prepareOnly) {
    for (const loaded of cases) {
      const controls = yield* Schema.decodeUnknownEffect(ReplayControls)(
        JSON.parse(readFileSync(join(loaded.referenceDirectory, "control.json"), "utf8")),
      );
      const work = mkdtempSync(join(tmpdir(), `evaluation-prepare-${loaded.record.id}-`));
      try {
        const repository = yield* materializer.buildRepository(
          loaded.caseDirectory,
          join(work, "case"),
        );
        for (const scenario of controls.scenarios) {
          const tree = yield* materializer.prepareScenario(
            loaded,
            repository,
            scenario,
            join(work, scenario.id),
          );
          const files = yield* materializer.listFiles(tree);
          console.log(`${loaded.record.id} ${scenario.id}: ${files.join(" ")}`);
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }
    return;
  }
  const tag = `vibe-sec-evaluation-replay:${cases[0]!.computed.environmentDigest.slice(7, 19)}`;
  // Builds are not byte-reproducible, so cases that must share one image either replay in one
  // call or reuse the id an earlier call printed (built from the same committed inputs).
  const image =
    reuseImage === undefined
      ? prepareImage(tag)
      : docker(["image", "inspect", "--format", "{{.Id}}", reuseImage]).ok
        ? { imageId: reuseImage }
        : { unavailable: `Replay image ${reuseImage} is not present.` };
  if ("imageId" in image) console.log(`image ${tag} ${image.imageId} (base ${baseImage()})`);

  for (const loaded of cases) {
    const controls = yield* Schema.decodeUnknownEffect(ReplayControls)(
      JSON.parse(readFileSync(join(loaded.referenceDirectory, "control.json"), "utf8")),
    );
    const runs: Array<ReplayRecord["runs"][number]> = [];
    if ("imageId" in image) {
      const work = mkdtempSync(join(tmpdir(), `evaluation-replay-${loaded.record.id}-`));
      try {
        const repository = yield* materializer.buildRepository(
          loaded.caseDirectory,
          join(work, "case"),
        );
        // Trees are prepared once; every run replays the same read-only inputs.
        const trees: Array<{ scenario: ReplayScenario; tree: string }> = [];
        for (const scenario of controls.scenarios)
          trees.push({
            scenario,
            tree: yield* materializer.prepareScenario(
              loaded,
              repository,
              scenario,
              join(work, scenario.id),
            ),
          });
        for (let run = 1; run <= REQUIRED_REPLAY_RUNS; run++) {
          const scenarios: Array<ScenarioResult> = [];
          for (const { scenario, tree } of trees) {
            const observed = runScenario(image.imageId, tree);
            scenarios.push({ id: scenario.id, ...observed });
            const firstLine = observed.detail?.split("\n")[0]?.slice(0, 160);
            const note = firstLine ? ` [${firstLine}]` : "";
            console.log(
              `${loaded.record.id} run ${run} ${scenario.id}: ${observed.outcome} (expected ${scenario.expect}; ${observed.failedTests}/${observed.totalTests} failed)${note}`,
            );
          }
          runs.push({ scenarios });
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    } else {
      console.log(`${loaded.record.id}: replay unavailable: ${image.unavailable}`);
    }
    const record = yield* Schema.decodeUnknownEffect(ReplayRecord)({
      caseId: loaded.record.id,
      status: "imageId" in image ? "completed" : "unavailable",
      reason: "imageId" in image ? null : image.unavailable.slice(0, 8000),
      recordedAt: new Date().toISOString(),
      digests: loaded.computed,
      image: "imageId" in image ? { baseImage: baseImage(), imageId: image.imageId } : null,
      runs,
    });
    writeFileSync(
      join(loaded.referenceDirectory, "replay.json"),
      `${JSON.stringify(record, null, 2)}\n`,
    );
  }
});

await Effect.runPromise(program.pipe(Effect.provide(services)));
