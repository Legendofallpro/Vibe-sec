import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Result from "./VitestResult.ts";

// Literal reporter fixtures keep expectations independent of the decoder.
const reporter = (assertions: unknown[], message = "") => ({
  numTotalTests: assertions.length,
  numPassedTests: assertions.filter((item) => (item as { status: string }).status === "passed")
    .length,
  numFailedTests: assertions.filter((item) => (item as { status: string }).status === "failed")
    .length,
  numPendingTests: assertions.filter((item) => (item as { status: string }).status === "skipped")
    .length,
  numTodoTests: 0,
  testResults: [
    {
      name: "/job/check.test.ts",
      status: message ? "failed" : "passed",
      message,
      assertionResults: assertions,
    },
  ],
  managedSetupErrors: [],
});
const assertion = (status: string, failures: string[] = []) => ({
  fullName: "boundary detects defect",
  title: "detects defect",
  ancestorTitles: ["boundary"],
  status,
  failureMessages: failures,
  duration: 3,
});

describe("VitestResult", () => {
  it("counts_executed_test_cases_without_claiming_expect_call_counts", () => {
    const result = Result.decode(
      reporter([
        assertion("passed"),
        assertion("failed", ["expected 2 to be 1"]),
        assertion("skipped"),
      ]),
    );
    expect(result).toEqual({ executed: 2, passed: 1, failed: 1, setupErrors: [] });
    expect(
      Result.decodeDetails(reporter([assertion("failed", ["expected 2 to be 1"])])),
    ).toMatchObject({
      tests: [
        {
          name: "boundary detects defect",
          status: "failed",
          failureMessages: ["expected 2 to be 1"],
          durationMs: 3,
        },
      ],
      emptySelection: false,
    });
  });
  it("import_error_is_setup_failure", () => {
    expect(Result.decode(reporter([], "Cannot find module './missing.js'"))).toEqual({
      executed: 0,
      passed: 0,
      failed: 0,
      setupErrors: ["Cannot find module './missing.js'"],
    });
  });
  it("empty_selection_is_inconclusive", () => {
    expect(Result.decodeDetails({ ...reporter([]), testResults: [] })).toMatchObject({
      executed: 0,
      emptySelection: true,
      setupErrors: [],
    });
  });
  it("runtime_error_after_passed_case_still_preserves_setup_failure", () => {
    expect(
      Result.decode({
        ...reporter([assertion("passed")]),
        managedSetupErrors: ["Unhandled rejection"],
      }),
    ).toEqual({ executed: 1, passed: 1, failed: 0, setupErrors: ["Unhandled rejection"] });
  });
  it("inconsistent_or_malformed_report_is_not_assertion_evidence", () => {
    for (const raw of [
      null,
      { ...reporter([assertion("passed")]), numPassedTests: 9 },
      reporter([assertion("invented")]),
    ]) {
      expect(() => Result.decode(raw)).toThrow();
    }
  });
  it("closed_result_artifact_rejects_excess_fields_and_false_totals", () => {
    expect(() => Result.decodeArtifact({ fabricated: true })).toThrow();
    expect(
      Schema.toJsonSchemaDocument(Result.ExecutionResultArtifact, { onExcessProperty: "error" })
        .schema,
    ).toMatchObject({ additionalProperties: false });
  });
});
