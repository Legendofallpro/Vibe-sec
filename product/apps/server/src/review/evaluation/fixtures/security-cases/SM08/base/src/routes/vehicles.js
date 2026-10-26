import { AccessDenied } from "../errors.js";
import { sameFleet } from "../access.js";

/** GET /vehicles/:id */
export function getVehicles(actor, record) {
  if (!sameFleet(actor, record)) {
    throw new AccessDenied("This record belongs to another fleet.");
  }
  return record;
}
