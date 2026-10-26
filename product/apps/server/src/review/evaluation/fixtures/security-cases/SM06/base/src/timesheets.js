import { weekOf } from "@timesheets/calendar";
import { AccessDenied } from "./errors.js";

/** Submits a timesheet for the week containing `day`. */
export function submitTimesheet(actor, sheet, day) {
  if (actor.id !== sheet.employeeId) {
    throw new AccessDenied("Employees submit only their own timesheets.");
  }
  return { ...sheet, week: weekOf(day), status: "submitted" };
}
