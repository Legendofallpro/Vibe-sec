import type * as C from "@t3tools/contracts";
import { ProtectionEvidence } from "./ProtectionEvidence";
import { ReproducingTestEvidence } from "./ReproducingTestEvidence";

const applicabilityLabel: Record<C.FindingApplicability, string> = {
  current: "Current",
  historical: "Historical",
  unknown: "Unknown applicability",
};

const decisionLabel = (decision: C.FindingDecision) =>
  `Severity ${decision.severity}; evidence: ${decision.evidenceState}`;

/**
 * Automatic findings stay grouped by the server's finding identity. One identity renders once even
 * when later runs repeat the same decision, and a dismissal or correction never replaces the
 * recorded evidence label.
 */
export function AutomaticFeedback({
  repositoryId,
  findings,
}: {
  repositoryId: string;
  findings: ReadonlyArray<C.FindingView>;
}) {
  const unique = [...new Map(findings.map((finding) => [finding.id, finding])).values()];
  const current = unique.filter((finding) => finding.applicability === "current");
  const history = unique.filter((finding) => finding.applicability !== "current");
  return (
    <section aria-label="Automatic feedback">
      <h3>Automatic feedback for {repositoryId}</h3>
      <p>
        Current labels require applicable recorded evidence. Historical and unknown results stay
        visible and are never counted as current findings.
      </p>
      <section aria-label="Current findings">
        <h4>Current findings ({current.length})</h4>
        {current.length === 0 ? (
          <p>No current findings.</p>
        ) : (
          <ul>
            {current.map((finding) => (
              <FindingEntry key={finding.id} finding={finding} />
            ))}
          </ul>
        )}
      </section>
      <section aria-label="Finding history">
        <h4>History ({history.length})</h4>
        {history.length === 0 ? (
          <p>No historical findings.</p>
        ) : (
          <ul>
            {history.map((finding) => (
              <FindingEntry key={finding.id} finding={finding} />
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}

function FindingEntry({ finding }: { finding: C.FindingView }) {
  const latest = finding.revisions.at(-1);
  const recorded = finding.currentDecision ?? latest?.decision ?? null;
  const corrections = finding.revisions.flatMap((revision) =>
    revision.reason === null ? [] : [revision.reason],
  );
  return (
    <li data-finding-id={finding.id}>
      <h5>{finding.id}</h5>
      <p>{applicabilityLabel[finding.applicability]}</p>
      <p aria-label="Finding status">{finding.dismissed ? "Dismissed" : "Not dismissed"}</p>
      <p aria-label="Recorded evidence">
        {recorded === null
          ? "No recorded decision."
          : finding.currentDecision === null
            ? `No current decision; last recorded evidence: ${decisionLabel(recorded)}`
            : `Current decision: ${decisionLabel(recorded)}`}
      </p>
      <p>
        {finding.revisions.length} recorded{" "}
        {finding.revisions.length === 1 ? "revision" : "revisions"}
      </p>
      {corrections.map((reason) => (
        <p key={reason} aria-label="Correction">
          Correction: {reason}
        </p>
      ))}
      {finding.relatedFindingIds.length > 0 && (
        <p>Related findings: {finding.relatedFindingIds.join(", ")}</p>
      )}
      {finding.reproducingTest && <ReproducingTestEvidence test={finding.reproducingTest} />}
      {finding.protection && <ProtectionEvidence protection={finding.protection} />}
    </li>
  );
}
