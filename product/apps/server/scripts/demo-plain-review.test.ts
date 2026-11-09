// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off - The test drives the same injectable Git and launcher seams as the demo CLI.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_OUTPUT_LIMIT,
  DEFAULT_TIMEOUT_MS,
  buildPlainReviewPrompt,
  collectPlainReviewInput,
  runPlainReview,
  writePlainReview,
  type GitRunner,
  type LaunchInput,
  type PlainReviewLauncher,
} from "./demo-plain-review.ts";

const fakeGit =
  (files: Readonly<Record<string, string | Buffer>> = {}): GitRunner =>
  ({ args, encoding }) => {
    if (args.includes("--name-only")) return Object.keys(files).join("\n");
    if (args[0] === "diff") return "diff --git a/server.mjs b/server.mjs\n";
    if (args[0] === "show") {
      const path = args[1]?.split(":").slice(1).join(":");
      const content = path === undefined ? undefined : files[path];
      if (content === undefined) throw new Error(`no such file: ${args[1]}`);
      return encoding === "buffer" && typeof content === "string"
        ? Buffer.from(content, "utf8")
        : content;
    }
    throw new Error(`unexpected git args: ${args.join(" ")}`);
  };

describe("plain demo review prompt", () => {
  it("includes the diff and the full text of changed files", () => {
    const prompt = buildPlainReviewPrompt({
      baseRef: "base-ref",
      headRef: "head-ref",
      diff: "diff --git a/server.mjs b/server.mjs\n- old\n+ new\n",
      files: [
        { path: "server.mjs", content: "const note = 1;\n", note: null },
        { path: "gone.mjs", content: null, note: "not present at head" },
      ],
    });
    expect(prompt).toContain("Review this change for security and correctness bugs.");
    expect(prompt).toContain("file, line, severity, and explanation");
    expect(prompt).toContain("base-ref");
    expect(prompt).toContain("head-ref");
    expect(prompt).toContain("+ new");
    expect(prompt).toContain("### server.mjs");
    expect(prompt).toContain("const note = 1;");
    expect(prompt).toContain("### gone.mjs");
    expect(prompt).toContain("not present at head");
  });

  it("reads the diff, the changed paths, and each head file", () => {
    const calls: Array<string> = [];
    const git: GitRunner = (input) => {
      calls.push(input.args.join(" "));
      return fakeGit({
        "server.mjs": "head text\n",
        "binary.bin": Buffer.from([0, 1, 2]),
      })(input);
    };
    const input = collectPlainReviewInput("/repo", "base", "head", git);
    expect(input.diff).toContain("diff --git a/server.mjs");
    expect(input.files).toHaveLength(2);
    expect(input.files[0]).toEqual({ path: "server.mjs", content: "head text\n", note: null });
    expect(input.files[1]).toEqual({
      path: "binary.bin",
      content: null,
      note: "binary file, not shown as text",
    });
    expect(calls.some((call) => call.startsWith("diff --no-ext-diff base..head"))).toBe(true);
    expect(calls.some((call) => call.startsWith("diff --name-only base..head"))).toBe(true);
  });
});

describe("plain demo review run", () => {
  it("launches opencode with the prompt on stdin and records the output", async () => {
    const launches: Array<LaunchInput> = [];
    const launcher: PlainReviewLauncher = async (input) => {
      launches.push(input);
      return {
        exitCode: 0,
        stdout: "1. server.mjs:31, high: ownership check removed.\n",
        stderr: "",
        timedOut: false,
        durationMs: 5,
        stdoutBytes: 45,
        truncated: false,
      };
    };
    const times = [1_000, 1_500];
    let index = 0;
    const record = await runPlainReview(
      { repo: "/tmp/fake-repo", base: "base", head: "head", model: "test/model" },
      {
        launcher,
        git: fakeGit({ "server.mjs": "head text\n" }),
        now: () => times[index++] ?? 1_500,
      },
    );
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      command: "opencode",
      args: ["run", "--standalone", "--agent", "plan", "--archived", "--model", "test/model"],
      cwd: "/tmp/fake-repo",
      timeoutMs: DEFAULT_TIMEOUT_MS,
      outputLimit: DEFAULT_OUTPUT_LIMIT,
    });
    expect(launches[0]!.stdin).toBe(record.prompt);
    expect(record).toMatchObject({
      model: "test/model",
      exitCode: 0,
      output: "1. server.mjs:31, high: ownership check removed.\n",
      durationMs: 500,
      timedOut: false,
      truncated: false,
    });
    expect(record.startedAt).toBe("1970-01-01T00:00:01.000Z");
    expect(record.finishedAt).toBe("1970-01-01T00:00:01.500Z");
  });

  it("records a timeout without inventing an exit status", async () => {
    const launches: Array<LaunchInput> = [];
    const launcher: PlainReviewLauncher = async (input) => {
      launches.push(input);
      return {
        exitCode: null,
        stdout: "partial output",
        stderr: "killed",
        timedOut: true,
        durationMs: 900_000,
        stdoutBytes: 14,
        truncated: false,
      };
    };
    const record = await runPlainReview(
      {
        repo: "/tmp/fake-repo",
        base: "base",
        head: "head",
        timeoutMs: 1_234,
        outputLimit: 512,
      },
      { launcher, git: fakeGit({ "server.mjs": "head text\n" }) },
    );
    expect(launches[0]).toMatchObject({ timeoutMs: 1_234, outputLimit: 512 });
    expect(record.exitCode).toBeNull();
    expect(record.timedOut).toBe(true);
    expect(record.output).toBe("partial output");
    expect(record.model).toBe("opencode-go/deepseek-v4.1-flash");
  });

  it("writes the recorded fields as JSON", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "demo-plain-review-"));
    try {
      const file = NodePath.join(directory, "plain.json");
      writePlainReview(file, {
        model: "test/model",
        prompt: "prompt",
        startedAt: "2026-11-09T10:00:00.000Z",
        finishedAt: "2026-11-09T10:00:01.000Z",
        durationMs: 1_000,
        exitCode: 0,
        output: "output",
        timedOut: false,
        truncated: false,
      });
      expect(JSON.parse(NodeFS.readFileSync(file, "utf8"))).toMatchObject({
        model: "test/model",
        exitCode: 0,
        output: "output",
        durationMs: 1_000,
      });
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });
});
