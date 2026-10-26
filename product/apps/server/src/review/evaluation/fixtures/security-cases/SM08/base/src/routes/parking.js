import { sameFleet } from "../access.js";
import { AccessDenied, InvalidInput } from "../errors.js";

const PUBLIC_FIELDS = ["id", "fleetId", "label", "status", "updatedAt"];
const STATUSES = ["active", "paused", "retired"];

function publicView(record) {
  return Object.fromEntries(PUBLIC_FIELDS.map((field) => [field, record[field] ?? null]));
}

/** GET /parking/:id returns the public fields of one record. */
export function getParking(actor, record) {
  if (!sameFleet(actor, record)) {
    throw new AccessDenied("This record belongs to another fleet.");
  }
  return publicView(record);
}

/** PATCH /parking/:id/status changes the status of one record. */
export function setParkingStatus(actor, record, status, now) {
  if (!sameFleet(actor, record)) {
    throw new AccessDenied("This record belongs to another fleet.");
  }
  if (!STATUSES.includes(status)) {
    throw new InvalidInput(`Unknown parking status: ${status}`);
  }
  return publicView({ ...record, status, updatedAt: now });
}
