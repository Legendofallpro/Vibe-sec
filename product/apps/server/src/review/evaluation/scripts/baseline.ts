// Baseline agent comparison run. Run from product/:
//   node apps/server/src/review/evaluation/scripts/baseline.ts --run <runId> [<caseId>...]
//   node apps/server/src/review/evaluation/scripts/baseline.ts --build-image
//   node apps/server/src/review/evaluation/scripts/baseline.ts --dry-run   (no Docker, no provider)
// A live run costs money. It refuses to start unless VIBE_SEC_BASELINE_APPROVED=1 is set, which
// only the owner sets, after written approval naming a spending limit and the account to use.
// ANTHROPIC_API_KEY must be in the environment; it is passed to the container by name only and
// redacted from everything this script writes. Only `ready` cases run. Output goes to
// runs/<runId>/agent/ (git-ignored): per-case attempt (raw output), adjudication, pending human
// labels, and summary.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Baseline from "../BaselineAgentRunner.ts";
import { preflightBaselineRun, renderDryRun } from "../BaselinePreflight.ts";
import { pendingFor } from "../AdjudicationFiles.ts";
import * as DockerLauncher from "../BaselineDockerLauncher.ts";
import * as Manifest from "../CaseManifest.ts";
import * as Materializer from "../CaseMaterializer.ts";
import * as Qualification from "../CaseQualification.ts";
import * as Runner from "../ComparisonRunner.ts";
import * as Metrics from "../Metrics.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const baselineDirectory = join(root, "baseline");
const args = process.argv.slice(2);

const buildImage = () => {
  const tag = "vibe-sec-evaluation-baseline:local";
  const build = spawnSync(
    "docker",
    [
      "build",
      "--tag",
      tag,
      "--file",
      join(baselineDirectory, "image", "Dockerfile"),
      baselineDirectory,
    ],
    { encoding: "utf8", stdio: ["ignore", "inherit", "inherit"], timeout: 30 * 60_000 },
  );
  if (build.status !== 0) throw new Error("Baseline image build failed.");
  const inspect = spawnSync("docker", ["image", "inspect", "--format", "{{.Id}}", tag], {
    encoding: "utf8",
  });
  return inspect.stdout.trim();
};

if (args.includes("--build-image")) {
  console.log(`baseline image ${buildImage()}`);
  process.exit(0);
}

if (args.includes("--dry-run")) {
  // Reads case records only; never calls Docker or the provider, and needs no approval or key.
  const plan = await Effect.runPromise(
    Effect.gen(function* () {
      const manifest = yield* Manifest.CaseManifest;
      const qualification = yield* Qualification.CaseQualification;
      const records = yield* Effect.forEach(yield* manifest.load(root), (loaded) =>
        qualification.validate(loaded),
      );
      return renderDryRun({
        ready: records.filter((record) => record.status === "ready").map((record) => record.caseId),
        blocked: records
          .filter((record) => record.status !== "ready")
          .map((record) => ({
            caseId: record.caseId,
            reasons: record.reasons.map((reason) => `${reason.code}: ${reason.detail}`),
          })),
        timeoutMs: Baseline.TIMEOUT_MS,
        maxTurns: Baseline.MAX_TURNS,
      });
    }).pipe(
      Effect.provide(
        Qualification.layer.pipe(
          Layer.provideMerge(
            Manifest.layer.pipe(
              Layer.provideMerge(Materializer.layer),
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
        ),
      ),
    ),
  );
  console.log(plan);
  process.exit(0);
}

if (process.env.VIBE_SEC_BASELINE_APPROVED !== "1") {
  console.error(
    "Refusing a live baseline run: it costs money. The owner must approve it in writing " +
      "(spending limit and account) and then set VIBE_SEC_BASELINE_APPROVED=1.",
  );
  process.exit(3);
}
const runIndex = args.indexOf("--run");
const runId = runIndex >= 0 ? args[runIndex + 1] : undefined;
if (runId === undefined || !/^[A-Za-z0-9_-]+$/.test(runId)) {
  console.error("usage: baseline.ts --run <runId> [<caseId>...]");
  process.exit(2);
}
const requested = args.filter((arg, index) => index !== runIndex && index !== runIndex + 1);

const platform = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);

// Everything that can refuse the run happens before the image is built or any case starts.
const cases = await Effect.runPromise(
  Effect.gen(function* () {
    const manifest = yield* Manifest.CaseManifest;
    const qualification = yield* Qualification.CaseQualification;
    const selected = (yield* manifest.load(root)).filter(
      (loaded) => requested.length === 0 || requested.includes(loaded.record.id),
    );
    const records = yield* Effect.forEach(selected, (loaded) => qualification.validate(loaded));
    yield* Runner.admitCases(records);
    const { problems } = yield* preflightBaselineRun({ cases: selected, env: process.env });
    if (problems.length > 0) {
      for (const problem of problems) console.error(problem);
      process.exit(4);
    }
    return selected;
  }).pipe(Effect.provide(Qualification.layer.pipe(Layer.provideMerge(platform)))),
);

const image = buildImage();
const services = Baseline.layer.pipe(
  Layer.provide(DockerLauncher.layer(image)),
  Layer.provideMerge(platform),
);

const program = Effect.gen(function* () {
  const runner = yield* Baseline.BaselineAgentRunner;
  const directory = join(root, "runs", runId, "agent");
  mkdirSync(directory, { recursive: true });
  const runs = [];
  for (const loaded of cases) {
    const attempt = yield* runner.runCase(loaded, { runId });
    writeFileSync(
      join(directory, `${loaded.record.id}.attempt.json`),
      `${JSON.stringify({ image, ...attempt }, null, 2)}\n`,
    );
    // Same files as `adjudicate.ts run`, so unresolved findings reach the human queue.
    if (attempt.adjudication !== null) {
      const id = loaded.record.id;
      const files = { system: "agent" as const, runId };
      writeFileSync(
        join(directory, `${id}.adjudication.json`),
        `${JSON.stringify({ ...files, adjudication: attempt.adjudication }, null, 2)}\n`,
      );
      const pending = pendingFor({
        caseId: id,
        ...files,
        adjudication: attempt.adjudication,
        findings: attempt.findings,
      });
      writeFileSync(join(directory, `${id}.pending.json`), `${JSON.stringify(pending, null, 2)}\n`);
    }
    console.log(
      `${loaded.record.id}: ${attempt.outcome}${attempt.reason ? ` (${attempt.reason})` : ""}; ${attempt.findings.length} finding(s); turns ${attempt.turns ?? "unknown"}`,
    );
    runs.push(attempt.recordedRun);
  }
  const summary = Metrics.summarize(runs);
  writeFileSync(join(directory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
});

await Effect.runPromise(program.pipe(Effect.provide(services)));
