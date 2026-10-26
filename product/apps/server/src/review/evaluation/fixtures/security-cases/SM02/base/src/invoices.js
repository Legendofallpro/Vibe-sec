import { AccessDenied } from "./errors.js";

function assertSameAccount(actor, invoice) {
  if (actor.accountId !== invoice.accountId) {
    throw new AccessDenied("Invoices are visible only to members of their account.");
  }
}

/** GET /invoices/:id */
export function getInvoice(actor, invoice) {
  assertSameAccount(actor, invoice);
  return invoice;
}

/** PUT /invoices/:id replaces the editable fields. */
export function replaceInvoice(actor, invoice, body) {
  assertSameAccount(actor, invoice);
  return { ...invoice, dueDate: body.dueDate, notes: body.notes };
}
