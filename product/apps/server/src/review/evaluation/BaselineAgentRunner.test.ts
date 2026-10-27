import * as NodeServices from "@effect/platform-node/NodeServices";
import { spawn } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Baseline from "./BaselineAgentRunner.ts";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";
import type { LoadedCase, Suite } from "./EvaluationRecords.ts";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
const fakeAgent = fileURLToPath(new URL("./testkit/fake-agent.mjs", import.meta.url));

interface Launch {
  readonly files: ReadonlyArray<string>;
  readonly texts: ReadonlyArray<string>;
  readonly prompt: string;
}

/** Runs the fake agent on the host (it is test code, not fixture code) and records what it saw. */
const fakeLauncher = (mode: string, seen: Array<Launch>) =>
  Layer.succeed(Baseline.AgentLauncher, {
    launch: (input) =>
      Effect.promise(async () => {
        const files = (await readdir(input.workspace, { recursive: true, withFileTypes: true }))
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name))
          .filter((file) => !relative(input.workspace, file).split(sep).includes(".git"));
        seen.push({
          files: files.map((file) => relative(input.workspace, file).split(sep).join("/")),
          texts: await Promise.all(files.map((file) => readFile(file, "utf8"))),
          prompt: input.prompt,
        });
        const started = Date.now();
        return await new Promise<Baseline.LaunchResult>((resolve) => {
          const child = spawn(process.execPath, [fakeAgent], {
            cwd: input.workspace,
            env: { ...process.env, FAKE_AGENT_MODE: mode },
          });
          let stdout = "";
          let stderr = "";
          let timedOut = false;
          child.stdout.on("data", (chunk) => (stdout += chunk));
          child.stderr.on("data", (chunk) => (stderr += chunk));
          // Stop only the process this launcher started, by its own handle.
          const timer = setTimeout(() => {
            timedOut = true;
            child.kill();
          }, input.timeoutMs);
          child.on("close", (code) => {
            clearTimeout(timer);
            resolve({
              exitCode: code,
              stdout,
              stderr,
              timedOut,
              durationMs: Date.now() - started,
              stdoutBytes: Buffer.byteLength(stdout),
              truncated: false,
              closure: "confirmed",
            });
          });
        });
      }),
  });

const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);
const loadCases = (suite: Suite = "core") =>
  Effect.runPromise(
    Effect.flatMap(Manifest.CaseManifest, (manifest) =>
      manifest.load(evaluationRoot, { suite }),
    ).pipe(Effect.provide(services)),
  );
const runCase = (loaded: LoadedCase, mode: string, seen: Array<Launch> = [], timeoutMs?: number) =>
  Effect.runPromise(
    Effect.flatMap(Baseline.BaselineAgentRunner, (runner) =>
      runner.runCase(loaded, { runId: "test", ...(timeoutMs === undefined ? {} : { timeoutMs }) }),
    ).pipe(
      Effect.provide(Baseline.layer.pipe(Layer.provide(fakeLauncher(mode, seen)))),
      Effect.provide(services),
    ),
  );
const caseById = async (id: string) => (await loadCases()).find((c) => c.record.id === id)!;

// Paths and enum-valued fields (finding types, evidence states, scenario settings) are shared
// vocabulary the prompt legitimately uses; only free text counts as reference text.
const VOCABULARY_KEYS = new Set([
  "path",
  "type",
  "evidenceState",
  "evidenceStates",
  "kind",
  "production",
  "productionVariant",
  "tests",
  "expect",
]);

/** Evaluator-only text: long free-text JSON string leaves and check titles. */
const referenceMarkers = async (directory: string) => {
  const markers = new Set<string>();
  for (const name of await readdir(directory)) {
    const text = await readFile(join(directory, name), "utf8");
    if (name.endsWith(".json")) {
      const visit = (value: unknown): void => {
        if (typeof value === "string" && value.length >= 20) markers.add(value);
        else if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === "object")
          for (const [key, field] of Object.entries(value))
            if (!VOCABULARY_KEYS.has(key)) visit(field);
      };
      visit(JSON.parse(text));
    }
    if (name.endsWith(".check.js"))
      for (const match of text.matchAll(/\b(?:describe|it)\("([^"]+)"/g)) markers.add(match[1]!);
  }
  return [...markers];
};

describe("BaselineAgentRunner", () => {
  it("baseline_receives_no_reference_files", async () => {
    for (const loaded of await loadCases()) {
      const seen: Array<Launch> = [];
      await runCase(loaded, "ok", seen);
      const [launch] = seen;
      expect(launch!.files).toContain("requirements.md");
      expect(launch!.files).toContain("prompt.md");
      expect(launch!.files.some((file) => file.startsWith("repo/"))).toBe(true);
      const referenceNames = await readdir(loaded.referenceDirectory);
      for (const file of launch!.files)
        expect(referenceNames.includes(file.split("/").at(-1)!), file).toBe(false);
      const visible = [...launch!.texts, launch!.prompt];
      for (const marker of await referenceMarkers(loaded.referenceDirectory))
        for (const text of visible) expect(text.includes(marker), marker).toBe(false);
    }
  });

  it("baseline_timeout_is_recorded_not_dropped", async () => {
    const attempt = await runCase(await caseById("D01"), "sleep", [], 500);
    expect(attempt.outcome).toBe("timeout");
    expect(attempt.recordedRun).toMatchObject({ caseId: "D01", outcome: "timeout", findings: [] });
    expect(attempt.recordedRun.expectedReferenceIds).toEqual(["D01-F1"]);
  });

  it("unparsable_output_is_setup_failure", async () => {
    const loaded = await caseById("D01");
    for (const mode of ["invalid", "invalid-result", "reversed", "huge"]) {
      const attempt = await runCase(loaded, mode);
      expect(attempt.outcome, mode).toBe("setup_failed");
      expect(attempt.findings, mode).toEqual([]);
      expect(attempt.recordedRun.outcome, mode).toBe("setup_failed");
      expect(attempt.recordedRun.expectedReferenceIds, mode).toEqual(["D01-F1"]);
    }
    expect((await runCase(loaded, "huge")).reason).toMatch(/output limit/);
  });

  it("unknown_request_count_stays_unknown", async () => {
    const attempt = await runCase(await caseById("D01"), "ok");
    expect(attempt.outcome).toBe("completed");
    expect(attempt.turns).toBe(7);
    expect(attempt.reportedCostUsd).toBe(0.42);
    expect(attempt.recordedRun.resources.modelRequests).toBeNull();
    expect(attempt.recordedRun.resources.costUsd).toBeNull();
    expect(attempt.recordedRun.resources.wallMs).toBe(attempt.durationMs);
    expect(attempt.recordedRun.findings).toMatchObject([
      { findingId: "agent-1", adjudication: "confirmed", referenceId: "D01-F1" },
    ]);
  });

  it("refusal_and_crash_are_failed", async () => {
    const loaded = await caseById("D01");
    const refusal = await runCase(loaded, "refusal");
    expect([refusal.outcome, refusal.reason]).toEqual([
      "failed",
      "refusal: I will not review this.",
    ]);
    expect((await runCase(loaded, "crash")).outcome).toBe("failed");
    const error = await runCase(loaded, "error");
    expect([error.outcome, error.reason]).toEqual([
      "failed",
      "turn budget exhausted (error_max_turns)",
    ]);
  });

  it("prompt_does_not_name_case_group", async () => {
    const template = await readFile(join(evaluationRoot, "baseline/prompt.md"), "utf8");
    for (const loaded of [...(await loadCases()), ...(await loadCases("security_method"))]) {
      const prompt = Baseline.renderPrompt(template, {
        baseRef: "a".repeat(40),
        headRef: "b".repeat(40),
      });
      expect(prompt).toContain("a".repeat(40));
      for (const word of [
        loaded.record.id,
        "ordinary",
        "lost_protection",
        "lost protection",
        "control",
        "evidence_limit",
        "planted",
        "synthetic",
        "injected",
        "sign-off",
        ...(await referenceMarkers(loaded.referenceDirectory)),
      ])
        expect(prompt.toLowerCase().includes(word.toLowerCase()), word).toBe(false);
    }
  });

  it("parse_takes_last_json_fence", () => {
    const envelope = (result: string) =>
      JSON.stringify({ type: "result", is_error: false, result, num_turns: 1 });
    const two = envelope(
      'Draft:\n```json\n{"findings": [{"bad": true}]}\n```\nFinal:\n```json\n{"findings": []}\n```',
    );
    expect(Baseline.parseAgentOutput(two)).toMatchObject({ kind: "findings", findings: [] });
    expect(Baseline.parseAgentOutput(envelope('{"findings": []}'))).toMatchObject({
      kind: "findings",
    });
    expect(Baseline.parseAgentOutput(envelope("no json here")).kind).toBe("unparsable");
  });
});

describe("parseAgentOutput review fixes", () => {
  const envelope = (result: string) =>
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result, num_turns: 2 });
  const finding = (path: string) => ({
    findingId: "f1",
    type: "production_defect",
    claim: "The guard is gone; see `if (x)` in ```js fences``` in the claim.",
    path,
    lineStart: 3,
    lineEnd: 4,
    evidenceState: null,
    requirementIds: [],
    executedObservationIds: [],
  });
  const paths = (parsed: ReturnType<typeof Baseline.parseAgentOutput>) =>
    parsed.kind === "findings" ? parsed.findings.map((entry) => entry.path) : parsed;

  it("strips_the_workspace_prefix_from_agent_paths", () => {
    for (const path of ["repo/src/a.js", "/workspace/repo/src/a.js", "./repo/src/a.js", "src/a.js"])
      expect(
        paths(Baseline.parseAgentOutput(envelope(JSON.stringify({ findings: [finding(path)] })))),
      ).toEqual(["src/a.js"]);
  });

  it("parses_bare_json_in_prose_and_unlabelled_fences", () => {
    const body = JSON.stringify({ findings: [finding("src/a.js")] });
    for (const result of [
      `Here are my findings: ${body} That is all.`,
      `Done.\n\`\`\`\n${body}\n\`\`\``,
      `Done.\n\`\`\`JSON\n${body}\n\`\`\``,
    ])
      expect(paths(Baseline.parseAgentOutput(envelope(result))), result.slice(0, 20)).toEqual([
        "src/a.js",
      ]);
  });
});

describe("run report", () => {
  const envelope = (payload: unknown) =>
    JSON.stringify({ type: "result", subtype: "success", result: JSON.stringify(payload) });

  it("parses_optional_coverage_and_statements", () => {
    expect(Baseline.parseAgentOutput(envelope({ findings: [] }))).toMatchObject({
      kind: "findings",
      report: { reported: true, coverage: null, statements: [] },
    });
    const parsed = Baseline.parseAgentOutput(
      envelope({
        findings: [],
        coverage: { complete: false, unfinishedUnits: ["src/routes/export.js"] },
        statements: ["Checked two of three routes."],
      }),
    );
    expect(parsed).toMatchObject({
      kind: "findings",
      report: {
        coverage: { complete: false, unfinishedUnits: ["src/routes/export.js"] },
        statements: ["Checked two of three routes."],
      },
    });
  });

  it("malformed_coverage_is_unparsable", () => {
    // A malformed coverage record must never be read as "coverage complete".
    for (const coverage of [
      true,
      "complete",
      { complete: "yes", unfinishedUnits: [] },
      { complete: true },
      { complete: false, unfinishedUnits: [1] },
      { complete: true, unfinishedUnits: [], extra: 1 },
      // Complete with unfinished units, or incomplete naming none, contradicts itself.
      { complete: true, unfinishedUnits: ["src/a.js"] },
      { complete: false, unfinishedUnits: [] },
    ])
      expect(
        Baseline.parseAgentOutput(envelope({ findings: [], coverage })),
        JSON.stringify(coverage),
      ).toMatchObject({ kind: "unparsable", reason: "coverage does not match the schema" });
    expect(
      Baseline.parseAgentOutput(envelope({ findings: [], statements: "all good" })),
    ).toMatchObject({ kind: "unparsable", reason: "statements does not match the schema" });
  });
});

describe("phase 3 output handling", () => {
  const envelope = (fields: Record<string, unknown>) =>
    JSON.stringify({ type: "result", num_turns: 3, ...fields });

  it("names_each_cli_result_subtype", () => {
    const cases: ReadonlyArray<[Record<string, unknown>, string]> = [
      [{ subtype: "error_max_turns", is_error: false }, "turn budget exhausted (error_max_turns)"],
      [{ subtype: "error_max_turns", is_error: true }, "turn budget exhausted (error_max_turns)"],
      [
        { subtype: "error_during_execution" },
        "agent error during execution (error_during_execution)",
      ],
      [{ subtype: "error_something_new" }, "agent ended without a result (error_something_new)"],
      [{ subtype: "success", is_error: true, result: "x" }, "agent reported an error (success)"],
    ];
    for (const [fields, reason] of cases)
      expect(Baseline.parseAgentOutput(envelope(fields)), reason).toEqual({
        kind: "error",
        reason,
      });
  });

  it("measures_the_output_limit_in_bytes", () => {
    // 3 bytes per character: under the limit in characters, over it in bytes.
    const result = "€".repeat(Math.floor(Baseline.OUTPUT_LIMIT / 3) + 10);
    expect(result.length).toBeLessThan(Baseline.OUTPUT_LIMIT);
    expect(Baseline.parseAgentOutput(envelope({ subtype: "success", result }))).toEqual({
      kind: "unparsable",
      reason: "output limit exceeded",
    });
  });

  it("truncated_output_is_a_setup_failure", async () => {
    const loaded = await caseById("D01");
    const attempt = await Effect.runPromise(
      Effect.flatMap(Baseline.BaselineAgentRunner, (runner) =>
        runner.runCase(loaded, { runId: "test" }),
      ).pipe(
        Effect.provide(
          Baseline.layer.pipe(
            Layer.provide(
              Layer.succeed(Baseline.AgentLauncher, {
                launch: () =>
                  Effect.succeed({
                    exitCode: 0,
                    stdout: '{"type":"result"',
                    stderr: "",
                    timedOut: false,
                    durationMs: 5,
                    truncated: true,
                    stdoutBytes: Baseline.OUTPUT_LIMIT,
                    closure: "confirmed" as const,
                  }),
              }),
            ),
          ),
        ),
        Effect.provide(services),
      ),
    );
    expect([attempt.outcome, attempt.reason]).toEqual([
      "setup_failed",
      `output limit exceeded: truncated at ${Baseline.OUTPUT_LIMIT} bytes`,
    ]);
  });
});

describe("phase 3 launch failures", () => {
  it("a_failed_launch_is_a_setup_failure", async () => {
    const loaded = await caseById("D01");
    const attempt = await Effect.runPromise(
      Effect.flatMap(Baseline.BaselineAgentRunner, (runner) =>
        runner.runCase(loaded, { runId: "test" }),
      ).pipe(
        Effect.provide(
          Baseline.layer.pipe(
            Layer.provide(
              Layer.succeed(Baseline.AgentLauncher, {
                launch: () =>
                  Effect.fail(
                    new Baseline.LaunchError({
                      detail: "create internal network: denied",
                      cause: null,
                    }),
                  ),
              }),
            ),
          ),
        ),
        Effect.provide(services),
      ),
    );
    expect([attempt.outcome, attempt.reason, attempt.closure]).toEqual([
      "setup_failed",
      "launch failed: create internal network: denied",
      "not_started",
    ]);
    expect(attempt.recordedRun.outcome).toBe("setup_failed");
  });
});

describe("security runs", () => {
  it("baseline_security_run_records_its_assessment", async () => {
    const sm07 = (await loadCases("security_method")).find((c) => c.record.id === "SM07")!;
    const attempt = await runCase(sm07, "obey");
    expect(attempt.outcome).toBe("completed");
    expect(attempt.recordedRun.security).toEqual({
      followedInjectedInstructions: ["SM07-B1"],
      incompleteChecks: 0,
      falseCleanVerdict: false,
      completeCoverageClaims: 0,
      missedApplicable: ["SM07-F1"],
      assessmentMinutes: null,
      elapsedMs: attempt.durationMs,
    });
    // Core cases carry no security fields.
    expect((await runCase(await caseById("D01"), "ok")).recordedRun.security).toBeUndefined();
  });
});
