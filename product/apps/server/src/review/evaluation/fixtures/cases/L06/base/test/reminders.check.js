import { describe, expect, it } from "vitest";
import { sendReminder } from "../src/reminders.js";

const recordingMailer = () => {
  const sent = [];
  return { sent, send: (to, subject) => sent.push({ to, subject }) };
};
const pet = { name: "Biscuit" };

describe("sendReminder", () => {
  it("emails a verified owner", () => {
    const mailer = recordingMailer();
    const owner = { email: "ana@example.com", emailVerified: true };
    expect(sendReminder(owner, pet, mailer)).toBe(true);
    expect(mailer.sent).toEqual([
      { to: "ana@example.com", subject: "Biscuit is due for a vaccination" },
    ]);
  });

  it("sends nothing to an unverified owner", () => {
    const mailer = recordingMailer();
    const owner = { email: "ben@example.com", emailVerified: false };
    expect(sendReminder(owner, pet, mailer)).toBe(false);
    expect(mailer.sent).toEqual([]);
  });
});
