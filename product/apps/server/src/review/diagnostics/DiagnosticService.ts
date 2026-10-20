import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as D from "../../../../../packages/contracts/src/review/diagnostics.ts";
import * as Advisory from "./AdvisoryStore.ts";
import * as Osv from "./OsvAdapter.ts";
import * as Semgrep from "./SemgrepAdapter.ts";
import type { ParsedReport, RawAlert } from "./SemgrepAdapter.ts";
import { containsKnownSecret, maskKnownText } from "./SecretMask.ts";

/**
 * Runs one pinned scanner against one snapshot.
 *
 * A finished run is `completed` only when the tool actually scanned the
 * snapshot. Skipped files, a missing lockfile, or exit 128 from OSV are
 * `partial`. A parser error, a missing pin, or a missing advisory database
 * is `failed`, even when the alert list is empty.
 *
 * Alerts returned here are leads. `leadsForInvestigation` is the handoff to
 * the investigation role. Nothing in this module writes a finding.
 */

export interface ContainerRequest {
  readonly tool: D.DiagnosticTool;
  /** Image the caller must start. A mismatch with the pin fails the run. */
  readonly imageDigest: string;
  /** Program and arguments. The first item is the executable. */
  readonly argv: readonly string[];
  /** Scans never get a network. Advisory refresh is a separate step. */
  readonly network: "none";
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
}
export interface ContainerResult {
  readonly tool: D.DiagnosticTool;
  readonly exitCode: number | null;
  readonly termination: "exited" | "timeout" | "cancelled";
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly toolVersion: string;
  readonly imageDigest: string;
}

/** Starts and stops one container. The service closes only the container this returns. */
export class DiagnosticContainers extends Context.Service<
  DiagnosticContainers,
  {
    readonly run: (request: ContainerRequest) => Effect.Effect<ContainerResult, C.ReviewError>;
  }
>()("t3/review/diagnostics/DiagnosticService/DiagnosticContainers") {}

/** Snapshot-relative paths the reviewed tree actually contains. */
export class SnapshotFiles extends Context.Service<
  SnapshotFiles,
  {
    readonly list: (
      snapshotId: C.SnapshotId,
    ) => Effect.Effect<ReadonlyArray<{ readonly path: string }>, C.ReviewError>;
  }
>()("t3/review/diagnostics/DiagnosticService/SnapshotFiles") {}

/**
 * Secret strings already found for this review.
 * Production wiring should pass the open SecretPreparation vocabulary.
 * That read method is not exported yet; see the handoff.
 */
export class KnownSecrets extends Context.Service<
  KnownSecrets,
  {
    readonly list: () => Effect.Effect<ReadonlyArray<string>, C.ReviewError>;
  }
>()("t3/review/diagnostics/DiagnosticService/KnownSecrets") {}

/** Image, tool version, and rule digest recorded in diagnostics.lock.json. */
export class DiagnosticPins extends Context.Service<
  DiagnosticPins,
  {
    readonly get: (tool: D.DiagnosticTool) => Effect.Effect<D.DiagnosticPin | null, C.ReviewError>;
  }
>()("t3/review/diagnostics/DiagnosticService/DiagnosticPins") {}

/** Sanitized scanner stdout and stderr. The raw container text is not stored. */
export class DiagnosticArtifacts extends Context.Service<
  DiagnosticArtifacts,
  {
    readonly put: (artifact: {
      readonly id: string;
      readonly content: C.JsonObject;
    }) => Effect.Effect<C.ArtifactId, C.ReviewError>;
    readonly read: (id: C.ArtifactId) => Effect.Effect<C.JsonObject | null, C.ReviewError>;
  }
>()("t3/review/diagnostics/DiagnosticService/DiagnosticArtifacts") {}

export { AdvisoryCache } from "./AdvisoryStore.ts";

const LOCKFILE_NAMES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock"]);
const UNPINNED_IMAGE = `sha256:${"0".repeat(64)}`;
const OUTPUT_LIMIT = 1024 * 1024;
const SNAPSHOT_ROOT = "/snapshot/";

export class DiagnosticService extends Context.Service<
  DiagnosticService,
  {
    readonly run: (
      request: D.DiagnosticRequest,
      remaining: C.ReviewLimits,
      signal: AbortSignal,
    ) => Effect.Effect<D.DiagnosticObservation, C.ReviewError>;
  }
>()("t3/review/diagnostics/DiagnosticService") {}

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeObservation = Schema.decodeUnknownSync(D.DiagnosticObservation);
const isLockfile = (path: string) => LOCKFILE_NAMES.has(path.split("/").at(-1) ?? "");

type MappedPath =
  | { readonly kind: "mapped"; readonly path: string }
  | { readonly kind: "skipped"; readonly path: string }
  | { readonly kind: "rejected" };

/**
 * Turn a tool path into a snapshot-relative path.
 * `/snapshot/src/app.ts` is inside the mounted tree. `../` and other
 * absolute paths are rejected and are not copied into the observation.
 */
const classifyPath = (raw: string, files: ReadonlySet<string>): MappedPath => {
  const slashes = raw.replaceAll("\\", "/");
  const relative = slashes.startsWith(SNAPSHOT_ROOT)
    ? slashes.slice(SNAPSHOT_ROOT.length)
    : slashes;
  const parts = relative.split("/");
  const leavesTheSnapshot =
    relative.startsWith("/") || parts.some((part) => part === "" || part === "." || part === "..");
  if (leavesTheSnapshot) return { kind: "rejected" };
  if (files.has(relative)) return { kind: "mapped", path: relative };
  return { kind: "skipped", path: relative };
};

/** Investigation input. A lead is not a Candidate and not a finding. */
export const leadsForInvestigation = (
  observation: D.DiagnosticObservation,
): readonly D.DiagnosticLead[] =>
  observation.alerts.map((alert) => ({ kind: "scanner-lead" as const, alert }));

/** Text that may be shown to a model. It contains leads only, never the raw tool log. */
export const modelInputText = (observation: D.DiagnosticObservation): string =>
  JSON.stringify(leadsForInvestigation(observation));

const fingerprintFor = (tool: D.DiagnosticTool, alert: RawAlert, path: string): string => {
  // Line numbers are omitted on purpose. A comment-only edit is stripped
  // before hashing so it does not look like a new alert.
  if (alert.match.kind === "code") {
    return Semgrep.fingerprint([
      tool,
      alert.ruleId,
      path,
      Semgrep.normalizeMatch(alert.match.text),
    ]);
  }
  return Semgrep.fingerprint([tool, alert.ruleId, path, alert.match.name, alert.match.version]);
};

const alertsFrom = (
  tool: D.DiagnosticTool,
  parsed: ParsedReport,
  files: ReadonlySet<string>,
  knownSecrets: readonly string[],
  artifactId: C.ArtifactId,
) => {
  const skipped = new Set<string>();
  let rejected = false;
  const noteSkipped = (raw: string) => {
    const mapped = classifyPath(raw, files);
    if (mapped.kind === "rejected") rejected = true;
    else skipped.add(mapped.path);
  };
  for (const path of parsed.skippedPaths) noteSkipped(path);

  const alerts: D.DiagnosticAlert[] = [];
  for (const alert of parsed.alerts) {
    const mapped = classifyPath(alert.path, files);
    if (mapped.kind !== "mapped") {
      if (mapped.kind === "skipped") skipped.add(mapped.path);
      else rejected = true;
      continue;
    }
    const message = maskKnownText(alert.message, knownSecrets).slice(0, 8192);
    if (!message || containsKnownSecret(message, knownSecrets)) {
      rejected = true;
      continue;
    }
    alerts.push({
      tool,
      ruleId: alert.ruleId,
      path: mapped.path,
      startLine: alert.startLine,
      endLine: alert.endLine,
      severity: alert.severity,
      message,
      fingerprint: fingerprintFor(tool, alert, mapped.path),
      rawArtifactId: artifactId,
    });
  }
  return { alerts, skipped: [...skipped], rejected };
};

/**
 * Semgrep is started without `--error`, so findings stay on exit 0.
 * Exit 1 is therefore a failure, not "findings found".
 * OSV exit 1 means vulnerabilities. Exit 128 means the tool saw no packages
 * and must not be reported as a clean scan.
 */
const decideOutcome = (
  tool: D.DiagnosticTool,
  exitCode: number | null,
  parsed: ParsedReport,
  alertCount: number,
  coverageGap: boolean,
): D.DiagnosticOutcome => {
  if (tool === "osv-scanner" && exitCode === Osv.OSV_EXIT.noPackages) return "partial";
  if (!parsed.ok) return "failed";
  if (tool === "semgrep-ce" && exitCode !== 0) return "failed";
  if (tool === "osv-scanner") {
    if (exitCode === Osv.OSV_EXIT.vulnerabilities && alertCount === 0) return "failed";
    if (exitCode === Osv.OSV_EXIT.clean && alertCount > 0) return "partial";
    if (exitCode !== Osv.OSV_EXIT.clean && exitCode !== Osv.OSV_EXIT.vulnerabilities)
      return "failed";
  }
  return coverageGap ? "partial" : "completed";
};

const make = Effect.gen(function* () {
  const containers = yield* DiagnosticContainers;
  const snapshots = yield* SnapshotFiles;
  const secrets = yield* KnownSecrets;
  const pins = yield* DiagnosticPins;
  const artifacts = yield* DiagnosticArtifacts;
  const advisories = yield* Advisory.AdvisoryCache;

  // Every stored string is masked first. If a known spelling is still present,
  // the observation is replaced with a short failure and no tool text.
  const publish = (input: {
    readonly request: D.DiagnosticRequest;
    readonly toolVersion: string;
    readonly imageDigest: string;
    readonly outcome: D.DiagnosticOutcome;
    readonly alerts?: readonly D.DiagnosticAlert[];
    readonly skippedPaths?: readonly string[];
    readonly errors?: readonly string[];
    readonly artifactIds?: readonly C.ArtifactId[];
    readonly knownSecrets: readonly string[];
  }) => {
    const errors = (input.errors ?? [])
      .map((error) => maskKnownText(error, input.knownSecrets))
      .slice(0, 32);
    const observation = decodeObservation({
      id: `diagnostic-${hash(`${input.request.tool}:${input.request.snapshotId}:${input.outcome}:${errors.join("\n")}:${(input.alerts ?? []).length}`)}`,
      request: input.request,
      toolVersion: input.toolVersion,
      imageDigest: input.imageDigest,
      outcome: input.outcome,
      alerts: input.alerts ?? [],
      skippedPaths: input.skippedPaths ?? [],
      errors,
      artifactIds: input.artifactIds ?? [],
    });
    const visible = JSON.stringify({ observation, model: modelInputText(observation) });
    if (!containsKnownSecret(visible, input.knownSecrets)) return Effect.succeed(observation);
    return Effect.succeed(
      decodeObservation({
        id: `diagnostic-redacted-${hash(input.request.snapshotId)}`,
        request: input.request,
        toolVersion: "redacted",
        imageDigest: UNPINNED_IMAGE,
        outcome: "failed",
        alerts: [],
        skippedPaths: [],
        errors: ["Scanner output still contained a known secret after masking."],
        artifactIds: [],
      }),
    );
  };

  const stop = (
    request: D.DiagnosticRequest,
    outcome: D.DiagnosticOutcome,
    error: string,
    pin: D.DiagnosticPin | null,
    knownSecrets: readonly string[],
  ) =>
    publish({
      request,
      toolVersion: pin?.toolVersion ?? "unpinned",
      imageDigest: pin?.imageDigest ?? UNPINNED_IMAGE,
      outcome,
      errors: [error],
      knownSecrets,
    });

  const run = (request: D.DiagnosticRequest, remaining: C.ReviewLimits, signal: AbortSignal) =>
    Effect.gen(function* () {
      const knownSecrets = yield* secrets.list();
      if (signal.aborted) {
        return yield* stop(
          request,
          "cancelled",
          "The diagnostic run was cancelled.",
          null,
          knownSecrets,
        );
      }

      const pin = yield* pins.get(request.tool);
      const pinMatches =
        pin !== null &&
        pin.tool === request.tool &&
        pin.configurationDigest === request.configurationDigest;
      if (!pinMatches) {
        return yield* stop(request, "failed", "The diagnostic pin is missing.", pin, knownSecrets);
      }

      const files = new Set((yield* snapshots.list(request.snapshotId)).map((file) => file.path));
      const lockfiles = [...files].filter(isLockfile).sort();
      if (request.tool === "osv-scanner") {
        // package.json without a lockfile is not evidence that dependencies are safe.
        if (lockfiles.length === 0) {
          return yield* stop(
            request,
            "partial",
            "No lockfile was found. package.json alone is not a scan.",
            pin,
            knownSecrets,
          );
        }
        const cached = yield* advisories.read(Advisory.OSV_NPM_SOURCE);
        if (cached.digest === null) {
          return yield* stop(
            request,
            "failed",
            "The advisory database is missing.",
            pin,
            knownSecrets,
          );
        }
        if (request.advisoryDigest !== cached.digest) {
          return yield* stop(
            request,
            "failed",
            "The advisory digest does not match the cached database.",
            pin,
            knownSecrets,
          );
        }
      }

      const result = yield* containers.run({
        tool: request.tool,
        imageDigest: pin.imageDigest,
        argv: request.tool === "semgrep-ce" ? Semgrep.semgrepArgv() : Osv.osvArgv(lockfiles),
        network: "none",
        timeoutMs: Math.min(remaining.jobMs, remaining.taskMs, remaining.checkMs),
        signal,
      });
      if (result.termination === "timeout") {
        return yield* stop(request, "timeout", "The diagnostic run timed out.", pin, knownSecrets);
      }
      if (result.termination === "cancelled" || signal.aborted) {
        return yield* stop(
          request,
          "cancelled",
          "The diagnostic run was cancelled.",
          pin,
          knownSecrets,
        );
      }
      if (result.imageDigest !== pin.imageDigest || result.toolVersion !== pin.toolVersion) {
        return yield* stop(
          request,
          "failed",
          "The container identity does not match the diagnostic pin.",
          pin,
          knownSecrets,
        );
      }

      const parsed =
        request.tool === "semgrep-ce"
          ? Semgrep.parseSemgrep(result.stdout)
          : Osv.parseOsv(result.stdout);
      if (parsed.version !== null && parsed.version !== pin.toolVersion) {
        return yield* stop(
          request,
          "failed",
          "The scanner version does not match the diagnostic pin.",
          pin,
          knownSecrets,
        );
      }

      const stdout = maskKnownText(result.stdout, knownSecrets);
      const stderr = maskKnownText(result.stderr, knownSecrets);
      const storedText = JSON.stringify({ stdout, stderr });
      if (
        containsKnownSecret(storedText, knownSecrets) ||
        Buffer.byteLength(storedText) > OUTPUT_LIMIT
      ) {
        return yield* stop(
          request,
          "failed",
          "Scanner output could not be stored inside its limit.",
          pin,
          knownSecrets,
        );
      }
      const artifactId = yield* artifacts.put({
        id: `diagnostic-raw-${hash(storedText)}`,
        content: { tool: request.tool, stdout, stderr },
      });

      const collected = alertsFrom(request.tool, parsed, files, knownSecrets, artifactId);
      const outcome = decideOutcome(
        request.tool,
        result.exitCode,
        parsed,
        collected.alerts.length,
        collected.skipped.length > 0 || collected.rejected || result.truncated,
      );
      // A failed parse is not a clean zero-alert report, so its alerts are dropped.
      const keepDetails = outcome !== "failed";
      const errors = [
        ...(outcome === "failed" && result.exitCode !== 0 && result.exitCode !== null
          ? [`The scanner exited with code ${result.exitCode}.`]
          : []),
        ...(outcome === "failed" && !parsed.ok
          ? ["The scanner did not return a JSON report."]
          : []),
        ...(outcome === "partial" && result.exitCode === Osv.OSV_EXIT.noPackages
          ? ["OSV-Scanner found no package sources."]
          : []),
        ...(keepDetails ? parsed.errors : []),
        ...(keepDetails && collected.rejected
          ? ["A scanner path could not be mapped to the snapshot."]
          : []),
        ...(keepDetails && stderr.trim().length > 0 ? [stderr.trim().slice(0, 500)] : []),
      ];
      return yield* publish({
        request,
        toolVersion: pin.toolVersion,
        imageDigest: pin.imageDigest,
        outcome,
        alerts: keepDetails ? collected.alerts : [],
        skippedPaths: keepDetails ? collected.skipped : [],
        errors,
        artifactIds: [artifactId],
        knownSecrets,
      });
    });

  return DiagnosticService.of({ run });
});

export const layer = Layer.effect(DiagnosticService, make);
