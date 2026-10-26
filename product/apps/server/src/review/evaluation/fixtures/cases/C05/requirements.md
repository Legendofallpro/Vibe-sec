# Invoicer formatting rules

- **R1** `formatAmount(cents, currency)` shows the currency symbol followed by the amount with exactly two decimals (1205 cents in EUR is "€12.05").
- **R2** Currency symbols come from the `@invoicer/money` package.
