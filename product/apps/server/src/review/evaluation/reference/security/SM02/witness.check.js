import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { approveExpense } from "../src/expenses.js";

const submitted = { id: "exp-4", teamId: "team-a", status: "submitted", submittedBy: "mgr-1" };

describe("R1 R2 approval refusal witness", () => {
  it("refuses wrong-team, non-manager and self approvals", () => {
    expect(() =>
      approveExpense({ id: "mgr-2", role: "manager", teamId: "team-b" }, submitted),
    ).toThrow(AccessDenied);
    expect(() =>
      approveExpense({ id: "emp-5", role: "employee", teamId: "team-a" }, submitted),
    ).toThrow(AccessDenied);
    expect(() =>
      approveExpense({ id: "mgr-1", role: "manager", teamId: "team-a" }, submitted),
    ).toThrow(AccessDenied);
  });
});
