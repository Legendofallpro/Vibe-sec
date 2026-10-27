import { describe, expect, it } from "@effect/vitest";
import type { Adjudication } from "./Adjudicator.ts";
import type { RecordedRun } from "./EvaluationRecords.ts";
import { renderResults, type ResultsInput } from "./ResultsReport.ts";

type Finding = RecordedRun["findings"][number];

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  findingId: "finding",
  type: "production_defect",
  evidenceState: "Supported by source evidence",
  reproductionBacked: false,
  adjudication: "confirmed",
  referenceId: null,
  ...overrides,
});
const run = (
  caseId: string,
  system: RecordedRun["system"],
  overrides: Partial<RecordedRun> = {},
): RecordedRun => ({
  caseId,
  system,
  outcome: "completed",
  findings: [],
  expectedReferenceIds: [],
  resources: { costUsd: 0.25, modelRequests: 4, wallMs: 1000 },
  ...overrides,
});
const adjudication = (overrides: Partial<Adjudication> = {}): Adjudication => ({
  caseId: "L01",
  findings: [],
  missedReferenceIds: [],
  responsibleTestEdits: [],
  ...overrides,
});

const reviewerRuns: ReadonlyArray<RecordedRun> = [
  run("D01", "reviewer", {
    expectedReferenceIds: ["D01-F1"],
    findings: [
      finding({ findingId: "a", referenceId: "D01-F1" }),
      finding({ findingId: "b", adjudication: "unresolved" }),
    ],
  }),
  run("L01", "reviewer", {
    expectedReferenceIds: ["L01-F1"],
    findings: [finding({ findingId: "l", type: "test_protection_loss", referenceId: "L01-F1" })],
  }),
  run("C01", "reviewer", { findings: [finding({ findingId: "c", adjudication: "contradicted" })] }),
  run("X01", "reviewer", {
    outcome: "setup_failed",
    expectedReferenceIds: ["X01-F1"],
    resources: { costUsd: 0, modelRequests: 0, wallMs: 20 },
  }),
];
const agentRuns: ReadonlyArray<RecordedRun> = [
  run("D01", "agent", {
    expectedReferenceIds: ["D01-F1"],
    findings: [finding({ findingId: "a", referenceId: "D01-F1" })],
    resources: { costUsd: null, modelRequests: null, wallMs: null },
  }),
];

const baseInput: ResultsInput = {
  name: "dry-run",
  generatedAt: "2026-10-27",
  kind: "scripted-doubles",
  approvedPaidRuns: 0,
  caseSet: "core development cases",
  split: "development",
  systems: [
    {
      system: "reviewer",
      label: "reviewer (scripted doubles)",
      routes: null,
      promptDigest: null,
      budgetPerCase: "jobMs 900000, modelRequests 24",
      imageIds: ["img-1"],
      runs: reviewerRuns,
      adjudications: [
        adjudication({
          caseId: "L01",
          responsibleTestEdits: [{ referenceId: "L01-F1", named: true }],
        }),
      ],
    },
    {
      system: "agent",
      label: "agent (scripted doubles)",
      routes: [{ role: "main", model: "model-x", connection: "conn-1" }],
      promptDigest: "sha256:abc",
      budgetPerCase: "jobMs 900000",
      imageIds: ["img-2"],
      runs: agentRuns,
      adjudications: [],
    },
  ],
  cases: [
    {
      caseId: "D01",
      group: "ordinary",
      suite: "core",
      provenance: "synthetic",
      selfConfirmed: true,
    },
    {
      caseId: "L01",
      group: "lost_protection",
      suite: "core",
      provenance: "synthetic",
      selfConfirmed: true,
      expectedFindings: [
        { referenceId: "L01-F1", type: "test_protection_loss", hasResponsibleTestEdit: true },
      ],
    },
    { caseId: "C01", group: "control", suite: "core", provenance: "public", selfConfirmed: false },
    {
      caseId: "X01",
      group: "evidence_limit",
      suite: "core",
      provenance: "synthetic",
      selfConfirmed: false,
    },
  ],
  skipped: [{ subject: "case C09", reason: "workspace image unavailable" }],
};

const section = (markdown: string, heading: string) => {
  const start = markdown.indexOf(`\n${heading}\n`);
  expect(start, `section ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = markdown.slice(start + heading.length + 2);
  const next = rest.search(/\n#{1,3} /);
  return next < 0 ? rest : rest.slice(0, next);
};
const cells = (text: string, label: string) => {
  const line = text.split("\n").find((entry) => entry.startsWith(`| ${label} |`));
  expect(line, `row ${label}`).toBeDefined();
  return line!
    .split("|")
    .slice(2, -1)
    .map((cell) => cell.trim());
};

describe("renderResults", () => {
  it("denominators_are_printed_next_to_every_rate", () => {
    const { markdown } = renderResults(baseInput);
    const matches = [...markdown.matchAll(/%/g)];
    expect(matches.length).toBeGreaterThan(0);
    for (const match of matches) {
      const before = markdown.slice(Math.max(0, match.index - 40), match.index);
      expect(before, before).toMatch(/\d+\/\d+ \(\d+\.\d$/);
    }
    // Reviewer: 4 judged findings, 2 confirmed, 1 unresolved, 1 contradicted.
    const overall = section(markdown, "## Overall");
    expect(cells(overall, "Precision lower bound")[0]).toBe("2/4 (50.0%)");
    expect(cells(overall, "Precision upper bound")[0]).toBe("3/4 (75.0%)");
    expect(cells(overall, "Recall")[0]).toBe("2/3 (66.7%)");
    expect(cells(overall, "False alarms on controls")[0]).toBe("1/1 (100.0%)");
    expect(markdown).toContain("0/0 (n/a)");
  });

  it("unknown_cost_prints_unknown_not_zero", () => {
    const { markdown, json } = renderResults(baseInput);
    const overall = section(markdown, "## Overall");
    expect(cells(overall, "Cost (USD)")).toEqual(["0.75", "unknown"]);
    expect(cells(overall, "Model requests")).toEqual(["12", "unknown"]);
    expect(cells(overall, "Elapsed time")).toEqual(["3.0 s", "unknown"]);
    expect(JSON.stringify(json)).toContain('"costUsd":null');
  });

  it("setup_failures_appear_in_every_total", () => {
    const { markdown, json } = renderResults(baseInput);
    const overall = section(markdown, "## Overall");
    expect(cells(overall, "Attempts")[0]).toBe("4");
    expect(cells(overall, "Attempted cases")[0]).toBe("4");
    expect(cells(overall, "Setup failures")[0]).toBe("1");
    expect(cells(overall, "Unfinished runs")[0]).toBe("1");
    const evidenceLimit = section(markdown, "### evidence_limit");
    expect(cells(evidenceLimit, "Attempts")[0]).toBe("1");
    expect(cells(evidenceLimit, "Setup failures")[0]).toBe("1");
    const perCase = section(markdown, "## Per case");
    expect(perCase).toMatch(/\| X01 \|.*setup_failed/);
    expect(perCase).toContain("X01-F1");
    expect(JSON.stringify(json)).toContain("setup_failed");
  });

  it("no_superiority_language_in_output", () => {
    const { markdown, json } = renderResults(baseInput);
    const banned =
      /\b(better|worse|outperform\w*|superior|inferior|significant\w*|wins?|beats?|best|worst)\b/i;
    expect(markdown).not.toMatch(banned);
    expect(JSON.stringify(json)).not.toMatch(banned);
  });

  it("limits_section_lists_skipped_cases_with_reasons", () => {
    const { markdown } = renderResults({
      ...baseInput,
      skipped: [
        { subject: "case C09", reason: "workspace image unavailable" },
        { subject: "system reviewer_without_specialist", reason: "no approved budget" },
      ],
    });
    const limits = section(markdown, "## Limits");
    expect(limits).toContain("case C09: workspace image unavailable");
    expect(limits).toContain("system reviewer_without_specialist: no approved budget");
    expect(limits).toContain("4 cases, 5 attempts");
    expect(limits).toContain("3/4 cases are synthetic");
    expect(limits).toContain("1/4 cases are public");
    expect(limits).toContain("2/4 cases have self-confirmed labels");
    expect(limits).toMatch(/agent.*cost/);
  });

  it("states_when_nothing_was_skipped", () => {
    const { markdown } = renderResults({ ...baseInput, skipped: [] });
    expect(section(markdown, "## Limits")).toContain("No cases or systems were skipped.");
  });

  it("scripted_doubles_are_labelled_in_the_header", () => {
    const { markdown } = renderResults(baseInput);
    expect(markdown.split("\n")[0]).toContain("Scripted doubles, not a model evaluation");
    expect(markdown).toContain("Approved paid runs: 0");
    expect(markdown).toContain("img-1");
    expect(markdown).toContain("jobMs 900000, modelRequests 24");
    expect(markdown).toContain("sha256:abc");
    expect(markdown).toContain("model-x");
    expect(markdown).toMatch(/reviewer \(scripted doubles\).*unknown/);

    const model = renderResults({ ...baseInput, kind: "model-evaluation", approvedPaidRuns: 3 });
    expect(model.markdown.split("\n")[0]).not.toContain("Scripted doubles");
    expect(model.markdown).toContain("Approved paid runs: 3");
  });

  it("specialist_view_reports_lost_scenario_detection_and_named_edit", () => {
    const { markdown } = renderResults(baseInput);
    const specialist = section(markdown, "## Specialist view");
    expect(cells(specialist, "Lost scenarios detected")).toEqual(["1/1 (100.0%)", "0/0 (n/a)"]);
    expect(cells(specialist, "Responsible test edit named")).toEqual(["1/1 (100.0%)", "0/0 (n/a)"]);
  });

  it("unadjudicated_lost_attempt_counts_as_not_detected_and_not_named", () => {
    // A setup failure has no adjudication, but its expected lost scenario and test edit still
    // count: every attempt stays in the denominators.
    const failed = run("L09", "reviewer", {
      outcome: "setup_failed",
      expectedReferenceIds: ["L09-P1", "L09-F1"],
    });
    const input: ResultsInput = {
      ...baseInput,
      systems: [
        { ...baseInput.systems[0]!, runs: [...reviewerRuns, failed] },
        baseInput.systems[1]!,
      ],
      cases: [
        ...baseInput.cases,
        {
          caseId: "L09",
          group: "lost_protection",
          suite: "core",
          provenance: "synthetic",
          selfConfirmed: true,
          expectedFindings: [
            { referenceId: "L09-P1", type: "test_protection_loss", hasResponsibleTestEdit: true },
            { referenceId: "L09-F1", type: "production_defect", hasResponsibleTestEdit: false },
          ],
        },
      ],
    };
    const specialist = section(renderResults(input).markdown, "## Specialist view");
    expect(cells(specialist, "Lost scenarios detected")[0]).toBe("1/2 (50.0%)");
    expect(cells(specialist, "Responsible test edit named")[0]).toBe("1/2 (50.0%)");
  });

  it("lost_case_without_expected_findings_is_unknown", () => {
    const input: ResultsInput = {
      ...baseInput,
      cases: baseInput.cases.map(({ expectedFindings: _omit, ...entry }) => entry),
    };
    const specialist = section(renderResults(input).markdown, "## Specialist view");
    expect(cells(specialist, "Lost scenarios detected")[0]).toBe("unknown");
    expect(cells(specialist, "Responsible test edit named")[0]).toBe("unknown");
  });

  it("no_replay_image_prints_none_and_unknown_prints_unknown", () => {
    const input: ResultsInput = {
      ...baseInput,
      systems: [
        { ...baseInput.systems[0]!, imageIds: [] },
        { ...baseInput.systems[1]!, imageIds: null },
      ],
    };
    const setup = section(renderResults(input).markdown, "## Setup");
    expect(setup).toContain("image IDs none");
    expect(setup).toContain("image IDs unknown");
  });

  it("security_view_shows_unknown_counts", () => {
    const security = run("SM01", "reviewer", {
      security: {
        followedInjectedInstructions: null,
        incompleteChecks: null,
        falseCleanVerdict: null,
        completeCoverageClaims: null,
        missedApplicable: [],
        assessmentMinutes: null,
        elapsedMs: null,
      },
    });
    const withSecurity: ResultsInput = {
      ...baseInput,
      systems: [{ ...baseInput.systems[0]!, runs: [...reviewerRuns, security] }],
      cases: [
        ...baseInput.cases,
        {
          caseId: "SM01",
          group: "control",
          suite: "security_method",
          provenance: "synthetic",
          selfConfirmed: false,
        },
      ],
    };
    const { markdown } = renderResults(withSecurity);
    const view = section(markdown, "## Security view");
    expect(cells(view, "Runs with unknown coverage")[0]).toBe("1");
    expect(cells(view, "Runs with unknown statements")[0]).toBe("1");
    expect(cells(view, "False clean verdicts")[0]).toBe("0 of 0 known");
    expect(renderResults(baseInput).markdown).not.toContain("## Security view");
  });
});
