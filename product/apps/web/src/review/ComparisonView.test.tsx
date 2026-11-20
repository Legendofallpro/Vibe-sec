// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { ComparisonView } from "./ComparisonView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const reviewId = C.ReviewId.make("review-compare");
const decodeBaseline = Schema.decodeUnknownSync(C.PlainBaseline);
const decodeEvent = Schema.decodeUnknownSync(C.ReviewEvent);
const decodeFinding = Schema.decodeUnknownSync(C.ReviewFinding);

const baseline = (overrides: Partial<C.PlainBaseline> = {}): C.PlainBaseline =>
  decodeBaseline({
    reviewId,
    state: "finished",
    model: "same-model",
    baseRef: "main",
    headRef: "feature",
    startedAt: "2026-10-14T00:00:00Z",
    finishedAt: "2026-10-14T00:00:30Z",
    durationMs: 30_000,
    exitCode: 0,
    timedOut: false,
    truncated: false,
    output: "No issues found.",
    failure: null,
    ...overrides,
  });

const event = (sequence: number, type: string, payload: C.JsonObject = {}): C.ReviewEvent =>
  decodeEvent({
    reviewId,
    sequence,
    type,
    payload,
    at: `2026-10-14T00:00:${String(sequence).padStart(2, "0")}Z`,
  });

const reproduced = decodeFinding({
  findingId: "reproduced-finding",
  type: "production_defect",
  severity: "high",
  evidenceState: "Reproduced regression",
  requirementIds: [],
  observationIds: [],
  limitations: [],
  reproducingTest: {
    testPath: "test/access.test.ts",
    testSource: null,
    runtime: null,
    onChange: null,
    onBase: null,
    missing: ["test source withheld"],
  },
});
const inconclusive = decodeFinding({
  findingId: "inconclusive-finding",
  type: "production_defect",
  severity: "low",
  evidenceState: "Inconclusive",
  requirementIds: [],
  observationIds: [],
  limitations: ["Checks unavailable"],
});
const descriptions = new Map([
  [
    "reproduced-finding",
    { claim: "A string false flag admits another user's private note.", location: "access.mjs:2" },
  ],
  ["inconclusive-finding", { claim: "The handler may leak a secret.", location: "server.ts:9" }],
]);

const waitForText = (container: HTMLElement, expected: string) =>
  new Promise<void>((resolve) => {
    if (container.textContent?.includes(expected)) {
      resolve();
      return;
    }
    const observer = new MutationObserver(() => {
      if (container.textContent?.includes(expected)) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(container, { subtree: true, childList: true, characterData: true });
  });

const button = (container: HTMLElement, label: string) =>
  Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  )!;

it("starts a plain review when none has been recorded", async () => {
  const running = baseline({ state: "running", output: null, durationMs: null, finishedAt: null });
  const plainBaseline = vi.fn(async () => null);
  const startPlainBaseline = vi.fn(async () => running);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{ plainBaseline, startPlainBaseline }}
          reviewId={reviewId}
          events={[]}
          findings={[]}
          findingDescriptions={descriptions}
          vibeSecState="running"
        />,
      ),
    );
    await waitForText(container, "Run plain review");
    await act(async () => button(container, "Run plain review").click());
    expect(startPlainBaseline).toHaveBeenCalledWith(reviewId);
    await waitForText(container, "State: running");
  } finally {
    await act(async () => root.unmount());
  }
});

it("polls a running plain review, then shows the finished output and its numbered issue count", async () => {
  vi.useFakeTimers();
  const running = baseline({ state: "running", output: null, durationMs: null, finishedAt: null });
  const finished = baseline({
    output: "### Issue 1: Missing ownership check\n\n**2.** A second unverified claim.",
  });
  const plainBaseline = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce(finished);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{ plainBaseline, startPlainBaseline: vi.fn(async () => running) }}
          reviewId={reviewId}
          events={[]}
          findings={[]}
          findingDescriptions={descriptions}
          vibeSecState="running"
        />,
      ),
    );
    await waitForText(container, "The plain review is running");
    expect(container.textContent).not.toContain("Missing ownership check");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await waitForText(container, "2 numbered issues");
    expect(plainBaseline).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Missing ownership check");
    expect(container.textContent).toContain("A second unverified claim.");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it("shows the recorded failure reason when the plain review fails", async () => {
  const failed = baseline({
    state: "failed",
    exitCode: null,
    output: null,
    failure: "The plain review timed out.",
  });
  const plainBaseline = vi.fn(async () => failed);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{ plainBaseline, startPlainBaseline: vi.fn(async () => failed) }}
          reviewId={reviewId}
          events={[]}
          findings={[]}
          findingDescriptions={descriptions}
          vibeSecState="running"
        />,
      ),
    );
    await waitForText(container, "The plain review timed out.");
    expect(container.textContent).toContain("State: failed");
  } finally {
    await act(async () => root.unmount());
  }
});

it("summarizes zero plain checks against the recorded Vibe-sec checks and reproduced findings", async () => {
  const finished = baseline({
    output: "### Issue 1: Missing ownership check\n\n**2.** A second unverified claim.",
  });
  const plainBaseline = vi.fn(async () => finished);
  const events = [
    event(1, "review.accepted"),
    event(2, "task.dispatch", { role: "discovery", taskId: "task-discovery" }),
    event(3, "task.completed", { role: "discovery", taskId: "task-discovery" }),
    event(4, "check.requested", { checkId: "check-1" }),
    event(5, "check.completed", { checkId: "check-1", outcome: "completed" }),
    event(6, "check.requested", { checkId: "check-2" }),
    event(7, "check.completed", { checkId: "check-2" }),
    event(8, "task.dispatch", { role: "investigation", taskId: "task-investigation" }),
    event(9, "task.completed", { role: "investigation", taskId: "task-investigation" }),
    event(10, "review.finished", { state: "completed" }),
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{ plainBaseline, startPlainBaseline: vi.fn(async () => finished) }}
          reviewId={reviewId}
          events={events}
          findings={[reproduced, inconclusive]}
          findingDescriptions={descriptions}
          vibeSecState="completed"
        />,
      ),
    );
    await waitForText(container, "At a glance");
    const steps = container.querySelector('[aria-label="Recorded Vibe-sec steps"]')!;
    expect(steps.textContent).toContain("discovery task dispatched");
    expect(steps.textContent).toContain("investigation task completed");
    expect(steps.textContent).toContain("check ran · completed");
    expect(steps.textContent).toContain("check ran");
    const findings = container.querySelector('[aria-label="Compared findings"]')!;
    expect(findings.textContent).toContain("Reproduced regression · severity high");
    expect(findings.textContent).toContain(
      "A string false flag admits another user's private note.",
    );
    expect(findings.textContent).toContain("Inconclusive · severity low");
    expect(findings.textContent).toContain("The handler may leak a secret.");
    expect(findings.textContent).toContain("Read the recorded reproducing test");
    const summary = container.querySelector('[aria-label="Comparison summary"]')!;
    expect(summary.textContent).toContain("Executed checks: 0 (plain review runs nothing).");
    expect(summary.textContent).toContain("2 completed checks");
    expect(summary.textContent).toContain("2 numbered issues");
    expect(summary.textContent).toContain("2 recorded findings");
    expect(summary.textContent).toContain("Proven by an executed check: none");
    expect(summary.textContent).toContain("Proven by an executed check: 1 reproduced finding");
  } finally {
    await act(async () => root.unmount());
  }
});
