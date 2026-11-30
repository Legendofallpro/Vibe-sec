import * as C from "@t3tools/contracts";
import {
  ArrowRightIcon,
  InfoIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  WorkflowIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { ScrollArea } from "../components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui/table";
import { cn } from "../lib/utils";
import {
  PlainPipelineDiagram,
  ProofDiagram,
  VibeSecPipelineDiagram,
  pipelineChecks,
} from "./ComparisonDiagrams";
import {
  checkOutcome,
  LiveActivity,
  liveSnapshot,
  observedReproduction,
  ObservedReproductionNote,
  ProofCallout,
  requirementSides,
  type CheckOutcome,
} from "./LiveActivity";
import { firstFailureLine } from "./ReproducingTestEvidence";
import type { ReviewClient } from "./ReviewClient";
import { ReviewMarkdown } from "./ReviewMarkdown";

type FindingDescription = { readonly claim: string; readonly location: string };

type ComparisonClient = Pick<ReviewClient, "plainBaseline" | "startPlainBaseline" | "evidence">;

const terminalStates = new Set<C.ReviewState>([
  "completed",
  "partial",
  "cancelled",
  "failed",
  "interrupted",
]);
const pollIntervalMs = 2_000;
const numberedHeading = /^#{1,6}\s+(?:issue\s+)?\d+\s*[.):—–-]/gim;
const numberedBold = /^\*\*\s*\d+[.)]/gm;

const textValue = (payload: C.JsonObject, key: string) => {
  const value = payload[key];
  return typeof value === "string" ? value : null;
};

/** Counts numbered headings and bold numbered items in unverified model text. */
export function countNumberedIssues(output: string): number {
  return (output.match(numberedHeading)?.length ?? 0) + (output.match(numberedBold)?.length ?? 0);
}

export type ComparisonStep = {
  readonly key: string;
  readonly label: string;
  readonly at: string;
  readonly detail: string | null;
};

/** Reads the recorded task and check events into a short live step list. */
export function comparisonSteps(
  events: ReadonlyArray<C.ReviewEvent>,
): ReadonlyArray<ComparisonStep> {
  const steps: ComparisonStep[] = [];
  for (const event of events) {
    const role = textValue(event.payload, "role");
    const taskId = textValue(event.payload, "taskId");
    const checkId = textValue(event.payload, "checkId");
    const add = (label: string, detail: string | null = null) => {
      steps.push({ key: String(event.sequence), label, at: event.at, detail });
    };
    if (event.type === "review.accepted") add("review accepted");
    else if (event.type === "review.start") add("review started");
    else if (event.type === "task.dispatch")
      add(`${role ?? "unknown role"} task dispatched`, taskId);
    else if (event.type === "task.completed")
      add(`${role ?? "unknown role"} task completed`, taskId);
    else if (event.type === "task.limited")
      add(`${role ?? "unknown role"} task limited`, textValue(event.payload, "code"));
    else if (event.type === "check.requested") add("check requested", checkId);
    else if (event.type === "check.completed") {
      const outcome = textValue(event.payload, "outcome");
      add(outcome ? `check ran · ${outcome}` : "check ran", checkId);
    } else if (event.type === "check.limited")
      add("check limited", textValue(event.payload, "code") ?? checkId);
    else if (event.type === "review.finished") {
      const state = textValue(event.payload, "state");
      add(state ? `review finished · ${state}` : "review finished");
    } else if (event.type === "review.limited")
      add("review limited", textValue(event.payload, "code"));
  }
  return steps;
}

/** Counts distinct completed checks from the recorded event payloads. */
export function countCompletedChecks(events: ReadonlyArray<C.ReviewEvent>): number {
  const completed = new Set<string>();
  for (const event of events) {
    if (event.type !== "check.completed") continue;
    completed.add(textValue(event.payload, "checkId") ?? String(event.sequence));
  }
  return completed.size;
}

const reviewRoles = ["discovery", "investigation", "challenge", "reporting"] as const;
const roleLabels: Record<C.ReviewRole, string> = {
  discovery: "Discovery",
  investigation: "Investigation",
  challenge: "Challenge",
  reporting: "Reporting",
};
const stageVariants = {
  done: "success",
  limited: "warning",
  running: "info",
  waiting: "outline",
} as const;

const evidenceStateVariants = {
  "Supported by source evidence": "secondary",
  "Reproduced regression": "success",
  "Reproduced requirement violation": "success",
  "Observed loss of test protection": "warning",
  Contradicted: "warning",
  "Not reproduced": "outline",
  Inconclusive: "warning",
} as const satisfies Record<C.EvidenceState, "secondary" | "success" | "warning" | "outline">;

const isReviewRole = (value: string | null): value is C.ReviewRole =>
  value !== null && (reviewRoles as ReadonlyArray<string>).includes(value);

export type ComparisonStage = {
  readonly key: C.ReviewRole;
  readonly label: string;
  readonly status: keyof typeof stageVariants;
  readonly detail: string | null;
  readonly limitation: string | null;
};

type StageFacts = {
  firstDispatchAt: number;
  lastCompletionAt: number;
  latest: "task.dispatch" | "task.completed" | "task.limited" | null;
  limitation: string | null;
  completedChecks: Set<string>;
};

const newStageFacts = (): StageFacts => ({
  firstDispatchAt: Number.POSITIVE_INFINITY,
  lastCompletionAt: Number.NEGATIVE_INFINITY,
  latest: null,
  limitation: null,
  completedChecks: new Set(),
});

/**
 * Reduces recorded task and check events to one row per role stage. Durations come from the
 * recorded dispatch and completion times; everything else is left waiting or running rather than
 * inferred from the review state.
 */
export function comparisonStages(
  events: ReadonlyArray<C.ReviewEvent>,
): ReadonlyArray<ComparisonStage> {
  const taskRoles = new Map<string, C.ReviewRole>();
  const checkTasks = new Map<string, string>();
  for (const event of events) {
    const taskId = textValue(event.payload, "taskId");
    if (event.type === "task.dispatch" && taskId) {
      const role = textValue(event.payload, "role");
      if (isReviewRole(role)) taskRoles.set(taskId, role);
    }
    if (event.type === "check.requested" && taskId) {
      const checkId = textValue(event.payload, "checkId");
      if (checkId) checkTasks.set(checkId, taskId);
    }
  }

  const facts = new Map<C.ReviewRole, StageFacts>(
    reviewRoles.map((role) => [role, newStageFacts()]),
  );
  for (const event of events) {
    const declaredRole = textValue(event.payload, "role");
    const taskId = textValue(event.payload, "taskId");
    const checkId = textValue(event.payload, "checkId");
    const producerTaskId =
      taskId ?? (event.type === "check.completed" && checkId ? checkTasks.get(checkId) : undefined);
    const role = isReviewRole(declaredRole)
      ? declaredRole
      : producerTaskId
        ? taskRoles.get(producerTaskId)
        : undefined;
    if (!role) continue;
    const stage = facts.get(role);
    if (!stage) continue;
    if (event.type === "task.dispatch") {
      const at = Date.parse(event.at);
      if (Number.isFinite(at)) stage.firstDispatchAt = Math.min(stage.firstDispatchAt, at);
      stage.latest = "task.dispatch";
    } else if (event.type === "task.completed") {
      const at = Date.parse(event.at);
      if (Number.isFinite(at)) stage.lastCompletionAt = Math.max(stage.lastCompletionAt, at);
      stage.latest = "task.completed";
    } else if (event.type === "task.limited") {
      stage.latest = "task.limited";
      stage.limitation = textValue(event.payload, "code") ?? "unavailable";
    } else if (event.type === "check.completed") {
      const checkId = textValue(event.payload, "checkId");
      stage.completedChecks.add(checkId ?? String(event.sequence));
    }
  }

  return reviewRoles.map((role) => {
    const stage = facts.get(role) ?? newStageFacts();
    const label = roleLabels[role];
    if (stage.latest === null) {
      return { key: role, label, status: "waiting", detail: null, limitation: null };
    }
    if (stage.latest === "task.limited") {
      return {
        key: role,
        label,
        status: "limited",
        detail: null,
        limitation: stage.limitation,
      };
    }
    if (stage.latest === "task.dispatch") {
      return { key: role, label, status: "running", detail: null, limitation: null };
    }
    const details: string[] = [];
    if (stage.completedChecks.size > 0) {
      details.push(`${plural(stage.completedChecks.size, "check")} ran`);
    } else if (Number.isFinite(stage.firstDispatchAt) && Number.isFinite(stage.lastCompletionAt)) {
      details.push(formatDuration(stage.lastCompletionAt - stage.firstDispatchAt));
    }
    if (stage.limitation) details.push(`limited (${stage.limitation})`);
    return {
      key: role,
      label,
      status: "done",
      detail: details.length > 0 ? details.join(" · ") : null,
      limitation: stage.limitation,
    };
  });
}

const isReproduced = (finding: C.ReviewFinding) => finding.evidenceState.startsWith("Reproduced");

const outcomeLine = (
  outcome: C.ReproducingTestOutcome | null,
  label: (status: C.ReproducingTestOutcome["status"]) => string,
): string | null => {
  if (!outcome) return null;
  return `${label(outcome.status)}${outcome.exitCode === null ? "" : ` (exit ${outcome.exitCode})`}`;
};

/**
 * Reads the recorded outcomes for an inline proof. Absent pieces are left out; the recorded
 * `missing` reasons stay visible so the view never fills them in.
 */
const inlineProof = (test: C.ReproducingTest) => {
  const outcomes = [
    outcomeLine(test.onChange, (status) =>
      status === "failed" ? "Fails on this change" : "Passes on this change",
    ),
    outcomeLine(test.onBase, (status) =>
      status === "passed" ? "Passes before it" : "Fails before it",
    ),
  ].filter((line): line is string => line !== null);
  const failureMessage =
    test.onChange?.failureMessages.find((message) => message.length > 0) ??
    test.onBase?.failureMessages.find((message) => message.length > 0) ??
    null;
  return {
    outcomeLine: outcomes.length > 0 ? outcomes.join(" · ") : null,
    testName: test.onChange?.testName ?? test.onBase?.testName ?? null,
    assertion: failureMessage === null ? null : firstFailureLine(failureMessage),
    missing: test.missing,
  };
};

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

const formatDuration = (durationMs: number): string => {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "not recorded";
  if (durationMs < 1_000) return `${Math.round(durationMs)} ms`;
  const seconds = Math.round(durationMs / 1_000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} m ${seconds % 60} s`;
};

const formatTime = (at: string): string => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "time not recorded" : date.toLocaleTimeString();
};

const plainElapsed = (baseline: C.PlainBaseline): string => {
  if (baseline.durationMs !== null) return formatDuration(baseline.durationMs);
  const started = Date.parse(baseline.startedAt);
  if (!Number.isFinite(started)) return "not recorded";
  if (baseline.finishedAt !== null) {
    const finished = Date.parse(baseline.finishedAt);
    if (Number.isFinite(finished)) return formatDuration(Math.max(0, finished - started));
  }
  if (baseline.state === "running") return formatDuration(Math.max(0, Date.now() - started));
  return "not recorded";
};

const recordedElapsed = (events: ReadonlyArray<C.ReviewEvent>, done: boolean): string => {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const event of events) {
    const at = Date.parse(event.at);
    if (!Number.isFinite(at)) continue;
    first = Math.min(first, at);
    last = Math.max(last, at);
  }
  if (!Number.isFinite(first) || !Number.isFinite(last)) return "not recorded";
  return formatDuration(Math.max(0, (done ? last : Date.now()) - first));
};

const partialCodeExplanations: Readonly<Record<string, string>> = {
  DIAGNOSTIC_PARTIAL: "Static scanners covered JS/TS only or lacked a local advisory database.",
  PREPARATION_SCOPE_WITHHELD:
    "Secret-masking time budget withheld internal artifact fields from model text.",
  DIAGNOSTIC_FAILED: "A diagnostic scanner did not complete.",
  UNREVIEWED_SCOPE: "Some files were outside the reviewed scope.",
};

/**
 * Side-by-side comparison of one recorded plain model review and the Vibe-sec review. The plain
 * column shows only the recorded output; the Vibe-sec column reads the recorded events and
 * findings, so a missing outcome is stated rather than inferred.
 */
export function ComparisonView({
  client,
  reviewId,
  events,
  findings,
  findingDescriptions,
  vibeSecState,
  partialReason,
}: {
  client: ComparisonClient;
  reviewId: C.ReviewId;
  events: ReadonlyArray<C.ReviewEvent>;
  findings: ReadonlyArray<C.ReviewFinding>;
  findingDescriptions: ReadonlyMap<string, FindingDescription>;
  vibeSecState: C.ReviewState;
  partialReason?: C.PartialReason | undefined;
}) {
  const [baseline, setBaseline] = useState<C.PlainBaseline | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [showDiagrams, setShowDiagrams] = useState(false);
  const generation = useRef(0);
  const running = baseline?.state === "running";

  useEffect(() => {
    const current = ++generation.current;
    // oxlint-disable-next-line react/set-state-in-effect -- Load the recorded baseline from the external review service.
    setLoading(true);
    setError("");
    client.plainBaseline(reviewId).then(
      (value) => {
        if (current !== generation.current) return;
        setBaseline(value);
        setLoading(false);
      },
      (cause) => {
        if (current !== generation.current) return;
        setError(cause instanceof Error ? cause.message : "Plain review unavailable.");
        setLoading(false);
      },
    );
    return () => {
      generation.current++;
    };
  }, [client, reviewId]);

  useEffect(() => {
    if (!running) return;
    const current = generation.current;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const value = await client.plainBaseline(reviewId);
        if (!active || current !== generation.current) return;
        setError("");
        setBaseline(value);
        if (value?.state === "running") timer = setTimeout(() => void poll(), pollIntervalMs);
      } catch (cause) {
        if (!active || current !== generation.current) return;
        setError(cause instanceof Error ? cause.message : "Plain review status unavailable.");
        timer = setTimeout(() => void poll(), pollIntervalMs);
      }
    };
    timer = setTimeout(() => void poll(), pollIntervalMs);
    return () => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [running, client, reviewId]);

  const [checkOutcomes, setCheckOutcomes] = useState<ReadonlyMap<string, CheckOutcome>>(
    () => new Map(),
  );
  const outcomeCache = useRef(new Map<string, CheckOutcome | null>());
  const cachedReview = useRef(reviewId);
  const mounted = useRef(true);
  const sides = useMemo(() => requirementSides(events), [events]);
  const completedArtifacts = useMemo(() => {
    const seen = new Set<string>();
    const artifacts: Array<{ readonly checkId: string; readonly artifactId: string }> = [];
    for (const event of events) {
      if (event.type !== "check.completed") continue;
      const checkId = textValue(event.payload, "checkId");
      const artifactId = textValue(event.payload, "resultArtifactId");
      if (!checkId || !artifactId || seen.has(checkId)) continue;
      seen.add(checkId);
      artifacts.push({ checkId, artifactId });
    }
    return artifacts;
  }, [events]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (cachedReview.current === reviewId) return;
    cachedReview.current = reviewId;
    outcomeCache.current = new Map();
    setCheckOutcomes(new Map());
  }, [reviewId]);

  useEffect(() => {
    const pending = completedArtifacts.filter((item) => !outcomeCache.current.has(item.artifactId));
    if (pending.length === 0) return;
    const review = reviewId;
    // Mark every artifact attempted before reading so a poll cannot start a second read.
    for (const item of pending) outcomeCache.current.set(item.artifactId, null);
    void Promise.all(
      pending.map(async (item) => {
        try {
          const artifact = await client.evidence(reviewId, C.ArtifactId.make(item.artifactId));
          return {
            item,
            outcome: checkOutcome({ ...artifact.content, snapshotId: artifact.snapshotId }, sides),
          };
        } catch {
          return { item, outcome: null };
        }
      }),
    ).then((results) => {
      if (!mounted.current || cachedReview.current !== review) return;
      const loaded: Array<{ readonly checkId: string; readonly outcome: CheckOutcome }> = [];
      for (const { item, outcome } of results) {
        outcomeCache.current.set(item.artifactId, outcome);
        if (outcome !== null) loaded.push({ checkId: item.checkId, outcome });
      }
      if (loaded.length === 0) return;
      setCheckOutcomes((current) => {
        const next = new Map(current);
        for (const { checkId, outcome } of loaded) next.set(checkId, outcome);
        return next;
      });
    });
  }, [completedArtifacts, client, reviewId, sides]);

  const start = async () => {
    const current = generation.current;
    setStarting(true);
    setError("");
    try {
      const value = await client.startPlainBaseline(reviewId);
      if (current !== generation.current) return;
      setBaseline(value);
    } catch (cause) {
      if (current === generation.current)
        setError(cause instanceof Error ? cause.message : "Plain review could not start.");
    } finally {
      if (current === generation.current) setStarting(false);
    }
  };

  const steps = comparisonSteps(events);
  const stages = comparisonStages(events);
  const completedChecks = countCompletedChecks(events);
  const reproducedFindings = findings.filter(isReproduced);
  const reproducedFinding = reproducedFindings[0] ?? null;
  const vibeSecDone = terminalStates.has(vibeSecState);
  const checks = useMemo(() => liveSnapshot(events, checkOutcomes).checks, [events, checkOutcomes]);
  const observed = useMemo(() => observedReproduction(checkOutcomes.values()), [checkOutcomes]);
  const plainDone = baseline?.state === "finished";
  const numberedIssues =
    plainDone && baseline.output !== null ? countNumberedIssues(baseline.output) : 0;
  const plainElapsedSummary =
    plainDone && baseline
      ? plainElapsed(baseline)
      : baseline?.state === "failed"
        ? "not recorded"
        : loading || running
          ? "waiting"
          : "not recorded";
  const plainResultsSummary = plainDone
    ? `${numberedIssues} numbered issues`
    : baseline?.state === "failed"
      ? "plain review failed"
      : loading || running
        ? "waiting"
        : "not recorded";

  return (
    <section
      aria-label="Compare with plain AI review"
      className="flex w-full min-w-0 flex-col gap-5 rounded-xl border border-border bg-card/40 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-base font-semibold tracking-tight text-foreground">
            Compare with plain AI review
          </h3>
          <p className="text-xs text-muted-foreground">
            Same change and model — unverified text output beside container-executed reproduction.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setShowDiagrams((value) => !value)}>
          <WorkflowIcon aria-hidden="true" className="size-3.5" />
          {showDiagrams ? "Hide diagrams" : "Show diagrams"}
        </Button>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground"
        >
          {error}
        </p>
      )}
      <section aria-label="Comparison summary" className="flex flex-col gap-2">
        <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          At a glance
        </h4>
        <div className="overflow-hidden rounded-lg border border-border bg-background/70">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[30%]" />
                <TableHead className="w-[35%]">
                  <span className="text-muted-foreground">Plain AI review</span>
                </TableHead>
                <TableHead className="w-[35%]">
                  <span className="font-semibold text-foreground">Vibe-sec</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableHead>Elapsed</TableHead>
                <TableCell>
                  <span className="text-muted-foreground tabular-nums">{plainElapsedSummary}</span>
                </TableCell>
                <TableCell>
                  <span className="font-medium tabular-nums">
                    {vibeSecDone ? recordedElapsed(events, true) : "waiting"}
                  </span>
                </TableCell>
              </TableRow>
              <TableRow>
                <TableHead>Results</TableHead>
                <TableCell>
                  <span className="text-muted-foreground tabular-nums">{plainResultsSummary}</span>
                </TableCell>
                <TableCell>
                  <span className="font-medium tabular-nums">
                    {vibeSecDone ? plural(findings.length, "recorded finding") : "waiting"}
                  </span>
                </TableCell>
              </TableRow>
              <TableRow>
                <TableHead>Executed checks</TableHead>
                <TableCell>
                  <span className="text-muted-foreground">
                    Executed checks: 0 (plain review runs nothing).
                  </span>
                </TableCell>
                <TableCell>
                  <span
                    className={cn(
                      "font-medium tabular-nums",
                      vibeSecDone && completedChecks > 0 && "text-success-foreground",
                    )}
                  >
                    {vibeSecDone ? plural(completedChecks, "completed check") : "waiting"}
                  </span>
                </TableCell>
              </TableRow>
              <TableRow>
                <TableHead>Proven by an executed check</TableHead>
                <TableCell>
                  <span className="text-muted-foreground">Proven by an executed check: none</span>
                </TableCell>
                <TableCell>
                  <span
                    className={cn(
                      "font-medium tabular-nums",
                      vibeSecDone &&
                        reproducedFindings.length > 0 &&
                        "inline-flex rounded bg-success/12 px-2 py-0.5 text-success-foreground",
                    )}
                  >
                    {vibeSecDone
                      ? `Proven by an executed check: ${plural(reproducedFindings.length, "reproduced finding")}`
                      : "waiting"}
                  </span>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </section>
      <div className="grid w-full min-w-0 grid-cols-1 items-start gap-4 md:grid-cols-2">
        <section
          aria-label="Plain AI review"
          className="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-background/70 p-4"
        >
          <div className="flex flex-col gap-2 border-b border-border/70 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-foreground">
                Plain AI review (same model, no tools run)
              </h4>
              {baseline && (
                <Badge
                  variant={
                    baseline.state === "finished"
                      ? "secondary"
                      : baseline.state === "failed"
                        ? "warning"
                        : "info"
                  }
                >
                  State: {baseline.state}
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
              <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5">
                Executed checks: 0 (plain review runs nothing).
              </span>
              {plainDone && (
                <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 font-medium text-foreground tabular-nums">
                  {numberedIssues} numbered issues
                </span>
              )}
              {baseline && (
                <>
                  <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 font-mono text-2xs">
                    Model: {baseline.model}
                  </span>
                  <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 tabular-nums">
                    Elapsed: {plainElapsed(baseline)}
                  </span>
                </>
              )}
            </div>
          </div>
          {showDiagrams && <PlainPipelineDiagram state={baseline?.state ?? null} />}
          {loading ? (
            <p className="text-xs text-muted-foreground">Loading the recorded plain review…</p>
          ) : baseline ? (
            <>
              {baseline.state === "running" && (
                <p className="rounded-lg border border-info/35 bg-info/8 px-3 py-2 text-xs text-info-foreground">
                  The plain review is running. This view checks for its result every 2 seconds.
                </p>
              )}
              {baseline.state === "failed" && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground"
                >
                  Failure: {baseline.failure ?? "No failure detail was recorded."}
                </p>
              )}
              {plainDone && (
                <div className="flex flex-col gap-2">
                  {baseline.truncated && (
                    <p className="rounded-md border border-warning/40 bg-warning-surface px-2.5 py-1.5 text-xs text-warning-foreground">
                      The recorded output was truncated at the capture limit.
                    </p>
                  )}
                  {baseline.output !== null ? (
                    <div className="rounded-lg border border-border/70 bg-muted/15 p-3">
                      <ScrollArea
                        aria-label="Plain review output"
                        scrollFade
                        className="h-auto max-h-[30rem] min-h-0"
                      >
                        <div className="min-w-0 pr-2">
                          <ReviewMarkdown>{baseline.output}</ReviewMarkdown>
                        </div>
                      </ScrollArea>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">No output was recorded.</p>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-col items-start gap-2.5 rounded-lg border border-dashed border-border p-3">
              <p className="text-xs text-muted-foreground">
                No plain review has been recorded for this change.
              </p>
              <Button variant="outline" size="sm" disabled={starting} onClick={() => void start()}>
                Run plain review
              </Button>
            </div>
          )}
        </section>
        <section
          aria-label="Vibe-sec review"
          className={cn(
            "flex min-w-0 flex-col gap-3.5 rounded-xl border bg-background/70 p-4",
            reproducedFindings.length > 0 ? "border-success/40" : "border-border",
          )}
        >
          {reproducedFinding ? (
            <ProofCallout key={reproducedFinding.findingId} finding={reproducedFinding} />
          ) : (
            !vibeSecDone && observed && <ObservedReproductionNote />
          )}
          <div className="flex flex-col gap-2 border-b border-border/70 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-foreground">Vibe-sec</h4>
              <div className="flex flex-wrap items-center gap-1.5">
                {vibeSecState === "partial" && partialReason?.kind === "coverage_gaps_only" && (
                  <Badge variant="secondary">All 4 stages finished · coverage gaps disclosed</Badge>
                )}
                <Badge
                  variant={
                    vibeSecState === "completed"
                      ? "success"
                      : vibeSecState === "partial"
                        ? partialReason?.kind === "coverage_gaps_only"
                          ? "info"
                          : "warning"
                        : vibeSecState === "failed"
                          ? "error"
                          : vibeSecState === "running"
                            ? "info"
                            : "secondary"
                  }
                >
                  State: {vibeSecState}
                </Badge>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
              <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 font-medium text-foreground tabular-nums">
                Executed checks: {completedChecks}
              </span>
              {vibeSecDone && (
                <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 font-medium text-foreground tabular-nums">
                  {plural(findings.length, "recorded finding")}
                  {reproducedFindings.length > 0 ? ` (${reproducedFindings.length} proven)` : ""}
                </span>
              )}
              {vibeSecDone && (
                <span className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 tabular-nums">
                  Elapsed: {recordedElapsed(events, true)}
                </span>
              )}
            </div>
            {vibeSecState === "partial" && partialReason && (
              <div
                aria-label="Partial coverage note"
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
                  partialReason.kind === "coverage_gaps_only"
                    ? "border-info/35 bg-info/8 text-foreground"
                    : "border-warning/45 bg-warning-surface text-foreground",
                )}
              >
                {partialReason.kind === "coverage_gaps_only" ? (
                  <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-info-foreground" />
                ) : (
                  <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" />
                )}
                <div className="flex min-w-0 flex-col gap-1.5">
                  <p className="leading-snug">{C.partialReasonText(partialReason)}</p>
                  {partialReason.codes.length > 0 && (
                    <ul className="flex flex-col gap-1">
                      {partialReason.codes.map((code) => (
                        <li
                          key={code}
                          className="flex flex-wrap items-baseline gap-1.5 leading-snug"
                        >
                          <code className="shrink-0 rounded border border-border/70 bg-background/70 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                            {code}
                          </code>
                          {partialCodeExplanations[code] && (
                            <span className="text-muted-foreground">
                              {partialCodeExplanations[code]}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
          <LiveActivity
            events={events}
            done={vibeSecDone}
            outcomes={checkOutcomes}
            showOutcomeChips={!showDiagrams}
          />
          <div className="flex flex-col gap-2">
            <h5 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Findings
            </h5>
            {findings.length > 0 ? (
              <ul aria-label="Compared findings" className="flex flex-col gap-2.5">
                {findings.map((finding, index) => {
                  const proof = finding.reproducingTest
                    ? inlineProof(finding.reproducingTest)
                    : null;
                  const reproduced = isReproduced(finding);
                  const description = findingDescriptions.get(finding.findingId);
                  return (
                    <li
                      key={finding.findingId}
                      className={cn(
                        "flex flex-col gap-2.5 rounded-lg border p-3.5 text-xs sm:text-sm",
                        reproduced ? "border-success/45 bg-success/5" : "border-border bg-card/60",
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-1.5 font-medium">
                        <Badge variant={evidenceStateVariants[finding.evidenceState]}>
                          {finding.evidenceState}
                        </Badge>
                        <span
                          className={cn(
                            "rounded border px-1.5 py-0.5 text-xs font-semibold",
                            finding.severity === "high"
                              ? "border-destructive/45 bg-destructive/12 text-destructive-foreground"
                              : "border-border/70 bg-muted/40 text-muted-foreground",
                          )}
                        >
                          severity {finding.severity}
                        </span>
                        {description?.location && (
                          <code className="rounded border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-xs text-foreground">
                            {description.location}
                          </code>
                        )}
                        {finding.requirementIds.map((reqId) => (
                          <span
                            key={reqId}
                            className="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-2xs text-foreground/90"
                          >
                            {reqId}
                          </span>
                        ))}
                        <span className="rounded border border-border/60 bg-muted/25 px-1.5 py-0.5 text-2xs text-muted-foreground">
                          #{index + 1} · {finding.type.replaceAll("_", " ")}
                        </span>
                      </div>
                      <p className="leading-relaxed text-foreground/95">
                        {description?.claim ?? "Claim not recorded in the review report."}
                      </p>
                      {finding.narrowedClaim?.text && (
                        <div className="rounded-md border border-success/35 bg-success/8 px-2.5 py-2 text-xs leading-relaxed text-foreground/90">
                          <span className="font-semibold text-success-foreground">
                            Verified scope:{" "}
                          </span>
                          {finding.narrowedClaim.text}
                        </div>
                      )}
                      {showDiagrams && finding.reproducingTest && (
                        <ProofDiagram test={finding.reproducingTest} />
                      )}
                      {finding.reproducingTest && proof ? (
                        <div className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-background/60 p-2.5 text-xs">
                          {!showDiagrams && (proof.outcomeLine || proof.testName) && (
                            <p className="font-medium text-foreground">
                              {proof.outcomeLine}
                              {proof.outcomeLine && proof.testName ? " · " : ""}
                              {proof.testName ? `Case: ${proof.testName}` : ""}
                            </p>
                          )}
                          {!showDiagrams && proof.assertion && (
                            <p className="break-words text-muted-foreground">
                              Failing assertion:{" "}
                              <code className="font-mono text-xs text-foreground">
                                {proof.assertion}
                              </code>
                            </p>
                          )}
                          {!showDiagrams && proof.missing.length > 0 && (
                            <p className="text-muted-foreground">
                              Not recorded: {proof.missing.join("; ")}
                            </p>
                          )}
                          <p className="flex flex-wrap items-center gap-1.5 text-success-foreground">
                            <ShieldCheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
                            <span>Proven by an executed test · </span>
                            <a
                              href={`#review-finding-${finding.findingId}`}
                              className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-2 hover:opacity-80"
                            >
                              Open the reproducing test
                              <ArrowRightIcon aria-hidden="true" className="size-3" />
                            </a>
                          </p>
                        </div>
                      ) : reproduced ? (
                        <p className="text-xs text-muted-foreground">
                          Reproducing test not recorded.
                        </p>
                      ) : null}
                      {finding.limitations.length > 0 && !reproduced && (
                        <p className="text-2xs text-muted-foreground">
                          Why inconclusive: {finding.limitations.join(" ")}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">No findings recorded.</p>
            )}
          </div>
          {showDiagrams && (
            <VibeSecPipelineDiagram
              stages={stages}
              checks={pipelineChecks(events)}
              outcomeChecks={checks}
              findings={findings}
              reviewDone={vibeSecDone}
            />
          )}
          <ol
            aria-label="Vibe-sec stages"
            className={showDiagrams ? "sr-only" : "flex flex-col gap-1.5"}
          >
            {stages.map((stage) => (
              <li
                key={stage.key}
                className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs"
              >
                <span className="font-medium text-foreground">{stage.label}</span>
                <span aria-hidden className="text-muted-foreground">
                  {" · "}
                </span>
                <Badge variant={stageVariants[stage.status]}>
                  {stage.status === "limited"
                    ? `limited (${stage.limitation ?? "unavailable"})`
                    : stage.status}
                </Badge>
                {(stage.status === "done" || stage.status === "limited") && stage.detail && (
                  <>
                    <span aria-hidden className="text-muted-foreground">
                      {" · "}
                    </span>
                    <span className="text-muted-foreground tabular-nums">{stage.detail}</span>
                  </>
                )}
              </li>
            ))}
          </ol>
          <details className="rounded-lg border border-border/70 bg-muted/15 px-3 py-2 text-xs">
            <summary className="cursor-pointer font-medium text-foreground">
              Recorded steps ({steps.length})
            </summary>
            {steps.length > 0 ? (
              <ol
                aria-label="Recorded Vibe-sec steps"
                className="mt-2 flex flex-col gap-1 border-t border-border/60 pt-2 text-muted-foreground"
              >
                {steps.map((step) => (
                  <li key={step.key} className="tabular-nums">
                    <time dateTime={step.at} className="font-medium text-foreground/80">
                      {formatTime(step.at)}
                    </time>{" "}
                    · {step.label}
                    {step.detail ? ` · ${step.detail}` : ""}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-muted-foreground">No recorded steps yet.</p>
            )}
          </details>
        </section>
      </div>
    </section>
  );
}
