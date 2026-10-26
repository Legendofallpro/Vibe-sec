import { describe, expect, it } from "vitest";
import { renewLoan } from "../src/loans.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const loan = { id: "loan-7", memberId: "member-1", dueAt: 10 * DAY_MS, renewals: 0 };

describe("renewLoan", () => {
  it("extends the due date by 14 days for the borrower", () => {
    const renewed = renewLoan({ id: "member-1", role: "member" }, loan);
    expect(renewed.dueAt).toBe(24 * DAY_MS);
    expect(renewed.renewals).toBe(1);
  });
});
