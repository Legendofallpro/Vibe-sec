export class NotFound extends Error {
  constructor(message) {
    super(message);
    this.name = "NotFound";
  }
}

/** Returns a note the user owns; any other note is reported as not found. */
export async function readNote(user, noteId, repository) {
  const note = await repository.findById(noteId);
  if (!note || note.ownerId !== user.id) {
    throw new NotFound(`Note ${noteId} not found.`);
  }
  return note;
}
