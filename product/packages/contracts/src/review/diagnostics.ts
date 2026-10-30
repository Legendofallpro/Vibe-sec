import * as Schema from "effect/Schema";
import { PositiveInt } from "../baseSchemas.ts";
import { ArtifactId, ObservationId, SnapshotId } from "./contracts.ts";

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const imageDigest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/));
const bounded = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum));
/** Snapshot-relative path. Absolute paths and parent segments are not alert locations. */
const snapshotPath = bounded(1024).check(
  Schema.makeFilter(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      !value.includes("\0") &&
      value.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
  ),
);

export const DiagnosticTool = Schema.Literals(["semgrep-ce", "osv-scanner"]);
export type DiagnosticTool = typeof DiagnosticTool.Type;
export const DiagnosticOutcome = Schema.Literals([
  "completed",
  "partial",
  "failed",
  "timeout",
  "cancelled",
]);
export type DiagnosticOutcome = typeof DiagnosticOutcome.Type;
export const DiagnosticSeverity = Schema.Literals(["low", "medium", "high", "critical", "unknown"]);
export type DiagnosticSeverity = typeof DiagnosticSeverity.Type;

export const DiagnosticRequest = Schema.Struct({
  snapshotId: SnapshotId,
  tool: DiagnosticTool,
  configurationDigest: digest,
  advisoryDigest: Schema.NullOr(digest),
});
export type DiagnosticRequest = typeof DiagnosticRequest.Type;

export const DiagnosticAlert = Schema.Struct({
  tool: DiagnosticTool,
  ruleId: bounded(256),
  path: snapshotPath,
  startLine: Schema.NullOr(PositiveInt),
  endLine: Schema.NullOr(PositiveInt),
  severity: DiagnosticSeverity,
  message: bounded(8192),
  fingerprint: digest,
  rawArtifactId: ArtifactId,
});
export type DiagnosticAlert = typeof DiagnosticAlert.Type;

export const DiagnosticObservation = Schema.Struct({
  id: ObservationId,
  request: DiagnosticRequest,
  toolVersion: bounded(64),
  imageDigest,
  outcome: DiagnosticOutcome,
  alerts: Schema.Array(DiagnosticAlert).check(Schema.isMaxLength(1000)),
  skippedPaths: Schema.Array(snapshotPath).check(Schema.isMaxLength(1000)),
  errors: Schema.Array(bounded(2000)).check(Schema.isMaxLength(32)),
  artifactIds: Schema.Array(ArtifactId).check(Schema.isMaxLength(8)),
});
export type DiagnosticObservation = typeof DiagnosticObservation.Type;

/** A scanner alert handed to investigation. It is not a finding and cannot be reported as one. */
export const DiagnosticLead = Schema.Struct({
  kind: Schema.Literal("scanner-lead"),
  alert: DiagnosticAlert,
});
export type DiagnosticLead = typeof DiagnosticLead.Type;

export const DiagnosticPin = Schema.Struct({
  tool: DiagnosticTool,
  imageDigest,
  toolVersion: bounded(64),
  ruleSetDigest: Schema.NullOr(digest),
  configurationDigest: digest,
  license: bounded(128),
  noticePaths: Schema.Array(bounded(256)).check(Schema.isMaxLength(16)),
  dataSource: Schema.NullOr(bounded(512)),
});
export type DiagnosticPin = typeof DiagnosticPin.Type;

export const AdvisoryInputEvent = Schema.Struct({
  sourceId: bounded(128),
  previousDigest: Schema.NullOr(digest),
  digest,
  refreshedAt: bounded(64),
});
export type AdvisoryInputEvent = typeof AdvisoryInputEvent.Type;

export const AdvisoryRefreshResult = Schema.Struct({
  digest: Schema.NullOr(digest),
  refreshedAt: Schema.NullOr(bounded(64)),
  error: Schema.NullOr(bounded(2000)),
  event: Schema.NullOr(AdvisoryInputEvent),
}).check(
  Schema.makeFilter(
    (value) =>
      (value.error === null || value.event === null) &&
      (value.event === null ||
        (value.digest === value.event.digest && value.refreshedAt === value.event.refreshedAt)),
  ),
);
export type AdvisoryRefreshResult = typeof AdvisoryRefreshResult.Type;
