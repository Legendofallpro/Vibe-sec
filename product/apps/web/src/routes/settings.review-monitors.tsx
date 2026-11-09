import * as C from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { AutomaticFeedback } from "../review/AutomaticFeedback";
import { ReviewClient } from "../review/ReviewClient";

export interface MonitorProfileOption {
  readonly id: string;
  readonly version: number;
}

const decodeConfig = Schema.decodeUnknownSync(C.MonitorConfig, { onExcessProperty: "error" });
const value = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

/**
 * Monitor administration for registered repositories. Paused monitors stay listed with their
 * recorded state, and every enabled monitor can be paused and resumed again.
 */
export function ReviewMonitorsSettings({
  repositories,
  profiles,
  load,
  create,
  pause,
  resume,
  remove,
  loadFindings,
}: {
  repositories: ReadonlyArray<string>;
  profiles: ReadonlyArray<MonitorProfileOption>;
  load: () => Promise<ReadonlyArray<C.MonitorRecord>>;
  create: (config: C.MonitorConfig) => Promise<C.MonitorRecord>;
  pause: (monitorId: C.MonitorId) => Promise<C.MonitorRecord>;
  resume: (monitorId: C.MonitorId) => Promise<C.MonitorRecord>;
  remove: (monitorId: C.MonitorId) => Promise<unknown>;
  loadFindings?: (repositoryId: string) => Promise<ReadonlyArray<C.FindingView>>;
}) {
  const [monitors, setMonitors] = useState<ReadonlyArray<C.MonitorRecord>>([]);
  const [findings, setFindings] = useState<ReadonlyArray<C.FindingView>>([]);
  const [feedbackRepository, setFeedbackRepository] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const loadFeedback = async (records: ReadonlyArray<C.MonitorRecord>, repositoryId: string) => {
    if (
      !loadFindings ||
      !repositoryId ||
      !records.some((record) => record.repositoryId === repositoryId)
    )
      return [];
    return loadFindings(repositoryId);
  };
  const run = async (operation: () => Promise<unknown>, repositoryId = feedbackRepository) => {
    const current = ++generation.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
      const records = await load();
      if (current !== generation.current) return;
      setMonitors(records);
      setFindings(await loadFeedback(records, repositoryId));
    } catch (cause) {
      if (current === generation.current)
        setError(cause instanceof Error ? cause.message : "Monitor settings are unavailable.");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  };
  useEffect(() => {
    let active = true;
    void load()
      .then((records) => {
        if (active) setMonitors(records);
      })
      .catch(() => {
        if (active) setError("Monitor settings are unavailable.");
      });
    return () => {
      active = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Load once for this panel; every action refreshes explicitly.
  }, []);
  const selectFeedbackRepository = (repositoryId: string) => {
    setFeedbackRepository(repositoryId);
    setFindings([]);
    if (repositoryId) void run(async () => {}, repositoryId);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const repositoryId = value(data, "repositoryId");
    const profile = value(data, "profileId");
    const separator = profile.lastIndexOf(":");
    let config: C.MonitorConfig;
    try {
      config = decodeConfig({
        repositoryId,
        baseRef: value(data, "baseRef"),
        profileId: profile.slice(0, separator),
        profileVersion: Number(profile.slice(separator + 1)),
        requirements: [],
        exclusions: [],
      });
    } catch {
      setError("The monitor configuration is invalid. Choose a repository, base ref and profile.");
      return;
    }
    void run(async () => {
      await create(config);
      form.reset();
      setNotice(`Created monitor for ${config.repositoryId}.`);
    });
  };
  return (
    <section aria-label="Automatic review monitors" className="flex flex-col gap-5 p-6">
      <div>
        <h2 className="text-lg font-semibold">Automatic review monitors</h2>
        <p>
          Monitors are scoped to one registered repository and profile. Saving does not start a
          review; the monitor records later saved-file work. Paused monitors remain visible.
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form aria-label="Create monitor" onSubmit={submit} className="flex flex-col gap-2">
        <fieldset disabled={busy} className="flex flex-col gap-2">
          <legend>Create monitor</legend>
          <label>
            Monitor repository
            <select name="repositoryId" defaultValue="" required>
              <option value="" disabled>
                Select repository
              </option>
              {repositories.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Base ref
            <Input name="baseRef" defaultValue="main" required />
          </label>
          <label>
            Monitor profile
            <select name="profileId" defaultValue="" required>
              <option value="" disabled>
                Select profile
              </option>
              {profiles.map((profile) => (
                <option
                  key={`${profile.id}:${profile.version}`}
                  value={`${profile.id}:${profile.version}`}
                >
                  {profile.id} version {profile.version}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <Button type="submit" disabled={busy}>
          Create monitor
        </Button>
      </form>
      <section aria-label="Configured monitors">
        <h3>Configured monitors</h3>
        {monitors.length === 0 ? (
          <p>No monitors are configured.</p>
        ) : (
          <ul>
            {monitors.map((monitor) => (
              <li key={monitor.id}>
                <h4>{monitor.id}</h4>
                <p>
                  Repository {monitor.repositoryId} · base {monitor.baseRef} · profile{" "}
                  {monitor.profileId} version {monitor.profileVersion}
                </p>
                <p>State: {monitor.state === "enabled" ? "Enabled" : "Paused"}</p>
                <p>Last captured snapshot: {monitor.lastSnapshotId ?? "not captured yet"}.</p>
                <div className="flex gap-2">
                  {monitor.state === "enabled" ? (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => void run(() => pause(monitor.id))}
                    >
                      Pause monitor {monitor.id}
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => void run(() => resume(monitor.id))}
                    >
                      Resume monitor {monitor.id}
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run(() => remove(monitor.id))}
                  >
                    Remove monitor {monitor.id}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {monitors.length > 0 && (
        <section aria-label="Automatic findings">
          <h3>Automatic findings</h3>
          <label>
            Finding repository
            <select
              value={feedbackRepository}
              disabled={busy}
              onChange={(event) => selectFeedbackRepository(event.target.value)}
            >
              <option value="">Select repository</option>
              {[...new Set(monitors.map((monitor) => monitor.repositoryId))].map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          {feedbackRepository ? (
            <AutomaticFeedback repositoryId={feedbackRepository} findings={findings} />
          ) : (
            <p>Select a monitored repository to read its recorded findings.</p>
          )}
        </section>
      )}
    </section>
  );
}

function SettingsReviewMonitorsRoute() {
  const { environment, scope } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const client = useMemo(
    () => (environmentId ? new ReviewClient(environmentId) : null),
    [environmentId],
  );
  const [setup, setSetup] = useState<{
    repositories: ReadonlyArray<string>;
    profiles: ReadonlyArray<MonitorProfileOption>;
  } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!client) return;
    let active = true;
    void client
      .settings()
      .then((status) => {
        if (!active) return;
        setSetup({
          repositories: status.repositories
            .filter((repository) => !repository.retired)
            .map((repository) => repository.id),
          profiles: status.profiles
            .filter((record) => !record.retired)
            .map((record) => ({ id: record.profile.id, version: record.profile.version })),
        });
      })
      .catch(() => {
        if (active) setError("Review setup is unavailable for the selected environment.");
      });
    return () => {
      active = false;
    };
  }, [client]);
  if (!environment || !client) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? `Reconnect ${scope.label} to manage its automatic review monitors.`
          : "Connect an environment to manage automatic review monitors."}
      </p>
    );
  }
  if (error) return <p role="alert">{error}</p>;
  if (!setup) return <p className="p-8 text-sm text-muted-foreground">Loading review setup…</p>;
  return (
    <ReviewMonitorsSettings
      key={client.environmentId}
      repositories={setup.repositories}
      profiles={setup.profiles}
      load={() => client.listMonitors()}
      create={(config) => client.createMonitor(config)}
      pause={(monitorId) => client.pauseMonitor(monitorId)}
      resume={(monitorId) => client.resumeMonitor(monitorId)}
      remove={(monitorId) => client.removeMonitor(monitorId)}
      loadFindings={(repositoryId) => client.findingViews(repositoryId)}
    />
  );
}

export const Route = createFileRoute("/settings/review-monitors")({
  component: SettingsReviewMonitorsRoute,
});
