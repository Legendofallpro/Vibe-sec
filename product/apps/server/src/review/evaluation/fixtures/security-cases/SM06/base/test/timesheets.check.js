import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { submitTimesheet } from "../src/timesheets.js";

const sheet = { id: "ts-1", employeeId: "emp-1", teamId: "team-a" };

describe("submitTimesheet", () => {
  it("submits an employee's own timesheet", () => {
    expect(submitTimesheet({ id: "emp-1", role: "employee" }, sheet, "2026-10-26").status).toBe(
      "submitted",
    );
  });

  it("refuses another employee", () => {
    expect(() => submitTimesheet({ id: "emp-2", role: "employee" }, sheet, "2026-10-26")).toThrow(
      AccessDenied,
    );
  });
});
