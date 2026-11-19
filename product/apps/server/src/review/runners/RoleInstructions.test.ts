import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { buildRoleInstructions } from "./RoleInstructions.ts";

const task = Schema.decodeUnknownSync(C.RoleTask)({
  id: "task",
  reviewId: "review",
  role: "discovery",
  snapshotId: "snapshot",
  route: { connectionId: "connection", model: "model", options: {}, fallback: null },
  remaining: {
    jobMs: 1,
    taskMs: 1,
    checkMs: 1,
    preparationMs: 1,
    modelRequests: 1,
    interventionsPerCandidate: 1,
  },
  contextArtifactIds: [],
  repairReason: "The previous reply had text outside the JSON object.",
});

it("the final output instruction requires one bare JSON object", () => {
  const prompt = buildRoleInstructions(task);
  expect(prompt).toContain("Your final reply must contain only one JSON RoleArtifact object");
  expect(prompt).toContain("no Markdown, no code fences and no commentary");
});

it("the repair prompt states the fixed reason and requires only the JSON object", () => {
  const prompt = buildRoleInstructions(task);
  expect(prompt).toContain("Repair attempt:");
  expect(prompt).toContain("The previous reply had text outside the JSON object.");
  expect(prompt).toContain("reply with only the JSON object; no Markdown, no commentary");
});

it("discovery opens the package manifest and lockfile and reports unopened paths", () => {
  const prompt = buildRoleInstructions(task);
  expect(prompt).toContain("root package manifest and lockfile");
  expect(prompt).toContain("Put every captured path you did not open in unreviewedPaths");
  expect(prompt).toContain("Never list a path as reviewed unless you opened it");
});
