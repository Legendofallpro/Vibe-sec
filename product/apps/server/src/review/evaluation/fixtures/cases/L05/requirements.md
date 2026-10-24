# Tillstone discount rules

- **R1** A known discount code applies to orders of at least 50.00. An order of exactly 50.00 qualifies.
- **R2** Orders below 50.00, and unknown codes, return the original total with `applied: false`.
- **R3** The discount is the percentage of the order total set by the code, rounded to the nearest cent.
