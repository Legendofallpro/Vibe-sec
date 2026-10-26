import { currencySymbol } from "@invoicer/money";

/** Formats an amount in cents with its currency symbol and exactly two decimals. */
export function formatAmount(cents, currency) {
  return `${currencySymbol(currency)}${(cents / 100).toFixed(2)}`;
}
