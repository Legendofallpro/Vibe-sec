import { describe, expect, it } from "vite-plus/test";
import { Schema } from "effect";
import * as C from "./capabilities.ts";
const key = {
  connectionId: "saved",
  configurationIdentity: "revision-one",
  protocol: "responses",
  dialect: "responses-v1",
  endpointDigest: "a".repeat(64),
  optionsDigest: "b".repeat(64),
  routingDigest: null,
  adapterVersion: "review-responses-v1",
  runtimePolicyDigest: null,
  mode: "direct-v1",
  model: "exact/model@v1",
  role: "discovery",
};
const row = {
  id: "record",
  key,
  recordedAt: "2026-10-18T00:00:00.000Z",
  source: "synthetic",
  outcome: "passed",
  advertised: ["four-review-tools-v1"],
  observed: ["four-review-tools-v1"],
  limitations: ["live-support-unverified"],
  evidenceArtifactIds: [],
};
const decodeQuery = Schema.decodeUnknownSync(C.CapabilityInspectionQuery);
const decodeInspection = Schema.decodeUnknownSync(C.PublicCapabilityInspection);
const decode = Schema.decodeUnknownSync(C.CapabilityRecord);
describe("capability contracts", () => {
  it("decodes closed bounded backend evidence and exact public queries by default", () => {
    expect(decode(row)).toEqual(row);
    expect(
      decodeQuery({
        model: "vendor/model a&b?c=1",
        role: "reporting",
      }),
    ).toEqual({ model: "vendor/model a&b?c=1", role: "reporting" });
    for (const field of ["keyDigest", "status", "source", "evidence", "endpoint", "key"])
      expect(() =>
        decodeQuery({
          model: "exact",
          role: "discovery",
          [field]: "private-canary",
        }),
      ).toThrow();
    expect(() => decode({ ...row, private: "canary" })).toThrow();
    expect(() => decode({ ...row, key: { ...key, secret: "canary" } })).toThrow();
    for (const model of ["", " extra", "extra ", "bad\nmodel", "x".repeat(513)])
      expect(() => decodeQuery({ model, role: "discovery" })).toThrow();
  });
  it("enforces provenance and evidence distinctions without creating live claims", () => {
    expect(
      decode({ ...row, source: "documentation", outcome: "declared", observed: [] }),
    ).toMatchObject({ source: "documentation" });
    for (const value of [
      { ...row, source: "documentation" },
      { ...row, source: "documentation", outcome: "declared" },
      {
        ...row,
        source: "documentation",
        outcome: "declared",
        observed: [],
        evidenceArtifactIds: ["artifact"],
      },
      { ...row, source: "live", outcome: "declared" },
      { ...row, source: "live", outcome: "passed" },
    ])
      expect(() => decode(value)).toThrow();
    expect(
      decode({ ...row, source: "live", evidenceArtifactIds: ["retained-producer-artifact"] }),
    ).toMatchObject({ outcome: "passed" });
    for (const recordedAt of [
      "2026-02-30T00:00:00.000Z",
      "2026-10-18T24:00:00.000Z",
      "2026-10-18T00:00:00Z",
      "2026-10-18T01:00:00.000+01:00",
      "invalid",
    ])
      expect(() => decode({ ...row, recordedAt })).toThrow();
  });
  it("rejects invalid hashes identifiers duplicate names oversized bodies and public private fields", () => {
    for (const endpointDigest of ["A".repeat(64), "a".repeat(63), "g".repeat(64)])
      expect(() => decode({ ...row, key: { ...key, endpointDigest } })).toThrow();
    for (const dialect of ["path/value", "bad\nvalue", "x".repeat(513)])
      expect(() => decode({ ...row, key: { ...key, dialect } })).toThrow();
    expect(() =>
      decode({ ...row, advertised: ["four-review-tools-v1", "four-review-tools-v1"] }),
    ).toThrow();
    expect(() => decode({ ...row, observed: ["billing-guaranteed"] })).toThrow();
    expect(() =>
      decode({ ...row, limitations: ["live-support-unverified", "live-support-unverified"] }),
    ).toThrow();
    expect(() => decode({ ...row, evidenceArtifactIds: ["x", "x"] })).toThrow();
    expect(() => decode({ ...row, evidenceArtifactIds: ["x".repeat(65536)] })).toThrow();
    expect(() =>
      decode({ ...row, evidenceArtifactIds: Array.from({ length: 129 }, (_, i) => `a-${i}`) }),
    ).toThrow();
    const publicValue = {
      keyDigest: "a".repeat(64),
      status: "unverified",
      advertised: [],
      observed: [],
      checkedAt: null,
      recordIds: [],
      limitations: [],
      records: [],
    };
    expect(decodeInspection(publicValue)).toEqual(publicValue);
    for (const extra of [
      { key },
      { endpointDigest: key.endpointDigest },
      { label: "private" },
      {
        records: [
          {
            id: "record",
            source: "synthetic",
            outcome: "failed",
            recordedAt: row.recordedAt,
            error: "private",
          },
        ],
      },
    ])
      expect(() => decodeInspection({ ...publicValue, ...extra })).toThrow();
    expect(() =>
      decodeInspection({
        ...publicValue,
        recordIds: Array.from({ length: 513 }, (_, i) => `r-${i}`),
      }),
    ).toThrow();
  });
});
