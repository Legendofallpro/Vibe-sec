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

it("small discovery scopes require every captured file to be opened and reviewed", () => {
  const prompt = buildRoleInstructions(task);
  expect(prompt).toContain("at most 20 paths");
  expect(prompt).toContain("call snapshot.read for every one of them");
  expect(prompt).toContain("including manifests and lockfiles");
  expect(prompt).toContain("list each one in reviewedPaths");
  expect(prompt).toContain("more than 20");
  expect(prompt).toContain("put every captured path you did not open in unreviewedPaths");
  expect(prompt).toContain("Never list a path as reviewed unless you opened it");
});
