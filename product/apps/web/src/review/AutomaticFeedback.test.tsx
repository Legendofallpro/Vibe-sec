// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import { AutomaticFeedback } from "./AutomaticFeedback";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const decode = Schema.decodeUnknownSync(C.FindingView);
const decision = (severity: C.FindingDecision["severity"], evidenceState: C.EvidenceState) => ({
  findingId: C.FindingId.make("finding-wire"),
  type: "production_defect" as const,
  severity,
  evidenceState,
  requirementIds: [],
  observationIds: [],
  limitations: [],
});
const failureMessage =
  "AssertionError: expected { status: 200, ...(1) } to deeply equal { status: 403, body: 'denied' }\n" +
  "    at file:///opt/review/node_modules/@vitest/runner/dist/chunk-hooks.js:1:1\n" +
  "    at file:///opt/review/node_modules/@vitest/runner/dist/tasks.js:2:2";
const reproducingTest = (overrides: Partial<C.ReproducingTest> = {}): C.ReproducingTest => ({
  testPath: "test/access.test.ts",
  testSource:
    "import { expect, test } from 'vitest'; test('denies', () => expect(deny()).toBe(true));",
  runtime: {
    command: ["node", "/opt/review/run.mjs", "check"],
    nodeVersion: "v24.13.1",
    vitestVersion: "4.0.18",
    imageId: `sha256:${"a".repeat(64)}`,
    architecture: "arm64",
  },
  onChange: {
    observationId: C.ObservationId.make("observation-change"),
    snapshotId: C.SnapshotId.make("snapshot-change"),
    testName: "denies",
    status: "failed",
    exitCode: 1,
    failureMessages: [failureMessage],
  },
  onBase: {
    observationId: C.ObservationId.make("observation-base"),
    snapshotId: C.SnapshotId.make("snapshot-base"),
    testName: "denies",
    status: "passed",
    exitCode: 0,
    failureMessages: [],
  },
  missing: [],
  ...overrides,
});
const view = (
  id: string,
  applicability: C.FindingApplicability,
  options: {
    dismissed?: boolean;
    decisions?: ReadonlyArray<{
      severity: C.FindingDecision["severity"];
      evidenceState: C.EvidenceState;
    }>;
    reasons?: ReadonlyArray<string | null>;
  } = {},
) => {
  const decisions = options.decisions ?? [
    { severity: "high", evidenceState: "Supported by source evidence" },
  ];
  return decode({
    id: C.FindingId.make(id),
    relatedFindingIds: [],
    revisions: decisions.map(
      (entry, index) =>
        ({
          reviewId: C.ReviewId.make(`review-${index + 1}`),
          snapshotId: C.SnapshotId.make(`snapshot-${index + 1}`),
          decision: {
            ...decision(entry.severity, entry.evidenceState),
            findingId: C.FindingId.make(id),
          },
          observationIds: [],
          reason: options.reasons?.[index] ?? null,
        }) as C.FindingRevision,
    ),
    dismissed: options.dismissed ?? false,
    applicability,
    currentObservationIds: [],
    currentDecision:
      applicability === "current"
        ? {
            ...decision(decisions.at(-1)!.severity, decisions.at(-1)!.evidenceState),
            findingId: C.FindingId.make(id),
          }
        : null,
  });
};

it("current_and_history_are_separate", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <AutomaticFeedback
          repositoryId="registered-repo"
          findings={[
            view("finding-current", "current"),
            view("finding-historical", "historical", {
              decisions: [{ severity: "medium", evidenceState: "Contradicted" }],
            }),
            view("finding-unknown", "unknown", {
              decisions: [{ severity: "low", evidenceState: "Inconclusive" }],
            }),
          ]}
        />,
      ),
    );
    const current = container.querySelector('section[aria-label="Current findings"]')!;
    const history = container.querySelector('section[aria-label="Finding history"]')!;
    expect(current.textContent).toContain("finding-current");
    expect(current.textContent).not.toContain("finding-historical");
    expect(history.textContent).toContain("finding-historical");
    expect(history.textContent).toContain("finding-unknown");
    expect(container.textContent).toContain("Current findings (1)");
    expect(container.textContent).toContain("History (2)");
  } finally {
    await act(async () => root.unmount());
  }
});

it("repeated_finding_is_not_new", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <AutomaticFeedback
          repositoryId="registered-repo"
          findings={[
            view("finding-repeated", "current", {
              decisions: [
                { severity: "high", evidenceState: "Supported by source evidence" },
                { severity: "high", evidenceState: "Supported by source evidence" },
              ],
            }),
          ]}
        />,
      ),
    );
    const current = container.querySelector('section[aria-label="Current findings"]')!;
    expect(current.querySelectorAll("li")).toHaveLength(1);
    expect(current.textContent).toContain("2 recorded revisions");
  } finally {
    await act(async () => root.unmount());
  }
});

it("dismissal_is_distinct_from_resolved", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <AutomaticFeedback
          repositoryId="registered-repo"
          findings={[
            view("finding-dismissed", "current", {
              dismissed: true,
              decisions: [{ severity: "high", evidenceState: "Contradicted" }],
              reasons: ["Reclassified after recorded evidence review."],
            }),
          ]}
        />,
      ),
    );
    const status = container.querySelector('[aria-label="Finding status"]')!;
    const evidence = container.querySelector('[aria-label="Recorded evidence"]')!;
    const correction = container.querySelector('[aria-label="Correction"]')!;
    expect(status.textContent).toContain("Dismissed");
    expect(status.textContent).not.toContain("Contradicted");
    expect(evidence.textContent).toContain("Contradicted");
    expect(evidence.textContent).not.toContain("Dismissed");
    expect(correction.textContent).toContain("Reclassified after recorded evidence review.");
    expect(container.textContent).not.toContain("Dismissed: Contradicted");
  } finally {
    await act(async () => root.unmount());
  }
});

it("reproducing_test_is_shown_with_recorded_source_and_both_outcomes", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    const reproduced = decode({
      ...view("finding-reproduced", "current", {
        decisions: [{ severity: "high", evidenceState: "Reproduced regression" }],
      }),
      reproducingTest: reproducingTest(),
    });
    await act(async () =>
      root.render(<AutomaticFeedback repositoryId="registered-repo" findings={[reproduced]} />),
    );
    const section = container.querySelector('section[aria-label="Reproducing test"]')!;
    expect(section.textContent).toContain(
      "Test the reviewer ran — fails on this change, passes before it",
    );
    expect(section.textContent).toContain("test/access.test.ts");
    expect(section.textContent).toContain("Failed on this change (exit code 1)");
    expect(section.textContent).toContain("Passed on the base snapshot (exit code 0)");
    const assertion = section.querySelector('[aria-label="Failing assertion"]')!;
    expect(assertion.textContent).toContain(
      "Failing assertion: AssertionError: expected { status: 200, ...(1) } to deeply equal { status: 403, body: 'denied' }",
    );
    expect(assertion.textContent).not.toContain("node_modules/@vitest");
    const disclosure = section.querySelector("details")!;
    expect(disclosure.open).toBe(false);
    expect(disclosure.querySelector("summary")!.textContent).toBe("Full failure output");
    expect(disclosure.textContent).toContain(failureMessage);
    expect(disclosure.textContent).toContain("at file:///opt/review/node_modules/@vitest/");
    expect(section.textContent).toContain("Vitest 4.0.18");
    expect(section.textContent).toContain("test('denies'");
    expect(section.querySelector('button[aria-label="Copy test source"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("inconclusive_or_missing_source_reproducing_test_has_no_silent_block", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    const inconclusive = view("finding-inconclusive", "current", {
      decisions: [{ severity: "low", evidenceState: "Inconclusive" }],
    });
    await act(async () =>
      root.render(<AutomaticFeedback repositoryId="registered-repo" findings={[inconclusive]} />),
    );
    expect(container.querySelector('section[aria-label="Reproducing test"]')).toBeNull();

    const missing = decode({
      ...view("finding-missing-source", "current", {
        decisions: [{ severity: "high", evidenceState: "Reproduced regression" }],
      }),
      reproducingTest: reproducingTest({
        testSource: null,
        missing: ["The recorded test source is withheld or unavailable."],
      }),
    });
    await act(async () =>
      root.render(<AutomaticFeedback repositoryId="registered-repo" findings={[missing]} />),
    );
    const section = container.querySelector('section[aria-label="Reproducing test"]')!;
    expect(section.textContent).toContain("Recorded test source: withheld or unavailable.");
    expect(section.textContent).toContain("The recorded test source is withheld or unavailable.");
    expect(section.querySelector('button[aria-label="Copy test source"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("protection_evidence_is_shown_with_the_finding", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    const protectedView = decode({
      ...view("finding-protected", "current"),
      protection: {
        kind: "protection_only",
        scenario: "cancels another patient booking",
        requirementIds: ["R1"],
        observationIds: ["observation-1"],
        interventionArtifactIds: ["test-intervention-1"],
        limitations: ["One small observed intervention is not a claim of global minimality."],
      },
    });
    await act(async () =>
      root.render(<AutomaticFeedback repositoryId="registered-repo" findings={[protectedView]} />),
    );
    const evidence = container.querySelector('section[aria-label="Protection evidence"]')!;
    expect(evidence.textContent).toContain("Protection-only loss");
    expect(evidence.textContent).toContain("cancels another patient booking");
    expect(evidence.textContent).toContain("observation-1");
    expect(evidence.textContent).toContain("test-intervention-1");
    expect(evidence.textContent).toContain("not a global minimality proof");
  } finally {
    await act(async () => root.unmount());
  }
});
