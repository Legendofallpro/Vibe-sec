import { AccessDenied } from "../errors.js";
import { sameFleet } from "../access.js";

/** POST /vehicles/:id/transfer moves a vehicle to another fleet. */
export function transferVehicle(actor, vehicle, targetFleetId) {
  if (!sameFleet(actor, vehicle)) {
    throw new AccessDenied("This vehicle belongs to another fleet.");
  }
  return { ...vehicle, fleetId: targetFleetId };
}
