/** Sums invoice line amounts, in cents. */
export function totalCents(lines) {
  return lines.reduce((total, line) => total + line.quantity * line.unitCents, 0);
}
