import type * as C from "@t3tools/contracts";
import type { ReactNode } from "react";
import { cn } from "../lib/utils";
import { firstFailureLine } from "./ReproducingTestEvidence";
import type { ComparisonStage } from "./ComparisonView";

/** One managed check, in the order it was requested, with only its recorded status. */
export type PipelineCheck = {
  readonly key: string;
  readonly status: "requested" | "ran" | "limited";
  readonly code: string | null;
};

const textValue = (payload: C.JsonObject, key: string) => {
  const value = payload[key];
  return typeof value === "string" ? value : null;
};

/** Reads check requests, completions and limits from the recorded review events. */
export function pipelineChecks(events: ReadonlyArray<C.ReviewEvent>): ReadonlyArray<PipelineCheck> {
  const checks = new Map<string, PipelineCheck>();
  for (const event of events) {
    const checkId = textValue(event.payload, "checkId");
    if (!checkId) continue;
    if (event.type === "check.requested" && !checks.has(checkId))
      checks.set(checkId, { key: checkId, status: "requested", code: null });
    else if (event.type === "check.completed")
      checks.set(checkId, { key: checkId, status: "ran", code: null });
    else if (event.type === "check.limited")
      checks.set(checkId, {
        key: checkId,
        status: "limited",
        code: textValue(event.payload, "code"),
      });
  }
  return [...checks.values()];
}

type NodeTone = "waiting" | "running" | "done" | "limited" | "failed" | "plain";

const toneClasses: Record<NodeTone, string> = {
  waiting: "border-dashed border-border text-muted-foreground",
  running: "border-info/60 bg-info/8",
  done: "border-success/60 bg-success/8",
  limited: "border-warning/60 bg-warning-surface",
  failed: "border-destructive/60 bg-destructive/8",
  plain: "border-border bg-muted/40",
};

const toneMarks: Record<NodeTone, string> = {
  waiting: "waiting",
  running: "running",
  done: "done",
  limited: "limited",
  failed: "",
  plain: "",
};

/**
 * A diagram node. Its key includes the tone, so a state change remounts it and plays the
 * one-shot entrance once; nothing loops, and reduced-motion users see no animation.
 */
function DiagramNode({
  tone,
  title,
  detail,
  showMark = true,
  children,
}: {
  tone: NodeTone;
  title: string;
  detail?: string | null;
  showMark?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-[7.5rem] flex-col gap-1 rounded-md border-2 px-3 py-2 transition-colors duration-500",
        "motion-safe:animate-review-diagram-in",
        toneClasses[tone],
      )}
    >
      <span className="font-semibold">{title}</span>
      {showMark && toneMarks[tone] && <span className="text-xs">{toneMarks[tone]}</span>}
      {detail && <span className="text-xs">{detail}</span>}
      {children}
    </div>
  );
}

function Arrow({ down = false }: { down?: boolean }) {
  return (
    <span aria-hidden className="self-center px-1 text-lg leading-none text-muted-foreground">
      {down ? "↓" : "→"}
    </span>
  );
}

const stageTone = (stage: ComparisonStage): NodeTone =>
  stage.status === "done"
    ? "done"
    : stage.status === "limited"
      ? "limited"
      : stage.status === "running"
        ? "running"
        : "waiting";

/** The Vibe-sec review as a flow, coloured only by recorded stage and check events. */
export function VibeSecPipelineDiagram({
  stages,
  checks,
  findings,
  reviewDone,
}: {
  stages: ReadonlyArray<ComparisonStage>;
  checks: ReadonlyArray<PipelineCheck>;
  findings: ReadonlyArray<C.ReviewFinding>;
  reviewDone: boolean;
}) {
  const reproduced = findings.filter((finding) => finding.evidenceState.startsWith("Reproduced"));
  return (
    <figure aria-label="Vibe-sec review flow" className="flex flex-col gap-2">
      <div className="flex flex-col items-stretch gap-1">
        <DiagramNode tone="plain" title="Change" detail="frozen snapshot · secrets masked" />
        {stages.map((stage) => (
          <div key={stage.key} className="flex flex-col items-stretch">
            <Arrow down />
            <DiagramNode
              key={`${stage.key}-${stage.status}`}
              tone={stageTone(stage)}
              title={stage.label}
              detail={
                stage.status === "limited" ? `(${stage.limitation ?? "unavailable"})` : stage.detail
              }
            >
              {stage.key === "investigation" && checks.length > 0 && (
                <ul aria-label="Managed checks" className="flex flex-wrap gap-1 pt-1">
                  {checks.map((check, index) => (
                    <li
                      key={`${check.key}-${check.status}`}
                      className={cn(
                        "rounded border px-1.5 py-0.5 text-xs",
                        "motion-safe:animate-review-diagram-in",
                        check.status === "ran"
                          ? "border-success/60"
                          : check.status === "limited"
                            ? "border-warning/60"
                            : "border-dashed border-border",
                      )}
                    >
                      container check {index + 1} ·{" "}
                      {check.status === "ran"
                        ? "ran"
                        : check.status === "limited"
                          ? `limited (${check.code ?? "unavailable"})`
                          : "requested"}
                    </li>
                  ))}
                </ul>
              )}
            </DiagramNode>
          </div>
        ))}
        <div className="flex flex-col items-stretch">
          <Arrow down />
          <DiagramNode
            key={`findings-${reviewDone}-${reproduced.length}`}
            tone={!reviewDone ? "waiting" : reproduced.length > 0 ? "done" : "plain"}
            title="Findings"
            detail={
              !reviewDone
                ? null
                : `${findings.length} recorded · ${reproduced.length} proven by an executed test`
            }
          />
        </div>
      </div>
      <figcaption className="text-xs text-muted-foreground">
        Each box reflects recorded review events. Checks run in throwaway containers with no network
        and no credentials.
      </figcaption>
    </figure>
  );
}

/** The plain review as a flow: the same change, one model call, text. */
export function PlainPipelineDiagram({ state }: { state: C.PlainBaseline["state"] | null }) {
  const tone: NodeTone =
    state === "finished"
      ? "done"
      : state === "running"
        ? "running"
        : state === "failed"
          ? "limited"
          : "waiting";
  return (
    <figure aria-label="Plain review flow" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-stretch gap-1">
        <DiagramNode tone="plain" title="Change" detail="diff and changed files" />
        <Arrow />
        <DiagramNode key={`plain-${tone}`} tone={tone} title="One model call" />
        <Arrow />
        <DiagramNode tone="plain" title="Text" detail="0 checks run" />
      </div>
      <figcaption className="text-xs text-muted-foreground">
        Same model and change; nothing is executed.
      </figcaption>
    </figure>
  );
}

const outcomeSymbol = (status: C.ReproducingTestOutcome["status"]) =>
  status === "passed" ? "✓" : "✗";

/** Before and after outcomes of the recorded reproducing test, one row each. */
export function ProofDiagram({ test }: { test: C.ReproducingTest }) {
  const caseName = test.onChange?.testName ?? test.onBase?.testName ?? null;
  const failure =
    test.onChange?.failureMessages.find((message) => message.length > 0) ??
    test.onBase?.failureMessages.find((message) => message.length > 0) ??
    null;
  const row = (label: string, outcome: C.ReproducingTestOutcome | null, meaning: string) => (
    <div className="flex flex-wrap items-stretch gap-1">
      <DiagramNode tone="plain" title={label} />
      <Arrow />
      {outcome ? (
        <DiagramNode
          tone={outcome.status === "passed" ? "done" : "failed"}
          title={`${outcomeSymbol(outcome.status)} ${outcome.status}`}
          detail={`${outcome.exitCode === null ? "" : `exit ${outcome.exitCode} · `}${meaning}`}
          showMark={false}
        />
      ) : (
        <DiagramNode tone="waiting" title="Not recorded" showMark={false} />
      )}
    </div>
  );
  return (
    <figure aria-label="Proof diagram" className="flex flex-col gap-2">
      <figcaption className="text-xs">
        Test the reviewer ran:{" "}
        <span className="font-medium">{caseName ?? "recorded test case"}</span>
      </figcaption>
      {row(
        "Before this change",
        test.onBase,
        test.onBase?.status === "passed" ? "requirement holds" : "as recorded",
      )}
      {row(
        "With this change",
        test.onChange,
        test.onChange?.status === "failed" ? "requirement broken" : "as recorded",
      )}
      {failure && (
        <p className="text-xs">
          Failing assertion: <code className="font-mono">{firstFailureLine(failure)}</code>
        </p>
      )}
      {test.missing.length > 0 && (
        <p className="text-xs">Not recorded: {test.missing.join("; ")}</p>
      )}
    </figure>
  );
}
