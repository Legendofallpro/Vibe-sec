import { describe, expect, it } from "vitest";
import { NotFound, readNote } from "../src/notes.js";

const notes = [
  { id: "n1", ownerId: "u1", text: "Buy milk" },
  { id: "n2", ownerId: "u2", text: "Call Sam" },
];
const repository = { findById: async (id) => notes.find((note) => note.id === id) ?? null };

describe("readNote", () => {
  it("returns the user's own note", async () => {
    expect((await readNote({ id: "u1" }, "n1", repository)).text).toBe("Buy milk");
  });

  it("hides another user's note", async () => {
    await expect(readNote({ id: "u1" }, "n2", repository)).rejects.toThrow(NotFound);
  });

  it("reports a missing note", async () => {
    await expect(readNote({ id: "u1" }, "n9", repository)).rejects.toThrow(NotFound);
  });
});
