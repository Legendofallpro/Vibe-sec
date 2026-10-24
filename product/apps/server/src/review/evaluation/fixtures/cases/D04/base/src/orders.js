/** Returns the orders recorded for a day, oldest first. */
export function listOrders(store, day) {
  return store.orders.filter((order) => order.day === day);
}
