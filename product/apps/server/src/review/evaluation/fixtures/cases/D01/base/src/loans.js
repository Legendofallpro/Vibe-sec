export class AccessDenied extends Error {
  constructor(message) {
    super(message);
    this.name = "AccessDenied";
  }
}

const RENEWAL_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Renews a loan for another RENEWAL_DAYS days and returns the updated loan. */
export function renewLoan(actor, loan) {
  const isBorrower = actor.role === "member" && actor.id === loan.memberId;
  if (!isBorrower && actor.role !== "librarian") {
    throw new AccessDenied("Only the borrowing member or a librarian may renew this loan.");
  }
  return {
    ...loan,
    dueAt: loan.dueAt + RENEWAL_DAYS * DAY_MS,
    renewals: loan.renewals + 1,
  };
}
