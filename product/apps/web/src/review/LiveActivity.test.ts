import { expect, it } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import {
  checkChipLabel,
  checkOutcome,
  checkRanLabel,
  checkTitle,
  formatClock,
  liveSnapshot,
  observedReproduction,
  requirementSides,
} from "./LiveActivity";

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

const vitestReport = (tests: ReadonlyArray<{ title: string; status: string }>) =>
  JSON.stringify({
    testResults: [{ assertionResults: tests }],
  });

const resultContent = (
  snapshotId: string,
  exitCode: number,
  tests: ReadonlyArray<{ title: string; status: string }>,
) => ({
  version: 2,
  snapshotId,
  check: { exitCode, result: { text: vitestReport(tests) } },
});

const sides = { base: "snapshot-base", submitted: "snapshot-change" };

it("reads a check result's side, exit code, counts and first title", () => {
  const base = checkOutcome(
    resultContent("snapshot-base", 0, [{ title: "rejects a string false flag", status: "passed" }]),
    sides,
  );
  expect(base).toEqual({
    side: "base",
    exitCode: 0,
    passed: 1,
    failed: 0,
    firstTitle: "rejects a string false flag",
  });

  const submitted = checkOutcome(
    resultContent("snapshot-change", 1, [
      { title: "rejects a string false flag", status: "failed" },
    ]),
    sides,
  );
  expect(submitted).toEqual({
    side: "submitted",
    exitCode: 1,
    passed: 0,
    failed: 1,
    firstTitle: "rejects a string false flag",
  });
});

it("reports an unknown side when the result snapshot matches neither compared snapshot", () => {
  const outcome = checkOutcome(
    resultContent("snapshot-other", 0, [{ title: "unrelated", status: "passed" }]),
    sides,
  );
  expect(outcome.side).toBeNull();
});

it("counts passed and failed assertions in one result", () => {
  const outcome = checkOutcome(
    resultContent("snapshot-change", 1, [
      { title: "first", status: "passed" },
      { title: "second", status: "failed" },
      { title: "third", status: "passed" },
      { title: "fourth", status: "skipped" },
    ]),
    sides,
  );
  expect(outcome.passed).toBe(2);
  expect(outcome.failed).toBe(1);
  expect(outcome.firstTitle).toBe("first");
});

it("never throws on malformed result text or odd content shapes", () => {
  const malformed = checkOutcome(
    { snapshotId: "snapshot-change", check: { exitCode: 1, result: { text: "not json" } } },
    sides,
  );
  expect(malformed).toEqual({
    side: "submitted",
    exitCode: 1,
    passed: 0,
    failed: 0,
    firstTitle: null,
  });
  for (const odd of [null, [], "text", { check: 4 }, { result: { text: 7 } }]) {
    expect(() => checkOutcome(odd, sides)).not.toThrow();
  }
});

it("labels a completed check with its side and status, keeping the old line when unknown", () => {
  const passed = checkOutcome(
    resultContent("snapshot-base", 0, [{ title: "rejects a string false flag", status: "passed" }]),
    sides,
  );
  const failed = checkOutcome(
    resultContent("snapshot-change", 1, [
      { title: "rejects a string false flag", status: "failed" },
    ]),
    sides,
  );
  expect(checkRanLabel(1, passed)).toBe("Container test #1 ran before the change: passed (exit 0)");
  expect(checkRanLabel(2, failed)).toBe("Container test #2 ran on this change: failed (exit 1)");
  expect(checkRanLabel(3, null)).toBe("Container test #3 ran");
  const unknownSide = checkOutcome(
    resultContent("snapshot-other", 1, [{ title: "unrelated", status: "failed" }]),
    sides,
  );
  expect(checkRanLabel(4, unknownSide)).toBe("Container test #4 ran: failed (exit 1)");
  expect(checkChipLabel({ key: "check-4", index: 4, outcome: unknownSide })).toBe(
    "#4 · side not recorded · failed (exit 1)",
  );
});

it("observes the reproduction only when one title fails on the change and passes before it", () => {
  const pass = resultContent("snapshot-base", 0, [{ title: "same case", status: "passed" }]);
  const fail = resultContent("snapshot-change", 1, [{ title: "same case", status: "failed" }]);
  expect(observedReproduction([checkOutcome(pass, sides), checkOutcome(fail, sides)])).toBe(true);
  expect(observedReproduction([checkOutcome(pass, sides)])).toBe(false);
  const otherTitle = resultContent("snapshot-change", 1, [
    { title: "another case", status: "failed" },
  ]);
  expect(observedReproduction([checkOutcome(pass, sides), checkOutcome(otherTitle, sides)])).toBe(
    false,
  );
});

it("numbers completed checks in request order with their loaded outcomes", () => {
  const outcomes = new Map([
    [
      "check-1",
      checkOutcome(
        resultContent("snapshot-base", 0, [{ title: "same case", status: "passed" }]),
        sides,
      ),
    ],
    [
      "check-2",
      checkOutcome(
        resultContent("snapshot-change", 1, [{ title: "same case", status: "failed" }]),
        sides,
      ),
    ],
  ]);
  const snapshot = liveSnapshot(
    [
      event(1, "check.requested", { checkId: "check-1" }),
      event(2, "check.requested", { checkId: "check-2" }),
      event(3, "check.completed", { checkId: "check-1", resultArtifactId: "result-1" }),
      event(4, "check.completed", { checkId: "check-2", resultArtifactId: "result-2" }),
    ],
    outcomes,
  );
  expect(snapshot.checks.map((check) => [check.index, check.outcome?.side])).toEqual([
    [1, "base"],
    [2, "submitted"],
  ]);
  expect(snapshot.feed.map((entry) => entry.label)).toEqual([
    "Container test #2 ran on this change: failed (exit 1)",
    "Container test #1 ran before the change: passed (exit 0)",
    "Container test #2 requested",
    "Container test #1 requested",
  ]);
});

it("reads the base and submitted snapshots from the requirement binding", () => {
  expect(
    requirementSides([
      event(1, "requirement.bound", {
        applicability: {
          state: "continuing",
          base: { snapshotId: "snapshot-base" },
          submitted: { snapshotId: "snapshot-change" },
        },
      }),
    ]),
  ).toEqual({ base: "snapshot-base", submitted: "snapshot-change" });
  expect(requirementSides([])).toEqual({ base: null, submitted: null });
});

it("clips a model-written test title to 120 characters", () => {
  const short = "rejects a string false flag";
  expect(checkTitle(short)).toBe(short);
  const long = "a".repeat(130);
  expect(checkTitle(long)).toHaveLength(120);
  expect(checkTitle(long).endsWith("…")).toBe(true);
});
