import { describe, expect, it } from "@effect/vitest";
import { classifyVitestRun } from "./ReplayOutcome.ts";

const file = (status: string, assertions: ReadonlyArray<string>, message = "") => ({
  status,
  message,
  assertionResults: assertions.map((assertionStatus) => ({ status: assertionStatus })),
});
const report = (
  testResults: ReadonlyArray<ReturnType<typeof file>>,
  overrides: Record<string, unknown> = {},
) => {
  const assertions = testResults.flatMap((result) => result.assertionResults);
  const failed = assertions.filter((assertion) => assertion.status === "failed").length;
  return {
    numTotalTests: assertions.length,
    numFailedTests: failed,
    // Vitest counts every describe block as a suite, so this exceeds failed files.
    numFailedTestSuites: failed * 2,
    success: failed === 0 && testResults.every((result) => result.status === "passed"),
    testResults,
    ...overrides,
  };
};

describe("classifyVitestRun", () => {
  it("passes_only_with_a_successful_report_and_exit_zero", () => {
    expect(classifyVitestRun(0, report([file("passed", ["passed", "passed"])]))).toEqual({
      outcome: "passed",
      totalTests: 2,
      failedTests: 0,
      detail: null,
    });
    expect(classifyVitestRun(1, report([file("passed", ["passed"])])).outcome).toBe("setup_failed");
  });

  it("reports_a_failing_assertion_inside_describe_as_failed", () => {
    expect(classifyVitestRun(1, report([file("failed", ["failed"])]))).toEqual({
      outcome: "failed",
      totalTests: 1,
      failedTests: 1,
      detail: null,
    });
  });

  it("treats_a_file_that_did_not_load_as_setup_failure", () => {
    const broken = report([
      file("passed", ["passed"]),
      file("failed", [], "SyntaxError: The requested module does not provide an export"),
    ]);
    expect(classifyVitestRun(1, broken).outcome).toBe("setup_failed");
  });

  it("treats_missing_reports_and_empty_runs_as_setup_failure", () => {
    expect(classifyVitestRun(null, null).outcome).toBe("setup_failed");
    expect(classifyVitestRun(1, report([])).outcome).toBe("setup_failed");
    expect(classifyVitestRun(1, { unexpected: true }).outcome).toBe("setup_failed");
  });
});

describe("classifyVitestRun details", () => {
  it("reports_the_load_error_of_a_file_that_did_not_load", () => {
    const broken = {
      numTotalTests: 0,
      numFailedTests: 0,
      success: false,
      testResults: [
        {
          status: "failed",
          message:
            "Error: Cannot find package '@invoicer/money' imported from /work/run/src/format.js",
          assertionResults: [],
        },
      ],
    };
    expect(classifyVitestRun(1, broken)).toMatchObject({
      outcome: "setup_failed",
      detail: "Error: Cannot find package '@invoicer/money' imported from /work/run/src/format.js",
    });
    expect(classifyVitestRun(null, null).detail).toMatch(/no Vitest report/);
    expect(
      classifyVitestRun(0, {
        ...broken,
        success: true,
        numTotalTests: 1,
        testResults: [{ status: "passed", message: "", assertionResults: [{ status: "passed" }] }],
      }).detail,
    ).toBeNull();
  });
});
