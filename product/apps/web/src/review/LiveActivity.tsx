import type * as C from "@t3tools/contracts";
import { ArrowRightIcon, ShieldCheckIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "../lib/utils";

const textValue = (payload: C.JsonObject, key: string) => {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
};

/** Reads a nested payload object without trusting its shape. */
const objectValue = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const stringValue = (value: unknown) =>
  typeof value === "string" && value.length > 0 ? value : null;

const stringList = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const reviewRoles: ReadonlyArray<C.ReviewRole> = [
  "discovery",
  "investigation",
  "challenge",
  "reporting",
];

const roleLabels: Record<C.ReviewRole, string> = {
  discovery: "Discovery",
  investigation: "Investigation",
  challenge: "Challenge",
  reporting: "Reporting",
};

const isReviewRole = (value: string | null): value is C.ReviewRole =>
  value !== null && (reviewRoles as ReadonlyArray<string>).includes(value);

/** One plain sentence for the stage the recorded events point at. */
export const stageSentences: Record<C.ReviewRole | "preparing", string> = {
  preparing: "Preparing a frozen snapshot of the change and masking secrets.",
  discovery:
    "Reading the change, the requirement and the surrounding code to list suspected problems.",
  investigation:
    "Writing a test for each suspect and running it in a sealed container — before the change and with it.",
  challenge:
    "A second pass argues against each claim and narrows anything the evidence does not support.",
  reporting: "Writing up only what survived, with the test attached.",
};

/** A single human-readable live entry; never carries ids, digests or artifact names. */
export type LiveFeedEntry = {
  readonly key: string;
  readonly at: string;
  readonly label: string;
};

export type LiveSnapshot = {
  readonly firstAt: number | null;
  readonly lastAt: number | null;
  /** Most recently dispatched stage; between stages the stage that just ran is still the best answer. */
  readonly currentRole: C.ReviewRole | null;
  readonly requirement: { readonly path: string; readonly scopeFiles: number } | null;
  readonly secretScans: number;
  readonly filesShared: number;
  readonly modelRequests: number;
  readonly suspectedProblems: number;
  readonly testsRequested: number;
  readonly testsRan: number;
  /** Newest first. */
  readonly feed: ReadonlyArray<LiveFeedEntry>;
};

const sharedLabel = (count: number) =>
  `Shared ${count} ${count === 1 ? "file" : "files"} with the model`;

/**
 * Reduces the recorded review events to the live panel's counts, feed and current stage. Every
 * number is a count of recorded events; nothing is extrapolated from the review state.
 */
export function liveSnapshot(events: ReadonlyArray<C.ReviewEvent>): LiveSnapshot {
  let firstAt: number | null = null;
  let lastAt: number | null = null;
  let currentRole: C.ReviewRole | null = null;
  let requirement: LiveSnapshot["requirement"] = null;
  let secretScans = 0;
  let modelRequests = 0;
  const shared = new Set<string>();
  const problems = new Set<string>();
  const requestedChecks = new Map<string, number>();
  const ranChecks = new Set<string>();
  const feed: LiveFeedEntry[] = [];
  let grantRun: { index: number; artifacts: Set<string> } | null = null;

  for (const event of events) {
    const at = Date.parse(event.at);
    if (Number.isFinite(at)) {
      firstAt = firstAt === null ? at : Math.min(firstAt, at);
      lastAt = lastAt === null ? at : Math.max(lastAt, at);
    }
    // Only a visible entry ends a run of file shares; hidden events (secret scans, provider
    // progress) arrive between shares and must not split one "Shared n files" line into many.
    const push = (label: string) => {
      grantRun = null;
      feed.push({ key: String(event.sequence), at: event.at, label });
    };

    if (event.type === "requirement.bound") {
      if (requirement === null) {
        const applicability = objectValue(event.payload.applicability);
        const base = objectValue(applicability?.base);
        const path = stringValue(base?.path);
        if (path) requirement = { path, scopeFiles: stringList(base?.scopePaths).length };
      }
      push("Requirement bound");
    } else if (event.type === "task.dispatch") {
      const role = textValue(event.payload, "role");
      if (isReviewRole(role)) {
        currentRole = role;
        push(`${roleLabels[role]} started`);
      }
    } else if (event.type === "task.completed") {
      const role = textValue(event.payload, "role");
      if (isReviewRole(role)) push(`${roleLabels[role]} finished`);
    } else if (event.type === "task.source-granted") {
      const artifactId = textValue(event.payload, "artifactId");
      if (artifactId) shared.add(artifactId);
      if (grantRun === null) {
        const index = feed.length;
        grantRun = { index, artifacts: new Set<string>() };
        feed.push({
          key: String(event.sequence),
          at: event.at,
          label: sharedLabel(0),
        });
      }
      if (artifactId) grantRun.artifacts.add(artifactId);
      const grantIndex = grantRun.index;
      feed[grantIndex] = {
        ...feed[grantIndex]!,
        label: sharedLabel(grantRun.artifacts.size),
      };
    } else if (event.type === "candidate.submitted") {
      const findingId = textValue(event.payload, "findingId");
      if (findingId && !problems.has(findingId)) {
        problems.add(findingId);
        push(`Suspected problem #${problems.size} raised`);
      }
    } else if (event.type === "check.requested") {
      const checkId = textValue(event.payload, "checkId");
      if (checkId) {
        if (!requestedChecks.has(checkId)) requestedChecks.set(checkId, requestedChecks.size + 1);
        push(`Container test #${requestedChecks.get(checkId)} requested`);
      }
    } else if (event.type === "check.completed") {
      const checkId = textValue(event.payload, "checkId");
      if (checkId) {
        if (!requestedChecks.has(checkId)) requestedChecks.set(checkId, requestedChecks.size + 1);
        ranChecks.add(checkId);
        push(`Container test #${requestedChecks.get(checkId)} ran`);
      }
    } else if (event.type === "secret-preparation.observed") {
      secretScans++;
    } else if (event.type === "model.request-reserved") {
      modelRequests++;
    } else if (event.type === "review.finished") {
      push("Review finished");
    }
  }

  return {
    firstAt,
    lastAt,
    currentRole,
    requirement,
    secretScans,
    filesShared: shared.size,
    modelRequests,
    suspectedProblems: problems.size,
    testsRequested: requestedChecks.size,
    testsRan: ranChecks.size,
    feed: feed.toReversed(),
  };
}

/** `m:ss`, used for the clock and for feed offsets. */
export function formatClock(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The highlighted callout shown as soon as a finding has recorded reproducing evidence. */
export function ProofCallout({ finding }: { finding: C.ReviewFinding }) {
  return (
    <div
      aria-label="Bug proven by an executed test"
      className={cn(
        "flex items-start gap-2.5 rounded-lg border border-success/45 bg-success/8 p-3",
        "motion-safe:animate-review-diagram-in",
      )}
    >
      <ShieldCheckIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-success-foreground"
      />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-semibold text-success-foreground">
          Bug proven by an executed test
        </p>
        <p className="text-xs leading-relaxed text-foreground/90">
          {finding.evidenceState === "Reproduced regression"
            ? "A test the reviewer wrote fails on this change and passes before it."
            : "A test the reviewer wrote fails on this change and shows the requirement is broken."}
        </p>
        <a
          href={`#review-finding-${finding.findingId}`}
          className="inline-flex items-center gap-1 text-xs font-medium text-primary underline underline-offset-2 hover:opacity-80"
        >
          See the reproducing test
          <ArrowRightIcon aria-hidden="true" className="size-3" />
        </a>
      </div>
    </div>
  );
}

/**
 * Live view of a running review. It reads only recorded events, ticks a plain interval while the
 * review is running, and collapses to one line once the review is terminal.
 */
export function LiveActivity({
  events,
  done,
}: {
  events: ReadonlyArray<C.ReviewEvent>;
  done: boolean;
}) {
  const snapshot = useMemo(() => liveSnapshot(events), [events]);
  const firstAt = snapshot.firstAt;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (done || firstAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [done, firstAt]);

  const elapsed =
    firstAt === null
      ? 0
      : Math.max(0, (done ? (snapshot.lastAt ?? firstAt) : Math.max(now, firstAt)) - firstAt);

  if (done) {
    return (
      <p aria-label="Vibe-sec live summary" className="text-xs text-muted-foreground tabular-nums">
        Finished in{" "}
        <span aria-label="Elapsed" className="font-medium text-foreground">
          {formatClock(elapsed)}
        </span>
        {snapshot.suspectedProblems > 0 && (
          <> · {plural(snapshot.suspectedProblems, "suspected problem")}</>
        )}
        {snapshot.testsRequested > 0 && (
          <>
            {" "}
            · {snapshot.testsRan} of {snapshot.testsRequested} container tests ran
          </>
        )}
      </p>
    );
  }

  const counters: Array<{ key: string; label: string }> = [];
  if (snapshot.requirement) {
    const { path, scopeFiles } = snapshot.requirement;
    counters.push({
      key: "requirement",
      label: `Requirement: ${path} (${plural(scopeFiles, "file")} in scope)`,
    });
  }
  if (snapshot.secretScans > 0)
    counters.push({ key: "secret-scans", label: `Secret scans: ${snapshot.secretScans}` });
  if (snapshot.filesShared > 0)
    counters.push({
      key: "files-shared",
      label: `Files shared with the model: ${snapshot.filesShared}`,
    });
  if (snapshot.modelRequests > 0)
    counters.push({ key: "model-requests", label: `Model requests: ${snapshot.modelRequests}` });
  if (snapshot.suspectedProblems > 0)
    counters.push({
      key: "suspected-problems",
      label: `Suspected problems: ${snapshot.suspectedProblems}`,
    });
  if (snapshot.testsRequested > 0)
    counters.push({
      key: "container-tests",
      label: `Container tests: ${snapshot.testsRan} of ${snapshot.testsRequested} ran`,
    });

  return (
    <div
      aria-label="Vibe-sec live activity"
      className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-muted/15 p-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span aria-label="Elapsed" className="text-sm font-semibold text-foreground tabular-nums">
          Elapsed {formatClock(elapsed)}
        </span>
        <span className="text-xs text-muted-foreground">usually about 9–12 min in our runs</span>
      </div>
      <p aria-label="Current stage" className="text-xs leading-relaxed text-foreground">
        {stageSentences[snapshot.currentRole ?? "preparing"]}
      </p>
      {counters.length > 0 && (
        <ul
          aria-label="Live counters"
          className="flex flex-wrap gap-1.5 text-xs text-muted-foreground"
        >
          {counters.map((counter) => (
            <li
              key={counter.key}
              className="rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 tabular-nums"
            >
              {counter.label}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
        <h5 className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
          Latest activity
        </h5>
        {snapshot.feed.length > 0 ? (
          <ol aria-label="Latest activity" className="flex flex-col gap-0.5 text-xs">
            {snapshot.feed.slice(0, 6).map((entry) => {
              const at = Date.parse(entry.at);
              const offset =
                snapshot.firstAt === null || !Number.isFinite(at)
                  ? null
                  : Math.max(0, at - snapshot.firstAt);
              return (
                <li key={entry.key} className="flex items-baseline gap-2">
                  <span className="w-10 shrink-0 text-right font-medium text-muted-foreground tabular-nums">
                    {offset === null ? "" : `+${formatClock(offset)}`}
                  </span>
                  <span className="text-foreground/90">{entry.label}</span>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="text-xs text-muted-foreground">No recorded activity yet.</p>
        )}
      </div>
    </div>
  );
}
