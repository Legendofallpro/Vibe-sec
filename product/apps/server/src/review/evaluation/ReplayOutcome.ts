import * as Schema from "effect/Schema";
import type { ScenarioOutcome } from "./EvaluationRecords.ts";

// The subset of Vitest's JSON reporter output that replay classification relies on.
const VitestReport = Schema.Struct({
  numTotalTests: Schema.Number,
  numFailedTests: Schema.Number,
  success: Schema.Boolean,
  testResults: Schema.Array(
    Schema.Struct({
      status: Schema.String,
      assertionResults: Schema.Array(Schema.Struct({ status: Schema.String })),
    }),
  ),
});
const decodeReport = Schema.decodeUnknownOption(VitestReport);

/**
 * Classifies one container Vitest run. A missing or unreadable report, a run that collected no
 * tests, or a test file that failed before running any assertion is a setup failure, never a
 * test result; only a complete report decides passed or failed.
 */
export const classifyVitestRun = (
  exitCode: number | null,
  rawReport: unknown,
): { outcome: Exclude<ScenarioOutcome, "timeout">; totalTests: number; failedTests: number } => {
  const decoded = decodeReport(rawReport);
  if (decoded._tag === "None") return { outcome: "setup_failed", totalTests: 0, failedTests: 0 };
  const report = decoded.value;
  const counts = { totalTests: report.numTotalTests, failedTests: report.numFailedTests };
  const fileDidNotLoad = report.testResults.some(
    (file) => file.status !== "passed" && file.assertionResults.length === 0,
  );
  if (report.numTotalTests === 0 || fileDidNotLoad) return { outcome: "setup_failed", ...counts };
  if (report.numFailedTests > 0) return { outcome: "failed", ...counts };
  return {
    outcome: report.success && exitCode === 0 ? "passed" : "setup_failed",
    ...counts,
  };
};
