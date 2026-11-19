import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as D from "../../../../../packages/contracts/src/review/diagnostics.ts";
import { Effect, Layer, Schema, Stream } from "effect";
import * as Guard from "../input/CredentialGuard.ts";
import * as Preparation from "../input/SecretPreparation.ts";
import * as PreparationRig from "../testkit/PreparationRig.ts";
import * as Osv from "./OsvAdapter.ts";
import { sealKnownSpellings } from "./SecretMask.ts";
import * as Service from "./DiagnosticService.ts";

const digest = (value: string) => value.repeat(64).slice(0, 64);
const imageDigest = `sha256:${digest("b")}`;
const configurationDigest = digest("c");
const advisoryDigest = digest("d");
const canary = "vibe-sec-canary-9f3a";
const decodePin = Schema.decodeSync(D.DiagnosticPin);
const limits = Schema.decodeSync(C.ReviewLimits)({
  jobMs: 90_000,
  taskMs: 60_000,
  checkMs: 15_000,
  preparationMs: 10_000,
  modelRequests: 6,
  interventionsPerCandidate: 8,
});
const snapshotId = Schema.decodeSync(C.SnapshotId)("snapshot-1");
const decodeRequest = Schema.decodeSync(D.DiagnosticRequest);

const semgrepReport = (
  results: ReadonlyArray<unknown>,
  errors: ReadonlyArray<unknown> = [],
  version = "1.181.0",
) => JSON.stringify({ version, results, errors, paths: { scanned: [], skipped: [] } });
const semgrepWithScanned = (results: ReadonlyArray<unknown>, scanned: readonly string[]) =>
  JSON.stringify({ version: "1.181.0", results, errors: [], paths: { scanned, skipped: [] } });
const finding = (path: string, line: number, lines: string, message = "matched") => ({
  check_id: "vibe-sec.node-eval",
  path,
  start: { line, col: 1 },
  end: { line, col: 8 },
  extra: { message, severity: "ERROR", lines },
});
const osvReport = (
  vulnerabilities: ReadonlyArray<unknown>,
  summary = "Prototype pollution in left-pad",
) =>
  JSON.stringify({
    results: [
      {
        source: { path: "/snapshot/package-lock.json", type: "lockfile" },
        packages:
          vulnerabilities.length === 0
            ? []
            : [
                {
                  package: { name: "left-pad", version: "1.0.0", ecosystem: "npm" },
                  vulnerabilities: vulnerabilities.map((id) => ({
                    id,
                    summary,
                    database_specific: { severity: "HIGH" },
                  })),
                },
              ],
      },
    ],
  });

const harness = (input: {
  readonly files: ReadonlyArray<string>;
  readonly secrets?: ReadonlyArray<string>;
  readonly pin?: D.DiagnosticPin | null;
  readonly cachedAdvisory?: string | null;
  readonly configurationDigest?: string;
  readonly snapshotId?: C.SnapshotId;
  readonly whenReadingSecrets?: () => void;
  readonly onRun?: () => void;
  readonly script: Service.ContainerResult;
}) => {
  const calls: Service.ContainerRequest[] = [];
  const stored = new Map<string, C.JsonObject>();
  const pin =
    input.pin === undefined
      ? decodePin({
          tool: input.script.tool,
          imageDigest,
          toolVersion: input.script.tool === "semgrep-ce" ? "1.181.0" : "2.7.0",
          ruleSetDigest: input.script.tool === "semgrep-ce" ? digest("e") : null,
          configurationDigest: input.configurationDigest ?? configurationDigest,
          license: input.script.tool === "semgrep-ce" ? "LGPL-2.1-only" : "Apache-2.0",
          noticePaths: ["worker/images/diagnostics/NOTICE"],
          dataSource: input.script.tool === "osv-scanner" ? "https://osv.dev" : null,
        })
      : input.pin;
  const layer = Service.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Service.DiagnosticContainers, {
          run: (request) =>
            Effect.sync(() => {
              input.onRun?.();
              calls.push(request);
              return input.script;
            }),
        }),
        Layer.succeed(Service.SnapshotFiles, {
          list: () => Effect.succeed(input.files.map((path) => ({ path }))),
        }),
        Layer.succeed(Service.DiagnosticOutputSeal, {
          seal: (_snapshotId, text, admit) =>
            Effect.flatMap(
              Effect.sync(() => {
                input.whenReadingSecrets?.();
                return sealKnownSpellings(input.secrets ?? [], text);
              }),
              admit,
            ),
        }),
        Layer.succeed(Service.DiagnosticPins, {
          get: (tool) => Effect.succeed(pin && pin.tool === tool ? pin : null),
        }),
        Layer.succeed(Service.AdvisoryCache, {
          read: () =>
            Effect.succeed({
              digest: input.cachedAdvisory === undefined ? advisoryDigest : input.cachedAdvisory,
              refreshedAt:
                input.cachedAdvisory === undefined || input.cachedAdvisory
                  ? "2026-10-20T00:00:00.000Z"
                  : null,
            }),
          commit: () => Effect.die("scans do not refresh advisories"),
        }),
        Layer.succeed(Service.DiagnosticArtifacts, {
          put: (artifact) =>
            decodeStoredArtifact(artifact.id).pipe(
              Effect.mapError(
                () =>
                  new C.ReviewError({
                    code: "DIAGNOSTIC_ARTIFACT",
                    message: "The diagnostic artifact id is not valid.",
                    field: null,
                    retry: "none",
                  }),
              ),
              Effect.tap(() => Effect.sync(() => stored.set(artifact.id, artifact.content))),
            ),
          read: (id) => Effect.sync(() => stored.get(id) ?? null),
        }),
      ),
    ),
  );
  const run = (tool: D.DiagnosticTool, advisory: string | null, signal = openSignal) =>
    Effect.gen(function* () {
      const diagnostics = yield* Service.DiagnosticService;
      return yield* diagnostics.run(
        decodeRequest({
          snapshotId: input.snapshotId ?? snapshotId,
          tool,
          configurationDigest: input.configurationDigest ?? configurationDigest,
          advisoryDigest: advisory,
        }),
        limits,
        signal,
      );
    }).pipe(Effect.provide(layer));
  return { calls, stored, run };
};

const script = (
  tool: D.DiagnosticTool,
  stdout: string,
  exitCode: number | null,
  termination: Service.ContainerResult["termination"] = "exited",
  extra: Partial<Service.ContainerResult> = {},
): Service.ContainerResult => ({
  tool,
  exitCode,
  termination,
  stdout,
  stderr: "",
  truncated: false,
  toolVersion: tool === "semgrep-ce" ? "1.181.0" : "2.7.0",
  imageDigest,
  ...extra,
});

const storedText = (stored: ReadonlyMap<string, C.JsonObject>) =>
  JSON.stringify([...stored.values()]);
const textOf = (value: unknown): string => {
  const parts: string[] = [];
  const visit = (item: unknown): void => {
    if (typeof item === "string") parts.push(item);
    else if (Array.isArray(item)) for (const entry of item) visit(entry);
    else if (item !== null && typeof item === "object") {
      for (const [key, entry] of Object.entries(item)) {
        parts.push(`"${key}"`);
        visit(entry);
      }
    }
  };
  visit(value);
  return parts.join("\n");
};
const gitleaksFixture = (match: string, secret: string) =>
  JSON.stringify([{ RuleID: "fixture-rule", Match: match, Secret: secret }]);
const osvAtVersion = (version: string) =>
  JSON.stringify({
    results: [
      {
        source: { path: "package-lock.json", type: "lockfile" },
        packages: [
          {
            package: { name: "left-pad", version, ecosystem: "npm" },
            vulnerabilities: [
              {
                id: "GHSA-test-1",
                summary: "first summary",
                database_specific: { severity: "HIGH" },
              },
            ],
          },
        ],
      },
    ],
  });
const shapelessSemgrep = JSON.stringify({ version: "1.181.0" });
const partialOsv = JSON.stringify({
  results: [
    {
      source: { path: "/snapshot/package-lock.json", type: "lockfile" },
      packages: [
        {
          package: { name: "left-pad", version: "1.0.0", ecosystem: "npm" },
          vulnerabilities: [
            { id: "GHSA-test-1", summary: "real", database_specific: { severity: "HIGH" } },
            "not-a-vulnerability",
          ],
        },
        { package: "bad" },
      ],
    },
  ],
});
const snapshotTwo = Schema.decodeSync(C.SnapshotId)("snapshot-2");
const decodeStoredArtifact = Schema.decodeUnknownEffect(C.ArtifactId);
const decodeCandidateUnknown = Schema.decodeUnknownSync(C.Candidate);
const decodeLeadUnknown = Schema.decodeUnknownSync(D.DiagnosticLead);
const rejectCandidate = (value: unknown) => {
  decodeCandidateUnknown(value);
};
const acceptLead = (value: unknown) => decodeLeadUnknown(value);
/** Stays open. A test that cancels a scan builds its own controller. */
const openSignal = new AbortController().signal;

it.effect("positive_negative_and_partial_reports_remain_distinct", () =>
  Effect.gen(function* () {
    expect(Osv.OSV_EXIT).toEqual({
      clean: 0,
      vulnerabilities: 1,
      generalError: 127,
      noPackages: 128,
      apiFailed: 129,
      invalidConfig: 130,
    });
    expect(Osv.osvArgv(["package-lock.json"])).toEqual([
      "/osv-scanner",
      "scan",
      "source",
      "--offline",
      "--offline-vulnerabilities",
      "--format",
      "json",
      "--lockfile",
      "/snapshot/package-lock.json",
    ]);
    const positive = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, "eval(input)")]), 0),
    });
    const found = yield* positive.run("semgrep-ce", null);
    expect(found.outcome).toBe("completed");
    expect(found.alerts).toHaveLength(1);
    expect(found.toolVersion).toBe("1.181.0");
    expect(found.imageDigest).toBe(imageDigest);
    expect(found.errors).toEqual([]);
    expect(positive.calls[0]?.network).toBe("none");
    expect(positive.calls[0]?.argv).toContain("--json");
    expect(positive.calls[0]?.argv).toContain("--x-ignore-semgrepignore-files");
    expect(positive.calls[0]?.argv).not.toContain("--error");
    expect(positive.calls[0]?.argv.join(" ")).toContain("/rules");

    const negative = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([]), 0),
    });
    const clean = yield* negative.run("semgrep-ce", null);
    expect(clean.outcome).toBe("completed");
    expect(clean.alerts).toEqual([]);

    const partial = harness({
      files: ["src/app.ts", "src/broken.ts"],
      script: script(
        "semgrep-ce",
        semgrepReport(
          [finding("src/app.ts", 4, "eval(input)")],
          [
            {
              code: 3,
              level: "warn",
              type: "Syntax error",
              path: "src/broken.ts",
              message: "skip",
            },
          ],
        ),
        0,
      ),
    });
    const incomplete = yield* partial.run("semgrep-ce", null);
    expect(incomplete.outcome).toBe("partial");
    expect(incomplete.alerts).toHaveLength(1);
    expect(incomplete.skippedPaths).toContain("src/broken.ts");

    const fatal = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", "not-json", 2),
    });
    expect((yield* fatal.run("semgrep-ce", null)).outcome).toBe("failed");
    const unexpected = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, "eval(input)")]), 1),
    });
    expect((yield* unexpected.run("semgrep-ce", null)).outcome).toBe("failed");

    const osvClean = harness({
      files: ["package-lock.json"],
      script: script("osv-scanner", osvReport([]), Osv.OSV_EXIT.clean),
    });
    const noAdvisories = yield* osvClean.run("osv-scanner", advisoryDigest);
    expect(noAdvisories.outcome).toBe("completed");
    expect(noAdvisories.alerts).toEqual([]);
    expect(osvClean.calls[0]?.argv).toContain("--offline");
    expect(osvClean.calls[0]?.argv).not.toContain("--download-offline-databases");
    expect(osvClean.calls[0]?.argv.join(" ")).not.toContain("package.json");

    const osvFound = harness({
      files: ["package-lock.json"],
      script: script("osv-scanner", osvReport(["GHSA-test-1"]), Osv.OSV_EXIT.vulnerabilities),
    });
    const vulnerable = yield* osvFound.run("osv-scanner", advisoryDigest);
    expect(vulnerable.outcome).toBe("completed");
    expect(vulnerable.alerts.map((alert) => alert.ruleId)).toEqual(["GHSA-test-1"]);
    expect(vulnerable.alerts[0]?.severity).toBe("high");
    expect(vulnerable.alerts[0]?.path).toBe("package-lock.json");
    expect(vulnerable.alerts[0]?.startLine).toBeNull();

    const noLockfile = harness({
      files: ["package.json", "src/app.ts"],
      script: script("osv-scanner", osvReport([]), Osv.OSV_EXIT.clean),
    });
    const missingLock = yield* noLockfile.run("osv-scanner", advisoryDigest);
    expect(missingLock.outcome).toBe("partial");
    expect(missingLock.alerts).toEqual([]);
    expect(missingLock.errors.join(" ")).toMatch(/no lockfile/i);
    expect(noLockfile.calls).toEqual([]);

    const noPackages = harness({
      files: ["pnpm-lock.yaml"],
      script: script("osv-scanner", osvReport([]), Osv.OSV_EXIT.noPackages),
    });
    const emptyPackages = yield* noPackages.run("osv-scanner", advisoryDigest);
    expect(emptyPackages.outcome).toBe("partial");
    expect(emptyPackages.alerts).toEqual([]);

    for (const code of [
      Osv.OSV_EXIT.generalError,
      Osv.OSV_EXIT.apiFailed,
      Osv.OSV_EXIT.invalidConfig,
      99,
    ]) {
      const failed = harness({
        files: ["yarn.lock"],
        script: script("osv-scanner", "not-json", code),
      });
      const result = yield* failed.run("osv-scanner", advisoryDigest);
      expect(result.outcome).toBe("failed");
      expect(result.alerts).toEqual([]);
    }

    const timedOut = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", "", null, "timeout"),
    });
    expect((yield* timedOut.run("semgrep-ce", null)).outcome).toBe("timeout");
    // Aborted before the scan. The asserting fiber stays alive, so this is not its signal.
    const aborted = new AbortController();
    aborted.abort();
    const cancelled = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([]), 0),
    });
    const stopped = yield* cancelled.run("semgrep-ce", null, aborted.signal);
    expect(stopped.outcome).toBe("cancelled");
    expect(cancelled.calls).toEqual([]);

    const unpinned = harness({
      files: ["src/app.ts"],
      pin: null,
      script: script("semgrep-ce", semgrepReport([]), 0),
    });
    const rejected = yield* unpinned.run("semgrep-ce", null);
    expect(rejected.outcome).toBe("failed");
    expect(rejected.errors.join(" ")).toMatch(/pin/i);
    expect(unpinned.calls).toEqual([]);
  }),
);

it.effect("files outside JavaScript and TypeScript stay an explicit scope limit", () =>
  Effect.gen(function* () {
    const binary = harness({
      files: ["app.ts", "blob.bin"],
      script: script("semgrep-ce", semgrepReport([finding("app.ts", 1, "eval(1)")]), 0),
    });
    const limited = yield* binary.run("semgrep-ce", null);
    expect(limited.alerts).toHaveLength(1);
    expect(limited.outcome).toBe("partial");
    expect(limited.errors.join(" ")).toMatch(/JavaScript and TypeScript only/);
    expect(limited.skippedPaths).not.toContain("blob.bin");

    const omitted = harness({
      files: ["app.ts", "other.ts"],
      script: script(
        "semgrep-ce",
        semgrepWithScanned([finding("app.ts", 1, "eval(1)")], ["/snapshot/app.ts"]),
        0,
      ),
    });
    const gap = yield* omitted.run("semgrep-ce", null);
    expect(gap.outcome).toBe("partial");
    expect(gap.skippedPaths).toContain("other.ts");
    expect(gap.errors.join(" ")).toMatch(/not in the Semgrep scan/);
  }),
);

it.effect("test files are scanned rather than reported as skipped coverage", () =>
  Effect.gen(function* () {
    const files = ["src/app.ts", "test/invoicing.test.mjs"];
    const scanned = harness({
      files,
      script: script(
        "semgrep-ce",
        semgrepWithScanned([], ["/snapshot/src/app.ts", "/snapshot/test/invoicing.test.mjs"]),
        0,
      ),
    });
    const report = yield* scanned.run("semgrep-ce", null);
    expect(scanned.calls[0]?.argv).toContain("--x-ignore-semgrepignore-files");
    expect(report.outcome).toBe("completed");
    expect(report.skippedPaths).toEqual([]);

    // A real skip stays visible: the fix removes the default test exclusion, not skip reporting.
    const skipped = harness({
      files,
      script: script(
        "semgrep-ce",
        semgrepReport([], [{ path: "test/invoicing.test.mjs", message: "skipped" }]),
        0,
      ),
    });
    const limited = yield* skipped.run("semgrep-ce", null);
    expect(limited.outcome).toBe("partial");
    expect(limited.skippedPaths).toContain("test/invoicing.test.mjs");
  }),
);

it.effect("scanner_path_must_map_to_snapshot", () =>
  Effect.gen(function* () {
    const run = harness({
      files: ["src/app.ts"],
      script: script(
        "semgrep-ce",
        semgrepReport([
          finding("src/app.ts", 2, "eval(input)"),
          finding("missing.ts", 3, "eval(other)"),
          finding("../../etc/passwd", 1, "eval(root)"),
          finding("/snapshot/src/app.ts", 8, "eval(mapped)"),
        ]),
        0,
      ),
    });
    const result = yield* run.run("semgrep-ce", null);
    expect(result.alerts.map((alert) => alert.path)).toEqual(["src/app.ts", "src/app.ts"]);
    expect(result.skippedPaths).toContain("missing.ts");
    expect(result.skippedPaths.join(" ")).not.toContain("..");
    expect(result.outcome).toBe("partial");
    expect(textOf(result)).not.toContain("/etc/passwd");
  }),
);

it.effect("raw_secret_is_sanitized_before_storage", () =>
  Effect.gen(function* () {
    const spellings = Guard.credentialSpellings(canary);
    const quoted = `const leak = "${canary}"; ${spellings[2]}`;
    const run = harness({
      files: ["src/app.ts"],
      secrets: [canary],
      script: script(
        "semgrep-ce",
        semgrepReport([finding("src/app.ts", 4, quoted, `quoted ${canary}`)]),
        0,
        "exited",
        { stderr: `warning ${canary}` },
      ),
    });
    const observation = yield* run.run("semgrep-ce", null);
    const stored = storedText(run.stored);
    const modelInput = Service.modelInputText(observation);
    const result = {
      storedOutputContainsCanary: stored.includes(canary),
      modelInputContainsCanary: modelInput.includes(canary),
    };
    expect(result.storedOutputContainsCanary).toBe(false);
    expect(result.modelInputContainsCanary).toBe(false);
    const visible = textOf({ observation, stored, modelInput });
    for (const spelling of spellings) expect(visible).not.toContain(spelling);
    expect(observation.outcome).toBe("completed");
    expect(observation.artifactIds.length).toBeGreaterThan(0);
  }),
);

it.effect("missing_database_is_not_clean", () =>
  Effect.gen(function* () {
    const missing = harness({
      files: ["package-lock.json"],
      cachedAdvisory: null,
      script: script("osv-scanner", osvReport([]), 0),
    });
    const absent = yield* missing.run("osv-scanner", advisoryDigest);
    expect(absent.outcome).toBe("failed");
    expect(absent.alerts).toEqual([]);
    expect(absent.errors.join(" ")).toMatch(/advisory database/i);
    expect(missing.calls).toEqual([]);

    const mismatched = harness({
      files: ["package-lock.json"],
      cachedAdvisory: digest("e"),
      script: script("osv-scanner", osvReport([]), 0),
    });
    const stale = yield* mismatched.run("osv-scanner", advisoryDigest);
    expect(stale.outcome).toBe("failed");
    expect(stale.alerts).toEqual([]);
    expect(stale.errors.join(" ")).toMatch(/advisory digest/i);
    expect(mismatched.calls).toEqual([]);
  }),
);

it.effect("fingerprint_survives_unrelated_line_shift", () =>
  Effect.gen(function* () {
    const firstLines = "if (token === supplied) {\n  return true;\n} // reviewer note";
    const shiftedLines = "if (token === supplied) {\n  return true;\n} // edited note";
    const changedLines = "if (token === supplied) {\n  return false;\n}";
    const first = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, firstLines)]), 0),
    });
    const second = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 40, shiftedLines)]), 0),
    });
    const third = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, changedLines)]), 0),
    });
    const earlier = yield* first.run("semgrep-ce", null);
    const later = yield* second.run("semgrep-ce", null);
    const edited = yield* third.run("semgrep-ce", null);
    expect(earlier.alerts[0]?.fingerprint).toBe(later.alerts[0]?.fingerprint);
    expect(edited.alerts[0]?.fingerprint).not.toBe(earlier.alerts[0]?.fingerprint);
    expect(earlier.alerts[0]?.startLine).toBe(4);
    expect(later.alerts[0]?.startLine).toBe(40);

    const summaryA = harness({
      files: ["package-lock.json"],
      script: script("osv-scanner", osvReport(["GHSA-test-1"], "first summary"), 1),
    });
    const summaryB = harness({
      files: ["package-lock.json"],
      script: script("osv-scanner", osvReport(["GHSA-test-1"], "shifted summary"), 1),
    });
    const versionB = harness({
      files: ["package-lock.json"],
      script: script("osv-scanner", osvAtVersion("1.0.1"), 1),
    });
    const samePackage = yield* summaryA.run("osv-scanner", advisoryDigest);
    const renamedSummary = yield* summaryB.run("osv-scanner", advisoryDigest);
    const bumped = yield* versionB.run("osv-scanner", advisoryDigest);
    expect(samePackage.alerts[0]?.fingerprint).toBe(renamedSummary.alerts[0]?.fingerprint);
    expect(bumped.alerts[0]?.fingerprint).not.toBe(samePackage.alerts[0]?.fingerprint);
  }),
);

it.effect("secret_masked_in_all_tool_outputs", () =>
  Effect.gen(function* () {
    const source = `secret=${canary}`;
    const rig = PreparationRig.directFixture({
      sourceText: source,
      scannerIO: {
        acquire: () =>
          Effect.succeed({
            writeInput: () => Effect.void,
            closeInput: () => Effect.void,
            stdout: Stream.make(Buffer.from(gitleaksFixture(source, canary))),
            stderr: Stream.empty,
            closed: Effect.succeed({ exitCode: 10 }),
            terminate: () => Effect.void,
            kill: () => Effect.void,
          }),
      },
    });
    const view = yield* rig.use(({ session, job, task }) =>
      Effect.gen(function* () {
        const now = 20_000;
        const material = yield* Preparation.materialFromString(
          job.id,
          { kind: "requirement", requirementIndex: 0, field: "text" },
          source,
        );
        const prepared = yield* session.prepare(
          material,
          {
            taskId: task.id,
            taskDeadline: now + 20_000,
            jobDeadline: now + 40_000,
            preparationDeadline: now + 10_000,
          },
          openSignal,
          { retainUntil: () => Effect.void },
        );
        expect(prepared.state).toBe("prepared");
        return yield* session.readView(prepared);
      }),
    );
    expect(view.text ?? "").not.toContain(canary);

    const quoted = `token = "${canary}"`;
    const semgrep = harness({
      files: ["src/app.ts"],
      secrets: [canary],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 1, quoted, quoted)]), 0),
    });
    const osv = harness({
      files: ["package-lock.json"],
      secrets: [canary],
      script: script(
        "osv-scanner",
        osvReport(["GHSA-test-1"], `summary mentions ${canary}`),
        Osv.OSV_EXIT.vulnerabilities,
      ),
    });
    const code = yield* semgrep.run("semgrep-ce", null);
    const packages = yield* osv.run("osv-scanner", advisoryDigest);
    const visible = textOf({
      code,
      packages,
      semgrepStored: storedText(semgrep.stored),
      osvStored: storedText(osv.stored),
      semgrepModel: Service.modelInputText(code),
      osvModel: Service.modelInputText(packages),
    });
    for (const spelling of Guard.credentialSpellings(canary))
      expect(visible).not.toContain(spelling);
    expect(code.alerts).toHaveLength(1);
    expect(packages.alerts).toHaveLength(1);
  }),
);

it.effect("alerts_never_become_findings_directly", () =>
  Effect.gen(function* () {
    const run = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, "eval(input)")]), 0),
    });
    const observation = yield* run.run("semgrep-ce", null);
    const leads = Service.leadsForInvestigation(observation);
    expect(leads.map((lead) => lead.kind)).toEqual(["scanner-lead"]);
    expect(() => rejectCandidate(leads[0])).toThrow();
    expect(acceptLead(leads[0])).toEqual(leads[0]);
    expect(observation).not.toHaveProperty("findings");
    expect(Service.modelInputText(observation)).not.toContain("production_defect");
    expect(textOf(observation)).not.toContain('"findingIds"');
  }),
);

it.effect("distinct_scan_results_do_not_share_observation_or_artifact_identity", () =>
  Effect.gen(function* () {
    const first = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, "eval(input)")]), 0),
    });
    const second = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, "eval(other)")]), 0),
    });
    const otherConfiguration = digest("f");
    const configured = harness({
      files: ["src/app.ts"],
      configurationDigest: otherConfiguration,
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, "eval(input)")]), 0),
    });
    const otherSnapshot = harness({
      files: ["src/app.ts"],
      snapshotId: snapshotTwo,
      script: script("semgrep-ce", semgrepReport([finding("src/app.ts", 4, "eval(input)")]), 0),
    });
    const left = yield* first.run("semgrep-ce", null);
    const right = yield* second.run("semgrep-ce", null);
    const shifted = yield* configured.run("semgrep-ce", null);
    const relocated = yield* otherSnapshot.run("semgrep-ce", null);
    expect(left.id).not.toBe(right.id);
    expect(left.id).not.toBe(shifted.id);
    expect(left.artifactIds[0]).not.toBe(right.artifactIds[0]);
    expect(left.artifactIds[0]).not.toBe(relocated.artifactIds[0]);
    expect(first.stored.get(left.artifactIds[0]!)).toMatchObject({
      snapshotId: "snapshot-1",
      configurationDigest,
    });
    expect(otherSnapshot.stored.get(relocated.artifactIds[0]!)).toMatchObject({
      snapshotId: "snapshot-2",
    });
    const kept = first.stored.get(left.artifactIds[0]!);
    first.stored.set(left.artifactIds[0]!, { tampered: true });
    const again = yield* first.run("semgrep-ce", null);
    expect(again.outcome).toBe("failed");
    expect(first.stored.get(left.artifactIds[0]!)).toEqual({ tampered: true });
    expect(kept).not.toEqual({ tampered: true });
  }),
);

it.effect("malformed_entries_do_not_count_as_full_coverage", () =>
  Effect.gen(function* () {
    const mixed = harness({
      files: ["src/app.ts"],
      script: script(
        "semgrep-ce",
        semgrepReport([
          finding("src/app.ts", 4, "eval(input)"),
          { check_id: "", path: "src/app.ts" },
          "not-a-result",
        ]),
        0,
      ),
    });
    const semgrep = yield* mixed.run("semgrep-ce", null);
    expect(semgrep.outcome).toBe("partial");
    expect(semgrep.alerts).toHaveLength(1);
    expect(semgrep.errors.join(" ")).toMatch(/could not be read/i);

    const warning = harness({
      files: ["src/app.ts"],
      script: script(
        "semgrep-ce",
        semgrepReport([finding("src/app.ts", 2, "eval(input)")], [{ message: "engine warning" }]),
        0,
      ),
    });
    const warned = yield* warning.run("semgrep-ce", null);
    expect(warned.outcome).toBe("partial");
    expect(warned.alerts).toHaveLength(1);

    const truncated = harness({
      files: ["src/app.ts"],
      script: script(
        "semgrep-ce",
        semgrepReport([finding("src/app.ts", 2, "eval(input)")]),
        0,
        "exited",
        { truncated: true },
      ),
    });
    expect((yield* truncated.run("semgrep-ce", null)).outcome).toBe("partial");

    const shapeless = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", shapelessSemgrep, 0),
    });
    const invalid = yield* shapeless.run("semgrep-ce", null);
    expect(invalid.outcome).toBe("failed");
    expect(invalid.alerts).toEqual([]);

    const osv = harness({
      files: ["package-lock.json"],
      script: script("osv-scanner", partialOsv, Osv.OSV_EXIT.vulnerabilities),
    });
    const packages = yield* osv.run("osv-scanner", advisoryDigest);
    expect(packages.outcome).toBe("partial");
    expect(packages.alerts.map((alert) => alert.ruleId)).toEqual(["GHSA-test-1"]);
    expect(packages.errors.join(" ")).toMatch(/could not be read/i);
  }),
);

it.effect("output_seal_runs_after_the_scan_and_refuses_secret_identifiers", () =>
  Effect.gen(function* () {
    let scanned = false;
    const secretPath = `src/${canary}.ts`;
    const run = harness({
      files: ["src/app.ts", secretPath],
      secrets: [canary],
      onRun: () => {
        scanned = true;
      },
      whenReadingSecrets: () => {
        expect(scanned).toBe(true);
      },
      script: script(
        "semgrep-ce",
        semgrepReport([
          finding("src/app.ts", 1, `token = "${canary}"`, `quoted ${canary}`),
          finding(secretPath, 2, "eval(input)", "path holds a secret"),
        ]),
        0,
      ),
    });
    const observation = yield* run.run("semgrep-ce", null);
    const visible = textOf({
      observation,
      stored: storedText(run.stored),
      model: Service.modelInputText(observation),
    });
    for (const spelling of Guard.credentialSpellings(canary))
      expect(visible).not.toContain(spelling);
    expect(observation.alerts.map((alert) => alert.path)).toEqual(["src/app.ts"]);
    expect(observation.outcome).toBe("partial");
    expect(observation.skippedPaths.join(" ")).not.toContain(canary);
  }),
);

it.effect("an oversized report is stored as partial instead of escaping the effect", () =>
  Effect.gen(function* () {
    const results = Array.from({ length: 1001 }, (_, index) =>
      finding("src/app.ts", index + 1, `eval(${index})`, `matched ${index}`),
    );
    const run = harness({
      files: ["src/app.ts"],
      script: script("semgrep-ce", semgrepReport(results), 0),
    });
    const observation = yield* run.run("semgrep-ce", null);
    expect(observation.alerts).toHaveLength(1000);
    expect(observation.outcome).toBe("partial");
    expect(observation.errors.join(" ")).toMatch(/truncated/i);
  }),
);
