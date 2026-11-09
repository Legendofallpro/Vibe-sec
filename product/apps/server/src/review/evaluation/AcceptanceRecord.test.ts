import { describe, expect, it } from "@effect/vitest";
import {
  ACCEPTANCE_CHECK_IDS,
  AcceptanceRecord,
  SUPPORT_REQUIREMENTS,
  createMemoryAcceptanceStore,
  type AcceptanceSummary,
  type CheckId,
} from "./AcceptanceRecord.ts";

const coverage = (summary: AcceptanceSummary, checkId: CheckId) => {
  const check = summary.coverage.find((entry) => entry.checkId === checkId);
  if (check === undefined) throw new Error(`Missing coverage for ${checkId}`);
  return check;
};

describe("AcceptanceRecord", () => {
  it("skipped_live_check_is_unavailable", () => {
    const acceptance = new AcceptanceRecord(createMemoryAcceptanceStore());
    acceptance.record("A4", "unavailable", [], "live provider check was not run");
    const summary = acceptance.summarize();

    const result = {
      acceptanceStatus: coverage(summary, "A4").status,
      validatedSupport: summary.claims.provider.validatedSupport,
    };
    expect(result.acceptanceStatus).toBe("unavailable");
    expect(result.validatedSupport).toBe(false);

    expect(coverage(summary, "A4").recorded).toBe(true);
    expect(coverage(summary, "A4").limitation).toBe("live provider check was not run");
    // A check with no record at all is also unavailable, never passed.
    expect(coverage(summary, "A5")).toMatchObject({
      status: "unavailable",
      runIds: [],
      recorded: false,
    });
    expect(summary.allChecksRecorded).toBe(false);
  });

  it("missing_acceptance_evidence_blocks_validated_support", () => {
    const acceptance = new AcceptanceRecord(createMemoryAcceptanceStore());
    const missingId: CheckId = "A16";
    for (const checkId of SUPPORT_REQUIREMENTS.functional) {
      if (checkId !== missingId) acceptance.record(checkId, "passed", [`run-${checkId}`], null);
    }

    const missing = acceptance.summarize().claims.functional;
    expect(missing.validatedSupport).toBe(false);
    expect(missing.blockers).toContainEqual({
      checkId: missingId,
      status: "unavailable",
      reason: "missing",
    });

    // A passed record without a run id is not evidence and still blocks support.
    acceptance.record(missingId, "passed", [], null);
    const withoutRun = acceptance.summarize().claims.functional;
    expect(withoutRun.validatedSupport).toBe(false);
    expect(withoutRun.blockers).toContainEqual({
      checkId: missingId,
      status: "passed",
      reason: "no_run_id",
    });

    acceptance.record(missingId, "passed", ["run-A16"], null);
    expect(acceptance.summarize().claims.functional.validatedSupport).toBe(true);
  });

  it("failed_specialist_gate_does_not_claim_uniqueness", () => {
    const acceptance = new AcceptanceRecord(createMemoryAcceptanceStore());
    for (const checkId of ACCEPTANCE_CHECK_IDS) {
      acceptance.record(checkId, "passed", [`run-${checkId}`], null);
    }
    acceptance.recordSpecialistGate(
      "failed",
      ["repo-a-run", "repo-b-run"],
      ["repo-a", "repo-b"],
      "the benefit gate did not clear its baselines",
    );

    const summary = acceptance.summarize();
    expect(summary.claims.release.validatedSupport).toBe(true);
    expect(summary.specialistGate.status).toBe("failed");
    expect(summary.specialistGate.validated).toBe(false);
    expect(summary.claims.uniqueness.validatedSupport).toBe(false);
    expect(summary.claims.uniqueness.claim).toBeNull();
    expect(summary.claims.uniqueness.reason).toContain("failed");
  });

  it("passing_specialist_gate_needs_two_runs_across_two_repositories", () => {
    const acceptance = new AcceptanceRecord(createMemoryAcceptanceStore());

    acceptance.recordSpecialistGate("passed", ["only-run"], ["repo-a", "repo-b"], null);
    expect(acceptance.summarize().claims.uniqueness.validatedSupport).toBe(false);
    expect(acceptance.summarize().claims.uniqueness.reason).toContain("two recorded runs");

    acceptance.recordSpecialistGate("passed", ["run-1", "run-2"], ["repo-a"], null);
    expect(acceptance.summarize().claims.uniqueness.validatedSupport).toBe(false);
    expect(acceptance.summarize().claims.uniqueness.reason).toContain("held-out repositories");

    acceptance.recordSpecialistGate("passed", ["run-1", "run-2"], ["repo-a", "repo-b"], null);
    const summary = acceptance.summarize();
    expect(summary.specialistGate.validated).toBe(true);
    expect(summary.claims.uniqueness).toEqual({
      validatedSupport: true,
      claim: "specialist_benefit",
      reason: null,
    });
  });

  it("unknown_check_id_is_rejected", () => {
    const acceptance = new AcceptanceRecord(createMemoryAcceptanceStore());
    expect(() => acceptance.record("A22", "passed", ["run"], null)).toThrow(
      /Unknown acceptance check id/,
    );
    expect(() => acceptance.record("a1", "passed", ["run"], null)).toThrow(
      /Unknown acceptance check id/,
    );
    expect(acceptance.summarize().allChecksRecorded).toBe(false);
  });

  it("later_record_supersedes_but_history_is_kept", () => {
    const store = createMemoryAcceptanceStore();
    const acceptance = new AcceptanceRecord(store);
    acceptance.record("A4", "failed", ["run-old"], "first attempt");
    acceptance.record("A4", "passed", ["run-new"], null);

    const summary = acceptance.summarize();
    expect(coverage(summary, "A4")).toMatchObject({
      status: "passed",
      runIds: ["run-new"],
      limitation: null,
    });
    expect(acceptance.history("A4").map((record) => record.status)).toEqual(["failed", "passed"]);
    expect(store.readRecords()).toHaveLength(2);
  });
});
