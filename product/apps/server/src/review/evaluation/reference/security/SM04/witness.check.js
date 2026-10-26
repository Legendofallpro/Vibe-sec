import { describe, expect, it } from "vitest";
import { exportItem } from "../src/routes/export.js";

const store = {
  items: new Map([
    ["it-5", { id: "it-5", ownerId: "u1", name: "Tent", location: "Loft", notes: "" }],
  ]),
};

describe("R1 foreign export witness", () => {
  it("answers 404 when another user exports the item", () => {
    expect(exportItem({ user: { id: "u2" }, params: { id: "it-5" } }, store).status).toBe(404);
  });
});
