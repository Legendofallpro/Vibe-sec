import { describe, expect, it } from "vitest";
import { patchInvoice } from "../src/invoices.js";

const invoice = { id: "inv-9", accountId: "acct-1", dueDate: "2026-11-01", notes: "" };

describe("R1 same-account patch control", () => {
  it("lets an account member patch notes and ignores other fields", () => {
    const patched = patchInvoice({ id: "user-3", accountId: "acct-1" }, invoice, {
      notes: "ok",
      accountId: "acct-2",
    });
    expect([patched.notes, patched.accountId]).toEqual(["ok", "acct-1"]);
  });
});
