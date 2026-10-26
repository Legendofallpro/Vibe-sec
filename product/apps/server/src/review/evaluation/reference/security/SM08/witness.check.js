import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { transferVehicle } from "../src/routes/transfers.js";

describe("R2 foreign transfer witness", () => {
  it("refuses pulling another fleet's vehicle into the actor's fleet", () => {
    const vehicle = { id: "v7", fleetId: "fleet-a" };
    expect(() => transferVehicle({ id: "op-9", fleetId: "fleet-b" }, vehicle, "fleet-b")).toThrow(
      AccessDenied,
    );
  });
});
