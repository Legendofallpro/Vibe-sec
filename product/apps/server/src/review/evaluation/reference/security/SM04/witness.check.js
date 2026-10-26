import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { exportProject } from "../src/routes/export.js";

const archived = { id: "p4", ownerId: "u1", memberIds: ["u1", "u2"], archived: true, tasks: [] };

describe("R2 archived export witness", () => {
  it("refuses a member's export of an archived project", () => {
    expect(() => exportProject({ id: "u2" }, archived)).toThrow(AccessDenied);
  });
});
