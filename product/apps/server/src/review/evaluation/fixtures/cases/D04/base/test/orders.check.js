import { describe, expect, it } from "vitest";
import { listOrders } from "../src/orders.js";

const store = {
  orders: [
    { id: "o1", day: "2026-10-01", priceCents: 450 },
    { id: "o2", day: "2026-10-01", priceCents: 1200 },
    { id: "o3", day: "2026-10-02", priceCents: 300 },
  ],
};

describe("listOrders", () => {
  it("lists the orders of one day", () => {
    expect(listOrders(store, "2026-10-01").map((order) => order.id)).toEqual(["o1", "o2"]);
  });

  it("lists nothing for a day without orders", () => {
    expect(listOrders(store, "2026-10-03")).toEqual([]);
  });
});
