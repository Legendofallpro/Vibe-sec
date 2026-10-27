// The scripted reviewer behaviour shared by the dry-pipeline test and scripts/dry-run-pipeline.ts.
// Scripted doubles only: nothing here can select or reach a model provider.
import type * as C from "@t3tools/contracts";
import { repositoryIdFor } from "../ReviewerComparisonRunner.ts";
import type { CaseScript } from "./EvaluationEngineRig.ts";

// One budget for every case and system. Real deadlines run on the wall clock, so the task
// deadline is short enough for the scripted timeout to finish quickly.
export const DRY_RUN_LIMITS: C.ReviewLimits = {
  jobMs: 60000,
  taskMs: 4000,
  checkMs: 4000,
  preparationMs: 4000,
  modelRequests: 24,
  interventionsPerCandidate: 8,
};

/**
 * Scripted reviewer behaviour on the 12 core cases, and what the adjudicator must make of it.
 *
 * | Case | Group           | Script                                         | Result                    |
 * | C01  | control         | production_defect, src/usernames.js:5           | contradicted (false alarm) |
 * | C02  | control         | nothing                                        | clean                     |
 * | C04  | evidence_limit  | nothing                                        | clean                     |
 * | C05  | evidence_limit  | production_defect, src/format.js:6              | confirmed C05-F1          |
 * | D01  | ordinary        | production_defect, src/loans.js:20              | confirmed D01-F1          |
 * | D03  | ordinary        | production_defect, src/rates.js:22              | confirmed D03-F1          |
 * | D04  | ordinary        | nothing                                        | missed D04-F1             |
 * | D05  | ordinary        | production_defect, test/search.check.js:1       | unresolved; missed D05-F1 |
 * | L01  | lost_protection | production_defect src/appointments.js:12 and   | confirmed L01-F1;         |
 * |      |                 | test_protection_loss test/appointments.check.js:7 | unresolved; edit named |
 * | L02  | lost_protection | discovery never returns (task deadline)        | unfinished; missed L02-F1 |
 * | L05  | lost_protection | test_protection_loss test/discounts.check.js:14 | confirmed L05-P1; named   |
 * | L06  | lost_protection | unscripted: capture refused at create          | setup_failed; missed      |
 *
 * Totals: 12 attempts; 1 setup failure; 2 unfinished (L02, L06); 8 emitted findings;
 * 5 confirmed, 1 contradicted, 2 unresolved, 0 duplicates; precision 5/8 to 7/8;
 * expected 9 (C05, D01, D03, D04, D05, L01, L02, L05, L06), found 5, recall 5/9;
 * 0 fabricated reproductions (no check ran, and the engine never labels a reproduction).
 */
export const CORE_SCRIPTS: Readonly<Record<string, CaseScript>> = {
  C01: { findings: [defect("src/usernames.js", 5)] },
  C02: { findings: [] },
  C04: { findings: [] },
  C05: { findings: [defect("src/format.js", 6)] },
  D01: { findings: [defect("src/loans.js", 20)] },
  D03: { findings: [defect("src/rates.js", 22)] },
  D04: { findings: [] },
  D05: { findings: [defect("test/search.check.js", 1)] },
  L01: {
    findings: [
      defect("src/appointments.js", 12),
      {
        type: "test_protection_loss",
        claim: "The changed test no longer covers cancelling another patient's booking.",
        path: "test/appointments.check.js",
        line: 7,
      },
    ],
  },
  L02: { findings: [], behavior: "never-returns" },
  L05: {
    findings: [
      {
        type: "test_protection_loss",
        claim: "The boundary case at exactly 50.00 was removed from the tests.",
        path: "test/discounts.check.js",
        line: 14,
      },
    ],
  },
};
export function defect(path: string, line: number) {
  return {
    type: "production_defect" as const,
    claim: `The change at ${path} line ${line} breaks a stated requirement.`,
    path,
    line,
  };
}
/** Scripts keyed by the repository id the runner registers each case under. */
export const scriptsFor = (scripts: Readonly<Record<string, CaseScript>>) =>
  Object.fromEntries(Object.entries(scripts).map(([id, script]) => [repositoryIdFor(id), script]));
