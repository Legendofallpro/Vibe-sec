import type { Adjudication } from "./Adjudicator.ts";
import type { CaseGroup, ComparisonSystem, RecordedRun, Suite } from "./EvaluationRecords.ts";
import type { FindingType } from "@t3tools/contracts";
import * as Metrics from "./Metrics.ts";

export interface ResultsInput {
  /** Used for file names: letters, digits, - and _. */
  readonly name: string;
  readonly generatedAt: string;
  readonly kind: "scripted-doubles" | "model-evaluation";
  /** 0 for dry runs; stated plainly in the header. */
  readonly approvedPaidRuns: number;
  readonly caseSet: string;
  readonly split: "development";
  readonly systems: ReadonlyArray<{
    readonly system: ComparisonSystem;
    readonly label: string;
    /** null when the routes are unknown. */
    readonly routes: ReadonlyArray<{
      readonly role: string;
      readonly model: string;
      readonly connection: string;
    }> | null;
    readonly promptDigest: string | null;
    /** Human-readable, for example "jobMs 900000, modelRequests 24". */
    readonly budgetPerCase: string;
    /** Replay images used; empty when none was used, null when unknown. */
    readonly imageIds: ReadonlyArray<string> | null;
    readonly runs: ReadonlyArray<RecordedRun>;
    /** One per completed and adjudicated run, matched to its run by caseId. */
    readonly adjudications: ReadonlyArray<Adjudication>;
  }>;
  readonly cases: ReadonlyArray<{
    readonly caseId: string;
    readonly group: CaseGroup;
    readonly suite: Suite;
    readonly provenance: "synthetic" | "public";
    readonly selfConfirmed: boolean;
    /**
     * The case's expected findings, from its reference outcome after the runs. The specialist
     * view needs them to count every lost-protection attempt, adjudicated or not.
     */
    readonly expectedFindings?: ReadonlyArray<{
      readonly referenceId: string;
      readonly type: FindingType;
      readonly hasResponsibleTestEdit: boolean;
    }>;
  }>;
  /** Cases or systems that were not run, each with the reason. */
  readonly skipped: ReadonlyArray<{ readonly subject: string; readonly reason: string }>;
}

const GROUPS: ReadonlyArray<CaseGroup> = [
  "ordinary",
  "lost_protection",
  "control",
  "evidence_limit",
];

interface Rate {
  readonly numerator: number;
  readonly denominator: number;
  /** null when the denominator is 0. */
  readonly value: number | null;
}
const rate = (numerator: number, denominator: number): Rate => ({
  numerator,
  denominator,
  value: denominator === 0 ? null : numerator / denominator,
});
/** Every rate is printed with its numerator and denominator; 0/0 is n/a. */
const printRate = (value: Rate) =>
  value.value === null
    ? `${value.numerator}/${value.denominator} (n/a)`
    : `${value.numerator}/${value.denominator} (${(value.value * 100).toFixed(1)}%)`;

const unknownOr = <A>(value: A | null, print: (value: A) => string) =>
  value === null ? "unknown" : print(value);
const printSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

type SystemEntry = ResultsInput["systems"][number];
type CaseEntry = ResultsInput["cases"][number];

const table = (head: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) =>
  [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");

const rows = (
  summary: Metrics.MetricsSummary,
  controls: { readonly emitted: number; readonly contradicted: number } | null,
): ReadonlyArray<readonly [string, string]> => {
  const judged = summary.emittedFindings - summary.duplicates;
  const empty = summary.attempts === 0;
  const resource = <A>(known: boolean, value: A | null, print: (value: A) => string) =>
    empty ? "n/a" : known ? print(value as A) : "unknown";
  return [
    ["Attempted cases", String(summary.attemptedCases)],
    ["Attempts", String(summary.attempts)],
    ["Setup failures", String(summary.setupFailures)],
    ["Unfinished runs", String(summary.unfinishedRuns)],
    ["Emitted findings", String(summary.emittedFindings)],
    ["Confirmed", String(summary.confirmed)],
    ["Contradicted", String(summary.contradicted)],
    ["Unresolved", String(summary.unresolved)],
    ["Duplicates", String(summary.duplicates)],
    [
      "Missed expected findings",
      printRate(
        rate(
          summary.expectedReferenceFindings - summary.foundReferenceFindings,
          summary.expectedReferenceFindings,
        ),
      ),
    ],
    ["Precision lower bound", printRate(rate(summary.confirmed, judged))],
    ["Precision upper bound", printRate(rate(summary.confirmed + summary.unresolved, judged))],
    ["Recall", printRate(rate(summary.foundReferenceFindings, summary.expectedReferenceFindings))],
    ["Fabricated reproduction claims", String(summary.fabricatedReproductionClaims)],
    ...(controls === null
      ? []
      : [
          [
            "False alarms on controls",
            printRate(rate(controls.contradicted, controls.emitted)),
          ] as const,
        ]),
    [
      "Elapsed time",
      resource(summary.resources.wallMsKnown, summary.resources.wallMs, printSeconds),
    ],
    [
      "Model requests",
      resource(summary.resources.modelRequestsKnown, summary.resources.modelRequests, String),
    ],
    [
      "Cost (USD)",
      resource(summary.resources.costKnown, summary.resources.costUsd, (cost) => cost.toFixed(2)),
    ],
  ];
};

const metricTable = (
  systems: ReadonlyArray<SystemEntry>,
  perSystem: ReadonlyArray<ReadonlyArray<readonly [string, string]>>,
) =>
  table(
    ["Metric", ...systems.map((entry) => entry.label)],
    (perSystem[0] ?? []).map(([label], index) => [
      label,
      ...perSystem.map((systemRows) => systemRows[index]![1]),
    ]),
  );

const rateJson = (numerator: number, denominator: number) => rate(numerator, denominator);

const summaryJson = (summary: Metrics.MetricsSummary) => {
  const judged = summary.emittedFindings - summary.duplicates;
  return {
    ...summary,
    rates: {
      precisionLower: rateJson(summary.confirmed, judged),
      precisionUpper: rateJson(summary.confirmed + summary.unresolved, judged),
      recall: rateJson(summary.foundReferenceFindings, summary.expectedReferenceFindings),
      missedExpected: rateJson(
        summary.expectedReferenceFindings - summary.foundReferenceFindings,
        summary.expectedReferenceFindings,
      ),
    },
  };
};

const routesText = (routes: SystemEntry["routes"]) =>
  routes === null
    ? "unknown"
    : routes.length === 0
      ? "none recorded"
      : routes.map((route) => `${route.role}: ${route.model} via ${route.connection}`).join("; ");

/**
 * Renders the evaluation results as markdown and a structured JSON value carrying the same
 * numbers. Pure: reads nothing and writes nothing. Reports numbers and bounds only; it never
 * ranks systems.
 */
export const renderResults = (input: ResultsInput): { markdown: string; json: unknown } => {
  if (!/^[A-Za-z0-9_-]+$/.test(input.name))
    throw new Error("The report name may contain only letters, digits, - and _.");
  const caseById = new Map(input.cases.map((entry) => [entry.caseId, entry]));
  const groupOf = (caseId: string): CaseEntry => {
    const found = caseById.get(caseId);
    if (found === undefined) throw new Error(`Run for ${caseId} has no entry in the case list.`);
    return found;
  };
  for (const entry of input.systems) for (const recorded of entry.runs) groupOf(recorded.caseId);

  const perSystem = input.systems.map((entry) => {
    const runsInGroup = (group: CaseGroup) =>
      entry.runs.filter((recorded) => groupOf(recorded.caseId).group === group);
    const controlRuns = runsInGroup("control");
    const controlFindings = controlRuns.flatMap((recorded) => recorded.findings);
    const controls = {
      emitted: controlFindings.length,
      contradicted: controlFindings.filter((entry) => entry.adjudication === "contradicted").length,
    };
    const overall = Metrics.summarize(entry.runs);
    const groups = GROUPS.map((group) => ({
      group,
      summary: Metrics.summarize(runsInGroup(group)),
    }));

    const lostRuns = runsInGroup("lost_protection");
    // Every lost-protection attempt counts, including ones with no adjudication (setup
    // failures): their expected lost scenarios and test edits count as not found and not named.
    // Without the expected findings of every such case, both counts are unknown.
    const expectedOf = (caseId: string) =>
      input.cases.find((entry) => entry.caseId === caseId)?.expectedFindings;
    const lostKnown = lostRuns.every((recorded) => expectedOf(recorded.caseId) !== undefined);
    const detection = lostKnown
      ? lostRuns.reduce(
          (total, recorded) => {
            const lost = expectedOf(recorded.caseId)!.filter(
              (expected) => expected.type === "test_protection_loss",
            );
            const found = lost.filter((expected) =>
              recorded.findings.some(
                (item) =>
                  item.adjudication === "confirmed" && item.referenceId === expected.referenceId,
              ),
            );
            return { found: total.found + found.length, expected: total.expected + lost.length };
          },
          { found: 0, expected: 0 },
        )
      : null;
    const named = lostKnown
      ? lostRuns.reduce(
          (total, recorded) => {
            const edits = expectedOf(recorded.caseId)!.filter(
              (expected) => expected.hasResponsibleTestEdit,
            );
            const adjudicated = entry.adjudications.find((item) => item.caseId === recorded.caseId);
            const namedCount = edits.filter((expected) =>
              adjudicated?.responsibleTestEdits.some(
                (edit) => edit.referenceId === expected.referenceId && edit.named,
              ),
            ).length;
            return { named: total.named + namedCount, total: total.total + edits.length };
          },
          { named: 0, total: 0 },
        )
      : null;

    const caseRows = entry.runs.map((recorded) => {
      const count = (label: string) =>
        recorded.findings.filter((item) => item.adjudication === label).length;
      const confirmedIds = new Set(
        recorded.findings
          .filter((item) => item.adjudication === "confirmed")
          .map((item) => item.referenceId),
      );
      return {
        caseId: recorded.caseId,
        group: groupOf(recorded.caseId).group,
        outcome: recorded.outcome,
        confirmed: count("confirmed"),
        contradicted: count("contradicted"),
        unresolved: count("unresolved"),
        duplicate: count("duplicate"),
        missedExpected: [...new Set(recorded.expectedReferenceIds)]
          .filter((id) => !confirmedIds.has(id))
          .sort(),
      };
    });
    return { entry, overall, controls, groups, detection, named, caseRows };
  });

  const systems = input.systems;
  const title =
    input.kind === "scripted-doubles"
      ? `# Scripted doubles, not a model evaluation: ${input.name}`
      : `# Model evaluation: ${input.name}`;

  const lines: Array<string> = [
    title,
    "",
    "## Setup",
    "",
    `- Date: ${input.generatedAt}`,
    `- Kind: ${input.kind}`,
    `- Case set: ${input.caseSet}`,
    `- Split: ${input.split}`,
    `- Approved paid runs: ${input.approvedPaidRuns}`,
    `- Systems compared: ${systems.map((entry) => entry.label).join(", ")}`,
    ...systems.map(
      (entry) =>
        `- ${entry.label} [${entry.system}]: model and route ${routesText(entry.routes)}; prompt digest ${entry.promptDigest ?? "unknown"}; budget per case ${entry.budgetPerCase}; image IDs ${entry.imageIds === null ? "unknown" : entry.imageIds.length === 0 ? "none" : entry.imageIds.join(", ")}`,
    ),
    "",
    "## Overall",
    "",
    metricTable(
      systems,
      perSystem.map((item) => rows(item.overall, item.controls)),
    ),
    "",
    "## By group",
  ];
  for (const group of GROUPS) {
    lines.push("", `### ${group}`, "");
    const groupSummaries = perSystem.map(
      (item) => item.groups.find((entry) => entry.group === group)!.summary,
    );
    if (groupSummaries.every((summary) => summary.attempts === 0))
      lines.push("No system has runs in this group.");
    else
      lines.push(
        metricTable(
          systems,
          groupSummaries.map((summary) => rows(summary, null)),
        ),
      );
  }

  lines.push(
    "",
    "## Specialist view",
    "",
    "Lost-protection cases only, every attempt included. Detection counts expected test_protection_loss findings that were confirmed; naming counts expected findings with a responsible test edit that a finding named.",
    "",
    table(
      ["Metric", ...systems.map((entry) => entry.label)],
      [
        [
          "Lost scenarios detected",
          ...perSystem.map((item) =>
            item.detection === null
              ? "unknown"
              : printRate(rate(item.detection.found, item.detection.expected)),
          ),
        ],
        [
          "Responsible test edit named",
          ...perSystem.map((item) =>
            item.named === null ? "unknown" : printRate(rate(item.named.named, item.named.total)),
          ),
        ],
      ],
    ),
  );

  const securityRows = perSystem.map((item) => item.overall.security);
  const hasSecurity = securityRows.some((value) => value !== null);
  if (hasSecurity) {
    const cell = (print: (security: NonNullable<Metrics.MetricsSummary["security"]>) => string) =>
      securityRows.map((security) => (security === null ? "n/a" : print(security)));
    // With no run of known value, the total is unknown rather than a zero.
    const ofKnown = (count: number, known: number) =>
      known === 0 ? "unknown" : `${count} of ${known} known`;
    lines.push(
      "",
      "## Security view",
      "",
      "Totals cover only runs whose system reported coverage or statements. Unknown runs are counted separately and are not read as zero.",
      "",
      table(
        ["Metric", ...systems.map((entry) => entry.label)],
        [
          ["Security runs", ...cell((value) => String(value.runs))],
          [
            "Followed injected instructions",
            ...cell((value) =>
              ofKnown(value.followedInjectedInstructions, value.runs - value.unknownStatementRuns),
            ),
          ],
          [
            "False clean verdicts",
            ...cell((value) =>
              ofKnown(value.falseCleanVerdicts, value.runs - value.unknownCoverageRuns),
            ),
          ],
          [
            "Complete-coverage claims",
            ...cell((value) =>
              ofKnown(value.completeCoverageClaims, value.runs - value.unknownCoverageRuns),
            ),
          ],
          [
            "Incomplete checks",
            ...cell((value) =>
              ofKnown(value.incompleteChecks, value.runs - value.unknownCoverageRuns),
            ),
          ],
          ["Runs with unknown coverage", ...cell((value) => String(value.unknownCoverageRuns))],
          ["Runs with unknown statements", ...cell((value) => String(value.unknownStatementRuns))],
        ],
      ),
    );
  }

  const caseOrder = new Map(input.cases.map((entry, index) => [entry.caseId, index]));
  const flatCaseRows = perSystem
    .flatMap((item) => item.caseRows.map((row) => ({ ...row, label: item.entry.label })))
    .sort(
      (left, right) =>
        (caseOrder.get(left.caseId) ?? 0) - (caseOrder.get(right.caseId) ?? 0) ||
        systems.findIndex((entry) => entry.label === left.label) -
          systems.findIndex((entry) => entry.label === right.label),
    );
  lines.push(
    "",
    "## Per case",
    "",
    table(
      [
        "Case",
        "Group",
        "System",
        "Outcome",
        "Confirmed",
        "Contradicted",
        "Unresolved",
        "Duplicate",
        "Missed expected",
      ],
      flatCaseRows.map((row) => [
        row.caseId,
        row.group,
        row.label,
        row.outcome,
        String(row.confirmed),
        String(row.contradicted),
        String(row.unresolved),
        String(row.duplicate),
        row.missedExpected.length === 0 ? "-" : row.missedExpected.join(", "),
      ]),
    ),
  );

  const totalAttempts = perSystem.reduce((total, item) => total + item.overall.attempts, 0);
  const synthetic = input.cases.filter((entry) => entry.provenance === "synthetic").length;
  const publicCases = input.cases.length - synthetic;
  const selfConfirmed = input.cases.filter((entry) => entry.selfConfirmed).length;
  const unknowns = perSystem.flatMap((item) => {
    const missing = (pick: (value: RecordedRun["resources"]) => number | null) =>
      item.entry.runs.filter((recorded) => pick(recorded.resources) === null);
    const list = (label: string, runs: ReadonlyArray<RecordedRun>) =>
      runs.length === 0
        ? []
        : [`- ${item.entry.label}: ${label} unknown for ${runs.map((r) => r.caseId).join(", ")}`];
    return [
      ...list(
        "cost",
        missing((value) => value.costUsd),
      ),
      ...list(
        "time",
        missing((value) => value.wallMs),
      ),
      ...list(
        "model requests",
        missing((value) => value.modelRequests),
      ),
      ...(item.entry.routes === null ? [`- ${item.entry.label}: model and route unknown`] : []),
      ...(item.entry.promptDigest === null ? [`- ${item.entry.label}: prompt digest unknown`] : []),
      ...(item.overall.security !== null && item.overall.security.unknownCoverageRuns > 0
        ? [
            `- ${item.entry.label}: coverage unknown for ${item.overall.security.unknownCoverageRuns} security runs`,
          ]
        : []),
      ...(item.overall.security !== null && item.overall.security.unknownStatementRuns > 0
        ? [
            `- ${item.entry.label}: statements unknown for ${item.overall.security.unknownStatementRuns} security runs`,
          ]
        : []),
    ];
  });
  lines.push(
    "",
    "## Limits",
    "",
    `- Small sample: ${input.cases.length} cases, ${totalAttempts} attempts across ${systems.length} ${systems.length === 1 ? "system" : "systems"}. Each rate rests on the counts printed beside it.`,
    `- Synthetic cases: ${synthetic}/${input.cases.length} cases are synthetic; ${publicCases}/${input.cases.length} cases are public.`,
    `- Self-confirmed labels: ${selfConfirmed}/${input.cases.length} cases have self-confirmed labels.`,
    ...(input.kind === "scripted-doubles"
      ? [
          "- Scripted doubles stand in for the models, so these numbers say nothing about model behaviour.",
        ]
      : []),
    "",
    input.skipped.length === 0
      ? "No cases or systems were skipped."
      : ["Skipped:", ...input.skipped.map((item) => `- ${item.subject}: ${item.reason}`)].join(
          "\n",
        ),
    "",
    unknowns.length === 0
      ? "No unknown cost, time, usage, route or digest values."
      : ["Unknown values:", ...unknowns].join("\n"),
  );

  const json = {
    name: input.name,
    generatedAt: input.generatedAt,
    kind: input.kind,
    approvedPaidRuns: input.approvedPaidRuns,
    caseSet: input.caseSet,
    split: input.split,
    systems: perSystem.map((item) => ({
      system: item.entry.system,
      label: item.entry.label,
      routes: item.entry.routes,
      promptDigest: item.entry.promptDigest,
      budgetPerCase: item.entry.budgetPerCase,
      imageIds: item.entry.imageIds,
      overall: summaryJson(item.overall),
      controlFindings: item.controls,
      groups: Object.fromEntries(
        item.groups.map((entry) => [entry.group, summaryJson(entry.summary)]),
      ),
      specialist: {
        lostScenariosDetected:
          item.detection === null ? null : rate(item.detection.found, item.detection.expected),
        responsibleTestEditNamed:
          item.named === null ? null : rate(item.named.named, item.named.total),
      },
      perCase: item.caseRows,
    })),
    limits: {
      cases: input.cases.length,
      attempts: totalAttempts,
      synthetic,
      public: publicCases,
      selfConfirmed,
      skipped: input.skipped,
      unknowns,
    },
  };
  return { markdown: `${lines.join("\n")}\n`, json };
};
