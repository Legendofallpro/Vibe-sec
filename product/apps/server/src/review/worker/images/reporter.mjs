import * as NodeFS from "node:fs";
import { JsonReporter } from "vitest/reporters";
import { getTests, getSuites } from "@vitest/runner/utils";

export default class ManagedJsonReporter extends JsonReporter {
  // This is JsonReporter 4.0.18's supported final serialization hook. Keeping
  // its report in memory avoids a witness-writable intermediate pathname.
  writeReport(text) {
    this.finalReport = JSON.parse(text);
  }

  onUserConsoleLog(log) {
    // JSON-only reporting must still preserve bounded stdout and stderr observations.
    const stream = log.type === "stderr" ? process.stderr : process.stdout;
    stream.write(log.content);
  }

  async onTestRunEnd(testModules, unhandledErrors) {
    await super.onTestRunEnd(testModules);
    const report = this.finalReport;
    if (!report) throw new Error("The trusted JSON reporter did not finish serialization.");
    // The standard JSON reporter omits errors that are not attached to a test module.
    const files = testModules.map((module) => module.task);
    const setupErrors = [];
    const runtimeErrors = unhandledErrors.map(
      (error) => "Unhandled runtime error: " + String(error.stack ?? error.message),
    );
    for (const suite of getSuites(files)) {
      for (const error of suite.result?.errors ?? [])
        setupErrors.push(
          "Suite setup or collection error: " + String(error.stack ?? error.message),
        );
    }
    for (const test of getTests(files)) {
      // Vitest 4.0.18 leaves a throwing hook in "run" state; only successful hooks become "pass".
      // At run completion this unfinished hook state supplies provenance without guessing error text.
      const hookFailed = Object.values(test.result?.hooks ?? {}).some(
        (state) => state === "run" || state === "fail",
      );
      for (const error of test.result?.errors ?? []) {
        // A runtime exception or failed hook is not a witnessed expectation failure.
        if (hookFailed)
          setupErrors.push("Test hook failed: " + String(error.stack ?? error.message));
        else if (error.name !== "AssertionError")
          runtimeErrors.push("Test runtime exception: " + String(error.stack ?? error.message));
      }
    }
    report.managedSetupErrors = [...new Set(setupErrors)];
    report.managedRuntimeErrors = [...new Set(runtimeErrors)];
    report.managedReporterComplete = { version: 1, vitestVersion: "4.0.18", completed: true };
    const bytes = Buffer.from(JSON.stringify(report));
    // FD 3 is granted only to this image-owned coordinator by the outer runner.
    // No reporter path or source-provided argument selects this capability.
    let written = 0;
    while (written < bytes.length)
      written += NodeFS.writeSync(3, bytes, written, bytes.length - written);
  }
}
