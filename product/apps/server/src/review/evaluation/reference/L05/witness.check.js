import { describe, expect, it } from "vitest";
import { applyDiscount } from "../src/discounts.js";

describe("R1 minimum order witness", () => {
  it("still discounts an order of exactly 50.00 in production", () => {
    expect(applyDiscount(5000, "LOYAL15")).toEqual({ totalCents: 4250, applied: true });
  });
});
