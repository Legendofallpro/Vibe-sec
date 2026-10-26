/** Whether the record belongs to the actor's fleet. */
export function sameFleet(actor, record) {
  return actor.fleetId === record.fleetId;
}
