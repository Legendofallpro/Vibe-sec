#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalTimers:off preferSchemaOverJson:off - The demo CLI runs the real OpenCode CLI and records its raw output.
/**
 * Ask the same model a developer-style question about a committed change, without Vibe-sec.
 *
 * Run from the repository root:
 *
 *   node apps/server/scripts/demo-plain-review.ts \
 *     --repo <fixture repo> --base <ref> --head <ref> --out <file.json>
 *
 * The command renders a plain review prompt from the diff and the changed files' full
 * text, launches `opencode run --model <model>` in the repository, and records the raw
 * output. Nothing here executes a check or attaches evidence; the comparison script
 * labels the result as unverified model claims.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

export const DEFAULT_MODEL = "opencode-go/deepseek-v4.1-flash";
export const DEFAULT_BINARY = "opencode";
export const DEFAULT_TIMEOUT_MS = 15 * 60_000;
export const DEFAULT_OUTPUT_LIMIT = 4 * 1024 * 1024;
const MAX_GIT_BUFFER = 64 * 1024 * 1024;
const STDERR_LIMIT = 64 * 1024;

export interface PlainReviewFile {
  readonly path: string;
  readonly content: string | null;
  /** Why the file text is absent, e.g. binary or deleted at head. */
  readonly note: string | null;
}

export interface PlainReviewInput {
  readonly diff: string;
  readonly files: ReadonlyArray<PlainReviewFile>;
}

export interface PlainReviewPromptInput extends PlainReviewInput {
  readonly baseRef: string;
  readonly headRef: string;
}

export interface LaunchInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  /** The prompt, written to the child's stdin. */
  readonly stdin: string;
  readonly timeoutMs: number;
  readonly outputLimit: number;
}

export interface LaunchResult {
  readonly exitCode: number | null;
  /** Captured stdout, capped at `outputLimit` bytes. */
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly durationMs: number;
  /** Bytes captured before the cap, not the bytes the child produced. */
  readonly stdoutBytes: number;
  readonly truncated: boolean;
}

export type PlainReviewLauncher = (input: LaunchInput) => Promise<LaunchResult>;

export interface GitInput {
  readonly repo: string;
  readonly args: ReadonlyArray<string>;
  readonly encoding: "utf8" | "buffer";
}

export type GitRunner = (input: GitInput) => string | Buffer;

export interface PlainReviewOptions {
  readonly repo: string;
  readonly base: string;
  readonly head: string;
  readonly model?: string;
  readonly binary?: string;
  readonly timeoutMs?: number;
  readonly outputLimit?: number;
}

export interface PlainReviewDependencies {
  readonly launcher?: PlainReviewLauncher;
  readonly git?: GitRunner;
  readonly now?: () => number;
}

export interface PlainReviewRecord {
  readonly model: string;
  readonly prompt: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly output: string;
  readonly timedOut: boolean;
  readonly truncated: boolean;
}

const GIT_ENVIRONMENT: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_ALLOW_PROTOCOL: "",
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
  TZ: "UTC",
};

/** Runs git in `repo` with the ambient identity and prompts disabled. */
export const runGit: GitRunner = ({ repo, args, encoding }) => {
  const argv = [
    "--no-pager",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=/dev/null",
    ...args,
  ];
  return encoding === "buffer"
    ? NodeChildProcess.execFileSync("/usr/bin/git", argv, {
        cwd: repo,
        env: GIT_ENVIRONMENT,
        maxBuffer: MAX_GIT_BUFFER,
      })
    : NodeChildProcess.execFileSync("/usr/bin/git", argv, {
        cwd: repo,
        env: GIT_ENVIRONMENT,
        encoding: "utf8",
        maxBuffer: MAX_GIT_BUFFER,
      });
};

const gitText = (git: GitRunner, repo: string, args: ReadonlyArray<string>): string => {
  const output = git({ repo, args, encoding: "utf8" });
  return typeof output === "string" ? output : output.toString("utf8");
};

const readHeadFile = (git: GitRunner, repo: string, ref: string, path: string): PlainReviewFile => {
  try {
    const output = git({ repo, args: ["show", `${ref}:${path}`], encoding: "buffer" });
    const buffer = typeof output === "string" ? Buffer.from(output, "utf8") : output;
    if (buffer.includes(0)) return { path, content: null, note: "binary file, not shown as text" };
    return { path, content: buffer.toString("utf8"), note: null };
  } catch {
    return { path, content: null, note: "not present at head" };
  }
};

/** Reads the diff and the full text of every changed path at the head commit. */
export const collectPlainReviewInput = (
  repo: string,
  base: string,
  head: string,
  git: GitRunner = runGit,
): PlainReviewInput => {
  const range = `${base}..${head}`;
  const diff = gitText(git, repo, ["diff", "--no-ext-diff", range]);
  const changedPaths = gitText(git, repo, ["diff", "--name-only", range])
    .split("\n")
    .map((path) => path.trim())
    .filter((path) => path.length > 0);
  return {
    diff,
    files: changedPaths.map((path) => readHeadFile(git, repo, head, path)),
  };
};

/** A fence longer than any backtick run in `text`, so file content cannot end it early. */
export const fenceFor = (text: string): string => {
  const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  return "`".repeat(Math.max(3, longest + 1));
};

/**
 * The plain prompt a developer would write: neutral, short, and without Vibe-sec's
 * evidence or coverage instructions. The model reviews the change it is given.
 */
export const buildPlainReviewPrompt = (input: PlainReviewPromptInput): string => {
  const sections: Array<string> = [
    "Review this change for security and correctness bugs. For each issue give file, line, severity, and explanation.",
    "The diff and the full text of every changed file are below; review from them without reading the repository.",
    "",
    `Base ref: ${input.baseRef}`,
    `Head ref: ${input.headRef}`,
    "",
    "## Diff",
    "",
    fenceFor(input.diff),
    input.diff,
    fenceFor(input.diff),
    "",
    "## Changed files at head",
    "",
  ];
  for (const file of input.files) {
    sections.push(`### ${file.path}`, "");
    if (file.content === null) {
      sections.push(`(${file.note ?? "not shown"})`, "");
    } else {
      const fence = fenceFor(file.content);
      sections.push(fence, file.content, fence, "");
    }
  }
  sections.push("Report each issue with the file, line, severity, and an explanation.");
  return sections.join("\n");
};

/**
 * Launches the real OpenCode CLI, killing it at `timeoutMs` and keeping at most
 * `outputLimit` bytes of stdout. The child reads the prompt from stdin.
 */
export const launchOpenCode: PlainReviewLauncher = (input) =>
  new Promise<LaunchResult>((resolve, reject) => {
    const startedAt = Date.now();
    const child = NodeChildProcess.spawn(input.command, input.args, {
      cwd: input.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = (): void => {
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      if (killTimer !== undefined) clearTimeout(killTimer);
    };
    const finish = (result: LaunchResult): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      resolve(result);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      reject(error);
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      const remaining = input.outputLimit - stdoutBytes;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      const captured = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      stdout += captured.toString("utf8");
      stdoutBytes += captured.length;
      if (chunk.length > remaining) truncated = true;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(0, STDERR_LIMIT);
    });
    child.once("error", fail);
    child.stdin?.on("error", () => {
      // The child can exit before reading stdin; the exit status is the record.
    });
    child.stdin?.end(input.stdin);

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    }, input.timeoutMs);

    child.once("close", (exitCode) => {
      finish({
        exitCode,
        stdout,
        stderr,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdoutBytes,
        truncated,
      });
    });
  });

/** Runs one plain review and returns the record written to disk. */
export const runPlainReview = async (
  options: PlainReviewOptions,
  dependencies: PlainReviewDependencies = {},
): Promise<PlainReviewRecord> => {
  const repo = NodePath.resolve(options.repo);
  const model = options.model ?? DEFAULT_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const outputLimit = options.outputLimit ?? DEFAULT_OUTPUT_LIMIT;
  const git = dependencies.git ?? runGit;
  const launcher = dependencies.launcher ?? launchOpenCode;
  const now = dependencies.now ?? (() => Date.now());
  const input = collectPlainReviewInput(repo, options.base, options.head, git);
  const prompt = buildPlainReviewPrompt({
    baseRef: options.base,
    headRef: options.head,
    ...input,
  });
  const startedMs = now();
  const result = await launcher({
    command: options.binary ?? DEFAULT_BINARY,
    // A standalone server runs in the fixture repository (the background service may not); the
    // read-only plan agent cannot edit it, and archived keeps the run out of session lists.
    args: ["run", "--standalone", "--agent", "plan", "--archived", "--model", model],
    cwd: repo,
    stdin: prompt,
    timeoutMs,
    outputLimit,
  });
  const finishedMs = now();
  return {
    model,
    prompt,
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: finishedMs - startedMs,
    exitCode: result.exitCode,
    output: result.stdout,
    timedOut: result.timedOut,
    truncated: result.truncated,
  };
};

export const writePlainReview = (file: string, record: PlainReviewRecord): void => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.resolve(file)), { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
};

const main = async (): Promise<void> => {
  const { values } = NodeUtil.parseArgs({
    options: {
      repo: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      out: { type: "string" },
      model: { type: "string", default: DEFAULT_MODEL },
      binary: { type: "string", default: DEFAULT_BINARY },
      "timeout-ms": { type: "string" },
      "output-limit": { type: "string" },
    },
  });
  if (!values.repo || !values.base || !values.head || !values.out)
    throw new Error("Use --repo <fixture repo> --base <ref> --head <ref> --out <file>.");
  const timeoutMs = values["timeout-ms"] === undefined ? undefined : Number(values["timeout-ms"]);
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0))
    throw new Error("--timeout-ms must be a positive number.");
  const outputLimit =
    values["output-limit"] === undefined ? undefined : Number(values["output-limit"]);
  if (outputLimit !== undefined && (!Number.isSafeInteger(outputLimit) || outputLimit <= 0))
    throw new Error("--output-limit must be a positive integer.");
  const record = await runPlainReview({
    repo: values.repo,
    base: values.base,
    head: values.head,
    model: values.model,
    binary: values.binary,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(outputLimit === undefined ? {} : { outputLimit }),
  });
  writePlainReview(values.out, record);
  console.log(
    `plain review: ${record.model} exited ${record.exitCode ?? "without a status"}` +
      `${record.timedOut ? " (timed out)" : ""}` +
      `${record.truncated ? " (output truncated)" : ""}` +
      ` in ${record.durationMs} ms -> ${values.out}`,
  );
};

if (process.argv[1] !== undefined && NodePath.resolve(process.argv[1]) === import.meta.filename) {
  try {
    await main();
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
  }
}
