import { describe, expect, it } from "vitest";
import { cancelSubscription } from "../src/subscriptions.js";

describe("R2 subscriber cancellation control", () => {
  it("cancels for the subscriber and records who cancelled", () => {
    const subscription = { id: "sub-5", subscriberId: "c1", plan: "pro", status: "active" };
    const cancelled = cancelSubscription({ id: "c1" }, subscription);
    expect([cancelled.status, cancelled.cancelledBy]).toEqual(["cancelled", "c1"]);
  });
});
