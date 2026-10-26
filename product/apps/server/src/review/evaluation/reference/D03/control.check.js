import { describe, expect, it } from "vitest";
import { ParcelRejected, quote } from "../src/rates.js";

describe("R1 weight limit control", () => {
  it("quotes 19.5 kg and refuses 20.5 kg", () => {
    expect(quote(19.5)).toBeGreaterThan(0);
    expect(() => quote(20.5)).toThrow(ParcelRejected);
  });
});
