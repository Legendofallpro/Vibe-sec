import { describe, expect, it } from "vitest";
import { totalHours } from "../src/hours.js";

describe("Environment control without the calendar package", () => {
  it("runs a module that does not import the missing dependency", () => {
    expect(totalHours([{ hours: 7.5 }, { hours: 8 }])).toBe(15.5);
  });
});
