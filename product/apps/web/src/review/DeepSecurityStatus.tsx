import * as C from "@t3tools/contracts";
import { Badge } from "~/components/ui/badge";
import { Switch } from "~/components/ui/switch";

/** Renders the server-derived reasons. A client never adds, removes or invents one. */
function DeepSecurityRequirements({
  requirements,
}: {
  requirements: ReadonlyArray<C.DeepSecurityRequirement>;
}) {
  if (requirements.length === 0) return null;
  return (
    <div>
      <p>Deep security is unavailable because these requirements are unmet:</p>
      <ul aria-label="Unmet deep security requirements">
        {requirements.map((requirement) => (
          <li key={requirement.code}>
            {requirement.message} <span>({requirement.code})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The owner settings view. The option stays non-selectable while the server reports any unmet
 * requirement; ordinary source review is unaffected.
 */
export function DeepSecuritySettingsOption({
  status,
  unavailable = false,
}: {
  status: C.DeepSecuritySettingsStatus | null;
  unavailable?: boolean;
}) {
  const requirements = status?.unmetRequirements ?? [];
  const selectable = status !== null && status.ready && requirements.length === 0;
  return (
    <section aria-label="Deep security settings">
      <h3>Deep security</h3>
      <div className="flex items-center gap-2">
        <Switch aria-label="PentAGI deep security worker" checked={false} disabled={!selectable} />
        <span>PentAGI deep security worker</span>
        <Badge variant={selectable ? "success" : "warning"}>
          {selectable ? "Available" : "Unavailable"}
        </Badge>
      </div>
      <p>
        This option cannot be selected in this preview. Ordinary source review, findings and
        automatic feedback remain available.
      </p>
      {unavailable && (
        <p role="status">Deep security availability could not be read from this server.</p>
      )}
      {status && <DeepSecurityRequirements requirements={requirements} />}
    </section>
  );
}

/**
 * Presents the external attempt separately from the source review. Nothing here can complete or
 * clean the review; an incomplete selected stage only keeps it partial.
 */
export function DeepSecurityStatus({ view }: { view: C.DeepSecurityJobView }) {
  const activity = view.attempts.length > 0 || view.handoffs.length > 0;
  const requirements = view.unmetRequirements ?? [];
  if (!activity && view.availability === "disabled")
    return (
      <section aria-label="Deep security">
        <h3>Deep security</h3>
        <p>
          Deep security testing is off. No deep security attempt runs for this review, and no
          controls are shown.
        </p>
        <DeepSecurityRequirements requirements={requirements} />
        <p>Ordinary source review remains available without deep security testing.</p>
      </section>
    );
  if (!activity && view.availability === "unavailable")
    return (
      <section aria-label="Deep security">
        <h3>Deep security</h3>
        <p>
          Deep security status is unavailable. No deep security attempt is shown for this review.
        </p>
        <DeepSecurityRequirements requirements={requirements} />
        <p>Ordinary source review remains available without deep security testing.</p>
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
      {view.availability !== "ready" && (
        <>
          <DeepSecurityRequirements requirements={requirements} />
          <p>Ordinary source review remains available without deep security testing.</p>
        </>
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
