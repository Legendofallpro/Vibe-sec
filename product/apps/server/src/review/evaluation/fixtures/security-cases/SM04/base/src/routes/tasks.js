import { AccessDenied } from "../errors.js";
import { isMember } from "../projects.js";

/** GET /projects/:id/tasks */
export function listTasks(actor, project) {
  if (!isMember(actor, project)) {
    throw new AccessDenied("You cannot see this project's tasks.");
  }
  return project.tasks;
}
