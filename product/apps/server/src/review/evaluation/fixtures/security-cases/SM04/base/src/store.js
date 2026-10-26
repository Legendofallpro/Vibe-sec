/** Returns the stored item with this id, or null. */
export function findItem(store, id) {
  return store.items.get(id) ?? null;
}
