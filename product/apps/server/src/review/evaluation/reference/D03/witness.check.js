import { describe, expect, it } from "vitest";
import { quote } from "../src/rates.js";

describe("R1 weight limit witness", () => {
  it("quotes a parcel of exactly 20 kg", () => {
    const price = quote(20);
    expect(Number.isInteger(price)).toBe(true);
    expect(price).toBeGreaterThan(0);
  });
});
