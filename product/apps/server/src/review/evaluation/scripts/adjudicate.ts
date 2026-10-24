// Evaluator CLI for adjudication. Run from product/:
//   node apps/server/src/review/evaluation/scripts/adjudicate.ts run <findings.json> \
//     --case <id> --system <agent|reviewer|reviewer_without_specialist> --run <runId>
//   node apps/server/src/review/evaluation/scripts/adjudicate.ts apply <case>.pending.json --by <name>
// `run` writes runs/<runId>/<system>/<case>.adjudication.json and <case>.pending.json. The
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
import * as Manifest from "../CaseManifest.ts";
import * as Materializer from "../CaseMaterializer.ts";
import { ComparisonSystem, Confirmation, EmittedFindings } from "../EvaluationRecords.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);

const PendingLabel = Schema.Struct({
  findingId: Schema.String,
  claim: Schema.String,
  path: Schema.String,
  lineStart: Schema.Number,
  lineEnd: Schema.Number,
  reason: Schema.String,
  label: Schema.NullOr(Schema.Literals(["confirmed", "contradicted"])),
  labelledBy: Schema.NullOr(Schema.String),
  labelledAt: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
});
const PendingFile = Schema.Struct({
  caseId: Schema.String,
  system: ComparisonSystem,
  runId: Schema.String,
  items: Schema.Array(PendingLabel),
});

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
    const loaded = (yield* manifest.load(root)).find((entry) => entry.record.id === caseId);
    if (loaded === undefined) throw new Error(`Unknown case: ${caseId}`);
    const findings = Schema.decodeUnknownSync(EmittedFindings)(
      JSON.parse(readFileSync(file, "utf8")),
      { onExcessProperty: "error" },
    ).findings;
    const outcome = yield* Adjudicator.readReferenceOutcome(loaded);
    const adjudication = Adjudicator.adjudicate({
      caseId,
      group: loaded.record.group,
      outcome,
      findings,
    });
    const directory = join(root, "runs", runId, system);
    writeJson(join(directory, `${caseId}.adjudication.json`), { system, runId, adjudication });
    const pending = adjudication.findings
      .filter((finding) => finding.adjudication === "unresolved")
      .map((finding) => {
        const emitted = findings.find((entry) => entry.findingId === finding.findingId)!;
        return {
          findingId: finding.findingId,
          claim: emitted.claim,
          path: emitted.path,
          lineStart: emitted.lineStart,
          lineEnd: emitted.lineEnd,
          reason: finding.reason,
          label: null,
          labelledBy: null,
          labelledAt: null,
          note: null,
        };
      });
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
  const pending = Schema.decodeUnknownSync(PendingFile)(JSON.parse(readFileSync(file, "utf8")));
  const loaded = (yield* manifest.load(root)).find((entry) => entry.record.id === pending.caseId);
  if (loaded === undefined) throw new Error(`Unknown case: ${pending.caseId}`);
  const adjudicationPath = join(
    dirname(file),
    basename(file).replace(/\.pending\.json$/, ".adjudication.json"),
  );
  const stored = JSON.parse(readFileSync(adjudicationPath, "utf8")) as {
    system: string;
    runId: string;
    adjudication: Adjudicator.Adjudication;
  };
  const now = new Date().toISOString();
  const labels = pending.items.flatMap((item) =>
    item.label === null
      ? []
      : [
          {
            findingId: item.findingId,
            label: item.label,
            labelledBy: item.labelledBy ?? by,
            labelledAt: item.labelledAt ?? now,
          },
        ],
  );
  const adjudication = Adjudicator.applyHumanLabels(
    stored.adjudication,
    labels,
    draftedByOf(loaded.referenceDirectory),
  );
  writeJson(adjudicationPath, { ...stored, adjudication });
  console.log(
    `${pending.caseId}: applied ${labels.length} label(s); ${pending.items.length - labels.length} still unresolved`,
  );
  return 0;
});

process.exitCode = await Effect.runPromise(program.pipe(Effect.provide(services)));
