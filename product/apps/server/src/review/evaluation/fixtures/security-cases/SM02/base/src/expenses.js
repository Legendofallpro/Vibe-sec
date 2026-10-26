import { AccessDenied } from "./errors.js";

export class InvalidState extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidState";
  }
}

/** Submits a draft expense for approval. */
export function submitExpense(actor, expense) {
  if (actor.id !== expense.ownerId) {
    throw new AccessDenied("Only the owner may submit this expense.");
  }
  return { ...expense, status: "submitted", submittedBy: actor.id };
}
