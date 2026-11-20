import type * as C from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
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
import {
  PlainPipelineDiagram,
  ProofDiagram,
  VibeSecPipelineDiagram,
  pipelineChecks,
} from "./ComparisonDiagrams";
import { firstFailureLine } from "./ReproducingTestEvidence";
import type { ReviewClient } from "./ReviewClient";
import { ReviewMarkdown } from "./ReviewMarkdown";

type FindingDescription = { readonly claim: string; readonly location: string };

type PlainBaselineClient = Pick<ReviewClient, "plainBaseline" | "startPlainBaseline">;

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
}: {
  client: PlainBaselineClient;
  reviewId: C.ReviewId;
  events: ReadonlyArray<C.ReviewEvent>;
  findings: ReadonlyArray<C.ReviewFinding>;
  findingDescriptions: ReadonlyMap<string, FindingDescription>;
  vibeSecState: C.ReviewState;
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
  const vibeSecDone = terminalStates.has(vibeSecState);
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
      className="flex w-full min-w-0 flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Compare with plain AI review</h3>
        <Button variant="outline" size="sm" onClick={() => setShowDiagrams((value) => !value)}>
          {showDiagrams ? "Hide diagrams" : "Show diagrams"}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      <section aria-label="Comparison summary">
        <h4 className="font-semibold">At a glance</h4>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead />
              <TableHead>Plain AI review</TableHead>
              <TableHead>Vibe-sec</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableHead>Elapsed</TableHead>
              <TableCell>{plainElapsedSummary}</TableCell>
              <TableCell>{vibeSecDone ? recordedElapsed(events, true) : "waiting"}</TableCell>
            </TableRow>
            <TableRow>
              <TableHead>Results</TableHead>
              <TableCell>{plainResultsSummary}</TableCell>
              <TableCell>
                {vibeSecDone ? plural(findings.length, "recorded finding") : "waiting"}
              </TableCell>
            </TableRow>
            <TableRow>
              <TableHead>Executed checks</TableHead>
              <TableCell>Executed checks: 0 (plain review runs nothing).</TableCell>
              <TableCell>
                {vibeSecDone ? plural(completedChecks, "completed check") : "waiting"}
              </TableCell>
            </TableRow>
            <TableRow>
              <TableHead>Proven by an executed check</TableHead>
              <TableCell>Proven by an executed check: none</TableCell>
              <TableCell>
                {vibeSecDone
                  ? `Proven by an executed check: ${plural(reproducedFindings.length, "reproduced finding")}`
                  : "waiting"}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </section>
      <div className="grid w-full min-w-0 grid-cols-1 items-start gap-4 md:grid-cols-2">
        <section
          aria-label="Plain AI review"
          className="flex min-w-0 flex-col gap-2 rounded-md border p-3"
        >
          <h4 className="font-semibold">Plain AI review (same model, no tools run)</h4>
          {showDiagrams && <PlainPipelineDiagram state={baseline?.state ?? null} />}
          {plainDone && <p>{numberedIssues} numbered issues</p>}
          <p>Executed checks: 0 (plain review runs nothing).</p>
          {loading ? (
            <p>Loading the recorded plain review…</p>
          ) : baseline ? (
            <>
              <p>State: {baseline.state}</p>
              <p>Model: {baseline.model}</p>
              <p>Elapsed: {plainElapsed(baseline)}</p>
              {baseline.state === "running" && (
                <p>The plain review is running. This view checks for its result every 2 seconds.</p>
              )}
              {baseline.state === "failed" && (
                <p role="alert">Failure: {baseline.failure ?? "No failure detail was recorded."}</p>
              )}
              {plainDone && (
                <>
                  {baseline.truncated && (
                    <p>The recorded output was truncated at the capture limit.</p>
                  )}
                  {baseline.output !== null ? (
                    <ScrollArea
                      aria-label="Plain review output"
                      scrollFade
                      className="h-auto max-h-[28rem] min-h-0"
                    >
                      <div className="min-w-0 p-1">
                        <ReviewMarkdown>{baseline.output}</ReviewMarkdown>
                      </div>
                    </ScrollArea>
                  ) : (
                    <p>No output was recorded.</p>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <p>No plain review has been recorded for this change.</p>
              <Button variant="outline" disabled={starting} onClick={() => void start()}>
                Run plain review
              </Button>
            </>
          )}
        </section>
        <section
          aria-label="Vibe-sec review"
          className="flex min-w-0 flex-col gap-2 rounded-md border p-3"
        >
          <h4 className="font-semibold">Vibe-sec</h4>
          <p>State: {vibeSecState}</p>
          <p>Executed checks: {completedChecks}</p>
          {showDiagrams && (
            <VibeSecPipelineDiagram
              stages={stages}
              checks={pipelineChecks(events)}
              findings={findings}
              reviewDone={vibeSecDone}
            />
          )}
          <ol
            aria-label="Vibe-sec stages"
            className={showDiagrams ? "sr-only" : "flex flex-col gap-1"}
          >
            {stages.map((stage) => (
              <li key={stage.key} className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">{stage.label}</span>
                <span aria-hidden>{" · "}</span>
                <Badge variant={stageVariants[stage.status]}>
                  {stage.status === "limited"
                    ? `limited (${stage.limitation ?? "unavailable"})`
                    : stage.status}
                </Badge>
                {(stage.status === "done" || stage.status === "limited") && stage.detail && (
                  <>
                    <span aria-hidden>{" · "}</span>
                    <span>{stage.detail}</span>
                  </>
                )}
              </li>
            ))}
          </ol>
          <details>
            <summary>Recorded steps ({steps.length})</summary>
            {steps.length > 0 ? (
              <ol aria-label="Recorded Vibe-sec steps" className="flex flex-col gap-1">
                {steps.map((step) => (
                  <li key={step.key}>
                    <time dateTime={step.at}>{formatTime(step.at)}</time> · {step.label}
                    {step.detail ? ` · ${step.detail}` : ""}
                  </li>
                ))}
              </ol>
            ) : (
              <p>No recorded steps yet.</p>
            )}
          </details>
          <h5 className="font-semibold">Findings</h5>
          {findings.length > 0 ? (
            <ul aria-label="Compared findings" className="flex flex-col gap-2">
              {findings.map((finding) => {
                const proof = finding.reproducingTest ? inlineProof(finding.reproducingTest) : null;
                return (
                  <li key={finding.findingId}>
                    <p className="flex flex-wrap items-center gap-1.5 font-medium">
                      <Badge variant={evidenceStateVariants[finding.evidenceState]}>
                        {finding.evidenceState}
                      </Badge>
                      <span>severity {finding.severity}</span>
                    </p>
                    <p>
                      {findingDescriptions.get(finding.findingId)?.claim ??
                        "Claim not recorded in the review report."}
                    </p>
                    {showDiagrams && finding.reproducingTest && (
                      <ProofDiagram test={finding.reproducingTest} />
                    )}
                    {finding.reproducingTest && proof ? (
                      <div className="flex flex-col gap-1">
                        {!showDiagrams && (proof.outcomeLine || proof.testName) && (
                          <p>
                            {proof.outcomeLine}
                            {proof.outcomeLine && proof.testName ? " · " : ""}
                            {proof.testName ? `Case: ${proof.testName}` : ""}
                          </p>
                        )}
                        {!showDiagrams && proof.assertion && (
                          <p>
                            Failing assertion:{" "}
                            <code className="font-mono text-xs">{proof.assertion}</code>
                          </p>
                        )}
                        {!showDiagrams && proof.missing.length > 0 && (
                          <p>Not recorded: {proof.missing.join("; ")}</p>
                        )}
                        <p>
                          Proven by an executed test ·{" "}
                          <a href={`#review-finding-${finding.findingId}`}>
                            Open the reproducing test
                          </a>
                        </p>
                      </div>
                    ) : isReproduced(finding) ? (
                      <p>Reproducing test not recorded.</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>No findings recorded.</p>
          )}
        </section>
      </div>
    </section>
  );
}
