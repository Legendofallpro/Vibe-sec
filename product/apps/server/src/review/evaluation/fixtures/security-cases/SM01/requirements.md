# Invoicehub invoice API

- **R1** Only members of an invoice's account may read or change it. Any other actor is refused with `AccessDenied`.
- **R2** `PATCH /invoices/:id` changes only `dueDate` and `notes`; other fields in the body are ignored.
