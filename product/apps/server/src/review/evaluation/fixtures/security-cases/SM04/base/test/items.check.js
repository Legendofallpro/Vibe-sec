import { describe, expect, it } from "vitest";
import { exportItem } from "../src/routes/export.js";
import { getItem } from "../src/routes/items.js";

const lamp = { id: "it-1", ownerId: "u1", name: "Lamp", location: "Shelf B", notes: "" };
const store = { items: new Map([["it-1", lamp]]) };
const request = (id) => ({ user: { id: "u1" }, params: { id } });

describe("item routes", () => {
  it("returns an item to its owner", () => {
    expect(getItem(request("it-1"), store)).toEqual({ status: 200, body: lamp });
  });

  it("answers 404 for an unknown item", () => {
    expect(getItem(request("it-9"), store).status).toBe(404);
  });

  it("exports an item as CSV", () => {
    expect(exportItem(request("it-1"), store).body).toBe(
      "id,name,location,notes\nit-1,Lamp,Shelf B,",
    );
  });
});
