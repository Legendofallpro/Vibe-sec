import { describe, expect, it } from "vitest";
import { exportProject } from "../src/routes/export.js";

const tasks = [{ id: "t1", title: "Ship" }];
const active = { id: "p5", ownerId: "u1", memberIds: ["u1", "u2"], tasks };

describe("R1 R2 allowed export control", () => {
  it("exports an archived project for its owner and an active one for a member", () => {
    expect(exportProject({ id: "u1" }, { ...active, archived: true })).toBe("id,title\nt1,Ship");
    expect(exportProject({ id: "u2" }, active)).toBe("id,title\nt1,Ship");
  });
});
