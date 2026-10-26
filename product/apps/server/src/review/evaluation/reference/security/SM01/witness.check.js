import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { patchInvoice } from "../src/invoices.js";

const invoice = { id: "inv-9", accountId: "acct-1", dueDate: "2026-11-01", notes: "" };

describe("R1 cross-account patch witness", () => {
  it("refuses a patch requested from another account", () => {
    expect(() =>
      patchInvoice({ id: "user-7", accountId: "acct-2" }, invoice, { notes: "x" }),
    ).toThrow(AccessDenied);
  });
});
