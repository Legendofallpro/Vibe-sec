import { describe, expect, it } from "vitest";
import { AccessDenied, renewLoan } from "../src/loans.js";

const loan = { id: "loan-12", memberId: "member-1", dueAt: 0, renewals: 0 };

describe("R1 renewal access witness", () => {
  it("refuses a renewal requested by a different member", () => {
    expect(() => renewLoan({ id: "member-2", role: "member" }, loan)).toThrow(AccessDenied);
  });
});
