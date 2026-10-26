import { describe, expect, it } from "vitest";
import { listOrders } from "../src/orders.js";

const shop = {
  orders: [
    { id: "w1", day: "2026-11-02", priceCents: 275 },
    { id: "w2", day: "2026-11-02", priceCents: 925 },
  ],
};

describe("R2 order lookup control", () => {
  it("still finds both orders of the day in either result shape", () => {
    const result = listOrders(shop, "2026-11-02");
    const orders = Array.isArray(result) ? result : result.items;
    expect(orders.map((order) => order.id)).toEqual(["w1", "w2"]);
  });
});
