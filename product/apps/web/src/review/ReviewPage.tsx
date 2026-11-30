import * as C from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Schema } from "effect";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { cn, randomUUID } from "../lib/utils";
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

type CreateReviewDraft = {
  repositoryId: string;
  targetProfileId: string;
  profileId: string;
  profileVersion: string;
  mode: "detailed" | "automatic";
  kind: "committed" | "saved";
  baseRef: string;
  headRef: string;
  sourceId: string;
  manual: string;
  exclusions: string;
};

const emptyCreateReviewDraft = (): CreateReviewDraft => ({
  repositoryId: "",
  targetProfileId: "",
  profileId: "",
  profileVersion: "1",
  mode: "detailed",
  kind: "committed",
  baseRef: "",
  headRef: "",
  sourceId: "",
  manual: "",
  exclusions: "",
});

const createReviewStorageKey = (environmentId: string) =>
  `vibe-sec.review.create-review.v1.${environmentId}`;

/** URL prefill is untrusted text; only fill fields, never submit. */
function urlCreateReviewDraft(): CreateReviewDraft | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const names = [
    "repositoryId",
    "profileId",
    "profileVersion",
    "baseRef",
    "headRef",
    "documentSourceId",
  ];
  if (!names.some((name) => params.has(name))) return null;
  const value = (name: string) => params.get(name) ?? "";
  return {
    ...emptyCreateReviewDraft(),
    repositoryId: value("repositoryId"),
    profileId: value("profileId"),
    profileVersion: value("profileVersion") || "1",
    baseRef: value("baseRef"),
    headRef: value("headRef"),
    sourceId: value("documentSourceId"),
  };
}

function rememberedCreateReviewDraft(environmentId: string): CreateReviewDraft | null {
  try {
    const raw = window.localStorage.getItem(createReviewStorageKey(environmentId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const draft = emptyCreateReviewDraft();
    for (const key of [
      "repositoryId",
      "targetProfileId",
      "profileId",
      "baseRef",
      "sourceId",
      "manual",
      "exclusions",
    ] as const) {
      const value = record[key];
      if (typeof value === "string") draft[key] = value;
    }
    if (typeof record.profileVersion === "string" && record.profileVersion.trim())
      draft.profileVersion = record.profileVersion;
    if (record.mode === "automatic" || record.mode === "detailed") draft.mode = record.mode;
    if (record.kind === "saved" || record.kind === "committed") draft.kind = record.kind;
    return draft;
  } catch {
    return null;
  }
}

/** Remembering a form is best effort; storage may be unavailable or full. */
function rememberCreateReviewDraft(environmentId: string, draft: CreateReviewDraft) {
  try {
    window.localStorage.setItem(
      createReviewStorageKey(environmentId),
      JSON.stringify({
        repositoryId: draft.repositoryId,
        targetProfileId: draft.targetProfileId,
        profileId: draft.profileId,
        profileVersion: draft.profileVersion,
        mode: draft.mode,
        kind: draft.kind,
        baseRef: draft.baseRef,
        sourceId: draft.sourceId,
        manual: draft.manual,
        exclusions: draft.exclusions,
      }),
    );
  } catch {
    // The next visit simply starts from the default form.
  }
}

type LoadedStartProfile = {
  profile: C.SavedReviewProfile;
  connections: ReadonlyArray<C.PublicReviewConnection>;
};

/** Candidate descriptions supplement, but never override, the recorded finding decisions. */
function readReportFacts(report: C.ReviewExport | null) {
  const facts = {
    descriptions: new Map<string, { claim: string; location: string }>(),
    missingWork: [] as string[],
    narrative: [] as string[],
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
    if (Array.isArray(body.narrative))
      facts.narrative = body.narrative.filter(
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
  const createReviewDefaults = useMemo(() => {
    const fromUrl = urlCreateReviewDraft();
    return {
      draft:
        fromUrl ?? rememberedCreateReviewDraft(client.environmentId) ?? emptyCreateReviewDraft(),
      fromUrl: fromUrl !== null,
    };
  }, [client.environmentId]);
  const createDraft = createReviewDefaults.draft;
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
  const loadProfile = async (
    form: HTMLFormElement,
    expected?: { id: string; version: number },
  ): Promise<LoadedStartProfile | null> => {
    const connection = connectionGeneration.current;
    const view = viewGeneration.current;
    const request = ++profileRequest.current;
    let id: string;
    let version: number;
    if (expected) {
      id = expected.id;
      version = expected.version;
    } else {
      const data = new FormData(form);
      id = text(data, "profileId");
      version = Number(text(data, "profileVersion"));
    }
    setStartProfile(null);
    setError("");
    try {
      const settings = await client.settings();
      if (connection !== connectionGeneration.current || request !== profileRequest.current)
        return null;
      // The submit path disables the form, so its captured profile is the expected one.
      if (!expected) {
        const current = new FormData(form);
        if (
          id !== text(current, "profileId") ||
          version !== Number(text(current, "profileVersion"))
        )
          return null;
      }
      const saved = settings.profiles.find(
        (item) => item.profile.id === id && item.profile.version === version && !item.retired,
      );
      if (!saved)
        throw new Error(
          "The exact saved profile ID/version was not loaded. It is unavailable in the current setup list; select a listed version explicitly.",
        );
      const loaded = { profile: saved.profile, connections: settings.connections };
      setStartProfile(loaded);
      return loaded;
    } catch (cause) {
      if (request === profileRequest.current) reportError(cause, view, connection);
      return null;
    }
  };
  const submit = async (form: HTMLFormElement) => {
    const view = viewGeneration.current;
    const connection = connectionGeneration.current;
    setBusy(true);
    setError("");
    let submittedDraft: CreateReviewDraft | null = null;
    try {
      if (!pending.current) {
        const data = new FormData(form);
        const repositoryId = text(data, "repositoryId");
        const profileId = text(data, "profileId");
        const profileVersion = Number(text(data, "profileVersion"));
        const sourceId = text(data, "sourceId").trim();
        const manual = text(data, "manual");
        const kind = text(data, "kind");
        submittedDraft = {
          repositoryId,
          targetProfileId: text(data, "targetProfileId"),
          profileId,
          profileVersion: text(data, "profileVersion"),
          mode: text(data, "mode") === "automatic" ? "automatic" : "detailed",
          kind: kind === "saved" ? "saved" : "committed",
          baseRef: text(data, "baseRef"),
          headRef: text(data, "headRef"),
          sourceId: text(data, "sourceId"),
          manual,
          exclusions: text(data, "exclusions"),
        };
        let loadedProfile = startProfile;
        const profileDiffers =
          !loadedProfile ||
          loadedProfile.profile.id !== profileId ||
          loadedProfile.profile.version !== profileVersion;
        if (
          profileId &&
          Number.isInteger(profileVersion) &&
          profileVersion >= 1 &&
          profileDiffers
        ) {
          loadedProfile = await loadProfile(form, { id: profileId, version: profileVersion });
          if (!loadedProfile) return;
          if (connection !== connectionGeneration.current) return;
        }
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
          loadedProfile !== null &&
          Object.values(loadedProfile.profile.routes).some(
            (route) =>
              route.nativeContract === "native-trusted-host-v1" ||
              route.fallback?.nativeContract === "native-trusted-host-v1",
          );
        if (
          loadedProfile &&
          trusted &&
          (loadedProfile.profile.id !== profileId ||
            loadedProfile.profile.version !== profileVersion)
        )
          throw new Error(
            "Load the exact saved profile version before starting a trusted native review.",
          );
        const input = decodeCreateInput({
          ...(trusted ? { nativeContractIntent: "native-trusted-host-v1" } : {}),
          repositoryId,
          mode: text(data, "mode"),
          input: submitted,
          profileId,
          profileVersion,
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
      if (submittedDraft) rememberCreateReviewDraft(client.environmentId, submittedDraft);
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
  const comparisonVisible = comparisonOpen && job !== null && job.input.input.kind === "committed";
  const fieldSelectClass =
    "h-9 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const fieldTextareaClass =
    "w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const labelClass = "flex flex-col gap-1 text-xs font-medium text-muted-foreground";

  const selectedReviewSection = selected && (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card/50 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 className="font-mono text-sm font-semibold text-foreground sm:text-base">
              Review {selected}
            </h2>
            {job && (
              <p className="text-xs text-muted-foreground">
                Frozen profile <span className="font-medium text-foreground">{job.profile.id}</span>{" "}
                version {job.profile.version}; repository{" "}
                <span className="font-mono">{job.input.repositoryId}</span>.
              </p>
            )}
          </div>
          <p
            aria-live="polite"
            className="shrink-0 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground"
          >
            State: {job?.state ?? "loading"}
          </p>
        </div>
        {job?.partialReason && (
          <p
            className={
              job.partialReason.kind === "coverage_gaps_only"
                ? "rounded-lg border border-info/35 bg-info/8 px-3 py-2 text-xs text-foreground"
                : "rounded-lg border border-warning/45 bg-warning-surface px-3 py-2 text-xs text-foreground"
            }
          >
            {C.partialReasonText(job.partialReason)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {job?.input.input.kind === "committed" && (
            <Button
              variant={comparisonOpen ? "outline" : "default"}
              size="sm"
              onClick={() => setComparisonOpen((value) => !value)}
            >
              {comparisonOpen ? "Hide comparison" : "Compare with plain AI review"}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => void download("markdown")}>
            Export Markdown
          </Button>
          <Button variant="outline" size="sm" onClick={() => void download("json")}>
            Export JSON
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setError("");
              setReconnect((value) => value + 1);
            }}
          >
            Reconnect progress
          </Button>
        </div>
        {job && !terminalStates.has(job.state) && (
          <form
            aria-label="Cancel review"
            onSubmit={(event) => {
              event.preventDefault();
              const reason = text(new FormData(event.currentTarget), "reason");
              void cancel(job.id, reason);
            }}
            className="flex flex-wrap items-end gap-2 border-t border-border/60 pt-3"
          >
            <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
              Cancellation reason
              <Input name="reason" required />
            </label>
            <Button type="submit" variant="outline" size="sm">
              Cancel review
            </Button>
          </form>
        )}
      </div>

      {job?.input.input.kind === "committed" && comparisonOpen && (
        <ComparisonView
          key={job.id}
          client={client}
          reviewId={job.id}
          events={events}
          findings={findings}
          findingDescriptions={findingDescriptions}
          vibeSecState={job.state}
          partialReason={job.partialReason}
        />
      )}

      <section className="flex flex-col gap-3">
        <h3 className="text-base font-semibold text-foreground">Recorded findings</h3>
        {reportFacts.narrative.length > 0 && (
          <div className="flex flex-col gap-2 rounded-xl border border-border/80 bg-card/40 p-4 text-xs leading-relaxed text-foreground/90 sm:text-sm">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Report synthesis
            </p>
            {reportFacts.narrative.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        )}
        {findings.length > 0 ? (
          <ul aria-label="Recorded findings" className="flex flex-col gap-3">
            {findings.map((finding, index) => (
              <li
                key={finding.findingId}
                id={`review-finding-${finding.findingId}`}
                className="flex flex-col gap-2.5 rounded-xl border border-border bg-card/50 p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold text-foreground">
                    {finding.evidenceState} · severity {finding.severity}
                  </p>
                  {findingDescriptions.get(finding.findingId)?.location && (
                    <code className="rounded border border-border/70 bg-background/80 px-1.5 py-0.5 font-mono text-xs text-foreground">
                      {findingDescriptions.get(finding.findingId)?.location}
                    </code>
                  )}
                  {finding.requirementIds.map((reqId) => (
                    <span
                      key={reqId}
                      className="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-xs text-foreground/90"
                    >
                      {reqId}
                    </span>
                  ))}
                  <span className="rounded border border-border/60 bg-muted/25 px-1.5 py-0.5 text-xs text-muted-foreground">
                    #{index + 1} · {finding.type.replaceAll("_", " ")}
                  </span>
                </div>
                {findingDescriptions.has(finding.findingId) && (
                  <p className="text-sm leading-relaxed text-foreground/95">
                    {findingDescriptions.get(finding.findingId)?.claim}
                  </p>
                )}
                {finding.narrowedClaim?.text && (
                  <div className="rounded-lg border border-success/35 bg-success/8 px-3 py-2 text-xs leading-relaxed text-foreground/90 sm:text-sm">
                    <span className="font-semibold text-success-foreground">Verified scope: </span>
                    {finding.narrowedClaim.text}
                  </div>
                )}
                <p className="font-mono text-xs text-muted-foreground">{finding.findingId}</p>
                {finding.reproducingTest && (
                  <ReproducingTestEvidence test={finding.reproducingTest} />
                )}
                <details className="rounded-md border border-border/70 bg-muted/15 px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-medium text-foreground">
                    Recorded decision and evidence references
                  </summary>
                  <pre className="mt-2 overflow-x-auto font-mono text-xs">
                    {JSON.stringify(finding, null, 2)}
                  </pre>
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <ul aria-label="Recorded findings" className="hidden" />
        )}
      </section>

      {(reportFacts.missingWork.length > 0 ||
        preparation ||
        (job?.profile.securityMethod === "adapted" && coverage) ||
        deepSecurity ||
        deepSecurityUnavailable) && (
        <details className="rounded-xl border border-border bg-card/30 px-4 py-3 text-xs">
          <summary className="cursor-pointer text-sm font-medium text-foreground">
            Coverage, security & secret preparation
          </summary>
          <div className="mt-3 flex flex-col gap-4 border-t border-border/60 pt-3">
            {reportFacts.missingWork.length > 0 && (
              <details
                aria-label="Recorded missing work"
                className="rounded-md border border-border/70 bg-background/60 px-3 py-2"
              >
                <summary className="cursor-pointer font-medium text-foreground">
                  Recorded missing work ({reportFacts.missingWork.length})
                </summary>
                <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
                  {reportFacts.missingWork.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </details>
            )}
            {job?.profile.securityMethod === "adapted" && coverage && (
              <SecurityCoverage coverage={coverage} />
            )}
            {deepSecurity && <DeepSecurityStatus view={deepSecurity} />}
            {deepSecurityUnavailable && !deepSecurity && (
              <section aria-label="Deep security" className="flex flex-col gap-1">
                <h3 className="text-sm font-semibold text-foreground">Deep security</h3>
                <p className="text-muted-foreground">
                  Deep security status is unavailable. No deep security attempt is shown.
                </p>
              </section>
            )}
            {preparation && (
              <section
                aria-label="Recorded secret preparation"
                className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background/60 p-3"
              >
                <h3 className="text-sm font-semibold text-foreground">
                  {preparation.mode === "trusted-static-host-v1"
                    ? "Static secret preparation · trusted host"
                    : "Recorded secret preparation"}
                </h3>
                <p className="text-muted-foreground">
                  Rule matches masked; some material withheld. Detection can miss secrets.
                </p>
                <p>
                  {preparation.state === "legacy-unprepared"
                    ? "Legacy-unprepared: no preparation was selected for this producing review."
                    : preparation.observationIds.length === 0
                      ? "No preparation has been recorded. This does not establish a scanner failure."
                      : `Recorded state: ${preparation.state}. Prepared units: ${preparation.preparedUnits}; withheld units: ${preparation.withheldUnits}.`}
                </p>
                {job && (
                  <p className="text-muted-foreground">
                    Producing profile: {job.profile.id} version {job.profile.version}; execution:{" "}
                    {preparation.executionId ?? "not recorded"}; policy:{" "}
                    {preparation.policyDigest ?? "not recorded"}.
                  </p>
                )}
                <p className="text-muted-foreground">
                  Recorded size, format, budget and other scope limits:{" "}
                  {preparation.limitations.join(", ") ||
                    "See recorded observations; no additional facts recorded."}
                </p>
                <details className="mt-1 rounded-md border border-border/60 bg-muted/20 px-3 py-2">
                  <summary className="cursor-pointer font-medium text-foreground">
                    Preparation details ({preparation.observationIds.length} observations)
                  </summary>
                  <div className="mt-2 flex flex-col gap-1.5">
                    {preparation.observationIds.map((id) => (
                      <div key={id} className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-2xs text-muted-foreground">{id}</span>
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => void showEvidence(`secret-preparation-observation-${id}`)}
                        >
                          Read preparation observation {id}
                        </Button>
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => void showEvidence(`secret-preparation-view-${id}`)}
                        >
                          Read prepared view {id}
                        </Button>
                      </div>
                    ))}
                  </div>
                </details>
              </section>
            )}
          </div>
        </details>
      )}

      <details className="rounded-xl border border-border bg-card/30 px-4 py-3 text-xs">
        <summary className="cursor-pointer text-sm font-medium text-foreground">
          Technical diagnostics & raw evidence
        </summary>
        <div className="mt-3 flex flex-col gap-3 border-t border-border/60 pt-3">
          {job && (
            <details className="rounded-md border border-border/70 bg-background/60 px-3 py-2">
              <summary className="cursor-pointer font-medium text-foreground">
                Accepted routes, limits and submitted expectations
              </summary>
              <pre className="mt-2 overflow-x-auto font-mono text-xs">
                {JSON.stringify({ profile: job.profile, input: job.input }, null, 2)}
              </pre>
            </details>
          )}
          <details className="rounded-md border border-border/70 bg-background/60 px-3 py-2">
            <summary className="cursor-pointer font-medium text-foreground">
              Recorded review progress ({events.length} events)
            </summary>
            <ol
              aria-label="Recorded review progress"
              className="mt-2 flex flex-col gap-2 border-t border-border/60 pt-2"
            >
              {events.map((event) => (
                <li key={event.sequence} className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">
                    {event.sequence}. {event.type}
                  </span>
                  <pre className="overflow-x-auto rounded border border-border/60 bg-muted/20 p-2 font-mono text-xs">
                    {JSON.stringify(event.payload, null, 2)}
                  </pre>
                  {typeof event.payload.resultArtifactId === "string" && (
                    <div>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void showEvidence(String(event.payload.resultArtifactId))}
                      >
                        Read result {event.payload.resultArtifactId}
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </details>
          <form
            aria-label="Read evidence"
            onSubmit={(event) => {
              event.preventDefault();
              void showEvidence(text(new FormData(event.currentTarget), "artifactId"));
            }}
            className="flex flex-wrap items-end gap-2 rounded-md border border-border/70 bg-background/60 p-3"
          >
            <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-xs font-medium text-muted-foreground">
              Recorded artifact ID
              <Input name="artifactId" required />
            </label>
            <Button type="submit" variant="outline" size="sm">
              Read evidence
            </Button>
          </form>
          {artifact && (
            <pre
              aria-label="Authorized evidence"
              className="overflow-x-auto rounded-md border border-border bg-muted/20 p-3 font-mono text-xs"
            >
              {JSON.stringify(artifact, null, 2)}
            </pre>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="xs"
              onClick={() => void download("json", "prepared-view-v1")}
            >
              Export prepared view JSON
            </Button>
            <Button
              variant="outline"
              size="xs"
              onClick={() => void download("markdown", "prepared-view-v1")}
            >
              Export prepared view Markdown
            </Button>
          </div>
          {report && (
            <details className="rounded-md border border-border/70 bg-background/60 px-3 py-2">
              <summary className="cursor-pointer font-medium text-foreground">
                Provider execution details
              </summary>
              <ProviderAttemptSummary report={report} />
            </details>
          )}
        </div>
      </details>

      {displayedReport && (
        <article
          aria-label="Recorded report"
          className="rounded-xl border border-border bg-card/40 p-4 sm:p-5"
        >
          {displayedReport.format === "markdown" ? (
            <ReviewMarkdown>{displayedReport.content}</ReviewMarkdown>
          ) : (
            <details>
              <summary className="cursor-pointer text-sm font-medium text-foreground">
                Full recorded report (JSON)
              </summary>
              <pre className="mt-2 overflow-x-auto font-mono text-xs">
                {displayedReport.content}
              </pre>
            </details>
          )}
        </article>
      )}
    </section>
  );

  const createReviewSection = (
    <details
      open={!selected || createReviewDefaults.fromUrl}
      className="rounded-xl border border-border bg-card/40 px-4 py-3 sm:px-5 sm:py-4"
    >
      <summary className="cursor-pointer text-sm font-semibold text-foreground">
        Create review
      </summary>
      <form
        aria-label="Create review"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(event.currentTarget);
        }}
        className="mt-3 flex flex-col gap-3 border-t border-border/60 pt-3"
      >
        <fieldset disabled={busy || retained} className="grid gap-3 sm:grid-cols-2">
          <label className={labelClass}>
            Registered repository ID
            <Input name="repositoryId" defaultValue={createDraft.repositoryId} required />
          </label>
          <label className={labelClass}>
            Target profile ID (optional)
            <Input name="targetProfileId" defaultValue={createDraft.targetProfileId} />
            <span className="font-normal text-muted-foreground">
              Use a saved target profile for this repository. Targets are not started by creating a
              review.
            </span>
          </label>
          <label className={labelClass}>
            Saved profile ID
            <Input
              name="profileId"
              defaultValue={createDraft.profileId}
              required
              onChange={() => {
                profileRequest.current++;
                setStartProfile(null);
              }}
            />
          </label>
          <label className={labelClass}>
            Profile version
            <Input
              name="profileVersion"
              type="number"
              min="1"
              defaultValue={createDraft.profileVersion}
              required
              onChange={() => {
                profileRequest.current++;
                setStartProfile(null);
              }}
            />
          </label>
          <label className={labelClass}>
            Mode
            <select name="mode" defaultValue={createDraft.mode} className={fieldSelectClass}>
              <option value="detailed">Detailed · up to 20 minutes / 24 model requests</option>
              <option value="automatic">Automatic · up to 90 seconds / 6 model requests</option>
            </select>
          </label>
          <label className={labelClass}>
            Input
            <select name="kind" defaultValue={createDraft.kind} className={fieldSelectClass}>
              <option value="committed">Committed change</option>
              <option value="saved">Saved files · historical continuity unavailable</option>
            </select>
          </label>
          <label className={labelClass}>
            Base ref
            <Input name="baseRef" defaultValue={createDraft.baseRef} required />
          </label>
          <label className={labelClass}>
            Submitted ref
            <Input name="headRef" defaultValue={createDraft.headRef} />
          </label>
          <label className={labelClass}>
            Registered document source ID (optional)
            <Input name="sourceId" defaultValue={createDraft.sourceId} />
          </label>
          <div className="hidden sm:block" />
          <label className={labelClass}>
            Literal manual expectation (optional)
            <textarea
              name="manual"
              rows={3}
              defaultValue={createDraft.manual}
              className={fieldTextareaClass}
            />
          </label>
          <label className={labelClass}>
            Excluded relative paths, one per line
            <textarea
              name="exclusions"
              rows={3}
              defaultValue={createDraft.exclusions}
              className={fieldTextareaClass}
            />
          </label>
        </fieldset>
        {startProfile && (
          <section
            aria-label="Selected saved profile"
            className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs"
          >
            <p className="font-medium text-foreground">
              Selected environment {client.environmentId} · profile {startProfile.profile.id}{" "}
              version {startProfile.profile.version}
            </p>
            {Object.values(startProfile.profile.routes).some(
              (route) =>
                route.nativeContract === "native-trusted-host-v1" ||
                route.fallback?.nativeContract === "native-trusted-host-v1",
            ) && (
              <p className="text-muted-foreground">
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
                <p key={role} className="text-muted-foreground">
                  <span className="font-medium text-foreground">{role}:</span> {describe(route)};
                  fallback: {route.fallback ? describe(route.fallback) : "None"}
                </p>
              );
            })}
          </section>
        )}
        <div className="flex flex-wrap items-center gap-2">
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
          <p className="text-xs text-muted-foreground">
            The complete prepared document, commits and Create key are retained in this page for
            retry. Keep this page open until the server acknowledges it.
          </p>
        )}
      </form>
    </details>
  );

  const historySection = (
    <details
      open={!selected}
      className="rounded-xl border border-border bg-card/40 px-4 py-3 sm:px-5 sm:py-4"
    >
      <summary className="cursor-pointer text-sm font-semibold text-foreground">
        Review history ({history.jobs.length})
      </summary>
      <section className="mt-3 flex flex-col gap-3 border-t border-border/60 pt-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-foreground">Review history</h2>
          <Button variant="outline" size="xs" onClick={() => void refreshHistory()}>
            Refresh history
          </Button>
        </div>
        <ul className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/60">
          {history.jobs.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
            >
              <button
                type="button"
                onClick={() => setSelected(item.id)}
                className="text-left font-mono text-foreground hover:underline"
              >
                {item.id} · {item.state} · {item.input.repositoryId}
              </button>
              <a
                href={`/reviews/${encodeURIComponent(item.id)}?environmentId=${encodeURIComponent(client.environmentId)}`}
                className="shrink-0 font-medium text-primary underline underline-offset-2 hover:opacity-80"
              >
                Open review
              </a>
            </li>
          ))}
        </ul>
        {history.nextCursor && (
          <div>
            <Button variant="outline" size="xs" onClick={() => void moreHistory()}>
              More reviews
            </Button>
          </div>
        )}
      </section>
    </details>
  );

  return (
    <main
      className={cn(
        "mx-auto flex w-full min-w-0 flex-col gap-5 p-6 [overflow-wrap:anywhere] [&_pre]:max-w-full [&_pre]:overflow-x-auto",
        comparisonVisible ? "max-w-7xl" : "max-w-6xl",
      )}
    >
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">Reviews</h1>
        <p className="text-sm text-foreground/90">
          Review a committed Node change or saved files.{" "}
          <a
            href={setupHref}
            className="font-medium text-primary underline underline-offset-2 hover:opacity-80"
          >
            Set up review connections and profiles
          </a>
          .
        </p>
        <p className="text-xs text-muted-foreground">
          Zero findings do not certify safety. Managed execution and model interpretation are
          separate; unavailable checks and unknown impact remain visible.
        </p>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground"
        >
          {error}
        </p>
      )}
      {selected ? (
        <>
          {selectedReviewSection}
          {historySection}
          {createReviewSection}
        </>
      ) : (
        <>
          {createReviewSection}
          {historySection}
        </>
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-card/30 px-6 py-2.5">
        <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <span>Review environment</span>
          <select
            value={environmentId ?? ""}
            onChange={(event) =>
              void navigate({
                href: `${reviewId ? `/reviews/${encodeURIComponent(reviewId)}` : "/reviews"}?environmentId=${encodeURIComponent(event.target.value)}`,
              })
            }
            className="rounded-md border border-input bg-background px-2.5 py-1 text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
      </div>
      {client ? (
        <ReviewPage
          key={client.environmentId}
          client={client}
          {...(reviewId ? { reviewId } : {})}
        />
      ) : (
        <p className="p-6 text-sm text-muted-foreground">
          Connect and select an environment to use Reviews.
        </p>
      )}
    </div>
  );
}
