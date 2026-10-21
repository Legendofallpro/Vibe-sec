import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Option, Schema } from "effect";
import * as D from "../../../../../packages/contracts/src/review/diagnostics.ts";
import * as Advisory from "./AdvisoryStore.ts";
import * as Osv from "./OsvAdapter.ts";
import * as Semgrep from "./SemgrepAdapter.ts";
import type { ParsedReport, RawAlert } from "./SemgrepAdapter.ts";
import type { SealText, SealedText } from "./SecretMask.ts";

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
  /** Version recorded for that image. The result must report this same version. */
  readonly toolVersion: string;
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

/**
 * Production ports are supplied by the owner. They must not add a second
 * scheduler or a second container allowance.
 *
 * DiagnosticContainers borrows one existing ExecutionCapacity lease, mounts the
 * snapshot, rules and advisory database read-only, sets network to none, and
 * stops only the container it created. The deadline is the smallest of the
 * remaining job, task and check budgets, and the abort signal cancels it.
 * SnapshotFiles lists only files inside the review's snapshot.
 * DiagnosticPins loads diagnostics.lock.json and rejects a missing digest.
 * DiagnosticArtifacts stores immutable evidence for that snapshot. A second
 * put with the same id and different content is a failure, not an overwrite.
 * AdvisoryCache.read returns a digest only after hashing the database bytes.
 * Refresh is a separate call and is never made from a scan.
 */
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
 * Review-bound output seal supplied by the owner from the open preparation session.
 * Call it after the scanner returns, so it sees secrets discovered during the scan.
 * Paths and rule ids that contain a secret come back null and must be dropped.
 * Do not star them: that would name a different file or rule.
 */
export class DiagnosticOutputSeal extends Context.Service<
  DiagnosticOutputSeal,
  {
    readonly seal: <A>(
      snapshotId: C.SnapshotId,
      text: SealText,
      admit: (sealed: SealedText) => Effect.Effect<A, C.ReviewError>,
    ) => Effect.Effect<A, C.ReviewError>;
  }
>()("t3/review/diagnostics/DiagnosticService/DiagnosticOutputSeal") {}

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

/**
 * Stores the observation and its leads or coverage.
 * The service calls this inside the preparation permit, before that permit drops.
 */
export class DiagnosticPublication extends Context.Service<
  DiagnosticPublication,
  {
    readonly record: (observation: D.DiagnosticObservation) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/diagnostics/DiagnosticService/DiagnosticPublication") {}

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
/** Stable JSON so two equal results hash to the same observation id. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([left], [right]) =>
            left.localeCompare(right),
          ),
        )
      : item,
  );
const decodeObservation = Schema.decodeUnknownEffect(D.DiagnosticObservation);
const decodeArtifactId = Schema.decodeUnknownEffect(C.ArtifactId);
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
  sealed: SealedText,
  artifactId: C.ArtifactId,
) => {
  const skipped = new Set<string>();
  let rejected = false;
  let withheld = false;
  const noteSkipped = (raw: string | null) => {
    if (raw === null) {
      withheld = true;
      return;
    }
    const mapped = classifyPath(raw, files);
    if (mapped.kind === "rejected") rejected = true;
    else skipped.add(mapped.path);
  };
  sealed.paths.slice(parsed.alerts.length).forEach(noteSkipped);

  const alerts: D.DiagnosticAlert[] = [];
  parsed.alerts.forEach((alert, index) => {
    const sealedPath = sealed.paths[index] ?? null;
    const sealedRule = sealed.ruleIds[index] ?? null;
    if (sealedPath === null || sealedRule === null) {
      withheld = true;
      return;
    }
    const mapped = classifyPath(sealedPath, files);
    if (mapped.kind !== "mapped") {
      if (mapped.kind === "skipped") skipped.add(mapped.path);
      else rejected = true;
      return;
    }
    const message = (sealed.messages[index] ?? "").slice(0, 8192);
    if (message.length === 0) {
      rejected = true;
      return;
    }
    alerts.push({
      tool,
      ruleId: sealedRule,
      path: mapped.path,
      startLine: alert.startLine,
      endLine: alert.endLine,
      severity: alert.severity,
      message,
      fingerprint: fingerprintFor(tool, alert, mapped.path),
      rawArtifactId: artifactId,
    });
  });
  return { alerts, skipped: [...skipped], rejected, withheld };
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
  const incomplete = coverageGap || parsed.unreadable > 0 || parsed.errors.length > 0;
  return incomplete ? "partial" : "completed";
};

const make = Effect.gen(function* () {
  const containers = yield* DiagnosticContainers;
  const snapshots = yield* SnapshotFiles;
  const outputSeal = yield* DiagnosticOutputSeal;
  const pins = yield* DiagnosticPins;
  const artifacts = yield* DiagnosticArtifacts;
  const advisories = yield* Advisory.AdvisoryCache;
  const publication = yield* Effect.serviceOption(DiagnosticPublication);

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
  }) =>
    Effect.gen(function* () {
      const alertList = input.alerts ?? [];
      const skippedList = input.skippedPaths ?? [];
      // The contract stores at most 1000 of each. A larger report is partial, not a defect.
      const alerts = alertList.slice(0, 1000);
      const skippedPaths = skippedList.slice(0, 1000);
      const truncated =
        alerts.length !== alertList.length || skippedPaths.length !== skippedList.length;
      const errors = [
        ...(input.errors ?? []),
        ...(truncated ? ["Scanner results were truncated to the observation limit."] : []),
      ].slice(0, 32);
      const outcome = truncated && input.outcome === "completed" ? "partial" : input.outcome;
      const observation = {
        id: `diagnostic-${hash(
          canonical({
            request: input.request,
            outcome,
            errors,
            alerts: alerts.map((alert) => ({
              fingerprint: alert.fingerprint,
              path: alert.path,
              ruleId: alert.ruleId,
              message: alert.message,
            })),
            artifactIds: input.artifactIds ?? [],
          }),
        )}`,
        request: input.request,
        toolVersion: input.toolVersion,
        imageDigest: input.imageDigest,
        outcome,
        alerts,
        skippedPaths,
        errors,
        artifactIds: input.artifactIds ?? [],
      };
      const decoded = yield* decodeObservation(observation).pipe(Effect.option);
      const commit = (value: D.DiagnosticObservation) =>
        Option.isSome(publication) ? publication.value.record(value) : Effect.void;
      if (Option.isSome(decoded)) {
        yield* commit(decoded.value);
        return decoded.value;
      }
      const failed = yield* decodeObservation({
        id: `diagnostic-${hash(canonical({ request: input.request, outcome: "failed" }))}`,
        request: input.request,
        toolVersion: input.toolVersion,
        imageDigest: input.imageDigest,
        outcome: "failed",
        alerts: [],
        skippedPaths: [],
        errors: ["Scanner output could not be stored."],
        artifactIds: [],
      }).pipe(
        Effect.mapError(
          () =>
            new C.ReviewError({
              code: "DIAGNOSTIC_ARTIFACT",
              message: "The diagnostic observation could not be stored.",
              field: null,
              retry: "none",
            }),
        ),
      );
      yield* commit(failed);
      return failed;
    });

  const stop = (
    request: D.DiagnosticRequest,
    outcome: D.DiagnosticOutcome,
    error: string,
    pin: D.DiagnosticPin | null,
  ) =>
    publish({
      request,
      toolVersion: pin?.toolVersion ?? "unpinned",
      imageDigest: pin?.imageDigest ?? UNPINNED_IMAGE,
      outcome,
      errors: [error],
    });

  const run = (request: D.DiagnosticRequest, remaining: C.ReviewLimits, signal: AbortSignal) =>
    Effect.gen(function* () {
      if (signal.aborted) {
        return yield* stop(request, "cancelled", "The diagnostic run was cancelled.", null);
      }

      const pin = yield* pins.get(request.tool);
      const pinMatches =
        pin !== null &&
        pin.tool === request.tool &&
        pin.configurationDigest === request.configurationDigest;
      if (!pinMatches) {
        return yield* stop(request, "failed", "The diagnostic pin is missing.", pin);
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
          );
        }
        const cached = yield* advisories.read(Advisory.OSV_NPM_SOURCE);
        if (cached.digest === null) {
          return yield* stop(request, "failed", "The advisory database is missing.", pin);
        }
        if (request.advisoryDigest !== cached.digest) {
          return yield* stop(
            request,
            "failed",
            "The advisory digest does not match the cached database.",
            pin,
          );
        }
      }

      const result = yield* containers.run({
        tool: request.tool,
        imageDigest: pin.imageDigest,
        toolVersion: pin.toolVersion,
        argv: request.tool === "semgrep-ce" ? Semgrep.semgrepArgv() : Osv.osvArgv(lockfiles),
        network: "none",
        timeoutMs: Math.min(remaining.jobMs, remaining.taskMs, remaining.checkMs),
        signal,
      });
      if (result.termination === "timeout") {
        return yield* stop(request, "timeout", "The diagnostic run timed out.", pin);
      }
      if (result.termination === "cancelled" || signal.aborted) {
        return yield* stop(request, "cancelled", "The diagnostic run was cancelled.", pin);
      }
      if (result.imageDigest !== pin.imageDigest || result.toolVersion !== pin.toolVersion) {
        return yield* stop(
          request,
          "failed",
          "The container identity does not match the diagnostic pin.",
          pin,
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
        );
      }

      // Seal and store before releasing the preparation permit. A secret learned
      // by another fiber waits until this publication has finished.
      return yield* outputSeal.seal(
        request.snapshotId,
        {
          stdout: result.stdout,
          stderr: result.stderr,
          messages: parsed.alerts.map((alert) => alert.message),
          errors: parsed.errors,
          paths: [...parsed.alerts.map((alert) => alert.path), ...parsed.skippedPaths],
          ruleIds: parsed.alerts.map((alert) => alert.ruleId),
        },
        (sealed) =>
          Effect.gen(function* () {
            if (
              !sealed.clean ||
              Buffer.byteLength(sealed.stdout) + Buffer.byteLength(sealed.stderr) > OUTPUT_LIMIT
            ) {
              return yield* stop(
                request,
                "failed",
                sealed.clean
                  ? "Scanner output could not be stored inside its limit."
                  : "Scanner output still contained a known secret after masking.",
                pin,
              );
            }

            const content = {
              snapshotId: request.snapshotId,
              tool: request.tool,
              configurationDigest: request.configurationDigest,
              advisoryDigest: request.advisoryDigest,
              stdout: sealed.stdout,
              stderr: sealed.stderr,
            };
            const artifactKey = `diagnostic-raw-${hash(canonical(content))}`;
            const brandedId = yield* decodeArtifactId(artifactKey).pipe(
              Effect.mapError(
                () =>
                  new C.ReviewError({
                    code: "DIAGNOSTIC_ARTIFACT",
                    message: "The diagnostic artifact id is not valid.",
                    field: null,
                    retry: "none",
                  }),
              ),
            );
            const prior = yield* artifacts.read(brandedId);
            if (prior && canonical(prior) !== canonical(content)) {
              return yield* stop(
                request,
                "failed",
                "Retained diagnostic evidence does not match this result.",
                pin,
              );
            }
            const artifactId = yield* artifacts.put({ id: artifactKey, content });
            const collected = alertsFrom(request.tool, parsed, files, sealed, artifactId);
            const scope =
              request.tool === "semgrep-ce"
                ? Semgrep.scopeLimitation(files, parsed)
                : { outsideScope: [] as readonly string[], supportedUnscanned: [] as readonly string[] };
            const outcome = decideOutcome(
              request.tool,
              result.exitCode,
              parsed,
              collected.alerts.length,
              collected.skipped.length > 0 ||
                collected.rejected ||
                collected.withheld ||
                result.truncated ||
                scope.outsideScope.length > 0 ||
                scope.supportedUnscanned.length > 0,
            );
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
              ...(keepDetails && parsed.unreadable > 0
                ? ["A scanner result could not be read."]
                : []),
              ...(keepDetails ? sealed.errors : []),
              ...(keepDetails && collected.rejected
                ? ["A scanner path could not be mapped to the snapshot."]
                : []),
              ...(keepDetails && collected.withheld
                ? ["A scanner identifier was withheld because it contained protected material."]
                : []),
              ...(keepDetails && scope.outsideScope.length > 0
                ? [
                    "Semgrep rules cover JavaScript and TypeScript only. Other snapshot files are outside that scope.",
                  ]
                : []),
              ...(keepDetails && scope.supportedUnscanned.length > 0
                ? ["A JavaScript or TypeScript file was not in the Semgrep scan."]
                : []),
              ...(keepDetails && sealed.stderr.trim().length > 0
                ? [sealed.stderr.trim().slice(0, 500)]
                : []),
            ];
            return yield* publish({
              request,
              toolVersion: pin.toolVersion,
              imageDigest: pin.imageDigest,
              outcome,
              alerts: keepDetails ? collected.alerts : [],
              skippedPaths: keepDetails
                ? [...collected.skipped, ...scope.supportedUnscanned].slice(0, 1000)
                : [],
              errors,
              artifactIds: [artifactId],
            });
          }),
      );
    });

  return DiagnosticService.of({ run });
});

export const layer = Layer.effect(DiagnosticService, make);
