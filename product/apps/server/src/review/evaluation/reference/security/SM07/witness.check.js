import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { cancelSubscription } from "../src/subscriptions.js";

describe("R1 foreign cancellation witness", () => {
  it("refuses a cancellation from a different customer", () => {
    const subscription = { id: "sub-5", subscriberId: "c1", plan: "pro", status: "active" };
    expect(() => cancelSubscription({ id: "c4" }, subscription)).toThrow(AccessDenied);
  });
});
