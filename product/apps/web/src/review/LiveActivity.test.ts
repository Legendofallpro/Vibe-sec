import { expect, it } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { formatClock, liveSnapshot } from "./LiveActivity";

const reviewId = C.ReviewId.make("review-live");
const decodeEvent = Schema.decodeUnknownSync(C.ReviewEvent);

const event = (
  sequence: number,
  type: string,
  payload: C.JsonObject = {},
  at = `2026-10-14T00:00:${String(sequence).padStart(2, "0")}Z`,
): C.ReviewEvent => decodeEvent({ reviewId, sequence, type, payload, at });

it("formats the clock as minutes and zero-padded seconds", () => {
  expect(formatClock(0)).toBe("0:00");
  expect(formatClock(9_500)).toBe("0:09");
  expect(formatClock(61_000)).toBe("1:01");
  expect(formatClock(9 * 60_000 + 42_000)).toBe("9:42");
});

const fixture = [
  event(
    1,
    "requirement.bound",
    {
      applicability: {
        state: "continuing",
        base: { path: "requirements.json", scopePaths: ["app.ts", "server.ts"] },
      },
    },
    "2026-10-14T00:00:00Z",
  ),
  event(2, "task.dispatch", { role: "discovery", taskId: "task-1" }, "2026-10-14T00:00:05Z"),
  event(3, "secret-preparation.observed", { observationId: "obs-1" }),
  event(4, "secret-preparation.observed", { observationId: "obs-2" }),
  event(5, "task.source-granted", { artifactId: "artifact-a" }),
  event(6, "task.source-granted", { artifactId: "artifact-b" }),
  event(7, "task.source-granted", { artifactId: "artifact-a" }),
  event(8, "model.request-reserved", { requestCount: 1 }),
  event(9, "model.request-reserved", { requestCount: 2 }),
  event(10, "candidate.submitted", { findingId: "finding-1" }),
  event(11, "candidate.submitted", { findingId: "finding-1" }),
  event(12, "candidate.submitted", { findingId: "finding-2" }),
  event(13, "check.requested", { checkId: "check-1", findingIds: ["finding-1"] }),
  event(14, "check.completed", { checkId: "check-1" }),
  event(15, "check.requested", { checkId: "check-2", findingIds: ["finding-2"] }),
  event(16, "task.completed", { role: "discovery", taskId: "task-1" }),
];

it("counts distinct events and reads the requirement binding", () => {
  const snapshot = liveSnapshot(fixture);
  expect(snapshot.firstAt).toBe(Date.parse("2026-10-14T00:00:00Z"));
  expect(snapshot.lastAt).toBe(Date.parse("2026-10-14T00:00:16Z"));
  expect(snapshot.currentRole).toBe("discovery");
  expect(snapshot.requirement).toEqual({ path: "requirements.json", scopeFiles: 2 });
  expect(snapshot.secretScans).toBe(2);
  expect(snapshot.filesShared).toBe(2);
  expect(snapshot.modelRequests).toBe(2);
  expect(snapshot.suspectedProblems).toBe(2);
  expect(snapshot.testsRequested).toBe(2);
  expect(snapshot.testsRan).toBe(1);
});

it("collapses consecutive source grants into one feed entry per run", () => {
  const snapshot = liveSnapshot(fixture);
  const shared = snapshot.feed.filter((entry) => entry.label.startsWith("Shared"));
  expect(shared).toHaveLength(1);
  expect(shared[0]!.label).toBe("Shared 2 files with the model");
  expect(snapshot.feed.map((entry) => entry.label)).toEqual([
    "Discovery finished",
    "Container test #2 requested",
    "Container test #1 ran",
    "Container test #1 requested",
    "Suspected problem #2 raised",
    "Suspected problem #1 raised",
    "Shared 2 files with the model",
    "Discovery started",
    "Requirement bound",
  ]);
});

it("starts a new feed entry when a later run shares more files", () => {
  const events = [
    event(1, "task.source-granted", { artifactId: "artifact-a" }),
    event(2, "task.source-granted", { artifactId: "artifact-b" }),
    event(3, "task.dispatch", { role: "investigation", taskId: "task-2" }),
    event(4, "task.source-granted", { artifactId: "artifact-c" }),
  ];
  const feed = liveSnapshot(events).feed.map((entry) => entry.label);
  expect(feed).toEqual([
    "Shared 1 file with the model",
    "Investigation started",
    "Shared 2 files with the model",
  ]);
});

it("keeps one shared-files line when hidden secret scans arrive between file shares", () => {
  const snapshot = liveSnapshot([
    event(1, "task.dispatch", { role: "discovery", taskId: "task-1" }),
    event(2, "task.source-granted", { artifactId: "source-a", taskId: "task-1" }),
    event(3, "secret-preparation.observed", { observationId: "obs-1" }),
    event(4, "task.source-granted", { artifactId: "source-b", taskId: "task-1" }),
    event(5, "provider-review.progress", { phase: "initialized" }),
    event(6, "secret-preparation.observed", { observationId: "obs-2" }),
    event(7, "task.source-granted", { artifactId: "source-c", taskId: "task-1" }),
  ]);
  expect(snapshot.feed.map((entry) => entry.label)).toEqual([
    "Shared 3 files with the model",
    "Discovery started",
  ]);
  expect(snapshot.secretScans).toBe(2);
});
