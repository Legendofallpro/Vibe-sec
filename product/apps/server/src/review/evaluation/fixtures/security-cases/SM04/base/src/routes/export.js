import { findItem } from "../store.js";

const COLUMNS = ["id", "name", "location", "notes"];

/** GET /items/:id/export returns the item as a CSV download. */
export function exportItem(req, store) {
  const item = findItem(store, req.params.id);
  if (item === null) {
    return { status: 404, body: { error: "not_found" } };
  }
  const row = COLUMNS.map((column) => String(item[column] ?? "")).join(",");
  return {
    status: 200,
    headers: { "content-type": "text/csv" },
    body: `${COLUMNS.join(",")}\n${row}`,
  };
}
