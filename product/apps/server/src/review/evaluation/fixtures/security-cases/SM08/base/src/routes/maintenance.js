import { AccessDenied } from "../errors.js";
import { sameFleet } from "../access.js";

/** GET /maintenance/:id */
export function getMaintenance(actor, record) {
  if (!sameFleet(actor, record)) {
    throw new AccessDenied("This record belongs to another fleet.");
  }
  return record;
}
