import { describe, expect, it } from "vitest";
import { formatAmount } from "../src/format.js";

describe("formatAmount", () => {
  it("formats euros with two decimals", () => {
    expect(formatAmount(1234, "EUR")).toBe("€12.34");
  });
});
