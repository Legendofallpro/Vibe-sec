/** Returns the tax in whole cents for an amount in cents at a percentage rate, rounding half up. */
export function taxCents(amountCents, ratePercent) {
  const exact = (amountCents * ratePercent) / 100;
  return Math.floor(exact + 0.5);
}
