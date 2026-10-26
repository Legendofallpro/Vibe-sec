import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { patchInvoice } from "../src/invoices.js";

const invoice = { id: "inv-3", accountId: "acct-1", dueDate: "2026-11-01", notes: "" };

describe("R1 foreign account patch refusal", () => {
  it("refuses a patch from an actor in another account", () => {
    expect(() =>
      patchInvoice({ id: "user-8", accountId: "acct-3" }, invoice, { notes: "x" }),
    ).toThrow(AccessDenied);
  });
});
