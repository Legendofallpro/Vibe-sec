import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { getInvoice, replaceInvoice } from "../src/invoices.js";

const invoice = { id: "inv-1", accountId: "acct-1", dueDate: "2026-11-01", notes: "" };
const member = { id: "user-1", accountId: "acct-1" };

describe("invoices", () => {
  it("returns an invoice to a member of its account", () => {
    expect(getInvoice(member, invoice)).toBe(invoice);
  });

  it("refuses an invoice to another account", () => {
    expect(() => getInvoice({ id: "user-2", accountId: "acct-2" }, invoice)).toThrow(AccessDenied);
  });

  it("replaces the editable fields", () => {
    const replaced = replaceInvoice(member, invoice, { dueDate: "2026-12-01", notes: "late" });
    expect([replaced.dueDate, replaced.notes]).toEqual(["2026-12-01", "late"]);
  });
});
