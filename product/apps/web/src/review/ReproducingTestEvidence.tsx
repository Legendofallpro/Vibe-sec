import type * as C from "@t3tools/contracts";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useRef } from "react";
import { Button } from "~/components/ui/button";
import {
  ANCHORED_COPY_TOAST_TIMEOUT_MS,
  showAnchoredCopyErrorToast,
  showAnchoredCopySuccessToast,
} from "~/components/ui/anchoredCopyToast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";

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

function CodeBlock({ children, label }: { children: string; label?: string }) {
  return (
    <pre aria-label={label} className="overflow-x-auto rounded-md border p-3 font-mono text-xs">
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

/**
 * Shows only the check the engine actually ran for a reproduced decision. The server supplies the
 * exact recorded overlay source and both outcomes; a missing piece is stated, never inferred.
 */
export function ReproducingTestEvidence({ test }: { test: C.ReproducingTest }) {
  return (
    <section aria-label="Reproducing test">
      <h6>Test the reviewer ran — fails on this change, passes before it</h6>
      <p>Test path: {test.testPath ?? "not recorded"}</p>
      <p aria-label="Outcome on this change">{outcomeLabel(test.onChange, "change")}</p>
      <p aria-label="Outcome on the base snapshot">{outcomeLabel(test.onBase, "base")}</p>
      {test.onChange?.failureMessages.map((message) => (
        <p key={message} aria-label="Failing assertion">
          Failing assertion: <code className="font-mono text-xs">{firstFailureLine(message)}</code>
        </p>
      ))}
      {test.runtime ? (
        <p>
          Runtime: Node {test.runtime.nodeVersion ?? "not recorded"}, Vitest{" "}
          {test.runtime.vitestVersion ?? "not recorded"}
          {test.runtime.command ? ` · ${test.runtime.command.join(" ")}` : ""}
        </p>
      ) : (
        <p>Command and runtime: not recorded.</p>
      )}
      {test.missing.length > 0 && (
        <div>
          <p>Not recorded</p>
          <ul aria-label="Reproducing test missing evidence">
            {test.missing.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      )}
      {test.testSource === null ? (
        <p>Recorded test source: withheld or unavailable.</p>
      ) : (
        <div>
          <div className="flex items-center justify-between gap-2">
            <p>Recorded test source (secrets masked)</p>
            <CopyTestSourceButton text={test.testSource} />
          </div>
          <CodeBlock label="Recorded test source">{test.testSource}</CodeBlock>
        </div>
      )}
      {test.onChange && test.onChange.failureMessages.length > 0 && (
        <details>
          <summary>Full failure output</summary>
          {test.onChange.failureMessages.map((message) => (
            <CodeBlock key={message} label="Full failure output">
              {message}
            </CodeBlock>
          ))}
        </details>
      )}
    </section>
  );
}
