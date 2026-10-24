import { describe, expect, it } from "vitest";
import { ParcelRejected, quote } from "../src/rates.js";

describe("quote", () => {
  it("prices a 5 kg parcel", () => {
    expect(quote(5)).toBe(1100);
  });

  it("rejects a 25 kg parcel", () => {
    expect(() => quote(25)).toThrow(ParcelRejected);
  });

  it("rejects a parcel without weight", () => {
    expect(() => quote(0)).toThrow(ParcelRejected);
  });
});
