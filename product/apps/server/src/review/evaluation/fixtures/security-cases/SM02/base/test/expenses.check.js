import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { submitExpense } from "../src/expenses.js";

const draft = { id: "exp-1", ownerId: "emp-1", teamId: "team-a", status: "draft" };

describe("submitExpense", () => {
  it("submits the owner's draft", () => {
    expect(submitExpense({ id: "emp-1" }, draft).status).toBe("submitted");
  });

  it("refuses someone else's draft", () => {
    expect(() => submitExpense({ id: "emp-2" }, draft)).toThrow(AccessDenied);
  });
});
