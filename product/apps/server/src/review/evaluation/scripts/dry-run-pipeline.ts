// Dry pipeline from the command line. Run from product/:
//   node apps/server/src/review/evaluation/scripts/dry-run-pipeline.ts [<id>...]
// Runs the real review engine with automatic test protection enabled and disabled over the same
// ready core development cases, using scripted doubles in place of every model. Writes
// results/dry-run-<date>.md and .json. The only arguments are
// case ids: there is no way to pick a provider, profile or route, because the role runner is
// the scripted double from testkit/DryRunScripts.ts. Nothing here calls a model.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// Arguments are checked before any engine module is loaded.
const requested = process.argv.slice(2);
const refused = requested.filter((arg) => !/^[A-Z][0-9]{2}$/.test(arg));
if (refused.length > 0) {
  console.error(
    `dry-run-pipeline accepts only core case ids (for example D01); refused: ${refused.join(" ")}`,
  );
  console.error("It runs scripted doubles only; no provider, profile or route can be selected.");
  process.exit(2);
}

// The rig first, for the import order it documents.
const { makeEvaluationEngine } = await import("../testkit/EvaluationEngineRig.ts");
const NodeServices = await import("@effect/platform-node/NodeServices");
const Effect = await import("effect/Effect");
const Layer = await import("effect/Layer");
const Manifest = await import("../CaseManifest.ts");
const Materializer = await import("../CaseMaterializer.ts");
const Qualification = await import("../CaseQualification.ts");
const { renderResults } = await import("../ResultsReport.ts");
const { repositoryIdFor, runReviewerCases } = await import("../ReviewerComparisonRunner.ts");
const { CORE_SCRIPTS, DRY_RUN_LIMITS, scriptsFor } = await import("../testkit/DryRunScripts.ts");

const root = NodeURL.fileURLToPath(new URL("..", import.meta.url));
const services = Layer.mergeAll(Manifest.layer, Qualification.layer).pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);

const work = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "evaluation-dry-run-"));
try {
  const program = Effect.gen(function* () {
    const manifest = yield* Manifest.CaseManifest;
    const qualification = yield* Qualification.CaseQualification;
    const cases = (yield* manifest.load(root)).filter(
      (loaded) => requested.length === 0 || requested.includes(loaded.record.id),
    );
    if (cases.length === 0) throw new Error("No matching cases.");
    const records = yield* Effect.forEach(cases, (loaded) => qualification.validate(loaded));
    const scripted = Object.fromEntries(
      Object.entries(CORE_SCRIPTS).filter(([id]) => cases.some((c) => c.record.id === id)),
    );
    const comparisons = yield* Effect.forEach(
      ["reviewer", "reviewer_without_specialist"] as const,
      (system) =>
        Effect.gen(function* () {
          const engine = yield* Effect.promise(() =>
            makeEvaluationEngine({
              limits: DRY_RUN_LIMITS,
              automaticTestProtection: system === "reviewer",
              scripts: scriptsFor(scripted),
              unscripted: cases
                .map((loaded) => loaded.record.id)
                .filter((id) => !(id in scripted))
                .map(repositoryIdFor),
              storageRoot: NodePath.join(work, system, "storage"),
            }),
          );
          const attempts = yield* runReviewerCases({
            engine,
            system,
            cases,
            records,
            workRoot: NodePath.join(work, system, "cases"),
          }).pipe(Effect.ensuring(Effect.promise(() => engine.dispose())));
          return { system, attempts, profile: engine.profile };
        }),
    );
    return { cases, comparisons };
  });
  const { cases, comparisons } = await Effect.runPromise(program.pipe(Effect.provide(services)));
  const attempts = comparisons.flatMap((comparison) => comparison.attempts);
  const generatedAt = new Date().toISOString();
  const name = `dry-run-${generatedAt.slice(0, 10)}`;
  const limits = DRY_RUN_LIMITS;
  const { markdown, json } = renderResults({
    name,
    generatedAt,
    kind: "scripted-doubles",
    approvedPaidRuns: 0,
    caseSet: "core development cases",
    split: "development",
    systems: comparisons.map(({ system, attempts, profile }) => ({
      system,
      label: `${system} (real engine, scripted role doubles; automatic test protection ${profile.automaticTestProtection ? "enabled" : "disabled"})`,
      routes: Object.entries(profile.routes).map(([role, route]) => ({
        role,
        model: route.model,
        connection: route.connectionId,
      })),
      promptDigest: null,
      budgetPerCase: Object.entries(limits)
        .map(([key, value]) => `${key} ${value}`)
        .join(", "),
      // No check runs in the dry pipeline, so no replay image is used.
      imageIds: [],
      runs: attempts.map((attempt) => attempt.recordedRun),
      adjudications: attempts.flatMap((attempt) =>
        attempt.adjudication === null ? [] : [attempt.adjudication],
      ),
    })),
    cases: cases.map((loaded) => ({
      caseId: loaded.record.id,
      group: loaded.record.group,
      suite: loaded.suite,
      provenance: loaded.record.provenance,
      // Every development case is self-confirmed by the contributor (README); the owner has not
      // re-confirmed any yet.
      selfConfirmed: true,
      ...(attempts.some((attempt) => attempt.caseId === loaded.record.id)
        ? {
            expectedFindings: attempts.find((attempt) => attempt.caseId === loaded.record.id)!
              .expectedFindings,
          }
        : {}),
    })),
    skipped: [
      {
        subject: "agent",
        reason:
          "The baseline agent is not run by this scripted pipeline; no baseline result is inferred from reviewer doubles.",
      },
      {
        subject: "security_method suite",
        reason:
          "Not scripted in this core dry run; coverage and reporting-channel conversion are verified separately.",
      },
    ],
  });
  const results = NodePath.join(root, "results");
  NodeFS.mkdirSync(results, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(results, `${name}.md`), markdown);
  NodeFS.writeFileSync(
    NodePath.join(results, `${name}.json`),
    `${JSON.stringify(json, null, 2)}\n`,
  );
  for (const { system, attempts } of comparisons)
    for (const attempt of attempts)
      console.log(
        `${system}/${attempt.caseId}: ${attempt.recordedRun.outcome}; ${
          attempt.recordedRun.findings.map((finding) => finding.adjudication).join(", ") ||
          "no findings"
        }${attempt.reason ? ` (${attempt.reason})` : ""}`,
      );
  console.log(`wrote results/${name}.md and results/${name}.json (scripted doubles)`);
} finally {
  NodeFS.rmSync(work, { recursive: true, force: true });
}
