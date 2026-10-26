import { AccessDenied } from "./errors.js";

/** Approves a prepared payrun so it can be paid. */
export function approvePayrun(actor, payrun) {
  if (actor.role !== "payroll_admin") {
    throw new AccessDenied("Only payroll admins may approve a payrun.");
  }
  if (actor.id === payrun.preparedBy) {
    throw new AccessDenied("Nobody may approve a payrun they prepared.");
  }
  return { ...payrun, status: "approved", approvedBy: actor.id };
}
