import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as DeepSecurity from "./deepSecurity.ts";

const decodeRequest = Schema.decodeUnknownSync(DeepSecurity.DeepSecurityRequest, {
  onExcessProperty: "error",
});
const decodeStatus = Schema.decodeUnknownSync(DeepSecurity.DeepSecurityAttemptStatus, {
  onExcessProperty: "error",
});
const decodeLead = Schema.decodeUnknownSync(DeepSecurity.DeepSecurityLead, {
  onExcessProperty: "error",
});
const decodeObservation = Schema.decodeUnknownSync(DeepSecurity.DeepSecurityObservation, {
  onExcessProperty: "error",
});

const decodeHandoff = Schema.decodeUnknownSync(DeepSecurity.DeepSecurityHandoff, {
  onExcessProperty: "error",
});

const digest = `sha256:${"a".repeat(64)}`;
const request = {
  attemptId: "attempt-1",
  marker: "vibesec-attempt:attempt-1",
  reviewId: "review-1",
  snapshotId: "snapshot-1",
  targetId: "target-1",
  scope: {
    kind: "authorization",
    targetUrl: "http://target:3000",
    actorIds: ["alice", "bob"],
    question: "Can a non-owner read another user's note?",
  },
  budgets: {
    deadlineMs: 600_000,
    outputBytes: 1_048_576,
    modelRequests: { mode: "unknown-internal" },
  },
};

describe("DeepSecurityRequest", () => {
  it("accepts a bounded authorization scope", () => {
    expect(decodeRequest(request).scope.actorIds).toEqual(["alice", "bob"]);
  });

  it("requires the marker to be derived from the attempt id", () => {
    expect(() => decodeRequest({ ...request, marker: "vibesec-attempt:other" })).toThrow();
  });

  it("rejects credentials, unknown fields and unusable budgets", () => {
    expect(() => decodeRequest({ ...request, apiKey: "sk-live" })).toThrow();
    expect(() =>
      decodeRequest({ ...request, budgets: { ...request.budgets, deadlineMs: 0 } }),
    ).toThrow();
    expect(() =>
      decodeRequest({ ...request, scope: { ...request.scope, actorIds: ["alice"] } }),
    ).toThrow();
  });

  it("rejects a target url that is not plain http(s)", () => {
    for (const targetUrl of ["file:///etc/passwd", "http://user:pw@target:3000", "target:3000"]) {
      expect(() => decodeRequest({ ...request, scope: { ...request.scope, targetUrl } })).toThrow();
    }
  });
});

describe("DeepSecurityAttemptStatus", () => {
  const status = {
    attemptId: "attempt-1",
    phase: "running",
    flowRef: "7",
    capacityReleased: false,
  };

  it("covers every phase", () => {
    for (const phase of [
      "planned",
      "creating",
      "running",
      "stopping",
      "finished",
      "uncertain",
      "quarantined",
    ]) {
      expect(decodeStatus({ ...status, phase }).phase).toBe(phase);
    }
  });

  it("releases capacity only after a confirmed finish", () => {
    expect(decodeStatus({ ...status, phase: "finished", capacityReleased: true }).phase).toBe(
      "finished",
    );
    for (const phase of [
      "planned",
      "creating",
      "running",
      "stopping",
      "uncertain",
      "quarantined",
    ]) {
      expect(() => decodeStatus({ ...status, phase, capacityReleased: true })).toThrow();
    }
  });
});

describe("DeepSecurityAttemptState", () => {
  const state = (input: Partial<Parameters<typeof DeepSecurity.deepSecurityAttemptState>[0]>) =>
    DeepSecurity.deepSecurityAttemptState({
      phase: "running",
      capacityReleased: false,
      startUncertain: false,
      reviewCancelled: false,
      ...input,
    });

  it("separates waiting and uncertain starts from running and completed attempts", () => {
    expect(state({ phase: "planned" })).toBe("waiting");
    expect(state({ phase: "creating" })).toBe("uncertain start");
    expect(state({ phase: "uncertain", startUncertain: true })).toBe("uncertain start");
    expect(state({ phase: "running" })).toBe("running");
    expect(state({ phase: "finished", capacityReleased: true })).toBe("completed");
  });

  it("keeps incomplete, cancelled and unresolved stages distinct from completed", () => {
    expect(state({ phase: "stopping" })).toBe("partial");
    expect(state({ phase: "uncertain" })).toBe("partial");
    expect(state({ phase: "running", reviewCancelled: true })).toBe("cancelled");
    expect(state({ phase: "quarantined", reviewCancelled: true })).toBe("unresolved cleanup");
    expect(state({ phase: "finished", capacityReleased: false })).toBe("partial");
  });
});

describe("DeepSecurityLead", () => {
  const lead = {
    kind: "deep-security-lead",
    claim: "Bob can read alice's note",
    endpoint: "/notes/42",
    method: "GET",
    actor: "bob",
    excerptDigest: digest,
    status: "unverified",
  };

  it("is a lead and never carries an evidence state", () => {
    expect(decodeLead(lead).status).toBe("unverified");
    expect(() => decodeLead({ ...lead, evidenceState: "Reproduced regression" })).toThrow();
    expect(() => decodeLead({ ...lead, status: "confirmed" })).toThrow();
  });

  it("only names a path on the target", () => {
    expect(() => decodeLead({ ...lead, endpoint: "http://evil.example/x" })).toThrow();
    expect(() => decodeLead({ ...lead, endpoint: "/a/../b" })).toThrow();
  });
});

describe("DeepSecurityObservation", () => {
  const observation = {
    id: "obs-1",
    attemptId: "attempt-1",
    snapshotId: "snapshot-1",
    targetId: "target-1",
    flowId: 7,
    rowKind: "termlog",
    rowId: 3,
    captureOrigin: "pentagi-api",
    serviceIdentity: digest,
    targetIdentity: "snapshot:snapshot-1/target:target-1",
    origin: "external",
    kind: "terminal-log",
    contentDigest: digest,
    bytes: 32,
    truncated: false,
    sealed: true,
    text: "curl http://target:3000/notes/42",
    limitations: ["AGENT_AUTHORED"],
  };

  it("is external, sealed and digest-addressed to one upstream row", () => {
    expect(decodeObservation(observation).captureOrigin).toBe("pentagi-api");
    expect(decodeObservation(observation).rowKind).toBe("termlog");
    expect(() => decodeObservation({ ...observation, origin: "managed" })).toThrow();
    expect(() => decodeObservation({ ...observation, sealed: false })).toThrow();
    expect(() => decodeObservation({ ...observation, contentDigest: "abc" })).toThrow();
    expect(() => decodeObservation({ ...observation, captureOrigin: "logs" })).toThrow();
    expect(() => decodeObservation({ ...observation, rowKind: "report" })).toThrow();
    expect(() => decodeObservation({ ...observation, serviceIdentity: "service" })).toThrow();
    // The byte length addresses the sealed text, so the record cannot disagree with itself.
    expect(() => decodeObservation({ ...observation, bytes: 120 })).toThrow();
  });

  it("keeps prose and terminal output as separate kinds", () => {
    expect(decodeObservation(observation).kind).toBe("terminal-log");
    expect(decodeObservation({ ...observation, kind: "report" }).kind).toBe("report");
    expect(() => decodeObservation({ ...observation, kind: "finding" })).toThrow();
  });

  it("requires a limitation when output was truncated", () => {
    expect(() =>
      decodeObservation({ ...observation, truncated: true, limitations: ["AGENT_AUTHORED"] }),
    ).toThrow();
    expect(
      decodeObservation({ ...observation, truncated: true, limitations: ["TRUNCATED"] }).truncated,
    ).toBe(true);
  });

  it("allows a null row id only for an unparsed bounded read", () => {
    expect(decodeObservation({ ...observation, rowId: null }).rowId).toBeNull();
    expect(() => decodeObservation({ ...observation, rowId: 0 })).toThrow();
  });
});

describe("DeepSecurityObservationOmission", () => {
  const omission = {
    attemptId: "attempt-1",
    flowId: 7,
    rowKind: "task",
    rowId: 3,
    reason: "secret-bearing-path",
  };
  const decodeOmission = Schema.decodeUnknownSync(DeepSecurity.DeepSecurityObservationOmission, {
    onExcessProperty: "error",
  });

  it("records why a row was not retained and carries no row text", () => {
    expect(decodeOmission(omission)).toMatchObject(omission);
    expect(() => decodeOmission({ ...omission, reason: "secret" })).toThrow();
    expect(() => decodeOmission({ ...omission, text: "leaked" })).toThrow();
  });
});

describe("DeepSecurityHandoff", () => {
  const lead = {
    kind: "deep-security-lead",
    claim: "GET /notes/42 as bob returned alice's note",
    endpoint: "/notes/42",
    method: "GET",
    actor: "bob",
    excerptDigest: digest,
    status: "unverified",
  };
  const handoff = {
    version: 1,
    attemptId: "attempt-1",
    outcome: "leads",
    activeState: "Inconclusive",
    leads: [lead],
    limitations: ["AGENT_AUTHORED", "REPLAY_REQUIRED"],
    observationIds: ["obs-1"],
    artifactId: "deep-security-leads-attempt-1",
  };

  it("never carries a reproduced or confirmed state", () => {
    expect(decodeHandoff(handoff).activeState).toBe("Inconclusive");
    for (const activeState of ["Reproduced", "Confirmed", "confirmed vulnerability"])
      expect(() => decodeHandoff({ ...handoff, activeState })).toThrow();
    expect(() => decodeHandoff({ ...handoff, activeState: "Not reproduced" })).toThrow();
    expect(() =>
      decodeHandoff({ ...handoff, leads: [{ ...lead, status: "confirmed" }] }),
    ).toThrow();
  });

  it("states that a quiet run is not a clean result", () => {
    const quiet = { ...handoff, outcome: "no-leads", leads: [], activeState: "Not reproduced" };
    expect(() => decodeHandoff(quiet)).toThrow();
    expect(decodeHandoff({ ...quiet, limitations: ["QUIET_RUN_NOT_CLEAN"] }).outcome).toBe(
      "no-leads",
    );
    expect(() => decodeHandoff({ ...handoff, outcome: "no-leads" })).toThrow();
  });
});

describe("DeepSecuritySettingsStatus", () => {
  it("has no field that could hold the token", () => {
    expect(Object.keys(DeepSecurity.DeepSecuritySettingsStatus.fields).sort()).toEqual([
      "appliesOn",
      "baseUrl",
      "credential",
      "enabled",
      "qualificationReason",
      "ready",
      "unmetRequirements",
    ]);
  });

  it("decodes a server-derived unmet requirement and rejects an unknown code", () => {
    const decode = Schema.decodeUnknownSync(DeepSecurity.DeepSecurityRequirement, {
      onExcessProperty: "error",
    });
    expect(decode({ code: "image-unpinned", message: "Image digest is not pinned." }).code).toBe(
      "image-unpinned",
    );
    expect(() => decode({ code: "made-up", message: "No." })).toThrow();
  });
});
