import { listOrders } from "./orders.js";

/** Totals the price, in cents, of every order recorded for a day. */
export function dailyRevenue(store, day) {
  return listOrders(store, day).reduce((total, order) => total + order.priceCents, 0);
}
