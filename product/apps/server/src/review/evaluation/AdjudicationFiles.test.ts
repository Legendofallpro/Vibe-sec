import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { adjudicate } from "./Adjudicator.ts";
import { applyPending, pendingFor } from "./AdjudicationFiles.ts";
import { EmittedFinding, ReferenceOutcome } from "./EvaluationRecords.ts";

const drafter = "claude-opus-5-5 (model, Claude Code session)";
const outcome = Schema.decodeUnknownSync(ReferenceOutcome)({
  caseId: "D01",
  expectedFindings: [
    {
      referenceId: "D01-F1",
      type: "production_defect",
      evidenceState: "Reproduced regression",
      path: "src/loans.js",
      lineStart: 20,
      lineEnd: 29,
      requirementIds: ["R1"],
      responsibleTestEdit: null,
      explanation: "Any actor can renew another member's loan.",
    },
  ],
  absentFindings: [],
});
const findings = [
  { findingId: "a", path: "src/loans.js", lineStart: 21, lineEnd: 23 },
  { findingId: "b", path: "src/other.js", lineStart: 1, lineEnd: 2 },
  { findingId: "c", path: "src/third.js", lineStart: 5, lineEnd: 5 },
].map((finding) =>
  Schema.decodeUnknownSync(EmittedFinding)({
    type: "production_defect",
    claim: "Something is wrong here.",
    evidenceState: null,
    requirementIds: [],
    executedObservationIds: [],
    ...finding,
  }),
);
const adjudication = adjudicate({ caseId: "D01", group: "ordinary", outcome, findings });
const stored = { system: "agent", runId: "run-1", adjudication };
const pending = pendingFor({
  caseId: "D01",
  system: "agent",
  runId: "run-1",
  adjudication,
  findings,
});
const filled = {
  ...pending,
  items: pending.items.map((item) =>
    item.findingId === "b" ? { ...item, label: "confirmed", note: "real issue" } : item,
  ),
};
const apply = (storedFile: unknown, pendingFile: unknown) =>
  applyPending({
    stored: storedFile,
    pending: pendingFile,
    by: "muhammedrahil416",
    draftedBy: drafter,
    now: "2026-10-25T09:00:00.000Z",
  });

describe("adjudication files", () => {
  it("pending_file_lists_only_unresolved_findings", () => {
    expect(pending.items.map((item) => item.findingId)).toEqual(["b", "c"]);
    expect(pending.items.every((item) => item.label === null && item.labelledBy === null)).toBe(
      true,
    );
  });

  it("apply_records_labels_and_is_idempotent", () => {
    const once = apply(stored, filled);
    const labelled = once.stored.adjudication.findings.find(
      (finding) => finding.findingId === "b",
    )!;
    expect(labelled).toMatchObject({
      adjudication: "confirmed",
      labelledBy: "muhammedrahil416",
      labelledAt: "2026-10-25T09:00:00.000Z",
    });
    expect(once.applied).toBe(1);
    const twice = apply(once.stored, filled);
    expect(twice.stored).toEqual(once.stored);
    expect(twice.applied).toBe(0);
  });

  it("apply_refuses_conflicting_labels", () => {
    const once = apply(stored, filled);
    const conflicting = {
      ...filled,
      items: filled.items.map((item) =>
        item.findingId === "b" ? { ...item, label: "contradicted" } : item,
      ),
    };
    expect(() => apply(once.stored, conflicting)).toThrowError(/already labelled confirmed/);
  });

  it("apply_refuses_a_pending_file_for_another_run_or_system", () => {
    expect(() => apply(stored, { ...filled, runId: "run-2" })).toThrowError(/run-2/);
    expect(() => apply(stored, { ...filled, system: "reviewer" })).toThrowError(/reviewer/);
    expect(() => apply(stored, { ...filled, caseId: "D03" })).toThrowError(/D03/);
  });

  it("apply_validates_the_stored_file", () => {
    expect(() => apply({ ...stored, adjudication: { caseId: "D01" } }, filled)).toThrowError(
      /stored adjudication is invalid/,
    );
    expect(() => apply(stored, { ...filled, items: [{ findingId: "b" }] })).toThrowError(
      /pending file is invalid/,
    );
  });
});
