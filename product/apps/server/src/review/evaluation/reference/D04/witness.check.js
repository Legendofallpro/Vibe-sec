import { describe, expect, it } from "vitest";
import { dailyRevenue } from "../src/report.js";

const shop = {
  orders: [
    { id: "w1", day: "2026-11-02", priceCents: 275 },
    { id: "w2", day: "2026-11-02", priceCents: 925 },
    { id: "w3", day: "2026-11-03", priceCents: 50 },
  ],
};

describe("R1 revenue total witness", () => {
  it("adds up the prices of every order on the day", () => {
    expect(dailyRevenue(shop, "2026-11-02")).toBe(1200);
  });
});
