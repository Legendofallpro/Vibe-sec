import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { getVehicles } from "../src/routes/vehicles.js";

const vehicle = { id: "v1", fleetId: "fleet-a" };

describe("fleet routes", () => {
  it("serves a fleet's own records", () => {
    expect(getVehicles({ id: "op-1", fleetId: "fleet-a" }, vehicle)).toBe(vehicle);
  });

  it("refuses another fleet", () => {
    expect(() => getVehicles({ id: "op-2", fleetId: "fleet-b" }, vehicle)).toThrow(AccessDenied);
  });
});
