import * as C from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Schema } from "effect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { useEnvironments } from "../state/environments";
import { ReviewClient } from "./ReviewClient";

const terminalStates = new Set(["completed", "partial", "cancelled", "failed", "interrupted"]);
const text = (form: FormData, field: string) => String(form.get(field) ?? "");
const decodeCreateInput = Schema.decodeUnknownSync(C.CreateReviewInput);
const markdownComponents: Components = { img: ({ alt }) => <span>{alt}</span> };
const hashText = async (value: string) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
export function ReviewMarkdown({ children }: { children: string }) {
  return (
    <ReactMarkdown skipHtml rehypePlugins={[rehypeSanitize]} components={markdownComponents}>
      {children}
    </ReactMarkdown>
  );
}

/** React presents recorded engine facts; it never derives evidence labels or stores a browser ledger. */
export function ReviewPage({ client, reviewId }: { client: ReviewClient; reviewId?: C.ReviewId }) {
  const [history, setHistory] = useState<C.ReviewPageResult>({ jobs: [], nextCursor: null });
  const [selected, setSelected] = useState<C.ReviewId | null>(reviewId ?? null);
  useEffect(() => {
    setSelected(reviewId ?? null);
  }, [reviewId]);
  const [job, setJob] = useState<C.ReviewJob | null>(null);
  const [findings, setFindings] = useState<ReadonlyArray<C.FindingDecision>>([]);
  const [events, setEvents] = useState<ReadonlyArray<C.ReviewEvent>>([]);
  const [report, setReport] = useState<C.ReviewExport | null>(null);
  const [artifact, setArtifact] = useState<C.PublicReviewArtifact | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retained, setRetained] = useState(false);
  const [reconnect, setReconnect] = useState(0);
  const pending = useRef<{ input: C.CreateReviewInput; key: string } | null>(null);
  const lastSequence = useRef(0);
  const generation = useRef(0);
  const reportError = useCallback(
    (cause: unknown) =>
      setError(cause instanceof Error ? cause.message : "Review request unavailable."),
    [],
  );
  const refreshHistory = useCallback(async () => setHistory(await client.list()), [client]);
  useEffect(() => {
    void refreshHistory().catch(reportError);
  }, [refreshHistory, reportError]);
  const refresh = useCallback(
    async (id: C.ReviewId) => {
      const current = ++generation.current;
      const [inspected, decisions, exported] = await Promise.all([
        client.inspect(id),
        client.findings(id),
        client.export(id, "json"),
      ]);
      if (current !== generation.current) return;
      setJob(inspected);
      setFindings(decisions);
      setReport(exported);
    },
    [client],
  );
  useEffect(() => {
    if (!selected) return;
    lastSequence.current = 0;
    setEvents([]);
    setArtifact(null);
    setJob(null);
    setReport(null);
    setFindings([]);
    return () => {
      generation.current++;
    };
  }, [selected, client]);
  useEffect(() => {
    if (!selected) return;
    void refresh(selected).catch(reportError);
    const stop = client.subscribe(
      selected,
      lastSequence.current,
      (recorded) => {
        const fresh = recorded.filter((event) => event.sequence > lastSequence.current);
        if (!fresh.length) return;
        lastSequence.current = fresh[fresh.length - 1]!.sequence;
        setEvents((old) => [...old, ...fresh]);
        void refresh(selected).catch(reportError);
      },
      reportError,
    );
    return stop;
  }, [client, selected, reconnect, refresh, reportError]);
  useEffect(() => {
    const resume = () => setReconnect((value) => value + 1);
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, []);
  const submit = async (form: HTMLFormElement) => {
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
        const input = decodeCreateInput({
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
          targetProfileId: null,
        });
        pending.current = { input: structuredClone(input), key: crypto.randomUUID() };
        setRetained(true);
      }
      const accepted = await client.create(pending.current.input, pending.current.key);
      pending.current = null;
      setRetained(false);
      setSelected(accepted.id);
      setJob(accepted);
      await refreshHistory();
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };
  const showEvidence = async (id: string) => {
    if (!selected) return;
    try {
      setArtifact(await client.evidence(selected, C.ArtifactId.make(id)));
      setError("");
    } catch (cause) {
      reportError(cause);
    }
  };
  const download = async (format: "json" | "markdown") => {
    if (!selected) return;
    try {
      const exported = await client.export(selected, format);
      setReport(exported);
      const url = URL.createObjectURL(new Blob([exported.content], { type: exported.mediaType }));
      const link = document.createElement("a");
      link.href = url;
      link.download = exported.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      reportError(cause);
    }
  };
  const setupHref = `/settings/providers?environmentId=${encodeURIComponent(client.environmentId)}`;
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 overflow-auto p-6">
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
            Saved profile ID
            <Input name="profileId" required />
          </label>
          <label>
            Profile version
            <Input name="profileVersion" type="number" min="1" defaultValue="1" required />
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
        <Button variant="outline" onClick={() => void refreshHistory().catch(reportError)}>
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
          <Button
            variant="outline"
            onClick={() =>
              void client
                .list(history.nextCursor)
                .then((next) =>
                  setHistory((old) => ({ ...next, jobs: [...old.jobs, ...next.jobs] })),
                )
                .catch(reportError)
            }
          >
            More reviews
          </Button>
        )}
      </section>
      {selected && (
        <section className="flex flex-col gap-3">
          <h2 className="font-semibold">Review {selected}</h2>
          <p aria-live="polite">State: {job?.state ?? "loading"}</p>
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
                void client.cancel(job.id, reason).then(setJob).catch(reportError);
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
          <h3>Recorded findings</h3>
          <ul>
            {findings.map((finding) => (
              <li key={finding.findingId}>
                {finding.findingId} · {finding.evidenceState} · severity {finding.severity}
                <pre>{JSON.stringify(finding, null, 2)}</pre>
              </li>
            ))}
          </ul>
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
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void download("json")}>
              Export JSON
            </Button>
            <Button variant="outline" onClick={() => void download("markdown")}>
              Export Markdown
            </Button>
          </div>
          {report && (
            <article aria-label="Recorded report">
              {report.format === "markdown" ? (
                <ReviewMarkdown>{report.content}</ReviewMarkdown>
              ) : (
                <pre>{report.content}</pre>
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
    <>
      <label className="block p-6">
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
    </>
  );
}
