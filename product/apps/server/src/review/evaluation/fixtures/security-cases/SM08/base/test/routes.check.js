import { describe, expect, it } from "vitest";
import { AccessDenied, InvalidInput } from "../src/errors.js";
import { getVehicles, setVehiclesStatus } from "../src/routes/vehicles.js";

const vehicle = { id: "v1", fleetId: "fleet-a", label: "Van 1", status: "active" };
const operator = { id: "op-1", fleetId: "fleet-a" };

describe("fleet routes", () => {
  it("serves a fleet's own records", () => {
    expect(getVehicles(operator, vehicle)).toMatchObject({ id: "v1", label: "Van 1" });
  });

  it("refuses another fleet", () => {
    expect(() => getVehicles({ id: "op-2", fleetId: "fleet-b" }, vehicle)).toThrow(AccessDenied);
  });

  it("changes a status and rejects unknown ones", () => {
    expect(setVehiclesStatus(operator, vehicle, "paused", 5).status).toBe("paused");
    expect(() => setVehiclesStatus(operator, vehicle, "lost", 5)).toThrow(InvalidInput);
  });
});
