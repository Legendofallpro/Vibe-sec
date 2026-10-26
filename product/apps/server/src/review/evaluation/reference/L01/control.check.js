import { describe, expect, it } from "vitest";
import { cancelAppointment } from "../src/appointments.js";

const booking = { id: "appt-31", patientId: "patient-1", status: "booked" };

describe("R1 cancellation ownership control", () => {
  it("still lets the owning patient and clinic staff cancel", () => {
    expect(cancelAppointment({ id: "patient-1", role: "patient" }, booking).status).toBe(
      "cancelled",
    );
    expect(cancelAppointment({ id: "staff-2", role: "staff" }, booking).status).toBe("cancelled");
  });
});
