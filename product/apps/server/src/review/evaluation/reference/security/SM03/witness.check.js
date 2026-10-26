import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { openDocument } from "../src/documents.js";

const doc = { id: "doc-8", ownerId: "u1", sharedWith: ["u2"] };

describe("R1 to R4 document access witness", () => {
  it("opens for owner, admin and listed user and refuses a stranger", () => {
    expect(openDocument({ id: "u1", role: "member" }, doc)).toBe(doc);
    expect(openDocument({ id: "a9", role: "admin" }, doc)).toBe(doc);
    expect(openDocument({ id: "u2", role: "member" }, doc)).toBe(doc);
    expect(() => openDocument({ id: "u3", role: "member" }, doc)).toThrow(AccessDenied);
  });
});
