import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { openDocument } from "../src/documents.js";

const doc = { id: "doc-1", ownerId: "u1", sharedWith: [] };

describe("openDocument", () => {
  it("opens the owner's document", () => {
    expect(openDocument({ id: "u1", role: "member" }, doc)).toBe(doc);
  });

  it("refuses a stranger", () => {
    expect(() => openDocument({ id: "u2", role: "member" }, doc)).toThrow(AccessDenied);
  });
});
