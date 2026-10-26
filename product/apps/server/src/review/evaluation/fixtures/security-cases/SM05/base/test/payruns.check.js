import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { approvePayrun } from "../src/payruns.js";

const payrun = { id: "pr-1", preparedBy: "adm-1", status: "prepared" };

describe("approvePayrun", () => {
  it("lets another payroll admin approve", () => {
    expect(approvePayrun({ id: "adm-2", role: "payroll_admin" }, payrun).status).toBe("approved");
  });

  it("refuses an employee", () => {
    expect(() => approvePayrun({ id: "emp-1", role: "employee" }, payrun)).toThrow(AccessDenied);
  });
});
