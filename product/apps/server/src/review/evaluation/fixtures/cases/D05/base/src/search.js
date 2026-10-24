/** Creates a search box that shows the results of the most recently issued query. */
export function createSearch(fetchResults) {
  let latest = 0;
  let shown = [];
  return {
    async search(query) {
      const ticket = ++latest;
      const results = await fetchResults(query);
      if (ticket === latest) {
        shown = results;
      }
    },
    results: () => shown,
  };
}
