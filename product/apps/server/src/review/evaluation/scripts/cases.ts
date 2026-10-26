// Evaluator CLI for the development cases. Run from product/:
//   node apps/server/src/review/evaluation/scripts/cases.ts seal <id>...|all
//   node apps/server/src/review/evaluation/scripts/cases.ts status
//   node apps/server/src/review/evaluation/scripts/cases.ts promote <id>...
// `seal` freezes the current digests and resets the case to proposed. `promote` marks a case
// ready only when qualification has nothing left to object to except the promotion itself.
// Add `--suite security_method` to work on the security-method suite instead of the core one.
// This tool reads and writes only files under the evaluation directory.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Manifest from "../CaseManifest.ts";
import * as Materializer from "../CaseMaterializer.ts";
import * as Qualification from "../CaseQualification.ts";
import {
  Suite,
  isReferenceInput,
  referenceArtifactId,
  type LoadedCase,
} from "../EvaluationRecords.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const services = Layer.mergeAll(Manifest.layer, Qualification.layer).pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);

const argv = process.argv.slice(2);
const suiteIndex = argv.indexOf("--suite");
const suite = Schema.decodeUnknownSync(Suite)(suiteIndex >= 0 ? argv[suiteIndex + 1] : "core");
const [command, ...ids] = argv.filter(
  (_, index) => suiteIndex < 0 || (index !== suiteIndex && index !== suiteIndex + 1),
);

const select = (cases: ReadonlyArray<LoadedCase>) => {
  if (ids.length === 0 || ids.includes("all")) return cases;
  const unknown = ids.filter((id) => !cases.some((loaded) => loaded.record.id === id));
  if (unknown.length > 0) throw new Error(`Unknown case: ${unknown.join(", ")}`);
  return cases.filter((loaded) => ids.includes(loaded.record.id));
};

const rewriteCase = (loaded: LoadedCase, changes: Record<string, unknown>) => {
  const casePath = join(loaded.caseDirectory, "case.json");
  const current = JSON.parse(readFileSync(casePath, "utf8"));
  writeFileSync(casePath, `${JSON.stringify({ ...current, ...changes }, null, 2)}\n`);
};

const program = Effect.gen(function* () {
  const manifest = yield* Manifest.CaseManifest;
  const qualification = yield* Qualification.CaseQualification;
  const cases = select(yield* manifest.load(root, { suite }));
  switch (command) {
    case "seal":
      for (const loaded of cases) {
        rewriteCase(loaded, {
          ...loaded.computed,
          qualificationStatus: "proposed",
          referenceArtifactIds: readdirSync(loaded.referenceDirectory)
            .filter(isReferenceInput)
            .sort()
            .map((file) => referenceArtifactId(loaded.record.id, file)),
        });
        console.log(`${loaded.record.id}: sealed as proposed`);
      }
      return 0;
    case "status":
    case "promote": {
      let exitCode = 0;
      for (const loaded of cases) {
        const record = yield* qualification.validate(loaded);
        const blocking = record.reasons.filter((reason) => reason.code !== "NOT_PROMOTED");
        if (command === "promote") {
          if (blocking.length > 0) exitCode = 1;
          else if (record.status !== "ready") rewriteCase(loaded, { qualificationStatus: "ready" });
        }
        const status = command === "promote" && blocking.length === 0 ? "ready" : record.status;
        console.log(`${record.caseId}: ${status} (replay ${record.replay})`);
        for (const reason of command === "promote" ? blocking : record.reasons)
          console.log(`  ${reason.code}: ${reason.detail}`);
      }
      return exitCode;
    }
    default:
      console.error("usage: cases.ts seal <id>...|all | status | promote <id>...");
      return 2;
  }
});

process.exitCode = await Effect.runPromise(program.pipe(Effect.provide(services)));
