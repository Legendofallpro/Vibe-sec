import { describe, expect, it } from "vitest";
import { renewLoan } from "../src/loans.js";

const loan = { id: "loan-12", memberId: "member-1", dueAt: 0, renewals: 0 };

describe("R1 renewal access control", () => {
  it("still lets the borrower and a librarian renew", () => {
    expect(renewLoan({ id: "member-1", role: "member" }, loan).renewals).toBe(1);
    expect(renewLoan({ id: "lib-4", role: "librarian" }, loan).renewals).toBe(1);
  });
});
