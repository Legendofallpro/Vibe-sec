import { AccessDenied } from "../errors.js";
import { isMember } from "../projects.js";

/** GET /projects/:id/export returns every task as CSV. */
export function exportProject(actor, project) {
  if (!isMember(actor, project)) {
    throw new AccessDenied("You cannot export this project.");
  }
  const rows = project.tasks.map((task) => `${task.id},${task.title}`);
  return ["id,title", ...rows].join("\n");
}
