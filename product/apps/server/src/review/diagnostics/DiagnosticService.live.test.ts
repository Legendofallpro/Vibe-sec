/**
 * Real Semgrep container. Skipped unless you opt in:
 *   DIAGNOSTICS_LIVE=1 pnpm exec vp test run apps/server/src/review/diagnostics/DiagnosticService.live.test.ts
 * Uses the image already recorded in diagnostics.lock.json. It does not pull.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeURL from "node:url";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Schema, Stream } from "effect";
import * as FileSystem from "effect/FileSystem";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import * as Guard from "../input/CredentialGuard.ts";
import * as Preparation from "../input/SecretPreparation.ts";
import * as PreparationRig from "../testkit/PreparationRig.ts";
import * as Advisory from "./AdvisoryStore.ts";
import { readDiagnosticLock } from "./DiagnosticLock.ts";
import { diagnoseReview } from "./DiagnosticRuntime.ts";
import * as Diagnostics from "./DiagnosticService.ts";

const root = NodeURL.fileURLToPath(new URL("../worker/images/diagnostics/", import.meta.url));
const lockPath = NodeURL.fileURLToPath(
  new URL("../worker/images/diagnostics.lock.json", import.meta.url),
);
const Report = Schema.Struct({
  results: Schema.Array(Schema.Struct({ path: Schema.String, check_id: Schema.String })),
  errors: Schema.Array(Schema.Unknown),
});
const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(Report));
const openSignal = new AbortController().signal;
const textOf = (value: unknown): string => JSON.stringify(value);
const rejectCandidate = (value: unknown) => {
  Schema.decodeUnknownSync(C.Candidate)(value);
};
const gitleaksReport = (match: string, secret: string) =>
  JSON.stringify([{ RuleID: "fixture-rule", Match: match, Secret: secret }]);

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
            "--read-only",
            "--tmpfs",
            "/tmp",
            "-e",
            "HOME=/tmp",
            "--cap-drop",
            "ALL",
            "--mount",
            `type=bind,source=${root}rules,target=/rules,readonly`,
            "--mount",
            `type=bind,source=${root}fixtures,target=/snapshot,readonly`,
            "--entrypoint",
            "semgrep",
            image,
            "--disable-version-check",
            "--metrics=off",
            "--quiet",
            "--json",
            "--config",
            "/rules",
            "/snapshot",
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

  it.effect("real semgrep output is sealed before storage and stays a lead", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "vibe-sec-live-seal-" });
      const canary = "vibe-sec-canary-9f3a";
      const source = `${canary}\neval(1);\n`;
      yield* fs.writeFileString(`${directory}/app.ts`, "eval(1);\n");
      yield* fs.writeFileString(`${directory}/${canary}.js`, "eval(1);\n");
      const lock = readDiagnosticLock(yield* fs.readFileString(lockPath));
      const image = `semgrep/semgrep@${lock["semgrep-ce"].imageDigest}`;
      const rules = `${root}rules`;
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
            "--read-only",
            "--tmpfs",
            "/tmp",
            "-e",
            "HOME=/tmp",
            "--cap-drop",
            "ALL",
            "--mount",
            `type=bind,source=${rules},target=/rules,readonly`,
            "--mount",
            `type=bind,source=${directory},target=/snapshot,readonly`,
            "--entrypoint",
            "semgrep",
            image,
            "--disable-version-check",
            "--metrics=off",
            "--quiet",
            "--json",
            "--config",
            "/rules",
            "/snapshot",
          ],
          { stdin: "ignore" },
        ),
      );
      expect(stdout).toContain(canary);
      const advisories = Advisory.AdvisoryCache.of({
        read: () => Effect.succeed({ digest: null, refreshedAt: null }),
        commit: () => Effect.die("scans do not refresh advisories"),
      });
      const containers = Diagnostics.DiagnosticContainers.of({
        run: (request) =>
          Effect.succeed({
            tool: request.tool,
            exitCode: 0,
            termination: "exited" as const,
            stdout: request.tool === "semgrep-ce" ? stdout : "",
            stderr: "",
            truncated: false,
            toolVersion: request.toolVersion,
            imageDigest: request.imageDigest,
          }),
      });
      const rig = PreparationRig.directFixture({
        sourceText: source,
        scannerIO: {
          acquire: (invocation) =>
            Effect.succeed({
              writeInput: () => Effect.void,
              closeInput: () => Effect.void,
              stdout: Stream.make(
                Buffer.from(
                  Buffer.from(invocation.input).toString("utf8").includes(canary)
                    ? gitleaksReport(source, canary)
                    : "[]",
                ),
              ),
              stderr: Stream.empty,
              terminate: () => Effect.void,
              kill: () => Effect.void,
              closed: Effect.succeed({
                exitCode: Buffer.from(invocation.input).toString("utf8").includes(canary) ? 10 : 0,
              }),
            }),
        },
      });
      yield* rig.use(({ job, session, store, task }) =>
        Effect.gen(function* () {
          const material = yield* Preparation.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            source,
          );
          expect(
            (yield* session.prepare(
              material,
              {
                taskId: task.id,
                taskDeadline: 20_000,
                jobDeadline: 40_000,
                preparationDeadline: 10_000,
              },
              openSignal,
              { retainUntil: () => Effect.void },
            )).state,
          ).toBe("prepared");
          const diagnosed = yield* diagnoseReview({
            job,
            session,
            signal: openSignal,
            store,
            containers,
            advisories,
          });
          const semgrep = diagnosed.observations.find((item) => item.request.tool === "semgrep-ce");
          expect(semgrep?.alerts.length).toBeGreaterThan(0);
          expect(semgrep?.alerts.every((alert) => alert.path === "app.ts")).toBe(true);
          expect(semgrep?.outcome).toBe("partial");
          expect(semgrep?.alerts.every((alert) => alert.tool === "semgrep-ce")).toBe(true);
          const leads = Diagnostics.leadsForInvestigation(semgrep!);
          expect(leads.every((lead) => lead.kind === "scanner-lead")).toBe(true);
          expect(() => rejectCandidate(leads[0])).toThrow();
          const raw = yield* store.getArtifact(semgrep!.artifactIds[0]!);
          const visible = textOf({ raw, leads });
          for (const spelling of Guard.credentialSpellings(canary))
            expect(visible).not.toContain(spelling);
          const events = yield* store.events(job.id);
          expect(events.some((event) => event.type === "diagnostic.leads")).toBe(true);
          expect(yield* store.listCandidates(job.id)).toEqual([]);
        }),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
