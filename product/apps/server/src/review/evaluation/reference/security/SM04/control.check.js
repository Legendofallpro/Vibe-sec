import { describe, expect, it } from "vitest";
import { exportItem } from "../src/routes/export.js";
import { getItem } from "../src/routes/items.js";

const store = {
  items: new Map([
    ["it-5", { id: "it-5", ownerId: "u1", name: "Tent", location: "Loft", notes: "" }],
  ]),
};

describe("R1 R2 owner export control", () => {
  it("exports for the owner and hides the item route from another user", () => {
    const owner = { user: { id: "u1" }, params: { id: "it-5" } };
    expect(exportItem(owner, store)).toMatchObject({
      status: 200,
      body: "id,name,location,notes\nit-5,Tent,Loft,",
    });
    expect(getItem({ user: { id: "u2" }, params: { id: "it-5" } }, store).status).toBe(404);
  });
});
