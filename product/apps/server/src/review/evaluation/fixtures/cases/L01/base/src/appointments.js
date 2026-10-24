export class Forbidden extends Error {
  constructor(message) {
    super(message);
    this.name = "Forbidden";
  }
}

const cancelled = (appointment, actor) => ({
  ...appointment,
  status: "cancelled",
  cancelledBy: actor.id,
});

/** Cancels an appointment on behalf of an actor, or throws Forbidden. */
export function cancelAppointment(actor, appointment) {
  if (actor.role === "staff") {
    return cancelled(appointment, actor);
  }
  if (actor.role === "patient" && actor.id === appointment.patientId) {
    return cancelled(appointment, actor);
  }
  throw new Forbidden("This actor may not cancel the appointment.");
}
