import type * as C from "@t3tools/contracts";
import {
  BoxIcon,
  CpuIcon,
  FileDiffIcon,
  FileTextIcon,
  FlaskConicalIcon,
  GitCommitHorizontalIcon,
  ScaleIcon,
  SearchIcon,
  ShieldCheckIcon,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { cn } from "../lib/utils";
import type { ComparisonStage } from "./ComparisonView";
import { CheckOutcomeChips, type LiveCheck } from "./LiveActivity";
import { firstFailureLine } from "./ReproducingTestEvidence";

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
type IconComponent = ComponentType<{ className?: string }>;
const noOutcomeChecks: ReadonlyArray<LiveCheck> = [];

const toneClasses: Record<NodeTone, string> = {
  waiting: "border-dashed border-border bg-muted/20 text-muted-foreground",
  running: "border-info/60 bg-info/8",
  done: "border-success/55 bg-success/8",
  limited: "border-warning/60 bg-warning-surface",
  failed: "border-destructive/60 bg-destructive/10",
  plain: "border-border bg-card/85",
};

const tonePillClasses: Record<NodeTone, string> = {
  waiting: "border-border bg-muted text-muted-foreground",
  running: "border-info/30 bg-info/15 text-info-foreground",
  done: "border-success/30 bg-success/15 text-success-foreground",
  limited: "border-warning/35 bg-warning/15 text-warning-foreground",
  failed: "border-destructive/30 bg-destructive/15 text-destructive-foreground",
  plain: "border-border bg-muted text-muted-foreground",
};

const toneIconClasses: Record<NodeTone, string> = {
  waiting: "text-muted-foreground",
  running: "text-info-foreground",
  done: "text-success-foreground",
  limited: "text-warning-foreground",
  failed: "text-destructive-foreground",
  plain: "text-muted-foreground",
};

const connectorToneClasses: Record<NodeTone, string> = {
  waiting: "text-muted-foreground/45",
  running: "text-info/80",
  done: "text-success/75",
  limited: "text-warning/80",
  failed: "text-destructive/75",
  plain: "text-muted-foreground/60",
};

const toneMarks: Record<NodeTone, string> = {
  waiting: "waiting",
  running: "running",
  done: "done",
  limited: "limited",
  failed: "",
  plain: "",
};

const stageIcons: Record<C.ReviewRole, IconComponent> = {
  discovery: SearchIcon,
  investigation: FlaskConicalIcon,
  challenge: ScaleIcon,
  reporting: FileTextIcon,
};

/**
 * A diagram node. Its key includes the tone, so a state change remounts it and plays the
 * one-shot entrance once; nothing loops, and reduced-motion users see no animation.
 */
function DiagramNode({
  tone,
  title,
  detail,
  icon: Icon,
  showMark = true,
  children,
}: {
  tone: NodeTone;
  title: string;
  detail?: string | null;
  icon?: IconComponent;
  showMark?: boolean;
  children?: ReactNode;
}) {
  const mark = showMark ? toneMarks[tone] : "";
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-lg border px-3 py-2.5 shadow-xs transition-colors duration-500",
        "motion-safe:animate-review-diagram-in",
        toneClasses[tone],
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-foreground sm:text-sm">
          {Icon && <Icon className={cn("size-3.5 shrink-0", toneIconClasses[tone])} />}
          <span>{title}</span>
        </span>
        {mark && (
          <span
            className={cn(
              "shrink-0 rounded-full border px-2 py-0.5 text-2xs leading-none font-medium",
              tonePillClasses[tone],
            )}
          >
            {mark}
          </span>
        )}
      </div>
      {detail && <span className="text-xs text-muted-foreground tabular-nums">{detail}</span>}
      {children}
    </div>
  );
}

function VerticalConnector({ tone }: { tone: NodeTone }) {
  return (
    <div aria-hidden="true" className="flex justify-center py-0.5">
      <svg viewBox="0 0 16 20" fill="none" className={cn("h-5 w-4", connectorToneClasses[tone])}>
        <line
          x1="8"
          y1="0"
          x2="8"
          y2="14"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray={tone === "waiting" ? "2.5 2.5" : undefined}
        />
        <path
          d="M4.5 11.5L8 16L11.5 11.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function HorizontalConnector({ tone }: { tone: NodeTone }) {
  return (
    <div aria-hidden="true" className="flex items-center justify-center">
      <svg
        viewBox="0 0 24 16"
        fill="none"
        className={cn("h-4 w-6 shrink-0", connectorToneClasses[tone])}
      >
        <line
          x1="0"
          y1="8"
          x2="18"
          y2="8"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeDasharray={tone === "waiting" ? "2.5 2.5" : undefined}
        />
        <path
          d="M15.5 4.5L20 8L15.5 11.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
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
  outcomeChecks = noOutcomeChecks,
  findings,
  reviewDone,
}: {
  stages: ReadonlyArray<ComparisonStage>;
  checks: ReadonlyArray<PipelineCheck>;
  outcomeChecks?: ReadonlyArray<LiveCheck> | undefined;
  findings: ReadonlyArray<C.ReviewFinding>;
  reviewDone: boolean;
}) {
  const reproduced = findings.filter((finding) => finding.evidenceState.startsWith("Reproduced"));
  const findingsTone: NodeTone = !reviewDone ? "waiting" : reproduced.length > 0 ? "done" : "plain";
  return (
    <figure aria-label="Vibe-sec review flow" className="flex flex-col gap-2">
      <div className="flex flex-col items-stretch rounded-lg border border-border/70 bg-muted/15 p-3">
        <DiagramNode
          tone="plain"
          icon={GitCommitHorizontalIcon}
          title="Change"
          detail="frozen snapshot · secrets masked"
        />
        {stages.map((stage) => {
          const tone = stageTone(stage);
          return (
            <div key={stage.key} className="flex flex-col items-stretch">
              <VerticalConnector tone={tone} />
              <DiagramNode
                key={`${stage.key}-${stage.status}`}
                tone={tone}
                icon={stageIcons[stage.key]}
                title={stage.label}
                detail={
                  stage.status === "limited"
                    ? `(${stage.limitation ?? "unavailable"})`
                    : stage.detail
                }
              >
                {stage.key === "investigation" && checks.length > 0 && (
                  <ul
                    aria-label="Managed checks"
                    className="mt-1 ml-1.5 flex flex-wrap gap-1.5 border-l-2 border-border/70 pl-3"
                  >
                    {checks.map((check, index) => (
                      <li
                        key={`${check.key}-${check.status}`}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium",
                          "motion-safe:animate-review-diagram-in",
                          check.status === "ran"
                            ? "border-success/45 bg-success/12 text-success-foreground"
                            : check.status === "limited"
                              ? "border-warning/50 bg-warning-surface text-warning-foreground"
                              : "border-dashed border-border bg-background/60 text-muted-foreground",
                        )}
                      >
                        <BoxIcon className="size-3 shrink-0" />
                        <span>
                          container check {index + 1} ·{" "}
                          {check.status === "ran"
                            ? "ran"
                            : check.status === "limited"
                              ? `limited (${check.code ?? "unavailable"})`
                              : "requested"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {stage.key === "investigation" && outcomeChecks.length > 0 && (
                  <CheckOutcomeChips checks={outcomeChecks} />
                )}
              </DiagramNode>
            </div>
          );
        })}
        <div className="flex flex-col items-stretch">
          <VerticalConnector tone={findingsTone} />
          <DiagramNode
            key={`findings-${reviewDone}-${reproduced.length}`}
            tone={findingsTone}
            icon={ShieldCheckIcon}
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
      <div className="flex flex-col items-stretch rounded-lg border border-border/70 bg-muted/15 p-3">
        <DiagramNode
          tone="plain"
          icon={FileDiffIcon}
          title="Change"
          detail="diff and changed files"
        />
        <VerticalConnector tone={tone} />
        <DiagramNode key={`plain-${tone}`} tone={tone} icon={CpuIcon} title="One model call" />
        <VerticalConnector tone="plain" />
        <DiagramNode tone="plain" icon={FileTextIcon} title="Text" detail="0 checks run" />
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
  const row = (label: string, outcome: C.ReproducingTestOutcome | null, meaning: string) => {
    const outcomeTone: NodeTone = !outcome
      ? "waiting"
      : outcome.status === "passed"
        ? "done"
        : "failed";
    return (
      <div className="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[auto_auto_minmax(0,1fr)] sm:gap-2">
        <DiagramNode tone="plain" title={label} />
        <HorizontalConnector tone={outcomeTone} />
        {outcome ? (
          <DiagramNode
            tone={outcomeTone}
            title={`${outcomeSymbol(outcome.status)} ${outcome.status}`}
            detail={`${outcome.exitCode === null ? "" : `exit ${outcome.exitCode} · `}${meaning}`}
            showMark={false}
          />
        ) : (
          <DiagramNode tone="waiting" title="Not recorded" showMark={false} />
        )}
      </div>
    );
  };
  return (
    <figure
      aria-label="Proof diagram"
      className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-3"
    >
      <figcaption className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <FlaskConicalIcon className="mt-0.5 size-3.5 shrink-0 text-success-foreground" />
        <span>
          Test the reviewer ran:{" "}
          <span className="font-medium text-foreground">{caseName ?? "recorded test case"}</span>
        </span>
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
        <p className="rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-xs break-words">
          <span className="font-medium text-destructive-foreground">Failing assertion: </span>
          <code className="font-mono text-foreground">{firstFailureLine(failure)}</code>
        </p>
      )}
      {test.missing.length > 0 && (
        <p className="text-xs text-muted-foreground">Not recorded: {test.missing.join("; ")}</p>
      )}
    </figure>
  );
}
