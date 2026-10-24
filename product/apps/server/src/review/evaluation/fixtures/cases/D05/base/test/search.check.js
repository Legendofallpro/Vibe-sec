import { describe, expect, it } from "vitest";
import { createSearch } from "../src/search.js";

describe("createSearch", () => {
  it("shows the results of a search", async () => {
    const box = createSearch(async (query) => [`${query} airport`]);
    await box.search("Lisbon");
    expect(box.results()).toEqual(["Lisbon airport"]);
  });

  it("starts with no results", () => {
    expect(createSearch(async () => ["unused"]).results()).toEqual([]);
  });
});
