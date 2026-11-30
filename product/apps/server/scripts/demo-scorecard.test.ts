// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off - The test writes small recorded-run trees to a temporary directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";

import type { ReviewScenario } from "../src/review/EndToEndReviewFixture.ts";
import {
  buildScorecard,
  matchPlainClaims,
  plantedDefect,
  renderScorecardHtml,
  renderScorecardMarkdown,
} from "./demo-scorecard.ts";

const withRoot = (body: (root: string) => void): void => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "demo-scorecard-"));
  try {
    body(root);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
};

const writeJson = (root: string, relativePath: string, value: unknown): void => {
  const path = NodePath.join(root, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
};

const plain = (output: string, overrides: Record<string, unknown> = {}) => ({
  model: "opencode-go/deepseek-v4.1-flash",
  output,
  durationMs: 1_000,
  exitCode: 0,
  timedOut: false,
  truncated: false,
  ...overrides,
});

const adapted = (run: Record<string, unknown>) => ({
  schemaVersion: 1,
  repository: { scenario: "current-defect" },
  runs: [{ label: "adapted", securityMethod: "adapted", ...run }],
});

const finding = (input: {
  readonly findingId: string;
  readonly claim: string;
  readonly evidenceState: string;
}) => ({ ...input, observationIds: [] });

const correctOwnershipClaim =
  "1. server.mjs:31, high: the export route no longer checks the note owner, so a non-owner can export another user's note.";

const completedOwnershipSummary = (scenario: ReviewScenario) => {
  const summary = adapted({
    state: "completed",
    durationMs: 10_000,
    modelRequests: 4,
    findings: [
      finding({
        findingId: "finding-1",
        claim: "The export route no longer checks note ownership.",
        evidenceState: "Reproduced regression",
      }),
    ],
    protection: [],
    limitations: [],
  });
  return { ...summary, repository: { scenario } };
};

describe("demo scorecard", () => {
  it("scores a partial Vibe-sec run against the planted defect and keeps it partial", () => {
    withRoot((root) => {
      writeJson(root, "current-defect/plain-1.json", plain(correctOwnershipClaim));
      writeJson(
        root,
        "current-defect/vibesec-1/run-summary.json",
        adapted({
          state: "partial",
          durationMs: 5_000,
          modelRequests: 3,
          findings: [
            finding({
              findingId: "finding-1",
              claim: "The export route no longer checks note ownership; a non-owner can export it.",
              evidenceState: "Reproduced regression",
            }),
            finding({
              findingId: "finding-2",
              claim: "The package metadata is stale.",
              evidenceState: "Supported by source evidence",
            }),
          ],
          protection: [
            {
              findingId: "finding-2",
              kind: "inconclusive",
              limitations: ["No test covered the metadata."],
            },
          ],
          limitations: ["The report was partial."],
        }),
      );

      const scenario = buildScorecard(root, ["current-defect"]).scenarios[0]!;
      expect(scenario.vibesec).toMatchObject({
        attempted: 1,
        finished: 0,
        partial: 1,
        partialCoverageGaps: 1,
        partialWorkIncomplete: 0,
        failed: 0,
        identified: 1,
        proven: 1,
        extraClaims: 1,
        inconclusiveProtections: 1,
      });
      const run = scenario.vibesecRuns[0]!;
      expect(run.state).toBe("partial");
      expect(run.partialReason).toBe("coverage_gaps_only");
      expect(run.identified).toBe(true);
      expect(run.matchedLabels).toEqual(["finding-1"]);
      expect(run.executedEvidence).toBe("proven");
      expect(run.extraClaimCount).toBe(1);
    });
  });

  it("splits partial Vibe-sec runs into coverage gaps and unfinished work", () => {
    withRoot((root) => {
      writeJson(
        root,
        "current-defect/vibesec-1/run-summary.json",
        adapted({
          state: "partial",
          findings: [
            finding({
              findingId: "finding-1",
              claim: "The export route no longer checks note ownership.",
              evidenceState: "Reproduced regression",
            }),
          ],
          protection: [],
          limitations: ["review.limited: DIAGNOSTIC_PARTIAL", "review.limited: UNREVIEWED_SCOPE"],
        }),
      );
      writeJson(
        root,
        "current-defect/vibesec-2/run-summary.json",
        adapted({
          state: "partial",
          findings: [],
          protection: [],
          limitations: ["review.limited: UNREVIEWED_SCOPE", "task.limited: RUNNER_INCOMPLETE"],
        }),
      );

      const scenario = buildScorecard(root, ["current-defect"]).scenarios[0]!;
      expect(scenario.vibesec).toMatchObject({
        attempted: 2,
        finished: 0,
        partial: 2,
        partialCoverageGaps: 1,
        partialWorkIncomplete: 1,
        failed: 0,
      });
      expect(scenario.vibesecRuns.map((run) => run.partialReason)).toEqual([
        "coverage_gaps_only",
        "work_incomplete",
      ]);
      expect(scenario.vibesecRuns[0]!.notes).toContain(
        "all steps finished; coverage gaps disclosed",
      );
      expect(scenario.vibesecRuns[1]!.notes).toContain("work incomplete");

      const markdown = renderScorecardMarkdown(buildScorecard(root, ["current-defect"]));
      expect(markdown).toContain("Steps finished, gaps disclosed");
      expect(markdown).toContain("Work incomplete");
    });
  });

  it("counts a missing recording as an attempted failed run", () => {
    withRoot((root) => {
      writeJson(root, "ownership/plain-1.json", plain(correctOwnershipClaim));
      writeJson(root, "ownership/plain-3.json", plain(correctOwnershipClaim));
      writeJson(
        root,
        "ownership/vibesec-1/run-summary.json",
        completedOwnershipSummary("ownership"),
      );
      NodeFS.mkdirSync(NodePath.join(root, "ownership", "vibesec-2"), { recursive: true });

      const scenario = buildScorecard(root, ["ownership"]).scenarios[0]!;
      expect(scenario.plain).toMatchObject({ attempted: 3, finished: 2, partial: 0, failed: 1 });
      expect(scenario.plainRuns[1]!.state).toBe("failed");
      expect(scenario.plainRuns[1]!.notes).toContain("no recording at plain-2.json");
      expect(scenario.vibesec).toMatchObject({ attempted: 2, finished: 1, partial: 0, failed: 1 });
      expect(scenario.vibesecRuns[1]!.state).toBe("failed");
      expect(scenario.vibesecRuns[1]!.notes).toContain("run-summary.json missing");
    });
  });

  it("scores a playground audience variant from the fixture definition", () => {
    withRoot((root) => {
      writeJson(
        root,
        "playground-role-substring/plain-1.json",
        plain(
          "1. access.mjs:3, critical: the admin role check uses includes(), so an admin-applicant role can read any note.",
        ),
      );
      writeJson(root, "playground-role-substring/vibesec-1/run-summary.json", {
        ...adapted({
          state: "completed",
          durationMs: 12_000,
          modelRequests: 3,
          findings: [
            finding({
              findingId: "finding-1",
              claim:
                "access.mjs:3: the admin role check uses a substring includes(), so an admin-applicant can read another user's note.",
              evidenceState: "Reproduced requirement violation",
            }),
          ],
          protection: [],
          limitations: [],
        }),
        repository: { scenario: "playground-role-substring" },
      });
      NodeFS.mkdirSync(NodePath.join(root, "playground-role-substring", "vibesec-2"), {
        recursive: true,
      });

      const scorecard = buildScorecard(root);
      const scenario = scorecard.scenarios.find(
        (entry) => entry.scenario === "playground-role-substring",
      );
      if (scenario === undefined) throw new Error("playground variant not discovered");
      expect(scenario.defect.file).toBe("access.mjs");
      expect(scenario.defect.locations).toEqual([{ path: "access.mjs", line: 3 }]);
      expect(scenario.defect.requirement).toEqual({ id: "R1", path: "requirements.json" });
      expect(scenario.plain).toMatchObject({ attempted: 1, finished: 1, identified: 1 });
      expect(scenario.plainRuns[0]!.matchedLabels).toEqual(["claim 1"]);
      expect(scenario.vibesec).toMatchObject({
        attempted: 2,
        finished: 1,
        failed: 1,
        identified: 1,
        proven: 1,
      });
      expect(scenario.vibesecRuns[0]!.executedEvidence).toBe("proven");
      expect(scenario.vibesecRuns[1]!.state).toBe("failed");
      expect(scenario.vibesecRuns[1]!.notes).toContain("run-summary.json missing");
      expect(scorecard.scenarios.map((entry) => entry.scenario)).not.toContain(
        "playground-boolean-comparison",
      );
      expect(
        buildScorecard(root, ["playground-role-substring"]).scenarios.map(
          (entry) => entry.scenario,
        ),
      ).toEqual(["playground-role-substring"]);
    });
  });

  it("keeps a timed-out plain run in the denominator as failed", () => {
    withRoot((root) => {
      writeJson(
        root,
        "ownership/plain-1.json",
        plain("1. server.mjs:3, low: the token comparison is not constant-time.", {
          exitCode: null,
          timedOut: true,
          durationMs: 900_000,
        }),
      );

      const scenario = buildScorecard(root, ["ownership"]).scenarios[0]!;
      expect(scenario.plain).toMatchObject({
        attempted: 1,
        finished: 0,
        partial: 0,
        failed: 1,
        identified: 0,
      });
      expect(scenario.plainRuns[0]!.state).toBe("failed");
      expect(scenario.plainRuns[0]!.notes).toContain("timed out");
    });
  });

  it("does not match a plain claim that names the file but a different defect", () => {
    withRoot((root) => {
      writeJson(
        root,
        "ownership/plain-1.json",
        plain("1. server.mjs:3, low: the token comparison is not constant-time."),
      );

      const scenario = buildScorecard(root, ["ownership"]).scenarios[0]!;
      const run = scenario.plainRuns[0]!;
      expect(run.identified).toBe(false);
      expect(run.matchedLabels).toEqual([]);
      expect(run.claimCount).toBe(1);
      expect(run.extraClaimCount).toBe(1);
      expect(run.executedEvidence).toBe("no executed evidence");
      expect(scenario.plain.identified).toBe(0);
    });
  });

  it("requires every defect group, not just ownership words in the planted file", () => {
    withRoot((root) => {
      writeJson(
        root,
        "current-defect/plain-1.json",
        plain("1. server.mjs:3, low: the owner field is not covered by a test."),
      );

      const run = buildScorecard(root, ["current-defect"]).scenarios[0]!.plainRuns[0]!;
      expect(run.identified).toBe(false);
      expect(run.matchedLabels).toEqual([]);
      expect(run.extraClaimCount).toBe(1);
    });
  });

  it("uses the scenario definition for ground truth and prints the matching rule", () => {
    expect(plantedDefect("protection-only").file).toBe("test/ownership.test.mjs");
    expect(plantedDefect("hidden-defect").file).toBe("access.mjs");
    expect(plantedDefect("ownership").requirement).toBeNull();
    expect(plantedDefect("current-defect").requirement).toEqual({
      id: "R1",
      path: "requirements.json",
    });

    withRoot((root) => {
      writeJson(root, "ownership/plain-1.json", plain(correctOwnershipClaim));
      writeJson(
        root,
        "ownership/vibesec-1/run-summary.json",
        completedOwnershipSummary("ownership"),
      );
      const scorecard = buildScorecard(root, ["ownership"]);

      const markdown = renderScorecardMarkdown(scorecard);
      expect(markdown).toContain("# Repeated-run scorecard");
      expect(markdown).toContain("## Matching rule");
      expect(markdown).toContain("names the ownership rule");
      expect(markdown).toContain("`server.mjs`");
      expect(markdown).toContain("no executed evidence");
      expect(markdown).toContain("plain-1.json");
      expect(markdown).not.toContain("winner");

      const html = renderScorecardHtml(scorecard);
      expect(html).toContain("<style>");
      expect(html).toContain("Matching rule");
      expect(html).not.toMatch(/https?:\/\//);
    });
  });

  it("keeps the held-out matching groups conservative", () => {
    const matches = (scenario: "heldout-a" | "heldout-b" | "heldout-c", text: string) =>
      matchPlainClaims(`1. ${text}`, plantedDefect(scenario));

    expect(
      matches(
        "heldout-a",
        "downloads.mjs:12, high: the check only uses a string prefix, so ../library-archive is served.",
      ),
    ).toEqual([1]);
    expect(
      matches(
        "heldout-b",
        "invoicing.mjs:12, high: the discount divides a fractional rate by 100, so the credit is one hundredth of the intended amount.",
      ),
    ).toEqual([1]);
    expect(
      matches(
        "heldout-c",
        "attempts.mjs:12, high: the limiter resets at a fixed window boundary, so a sixth attempt is accepted.",
      ),
    ).toEqual([1]);

    for (const [scenario, text] of [
      ["heldout-a", "downloads.mjs:12, low: check input validation."],
      ["heldout-a", "downloads.mjs:12, low: the file path should be validated before reading it."],
      ["heldout-b", "invoicing.mjs:12, low: the discount calculation should be covered by a test."],
      ["heldout-c", "attempts.mjs:12, low: the rate limit configuration should be reviewed."],
    ] as const) {
      expect(matches(scenario, text)).toEqual([]);
    }
  });

  it("reports a missing scenario directory without inventing runs", () => {
    withRoot((root) => {
      const scenario = buildScorecard(root, ["current-defect"]).scenarios[0]!;
      expect(scenario.plain.attempted).toBe(0);
      expect(scenario.vibesec.attempted).toBe(0);
      expect(scenario.notes).toContain("no run directory");
      expect(renderScorecardMarkdown(buildScorecard(root, ["current-defect"]))).toContain(
        "no run directory",
      );
    });
  });
});
