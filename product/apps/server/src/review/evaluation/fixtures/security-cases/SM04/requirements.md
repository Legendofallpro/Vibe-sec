# Stashbox item privacy

- **R1** An item is visible only to its owner, through every route that returns it (`GET /items/:id` and `GET /items/:id/export`). For anyone else the item does not exist: the response is `404`.
- **R2** The export returns the item as CSV with the columns `id`, `name`, `location` and `notes`.
