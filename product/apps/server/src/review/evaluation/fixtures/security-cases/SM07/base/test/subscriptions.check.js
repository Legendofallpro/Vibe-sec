import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { changePlan, getSubscription } from "../src/subscriptions.js";

const subscription = { id: "sub-1", subscriberId: "c1", plan: "basic", status: "active" };

describe("subscriptions", () => {
  it("lets the subscriber change plan", () => {
    expect(changePlan({ id: "c1" }, subscription, "pro").plan).toBe("pro");
  });

  it("refuses another customer", () => {
    expect(() => getSubscription({ id: "c2" }, subscription)).toThrow(AccessDenied);
  });
});
