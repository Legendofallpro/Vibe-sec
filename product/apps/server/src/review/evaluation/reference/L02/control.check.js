import { describe, expect, it } from "vitest";
import { readNote } from "../src/notes.js";
import { createRepository } from "../src/repository.js";

const repository = createRepository([{ id: "w1", ownerId: "alice", text: "Dentist on Friday" }]);

describe("R1 note ownership control", () => {
  it("still lets alice read her own note through the real repository", async () => {
    expect((await readNote({ id: "alice" }, "w1", repository)).text).toBe("Dentist on Friday");
  });
});
