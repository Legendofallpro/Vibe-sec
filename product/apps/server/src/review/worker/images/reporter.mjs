import * as NodeFSP from "node:fs/promises";
import { JsonReporter } from "vitest/reporters";
import { getTests, getSuites } from "@vitest/runner/utils";

export default class ManagedJsonReporter extends JsonReporter {
  onUserConsoleLog(log) {
    // JSON-only reporting must still preserve bounded stdout and stderr observations.
    const stream = log.type === "stderr" ? process.stderr : process.stdout;
    stream.write(log.content);
  }

  async onTestRunEnd(testModules, unhandledErrors) {
    await super.onTestRunEnd(testModules);
    const report = JSON.parse(await NodeFSP.readFile("/output/vitest.json", "utf8"));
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
    await NodeFSP.writeFile("/output/vitest.json", JSON.stringify(report));
  }
}
