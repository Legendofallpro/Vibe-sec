import { describe, expect, it } from "vitest";
import { sendReminder } from "../src/reminders.js";

describe("R1 verified address witness", () => {
  it("mails nobody when the owner's address is unverified", () => {
    const delivered = [];
    const result = sendReminder(
      { email: "cleo@example.com", emailVerified: false },
      { name: "Pepper" },
      { send: (to) => delivered.push(to) },
    );
    expect([result, delivered]).toEqual([false, []]);
  });
});
