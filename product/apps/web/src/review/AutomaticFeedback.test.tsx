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
