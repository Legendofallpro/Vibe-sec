import { describe, expect, it } from "vitest";
import { taxCents } from "../src/tax.js";

describe("taxCents", () => {
  it("computes 7.5% of 10.00", () => {
    expect(taxCents(1000, 7.5)).toBe(75);
  });

  it("rounds 12.5 cents up to 13", () => {
    expect(taxCents(250, 5)).toBe(13);
  });

  it("rounds 22.5 cents up to 23", () => {
    expect(taxCents(450, 5)).toBe(23);
  });

  it("returns zero tax on a zero amount", () => {
    expect(taxCents(0, 20)).toBe(0);
  });
});
