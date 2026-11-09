import type * as C from "@t3tools/contracts";
import { Schema } from "effect";
import * as Contracts from "@t3tools/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";

const decode = Schema.decodeUnknownSync(Contracts.TargetProfileRegistration, {
  onExcessProperty: "error",
});
const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

export function TargetProfileSettings({
  repositoryIds,
  load,
  save,
  remove,
}: {
  repositoryIds: ReadonlyArray<string>;
  load: (repositoryId: string) => Promise<ReadonlyArray<C.TargetProfileRegistration>>;
  save: (registration: C.TargetProfileRegistration) => Promise<C.TargetProfileRegistration>;
  remove: (repositoryId: string, profileId: string) => Promise<unknown>;
}) {
  const [repositoryId, setRepositoryId] = useState("");
  const [profiles, setProfiles] = useState<ReadonlyArray<C.TargetProfileRegistration>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const run = async (repository: string, operation: () => Promise<unknown>) => {
    const current = ++generation.current;
    setBusy(true);
    setError("");
    try {
      await operation();
      const result = repository ? await load(repository) : [];
      if (current === generation.current) setProfiles(result);
    } catch (cause) {
      if (current === generation.current)
        setError(cause instanceof Error ? cause.message : "Target settings are unavailable.");
    } finally {
      if (current === generation.current) setBusy(false);
    }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    let registration: C.TargetProfileRegistration;
    try {
      registration = decode({
        repositoryId,
        port: Number(field(data, "port")),
        seedDigest: field(data, "seedDigest"),
        profile: {
          id: field(data, "id"),
          startCommandId: field(data, "startCommandId"),
          resetCommandId: field(data, "resetCommandId"),
          readinessPath: field(data, "readinessPath"),
          accountRefs: field(data, "accountRefs")
            .split(",")
            .map((ref) => ref.trim())
            .filter(Boolean),
          rules: JSON.parse(field(data, "rules")),
        },
      });
    } catch {
      // Schema errors can contain rejected values, including account references.
      setError("The target profile is invalid. Check its fields and access rules.");
      return;
    }
    void run(repositoryId, async () => {
      await save(registration);
      form.reset();
    });
  };
  return (
    <section aria-label="HTTP target profiles">
      <h3>HTTP target profiles</h3>
      <p>
        Profiles are scoped to one repository. Saving or selecting a profile does not start a
        target.
      </p>
      <label>
        Target repository
        <select
          value={repositoryId}
          disabled={busy}
          onChange={(event) => {
            const selected = event.target.value;
            setRepositoryId(selected);
            setProfiles([]);
            void run(selected, async () => {});
          }}
        >
          <option value="">Select repository</option>
          {repositoryIds.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {repositoryId && (
        <>
          <ul>
            {profiles.map(({ profile, port }) => (
              <li key={profile.id}>
                <h4>{profile.id}</h4>
                <p>
                  Start action: {profile.startCommandId} · Reset action: {profile.resetCommandId} ·
                  Readiness path: {profile.readinessPath} · Port: {port}
                </p>
                <p>
                  Test account references:{" "}
                  {profile.accountRefs.map(() => "••••").join(", ") || "None"}
                </p>
                <table>
                  <thead>
                    <tr>
                      <th>Actor</th>
                      <th>Resource</th>
                      <th>Method</th>
                      <th>Path</th>
                      <th>Expected status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profile.rules.map((rule) => (
                      <tr key={JSON.stringify(rule)}>
                        <td>{rule.actorId}</td>
                        <td>{rule.resourceId}</td>
                        <td>{rule.method}</td>
                        <td>{rule.path}</td>
                        <td>{rule.expectedStatus}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run(repositoryId, () => remove(repositoryId, profile.id))}
                >
                  Remove target profile {profile.id}
                </Button>
              </li>
            ))}
          </ul>
          {profiles.length === 0 && !busy && <p>No target profiles saved.</p>}
          <form aria-label="Save target profile" onSubmit={submit}>
            <fieldset disabled={busy}>
              <legend>Save target profile</legend>
              <label>
                Target profile ID
                <Input name="id" required />
              </label>
              <label>
                Registered start action ID
                <Input name="startCommandId" required />
              </label>
              <label>
                Registered reset action ID
                <Input name="resetCommandId" required />
              </label>
              <label>
                Readiness path
                <Input name="readinessPath" defaultValue="/ready" required />
              </label>
              <label>
                HTTP port
                <Input name="port" type="number" min="1024" max="65535" required />
              </label>
              <label>
                Expected seed digest
                <Input name="seedDigest" placeholder="sha256:…" required />
              </label>
              <label>
                Test account references, comma separated
                <Input name="accountRefs" type="password" autoComplete="off" />
              </label>
              <p>
                Use registered test account references only. Credential values are stored
                separately.
              </p>
              <label>
                Access rules (JSON array)
                <textarea name="rules" defaultValue="[]" required />
              </label>
              <p>
                Each rule specifies actorId, resourceId, method, path, expectedStatus and
                bodyCondition (text or null).
              </p>
              <Button type="submit">Save target profile</Button>
            </fieldset>
          </form>
        </>
      )}
    </section>
  );
}
