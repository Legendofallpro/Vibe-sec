import * as C from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Schema } from "effect";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { randomUUID } from "../lib/utils";
import { useEnvironments } from "../state/environments";
import { ComparisonView } from "./ComparisonView";
import { ReviewClient, readProviderReviewAttempts } from "./ReviewClient";
import { DeepSecurityStatus } from "./DeepSecurityStatus";
import { ReproducingTestEvidence } from "./ReproducingTestEvidence";
import { ReviewMarkdown } from "./ReviewMarkdown";
import { SecurityCoverage } from "./SecurityCoverage";

export { ReviewMarkdown };

type SavedRoute = C.SavedReviewProfile["routes"]["discovery"];
const terminalStates = new Set(["completed", "partial", "cancelled", "failed", "interrupted"]);
const text = (form: FormData, field: string) => String(form.get(field) ?? "");
const decodeCreateInput = Schema.decodeUnknownSync(C.CreateReviewInput);
const isReportObject = Schema.is(C.JsonObject);
const hashText = async (value: string) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

/** Candidate descriptions supplement, but never override, the recorded finding decisions. */
function readReportFacts(report: C.ReviewExport | null) {
  const facts = {
    descriptions: new Map<string, { claim: string; location: string }>(),
    missingWork: [] as string[],
  };
  if (report?.format !== "json") return facts;
  try {
    const decoded: unknown = JSON.parse(report.content);
    if (!isReportObject(decoded)) return facts;
    const body = isReportObject(decoded.report) ? decoded.report : decoded;
    if (Array.isArray(body.missingWork))
      facts.missingWork = body.missingWork.filter(
        (entry): entry is string => typeof entry === "string",
      );
    if (!Array.isArray(body.findings)) return facts;
    for (const entry of body.findings) {
      if (!isReportObject(entry) || !isReportObject(entry.candidate)) continue;
      const candidate = entry.candidate;
      if (typeof candidate.id !== "string" || typeof candidate.claim !== "string") continue;
      facts.descriptions.set(candidate.id, {
        claim: candidate.claim,
        location:
          typeof candidate.path === "string"
            ? `${candidate.path}${typeof candidate.line === "number" ? `:${candidate.line}` : ""}`
            : "",
      });
    }
  } catch {
    // Legacy and Markdown exports can have no structured candidate descriptions.
  }
  return facts;
}

/** Tokens are provider observations, not an internal request count or a bill. */
function ProviderAttemptSummary({ report }: { report: C.ReviewExport }) {
  const attempts = readProviderReviewAttempts(report);
  const factText = (record: C.JsonObject, key: string) => {
    const value = record[key];
    return typeof value === "string" || typeof value === "number" ? String(value) : "unknown";
  };
  if (!attempts.length) return null;
  return (
    <section aria-label="Recorded T3 provider attempts">
      <h3>Recorded T3 provider attempts</h3>
      <p>
        The provider reports token counts. Internal request counts and cost are unknown. Scanner
        leads require investigation and validated evidence before they can support a finding.
      </p>
      {attempts.map((attempt) => {
        const facts = attempt.providerReview;
        const recorded = isReportObject(facts) ? facts : null;
        return (
          <div key={`${factText(attempt, "taskId")}:${factText(attempt, "attemptId")}`}>
            <p>
              Task {factText(attempt, "taskId")} · attempt {factText(attempt, "attemptId")} ·{" "}
              {factText(attempt, "state")} · connection {factText(attempt, "connectionId")} ·
              requested model {factText(attempt, "requestedModel")}
            </p>
            {recorded ? (
              <>
                <p>
                  Instance {factText(recorded, "providerInstanceId")} · driver{" "}
                  {factText(recorded, "driver")} · observed model{" "}
                  {factText(recorded, "actualModel")} · runtime{" "}
                  {factText(recorded, "observedRuntimeVersion")}
                </p>
                <p>
                  Review configuration {factText(recorded, "reviewProfileId")} · bridge{" "}
                  {factText(recorded, "bridgeVersion")}
                </p>
                <p>
                  Native dispatches: {factText(recorded, "dispatchCount")}. Reported input tokens:{" "}
                  {factText(recorded, "inputTokens")}; reported output tokens:{" "}
                  {factText(recorded, "outputTokens")}. Internal requests:{" "}
                  {factText(recorded, "internalRequests")}; cost: {factText(recorded, "cost")}.
                </p>
                <p>
                  Owned session: {factText(recorded, "ownedSession")}; pending owned work:{" "}
                  {factText(recorded, "pendingOwnedWork")}; tool admission:{" "}
                  {factText(recorded, "toolAdmission")}; tools: {factText(recorded, "toolsDrained")}
                  .
                </p>
                <p>
                  Remote stop: {factText(recorded, "remoteStop")}; detached descendants:{" "}
                  {factText(recorded, "descendants")}. The app records closure of its owned session
                  and tools. Remote work and detached processes may continue.
                </p>
              </>
            ) : (
              <p>
                T3 provider facts were not recorded. Dispatches, reported tokens, internal requests,
                cost and closure remain unknown.
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** React presents recorded engine facts; it never derives evidence labels or stores a browser ledger. */
export function ReviewPage({ client, reviewId }: { client: ReviewClient; reviewId?: C.ReviewId }) {
  const [startProfile, setStartProfile] = useState<{
    profile: C.SavedReviewProfile;
    connections: ReadonlyArray<C.PublicReviewConnection>;
  } | null>(null);
  const profileRequest = useRef(0);
  const [history, setHistory] = useState<C.ReviewPageResult>({ jobs: [], nextCursor: null });
  const [selected, setSelected] = useState<C.ReviewId | null>(reviewId ?? null);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Synchronize selection with the router's review id.
    setSelected(reviewId ?? null);
  }, [reviewId]);
  const [job, setJob] = useState<C.ReviewJob | null>(null);
  const [preparation, setPreparation] = useState<C.SecretPreparationSummaryV1 | null>(null);
  const [findings, setFindings] = useState<ReadonlyArray<C.ReviewFinding>>([]);
  const [coverage, setCoverage] = useState<C.SecurityCoverageView | null>(null);
  const [deepSecurity, setDeepSecurity] = useState<C.DeepSecurityJobView | null>(null);
  const [deepSecurityUnavailable, setDeepSecurityUnavailable] = useState(false);
  const [events, setEvents] = useState<ReadonlyArray<C.ReviewEvent>>([]);
  const [report, setReport] = useState<C.ReviewExport | null>(null);
  // Export previews cannot replace the canonical JSON used for finding and provider facts.
  const [exportPreview, setExportPreview] = useState<C.ReviewExport | null>(null);
  const displayedReport = exportPreview ?? report;
  const reportFacts = useMemo(() => readReportFacts(report), [report]);
  const findingDescriptions = reportFacts.descriptions;
  const [artifact, setArtifact] = useState<C.PublicReviewArtifact | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retained, setRetained] = useState(false);
  const [reconnect, setReconnect] = useState(0);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const pending = useRef<{ client: ReviewClient; input: C.CreateReviewInput; key: string } | null>(
    null,
  );
  const lastSequence = useRef(0);
  const generation = useRef(0);
  const viewGeneration = useRef(0);
  const connectionGeneration = useRef(0);
  useLayoutEffect(() => {
    connectionGeneration.current++;
    pending.current = null;
    profileRequest.current++;
    // oxlint-disable-next-line react/set-state-in-effect -- Clear the previous client's private view before painting the new connection.
    setStartProfile(null);
    setHistory({ jobs: [], nextCursor: null });
    setBusy(false);
    setRetained(false);
    return () => {
      connectionGeneration.current++;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Client identity is the authority boundary for this reset.
  }, [client]);
  const reportError = useCallback((cause: unknown, view: number, connection: number) => {
    if (view === viewGeneration.current && connection === connectionGeneration.current)
      setError(cause instanceof Error ? cause.message : "Review request unavailable.");
  }, []);
  const refreshHistory = useCallback(async () => {
    const connection = connectionGeneration.current;
    const view = viewGeneration.current;
    try {
      const page = await client.list();
      if (connection === connectionGeneration.current) setHistory(page);
    } catch (cause) {
      reportError(cause, view, connection);
    }
  }, [client, reportError]);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Load history from the external review service after connecting.
    void refreshHistory();
  }, [refreshHistory]);
  // Replay can deliver hundreds of events before one snapshot request completes. Coalesce
  // within the current view/connection only: StrictMode can remount effects with the same client.
  const refreshFlight = useRef<{
    reviewId: C.ReviewId;
    view: number;
    connection: number;
    pending: boolean;
    promise: Promise<void>;
  } | null>(null);
  const refresh = useCallback(
    (id: C.ReviewId): Promise<void> => {
      const view = viewGeneration.current;
      const connection = connectionGeneration.current;
      const active = refreshFlight.current;
      if (active?.reviewId === id && active.view === view && active.connection === connection) {
        active.pending = true;
        return active.promise;
      }
      const flight = { reviewId: id, view, connection, pending: false, promise: Promise.resolve() };
      refreshFlight.current = flight;
      const load = async () => {
        do {
          flight.pending = false;
          const current = ++generation.current;
          try {
            // Start the optional external read alongside the core reads so a UI barrier covers it.
            const recordedDeep = client.deepSecurity(id).then(
              (value) => ({ value, unavailable: false as const }),
              () => ({ value: null, unavailable: true as const }),
            );
            const [inspected, decisions, exported, prepared] = await Promise.all([
              client.inspect(id),
              client.findings(id),
              client.export(id, "json"),
              client.secretPreparation(id),
            ]);
            const recordedCoverage =
              inspected.profile.securityMethod === "adapted" ? await client.coverage(id) : null;
            const deep = await recordedDeep;
            if (
              current !== generation.current ||
              view !== viewGeneration.current ||
              connection !== connectionGeneration.current
            )
              return;
            setJob(inspected);
            setFindings(decisions);
            setReport(exported);
            setPreparation(prepared);
            setCoverage(recordedCoverage);
            setDeepSecurity(deep.value);
            setDeepSecurityUnavailable(deep.unavailable);
          } catch (cause) {
            reportError(cause, view, connection);
          }
        } while (
          flight.pending &&
          view === viewGeneration.current &&
          connection === connectionGeneration.current
        );
      };
      flight.promise = load().finally(() => {
        if (refreshFlight.current === flight) refreshFlight.current = null;
      });
      return flight.promise;
    },
    [client, reportError],
  );
  useLayoutEffect(() => {
    viewGeneration.current++;
    lastSequence.current = 0;
    // oxlint-disable-next-line react/set-state-in-effect -- Invalidate the previous review's private data before painting a new selection.
    setEvents([]);
    setArtifact(null);
    setJob(null);
    setPreparation(null);
    setReport(null);
    setExportPreview(null);
    setFindings([]);
    setCoverage(null);
    setDeepSecurity(null);
    setDeepSecurityUnavailable(false);
    setError("");
    setComparisonOpen(false);
    return () => {
      generation.current++;
      viewGeneration.current++;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A selected review or client change must invalidate pending requests.
  }, [selected, client]);
  useEffect(() => {
    if (!selected) return;
    const view = viewGeneration.current;
    const connection = connectionGeneration.current;
    void refresh(selected);
    const stop = client.subscribe(
      selected,
      lastSequence.current,
      (recorded) => {
        if (view !== viewGeneration.current || connection !== connectionGeneration.current) return;
        const fresh = recorded.filter((event) => event.sequence > lastSequence.current);
        if (!fresh.length) return;
        lastSequence.current = fresh[fresh.length - 1]!.sequence;
        setEvents((old) => [...old, ...fresh]);
        void refresh(selected);
      },
      (cause) => reportError(cause, view, connection),
    );
    return stop;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Reconnection deliberately replaces the subscription even with the same client.
  }, [client, selected, reconnect, refresh, reportError]);
  useEffect(() => {
    const resume = () => setReconnect((value) => value + 1);
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, []);
  const loadProfile = async (form: HTMLFormElement) => {
    const connection = connectionGeneration.current;
    const view = viewGeneration.current;
    const request = ++profileRequest.current;
    const data = new FormData(form);
    const id = text(data, "profileId");
    const version = Number(text(data, "profileVersion"));
    setStartProfile(null);
    setError("");
    try {
      const settings = await client.settings();
      if (connection !== connectionGeneration.current || request !== profileRequest.current) return;
      const current = new FormData(form);
      if (id !== text(current, "profileId") || version !== Number(text(current, "profileVersion")))
        return;
      const saved = settings.profiles.find(
        (item) => item.profile.id === id && item.profile.version === version && !item.retired,
      );
      if (!saved)
        throw new Error(
          "The exact saved profile ID/version was not loaded. It is unavailable in the current setup list; select a listed version explicitly.",
        );
      setStartProfile({ profile: saved.profile, connections: settings.connections });
    } catch (cause) {
      if (request === profileRequest.current) reportError(cause, view, connection);
    }
  };
  const submit = async (form: HTMLFormElement) => {
    const view = viewGeneration.current;
    const connection = connectionGeneration.current;
    setBusy(true);
    setError("");
    try {
      if (!pending.current) {
        const data = new FormData(form);
        const repositoryId = text(data, "repositoryId");
        const sourceId = text(data, "sourceId").trim();
        const manual = text(data, "manual");
        const kind = text(data, "kind");
        let submitted: C.ReviewInput =
          kind === "saved"
            ? { kind: "saved", baseRef: text(data, "baseRef") }
            : { kind: "committed", baseRef: text(data, "baseRef"), headRef: text(data, "headRef") };
        let requirements: ReadonlyArray<C.RequirementRef> = [];
        if (sourceId) {
          if (submitted.kind !== "committed" || manual)
            throw new Error(
              "Choose one registered committed document or a literal manual expectation.",
            );
          const prepared = await client.prepareRequirements({
            repositoryId,
            input: submitted,
            sourceIds: [sourceId],
          });
          submitted = prepared.input;
          requirements = prepared.requirements;
        } else if (manual)
          requirements = [
            {
              id: "submitted-expectation",
              source: "manual",
              revision: "submitted",
              digest: await hashText(manual),
              text: manual,
            },
          ];
        const trusted =
          startProfile &&
          Object.values(startProfile.profile.routes).some(
            (route) =>
              route.nativeContract === "native-trusted-host-v1" ||
              route.fallback?.nativeContract === "native-trusted-host-v1",
          );
        if (
          trusted &&
          (startProfile.profile.id !== text(data, "profileId") ||
            startProfile.profile.version !== Number(text(data, "profileVersion")))
        )
          throw new Error(
            "Load the exact saved profile version before starting a trusted native review.",
          );
        const input = decodeCreateInput({
          ...(trusted ? { nativeContractIntent: "native-trusted-host-v1" } : {}),
          repositoryId,
          mode: text(data, "mode"),
          input: submitted,
          profileId: text(data, "profileId"),
          profileVersion: Number(text(data, "profileVersion")),
          requirements,
          exclusions: text(data, "exclusions")
            .split("\n")
            .map((path) => path.trim())
            .filter(Boolean),
          limits: null,
          targetProfileId: text(data, "targetProfileId").trim() || null,
        });
        if (connection !== connectionGeneration.current) return;
        pending.current = { client, input: structuredClone(input), key: randomUUID() };
        setRetained(true);
      }
      const request = pending.current;
      const accepted = await client.create(request.input, request.key);
      // A matching receipt settles the page-wide Create form, even if the selected view moved.
      if (pending.current === request && request.client === client) {
        pending.current = null;
        if (connection === connectionGeneration.current) setRetained(false);
      }
      if (view === viewGeneration.current && connection === connectionGeneration.current) {
        setSelected(accepted.id);
        setJob(accepted);
      }
      if (connection === connectionGeneration.current) void refreshHistory();
    } catch (cause) {
      reportError(cause, view, connection);
    } finally {
      if (connection === connectionGeneration.current) setBusy(false);
    }
  };
  const showEvidence = async (id: string) => {
    if (!selected) return;
    const view = viewGeneration.current;
    const connection = connectionGeneration.current;
    try {
      const evidence = await client.evidence(selected, C.ArtifactId.make(id));
      if (view !== viewGeneration.current || connection !== connectionGeneration.current) return;
      setArtifact(evidence);
      setError("");
    } catch (cause) {
      reportError(cause, view, connection);
    }
  };
  const download = async (
    format: "json" | "markdown",
    projection: "original" | "prepared-view-v1" = "original",
  ) => {
    if (!selected) return;
    const view = viewGeneration.current;
    const connection = connectionGeneration.current;
    try {
      const exported = await client.export(selected, format, projection);
      if (view !== viewGeneration.current || connection !== connectionGeneration.current) return;
      setExportPreview(exported);
      const url = URL.createObjectURL(new Blob([exported.content], { type: exported.mediaType }));
      const link = document.createElement("a");
      link.href = url;
      link.download = exported.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      reportError(cause, view, connection);
    }
  };
  const cancel = async (id: C.ReviewId, reason: string) => {
    const view = viewGeneration.current;
    const connection = connectionGeneration.current;
    try {
      const cancelled = await client.cancel(id, reason);
      if (view === viewGeneration.current && connection === connectionGeneration.current)
        setJob(cancelled);
    } catch (cause) {
      reportError(cause, view, connection);
    }
  };
  const moreHistory = async () => {
    const connection = connectionGeneration.current;
    const view = viewGeneration.current;
    try {
      const page = await client.list(history.nextCursor);
      if (connection === connectionGeneration.current)
        setHistory((old) => ({ ...page, jobs: [...old.jobs, ...page.jobs] }));
    } catch (cause) {
      reportError(cause, view, connection);
    }
  };
  const setupHref = `/settings/providers?environmentId=${encodeURIComponent(client.environmentId)}`;
  return (
    <main className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-6 p-6 [overflow-wrap:anywhere] [&_pre]:max-w-full [&_pre]:overflow-x-auto">
      <div>
        <h1 className="text-xl font-semibold">Reviews</h1>
        <p>
          Review a committed Node change or saved files.{" "}
          <a href={setupHref}>Set up review connections and profiles</a>.
        </p>
        <p className="text-sm text-muted-foreground">
          Zero findings do not certify safety. Managed execution and model interpretation are
          separate; unavailable checks and unknown impact remain visible.
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
      <form
        aria-label="Create review"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(event.currentTarget);
        }}
        className="flex flex-col gap-3"
      >
        <fieldset disabled={busy || retained} className="grid gap-3 sm:grid-cols-2">
          <label>
            Registered repository ID
            <Input name="repositoryId" required />
          </label>
          <label>
            Target profile ID (optional)
            <Input name="targetProfileId" />
            <span>
              Use a saved target profile for this repository. Targets are not started by creating a
              review.
            </span>
          </label>
          <label>
            Saved profile ID
            <Input
              name="profileId"
              required
              onChange={() => {
                profileRequest.current++;
                setStartProfile(null);
              }}
            />
          </label>
          <label>
            Profile version
            <Input
              name="profileVersion"
              type="number"
              min="1"
              defaultValue="1"
              required
              onChange={() => {
                profileRequest.current++;
                setStartProfile(null);
              }}
            />
          </label>
          <label>
            Mode
            <select name="mode" defaultValue="detailed">
              <option value="detailed">Detailed · up to 15 minutes / 24 model requests</option>
              <option value="automatic">Automatic · up to 90 seconds / 6 model requests</option>
            </select>
          </label>
          <label>
            Input
            <select name="kind" defaultValue="committed">
              <option value="committed">Committed change</option>
              <option value="saved">Saved files · historical continuity unavailable</option>
            </select>
          </label>
          <label>
            Base ref
            <Input name="baseRef" required />
          </label>
          <label>
            Submitted ref
            <Input name="headRef" />
          </label>
          <label>
            Registered document source ID (optional)
            <Input name="sourceId" />
          </label>
          <label>
            Literal manual expectation (optional)
            <textarea name="manual" rows={3} />
          </label>
          <label>
            Excluded relative paths, one per line
            <textarea name="exclusions" rows={3} />
          </label>
        </fieldset>
        <Button
          type="button"
          variant="outline"
          disabled={busy || retained}
          onClick={(event) => {
            const form = event.currentTarget.form;
            if (form) void loadProfile(form);
          }}
        >
          Load saved profile
        </Button>
        {startProfile && (
          <section aria-label="Selected saved profile">
            <p>
              Selected environment {client.environmentId} · profile {startProfile.profile.id}{" "}
              version {startProfile.profile.version}
            </p>
            {Object.values(startProfile.profile.routes).some(
              (route) =>
                route.nativeContract === "native-trusted-host-v1" ||
                route.fallback?.nativeContract === "native-trusted-host-v1",
            ) && (
              <p>
                Trusted host v1 · runtime, model and role are rechecked when the review starts.
                Internal requests, cost and detached-process stop unknown. Host and administrator
                settings trusted; managed execution is separate.
              </p>
            )}
            {Object.entries(startProfile.profile.routes).map(([role, route]) => {
              const describe = (assigned: SavedRoute | NonNullable<SavedRoute["fallback"]>) => {
                const connection = startProfile.connections.find(
                  (item) => item.id === assigned.connectionId,
                );
                const native = connection?.native;
                const compatibility =
                  native?.contract === "native-trusted-host-v1"
                    ? (native.compatibility.find(
                        (item) => item.role === role && item.requestedModel === assigned.model,
                      )?.state ?? "unverified")
                    : (connection?.availability.code ?? "unavailable");
                return `${assigned.connectionId} · ${assigned.model} · ${assigned.nativeContract === "native-trusted-host-v1" ? "Trusted host v1" : native?.contract === "fixed-policy-v1" ? "Fixed policy v1 · unavailable" : "original contract"} · ${native?.contract === "native-trusted-host-v1" ? native.providerInstanceId : ""} · compatibility: ${compatibility}${connection?.kind === "t3-provider" ? ` · instance ${native?.contract === "native-trusted-host-v1" ? native.providerInstanceId : "unavailable"} · ${connection.availability.code}: ${connection.availability.message}` : ""}`;
              };
              return (
                <p key={role}>
                  {role}: {describe(route)}; fallback:{" "}
                  {route.fallback ? describe(route.fallback) : "None"}
                </p>
              );
            })}
          </section>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            {retained ? "Retry original Create" : "Create review"}
          </Button>
          {retained && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                pending.current = null;
                setRetained(false);
                setError("");
              }}
            >
              Discard unacknowledged request
            </Button>
          )}
        </div>
        {retained && (
          <p>
            The complete prepared document, commits and Create key are retained in this page for
            retry. Keep this page open until the server acknowledges it.
          </p>
        )}
      </form>
      <section>
        <h2 className="font-semibold">Review history</h2>
        <Button variant="outline" onClick={() => void refreshHistory()}>
          Refresh history
        </Button>
        <ul>
          {history.jobs.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => setSelected(item.id)}>
                {item.id} · {item.state} · {item.input.repositoryId}
              </button>
              <a
                href={`/reviews/${encodeURIComponent(item.id)}?environmentId=${encodeURIComponent(client.environmentId)}`}
              >
                Open review
              </a>
            </li>
          ))}
        </ul>
        {history.nextCursor && (
          <Button variant="outline" onClick={() => void moreHistory()}>
            More reviews
          </Button>
        )}
      </section>
      {selected && (
        <section className="flex flex-col gap-3">
          <h2 className="font-semibold">Review {selected}</h2>
          <p aria-live="polite">State: {job?.state ?? "loading"}</p>
          {job?.input.input.kind === "committed" && (
            <div className="flex w-full min-w-0 flex-col gap-3">
              <div>
                <Button variant="outline" onClick={() => setComparisonOpen((value) => !value)}>
                  {comparisonOpen ? "Hide comparison" : "Compare with plain AI review"}
                </Button>
              </div>
              {comparisonOpen && (
                <ComparisonView
                  key={job.id}
                  client={client}
                  reviewId={job.id}
                  events={events}
                  findings={findings}
                  findingDescriptions={findingDescriptions}
                  vibeSecState={job.state}
                />
              )}
            </div>
          )}
          {job?.partialReason && <p>{C.partialReasonText(job.partialReason)}</p>}
          {reportFacts.missingWork.length > 0 && (
            <details aria-label="Recorded missing work">
              <summary>Recorded missing work ({reportFacts.missingWork.length})</summary>
              <ul>
                {reportFacts.missingWork.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </details>
          )}
          <Button
            variant="outline"
            onClick={() => {
              setError("");
              setReconnect((value) => value + 1);
            }}
          >
            Reconnect progress
          </Button>
          {job && (
            <>
              <p>
                Frozen profile {job.profile.id} version {job.profile.version}; repository{" "}
                {job.input.repositoryId}.
              </p>
              {preparation && (
                <section aria-label="Recorded secret preparation">
                  <h3>
                    {preparation.mode === "trusted-static-host-v1"
                      ? "Static secret preparation · trusted host"
                      : "Recorded secret preparation"}
                  </h3>
                  <p>Rule matches masked; some material withheld. Detection can miss secrets.</p>
                  <p>
                    {preparation.state === "legacy-unprepared"
                      ? "Legacy-unprepared: no preparation was selected for this producing review."
                      : preparation.observationIds.length === 0
                        ? "No preparation has been recorded. This does not establish a scanner failure."
                        : `Recorded state: ${preparation.state}. Prepared units: ${preparation.preparedUnits}; withheld units: ${preparation.withheldUnits}.`}
                  </p>
                  <p>
                    Producing profile: {job.profile.id} version {job.profile.version}; execution:{" "}
                    {preparation.executionId ?? "not recorded"}; policy:{" "}
                    {preparation.policyDigest ?? "not recorded"}.
                  </p>
                  <p>
                    Recorded size, format, budget and other scope limits:{" "}
                    {preparation.limitations.join(", ") ||
                      "See recorded observations; no additional facts recorded."}
                  </p>
                  <details>
                    <summary>
                      Preparation details ({preparation.observationIds.length} observations)
                    </summary>
                    {preparation.observationIds.map((id) => (
                      <div key={id}>
                        <span>{id}</span>
                        <Button
                          variant="outline"
                          onClick={() => void showEvidence(`secret-preparation-observation-${id}`)}
                        >
                          Read preparation observation {id}
                        </Button>
                        <Button
                          variant="outline"
                          onClick={() => void showEvidence(`secret-preparation-view-${id}`)}
                        >
                          Read prepared view {id}
                        </Button>
                      </div>
                    ))}
                  </details>
                </section>
              )}
              <details>
                <summary>Accepted routes, limits and submitted expectations</summary>
                <pre>{JSON.stringify({ profile: job.profile, input: job.input }, null, 2)}</pre>
              </details>
            </>
          )}
          {job && !terminalStates.has(job.state) && (
            <form
              aria-label="Cancel review"
              onSubmit={(event) => {
                event.preventDefault();
                const reason = text(new FormData(event.currentTarget), "reason");
                void cancel(job.id, reason);
              }}
            >
              <label>
                Cancellation reason
                <Input name="reason" required />
              </label>
              <Button type="submit" variant="outline">
                Cancel review
              </Button>
            </form>
          )}
          <details>
            <summary>Recorded review progress ({events.length} events)</summary>
            <ol aria-label="Recorded review progress">
              {events.map((event) => (
                <li key={event.sequence}>
                  {event.sequence}. {event.type}
                  <pre>{JSON.stringify(event.payload, null, 2)}</pre>
                  {typeof event.payload.resultArtifactId === "string" && (
                    <Button
                      variant="outline"
                      onClick={() => void showEvidence(String(event.payload.resultArtifactId))}
                    >
                      Read result {event.payload.resultArtifactId}
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          </details>
          <h3 className="font-semibold">Recorded findings</h3>
          <ul aria-label="Recorded findings">
            {findings.map((finding) => (
              <li
                key={finding.findingId}
                id={`review-finding-${finding.findingId}`}
                className="mb-3 rounded-md border p-3"
              >
                <p className="font-medium">
                  {finding.evidenceState} · severity {finding.severity}
                </p>
                {findingDescriptions.has(finding.findingId) && (
                  <>
                    <p className="text-sm text-muted-foreground">
                      {findingDescriptions.get(finding.findingId)?.location}
                    </p>
                    <p className="my-2">{findingDescriptions.get(finding.findingId)?.claim}</p>
                  </>
                )}
                <p className="text-sm text-muted-foreground">{finding.findingId}</p>
                {finding.reproducingTest && (
                  <ReproducingTestEvidence test={finding.reproducingTest} />
                )}
                <details>
                  <summary>Recorded decision and evidence references</summary>
                  <pre>{JSON.stringify(finding, null, 2)}</pre>
                </details>
              </li>
            ))}
          </ul>
          {job?.profile.securityMethod === "adapted" && coverage && (
            <SecurityCoverage coverage={coverage} />
          )}
          {deepSecurity && <DeepSecurityStatus view={deepSecurity} />}
          {deepSecurityUnavailable && !deepSecurity && (
            <section aria-label="Deep security">
              <h3>Deep security</h3>
              <p>Deep security status is unavailable. No deep security attempt is shown.</p>
            </section>
          )}
          <form
            aria-label="Read evidence"
            onSubmit={(event) => {
              event.preventDefault();
              void showEvidence(text(new FormData(event.currentTarget), "artifactId"));
            }}
          >
            <label>
              Recorded artifact ID
              <Input name="artifactId" required />
            </label>
            <Button type="submit" variant="outline">
              Read evidence
            </Button>
          </form>
          {artifact && (
            <pre aria-label="Authorized evidence">{JSON.stringify(artifact, null, 2)}</pre>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void download("json", "prepared-view-v1")}>
              Export prepared view JSON
            </Button>
            <Button variant="outline" onClick={() => void download("markdown", "prepared-view-v1")}>
              Export prepared view Markdown
            </Button>
            <Button variant="outline" onClick={() => void download("json")}>
              Export JSON
            </Button>
            <Button variant="outline" onClick={() => void download("markdown")}>
              Export Markdown
            </Button>
          </div>
          {report && (
            <details>
              <summary>Provider execution details</summary>
              <ProviderAttemptSummary report={report} />
            </details>
          )}
          {displayedReport && (
            <article aria-label="Recorded report">
              {displayedReport.format === "markdown" ? (
                <ReviewMarkdown>{displayedReport.content}</ReviewMarkdown>
              ) : (
                <details>
                  <summary>Full recorded report (JSON)</summary>
                  <pre>{displayedReport.content}</pre>
                </details>
              )}
            </article>
          )}
        </section>
      )}
    </main>
  );
}

export function ConnectedReviewPage({
  environmentId,
  reviewId,
}: {
  environmentId: C.EnvironmentId | null;
  reviewId?: C.ReviewId;
}) {
  const { environments } = useEnvironments();
  const navigate = useNavigate();
  const client = useMemo(
    () => (environmentId ? new ReviewClient(environmentId) : null),
    [environmentId],
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
      <label className="block px-6 pt-6">
        Review environment
        <select
          value={environmentId ?? ""}
          onChange={(event) =>
            void navigate({
              href: `${reviewId ? `/reviews/${encodeURIComponent(reviewId)}` : "/reviews"}?environmentId=${encodeURIComponent(event.target.value)}`,
            })
          }
        >
          <option value="" disabled>
            Select an environment
          </option>
          {environments.map((environment) => (
            <option key={environment.environmentId} value={environment.environmentId}>
              {environment.label}
            </option>
          ))}
        </select>
      </label>
      {client ? (
        <ReviewPage
          key={client.environmentId}
          client={client}
          {...(reviewId ? { reviewId } : {})}
        />
      ) : (
        <p>Connect and select an environment to use Reviews.</p>
      )}
    </div>
  );
}
