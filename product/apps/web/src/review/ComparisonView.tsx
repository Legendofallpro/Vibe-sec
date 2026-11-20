import type * as C from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui/table";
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

const isReproduced = (finding: C.ReviewFinding) => finding.evidenceState.startsWith("Reproduced");

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

const formatDuration = (durationMs: number): string => {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "not recorded";
  if (durationMs < 1_000) return `${Math.round(durationMs)} ms`;
  const seconds = Math.round(durationMs / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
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
  const completedChecks = countCompletedChecks(events);
  const reproducedFindings = findings.filter(isReproduced);
  const vibeSecDone = terminalStates.has(vibeSecState);
  const bothDone = baseline?.state === "finished" && vibeSecDone;
  const numberedIssues =
    baseline?.state === "finished" && baseline.output !== null
      ? countNumberedIssues(baseline.output)
      : 0;

  return (
    <section aria-label="Compare with plain AI review" className="flex flex-col gap-4">
      <h3 className="font-semibold">Compare with plain AI review</h3>
      {error && <p role="alert">{error}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <section
          aria-label="Plain AI review"
          className="flex min-w-0 flex-col gap-2 rounded-md border p-3"
        >
          <h4 className="font-semibold">Plain AI review (same model, no tools run)</h4>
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
              {baseline.state === "finished" && (
                <>
                  <p>{numberedIssues} numbered issues</p>
                  {baseline.truncated && (
                    <p>The recorded output was truncated at the capture limit.</p>
                  )}
                  {baseline.output !== null ? (
                    <div className="min-w-0">
                      <ReviewMarkdown>{baseline.output}</ReviewMarkdown>
                    </div>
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
          <p>Executed checks: 0 (plain review runs nothing).</p>
        </section>
        <section
          aria-label="Vibe-sec review"
          className="flex min-w-0 flex-col gap-2 rounded-md border p-3"
        >
          <h4 className="font-semibold">Vibe-sec</h4>
          <p>State: {vibeSecState}</p>
          <p>Executed checks: {completedChecks}</p>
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
          <h5 className="font-semibold">Findings</h5>
          {findings.length > 0 ? (
            <ul aria-label="Compared findings" className="flex flex-col gap-2">
              {findings.map((finding) => (
                <li key={finding.findingId}>
                  <p>
                    {finding.evidenceState} · severity {finding.severity}
                  </p>
                  <p>
                    {findingDescriptions.get(finding.findingId)?.claim ??
                      "Claim not recorded in the review report."}
                  </p>
                  {isReproduced(finding) &&
                    (finding.reproducingTest ? (
                      <a href={`#review-finding-${finding.findingId}`}>
                        Read the recorded reproducing test
                      </a>
                    ) : (
                      <p>Reproducing test not recorded.</p>
                    ))}
                </li>
              ))}
            </ul>
          ) : (
            <p>No findings recorded.</p>
          )}
        </section>
      </div>
      {bothDone && (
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
                <TableCell>{plainElapsed(baseline)}</TableCell>
                <TableCell>{recordedElapsed(events, vibeSecDone)}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>Results</TableHead>
                <TableCell>{numberedIssues} numbered issues</TableCell>
                <TableCell>{plural(findings.length, "recorded finding")}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>Executed checks</TableHead>
                <TableCell>Executed checks: 0 (plain review runs nothing).</TableCell>
                <TableCell>{plural(completedChecks, "completed check")}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>Proven by an executed check</TableHead>
                <TableCell>Proven by an executed check: none</TableCell>
                <TableCell>
                  Proven by an executed check:{" "}
                  {plural(reproducedFindings.length, "reproduced finding")}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </section>
      )}
    </section>
  );
}
