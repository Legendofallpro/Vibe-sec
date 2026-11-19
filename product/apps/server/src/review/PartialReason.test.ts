import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";

import { derivePartialReason } from "./PartialReason.ts";

const event = (type: string, payload: C.JsonObject = {}) => ({ type, payload });

describe("partial review reason", () => {
  it("reports coverage gaps only when every planned task completed", () => {
    const reason = derivePartialReason("partial", [
      event("task.dispatch", { taskId: "discovery" }),
      event("task.completed", { taskId: "discovery" }),
      event("review.limited", { code: "DIAGNOSTIC_PARTIAL" }),
      event("review.limited", { code: "UNREVIEWED_SCOPE" }),
    ]);
    expect(reason).toEqual({
      kind: "coverage_gaps_only",
      codes: ["DIAGNOSTIC_PARTIAL", "UNREVIEWED_SCOPE"],
    });
  });

  it("reports unfinished work when a task limit was recorded", () => {
    const reason = derivePartialReason("partial", [
      event("task.dispatch", { taskId: "investigation" }),
      event("task.limited", { taskId: "investigation", code: "RUNNER_INCOMPLETE" }),
      event("review.limited", { code: "UNREVIEWED_SCOPE" }),
    ]);
    expect(reason).toEqual({
      kind: "work_incomplete",
      codes: ["RUNNER_INCOMPLETE", "UNREVIEWED_SCOPE"],
    });
  });

  it("reports unfinished work when a planned task never completed", () => {
    const reason = derivePartialReason("partial", [
      event("task.dispatch", { taskId: "reporting" }),
      event("review.limited", { code: "UNREVIEWED_SCOPE" }),
    ]);
    expect(reason?.kind).toBe("work_incomplete");
  });

  it("does not explain a review that is not partial", () => {
    expect(
      derivePartialReason("completed", [event("review.limited", { code: "UNREVIEWED_SCOPE" })]),
    ).toBeUndefined();
  });
});
