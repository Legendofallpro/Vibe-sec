import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as P from "./inputPreparation.ts";

const selection = {
  mode: "trusted-static-host-v1",
  installationId: "synthetic-installation",
  rulesId: "synthetic-rules",
  modelInputPolicy: "closed-model-text-v1",
  trustAcknowledgement: {
    contractId: "trusted-host-secret-preparation-v1",
    contractDigest: "a".repeat(64),
  },
};
it("preparation selection and origin contracts reject open or malformed evidence", () => {
  const decode = Schema.decodeUnknownSync(P.SecretPreparationSelectionV1);
  expect(decode(selection)).toEqual(selection);
  for (const invalid of [
    { ...selection, mode: "host" },
    { ...selection, raw: "secret" },
    { ...selection, installationId: "../path" },
    { ...selection, trustAcknowledgement: "acknowledged" },
    { ...selection, trustAcknowledgement: { ...selection.trustAcknowledgement, extra: true } },
    {
      ...selection,
      trustAcknowledgement: { ...selection.trustAcknowledgement, contractDigest: "A".repeat(64) },
    },
  ])
    expect(() => decode(invalid)).toThrow();
  const origin = Schema.decodeUnknownSync(P.PreparationOriginV1);
  expect(origin({ kind: "requirement", requirementIndex: 0, field: "text" })).toEqual({
    kind: "requirement",
    requirementIndex: 0,
    field: "text",
  });
  for (const invalid of [
    { kind: "requirement", requirementIndex: -1, field: "text" },
    { kind: "requirement", requirementIndex: 0, field: "digest" },
    {
      kind: "source",
      snapshotId: "snapshot",
      artifactId: null,
      fileDigest: "a".repeat(64),
      field: "data",
    },
    { kind: "task-text", taskId: "task", field: "raw/path" },
    { kind: "artifact", artifactId: "artifact", field: "x".repeat(257) },
    { kind: "artifact", artifactId: "artifact", field: "text", path: "/raw" },
  ])
    expect(() => origin(invalid)).toThrow();
});
it("preparation span and body contracts retain only bounded closed metadata", () => {
  const span = Schema.decodeUnknownSync(P.SecretSpan);
  expect(span({ startByte: 0, endByte: 1, reason: "known-credential", ruleId: null })).toEqual({
    startByte: 0,
    endByte: 1,
    reason: "known-credential",
    ruleId: null,
  });
  expect(
    span({ startByte: 0, endByte: 1, reason: "scanner-match", ruleId: null }).ruleId,
  ).toBeNull();
  expect(
    span({ startByte: 0, endByte: 1, reason: "detected-value", ruleId: "retained-rule" }).ruleId,
  ).toBe("retained-rule");
  for (const invalid of [
    { startByte: -1, endByte: 1, reason: "scanner-match", ruleId: "rule" },
    { startByte: 1, endByte: 1, reason: "scanner-match", ruleId: "rule" },
    { startByte: 0, endByte: Number.MAX_SAFE_INTEGER + 1, reason: "scanner-match", ruleId: "rule" },
    { startByte: 0, endByte: 1, reason: "raw", ruleId: null },
    { startByte: 0, endByte: 1, reason: "scanner-match", ruleId: "../raw-path" },
  ])
    expect(() => span(invalid)).toThrow();
  const decode = Schema.decodeUnknownSync(P.ProviderBodyViewV1);
  const body = {
    schemaVersion: 1,
    id: "body",
    reviewId: "review",
    taskId: "task",
    selection: "responses",
    selectedConnectionId: "connection",
    executionId: "execution",
    configurationDigest: "a".repeat(64),
    policyDigest: "b".repeat(64),
    bodyDigest: "c".repeat(64),
    serializedBytes: 1,
    observationIds: [],
  };
  expect(decode(body)).toEqual(body);
  for (const invalid of [
    { ...body, body: "raw body" },
    { ...body, selectedConnectionId: "../connection" },
    { ...body, selection: "native" },
    { ...body, serializedBytes: 1024 * 1024 + 1 },
    { ...body, observationIds: Array.from({ length: 4097 }, (_, index) => `observation-${index}`) },
  ])
    expect(() => decode(invalid)).toThrow();
});

it("preparation observation and text contracts enforce serialized bounds and omit raw producer fields", () => {
  const decode = Schema.decodeUnknownSync(P.SecretPreparationObservationV1);
  const record = {
    schemaVersion: 1,
    id: "observation",
    reviewId: "review",
    taskId: null,
    materialId: "material",
    origin: { kind: "requirement", requirementIndex: 0, field: "text" },
    rawDigest: "a".repeat(64),
    originalBytes: 1,
    scannerInputDigest: null,
    viewArtifactId: null,
    viewDigest: null,
    state: "withheld",
    selection,
    configurationDigest: "b".repeat(64),
    policyDigest: "c".repeat(64),
    provenance: {
      installationId: null,
      protocolId: null,
      toolSourceRef: null,
      toolVersion: null,
      executableDigest: null,
      rulesId: "synthetic-rules",
      rulesDigest: null,
      imageDigest: null,
      containment: "unavailable",
      network: "unavailable",
      qualificationEvidenceId: null,
    },
    process: {
      exitCode: null,
      termination: "not-started",
      stdoutBytes: 0,
      stderrBytes: 0,
      truncated: false,
    },
    spans: [],
    mapping: "none",
    reasons: ["scanner-unavailable"],
    limitations: [],
  };
  expect(decode(record)).toEqual(record);
  expect(
    decode({ ...record, process: { ...record.process, stdoutBytes: 262145 } }).process.stdoutBytes,
  ).toBe(262145);
  for (const invalid of [
    { ...record, Match: "raw" },
    { ...record, provenance: { ...record.provenance, toolVersion: "raw\nversion" } },
    { ...record, process: { ...record.process, stderr: "raw" } },
    { ...record, process: { ...record.process, stdoutBytes: Number.MAX_SAFE_INTEGER + 1 } },
    { ...record, origin: { ...record.origin, rawPath: "/private" } },
    {
      ...record,
      spans: Array.from({ length: 4096 }, (_, index) => ({
        startByte: index,
        endByte: index + 1,
        reason: "scanner-match",
        ruleId: "r".repeat(256),
      })),
    },
  ])
    expect(() => decode(invalid)).toThrow();
  const decodeView = Schema.decodeUnknownSync(P.SecretPreparationViewV1);
  const textView = {
    schemaVersion: 1,
    reviewId: "review",
    observationId: "observation",
    origin: record.origin,
    rawDigest: record.rawDigest,
    scannerInputDigest: null,
    viewDigest: null,
    text: "a".repeat(65536),
    state: "prepared",
    reasons: [],
    limitations: [],
  };
  expect(decodeView(textView).text?.length).toBe(65536);
  expect(() => decodeView({ ...textView, text: "界".repeat(21846) })).toThrow();
  expect(() => decodeView({ ...textView, exception: "raw" })).toThrow();
});
