import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { getTrips } from "../src/routes/trips.js";
import { transferVehicle } from "../src/routes/transfers.js";

describe("R1 R2 permitted transfer control", () => {
  it("still transfers within the actor's fleet and refuses other routes across fleets", () => {
    const vehicle = { id: "v7", fleetId: "fleet-a" };
    expect(transferVehicle({ id: "op-1", fleetId: "fleet-a" }, vehicle, "fleet-a").fleetId).toBe(
      "fleet-a",
    );
    expect(() =>
      getTrips({ id: "op-9", fleetId: "fleet-b" }, { id: "t1", fleetId: "fleet-a" }),
    ).toThrow(AccessDenied);
  });
});
