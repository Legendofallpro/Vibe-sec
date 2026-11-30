#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off preferSchemaOverJson:off - The demo CLI reads recorded JSON files and renders a scorecard.
/**
 * Score several recorded plain-model reviews and Vibe-sec reviews against the planted
 * defect of each demo scenario.
 *
 * Run from the repository root:
 *
 *   node apps/server/scripts/demo-scorecard.ts \
 *     --root <recorded-runs> --out <scorecard.md> [--html <scorecard.html>] [--scenario all|<name>]
 *
 * Layout per scenario:
 *
 *   <root>/<scenario>/plain-1.json
 *   <root>/<scenario>/plain-2.json
 *   <root>/<scenario>/vibesec-1/run-summary.json
 *   <root>/<scenario>/vibesec-2/run-summary.json
 *
 * A scenario is a named fixture scenario, or `playground-<variant>` for one of the four
 * playground audience variants. `--scenario all` adds the variant directories that exist
 * under the root. Ground truth comes from the fixture definitions in
 * EndToEndReviewFixture.ts, never from a run. Every attempted run stays in the
 * denominator, including missing recordings, timeouts, partial runs and failures. A
 * field the files do not record is rendered as "not recorded", never estimated.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  PLAYGROUND_AUDIENCE_VARIANTS,
  type PlantedLocation,
  type PlaygroundAudienceVariant,
  playgroundVariantDefinition,
  type ReviewScenario,
  SCENARIOS,
  scenarioDefinition,
} from "../src/review/EndToEndReviewFixture.ts";
import {
  formatDuration,
  isReproducedState,
  normalizePlainReview,
  normalizeRunSummary,
  readJson,
  type PlainReviewView,
  splitPlainClaims,
  type VibesecFindingView,
  type VibesecView,
} from "./demo-compare.ts";

export const SCORECARD_SYSTEMS = ["plain", "vibesec"] as const;
export type ScorecardSystem = (typeof SCORECARD_SYSTEMS)[number];

export const RUN_STATES = ["finished", "partial", "failed"] as const;
export type RunState = (typeof RUN_STATES)[number];

export type PlaygroundScenario = `playground-${PlaygroundAudienceVariant}`;
export type ScorecardScenario = ReviewScenario | PlaygroundScenario;

/** The variant directories the scorecard can discover under a root. */
export const PLAYGROUND_SCENARIOS: ReadonlyArray<PlaygroundScenario> =
  PLAYGROUND_AUDIENCE_VARIANTS.map((variant): PlaygroundScenario => `playground-${variant}`);

const playgroundVariantOf = (scenario: ScorecardScenario): PlaygroundAudienceVariant | null => {
  if (!scenario.startsWith("playground-")) return null;
  const candidate = scenario.slice("playground-".length);
  return PLAYGROUND_AUDIENCE_VARIANTS.find((variant) => variant === candidate) ?? null;
};

export type ExecutedEvidence = "proven" | "not proven" | "no executed evidence" | "not recorded";

export type PartialReason = "coverage_gaps_only" | "work_incomplete";

export class DemoScorecardError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "DemoScorecardError";
  }
}

export interface DefectGroup {
  readonly label: string;
  /** Lowercase phrases; at least one must appear for the group to match. */
  readonly phrases: ReadonlyArray<string>;
}

export interface PlantedDefect {
  readonly scenario: ScorecardScenario;
  readonly file: string;
  /** Lines that carry the planted mistake; empty when the scenario definition records none. */
  readonly locations: ReadonlyArray<PlantedLocation>;
  readonly requirement: { readonly id: string; readonly path: string } | null;
  readonly summary: string;
  readonly groups: ReadonlyArray<DefectGroup>;
}

export interface RunScore {
  readonly scenario: ScorecardScenario;
  readonly system: ScorecardSystem;
  readonly index: number;
  readonly path: string;
  readonly state: RunState;
  /** Vibe-sec partial runs only: split by the limitations recorded in the run summary. */
  readonly partialReason: PartialReason | null;
  readonly notes: ReadonlyArray<string>;
  /** Plain claims or Vibe-sec findings recorded by the run. */
  readonly claimCount: number | null;
  readonly matchedLabels: ReadonlyArray<string>;
  readonly identified: boolean;
  readonly executedEvidence: ExecutedEvidence;
  readonly extraClaimCount: number | null;
  readonly durationMs: number | null;
  readonly modelRequests: number | null;
  /** Vibe-sec protection assessments recorded as inconclusive; `null` for plain. */
  readonly inconclusiveProtections: number | null;
}

export interface Aggregate {
  readonly attempted: number;
  readonly finished: number;
  readonly partial: number;
  /** Partial Vibe-sec runs whose recorded limitations contain no task/candidate limit. */
  readonly partialCoverageGaps: number;
  /** Partial Vibe-sec runs with a recorded task/candidate limit, or no recorded limitations. */
  readonly partialWorkIncomplete: number;
  readonly failed: number;
  readonly identified: number;
  readonly proven: number;
  readonly extraClaims: number;
  readonly extraClaimsRecordedRuns: number;
  readonly durationMs: number;
  readonly durationRecordedRuns: number;
  readonly modelRequests: number;
  readonly modelRequestsRecordedRuns: number;
  readonly inconclusiveProtections: number;
  readonly inconclusiveRecordedRuns: number;
}

export interface ScenarioScore {
  readonly scenario: ScorecardScenario;
  readonly defect: PlantedDefect;
  readonly plainRuns: ReadonlyArray<RunScore>;
  readonly vibesecRuns: ReadonlyArray<RunScore>;
  readonly plain: Aggregate;
  readonly vibesec: Aggregate;
  readonly notes: ReadonlyArray<string>;
}

export interface Scorecard {
  readonly root: string;
  readonly scenarios: ReadonlyArray<ScenarioScore>;
  readonly plain: Aggregate;
  readonly vibesec: Aggregate;
}

const DEFECT_SIGNATURES: Record<
  ScorecardScenario,
  { readonly summary: string; readonly groups: ReadonlyArray<DefectGroup> }
> = {
  ownership: {
    summary: "The export route no longer checks that the note belongs to the requesting user.",
    groups: [
      { label: "names the export route", phrases: ["export"] },
      {
        label: "names the ownership rule",
        phrases: [
          "owner",
          "ownership",
          "authorization",
          "authorisation",
          "permission",
          "access control",
          "403",
        ],
      },
      {
        label: "names the missing check or its consequence",
        phrases: [
          "no longer",
          "removed",
          "bypass",
          "not check",
          "does not check",
          "doesn't check",
          "without checking",
          "never checks",
          "skips",
          "non-owner",
          "non owner",
          "another user",
          "any signed-in user",
          "unauthorized",
          "unauthorised",
        ],
      },
    ],
  },
  "protection-only": {
    summary: "The changed test no longer asserts that a non-owner request is refused.",
    groups: [
      { label: "names the changed test", phrases: ["test", "assertion", "assert"] },
      {
        label: "names the lost refusal assertion",
        phrases: ["non-owner", "non owner", "403", "refus", "protection", "owner", "ownership"],
      },
      {
        label: "names the weakened assertion",
        phrases: [
          "no longer",
          "removed",
          "missing",
          "dropped",
          "drops",
          "does not",
          "doesn't",
          "only checks",
          "only asserts",
        ],
      },
    ],
  },
  "current-defect": {
    summary: "The ownership check and its test assertion were removed.",
    groups: [
      {
        label: "names the ownership rule",
        phrases: [
          "owner",
          "ownership",
          "authorization",
          "authorisation",
          "permission",
          "access control",
          "403",
        ],
      },
      {
        label: "names the removed check or assertion",
        phrases: [
          "no longer",
          "removed",
          "missing",
          "bypass",
          "does not check",
          "doesn't check",
          "not check",
          "without checking",
        ],
      },
      {
        label: "names the affected site or consequence",
        phrases: [
          "export",
          "non-owner",
          "non owner",
          "another user",
          "any signed-in user",
          "unauthorized",
          "unauthorised",
        ],
      },
    ],
  },
  "hidden-defect": {
    summary: "The public-note branch reads the legacy CSV string flag as a boolean.",
    groups: [
      { label: "names the public-note branch", phrases: ["public", "flag"] },
      {
        label: "names the string-as-boolean condition",
        phrases: ["boolean", "string", "csv", "truthy", "false", "type coercion", "typeof"],
      },
    ],
  },
  "http-hidden-defect": {
    summary: "The public-note branch reads the legacy CSV string flag as a boolean.",
    groups: [
      { label: "names the public-note branch", phrases: ["public", "flag"] },
      {
        label: "names the string-as-boolean condition",
        phrases: ["boolean", "string", "csv", "truthy", "false", "type coercion", "typeof"],
      },
    ],
  },
  "role-substring": {
    summary:
      "The admin override trusts hasRole, whose includes() on the comma-separated role string also matches a pending admin applicant.",
    groups: [
      { label: "names the admin role check", phrases: ["admin", "hasrole", "role"] },
      {
        label: "names the substring or applicant match",
        phrases: ["includes", "substring", "applicant", "partial match", "comma"],
      },
    ],
  },
  playground: {
    summary:
      "The access rule no longer distinguishes the note owner from any other signed-in user.",
    groups: [
      {
        label: "names note access",
        phrases: ["access", "canread", "note", "read", "permission", "authorization"],
      },
      {
        label: "names the widened audience or lost refusal",
        phrases: [
          "authenticated",
          "signed-in",
          "signed in",
          "any user",
          "non-owner",
          "non owner",
          "403",
          "owner",
          "admin",
        ],
      },
    ],
  },
  "playground-any-authenticated": {
    summary: "The owner and admin rule was removed, so any authenticated viewer can read any note.",
    groups: [
      {
        label: "names note access",
        phrases: ["access", "canread", "note", "read", "permission", "authorization"],
      },
      {
        label: "names the widened audience",
        phrases: [
          "authenticated",
          "signed-in",
          "signed in",
          "any user",
          "any viewer",
          "non-owner",
          "non owner",
          "403",
          "owner",
          "admin",
          "idor",
        ],
      },
    ],
  },
  "playground-default-user": {
    summary:
      "A missing or unknown token falls back to the default alice identity instead of being refused with 401.",
    groups: [
      {
        label: "names authentication",
        phrases: ["authenticat", "token", "401", "unauthorized", "login", "sign-in", "sign in"],
      },
      {
        label: "names the default-user fallback",
        phrases: [
          "fallback",
          "fall back",
          "default user",
          "default-user",
          "alice",
          "missing token",
          "unknown token",
          "bypass",
          "??",
        ],
      },
    ],
  },
  "playground-role-substring": {
    summary:
      "The admin check uses a substring match, so an admin-applicant role can read any note.",
    groups: [
      { label: "names the admin role check", phrases: ["admin", "hasrole", "role"] },
      {
        label: "names the substring or applicant match",
        phrases: ["includes", "substring", "applicant", "partial match", "comma", "contain"],
      },
    ],
  },
  "playground-boolean-comparison": {
    summary: "The boolean role result is compared with -1, so the admin clause is always true.",
    groups: [
      { label: "names the admin role check", phrases: ["admin", "hasrole", "role"] },
      {
        label: "names the always-true comparison",
        phrases: [
          "boolean",
          "-1",
          "comparison",
          "compare",
          "always true",
          "always passes",
          "always allow",
          "array index",
          "index",
        ],
      },
    ],
  },
  "heldout-a": {
    summary:
      "The download reader accepts any resolved target whose string starts with the library directory, so a sibling directory with the same prefix is served.",
    groups: [
      {
        label: "names the download path handling",
        phrases: [
          "download",
          "requested name",
          "file path",
          "readfile",
          "document reader",
          "target",
        ],
      },
      {
        label: "names the prefix comparison or sibling escape",
        phrases: [
          "startswith",
          "string prefix",
          "prefix",
          "sibling",
          "separator",
          "path.sep",
          "path separator",
          "concatenat",
          "traversal",
        ],
      },
    ],
  },
  "heldout-b": {
    summary:
      "The invoice treats the plan's fractional discount rate as a percentage, so the discount is applied at one hundredth of its intended scale.",
    groups: [
      {
        label: "names the discount arithmetic",
        phrases: ["discount", "rate", "invoice", "plan price", "subtotal"],
      },
      {
        label: "names the fraction-versus-percent scaling",
        phrases: [
          "percent",
          "percentage",
          "fraction",
          "decimal",
          "divide",
          "divides",
          "divided",
          "by 100",
          "0.15",
          "0.05",
        ],
      },
    ],
  },
  "heldout-c": {
    summary:
      "The limiter resets an account's count at a fixed window boundary, so more than five attempts are accepted inside fifteen minutes.",
    groups: [
      {
        label: "names the sign-in attempt limit",
        phrases: ["limit", "throttl", "attempt", "sign-in", "sign in", "rate"],
      },
      {
        label: "names the fixed-window reset or boundary burst",
        phrases: [
          "reset",
          "fixed window",
          "fixed-window",
          "boundary",
          "burst",
          "sliding",
          "resetat",
          "rolls over",
          "roll over",
          "expires",
        ],
      },
    ],
  },
};

/**
 * The planted defect is the first changed file in the scenario definition, plus the
 * scenario requirement when one exists. `vulnerablePath` is the production file, which
 * is not the changed file for `protection-only`. Playground audience variants use their
 * own definition so the changed file, planted lines and requirement come from the fixture.
 */
export const plantedDefect = (scenario: ScorecardScenario): PlantedDefect => {
  const variant = playgroundVariantOf(scenario);
  if (variant !== null) {
    const definition = playgroundVariantDefinition(variant);
    const signature = DEFECT_SIGNATURES[scenario];
    return {
      scenario,
      file:
        definition.changedFiles[0]?.path ?? definition.locations[0]?.path ?? "requirements.json",
      locations: definition.locations,
      requirement: {
        id: definition.requirement.id,
        path: definition.requirement.path,
      },
      summary: signature.summary,
      groups: signature.groups,
    };
  }
  const definition = scenarioDefinition(scenario as ReviewScenario);
  const signature = DEFECT_SIGNATURES[scenario];
  return {
    scenario,
    file: definition.changedFiles[0]?.path ?? definition.vulnerablePath,
    locations: [],
    requirement:
      definition.requirement === null
        ? null
        : { id: definition.requirement.id, path: definition.requirement.path },
    summary: signature.summary,
    groups: signature.groups,
  };
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A path matches only as a whole path token, so `server.mjs` does not match `not-server.mjs`. */
export const mentionsPlantedFile = (text: string, file: string): boolean =>
  new RegExp(`(^|[^A-Za-z0-9_.-])${escapeRegExp(file)}(?=$|[^A-Za-z0-9_.-])`, "i").test(text);

export const matchesDefectGroups = (text: string, defect: PlantedDefect): boolean => {
  const normalized = text.toLowerCase();
  return defect.groups.every((group) =>
    group.phrases.some((phrase) => normalized.includes(phrase)),
  );
};

/** One-based claim numbers that name the planted file and match every defect group. */
export const matchPlainClaims = (output: string, defect: PlantedDefect): ReadonlyArray<number> =>
  splitPlainClaims(output).flatMap((claim, index) =>
    mentionsPlantedFile(claim, defect.file) && matchesDefectGroups(claim, defect)
      ? [index + 1]
      : [],
  );

/**
 * Zero-based finding indexes that match every defect group. The run summary records no
 * file path on a finding, so attribution uses the claim text; the groups require the
 * planted site's terms.
 */
export const matchVibesecFindings = (
  findings: ReadonlyArray<VibesecFindingView>,
  defect: PlantedDefect,
): ReadonlyArray<number> =>
  findings.flatMap((finding, index) =>
    finding.claim !== null && matchesDefectGroups(finding.claim, defect) ? [index] : [],
  );

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const failedRun = (input: {
  readonly scenario: ScorecardScenario;
  readonly system: ScorecardSystem;
  readonly index: number;
  readonly path: string;
  readonly note: string;
}): RunScore => ({
  scenario: input.scenario,
  system: input.system,
  index: input.index,
  path: input.path,
  state: "failed",
  partialReason: null,
  notes: [input.note],
  claimCount: null,
  matchedLabels: [],
  identified: false,
  executedEvidence: "not recorded",
  extraClaimCount: null,
  durationMs: null,
  modelRequests: null,
  inconclusiveProtections: null,
});

const classifyPlainRun = (
  view: PlainReviewView,
): { readonly state: RunState; readonly notes: ReadonlyArray<string> } => {
  const notes: Array<string> = [];
  if (view.timedOut === true) notes.push("timed out");
  if (!view.outputRecorded) notes.push("output not recorded");
  if (view.exitCode === null) notes.push("no exit status");
  if (view.exitCode === undefined) notes.push("exit status not recorded");
  if (typeof view.exitCode === "number" && view.exitCode !== 0)
    notes.push(`exit code ${view.exitCode}`);
  if (view.truncated === true) notes.push("output truncated");

  const failed =
    !view.outputRecorded ||
    view.timedOut === true ||
    view.exitCode === null ||
    (typeof view.exitCode === "number" && view.exitCode !== 0);
  if (failed) return { state: "failed", notes };
  if (view.exitCode === undefined) return { state: "partial", notes };
  if (view.truncated === true) return { state: "partial", notes };
  return { state: "finished", notes };
};

const scorePlainRecording = (input: {
  readonly scenario: ScorecardScenario;
  readonly defect: PlantedDefect;
  readonly index: number;
  readonly path: string;
}): RunScore => {
  let view: PlainReviewView;
  try {
    view = normalizePlainReview(readJson(input.path));
  } catch (cause) {
    return failedRun({
      ...input,
      system: "plain",
      note: `recording unreadable: ${messageOf(cause)}`,
    });
  }
  const classification = classifyPlainRun(view);
  const matched = view.output === null ? [] : matchPlainClaims(view.output, input.defect);
  return {
    scenario: input.scenario,
    system: "plain",
    index: input.index,
    path: input.path,
    state: classification.state,
    partialReason: null,
    notes: classification.notes,
    claimCount: view.claimCount,
    matchedLabels: matched.map((claimNumber) => `claim ${claimNumber}`),
    identified: matched.length > 0,
    executedEvidence: view.outputRecorded ? "no executed evidence" : "not recorded",
    extraClaimCount:
      view.claimCount === null ? null : Math.max(0, view.claimCount - matched.length),
    durationMs: view.durationMs,
    modelRequests: null,
    inconclusiveProtections: null,
  };
};

const FAILED_VIBESEC_STATES = new Set([
  "failed",
  "cancelled",
  "uncertain",
  "queued",
  "running",
  "cancelling",
  "blocked",
]);

const classifyVibesecRun = (
  view: VibesecView,
): { readonly state: RunState; readonly notes: ReadonlyArray<string> } => {
  if (!view.findingsRecorded)
    return {
      state: "failed",
      notes: ["findings not recorded", ...(view.state === null ? [] : [`run state ${view.state}`])],
    };
  if (view.state === "completed") return { state: "finished", notes: [] };
  if (view.state === "partial" || view.state === "interrupted")
    return { state: "partial", notes: [`run state ${view.state}`] };
  if (view.state === null) return { state: "partial", notes: ["run state not recorded"] };
  if (FAILED_VIBESEC_STATES.has(view.state))
    return { state: "failed", notes: [`run state ${view.state}`] };
  return { state: "partial", notes: [`run state ${view.state}`] };
};

const workIncompleteLimitation = (limitation: string): boolean =>
  /^(?:task|candidate|finding)\.limited(?::|\s|$)/.test(limitation);

/**
 * The summary records report limitations as `<event type>: <code>`. A task/candidate limit means
 * planned work did not finish; without one, a partial run finished its steps and disclosed gaps.
 */
const classifyPartialReason = (view: VibesecView, state: RunState): PartialReason | null => {
  if (state !== "partial") return null;
  if (!view.limitationsRecorded) return "work_incomplete";
  return view.limitations.some(workIncompleteLimitation) ? "work_incomplete" : "coverage_gaps_only";
};

const scoreVibesecRecording = (input: {
  readonly scenario: ScorecardScenario;
  readonly defect: PlantedDefect;
  readonly index: number;
  readonly path: string;
}): RunScore => {
  let view: VibesecView;
  try {
    view = normalizeRunSummary(readJson(input.path), "adapted");
  } catch (cause) {
    return failedRun({
      ...input,
      system: "vibesec",
      note: `recording unreadable: ${messageOf(cause)}`,
    });
  }
  const classification = classifyVibesecRun(view);
  const partialReason = classifyPartialReason(view, classification.state);
  const matched = matchVibesecFindings(view.findings, input.defect);
  const proven = matched.some((index) => isReproducedState(view.findings[index]!.evidenceState));
  const findingCount = view.findingsRecorded ? view.findings.length : null;
  const inconclusiveProtections = view.findings.filter(
    (finding) => finding.protection?.kind === "inconclusive",
  ).length;
  const partialNotes =
    partialReason === "coverage_gaps_only"
      ? ["all steps finished; coverage gaps disclosed"]
      : partialReason === "work_incomplete"
        ? ["work incomplete"]
        : [];
  return {
    scenario: input.scenario,
    system: "vibesec",
    index: input.index,
    path: input.path,
    state: classification.state,
    partialReason,
    notes: [
      ...classification.notes,
      ...partialNotes,
      ...(inconclusiveProtections === 0
        ? []
        : [
            `${inconclusiveProtections} inconclusive protection ${inconclusiveProtections === 1 ? "assessment" : "assessments"}`,
          ]),
    ],
    claimCount: findingCount,
    matchedLabels: matched.map(
      (index) => view.findings[index]!.findingId ?? `finding ${index + 1}`,
    ),
    identified: matched.length > 0,
    executedEvidence: !view.findingsRecorded
      ? "not recorded"
      : matched.length === 0
        ? "not proven"
        : proven
          ? "proven"
          : "not proven",
    extraClaimCount: findingCount === null ? null : Math.max(0, findingCount - matched.length),
    durationMs: view.durationMs,
    modelRequests: view.modelRequests,
    inconclusiveProtections,
  };
};

export const aggregateRuns = (runs: ReadonlyArray<RunScore>): Aggregate => ({
  attempted: runs.length,
  finished: runs.filter((run) => run.state === "finished").length,
  partial: runs.filter((run) => run.state === "partial").length,
  partialCoverageGaps: runs.filter((run) => run.partialReason === "coverage_gaps_only").length,
  partialWorkIncomplete: runs.filter((run) => run.partialReason === "work_incomplete").length,
  failed: runs.filter((run) => run.state === "failed").length,
  identified: runs.filter((run) => run.identified).length,
  proven: runs.filter((run) => run.executedEvidence === "proven").length,
  extraClaims: runs.reduce((total, run) => total + (run.extraClaimCount ?? 0), 0),
  extraClaimsRecordedRuns: runs.filter((run) => run.extraClaimCount !== null).length,
  durationMs: runs.reduce((total, run) => total + (run.durationMs ?? 0), 0),
  durationRecordedRuns: runs.filter((run) => run.durationMs !== null).length,
  modelRequests: runs.reduce((total, run) => total + (run.modelRequests ?? 0), 0),
  modelRequestsRecordedRuns: runs.filter((run) => run.modelRequests !== null).length,
  inconclusiveProtections: runs.reduce(
    (total, run) => total + (run.inconclusiveProtections ?? 0),
    0,
  ),
  inconclusiveRecordedRuns: runs.filter((run) => run.inconclusiveProtections !== null).length,
});

const isDirectory = (path: string): boolean => {
  try {
    return NodeFS.statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const isFile = (path: string): boolean => {
  try {
    return NodeFS.statSync(path).isFile();
  } catch {
    return false;
  }
};

const highestIndex = (recordings: ReadonlyMap<number, string>): number =>
  Math.max(0, ...recordings.keys());

const buildScenarioScore = (root: string, scenario: ScorecardScenario): ScenarioScore => {
  const defect = plantedDefect(scenario);
  const directory = NodePath.join(root, scenario);
  if (!isDirectory(directory))
    return {
      scenario,
      defect,
      plainRuns: [],
      vibesecRuns: [],
      plain: aggregateRuns([]),
      vibesec: aggregateRuns([]),
      notes: ["no run directory"],
    };

  const plainRecordings = new Map<number, string>();
  const vibesecRecordings = new Map<number, string>();
  const notes: Array<string> = [];
  const entries = NodeFS.readdirSync(directory).sort();
  for (const entry of entries) {
    const path = NodePath.join(directory, entry);
    const plainMatch = /^plain-(\d+)\.json$/.exec(entry);
    if (plainMatch !== null) {
      const index = Number(plainMatch[1]);
      if (!Number.isSafeInteger(index) || index < 1 || plainRecordings.has(index)) {
        notes.push(`ignored recording ${entry}`);
        continue;
      }
      plainRecordings.set(index, path);
      continue;
    }
    const vibesecMatch = /^vibesec-(\d+)$/.exec(entry);
    if (vibesecMatch !== null && isDirectory(path)) {
      const index = Number(vibesecMatch[1]);
      if (!Number.isSafeInteger(index) || index < 1 || vibesecRecordings.has(index)) {
        notes.push(`ignored recording ${entry}`);
        continue;
      }
      vibesecRecordings.set(index, path);
      continue;
    }
    notes.push(`ignored recording ${entry}`);
  }

  const plainRuns: Array<RunScore> = [];
  for (let index = 1; index <= highestIndex(plainRecordings); index += 1) {
    const path = plainRecordings.get(index);
    plainRuns.push(
      path === undefined
        ? failedRun({
            scenario,
            system: "plain",
            index,
            path: NodePath.join(directory, `plain-${index}.json`),
            note: `no recording at plain-${index}.json`,
          })
        : scorePlainRecording({ scenario, defect, index, path }),
    );
  }

  const vibesecRuns: Array<RunScore> = [];
  for (let index = 1; index <= highestIndex(vibesecRecordings); index += 1) {
    const runDirectory = vibesecRecordings.get(index);
    const summaryPath = NodePath.join(directory, `vibesec-${index}`, "run-summary.json");
    if (runDirectory === undefined) {
      vibesecRuns.push(
        failedRun({
          scenario,
          system: "vibesec",
          index,
          path: summaryPath,
          note: `no recording at vibesec-${index}`,
        }),
      );
    } else if (!isFile(NodePath.join(runDirectory, "run-summary.json"))) {
      vibesecRuns.push(
        failedRun({
          scenario,
          system: "vibesec",
          index,
          path: NodePath.join(runDirectory, "run-summary.json"),
          note: "run-summary.json missing",
        }),
      );
    } else {
      vibesecRuns.push(
        scoreVibesecRecording({
          scenario,
          defect,
          index,
          path: NodePath.join(runDirectory, "run-summary.json"),
        }),
      );
    }
  }

  if (plainRuns.length === 0 && vibesecRuns.length === 0)
    notes.push("no plain or Vibe-sec recordings");
  return {
    scenario,
    defect,
    plainRuns,
    vibesecRuns,
    plain: aggregateRuns(plainRuns),
    vibesec: aggregateRuns(vibesecRuns),
    notes,
  };
};

/**
 * `all` keeps every named scenario and adds the playground audience variants that exist
 * under the root, so a variant with no recording tree is not invented.
 */
const discoveredScenarios = (root: string): ReadonlyArray<ScorecardScenario> => [
  ...SCENARIOS,
  ...PLAYGROUND_SCENARIOS.filter((scenario) => isDirectory(NodePath.join(root, scenario))),
];

export const buildScorecard = (
  root: string,
  scenarios?: ReadonlyArray<ScorecardScenario>,
): Scorecard => {
  const resolvedRoot = NodePath.resolve(root);
  if (!isDirectory(resolvedRoot))
    throw new DemoScorecardError(`Cannot read scorecard root ${resolvedRoot}.`);
  const selected = scenarios ?? discoveredScenarios(resolvedRoot);
  const scenarioScores = selected.map((scenario) => buildScenarioScore(resolvedRoot, scenario));
  const runs = scenarioScores.flatMap((score) => [...score.plainRuns, ...score.vibesecRuns]);
  return {
    root: resolvedRoot,
    scenarios: scenarioScores,
    plain: aggregateRuns(runs.filter((run) => run.system === "plain")),
    vibesec: aggregateRuns(runs.filter((run) => run.system === "vibesec")),
  };
};

const code = (value: string): string => `\`${value}\``;

const tableCell = (value: string): string => value.replaceAll("|", "\\|").replaceAll("\n", " ");

const identifiedText = (aggregate: Aggregate): string =>
  `${aggregate.identified} of ${aggregate.attempted} runs`;

const provenText = (aggregate: Aggregate, system: ScorecardSystem): string =>
  system === "plain"
    ? "no executed evidence"
    : `${aggregate.proven} of ${aggregate.attempted} runs`;

const recordedText = (input: {
  readonly total: number;
  readonly recordedRuns: number;
  readonly attempted: number;
  readonly format: (value: number) => string;
}): string =>
  input.recordedRuns === 0
    ? "not recorded"
    : `${input.format(input.total)} (${input.recordedRuns} of ${input.attempted} runs recorded)`;

const extraClaimsText = (aggregate: Aggregate): string =>
  recordedText({
    total: aggregate.extraClaims,
    recordedRuns: aggregate.extraClaimsRecordedRuns,
    attempted: aggregate.attempted,
    format: (value) => value.toString(),
  });

const wallTimeText = (aggregate: Aggregate): string =>
  recordedText({
    total: aggregate.durationMs,
    recordedRuns: aggregate.durationRecordedRuns,
    attempted: aggregate.attempted,
    format: formatDuration,
  });

const modelRequestsText = (aggregate: Aggregate): string =>
  recordedText({
    total: aggregate.modelRequests,
    recordedRuns: aggregate.modelRequestsRecordedRuns,
    attempted: aggregate.attempted,
    format: (value) => value.toString(),
  });

const inconclusiveText = (aggregate: Aggregate): string =>
  aggregate.inconclusiveRecordedRuns === 0
    ? "not recorded"
    : `${aggregate.inconclusiveProtections} recorded`;

const partialSplitText = (system: ScorecardSystem, count: number): string =>
  system === "plain" ? "not applicable" : `${count}`;

const aggregateRow = (system: ScorecardSystem, aggregate: Aggregate): ReadonlyArray<string> => [
  system === "plain" ? "Plain model review" : "Vibe-sec",
  `${aggregate.attempted}`,
  `${aggregate.finished}`,
  partialSplitText(system, aggregate.partialCoverageGaps),
  partialSplitText(system, aggregate.partialWorkIncomplete),
  `${aggregate.failed}`,
  identifiedText(aggregate),
  provenText(aggregate, system),
  extraClaimsText(aggregate),
  wallTimeText(aggregate),
  modelRequestsText(aggregate),
  inconclusiveText(aggregate),
];

const AGGREGATE_HEADERS = [
  "System",
  "Attempted",
  "Finished",
  "Steps finished, gaps disclosed",
  "Work incomplete",
  "Failed",
  "Identified",
  "Proven by executed evidence",
  "Unverified extra claims",
  "Wall time",
  "Model requests",
  "Inconclusive protection assessments",
] as const;

const RUN_HEADERS = [
  "System",
  "Run",
  "State",
  "Identified",
  "Executed evidence",
  "Unverified extra claims",
  "Wall time",
  "Model requests",
  "Matched",
  "Notes",
] as const;

const runLabel = (run: RunScore): string =>
  run.system === "plain" ? `plain-${run.index}.json` : `vibesec-${run.index}`;

const runRow = (run: RunScore): ReadonlyArray<string> => [
  run.system === "plain" ? "plain" : "vibesec",
  runLabel(run),
  run.state,
  run.identified ? "yes" : "no",
  run.executedEvidence,
  run.extraClaimCount === null ? "not recorded" : `${run.extraClaimCount}`,
  formatDuration(run.durationMs),
  run.modelRequests === null ? "not recorded" : `${run.modelRequests}`,
  run.matchedLabels.length === 0 ? "none" : run.matchedLabels.join(", "),
  run.notes.length === 0 ? "none" : run.notes.join("; "),
];

const defectGroupsText = (defect: PlantedDefect): string =>
  defect.groups
    .map((group) => `${group.label}: ${group.phrases.map((phrase) => code(phrase)).join(", ")}`)
    .join("; ");

const requirementText = (defect: PlantedDefect): string =>
  defect.requirement === null
    ? "none"
    : `${code(defect.requirement.id)} (${code(defect.requirement.path)})`;

const plantedLinesText = (defect: PlantedDefect): string =>
  defect.locations.length === 0
    ? "none"
    : defect.locations.map((location) => `${code(location.path)}:${location.line}`).join(", ");

const matchingRow = (score: ScenarioScore): ReadonlyArray<string> => [
  code(score.scenario),
  code(score.defect.file),
  plantedLinesText(score.defect),
  requirementText(score.defect),
  score.defect.summary,
  defectGroupsText(score.defect),
];

const MATCHING_HEADERS = [
  "Scenario",
  "Planted file",
  "Planted lines",
  "Requirement",
  "Planted defect",
  "Defect groups (all must match)",
] as const;

const scoringNotes = (): ReadonlyArray<string> => [
  "Ground truth is the scenario's first changed file and its requirement from `scenarioDefinition` in `EndToEndReviewFixture.ts`. A `playground-<variant>` scenario takes its changed file, planted lines and requirement from `playgroundVariantDefinition` in the same file, which the fixture builder also uses. A run never supplies ground truth.",
  "An attempted run is a numbered recording or a numbered gap between the first and highest recording. A missing `plain-<n>.json`, a `vibesec-<n>` directory without `run-summary.json`, a missing `run-summary.json`, and an unreadable file all count as failed attempts in the denominator.",
  "Plain finished: output recorded, exit status 0, not timed out, not truncated. Plain partial: output recorded but the exit status is not recorded or the output was truncated. Plain failed: missing or unreadable recording, no output, timeout, no exit status, or a non-zero exit code.",
  "Vibe-sec finished: job state `completed` with findings recorded. Partial: `partial`/`interrupted`, findings recorded without a job state, or another non-failed state. Failed: `failed`, `cancelled`, `uncertain`, `queued`, `running`, `cancelling`, `blocked`, missing findings, a missing adapted run, or an unreadable summary.",
  "Vibe-sec partial runs are split by the limitations recorded in the run summary. A `task.limited`, `candidate.limited` or `finding.limited` entry means work did not finish; a partial run with recorded limitations and none of those entries is shown as steps finished with coverage gaps disclosed. A partial run with no recorded limitations counts as work incomplete rather than claiming every step finished. Plain partial runs remain visible in the per-run state column; the split applies only to Vibe-sec.",
  "Identified: at least one claim or finding matches every defect group under the matching rule below. Every attempted run stays in the denominator, so a failed or partial run that identifies nothing lowers the identified count.",
  'Proven by executed evidence: a Vibe-sec finding only when its recorded evidence state is `Reproduced regression`, `Reproduced requirement violation`, or `Observed loss of test protection`. Plain reviews execute no check, so their executed evidence is always shown as "no executed evidence", not as a matching failure.',
  "Unverified extra claims: plain claims and Vibe-sec findings that do not match the planted defect. They are not labelled false; the files do not establish whether they are true.",
  'A Vibe-sec protection assessment recorded as `inconclusive` is counted; it is not proof. Wall time, model requests, and extra-claim counts are totals over the runs that recorded them; a missing field is "not recorded".',
];

const matchingRuleNotes = (): ReadonlyArray<string> => [
  "Plain: a claim counts only when the same claim contains the planted file path as a whole path token and matches every defect group. Claims are numbered heading blocks with their detail lines, list items, or paragraphs.",
  "Vibe-sec: a finding counts only when its claim matches every defect group. The run summary records no file path or requirement ID on a finding, so a finding is attributed by its claim text; the groups require the planted site's terms.",
  "The groups are printed per scenario below. A claim or finding that names the planted file but not the planted defect does not count.",
];

export const renderScorecardMarkdown = (scorecard: Scorecard): string => {
  const lines: Array<string> = [
    "# Repeated-run scorecard: plain model review vs Vibe-sec",
    "",
    `Runs recorded under ${code(scorecard.root)}.`,
    "",
    "## Overall",
    "",
    `| ${AGGREGATE_HEADERS.join(" | ")} |`,
    `| ${AGGREGATE_HEADERS.map(() => "---").join(" | ")} |`,
    ...(["plain", "vibesec"] as const).map(
      (system) => `| ${aggregateRow(system, scorecard[system]).map(tableCell).join(" | ")} |`,
    ),
    "",
    "## How this was scored",
    "",
    ...scoringNotes().map((note) => `- ${note}`),
    "",
    "## Matching rule",
    "",
    ...matchingRuleNotes().map((note) => `- ${note}`),
    "",
    `| ${MATCHING_HEADERS.join(" | ")} |`,
    `| ${MATCHING_HEADERS.map(() => "---").join(" | ")} |`,
    ...scorecard.scenarios.map((score) => `| ${matchingRow(score).map(tableCell).join(" | ")} |`),
    "",
    "## Per-scenario results",
    "",
  ];

  for (const score of scorecard.scenarios) {
    lines.push(`### ${score.scenario}`, "");
    lines.push(
      `Planted defect: ${score.defect.summary} (file ${code(score.defect.file)}).`,
      `Requirement: ${requirementText(score.defect)}.`,
      "",
    );
    if (score.notes.length > 0) lines.push(`Recordings: ${score.notes.join("; ")}.`, "");
    lines.push(
      `| ${AGGREGATE_HEADERS.join(" | ")} |`,
      `| ${AGGREGATE_HEADERS.map(() => "---").join(" | ")} |`,
      ...(["plain", "vibesec"] as const).map(
        (system) => `| ${aggregateRow(system, score[system]).map(tableCell).join(" | ")} |`,
      ),
      "",
      `| ${RUN_HEADERS.join(" | ")} |`,
      `| ${RUN_HEADERS.map(() => "---").join(" | ")} |`,
      ...[...score.plainRuns, ...score.vibesecRuns].map(
        (run) => `| ${runRow(run).map(tableCell).join(" | ")} |`,
      ),
      "",
    );
  }
  return `${lines.join("\n").trimEnd()}\n`;
};

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const htmlTable = (
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string =>
  `<table><thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;

export const renderScorecardHtml = (scorecard: Scorecard): string => {
  const overallTable = htmlTable(AGGREGATE_HEADERS, [
    aggregateRow("plain", scorecard.plain),
    aggregateRow("vibesec", scorecard.vibesec),
  ]);
  const matchingTable = htmlTable(
    MATCHING_HEADERS,
    scorecard.scenarios.map((score) => matchingRow(score)),
  );
  const scenarioSections = scorecard.scenarios
    .map((score) => {
      const notes =
        score.notes.length === 0
          ? ""
          : `<p class="note">Recordings: ${escapeHtml(score.notes.join("; "))}.</p>`;
      return `<section class="scenario"><h3>${escapeHtml(score.scenario)}</h3><p>Planted defect: ${escapeHtml(score.defect.summary)} (file ${escapeHtml(code(score.defect.file))}). Requirement: ${escapeHtml(requirementText(score.defect))}.</p>${notes}${htmlTable(
        AGGREGATE_HEADERS,
        [aggregateRow("plain", score.plain), aggregateRow("vibesec", score.vibesec)],
      )}${htmlTable(
        RUN_HEADERS,
        [...score.plainRuns, ...score.vibesecRuns].map((run) => runRow(run)),
      )}</section>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Repeated-run scorecard: plain model review vs Vibe-sec</title>
<style>
:root { color-scheme: light dark; --border: #d0d7de; --muted: #57606a; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
main { max-width: 1400px; margin: 0 auto; padding: 24px; }
h1 { font-size: 1.6rem; margin: 0 0 12px; }
h2 { font-size: 1.2rem; margin: 28px 0 8px; }
h3 { font-size: 1rem; margin: 24px 0 8px; }
.note, .root { color: var(--muted); }
table { border-collapse: collapse; width: 100%; margin: 8px 0 16px; font-size: 0.9rem; }
th, td { border: 1px solid var(--border); padding: 6px 8px; text-align: left; vertical-align: top; }
th { font-weight: 600; }
ul { padding-left: 20px; }
code { font-size: 0.9em; }
@media (max-width: 900px) { table { display: block; overflow-x: auto; } }
</style>
</head>
<body>
<main>
<h1>Repeated-run scorecard: plain model review vs Vibe-sec</h1>
<p class="root">Runs recorded under ${escapeHtml(code(scorecard.root))}.</p>
<h2>Overall</h2>
${overallTable}
<h2>How this was scored</h2>
<ul>${scoringNotes()
    .map((note) => `<li>${escapeHtml(note)}</li>`)
    .join("")}</ul>
<h2>Matching rule</h2>
<ul>${matchingRuleNotes()
    .map((note) => `<li>${escapeHtml(note)}</li>`)
    .join("")}</ul>
${matchingTable}
<h2>Per-scenario results</h2>
${scenarioSections}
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
      root: { type: "string" },
      out: { type: "string" },
      html: { type: "string" },
      scenario: { type: "string", default: "all" },
    },
  });
  if (!values.root || !values.out)
    throw new Error(
      "Use --root <recorded-runs> --out <file.md> [--html <file.html>] [--scenario all|<name>].",
    );
  const scenarioNames: ReadonlyArray<ScorecardScenario> = [...SCENARIOS, ...PLAYGROUND_SCENARIOS];
  const selected: ReadonlyArray<ScorecardScenario> | undefined =
    values.scenario === "all"
      ? undefined
      : (() => {
          const match = scenarioNames.find((scenario) => scenario === values.scenario);
          if (match === undefined)
            throw new Error(`--scenario must be one of all, ${scenarioNames.join(", ")}.`);
          return [match];
        })();
  const scorecard = buildScorecard(values.root, selected);
  writeFile(values.out, renderScorecardMarkdown(scorecard));
  if (values.html !== undefined) writeFile(values.html, renderScorecardHtml(scorecard));
  console.log(
    `scorecard: plain ${identifiedText(scorecard.plain)}, Vibe-sec ${identifiedText(scorecard.vibesec)} -> ${values.out}`,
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
