import type * as C from "@t3tools/contracts";
import { CheckCircle2Icon, CheckIcon, CopyIcon, FlaskConicalIcon, XCircleIcon } from "lucide-react";
import { useRef } from "react";
import { Button } from "~/components/ui/button";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
  showAnchoredCopySuccessToast,
} from "~/components/ui/anchoredCopyToast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";

const outcomeLabel = (
  outcome: C.ReproducingTestOutcome | null,
  when: "change" | "base",
): string => {
  if (!outcome) return "Not recorded.";
  const status = outcome.status === "failed" ? "Failed" : "Passed";
  const where = when === "change" ? "on this change" : "on the base snapshot";
  return `${status} ${where}${outcome.exitCode === null ? "" : ` (exit code ${outcome.exitCode})`}. Case: ${outcome.testName}.`;
};

export const firstFailureLine = (message: string): string => message.split("\n").at(0) ?? message;

function CodeBlock({
  children,
  label,
  className,
}: {
  children: string;
  label?: string;
  className?: string;
}) {
  return (
    <pre
      aria-label={label}
      className={cn(
        "overflow-x-auto rounded-md border border-border bg-muted/25 p-3 font-mono text-xs leading-relaxed text-foreground",
        className,
      )}
    >
      <code>{children}</code>
    </pre>
  );
}

function CopyTestSourceButton({ text }: { text: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onCopy: () => showAnchoredCopySuccessToast(ref),
    onError: (error: Error) => showAnchoredCopyErrorToast(ref, error),
    timeout: ANCHORED_COPY_TOAST_TIMEOUT_MS,
  });
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label="Copy test source"
            disabled={isCopied}
            onClick={() => copyToClipboard(text)}
            ref={ref}
            size="xs"
            variant="outline"
          />
        }
      >
        {isCopied ? <CheckIcon className="size-3 text-primary" /> : <CopyIcon className="size-3" />}
        {isCopied ? "Copied" : "Copy test source"}
      </TooltipTrigger>
      <TooltipPopup>
        <p>Copy test source</p>
      </TooltipPopup>
    </Tooltip>
  );
}

const outcomeCardClasses = (outcome: C.ReproducingTestOutcome | null) =>
  !outcome
    ? "border-border bg-muted/25 text-muted-foreground"
    : outcome.status === "failed"
      ? "border-destructive/40 bg-destructive/8 text-foreground"
      : "border-success/45 bg-success/8 text-foreground";

/**
 * Shows only the check the engine actually ran for a reproduced decision. The server supplies the
 * exact recorded overlay source and both outcomes; a missing piece is stated, never inferred.
 */
export function ReproducingTestEvidence({ test }: { test: C.ReproducingTest }) {
  return (
    <section
      aria-label="Reproducing test"
      className="mt-2 flex flex-col gap-3 rounded-lg border border-border bg-background/70 p-4"
    >
      <div className="flex items-center gap-2 border-b border-border/60 pb-2">
        <FlaskConicalIcon aria-hidden="true" className="size-4 shrink-0 text-success-foreground" />
        <h6 className="text-sm font-semibold text-foreground">
          Test the reviewer ran — fails on this change, passes before it
        </h6>
      </div>
      <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
        <p className="font-mono text-foreground/90">Test path: {test.testPath ?? "not recorded"}</p>
        {test.runtime ? (
          <p>
            Runtime: Node {test.runtime.nodeVersion ?? "not recorded"}, Vitest{" "}
            {test.runtime.vitestVersion ?? "not recorded"}
            {test.runtime.command ? ` · ${test.runtime.command.join(" ")}` : ""}
          </p>
        ) : (
          <p>Command and runtime: not recorded.</p>
        )}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div
          className={cn(
            "flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
            outcomeCardClasses(test.onChange),
          )}
        >
          {test.onChange?.status === "failed" && (
            <XCircleIcon
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 text-destructive-foreground"
            />
          )}
          {test.onChange?.status === "passed" && (
            <CheckCircle2Icon
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 text-success-foreground"
            />
          )}
          <p aria-label="Outcome on this change" className="leading-snug">
            {outcomeLabel(test.onChange, "change")}
          </p>
        </div>
        <div
          className={cn(
            "flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
            outcomeCardClasses(test.onBase),
          )}
        >
          {test.onBase?.status === "passed" && (
            <CheckCircle2Icon
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 text-success-foreground"
            />
          )}
          {test.onBase?.status === "failed" && (
            <XCircleIcon
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 text-destructive-foreground"
            />
          )}
          <p aria-label="Outcome on the base snapshot" className="leading-snug">
            {outcomeLabel(test.onBase, "base")}
          </p>
        </div>
      </div>
      {test.onChange?.failureMessages.map((message) => (
        <p
          key={message}
          aria-label="Failing assertion"
          className="rounded-md border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs break-words text-foreground"
        >
          Failing assertion:{" "}
          <code className="font-mono text-xs text-foreground">{firstFailureLine(message)}</code>
        </p>
      ))}
      {test.missing.length > 0 && (
        <div className="rounded-md border border-warning/40 bg-warning-surface px-3 py-2 text-xs">
          <p className="font-medium text-warning-foreground">Not recorded</p>
          <ul aria-label="Reproducing test missing evidence" className="mt-1 list-disc pl-4">
            {test.missing.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      {test.testSource === null ? (
        <p className="text-xs text-muted-foreground">
          Recorded test source: withheld or unavailable.
        </p>
      ) : (
        <div className="flex flex-col">
          <div className="flex items-center justify-between gap-2 rounded-t-md border border-b-0 border-border bg-muted/40 px-3 py-1.5">
            <p className="text-xs font-medium text-muted-foreground">
              Recorded test source (secrets masked)
            </p>
            <CopyTestSourceButton text={test.testSource} />
          </div>
          <CodeBlock label="Recorded test source" className="rounded-t-none rounded-b-md">
            {test.testSource}
          </CodeBlock>
        </div>
      )}
      {test.onChange && test.onChange.failureMessages.length > 0 && (
        <details className="rounded-md border border-border/70 bg-muted/15 px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium text-foreground">
            Full failure output
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            {test.onChange.failureMessages.map((message) => (
              <CodeBlock key={message} label="Full failure output">
                {message}
              </CodeBlock>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
