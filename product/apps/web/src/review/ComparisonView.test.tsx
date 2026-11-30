// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { ComparisonView } from "./ComparisonView";
import { stageSentences } from "./LiveActivity";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const reviewId = C.ReviewId.make("review-compare");
const decodeBaseline = Schema.decodeUnknownSync(C.PlainBaseline);
const decodeArtifact = Schema.decodeSync(C.PublicReviewArtifact);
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

const event = (
  sequence: number,
  type: string,
  payload: C.JsonObject = {},
  at = `2026-10-14T00:00:${String(sequence).padStart(2, "0")}Z`,
): C.ReviewEvent =>
  decodeEvent({
    reviewId,
    sequence,
    type,
    payload,
    at,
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
    onChange: {
      observationId: "observation-change",
      snapshotId: "snapshot-change",
      testName: "rejects a string false flag",
      status: "failed",
      exitCode: 1,
      failureMessages: [
        "AssertionError: expected false to be true\n    at test/access.test.ts:12:5",
      ],
    },
    onBase: {
      observationId: "observation-base",
      snapshotId: "snapshot-base",
      testName: "rejects a string false flag",
      status: "passed",
      exitCode: 0,
      failureMessages: [],
    },
    missing: [],
  },
});
const reproducedMissing = decodeFinding({
  findingId: "reproduced-missing",
  type: "production_defect",
  severity: "medium",
  evidenceState: "Reproduced requirement violation",
  requirementIds: [],
  observationIds: [],
  limitations: [],
  reproducingTest: {
    testPath: "test/access.test.ts",
    testSource: null,
    runtime: null,
    onChange: null,
    onBase: null,
    missing: ["test source withheld", "check output withheld"],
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

/** The default fake: evidence reads are refused, so the live panel keeps its plain wording. */
const refusedEvidence = vi.fn(async (): Promise<C.PublicReviewArtifact> => {
  throw new Error("Evidence is not available.");
});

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
          client={{ plainBaseline, startPlainBaseline, evidence: refusedEvidence }}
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
          client={{
            plainBaseline,
            startPlainBaseline: vi.fn(async () => running),
            evidence: refusedEvidence,
          }}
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
          client={{
            plainBaseline,
            startPlainBaseline: vi.fn(async () => failed),
            evidence: refusedEvidence,
          }}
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

it("summarizes the stages, plain output and reproduced findings from recorded events", async () => {
  const finished = baseline({
    output: "### Issue 1: Missing ownership check\n\n**2.** A second unverified claim.",
  });
  const plainBaseline = vi.fn(async () => finished);
  const events = [
    event(1, "review.accepted"),
    event(
      2,
      "task.dispatch",
      { role: "discovery", taskId: "task-discovery" },
      "2026-10-14T00:00:00Z",
    ),
    event(
      3,
      "task.completed",
      { role: "discovery", taskId: "task-discovery" },
      "2026-10-14T00:01:14Z",
    ),
    event(4, "check.requested", { checkId: "check-1", taskId: "task-investigation" }),
    event(5, "check.completed", { checkId: "check-1", outcome: "completed" }),
    event(6, "check.requested", { checkId: "check-2", taskId: "task-investigation" }),
    event(7, "check.completed", { checkId: "check-2" }),
    event(8, "task.dispatch", {
      role: "investigation",
      taskId: "task-investigation",
    }),
    event(9, "task.completed", {
      role: "investigation",
      taskId: "task-investigation",
    }),
    event(10, "task.dispatch", { role: "challenge", taskId: "task-challenge" }),
    event(11, "review.finished", { state: "completed" }),
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline,
            startPlainBaseline: vi.fn(async () => finished),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={events}
          findings={[reproduced, inconclusive]}
          findingDescriptions={descriptions}
          vibeSecState="completed"
        />,
      ),
    );
    await waitForText(container, "2 numbered issues");

    const stages = container.querySelector('[aria-label="Vibe-sec stages"]')!;
    expect(stages.textContent).toContain("Discovery · done · 1 m 14 s");
    expect(stages.textContent).toContain("Investigation · done · 2 checks ran");
    expect(stages.textContent).toContain("Challenge · running");
    expect(stages.textContent).toContain("Reporting · waiting");
    expect(stages.textContent).not.toContain("task-discovery");
    expect(stages.textContent).not.toContain("check-1");

    const recorded = Array.from(container.querySelectorAll("details")).find((element) =>
      element.textContent?.includes("Recorded steps"),
    )!;
    expect(recorded.open).toBe(false);
    expect(recorded.textContent).toContain("discovery task dispatched");
    expect(recorded.textContent).toContain("task-discovery");
    expect(recorded.textContent).toContain("check ran");

    const plain = container.querySelector('[aria-label="Plain AI review"]')!;
    expect(plain.textContent).toContain("2 numbered issues");
    expect(plain.textContent).toContain("Executed checks: 0 (plain review runs nothing).");
    expect(plain.querySelector('[aria-label="Plain review output"]')?.textContent).toContain(
      "Missing ownership check",
    );

    const findings = container.querySelector('[aria-label="Compared findings"]')!;
    const [firstFinding, secondFinding] = Array.from(findings.querySelectorAll("li"));
    expect(firstFinding!.querySelector('[data-slot="badge"]')?.textContent).toBe(
      "Reproduced regression",
    );
    expect(firstFinding!.textContent).toContain(
      "A string false flag admits another user's private note.",
    );
    expect(firstFinding!.textContent).toContain("Fails on this change (exit 1)");
    expect(firstFinding!.textContent).toContain("Passes before it (exit 0)");
    expect(firstFinding!.textContent).toContain("Case: rejects a string false flag");
    expect(firstFinding!.textContent).toContain(
      "Failing assertion: AssertionError: expected false to be true",
    );
    expect(firstFinding!.textContent).not.toContain("at test/access.test.ts:12:5");
    expect(firstFinding!.textContent).toContain("Proven by an executed test");
    expect(firstFinding!.querySelector("a")?.getAttribute("href")).toBe(
      "#review-finding-reproduced-finding",
    );
    expect(secondFinding!.querySelector('[data-slot="badge"]')?.textContent).toBe("Inconclusive");

    const summary = container.querySelector('[aria-label="Comparison summary"]')!;
    expect(summary.textContent).toContain("Executed checks: 0 (plain review runs nothing).");
    expect(summary.textContent).toContain("2 completed checks");
    expect(summary.textContent).toContain("2 numbered issues");
    expect(summary.textContent).toContain("2 recorded findings");
    expect(summary.textContent).toContain("Proven by an executed check: none");
    expect(summary.textContent).toContain("Proven by an executed check: 1 reproduced finding");

    const columns = container.querySelector('[aria-label="Plain AI review"]')!.parentElement!;
    expect(
      summary.compareDocumentPosition(columns) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
  }
});

it("states the recorded missing reasons instead of inventing reproducing test outcomes", async () => {
  const finished = baseline();
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => finished),
            startPlainBaseline: vi.fn(async () => finished),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={[]}
          findings={[reproducedMissing]}
          findingDescriptions={descriptions}
          vibeSecState="completed"
        />,
      ),
    );
    await waitForText(container, "Open the reproducing test");
    const finding = container.querySelector('[aria-label="Compared findings"] li')!;
    expect(finding.querySelector('[data-slot="badge"]')?.textContent).toBe(
      "Reproduced requirement violation",
    );
    expect(finding.textContent).toContain(
      "Not recorded: test source withheld; check output withheld",
    );
    expect(finding.textContent).not.toContain("Fails on this change");
    expect(finding.textContent).not.toContain("Passes before it");
    expect(finding.querySelector("a")?.getAttribute("href")).toBe(
      "#review-finding-reproduced-missing",
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows a limited task with its recorded code and waiting values before both reviews finish", async () => {
  const running = baseline({ state: "running", output: null, durationMs: null, finishedAt: null });
  const events = [
    event(1, "task.dispatch", { role: "reporting", taskId: "task-reporting" }),
    event(2, "task.limited", {
      role: "reporting",
      taskId: "task-reporting",
      code: "REPORT_INCOMPLETE",
    }),
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => running),
            startPlainBaseline: vi.fn(),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={events}
          findings={[]}
          findingDescriptions={descriptions}
          vibeSecState="running"
        />,
      ),
    );
    await waitForText(container, "The plain review is running");
    const stages = container.querySelector('[aria-label="Vibe-sec stages"]')!;
    expect(stages.textContent).toContain("Reporting · limited (REPORT_INCOMPLETE)");
    const summary = container.querySelector('[aria-label="Comparison summary"]')!;
    expect(summary.textContent).toContain("waiting");
    expect(summary.textContent).not.toContain("0 recorded findings");
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows recorded flows and the before and after proof only when diagrams are requested", async () => {
  const finished = baseline({ output: "### 1. A claim" });
  const events = [
    event(1, "task.dispatch", { role: "discovery", taskId: "task-discovery" }),
    event(2, "task.completed", { role: "discovery", taskId: "task-discovery" }),
    event(3, "task.dispatch", { role: "investigation", taskId: "task-investigation" }),
    event(4, "check.requested", { checkId: "check-1", taskId: "task-investigation" }),
    event(5, "check.completed", { checkId: "check-1" }),
    event(6, "check.requested", { checkId: "check-2", taskId: "task-investigation" }),
    event(7, "check.limited", { checkId: "check-2", code: "CHECK_TIME_LIMIT" }),
    event(8, "task.completed", { role: "investigation", taskId: "task-investigation" }),
    event(9, "task.dispatch", { role: "challenge", taskId: "task-challenge" }),
    event(10, "task.limited", { role: "challenge", taskId: "task-challenge", code: "TIME_LIMIT" }),
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => finished),
            startPlainBaseline: vi.fn(async () => finished),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={events}
          findings={[reproduced, inconclusive]}
          findingDescriptions={descriptions}
          vibeSecState="partial"
        />,
      ),
    );
    await waitForText(container, "1 numbered issues");
    expect(container.querySelector('[aria-label="Vibe-sec review flow"]')).toBeNull();
    expect(container.querySelector('[aria-label="Proof diagram"]')).toBeNull();

    await act(async () => button(container, "Show diagrams").click());

    const plainFlow = container.querySelector('[aria-label="Plain review flow"]')!;
    expect(plainFlow.textContent).toContain("One model call");
    expect(plainFlow.textContent).toContain("0 checks run");

    const flow = container.querySelector('[aria-label="Vibe-sec review flow"]')!;
    expect(flow.textContent).toContain("Discovery");
    expect(flow.textContent).toContain("container check 1 · ran");
    expect(flow.textContent).toContain("container check 2 · limited (CHECK_TIME_LIMIT)");
    expect(flow.textContent).toContain("(TIME_LIMIT)");
    expect(flow.textContent).toContain("2 recorded · 1 proven by an executed test");

    const proofs = container.querySelectorAll('[aria-label="Proof diagram"]');
    expect(proofs).toHaveLength(1);
    expect(proofs[0]!.textContent).toContain("Before this change");
    expect(proofs[0]!.textContent).toContain("✓ passed");
    expect(proofs[0]!.textContent).toContain("exit 0 · requirement holds");
    expect(proofs[0]!.textContent).toContain("✗ failed");
    expect(proofs[0]!.textContent).toContain("exit 1 · requirement broken");
    expect(proofs[0]!.textContent).toContain("AssertionError: expected false to be true");
    expect(proofs[0]!.textContent).not.toContain("test/access.test.ts:12:5");

    await act(async () => button(container, "Hide diagrams").click());
    expect(container.querySelector('[aria-label="Vibe-sec review flow"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("explains partial state honestly in the Vibe-sec comparison column", async () => {
  const finished = baseline({ output: "### 1. A claim" });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => finished),
            startPlainBaseline: vi.fn(async () => finished),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={[]}
          findings={[reproduced]}
          findingDescriptions={descriptions}
          vibeSecState="partial"
          partialReason={{
            kind: "coverage_gaps_only",
            codes: ["DIAGNOSTIC_PARTIAL", "PREPARATION_SCOPE_WITHHELD"],
          }}
        />,
      ),
    );
    await waitForText(
      container,
      "Partial: all review steps finished; coverage gaps disclosed below.",
    );
    expect(container.textContent).toContain("All 4 stages finished · coverage gaps disclosed");
    const note = container.querySelector('[aria-label="Partial coverage note"]')!;
    expect(note.textContent).toContain("DIAGNOSTIC_PARTIAL");
    expect(note.textContent).toContain(
      "Static scanners covered JS/TS only or lacked a local advisory database.",
    );
    expect(note.textContent).toContain("PREPARATION_SCOPE_WITHHELD");

    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => finished),
            startPlainBaseline: vi.fn(async () => finished),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={[]}
          findings={[]}
          findingDescriptions={descriptions}
          vibeSecState="partial"
          partialReason={{
            kind: "work_incomplete",
            codes: ["REPORT_INCOMPLETE"],
          }}
        />,
      ),
    );
    await waitForText(
      container,
      "Partial: some review work did not finish (codes: REPORT_INCOMPLETE).",
    );
    expect(container.querySelector('[aria-label="Partial coverage note"]')?.textContent).toContain(
      "REPORT_INCOMPLETE",
    );
  } finally {
    await act(async () => root.unmount());
  }
});

const liveEvents = [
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
  event(2, "task.dispatch", { role: "discovery", taskId: "task-discovery" }),
  event(3, "secret-preparation.observed", { observationId: "observation-1" }),
  event(4, "secret-preparation.observed", { observationId: "observation-2" }),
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
  event(16, "task.completed", { role: "discovery", taskId: "task-discovery" }),
];

it("ticks the live clock once per second and freezes it at the recorded duration", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-14T00:00:10Z"));
  const finished = baseline();
  const events = [
    event(
      1,
      "task.dispatch",
      { role: "discovery", taskId: "task-discovery" },
      "2026-10-14T00:00:00Z",
    ),
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (vibeSecState: C.ReviewState, reviewEvents: ReadonlyArray<C.ReviewEvent>) =>
    root.render(
      <ComparisonView
        client={{
          plainBaseline: vi.fn(async () => finished),
          startPlainBaseline: vi.fn(async () => finished),
          evidence: refusedEvidence,
        }}
        reviewId={reviewId}
        events={reviewEvents}
        findings={[]}
        findingDescriptions={descriptions}
        vibeSecState={vibeSecState}
      />,
    );
  try {
    await act(async () => render("running", events));
    await waitForText(container, "Elapsed 0:10");
    expect(container.querySelector('[aria-label="Elapsed"]')?.textContent).toBe("Elapsed 0:10");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(container.querySelector('[aria-label="Elapsed"]')?.textContent).toBe("Elapsed 0:11");

    await act(async () =>
      render("completed", [
        ...events,
        event(2, "review.finished", { state: "completed" }, "2026-10-14T00:00:40Z"),
      ]),
    );
    expect(container.querySelector('[aria-label="Elapsed"]')?.textContent).toBe("0:40");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(container.querySelector('[aria-label="Elapsed"]')?.textContent).toBe("0:40");
    expect(container.querySelector('[aria-label="Vibe-sec live activity"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

it("counts the recorded live activity and collapses source grants into one feed line", async () => {
  const running = baseline({ state: "running", output: null, durationMs: null, finishedAt: null });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => running),
            startPlainBaseline: vi.fn(),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={liveEvents}
          findings={[]}
          findingDescriptions={descriptions}
          vibeSecState="running"
        />,
      ),
    );
    await waitForText(container, "Latest activity");

    const counters = container.querySelector('[aria-label="Live counters"]')!;
    expect(counters.textContent).toContain("Requirement: requirements.json (2 files in scope)");
    expect(counters.textContent).toContain("Secret scans: 2");
    expect(counters.textContent).toContain("Files shared with the model: 2");
    expect(counters.textContent).toContain("Model requests: 2");
    expect(counters.textContent).toContain("Suspected problems: 2");
    expect(counters.textContent).toContain("Container tests: 1 of 2 ran");

    expect(container.querySelector('[aria-label="Current stage"]')?.textContent).toBe(
      stageSentences.discovery,
    );

    const feed = container.querySelector('[aria-label="Latest activity"]')!;
    const lines = Array.from(feed.querySelectorAll("li")).map((item) => item.textContent ?? "");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain("Discovery finished");
    expect(lines[1]).toContain("Container test #2 requested");
    expect(lines.join(" ")).not.toContain("artifact-a");
  } finally {
    await act(async () => root.unmount());
  }
});

it("collapses a run of source grants into a single live feed line", async () => {
  const running = baseline({ state: "running", output: null, durationMs: null, finishedAt: null });
  const events = [
    event(1, "task.source-granted", { artifactId: "artifact-a" }),
    event(2, "task.source-granted", { artifactId: "artifact-b" }),
    event(3, "task.source-granted", { artifactId: "artifact-b" }),
    event(4, "task.source-granted", { artifactId: "artifact-c" }),
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => running),
            startPlainBaseline: vi.fn(),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={events}
          findings={[]}
          findingDescriptions={descriptions}
          vibeSecState="running"
        />,
      ),
    );
    await waitForText(container, "Shared 3 files with the model");
    const feed = container.querySelector('[aria-label="Latest activity"]')!;
    const lines = Array.from(feed.querySelectorAll("li"));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.textContent).toContain("Shared 3 files with the model");
    expect(lines[0]!.textContent).not.toContain("Shared 1 file");
  } finally {
    await act(async () => root.unmount());
  }
});

it("shows the proof callout at the top of the Vibe-sec column while the review is running", async () => {
  const running = baseline({ state: "running", output: null, durationMs: null, finishedAt: null });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => running),
            startPlainBaseline: vi.fn(),
            evidence: refusedEvidence,
          }}
          reviewId={reviewId}
          events={liveEvents}
          findings={[reproduced, inconclusive]}
          findingDescriptions={descriptions}
          vibeSecState="running"
        />,
      ),
    );
    await waitForText(container, "Bug proven by an executed test");
    const callout = container.querySelector('[aria-label="Bug proven by an executed test"]')!;
    expect(callout.textContent).toContain("Bug proven by an executed test");
    expect(callout.textContent).toContain(
      "A test the reviewer wrote fails on this change and passes before it.",
    );
    expect(callout.querySelector("a")?.getAttribute("href")).toBe(
      "#review-finding-reproduced-finding",
    );
    const column = container.querySelector('[aria-label="Vibe-sec review"]')!;
    expect(column.firstElementChild).toBe(callout);
    expect(container.querySelector('[aria-label="Vibe-sec live activity"]')).not.toBeNull();
    expect(container.textContent).toContain("State: running");
  } finally {
    await act(async () => root.unmount());
  }
});

const title = "rejects a string false flag";

const resultArtifact = (
  artifactId: string,
  snapshotId: string,
  exitCode: number,
): C.PublicReviewArtifact =>
  decodeArtifact({
    id: artifactId,
    reviewId,
    snapshotId,
    kind: "check-result",
    content: {
      version: 2,
      snapshotId,
      check: {
        exitCode,
        result: {
          text: JSON.stringify({
            testResults: [
              {
                assertionResults: [{ title, status: exitCode === 0 ? "passed" : "failed" }],
              },
            ],
          }),
        },
      },
    },
    digest: "a".repeat(64),
  });

const outcomeEvents = [
  event(1, "requirement.bound", {
    applicability: {
      state: "continuing",
      base: { snapshotId: "snapshot-base" },
      submitted: { snapshotId: "snapshot-change" },
    },
  }),
  event(2, "check.requested", { checkId: "check-1" }),
  event(3, "check.requested", { checkId: "check-2" }),
  event(4, "check.completed", { checkId: "check-1", resultArtifactId: "result-1" }),
  event(5, "check.completed", { checkId: "check-2", resultArtifactId: "result-2" }),
];

it("shows each container test's outcome and the observed note until a finding is reproduced", async () => {
  const running = baseline({ state: "running", output: null, durationMs: null, finishedAt: null });
  const artifacts = new Map([
    ["result-1", resultArtifact("result-1", "snapshot-base", 0)],
    ["result-2", resultArtifact("result-2", "snapshot-change", 1)],
  ]);
  const evidence = vi.fn(async (_id: C.ReviewId, artifactId: C.ArtifactId) => {
    const artifact = artifacts.get(String(artifactId));
    if (!artifact) throw new Error("No evidence was recorded for this test.");
    return artifact;
  });
  const plainBaseline = vi.fn(async () => running);
  const startPlainBaseline = vi.fn(async () => running);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (findings: ReadonlyArray<C.ReviewFinding>) =>
    root.render(
      <ComparisonView
        client={{ plainBaseline, startPlainBaseline, evidence }}
        reviewId={reviewId}
        events={outcomeEvents}
        findings={findings}
        findingDescriptions={descriptions}
        vibeSecState="running"
      />,
    );
  try {
    await act(async () => render([]));
    await waitForText(container, "Container test #2 ran on this change: failed (exit 1)");

    const feed = container.querySelector('[aria-label="Latest activity"]')!;
    expect(feed.textContent).toContain("Container test #1 ran before the change: passed (exit 0)");
    expect(feed.textContent).toContain("Container test #2 ran on this change: failed (exit 1)");
    expect(evidence).toHaveBeenCalledTimes(2);

    const chips = container.querySelector('[aria-label="Container test outcomes"]')!;
    expect(chips.textContent).toContain("#1 · before the change · passed (exit 0)");
    expect(chips.textContent).toContain("#2 · this change · failed (exit 1)");
    expect(chips.textContent!.match(new RegExp(title, "g"))).toHaveLength(1);

    const note = container.querySelector('[aria-label="Observed test failure on this change"]')!;
    expect(note.textContent).toContain(
      "Observed: the reviewer's test fails on this change and passes before it",
    );
    expect(note.textContent).toContain(
      "The review is still checking whether this proves the bug. The verdict appears when reporting finishes.",
    );
    expect(container.querySelector('[aria-label="Bug proven by an executed test"]')).toBeNull();

    await act(async () => button(container, "Show diagrams").click());
    const flow = container.querySelector('[aria-label="Vibe-sec review flow"]')!;
    expect(flow.querySelector('[aria-label="Container test outcomes"]')).not.toBeNull();
    expect(
      container.querySelector(
        '[aria-label="Vibe-sec live activity"] [aria-label="Container test outcomes"]',
      ),
    ).toBeNull();

    await act(async () => render([reproduced, inconclusive]));
    await waitForText(container, "Bug proven by an executed test");
    expect(
      container.querySelector('[aria-label="Observed test failure on this change"]'),
    ).toBeNull();
    expect(evidence).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps the plain ran wording and shows no note when evidence is refused", async () => {
  const running = baseline({ state: "running", output: null, durationMs: null, finishedAt: null });
  const evidence = vi.fn(async () => {
    throw new Error("Evidence access was refused.");
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComparisonView
          client={{
            plainBaseline: vi.fn(async () => running),
            startPlainBaseline: vi.fn(),
            evidence,
          }}
          reviewId={reviewId}
          events={outcomeEvents}
          findings={[]}
          findingDescriptions={descriptions}
          vibeSecState="running"
        />,
      ),
    );
    await waitForText(container, "Container test #2 ran");
    await act(async () => {
      await Promise.resolve();
    });
    const feed = container.querySelector('[aria-label="Latest activity"]')!;
    expect(feed.textContent).toContain("Container test #1 ran");
    expect(feed.textContent).toContain("Container test #2 ran");
    expect(feed.textContent).not.toContain("before the change");
    expect(container.querySelector('[aria-label="Container test outcomes"]')).toBeNull();
    expect(
      container.querySelector('[aria-label="Observed test failure on this change"]'),
    ).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
