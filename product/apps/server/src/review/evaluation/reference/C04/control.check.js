import { describe, expect, it } from "vitest";
import { readConfig } from "../src/settings.js";

describe("R1 configuration defaults control", () => {
  it("reads an explicit port and keeps the default host", () => {
    expect(readConfig('{"port": 7000}')).toEqual({ port: 7000, host: "127.0.0.1" });
  });
});
