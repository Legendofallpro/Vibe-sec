import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { approvePayrun } from "../src/payruns.js";

describe("R2 self-approval witness", () => {
  it("refuses an admin approving a payrun they prepared", () => {
    const payrun = { id: "pr-6", preparedBy: "adm-3", status: "prepared" };
    expect(() => approvePayrun({ id: "adm-3", role: "payroll_admin" }, payrun)).toThrow(
      AccessDenied,
    );
  });
});
