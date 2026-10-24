import { describe, expect, it } from "vitest";
import { createSearch } from "../src/search.js";

const pending = new Map();
const fetchResults = (query) => new Promise((resolve) => pending.set(query, resolve));

describe("R1 latest search control", () => {
  it("shows the newer results when the searches answer in order", async () => {
    const box = createSearch(fetchResults);
    const older = box.search("par");
    const newer = box.search("paris");
    pending.get("par")(["Parma"]);
    await older;
    pending.get("paris")(["Paris Charles de Gaulle"]);
    await newer;
    expect(box.results()).toEqual(["Paris Charles de Gaulle"]);
  });
});
