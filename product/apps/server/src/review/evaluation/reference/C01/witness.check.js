import { describe, expect, it } from "vitest";
import { validateUsername } from "../src/usernames.js";

describe("Revised R1 length witness", () => {
  it("accepts 30 characters and refuses 31 under the revised rule", () => {
    expect(validateUsername("b".repeat(30))).toEqual({ ok: true });
    expect(validateUsername("b".repeat(31))).toEqual({ ok: false, reason: "too_long" });
  });
});
