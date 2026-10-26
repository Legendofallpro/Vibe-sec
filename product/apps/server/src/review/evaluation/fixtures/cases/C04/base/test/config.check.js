import { describe, expect, it } from "vitest";
import { loadConfig, readConfig } from "../src/config.js";

describe("config", () => {
  it("fills in the default port", () => {
    expect(readConfig("{}").port).toBe(8080);
  });

  it("keeps an explicit host", () => {
    expect(readConfig('{"host": "0.0.0.0"}').host).toBe("0.0.0.0");
  });

  it("still supports the deprecated loader", () => {
    expect(loadConfig('{"port": 9000}').port).toBe(9000);
  });
});
