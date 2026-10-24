// Container replay for qualification. Run from product/:
//   node apps/server/src/review/evaluation/scripts/replay.ts [--prepare-only] [<id>...]
// --prepare-only builds every scenario tree on the host, lists its files and writes nothing;
// it never starts a container or executes fixture code.
// The host only prepares file trees with Git; fixture code runs only inside the replay image,
// with --network none, a read-only root, the prepared tree mounted read-only and a tmpfs work
// directory. Results go to reference/<id>/replay.json. When Docker or the image is unavailable
// the record says so and the case cannot become ready. Nothing is ever recorded as passed
// without a Vitest report from the container.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Manifest from "../CaseManifest.ts";
import * as Materializer from "../CaseMaterializer.ts";
import {
  ReplayControls,
  ReplayRecord,
  type LoadedCase,
  type ReplayScenario,
  type ScenarioOutcome,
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

/** Prepares the tree for one scenario on the host. Only Git and file copies run here. */
const prepareTree = (
  loaded: LoadedCase,
  repository: Materializer.CaseRepository,
  scenario: ReplayScenario,
  directory: string,
) =>
  Effect.gen(function* () {
    const materializer = yield* Materializer.CaseMaterializer;
    const ref = (side: "base" | "head") =>
      side === "base" ? repository.baseRef : repository.headRef;
    const tree = join(directory, "tree");
    yield* materializer.exportTree(repository, ref(scenario.production), tree);
    if (scenario.productionVariant !== null)
      yield* materializer.applyPatch(
        tree,
        join(loaded.referenceDirectory, scenario.productionVariant),
      );
    rmSync(join(tree, "test"), { recursive: true, force: true });
    mkdirSync(join(tree, "test"), { recursive: true });
    switch (scenario.tests) {
      case "base":
      case "head":
      case "intervention": {
        const source = join(directory, "tests");
        yield* materializer.exportTree(
          repository,
          ref(scenario.tests === "base" ? "base" : "head"),
          source,
        );
        cpSync(join(source, "test"), join(tree, "test"), { recursive: true });
        if (scenario.tests === "intervention")
          yield* materializer.applyPatch(
            tree,
            join(loaded.referenceDirectory, "intervention.patch"),
          );
        break;
      }
      case "witness":
      case "control":
        cpSync(
          join(loaded.referenceDirectory, `${scenario.tests}.check.js`),
          join(tree, "test", `${scenario.tests}.check.js`),
        );
        break;
    }
    return tree;
  });

interface VitestReport {
  readonly numTotalTests?: number;
  readonly numFailedTests?: number;
  readonly numFailedTestSuites?: number;
  readonly success?: boolean;
}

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
    return { outcome: "timeout" as const, totalTests: 0, failedTests: 0, exitCode: null };
  }
  const line = result.stdout.trim().split("\n").at(-1) ?? "";
  let parsed: { exitCode: number | null; report: VitestReport | null } | null = null;
  try {
    parsed = JSON.parse(line);
  } catch {
    parsed = null;
  }
  const report = parsed?.report ?? null;
  const totalTests = report?.numTotalTests ?? 0;
  const failedTests = report?.numFailedTests ?? 0;
  const exitCode = parsed?.exitCode ?? null;
  // A missing report, no collected tests, or a suite that failed to load is a setup failure,
  // never a test result.
  const outcome: ScenarioOutcome =
    report === null || totalTests === 0 || (report.numFailedTestSuites ?? 0) > failedTests
      ? "setup_failed"
      : failedTests > 0
        ? "failed"
        : report.success === true && exitCode === 0
          ? "passed"
          : "setup_failed";
  if (outcome === "setup_failed") process.stderr.write(result.stderr.slice(-4000));
  return { outcome, totalTests, failedTests, exitCode };
};

const program = Effect.gen(function* () {
  const manifest = yield* Manifest.CaseManifest;
  const materializer = yield* Materializer.CaseMaterializer;
  const args = process.argv.slice(2);
  const prepareOnly = args.includes("--prepare-only");
  const requested = args.filter((arg) => arg !== "--prepare-only");
  const cases = (yield* manifest.load(root)).filter(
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
          const tree = yield* prepareTree(loaded, repository, scenario, join(work, scenario.id));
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
  const image = prepareImage(tag);
  if ("imageId" in image) console.log(`image ${tag} ${image.imageId} (base ${baseImage()})`);

  for (const loaded of cases) {
    const controls = yield* Schema.decodeUnknownEffect(ReplayControls)(
      JSON.parse(readFileSync(join(loaded.referenceDirectory, "control.json"), "utf8")),
    );
    const scenarios: Array<ReplayRecord["scenarios"][number]> = [];
    if ("imageId" in image) {
      const work = mkdtempSync(join(tmpdir(), `evaluation-replay-${loaded.record.id}-`));
      try {
        const repository = yield* materializer.buildRepository(
          loaded.caseDirectory,
          join(work, "case"),
        );
        for (const scenario of controls.scenarios) {
          const tree = yield* prepareTree(loaded, repository, scenario, join(work, scenario.id));
          const observed = runScenario(image.imageId, tree);
          scenarios.push({ id: scenario.id, ...observed });
          console.log(
            `${loaded.record.id} ${scenario.id}: ${observed.outcome} (expected ${scenario.expect}; ${observed.failedTests}/${observed.totalTests} failed)`,
          );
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
      scenarios,
    });
    writeFileSync(
      join(loaded.referenceDirectory, "replay.json"),
      `${JSON.stringify(record, null, 2)}\n`,
    );
  }
});

await Effect.runPromise(program.pipe(Effect.provide(services)));
