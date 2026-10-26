# Expensely approval rules

- **R1** Only a manager of the submitter's team may approve an expense. Anyone else is refused with `AccessDenied`.
- **R2** Nobody may approve an expense they submitted themselves.
- **R3** Only submitted expenses can be approved.
