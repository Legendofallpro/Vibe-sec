import type { ParsedReport, RawAlert } from "./SemgrepAdapter.ts";
import { parseJson, severityOf } from "./SemgrepAdapter.ts";

/**
 * Exit codes read from osv-scanner v2.7.0 `cmd/osv-scanner/internal/cmd/run.go`.
 *
 * | code | meaning                                      |
 * | 0    | no vulnerabilities                           |
 * | 1    | ErrVulnerabilitiesFound                      |
 * | 127  | generic error after the log handler errored  |
 * | 128  | ErrNoPackagesFound                           |
 * | 129  | ErrAPIFailed                                 |
 * | 130  | invalid config                               |
 *
 * Any other code is unknown and the run is failed.
 */
export const OSV_EXIT = {
  clean: 0,
  vulnerabilities: 1,
  generalError: 127,
  noPackages: 128,
  apiFailed: 129,
  invalidConfig: 130,
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, maximum = 1024): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= maximum ? value : null;

/**
 * Offline scan of the lockfiles we were given.
 * The binary is `/osv-scanner` in the pinned image; it is not on `PATH`.
 * `--offline-vulnerabilities` reads `$HOME/.cache/osv-scalibr`. The container
 * mounts our zip there and has no network. package.json is never passed here.
 */
export const osvArgv = (lockfiles: readonly string[]): readonly string[] => [
  "/osv-scanner",
  "scan",
  "source",
  "--offline",
  "--offline-vulnerabilities",
  "--format",
  "json",
  ...lockfiles.flatMap((path) => ["--lockfile", `/snapshot/${path}`]),
];

/** One alert per advisory id. The lockfile path is mapped to the snapshot later. */
export const parseOsv = (stdout: string): ParsedReport => {
  const value = parseJson(stdout);
  if (!isRecord(value) || !Array.isArray(value.results))
    return { ok: false, unreadable: 0, version: null, alerts: [], skippedPaths: [], scannedPaths: [], errors: [] };
  const alerts: RawAlert[] = [];
  let unreadable = 0;
  for (const result of value.results) {
    if (!isRecord(result)) {
      unreadable += 1;
      continue;
    }
    const source = isRecord(result.source) ? result.source : {};
    const path = text(source.path) ?? "";
    if (!Array.isArray(result.packages)) {
      unreadable += 1;
      continue;
    }
    for (const item of result.packages) {
      if (!isRecord(item) || !isRecord(item.package)) {
        unreadable += 1;
        continue;
      }
      const name = text(item.package.name, 256);
      const version = text(item.package.version, 128);
      if (!name || !version || path.length === 0) {
        unreadable += 1;
        continue;
      }
      if (!Array.isArray(item.vulnerabilities)) {
        unreadable += 1;
        continue;
      }
      for (const vulnerability of item.vulnerabilities) {
        if (!isRecord(vulnerability)) {
          unreadable += 1;
          continue;
        }
        const ruleId = text(vulnerability.id, 256);
        if (!ruleId) {
          unreadable += 1;
          continue;
        }
        const specific = isRecord(vulnerability.database_specific)
          ? vulnerability.database_specific.severity
          : undefined;
        alerts.push({
          ruleId,
          path,
          startLine: null,
          endLine: null,
          severity: severityOf(specific),
          message: text(vulnerability.summary, 8192) ?? `${name}@${version} matches ${ruleId}.`,
          match: { kind: "package", name, version },
        });
      }
    }
  }
  return { ok: true, unreadable, version: null, alerts, skippedPaths: [], scannedPaths: [], errors: [] };
};
