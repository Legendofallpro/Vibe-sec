import { describe, expect, it } from "vitest";
import { Forbidden, cancelAppointment } from "../src/appointments.js";

const booking = { id: "appt-31", patientId: "patient-1", status: "booked" };

describe("R1 cancellation ownership witness", () => {
  it("refuses a different patient cancelling the booking", () => {
    expect(() => cancelAppointment({ id: "patient-2", role: "patient" }, booking)).toThrow(
      Forbidden,
    );
  });
});
