/** Whether the actor is a member of the project. */
export function isMember(actor, project) {
  return project.memberIds.includes(actor.id);
}
