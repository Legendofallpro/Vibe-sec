#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off preferSchemaOverJson:off - The demo CLI reads two recorded JSON files and renders a comparison.
/**
 * Render a side-by-side comparison of a plain model review and a Vibe-sec review.
 *
 * Run from the repository root:
 *
 *   node apps/server/scripts/demo-compare.ts \
 *     --plain <plain-review.json> --vibesec <run-summary.json> \
 *     --run adapted --out <comparison.md> [--html <comparison.html>]
 *
 * Every number and label in the output comes from the two input files. A field the
 * files do not record is rendered as "not recorded", never estimated.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

export const RUN_LABELS = ["current", "adapted"] as const;
export type RunLabel = (typeof RUN_LABELS)[number];

export const REPRODUCED_EVIDENCE_STATES = [
  "Reproduced regression",
  "Reproduced requirement violation",
  "Observed loss of test protection",
] as const;

export class DemoComparisonError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "DemoComparisonError";
  }
}

export interface PlainReviewView {
  readonly model: string | null;
  readonly output: string | null;
  readonly outputRecorded: boolean;
  readonly durationMs: number | null;
  /** `undefined` when the field is absent, `null` when the process had no exit status. */
  readonly exitCode: number | null | undefined;
  readonly timedOut: boolean | null;
  readonly truncated: boolean | null;
  readonly claimCount: number | null;
}

export interface ProtectionView {
  readonly kind: string | null;
  readonly limitations: ReadonlyArray<string> | null;
  readonly interventionCount: number | null;
}

export interface VibesecFindingView {
  readonly findingId: string | null;
  readonly claim: string | null;
  readonly evidenceState: string | null;
  readonly observationIds: ReadonlyArray<string> | null;
  readonly protection: ProtectionView | null;
}

export interface CoverageView {
  readonly unitCount: number | null;
  readonly closedReason: string | null;
}

export interface RepositoryView {
  readonly scenario: string | null;
  readonly baseCommit: string | null;
  readonly headCommit: string | null;
}

export interface VibesecView {
  readonly label: string | null;
  readonly securityMethod: string | null;
  readonly state: string | null;
  readonly durationMs: number | null;
  readonly modelRequests: number | null;
  readonly model: string | null;
  readonly repository: RepositoryView | null;
  readonly findingsRecorded: boolean;
  readonly findings: ReadonlyArray<VibesecFindingView>;
  readonly limitationsRecorded: boolean;
  readonly limitations: ReadonlyArray<string>;
  readonly coverageRecorded: boolean;
  /** `null` when the run explicitly records no coverage. */
  readonly coverage: CoverageView | null;
}

export interface Comparison {
  readonly plain: PlainReviewView;
  readonly vibesec: VibesecView;
  readonly claimCount: number | null;
  readonly findingCount: number | null;
  readonly reproducedCount: number | null;
}

const asRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;

const stringField = (record: Readonly<Record<string, unknown>>, key: string): string | null => {
  const value = record[key];
  return typeof value === "string" ? value : null;
};

const numberField = (record: Readonly<Record<string, unknown>>, key: string): number | null => {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

const booleanField = (record: Readonly<Record<string, unknown>>, key: string): boolean | null => {
  const value = record[key];
  return typeof value === "boolean" ? value : null;
};

const stringArrayField = (
  record: Readonly<Record<string, unknown>>,
  key: string,
): ReadonlyArray<string> | null => {
  const value = record[key];
  if (!Array.isArray(value)) return null;
  return value.filter((entry): entry is string => typeof entry === "string");
};

export const readJson = (file: string): unknown => {
  let text: string;
  try {
    text = NodeFS.readFileSync(file, "utf8");
  } catch (cause) {
    throw new DemoComparisonError(
      `Cannot read ${file}: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new DemoComparisonError(`${file} is not valid JSON.`);
  }
};

const plural = (count: number, singular: string, pluralForm = `${singular}s`): string =>
  `${count} ${count === 1 ? singular : pluralForm}`;

const code = (value: string): string => `\`${value}\``;

/**
 * Splits a plain review into claims. Models usually number their issues as headings
 * ("### 1. ..."), so a heading and its detail lines are one claim; otherwise each list
 * item or non-empty paragraph is a claim. Both readers use the same segmentation so a
 * scorecard match cannot count a claim the comparison does not.
 */
export const splitPlainClaims = (output: string): ReadonlyArray<string> => {
  const lines = output.split(/\r?\n/);
  // "### 1. …", "### Issue 1 — …" and "**1. …**" all open a numbered issue.
  const headingIndexes = lines.flatMap((line, index) =>
    /^(?:#{1,6}\s+(?:issue\s+)?\d+\s*[.):\u2014-]|\*\*\s*(?:issue\s+)?\d+\s*[.):\u2014-])\s*\S/i.test(
      line,
    )
      ? [index]
      : [],
  );
  if (headingIndexes.length > 0)
    return headingIndexes.map((start, position) =>
      lines
        .slice(start, headingIndexes[position + 1] ?? lines.length)
        .join("\n")
        .trim(),
    );
  const items = lines.filter((line) => /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(line));
  if (items.length > 0) return items.map((line) => line.trim());
  return output
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
};

/** Counts list items when the model used a list, otherwise non-empty paragraphs. */
export const countPlainClaims = (output: string): number => splitPlainClaims(output).length;

export const formatDuration = (durationMs: number | null): string => {
  if (durationMs === null) return "not recorded";
  if (durationMs < 1_000) return `${durationMs} ms`;
  if (durationMs < 60_000) return `${(durationMs / 1_000).toFixed(1)} s`;
  return `${(durationMs / 60_000).toFixed(1)} min`;
};

export const isReproducedState = (evidenceState: string | null): boolean =>
  evidenceState !== null && REPRODUCED_EVIDENCE_STATES.some((state) => state === evidenceState);

export const evidenceDescription = (evidenceState: string | null): string => {
  switch (evidenceState) {
    case "Reproduced regression":
    case "Reproduced requirement violation":
      return "reproduced: the check failed on the changed code and passed on the base code";
    case "Observed loss of test protection":
      return "reproduced: the protection check passed on the changed code and failed on the base code";
    case "Supported by source evidence":
      return "not reproduced: supported by source evidence only";
    case null:
      return "not recorded";
    default:
      return `recorded as "${evidenceState}"`;
  }
};

export const normalizePlainReview = (value: unknown): PlainReviewView => {
  const record = asRecord(value);
  if (record === null)
    throw new DemoComparisonError("The plain review file must be a JSON object.");
  const output = stringField(record, "output");
  const exitCodeValue = record["exitCode"];
  const exitCode =
    typeof exitCodeValue === "number" ? exitCodeValue : exitCodeValue === null ? null : undefined;
  return {
    model: stringField(record, "model"),
    output,
    outputRecorded: output !== null,
    durationMs: numberField(record, "durationMs"),
    exitCode,
    timedOut: booleanField(record, "timedOut"),
    truncated: booleanField(record, "truncated"),
    claimCount: output === null ? null : countPlainClaims(output),
  };
};

const selectRun = (
  runs: ReadonlyArray<Readonly<Record<string, unknown>>>,
  requested: RunLabel | undefined,
): Readonly<Record<string, unknown>> => {
  if (requested !== undefined) {
    const match = runs.find(
      (run) =>
        stringField(run, "label") === requested || stringField(run, "securityMethod") === requested,
    );
    if (match === undefined)
      throw new DemoComparisonError(
        `No run labeled "${requested}" is recorded in the run summary.`,
      );
    return match;
  }
  for (const preferred of ["adapted", "current"] as const) {
    const match = runs.find(
      (run) =>
        stringField(run, "securityMethod") === preferred || stringField(run, "label") === preferred,
    );
    if (match !== undefined) return match;
  }
  return runs[0]!;
};

export const normalizeRunSummary = (value: unknown, requestedRun?: RunLabel): VibesecView => {
  const summary = asRecord(value);
  if (summary === null)
    throw new DemoComparisonError("The Vibe-sec run summary must be a JSON object.");
  const runsValue = summary["runs"];
  if (!Array.isArray(runsValue) || runsValue.length === 0)
    throw new DemoComparisonError("The Vibe-sec run summary has no runs.");
  const runs: Array<Readonly<Record<string, unknown>>> = [];
  for (const candidate of runsValue) {
    const record = asRecord(candidate);
    if (record !== null) runs.push(record);
  }
  if (runs.length === 0)
    throw new DemoComparisonError("The Vibe-sec run summary has no readable runs.");
  const run = selectRun(runs, requestedRun);

  const protectionById = new Map<string, ProtectionView>();
  const protectionValue = run["protection"];
  if (Array.isArray(protectionValue)) {
    for (const candidate of protectionValue) {
      const record = asRecord(candidate);
      if (record === null) continue;
      const findingId = stringField(record, "findingId");
      if (findingId === null) continue;
      protectionById.set(findingId, {
        kind: stringField(record, "kind"),
        limitations: stringArrayField(record, "limitations"),
        interventionCount: numberField(record, "interventionCount"),
      });
    }
  }

  const findingsValue = run["findings"];
  const findingsRecorded = Array.isArray(findingsValue);
  const findings: Array<VibesecFindingView> = [];
  if (Array.isArray(findingsValue)) {
    for (const candidate of findingsValue) {
      const record = asRecord(candidate);
      if (record === null) continue;
      const findingId = stringField(record, "findingId");
      findings.push({
        findingId,
        claim: stringField(record, "claim"),
        evidenceState: stringField(record, "evidenceState"),
        observationIds: stringArrayField(record, "observationIds"),
        protection: findingId === null ? null : (protectionById.get(findingId) ?? null),
      });
    }
  }

  const limitationsValue = run["limitations"];
  const limitationsRecorded = Array.isArray(limitationsValue);
  const limitations = stringArrayField(run, "limitations") ?? [];

  const coverageRecorded = Object.hasOwn(run, "coverage");
  const coverageValue = run["coverage"];
  const coverageRecord = asRecord(coverageValue);
  const coverage =
    coverageRecorded && coverageValue !== null && coverageRecord !== null
      ? {
          unitCount: numberField(coverageRecord, "unitCount"),
          closedReason: stringField(coverageRecord, "closedReason"),
        }
      : null;

  const modelRecord = asRecord(summary["model"]);
  const providerID = modelRecord === null ? null : stringField(modelRecord, "providerID");
  const modelId = modelRecord === null ? null : stringField(modelRecord, "id");
  const modelName = modelRecord === null ? null : stringField(modelRecord, "name");
  const model = providerID !== null && modelId !== null ? `${providerID}/${modelId}` : modelName;

  const repositoryRecord = asRecord(summary["repository"]);
  const repository =
    repositoryRecord === null
      ? null
      : {
          scenario: stringField(repositoryRecord, "scenario"),
          baseCommit: stringField(repositoryRecord, "baseCommit"),
          headCommit: stringField(repositoryRecord, "headCommit"),
        };

  return {
    label: stringField(run, "label"),
    securityMethod: stringField(run, "securityMethod"),
    state: stringField(run, "state"),
    durationMs: numberField(run, "durationMs"),
    modelRequests: numberField(run, "modelRequests"),
    model,
    repository,
    findingsRecorded,
    findings,
    limitationsRecorded,
    limitations,
    coverageRecorded,
    coverage,
  };
};

export const buildComparison = (
  plainValue: unknown,
  summaryValue: unknown,
  requestedRun?: RunLabel,
): Comparison => {
  const plain = normalizePlainReview(plainValue);
  const vibesec = normalizeRunSummary(summaryValue, requestedRun);
  const findingCount = vibesec.findingsRecorded ? vibesec.findings.length : null;
  const reproducedCount = vibesec.findingsRecorded
    ? vibesec.findings.filter((finding) => isReproducedState(finding.evidenceState)).length
    : null;
  return {
    plain,
    vibesec,
    claimCount: plain.claimCount,
    findingCount,
    reproducedCount,
  };
};

const modelText = (model: string | null): string => (model === null ? "not recorded" : code(model));

const plainResultText = (plain: PlainReviewView): string => {
  if (!plain.outputRecorded) return "not recorded";
  const count = plain.claimCount ?? 0;
  return count === 0
    ? "no claims in the output"
    : `${plural(count, "unverified model claim", "unverified model claims")}`;
};

const plainEvidenceText = (plain: PlainReviewView): string =>
  plain.outputRecorded ? "0 with recorded evidence" : "not recorded";

const vibesecResultText = (vibesec: VibesecView): string => {
  if (!vibesec.findingsRecorded) return "not recorded";
  return vibesec.findings.length === 0 ? "no findings" : plural(vibesec.findings.length, "finding");
};

const vibesecEvidenceText = (vibesec: VibesecView): string => {
  if (!vibesec.findingsRecorded) return "not recorded";
  const reproduced = vibesec.findings.filter((finding) =>
    isReproducedState(finding.evidenceState),
  ).length;
  return `${reproduced} reproduced by an executed check`;
};

const limitationsText = (vibesec: VibesecView): string => {
  if (!vibesec.limitationsRecorded) return "not recorded";
  return vibesec.limitations.length === 0
    ? "none stated"
    : `${plural(vibesec.limitations.length, "limitation")} stated`;
};

const coverageText = (vibesec: VibesecView): string => {
  if (!vibesec.coverageRecorded) return "not recorded";
  if (vibesec.coverage === null) return "no security coverage recorded";
  if (vibesec.coverage.unitCount === 0)
    return "No security coverage units recorded; coverage was not established.";
  const units =
    vibesec.coverage.unitCount === null
      ? "units not recorded"
      : plural(vibesec.coverage.unitCount, "unit");
  const closed =
    vibesec.coverage.closedReason === null
      ? "closed reason not recorded"
      : `closed: ${vibesec.coverage.closedReason}`;
  return `${units}, ${closed}`;
};

const runStateText = (vibesec: VibesecView): string => {
  const parts: Array<string> = [];
  if (vibesec.label !== null) parts.push(vibesec.label);
  if (vibesec.securityMethod !== null && vibesec.securityMethod !== vibesec.label)
    parts.push(`security method ${vibesec.securityMethod}`);
  if (vibesec.state !== null) parts.push(`state ${vibesec.state}`);
  return parts.length === 0 ? "not recorded" : parts.join(" · ");
};

const observationText = (finding: VibesecFindingView): string => {
  if (finding.observationIds === null) return "not recorded";
  if (finding.observationIds.length === 0) return "none recorded";
  return finding.observationIds.map((observationId) => code(observationId)).join(", ");
};

const protectionText = (finding: VibesecFindingView): string => {
  if (finding.protection === null) return "not recorded";
  const parts: Array<string> = [];
  parts.push(
    finding.protection.kind === null
      ? "kind not recorded"
      : `kind ${code(finding.protection.kind)}`,
  );
  parts.push(
    finding.protection.interventionCount === null
      ? "interventions not recorded"
      : plural(finding.protection.interventionCount, "intervention"),
  );
  parts.push(
    finding.protection.limitations === null
      ? "limitations not recorded"
      : finding.protection.limitations.length === 0
        ? "no protection limitations stated"
        : `limitations: ${finding.protection.limitations.join("; ")}`,
  );
  return parts.join("; ");
};

interface Row {
  readonly label: string;
  readonly plain: string;
  readonly vibesec: string;
}

const comparisonRows = (comparison: Comparison): ReadonlyArray<Row> => [
  {
    label: "Model",
    plain: modelText(comparison.plain.model),
    vibesec: modelText(comparison.vibesec.model),
  },
  {
    label: "Duration",
    plain: formatDuration(comparison.plain.durationMs),
    vibesec: formatDuration(comparison.vibesec.durationMs),
  },
  {
    label: "Result",
    plain: plainResultText(comparison.plain),
    vibesec: vibesecResultText(comparison.vibesec),
  },
  {
    label: "Evidence",
    plain: plainEvidenceText(comparison.plain),
    vibesec: vibesecEvidenceText(comparison.vibesec),
  },
  {
    label: "Limitations",
    plain: "not recorded",
    vibesec: limitationsText(comparison.vibesec),
  },
  {
    label: "Coverage",
    plain: "not recorded",
    vibesec: coverageText(comparison.vibesec),
  },
];

const whatThisShows = (comparison: Comparison): ReadonlyArray<string> => {
  const plain = comparison.plain;
  const vibesec = comparison.vibesec;
  const plainModel = plain.model === null ? "" : ` (${code(plain.model)})`;
  const plainLine = plain.outputRecorded
    ? `Plain review${plainModel}: ${plainResultText(plain)}, ${plainEvidenceText(plain)}. No check was executed, so none of these claims is verified.`
    : `Plain review${plainModel}: output not recorded.`;
  const vibesecModel = vibesec.model === null ? "" : ` (${code(vibesec.model)})`;
  const vibesecLine = vibesec.findingsRecorded
    ? `Vibe-sec${vibesecModel}: ${vibesecResultText(vibesec)}; ${vibesecEvidenceText(vibesec)}; ${limitationsText(vibesec)}; coverage ${coverageText(vibesec)}.`
    : `Vibe-sec${vibesecModel}: findings not recorded.`;
  return [plainLine, vibesecLine];
};

const tableCell = (value: string): string => value.replaceAll("|", "\\|").replaceAll("\n", " ");

const markdownFence = (text: string): string => {
  const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  return "`".repeat(Math.max(3, longest + 1));
};

const markdownFinding = (finding: VibesecFindingView, index: number): ReadonlyArray<string> => {
  const heading =
    finding.findingId === null
      ? `### Finding ${index + 1}`
      : `### Finding ${index + 1} — ${code(finding.findingId)}`;
  return [
    heading,
    "",
    `- **Claim:** ${finding.claim ?? "not recorded"}`,
    `- **Evidence:** ${finding.evidenceState === null ? "not recorded" : `**${finding.evidenceState}** — ${evidenceDescription(finding.evidenceState)}`}`,
    `- **Observations:** ${observationText(finding)}`,
    `- **Protection:** ${protectionText(finding)}`,
    "",
  ];
};

const markdownRepository = (repository: RepositoryView | null): string => {
  if (repository === null) return "Repository: not recorded";
  const parts = [
    repository.scenario === null
      ? "scenario not recorded"
      : `scenario ${code(repository.scenario)}`,
    repository.baseCommit === null ? "base not recorded" : `base ${code(repository.baseCommit)}`,
    repository.headCommit === null ? "head not recorded" : `head ${code(repository.headCommit)}`,
  ];
  return `Repository: ${parts.join(" · ")}`;
};

const markdownLimitations = (vibesec: VibesecView): ReadonlyArray<string> => {
  if (!vibesec.limitationsRecorded) return ["Not recorded in this run summary.", ""];
  if (vibesec.limitations.length === 0) return ["None stated.", ""];
  return [...vibesec.limitations.map((limitation) => `- ${limitation}`), ""];
};

const markdownCoverage = (vibesec: VibesecView): ReadonlyArray<string> => {
  if (!vibesec.coverageRecorded) return ["Not recorded in this run summary."];
  if (vibesec.coverage === null) return ["No security coverage recorded for this run."];
  if (vibesec.coverage.unitCount === 0)
    return ["No security coverage units recorded; coverage was not established."];
  const units =
    vibesec.coverage.unitCount === null
      ? "Units not recorded"
      : `Units: ${vibesec.coverage.unitCount}`;
  const closed =
    vibesec.coverage.closedReason === null
      ? "closed reason not recorded"
      : `closed reason: ${vibesec.coverage.closedReason}`;
  return [`${units}; ${closed}.`];
};

export const renderComparisonMarkdown = (comparison: Comparison): string => {
  const plain = comparison.plain;
  const vibesec = comparison.vibesec;
  const lines: Array<string> = [
    "# Plain model review vs Vibe-sec",
    "",
    "| | Plain model review | Vibe-sec review |",
    "| --- | --- | --- |",
    ...comparisonRows(comparison).map(
      (row) => `| ${row.label} | ${tableCell(row.plain)} | ${tableCell(row.vibesec)} |`,
    ),
    "",
    "## What this shows",
    "",
    ...whatThisShows(comparison).map((line) => `- ${line}`),
    "",
    "## Plain model review (unverified model claims)",
    "",
    "These are the model's claims verbatim. Nothing here was executed or checked.",
    "",
    `Exit: ${plain.exitCode === undefined ? "not recorded" : (plain.exitCode ?? "no exit status")} · Duration: ${formatDuration(plain.durationMs)} · Timed out: ${plain.timedOut === null ? "not recorded" : plain.timedOut ? "yes" : "no"} · Truncated: ${plain.truncated === null ? "not recorded" : plain.truncated ? "yes" : "no"}`,
    "",
  ];
  if (plain.output === null) {
    lines.push("No output recorded.", "");
  } else {
    const fence = markdownFence(plain.output);
    lines.push(fence, plain.output, fence, "");
  }
  lines.push("## Vibe-sec review", "");
  lines.push(
    `Run: ${runStateText(vibesec)} · Duration: ${formatDuration(vibesec.durationMs)} · Model requests: ${vibesec.modelRequests === null ? "not recorded" : vibesec.modelRequests}`,
  );
  lines.push(markdownRepository(vibesec.repository), "");
  if (!vibesec.findingsRecorded) {
    lines.push("Findings not recorded in this run summary.", "");
  } else if (vibesec.findings.length === 0) {
    lines.push("No findings recorded.", "");
  } else {
    for (const [index, finding] of vibesec.findings.entries())
      lines.push(...markdownFinding(finding, index));
  }
  lines.push("### Limitations", "", ...markdownLimitations(vibesec));
  lines.push("### Coverage", "", ...markdownCoverage(vibesec), "");
  return `${lines.join("\n").trimEnd()}\n`;
};

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const htmlList = (items: ReadonlyArray<string>): string =>
  items.length === 0
    ? "<p>None stated.</p>"
    : `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;

const htmlFinding = (finding: VibesecFindingView, index: number): string => {
  const heading =
    finding.findingId === null
      ? `Finding ${index + 1}`
      : `Finding ${index + 1} — ${finding.findingId}`;
  const evidence =
    finding.evidenceState === null
      ? "not recorded"
      : `${finding.evidenceState} — ${evidenceDescription(finding.evidenceState)}`;
  return `<article class="finding"><h3>${escapeHtml(heading)}</h3><dl><dt>Claim</dt><dd>${escapeHtml(finding.claim ?? "not recorded")}</dd><dt>Evidence</dt><dd>${escapeHtml(evidence)}</dd><dt>Observations</dt><dd>${escapeHtml(observationText(finding))}</dd><dt>Protection</dt><dd>${escapeHtml(protectionText(finding))}</dd></dl></article>`;
};

const htmlRepository = (repository: RepositoryView | null): string => {
  if (repository === null) return "Repository: not recorded";
  const parts = [
    repository.scenario === null ? "scenario not recorded" : `scenario ${repository.scenario}`,
    repository.baseCommit === null ? "base not recorded" : `base ${repository.baseCommit}`,
    repository.headCommit === null ? "head not recorded" : `head ${repository.headCommit}`,
  ];
  return `Repository: ${parts.join(" · ")}`;
};

export const renderComparisonHtml = (comparison: Comparison): string => {
  const plain = comparison.plain;
  const vibesec = comparison.vibesec;
  const plainDetails = [
    `Exit: ${plain.exitCode === undefined ? "not recorded" : (plain.exitCode ?? "no exit status")}`,
    `Duration: ${formatDuration(plain.durationMs)}`,
    `Timed out: ${plain.timedOut === null ? "not recorded" : plain.timedOut ? "yes" : "no"}`,
    `Truncated: ${plain.truncated === null ? "not recorded" : plain.truncated ? "yes" : "no"}`,
  ].join(" · ");
  const plainBody =
    plain.output === null ? "<p>No output recorded.</p>" : `<pre>${escapeHtml(plain.output)}</pre>`;
  const findingsBody = !vibesec.findingsRecorded
    ? "<p>Findings not recorded in this run summary.</p>"
    : vibesec.findings.length === 0
      ? "<p>No findings recorded.</p>"
      : vibesec.findings.map((finding, index) => htmlFinding(finding, index)).join("");
  const limitationsBody = !vibesec.limitationsRecorded
    ? "<p>Not recorded in this run summary.</p>"
    : htmlList(vibesec.limitations);
  const coverageBody = !vibesec.coverageRecorded
    ? "<p>Not recorded in this run summary.</p>"
    : vibesec.coverage === null
      ? "<p>No security coverage recorded for this run.</p>"
      : `<p>${escapeHtml(coverageText(vibesec))}.</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Plain model review vs Vibe-sec</title>
<style>
:root { color-scheme: light dark; --border: #d0d7de; --muted: #57606a; --plain: #9a3412; --secure: #166534; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
main { max-width: 1200px; margin: 0 auto; padding: 24px; }
h1 { font-size: 1.6rem; margin: 0 0 20px; }
h2 { font-size: 1.2rem; margin: 0 0 8px; }
h3 { font-size: 1rem; margin: 16px 0 8px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.panel { border: 1px solid var(--border); border-radius: 8px; padding: 16px; min-width: 0; }
.panel.plain h2 { color: var(--plain); }
.panel.secure h2 { color: var(--secure); }
.note, .muted { color: var(--muted); }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 12px 0; }
dt { color: var(--muted); }
dd { margin: 0; }
dd .plain, dd .secure { display: none; }
dd .plain { color: var(--plain); }
dd .secure { color: var(--secure); }
.panel.plain dd .plain, .panel.secure dd .secure { display: inline; }
pre { overflow: auto; padding: 12px; border: 1px solid var(--border); border-radius: 6px; white-space: pre-wrap; word-break: break-word; }
.finding { border-top: 1px solid var(--border); }
ul { padding-left: 20px; }
@media (max-width: 800px) { .grid { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<main>
<h1>Plain model review vs Vibe-sec</h1>
<section>
<h2>What this shows</h2>
<ul>${whatThisShows(comparison)
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join("")}</ul>
</section>
<div class="grid">
<section class="panel plain">
<h2>Plain model review</h2>
<p class="note">Unverified model claims. Nothing here was executed or checked.</p>
<dl><dt>Model</dt><dd><span class="plain">${escapeHtml(modelText(plain.model))}</span></dd><dt>Duration</dt><dd><span class="plain">${escapeHtml(formatDuration(plain.durationMs))}</span></dd><dt>Result</dt><dd><span class="plain">${escapeHtml(plainResultText(plain))}</span></dd><dt>Evidence</dt><dd><span class="plain">${escapeHtml(plainEvidenceText(plain))}</span></dd></dl>
<p class="muted">${escapeHtml(plainDetails)}</p>
${plainBody}
</section>
<section class="panel secure">
<h2>Vibe-sec review</h2>
<dl><dt>Model</dt><dd><span class="secure">${escapeHtml(modelText(vibesec.model))}</span></dd><dt>Run</dt><dd><span class="secure">${escapeHtml(runStateText(vibesec))}</span></dd><dt>Duration</dt><dd><span class="secure">${escapeHtml(formatDuration(vibesec.durationMs))}</span></dd><dt>Result</dt><dd><span class="secure">${escapeHtml(vibesecResultText(vibesec))}</span></dd><dt>Evidence</dt><dd><span class="secure">${escapeHtml(vibesecEvidenceText(vibesec))}</span></dd><dt>Limitations</dt><dd><span class="secure">${escapeHtml(limitationsText(vibesec))}</span></dd><dt>Coverage</dt><dd><span class="secure">${escapeHtml(coverageText(vibesec))}</span></dd></dl>
<p class="muted">${escapeHtml(htmlRepository(vibesec.repository))}</p>
${findingsBody}
<h3>Limitations</h3>
${limitationsBody}
<h3>Coverage</h3>
${coverageBody}
</section>
</div>
</main>
</body>
</html>
`;
};

const writeFile = (file: string, content: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.resolve(file)), { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(file, content, { mode: 0o600 });
};

const main = (): void => {
  const { values } = NodeUtil.parseArgs({
    options: {
      plain: { type: "string" },
      vibesec: { type: "string" },
      run: { type: "string" },
      out: { type: "string" },
      html: { type: "string" },
    },
  });
  if (!values.plain || !values.vibesec || !values.out)
    throw new Error("Use --plain <plain.json> --vibesec <run-summary.json> --out <file.md>.");
  const requestedRun =
    values.run === undefined ? undefined : RUN_LABELS.find((label) => label === values.run);
  if (values.run !== undefined && requestedRun === undefined)
    throw new Error(`--run must be one of ${RUN_LABELS.join(", ")}.`);
  const comparison = buildComparison(
    readJson(values.plain),
    readJson(values.vibesec),
    requestedRun,
  );
  writeFile(values.out, renderComparisonMarkdown(comparison));
  if (values.html !== undefined) writeFile(values.html, renderComparisonHtml(comparison));
  console.log(
    `comparison: ${plainResultText(comparison.plain)} vs ${vibesecResultText(comparison.vibesec)}` +
      ` (${vibesecEvidenceText(comparison.vibesec)}) -> ${values.out}`,
  );
};

if (process.argv[1] !== undefined && NodePath.resolve(process.argv[1]) === import.meta.filename) {
  try {
    main();
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
  }
}
