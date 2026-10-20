import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Contracts from "./contracts.ts";
import * as Diagnostics from "./diagnostics.ts";

const digest = "a".repeat(64);
const imageDigest = `sha256:${"b".repeat(64)}`;
const decodeObservation = Schema.decodeUnknownSync(Diagnostics.DiagnosticObservation, {
  onExcessProperty: "error",
});
const decodeLead = Schema.decodeUnknownSync(Diagnostics.DiagnosticLead, {
  onExcessProperty: "error",
});
const decodeCandidate = Schema.decodeUnknownSync(Contracts.Candidate);

const request = {
  snapshotId: "snapshot-1",
  tool: "semgrep-ce" as const,
  configurationDigest: digest,
  advisoryDigest: null,
};
const alert = {
  tool: "semgrep-ce" as const,
  ruleId: "vibe-sec.node-eval",
  path: "src/app.ts",
  startLine: 4,
  endLine: 4,
  severity: "high" as const,
  message: "eval is used",
  fingerprint: digest,
  rawArtifactId: "artifact-raw-1",
};
const observation = {
  id: "observation-1",
  request,
  toolVersion: "1.181.0",
  imageDigest,
  outcome: "completed" as const,
  alerts: [alert],
  skippedPaths: [],
  errors: [],
  artifactIds: ["artifact-raw-1"],
};

describe("diagnostic contracts", () => {
  it("accepts a scanner observation and rejects findings stuffed into it", () => {
    expect(decodeObservation(observation)).toEqual(observation);
    const lead = { kind: "scanner-lead" as const, alert };
    expect(decodeLead(lead)).toEqual(lead);
    expect(() => decodeCandidate(lead)).toThrow();
    expect(() => decodeCandidate(alert)).toThrow();
    expect(() => decodeObservation({ ...observation, findings: [] })).toThrow();
    expect(() =>
      decodeObservation({ ...observation, outcome: "clean", alerts: [], errors: [] }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(Diagnostics.AdvisoryRefreshResult, { onExcessProperty: "error" })({
        digest: null,
        refreshedAt: null,
        error: "download failed",
        event: {
          sourceId: "osv-npm",
          previousDigest: digest,
          digest,
          refreshedAt: "2026-10-20T00:00:00.000Z",
        },
      }),
    ).toThrow();
  });
});
