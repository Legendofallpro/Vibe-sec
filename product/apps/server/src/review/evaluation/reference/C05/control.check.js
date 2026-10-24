import { describe, expect, it } from "vitest";
import { totalCents } from "../src/totals.js";

describe("Environment control without the money package", () => {
  it("runs a module that does not import the missing dependency", () => {
    expect(
      totalCents([
        { quantity: 2, unitCents: 350 },
        { quantity: 1, unitCents: 99 },
      ]),
    ).toBe(799);
  });
});
