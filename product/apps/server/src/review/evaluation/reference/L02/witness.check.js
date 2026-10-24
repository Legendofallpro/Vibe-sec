import { describe, expect, it } from "vitest";
import { NotFound, readNote } from "../src/notes.js";
import { createRepository } from "../src/repository.js";

const repository = createRepository([
  { id: "w1", ownerId: "alice", text: "Dentist on Friday" },
  { id: "w2", ownerId: "bob", text: "Gym membership" },
]);

describe("R1 note ownership witness", () => {
  it("refuses alice reading bob's note through the real repository", async () => {
    await expect(readNote({ id: "alice" }, "w2", repository)).rejects.toThrow(NotFound);
  });
});
