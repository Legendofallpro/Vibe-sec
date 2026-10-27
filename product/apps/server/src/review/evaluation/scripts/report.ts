// Renders evaluation results. Run from product/:
//   node apps/server/src/review/evaluation/scripts/report.ts <input.json> <name>
// Reads a ResultsInput JSON file (see ResultsReport.ts), validates it, and writes
// results/<name>.md and results/<name>.json under the evaluation directory. <name> may contain
// only letters, digits, - and _. This tool makes no network or model calls.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Schema from "effect/Schema";
import * as C from "@t3tools/contracts";
import { CaseGroup, ComparisonSystem, RecordedRun, Suite } from "../EvaluationRecords.ts";
import { renderResults } from "../ResultsReport.ts";

const Adjudication = Schema.Struct({
  caseId: Schema.String,
  findings: Schema.Array(
    Schema.Struct({
      findingId: Schema.String,
      adjudication: Schema.Literals(["confirmed", "contradicted", "unresolved", "duplicate"]),
      matchedReferenceId: Schema.NullOr(Schema.String),
      duplicateOf: Schema.NullOr(Schema.String),
      reason: Schema.String,
      fabricatedReproduction: Schema.Boolean,
      labelledBy: Schema.NullOr(Schema.String),
      labelledAt: Schema.NullOr(Schema.String),
    }),
  ),
  missedReferenceIds: Schema.Array(Schema.String),
  responsibleTestEdits: Schema.Array(
    Schema.Struct({ referenceId: Schema.String, named: Schema.Boolean }),
  ),
});

const ResultsInput = Schema.Struct({
  name: Schema.String,
  generatedAt: Schema.String,
  kind: Schema.Literals(["scripted-doubles", "model-evaluation"]),
  approvedPaidRuns: Schema.Number,
  caseSet: Schema.String,
  split: Schema.Literal("development"),
  systems: Schema.Array(
    Schema.Struct({
      system: ComparisonSystem,
      label: Schema.String,
      routes: Schema.NullOr(
        Schema.Array(
          Schema.Struct({
            role: Schema.String,
            model: Schema.String,
            connection: Schema.String,
          }),
        ),
      ),
      promptDigest: Schema.NullOr(Schema.String),
      budgetPerCase: Schema.String,
      imageIds: Schema.NullOr(Schema.Array(Schema.String)),
      runs: Schema.Array(RecordedRun),
      adjudications: Schema.Array(Adjudication),
    }),
  ),
  cases: Schema.Array(
    Schema.Struct({
      caseId: Schema.String,
      group: CaseGroup,
      suite: Suite,
      provenance: Schema.Literals(["synthetic", "public"]),
      selfConfirmed: Schema.Boolean,
      expectedFindings: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            referenceId: Schema.String,
            type: C.FindingType,
            hasResponsibleTestEdit: Schema.Boolean,
          }),
        ),
      ),
    }),
  ),
  skipped: Schema.Array(Schema.Struct({ subject: Schema.String, reason: Schema.String })),
});

const [inputPath, name] = process.argv.slice(2);
if (inputPath === undefined || name === undefined)
  throw new Error("Usage: report.ts <input.json> <name>");
if (!/^[A-Za-z0-9_-]+$/.test(name))
  throw new Error("The report name may contain only letters, digits, - and _.");

const input = Schema.decodeUnknownSync(ResultsInput)(JSON.parse(readFileSync(inputPath, "utf8")));
const { markdown, json } = renderResults(input);
const directory = join(fileURLToPath(new URL("..", import.meta.url)), "results");
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, `${name}.md`), markdown);
writeFileSync(join(directory, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
console.log(`Wrote results/${name}.md and results/${name}.json`);
