import * as NodeCrypto from "node:crypto";
import type * as D from "../../../../../packages/contracts/src/review/diagnostics.ts";

export interface CodeMatch {
  readonly kind: "code";
  readonly text: string;
}
export interface PackageMatch {
  readonly kind: "package";
  readonly name: string;
  readonly version: string;
}
export interface RawAlert {
  readonly ruleId: string;
  readonly path: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly severity: D.DiagnosticSeverity;
  readonly message: string;
  readonly match: CodeMatch | PackageMatch;
}
export interface ParsedReport {
  readonly ok: boolean;
  /** Entries that were present but could not be turned into an alert. */
  readonly unreadable: number;
  readonly version: string | null;
  readonly alerts: readonly RawAlert[];
  readonly skippedPaths: readonly string[];
  /** Paths Semgrep lists in `paths.scanned`. Empty when the report omits that list. */
  readonly scannedPaths: readonly string[];
  readonly errors: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, maximum = 8192): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= maximum ? value : null;
const lineOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : null;
export const severityOf = (value: unknown): D.DiagnosticSeverity => {
  const name = typeof value === "string" ? value.toUpperCase() : "";
  if (name === "CRITICAL") return "critical";
  if (name === "HIGH" || name === "ERROR") return "high";
  if (name === "MEDIUM" || name === "MODERATE" || name === "WARNING") return "medium";
  if (name === "LOW" || name === "INFO") return "low";
  return "unknown";
};
export const parseJson = (stdout: string): unknown | null => {
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    return null;
  }
};

/**
 * Remove // and block comments, including ones inside the matched lines.
 * Strings are left alone, so a comment-like sequence in quotes stays put.
 * Used only for fingerprints. The stored message is not rewritten this way.
 */
export const stripJsComments = (source: string): string => {
  let out = "";
  let mode: "code" | "line" | "block" | "sq" | "dq" | "tpl" = "code";
  for (let i = 0; i < source.length;) {
    const current = source[i] ?? "";
    const next = source[i + 1] ?? "";
    if (mode === "code") {
      if (current === "/" && next === "/") {
        mode = "line";
        i += 2;
        continue;
      }
      if (current === "/" && next === "*") {
        mode = "block";
        i += 2;
        continue;
      }
      if (current === "'") mode = "sq";
      else if (current === '"') mode = "dq";
      else if (current === "`") mode = "tpl";
      out += current;
      i += 1;
      continue;
    }
    if (mode === "line") {
      if (current === "\n") {
        mode = "code";
        out += current;
      }
      i += 1;
      continue;
    }
    if (mode === "block") {
      if (current === "*" && next === "/") {
        mode = "code";
        i += 2;
        continue;
      }
      if (current === "\n") out += current;
      i += 1;
      continue;
    }
    out += current;
    if (current === "\\" && next !== "") {
      out += next;
      i += 2;
      continue;
    }
    if (
      (mode === "sq" && current === "'") ||
      (mode === "dq" && current === '"') ||
      (mode === "tpl" && current === "`")
    )
      mode = "code";
    i += 1;
  }
  return out;
};
export const normalizeMatch = (source: string): string =>
  stripJsComments(source)
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
export const fingerprint = (parts: readonly string[]): string =>
  NodeCrypto.createHash("sha256").update(parts.join("\0")).digest("hex");

/**
 * Semgrep CE 1.181.0, without `--error`.
 * With that flag omitted, findings stay on exit 0. Exit 1 is a real failure.
 * `--metrics=off` and `--disable-version-check` keep the scan off the network.
 * `/rules` is our rule set, not a Semgrep-maintained pack.
 * Semgrep ships a default ignore list that skips test directories and files
 * such as `test/*.test.mjs`, and it also reads any `.semgrepignore` in the
 * snapshot. `--x-ignore-semgrepignore-files` disables both, so every captured
 * path is scanned. An empty ignore file would only add no patterns; it does
 * not remove Semgrep's built-in list.
 */
export const semgrepArgv = (): readonly string[] => [
  "semgrep",
  "--disable-version-check",
  "--metrics=off",
  "--quiet",
  "--json",
  "--x-ignore-semgrepignore-files",
  "--config",
  "/rules",
  "/snapshot",
];

const skippedFrom = (value: unknown): string | null => {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return null;
  return text(value.path, 1024);
};

/**
 * Read Semgrep's JSON report.
 * `errors` and `paths.skipped` become skipped coverage. They do not, by
 * themselves, throw away findings from files that did scan.
 */
export const parseSemgrep = (stdout: string): ParsedReport => {
  const value = parseJson(stdout);
  if (!isRecord(value) || !Array.isArray(value.results))
    return {
      ok: false,
      unreadable: 0,
      version: null,
      alerts: [],
      skippedPaths: [],
      scannedPaths: [],
      errors: [],
    };
  const alerts: RawAlert[] = [];
  let unreadable = 0;
  for (const result of value.results) {
    if (!isRecord(result)) {
      unreadable += 1;
      continue;
    }
    const ruleId = text(result.check_id, 256);
    const path = text(result.path, 1024);
    const extra = isRecord(result.extra) ? result.extra : {};
    if (!ruleId || !path) {
      unreadable += 1;
      continue;
    }
    const start = isRecord(result.start) ? lineOf(result.start.line) : null;
    const end = isRecord(result.end) ? lineOf(result.end.line) : null;
    alerts.push({
      ruleId,
      path,
      startLine: start,
      endLine: end !== null && start !== null && end >= start ? end : start,
      severity: severityOf(extra.severity),
      message: text(extra.message) ?? "Semgrep matched a rule.",
      match: { kind: "code", text: text(extra.lines, 65536) ?? text(extra.message) ?? ruleId },
    });
  }
  const skippedPaths: string[] = [];
  const errors: string[] = [];
  for (const entry of Array.isArray(value.errors) ? value.errors : []) {
    const path = skippedFrom(entry);
    if (path) skippedPaths.push(path);
    if (isRecord(entry) && typeof entry.message === "string" && entry.message.length > 0)
      errors.push(entry.message.slice(0, 500));
  }
  const paths = isRecord(value.paths) ? value.paths : {};
  for (const entry of Array.isArray(paths.skipped) ? paths.skipped : []) {
    const path = skippedFrom(entry);
    if (path) skippedPaths.push(path);
  }
  const scannedPaths: string[] = [];
  for (const entry of Array.isArray(paths.scanned) ? paths.scanned : []) {
    const path = skippedFrom(entry);
    if (path) scannedPaths.push(path);
  }
  return {
    ok: true,
    unreadable,
    version: text(value.version, 64),
    alerts,
    skippedPaths,
    scannedPaths,
    errors,
  };
};

/** Rules in this review cover these languages only. Other snapshot files are outside that scope. */
const SUPPORTED_EXTENSIONS = new Set(["cjs", "cts", "js", "jsx", "mjs", "mts", "ts", "tsx"]);

const relativeSnapshotPath = (raw: string): string | null => {
  const path = raw.replaceAll("\\", "/");
  const relative = path.startsWith("/snapshot/") ? path.slice("/snapshot/".length) : path;
  return relative.startsWith("/") ? null : relative;
};

/**
 * Files Semgrep did not report. A non-empty `paths.scanned` list is the
 * scanner's own account of supported files. Other extensions are never
 * treated as scanned just because they are absent from that list.
 */
export const scopeLimitation = (
  snapshotFiles: Iterable<string>,
  report: Pick<ParsedReport, "alerts" | "scannedPaths" | "skippedPaths">,
): { readonly outsideScope: readonly string[]; readonly supportedUnscanned: readonly string[] } => {
  const covered = new Set<string>();
  for (const path of [
    ...report.scannedPaths,
    ...report.skippedPaths,
    ...report.alerts.map((alert) => alert.path),
  ]) {
    const relative = relativeSnapshotPath(path);
    if (relative) covered.add(relative);
  }
  const outsideScope: string[] = [];
  const supportedUnscanned: string[] = [];
  for (const file of snapshotFiles) {
    const extension = file.includes(".") ? file.slice(file.lastIndexOf(".") + 1).toLowerCase() : "";
    if (!SUPPORTED_EXTENSIONS.has(extension)) outsideScope.push(file);
    else if (report.scannedPaths.length > 0 && !covered.has(file)) supportedUnscanned.push(file);
  }
  return { outsideScope, supportedUnscanned };
};
