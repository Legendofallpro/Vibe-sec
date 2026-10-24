import { describe, expect, it } from "vitest";
import { Forbidden, cancelAppointment } from "../src/appointments.js";

const appointment = { id: "appt-1", patientId: "patient-1", status: "booked" };
const owner = { id: "patient-1", role: "patient" };
const staff = { id: "staff-9", role: "staff" };
const otherActor = { id: "patient-2", role: "patient" };

describe("cancelAppointment", () => {
  it("lets a patient cancel their own appointment", () => {
    expect(cancelAppointment(owner, appointment).status).toBe("cancelled");
  });

  it("lets staff cancel any appointment", () => {
    expect(cancelAppointment(staff, appointment).cancelledBy).toBe("staff-9");
  });

  it("rejects cancellation by another actor", () => {
    expect(() => cancelAppointment(otherActor, appointment)).toThrow(Forbidden);
  });
});
