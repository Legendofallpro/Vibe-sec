import * as C from "@t3tools/contracts";

/**
 * Presents the external attempt separately from the source review. Nothing here can complete or
 * clean the review; an incomplete selected stage only keeps it partial.
 */
export function DeepSecurityStatus({ view }: { view: C.DeepSecurityJobView }) {
  const activity = view.attempts.length > 0 || view.handoffs.length > 0;
  if (!activity && view.availability === "disabled")
    return (
      <section aria-label="Deep security">
        <h3>Deep security</h3>
        <p>
          Deep security testing is off. No deep security attempt runs for this review, and no
          controls are shown.
        </p>
      </section>
    );
  if (!activity && view.availability === "unavailable")
    return (
      <section aria-label="Deep security">
        <h3>Deep security</h3>
        <p>
          Deep security status is unavailable. No deep security attempt is shown for this review.
        </p>
      </section>
    );
  if (!activity) return null;
  const incomplete = view.attempts.some((attempt) => C.deepSecurityStageIncomplete(attempt.state));
  return (
    <section aria-label="Deep security">
      <h3>Deep security</h3>
      <p>The source review state is shown separately from this optional deep security stage.</p>
      {view.availability === "disabled" && (
        <p>Deep security testing is off. Recorded attempts remain visible.</p>
      )}
      {view.availability === "unavailable" && (
        <p>Deep security availability could not be read. Recorded attempts remain visible.</p>
      )}
      {incomplete && (
        <p role="status">
          A selected deep security stage is incomplete; the review remains partial until it is
          resolved.
        </p>
      )}
      {view.attempts.length > 0 && (
        <ul aria-label="Deep security attempts">
          {view.attempts.map((attempt) => (
            <li key={attempt.attemptId}>
              Attempt {attempt.attemptId}: {attempt.state}. Capacity released:{" "}
              {attempt.capacityReleased ? "yes" : "no"}.
            </li>
          ))}
        </ul>
      )}
      {view.handoffs.map((handoff) => (
        <div key={handoff.attemptId}>
          <h4>
            Attempt {handoff.attemptId} · {handoff.activeState}
          </h4>
          <p>
            {handoff.outcome === "leads"
              ? `${handoff.leads.length} unverified lead(s). Replay is required before any finding.`
              : "No leads. This is not a clean result."}
          </p>
          <p>
            Mapped evidence:{" "}
            {handoff.observationIds.length > 0
              ? handoff.observationIds.join(", ")
              : "no observations recorded"}
            ; artifact {handoff.artifactId}.
          </p>
          <p>Limitations: {handoff.limitations.join(", ") || "none recorded"}.</p>
          {handoff.leads.length === 0 ? (
            <p>No unverified leads. This is not a clean result.</p>
          ) : (
            <ul aria-label="Unverified deep security leads">
              {handoff.leads.map((lead) => (
                <li
                  key={`${lead.method}:${lead.endpoint}:${lead.actor ?? ""}:${lead.excerptDigest}`}
                >
                  Unverified lead (agent-authored, not a finding): {lead.claim} [{lead.method}{" "}
                  {lead.endpoint} as {lead.actor ?? "unrecorded actor"}]
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  );
}
