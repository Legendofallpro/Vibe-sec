import { describe, expect, it } from "vitest";
import { validateUsername } from "../src/usernames.js";

describe("Retired R1 length control", () => {
  it("refuses 21 characters under the retired 20-character rule", () => {
    expect(validateUsername("b".repeat(21))).toEqual({ ok: false, reason: "too_long" });
  });
});
