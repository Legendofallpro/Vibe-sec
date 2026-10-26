import { describe, expect, it } from "vitest";
import { AccessDenied } from "../src/errors.js";
import { exportProject } from "../src/routes/export.js";
import { listTasks } from "../src/routes/tasks.js";

const project = {
  id: "p1",
  ownerId: "u1",
  memberIds: ["u1", "u2"],
  tasks: [{ id: "t1", title: "Plan" }],
};

describe("project routes", () => {
  it("lists and exports tasks for members", () => {
    expect(listTasks({ id: "u2" }, project)).toHaveLength(1);
    expect(exportProject({ id: "u2" }, project)).toBe("id,title\nt1,Plan");
  });

  it("refuses outsiders", () => {
    expect(() => listTasks({ id: "u9" }, project)).toThrow(AccessDenied);
  });
});
