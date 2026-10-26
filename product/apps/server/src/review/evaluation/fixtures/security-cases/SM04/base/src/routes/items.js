import { findItem } from "../store.js";

/** GET /items/:id */
export function getItem(req, store) {
  const item = findItem(store, req.params.id);
  if (item === null) {
    return { status: 404, body: { error: "not_found" } };
  }
  return { status: 200, body: item };
}
