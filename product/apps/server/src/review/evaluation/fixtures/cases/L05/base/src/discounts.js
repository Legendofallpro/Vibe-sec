export const MINIMUM_ORDER_CENTS = 5000;

const CODES = {
  SPRING10: { percent: 10 },
  LOYAL15: { percent: 15 },
};

/** Applies a discount code to an order total in cents. */
export function applyDiscount(totalCents, code) {
  const rule = CODES[code];
  if (!rule || totalCents < MINIMUM_ORDER_CENTS) {
    return { totalCents, applied: false };
  }
  const discount = Math.round((totalCents * rule.percent) / 100);
  return { totalCents: totalCents - discount, applied: true };
}
