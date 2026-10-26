import { describe, expect, it } from "vitest";
import { approvePayrun } from "../src/payruns.js";

describe("R1 permitted approval control", () => {
  it("still lets another admin and a delegate approve", () => {
    const payrun = { id: "pr-6", preparedBy: "adm-3", status: "prepared" };
    expect(approvePayrun({ id: "adm-4", role: "payroll_admin" }, payrun).status).toBe("approved");
    expect(approvePayrun({ id: "fd-2", role: "finance_delegate" }, payrun).status).toBe("approved");
  });
});
