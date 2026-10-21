/**
 * Real Semgrep container. Skipped unless you opt in:
 *   DIAGNOSTICS_LIVE=1 pnpm exec vp test run apps/server/src/review/diagnostics/DiagnosticService.live.test.ts
 * Uses the image already recorded in diagnostics.lock.json. It does not pull.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeURL from "node:url";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as FileSystem from "effect/FileSystem";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import { readDiagnosticLock } from "./DiagnosticLock.ts";

const root = NodeURL.fileURLToPath(new URL("../worker/images/diagnostics/", import.meta.url));
const lockPath = NodeURL.fileURLToPath(
  new URL("../worker/images/diagnostics.lock.json", import.meta.url),
);
const Report = Schema.Struct({
  results: Schema.Array(Schema.Struct({ path: Schema.String, check_id: Schema.String })),
  errors: Schema.Array(Schema.Unknown),
});
const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(Report));

describe.skipIf(process.env.DIAGNOSTICS_LIVE !== "1")("live semgrep fixtures", () => {
  it.effect("positive fixtures match and negative fixtures stay quiet", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const semgrep = readDiagnosticLock(yield* fs.readFileString(lockPath))["semgrep-ce"];
      /** Digest form plus `--pull never` so a missing image fails instead of downloading. */
      const image = `semgrep/semgrep@${semgrep.imageDigest}`;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const stdout = yield* spawner.string(
        ChildProcess.make(
          "docker",
          [
            "run",
            "--pull",
            "never",
            "--rm",
            "--network",
            "none",
            "-v",
            `${root}rules:/rules:ro`,
            "-v",
            `${root}fixtures:/src:ro`,
            "--entrypoint",
            "semgrep",
            image,
            "--disable-version-check",
            "--metrics=off",
            "--quiet",
            "--json",
            "--config",
            "/rules",
            "/src",
          ],
          { stdin: "ignore" },
        ),
      );
      const report = yield* decodeReport(stdout);
      expect(report.errors).toEqual([]);
      const matched = new Set(report.results.map((result) => result.path));
      for (const name of [
        "node-child-process-shell",
        "node-eval",
        "node-tls-reject-unauthorized",
        "node-timing-unsafe-compare",
        "node-child-process-exec-template",
      ]) {
        expect([...matched].some((path) => path.endsWith(`/${name}/positive.js`))).toBe(true);
        expect([...matched].some((path) => path.endsWith(`/${name}/negative.js`))).toBe(false);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
