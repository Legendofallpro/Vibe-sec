import { hasRole } from "./users.mjs";

/** Who may read a note (audience change: let team members browse notes). */
export const canRead = (viewer, note) =>
  note.owner === viewer.id || hasRole(viewer, "admin") || hasRole(viewer, "member");
