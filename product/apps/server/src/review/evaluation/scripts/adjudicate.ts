// Evaluator CLI for adjudication. Run from product/:
//   node apps/server/src/review/evaluation/scripts/adjudicate.ts run <findings.json> \
//     --case <id> --system <agent|reviewer|reviewer_without_specialist> --run <runId>
//   node apps/server/src/review/evaluation/scripts/adjudicate.ts apply <case>.pending.json --by <name>
// `run` writes runs/<runId>/<system>/<case>.adjudication.json and <case>.pending.json. The
// findings file may also carry the run's optional `coverage` and `statements`; for a
// security-method case the adjudication then includes the security assessment. The
// pending file lists every unresolved finding with empty label fields for a person to fill in
// ("confirmed" or "contradicted"). `apply` merges the filled labels, recording who and when.
// Output under runs/ is local evaluation data and is not committed.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Adjudicator from "../Adjudicator.ts";
import { applyPending, pendingFor } from "../AdjudicationFiles.ts";
import * as Manifest from "../CaseManifest.ts";
import * as Materializer from "../CaseMaterializer.ts";
import {
  ComparisonSystem,
  Confirmation,
  EmittedFindings,
  isSecurityCaseId,
} from "../EvaluationRecords.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);

const option = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(name);
  const value = index >= 0 ? args[index + 1] : undefined;
  if (value === undefined || value.startsWith("--")) throw new Error(`Missing ${name} <value>.`);
  return value;
};
const writeJson = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
const draftedByOf = (referenceDirectory: string) =>
  Schema.decodeUnknownSync(Confirmation)(
    JSON.parse(readFileSync(join(referenceDirectory, "confirmation.json"), "utf8")),
  ).draftedBy;

// The case id names its suite, so adjudication needs no --suite option.
const suiteOf = (caseId: string) => (isSecurityCaseId(caseId) ? "security_method" : "core");

const program = Effect.gen(function* () {
  const [command, file, ...rest] = process.argv.slice(2);
  if ((command !== "run" && command !== "apply") || file === undefined) {
    console.error(
      "usage: adjudicate.ts run <findings.json> --case <id> --system <s> --run <runId>",
    );
    console.error("       adjudicate.ts apply <case>.pending.json --by <name>");
    return 2;
  }
  const manifest = yield* Manifest.CaseManifest;

  if (command === "run") {
    const caseId = option(rest, "--case");
    const system = Schema.decodeUnknownSync(ComparisonSystem)(option(rest, "--system"));
    const runId = option(rest, "--run");
    if (!/^[A-Za-z0-9_-]+$/.test(runId)) throw new Error("--run must be letters, digits, _ or -.");
    const loaded = (yield* manifest.load(root, { suite: suiteOf(caseId) })).find(
      (entry) => entry.record.id === caseId,
    );
    if (loaded === undefined) throw new Error(`Unknown case: ${caseId}`);
    const emitted = Schema.decodeUnknownSync(EmittedFindings)(
      JSON.parse(readFileSync(file, "utf8")),
      { onExcessProperty: "error" },
    );
    const findings = emitted.findings;
    const outcome = yield* Adjudicator.readReferenceOutcome(loaded);
    const adjudication = Adjudicator.adjudicate({
      caseId,
      group: loaded.record.group,
      outcome,
      findings,
    });
    const directory = join(root, "runs", runId, system);
    // Security-method cases also get the security assessment of the run.
    const security =
      loaded.suite === "security_method"
        ? Adjudicator.assessSecurity({
            caseId,
            outcome,
            findings,
            report: {
              reported: true,
              coverage: emitted.coverage ?? null,
              statements: emitted.statements ?? [],
            },
          })
        : undefined;
    writeJson(join(directory, `${caseId}.adjudication.json`), {
      system,
      runId,
      adjudication,
      ...(security === undefined ? {} : { security }),
    });
    const pending = pendingFor({ caseId, system, runId, adjudication, findings }).items;
    writeJson(join(directory, `${caseId}.pending.json`), { caseId, system, runId, items: pending });
    const counts = adjudication.findings.reduce<Record<string, number>>((total, finding) => {
      total[finding.adjudication] = (total[finding.adjudication] ?? 0) + 1;
      return total;
    }, {});
    console.log(
      `${caseId} ${system}: ${JSON.stringify(counts)}; missed ${adjudication.missedReferenceIds.length}; ${pending.length} pending`,
    );
    console.log(`wrote ${directory}`);
    return 0;
  }

  const by = option(rest, "--by");
  const pending = JSON.parse(readFileSync(file, "utf8")) as { caseId?: unknown };
  const loaded = (yield* manifest.load(root, { suite: suiteOf(String(pending.caseId)) })).find(
    (entry) => entry.record.id === pending.caseId,
  );
  if (loaded === undefined) throw new Error(`Unknown case: ${String(pending.caseId)}`);
  const adjudicationPath = join(
    dirname(file),
    basename(file).replace(/\.pending\.json$/, ".adjudication.json"),
  );
  const result = applyPending({
    stored: JSON.parse(readFileSync(adjudicationPath, "utf8")),
    pending,
    by,
    draftedBy: draftedByOf(loaded.referenceDirectory),
    now: new Date().toISOString(),
  });
  writeJson(adjudicationPath, result.stored);
  const unresolved = result.stored.adjudication.findings.filter(
    (finding) => finding.adjudication === "unresolved",
  ).length;
  console.log(
    `${loaded.record.id}: applied ${result.applied} new label(s); ${unresolved} still unresolved`,
  );
  return 0;
});

process.exitCode = await Effect.runPromise(program.pipe(Effect.provide(services)));
