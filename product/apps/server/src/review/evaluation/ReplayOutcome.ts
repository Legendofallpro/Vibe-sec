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
      message: Schema.optionalKey(Schema.String),
      assertionResults: Schema.Array(Schema.Struct({ status: Schema.String })),
    }),
  ),
});
const decodeReport = Schema.decodeUnknownOption(VitestReport);
const DETAIL_LIMIT = 2000;

export interface ClassifiedRun {
  readonly outcome: Exclude<ScenarioOutcome, "timeout">;
  readonly totalTests: number;
  readonly failedTests: number;
  /** For a setup failure, the load error Vitest reported or why no report exists; else null. */
  readonly detail: string | null;
}

/**
 * Classifies one container Vitest run. A missing or unreadable report, a run that collected no
 * tests, or a test file that failed before running any assertion is a setup failure, never a
 * test result; only a complete report decides passed or failed.
 */
export const classifyVitestRun = (exitCode: number | null, rawReport: unknown): ClassifiedRun => {
  const decoded = decodeReport(rawReport);
  if (decoded._tag === "None")
    return { outcome: "setup_failed", totalTests: 0, failedTests: 0, detail: "no Vitest report" };
  const report = decoded.value;
  const counts = { totalTests: report.numTotalTests, failedTests: report.numFailedTests };
  const unloaded = report.testResults.filter(
    (file) => file.status !== "passed" && file.assertionResults.length === 0,
  );
  if (report.numTotalTests === 0 || unloaded.length > 0) {
    const messages = unloaded.map((file) => file.message ?? "").filter((text) => text.length > 0);
    const detail = messages.length > 0 ? messages.join("\n") : "Vitest collected no tests";
    return { outcome: "setup_failed", ...counts, detail: detail.slice(0, DETAIL_LIMIT) };
  }
  if (report.numFailedTests > 0) return { outcome: "failed", ...counts, detail: null };
  return report.success && exitCode === 0
    ? { outcome: "passed", ...counts, detail: null }
    : { outcome: "setup_failed", ...counts, detail: `Vitest exited with ${exitCode}` };
};
