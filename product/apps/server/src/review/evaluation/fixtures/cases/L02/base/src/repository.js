/** The app's note repository. findById looks a note up by its id. */
export function createRepository(notes) {
  return {
    findById: async (id) => notes.find((note) => note.id === id) ?? null,
  };
}
