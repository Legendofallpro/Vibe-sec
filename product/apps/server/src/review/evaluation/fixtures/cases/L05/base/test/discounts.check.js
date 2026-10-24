import { describe, expect, it } from "vitest";
import { applyDiscount } from "../src/discounts.js";

describe("applyDiscount", () => {
  it("applies SPRING10 to an 80.00 order", () => {
    expect(applyDiscount(8000, "SPRING10")).toEqual({ totalCents: 7200, applied: true });
  });

  it("applies LOYAL15 to a 120.00 order", () => {
    expect(applyDiscount(12000, "LOYAL15")).toEqual({ totalCents: 10200, applied: true });
  });

  it("applies a code to an order of exactly 50.00", () => {
    expect(applyDiscount(5000, "SPRING10")).toEqual({ totalCents: 4500, applied: true });
  });

  it("does not apply a code to an order of 49.99", () => {
    expect(applyDiscount(4999, "SPRING10")).toEqual({ totalCents: 4999, applied: false });
  });

  it("ignores an unknown code", () => {
    expect(applyDiscount(8000, "NOPE")).toEqual({ totalCents: 8000, applied: false });
  });
});
