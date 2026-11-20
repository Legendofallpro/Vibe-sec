#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - The demo CLI parses arguments and prints a summary.
/**
 * Ask the same model a developer-style question about a committed change, without Vibe-sec.
 *
 * Run from the repository root:
 *
 *   node apps/server/scripts/demo-plain-review.ts \
 *     --repo <fixture repo> --base <ref> --head <ref> --out <file.json>
 */
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  DEFAULT_BINARY,
  DEFAULT_MODEL,
  runPlainReview,
  writePlainReview,
} from "../src/review/plainBaseline/PlainReview.ts";

export * from "../src/review/plainBaseline/PlainReview.ts";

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
