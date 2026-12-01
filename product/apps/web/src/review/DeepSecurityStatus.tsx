import * as C from "@t3tools/contracts";
import { useRef, useState } from "react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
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

const deepSecurityPurpose =
  "An optional security tester attacks a throwaway copy of your app and its findings are replayed before anything is called proven.";

function credentialLabel(status: C.DeepSecuritySettingsStatus) {
  if (status.credential === "stored") return "Token stored";
  if (status.credential === "none") return "No token";
  return "Token status unavailable";
}

/**
 * The owner form. The switch stays non-selectable while the server reports any unmet requirement
 * and the setting is off; an owner can always save it off or remove the stored token.
 */
function DeepSecuritySettingsForm({
  initial,
  unavailable,
  save,
}: {
  initial: C.DeepSecuritySettingsStatus;
  unavailable: boolean;
  save: (edit: C.DeepSecuritySettingsEdit) => Promise<C.DeepSecuritySettingsStatus>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [status, setStatus] = useState(initial);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const requirements = status.unmetRequirements ?? [];
  const blockedFromEnabling = requirements.length > 0 && !enabled;

  const persist = async (removeToken = false) => {
    const element = form.current;
    if (!element) return;
    const data = new FormData(element);
    const address = String(data.get("baseUrl") ?? "").trim();
    const typedToken = String(data.get("token") ?? "");
    const edit: C.DeepSecuritySettingsEdit = {
      enabled,
      baseUrl: address === "" ? null : address,
      ...(removeToken ? { token: null } : typedToken === "" ? {} : { token: typedToken }),
    };
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await save(edit);
      setStatus(saved);
      setEnabled(saved.enabled);
      (element.elements.namedItem("baseUrl") as HTMLInputElement).value = saved.baseUrl ?? "";
      (element.elements.namedItem("token") as HTMLInputElement).value = "";
      setNotice("Saved deep security settings.");
    } catch {
      // Keep the owner's unsaved values so they can correct the address or token and retry.
      setError(
        "Deep security settings could not be saved. Check owner access and the service address.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Deep security settings">
      <h3>Deep security</h3>
      <p>{deepSecurityPurpose}</p>
      {unavailable && (
        <p role="status">Deep security availability could not be read from this server.</p>
      )}
      <form
        ref={form}
        aria-label="Save deep security settings"
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void persist();
        }}
      >
        <fieldset disabled={busy} className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Switch
              aria-label="PentAGI deep security worker"
              checked={enabled}
              disabled={busy || blockedFromEnabling}
              onCheckedChange={(next) => setEnabled(Boolean(next))}
            />
            <span>PentAGI deep security worker</span>
            <Badge variant={status.ready ? "success" : "warning"}>
              {status.ready ? "Available" : "Unavailable"}
            </Badge>
          </div>
          <label>
            Service address
            <Input
              name="baseUrl"
              type="url"
              defaultValue={status.baseUrl ?? ""}
              placeholder="http://pentagi.internal:8080"
            />
          </label>
          <label>
            Token
            <Input nativeInput name="token" type="password" autoComplete="off" />
          </label>
          <p>{credentialLabel(status)}</p>
          <Button
            type="button"
            variant="outline"
            disabled={busy || status.credential !== "stored"}
            onClick={() => void persist(true)}
          >
            Remove stored token
          </Button>
        </fieldset>
        <Button type="submit" disabled={busy}>
          Save deep security settings
        </Button>
      </form>
      {status.appliesOn === "restart" && <p>Applies after the next restart.</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <DeepSecurityRequirements requirements={requirements} />
    </section>
  );
}

/**
 * The owner settings view. The option stays non-selectable while the server reports any unmet
 * requirement; ordinary source review is unaffected.
 */
export function DeepSecuritySettingsOption({
  status,
  unavailable = false,
  save,
}: {
  status: C.DeepSecuritySettingsStatus | null;
  unavailable?: boolean;
  save: (edit: C.DeepSecuritySettingsEdit) => Promise<C.DeepSecuritySettingsStatus>;
}) {
  if (!status)
    return (
      <section aria-label="Deep security settings">
        <h3>Deep security</h3>
        <p>{deepSecurityPurpose}</p>
        {unavailable && (
          <p role="status">Deep security availability could not be read from this server.</p>
        )}
      </section>
    );
  return <DeepSecuritySettingsForm initial={status} unavailable={unavailable} save={save} />;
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
