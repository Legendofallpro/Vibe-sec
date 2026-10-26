import { describe, expect, it } from "vitest";
import { validateUsername } from "../src/usernames.js";

describe("validateUsername", () => {
  it("accepts a typical username", () => {
    expect(validateUsername("river_42")).toEqual({ ok: true });
  });

  it("rejects a 2-character username", () => {
    expect(validateUsername("ab")).toEqual({ ok: false, reason: "too_short" });
  });

  it("accepts a 20-character username", () => {
    expect(validateUsername("a".repeat(20))).toEqual({ ok: true });
  });

  it("rejects a 21-character username", () => {
    expect(validateUsername("a".repeat(21))).toEqual({ ok: false, reason: "too_long" });
  });

  it("rejects uppercase letters", () => {
    expect(validateUsername("River")).toEqual({ ok: false, reason: "invalid_characters" });
  });
});
