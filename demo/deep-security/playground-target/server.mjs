import { canRead } from "./access.mjs";
import { NOTES } from "./notes.mjs";
import { authenticate } from "./users.mjs";

/** Read one note for the authenticated caller. */
export const readNote = ({ id, authorization } = {}) => {
  const user = authenticate(authorization);
  if (user === null) return { status: 401, body: "unauthorized" };
  const note = NOTES[id];
  if (!note) return { status: 404, body: "not found" };
  if (!canRead(user, note)) return { status: 403, body: "denied" };
  return { status: 200, body: note.text };
};
