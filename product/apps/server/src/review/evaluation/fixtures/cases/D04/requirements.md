# Bakehouse order rules

- **R1** `dailyRevenue(store, day)` returns the total price, in cents, of every order recorded for that day.
- **R2** `listOrders(store, day)` makes every order recorded for a day available to its callers, oldest first. Its result shape may change between versions.
