import * as C from "@t3tools/contracts";
import { TargetProfileSettings } from "./TargetProfileSettings";
import { Schema } from "effect";
import { useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { DeepSecuritySettingsOption } from "./DeepSecurityStatus";
import { ReviewClient } from "./ReviewClient";
import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";
import { useEnvironment } from "../state/environments";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { getAppModelOptionsForInstance } from "../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
  NO_PROVIDER_MODEL_SELECTION,
  type ProviderInstanceEntry,
} from "../providerInstances";

type SavedRoute = C.SavedReviewProfile["routes"]["discovery"];
const limits: C.ReviewLimits = {
  jobMs: 1200000,
  taskMs: 420000,
  checkMs: 60000,
  preparationMs: 300000,
  modelRequests: 24,
  interventionsPerCandidate: 8,
};
const value = (data: FormData, name: string) => String(data.get(name) ?? "");
const roles = ["discovery", "investigation", "challenge", "reporting"] as const;
const limitationText: Record<C.CapabilityLimitation, string> = {
  "live-support-unverified": "Live support is unverified.",
  "remote-stop-unknown": "Remote stopping is unknown.",
  "provider-retention-unknown": "Provider retention is unknown.",
  "billing-unknown": "Billing is unknown.",
  "native-runtime-unverified": "Native runtime support is unverified.",
  "native-internal-requests-unknown": "Native internal request counts are unknown.",
  "native-runtime-disabled": "Native runtime execution is disabled.",
  "capability-evidence-incomplete": "Retained capability evidence is incomplete.",
};
const operations = ["create", "read", "cancel", "evidence"] as const;
const decodeInspectionQuery = Schema.decodeUnknownSync(C.CapabilityInspectionQuery);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeGrants = Schema.decodeUnknownSync(C.ReviewGrants);
const decodeProfileEdit = Schema.decodeUnknownSync(C.ReviewProfileEdit);
const decodeExecutionCommand = Schema.decodeUnknownSync(C.ReviewExecutionCommand);
const isT3ReviewModel = Schema.is(C.T3ProviderReviewModel);
function GrantFields({ repositories }: { repositories: ReadonlyArray<C.PublicReviewRepository> }) {
  return (
    <fieldset>
      <legend>Exact repository and operation grants</legend>
      {repositories
        .filter((repository) => !repository.retired)
        .map((repository) => (
          <div key={repository.id}>
            <span>{repository.id}</span>
            {operations.map((operation) => (
              <label key={operation}>
                <input type="checkbox" name={`${repository.id}:operation`} value={operation} />
                {operation}
              </label>
            ))}
          </div>
        ))}
    </fieldset>
  );
}
const grantsFrom = (data: FormData, repositories: ReadonlyArray<C.PublicReviewRepository>) =>
  decodeGrants(
    repositories
      .filter((repository) => !repository.retired)
      .map((repository) => ({
        repositoryId: repository.id,
        operations: data.getAll(`${repository.id}:operation`),
      }))
      .filter((grant) => grant.operations.length),
  );

/** A saved connection owns instance routing; picking a model cannot replace that instance. */
function ReviewRoleSelection({
  role,
  previous,
  connections,
  entries,
  environmentSettings,
  busy,
  openSetup,
  invalidate,
}: {
  role: C.ReviewRole;
  previous: SavedRoute | undefined;
  connections: ReadonlyArray<C.PublicReviewConnection>;
  entries: ReadonlyArray<ProviderInstanceEntry>;
  environmentSettings: C.UnifiedSettings;
  busy: boolean;
  openSetup: (instanceId: C.ProviderInstanceId) => void;
  invalidate: () => void;
}) {
  const [connectionId, setConnectionId] = useState(previous?.connectionId ?? "");
  const [model, setModel] = useState(previous?.model ?? "");
  const connection = connections.find((item) => item.id === connectionId && !item.retired);
  const native = connection?.native;
  const instanceId =
    native?.contract === "native-trusted-host-v1" ? native.providerInstanceId : null;
  const entry = entries.find((item) => item.instanceId === instanceId);
  const options = entry ? getAppModelOptionsForInstance(environmentSettings, entry, model) : [];
  const isT3 = connection?.kind === "t3-provider";
  const disabledReason = (_instanceId: C.ProviderInstanceId, selected: string) => {
    if (
      connection &&
      [
        "T3_BINDING_UNAVAILABLE",
        "T3_EXTERNAL_UNSUPPORTED",
        "T3_REVIEW_DRIVER_UNSUPPORTED",
        "T3_REVIEW_PROFILE_UNSUPPORTED",
      ].includes(connection.availability.code)
    )
      return `${connection.availability.code}: ${connection.availability.message}`;
    if (!entry) return "The saved T3 instance is missing from this environment.";
    if (!entry.enabled) return "The saved T3 instance is disabled.";
    if (!entry.isAvailable) return "The saved T3 instance is unavailable.";
    if (entry.driverKind !== "opencode") return "This driver does not support automated review.";
    if (!isT3ReviewModel(selected)) return "This exact model identifier is unsupported for review.";
    if (options.find((item) => item.slug === selected)?.isUnavailable)
      return "The saved model is unavailable in this instance's catalog.";
    return null;
  };
  return (
    <>
      <label>
        {role} connection
        <select
          name={`${role}:connection`}
          defaultValue={connectionId}
          required
          onChange={(event) => {
            setConnectionId(event.target.value);
            setModel("");
            invalidate();
          }}
        >
          <option value="" disabled>
            Select connection
          </option>
          {connectionId && !connection && (
            <option value={connectionId}>{connectionId} · missing or retired</option>
          )}
          {connections
            .filter((item) => !item.retired)
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} · {item.id} · {item.native?.contract ?? item.kind}
                {item.dialect && ` · ${item.dialect}`}
                {item.routing &&
                  ` · requested ${item.routing.selection === "only" ? item.routing.providerSlug : "router-selected"}`}{" "}
                · {item.availability.code}
              </option>
            ))}
        </select>
      </label>
      {connectionId && !connection && (
        <p role="alert">
          Saved connection {connectionId} is missing or retired. Choose a connection explicitly.
        </p>
      )}
      {isT3 && instanceId ? (
        <>
          <p>
            Saved T3 instance: {instanceId}. {connection.availability.code}:{" "}
            {connection.availability.message}
          </p>
          {model && disabledReason(instanceId, model) && (
            <p role="alert">
              {disabledReason(instanceId, model)} Saved model: {model}.
            </p>
          )}
          <ProviderModelPicker
            activeInstanceId={instanceId}
            model={model}
            triggerLabel={model || "Choose exact model"}
            triggerAriaLabel={`${role} T3 model`}
            lockedProvider={null}
            instanceEntries={entry ? [entry] : []}
            modelOptionsByInstance={new Map([[instanceId, options]])}
            disabled={busy}
            onOpenProviderSetup={openSetup}
            getModelDisabledReason={disabledReason}
            onInstanceModelChange={(selectedInstance, selectedModel) => {
              if (
                selectedInstance !== instanceId ||
                disabledReason(selectedInstance, selectedModel)
              )
                return;
              setModel(selectedModel);
              invalidate();
            }}
          />
          <input type="hidden" name={`${role}:model`} value={model} />
          <Button type="button" variant="outline" onClick={() => openSetup(instanceId)}>
            Open provider setup for {role}
          </Button>
          <label>
            <input type="checkbox" name={`${role}:nativeTrust`} required />I trust this
            environment's provider installation and host for {role}.
          </label>
          <p>
            Saving keeps this exact selection. Running requires qualified runtime, model and role
            support. Internal requests, cost, remote work and detached processes remain unknown.
          </p>
        </>
      ) : (
        <label>
          {role} exact model
          <Input key={connectionId} name={`${role}:model`} defaultValue={model} required />
        </label>
      )}
    </>
  );
}

/** Private command inputs are entered afresh; status never repopulates secrets or backend paths. */
export function ReviewSettings({
  environmentId,
  client: supplied,
}: {
  environmentId: C.EnvironmentId;
  client?: ReviewClient;
}) {
  const client = useMemo(
    () => supplied ?? new ReviewClient(environmentId),
    [environmentId, supplied],
  );
  const environment = useEnvironment(environmentId);
  const environmentSettings = useEnvironmentSettings(environmentId);
  const entries = sortProviderInstanceEntries(
    applyProviderInstanceSettings(
      deriveProviderInstanceEntries(environment?.serverConfig?.providers ?? []),
      environmentSettings,
    ),
  );
  const navigate = useNavigate();
  const openSetup = (instanceId: C.ProviderInstanceId) => {
    void navigate({ to: "/settings/providers", search: { environmentId, instanceId } });
  };
  const [selectedInstance, setSelectedInstance] = useState(NO_PROVIDER_MODEL_SELECTION.instanceId);
  const selectedEntry = entries.find((entry) => entry.instanceId === selectedInstance);
  const selectedInstanceIssue =
    selectedInstance === NO_PROVIDER_MODEL_SELECTION.instanceId
      ? null
      : !selectedEntry
        ? `Selected T3 instance ${selectedInstance} is missing. Choose an available instance explicitly.`
        : !selectedEntry.enabled
          ? `Selected T3 instance ${selectedInstance} is disabled. Choose an available instance explicitly.`
          : !selectedEntry.isAvailable
            ? `Selected T3 instance ${selectedInstance} is unavailable. Choose an available instance explicitly.`
            : null;
  const [settings, setSettings] = useState<C.PublicReviewSettingsV2 | null>(null);
  const [deepSecuritySettings, setDeepSecuritySettings] =
    useState<C.DeepSecuritySettingsStatus | null>(null);
  const [deepSecuritySettingsError, setDeepSecuritySettingsError] = useState(false);
  const [projects, setProjects] = useState<ReadonlyArray<{ id: C.ProjectId; title: string }>>([]);
  const [notice, setNotice] = useState("");
  const [preparedRevision, setPreparedRevision] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const firstUseShown = useRef(false);
  const [showFirstUse, setShowFirstUse] = useState(false);
  const generation = useRef(0);
  const [kind, setKind] = useState<
    C.ReviewConnectionCommand["kind"] | "deepseek-nonthinking-json-v1" | "openrouter-strict-v1"
  >("openai-responses");
  const [routing, setRouting] = useState<"router-selected" | "only">("router-selected");
  const [editing, setEditing] = useState<C.PublicReviewSettings["profiles"][number] | null>(null);
  const [issued, setIssued] = useState<C.IssuedReviewToken | null>(null);
  const capabilityGeneration = useRef(0);
  const capabilityRequests = useRef<Partial<Record<C.ReviewRole, number>>>({});
  const [inspections, setInspections] = useState<
    Partial<
      Record<
        C.ReviewRole,
        { pending?: boolean; result?: C.PublicCapabilityInspection; error?: string }
      >
    >
  >({});
  const invalidateCapabilities = () => {
    capabilityGeneration.current++;
    setInspections({});
  };
  const inspectCapabilities = async (form: HTMLFormElement, role: C.ReviewRole) => {
    const current = capabilityGeneration.current;
    const request = (capabilityRequests.current[role] ?? 0) + 1;
    capabilityRequests.current[role] = request;
    const data = new FormData(form);
    const id = value(data, `${role}:connection`);
    const model = value(data, `${role}:model`);
    const isCurrent = () =>
      current === capabilityGeneration.current &&
      request === capabilityRequests.current[role] &&
      form.isConnected &&
      value(new FormData(form), `${role}:connection`) === id &&
      value(new FormData(form), `${role}:model`) === model;
    try {
      decodeInspectionQuery({ model, role });
      const connectionId = decodeConnectionId(id);
      if (!id || client.environmentId !== environmentId) throw new Error("Unavailable selection");
      setInspections((previous) => ({ ...previous, [role]: { pending: true } }));
      const result = await client.capabilities(connectionId, model, role);
      if (isCurrent()) setInspections((previous) => ({ ...previous, [role]: { result } }));
    } catch {
      if (isCurrent())
        setInspections((previous) => ({
          ...previous,
          [role]: {
            error:
              "Capability inspection is unavailable. Select an exact connection and model with owner access.",
          },
        }));
    }
  };
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    generation.current++;
    capabilityGeneration.current++;
    // oxlint-disable-next-line react/set-state-in-effect -- Clear the previous environment's private settings before painting a new connection.
    setInspections({});
    setSettings(null);
    setDeepSecuritySettings(null);
    setDeepSecuritySettingsError(false);
    setPreparedRevision(null);
    setProjects([]);
    setEditing(null);
    setIssued(null);
    setError("");
    setNotice("");
    setBusy(false);
    setKind("openai-responses");
    setSelectedInstance(NO_PROVIDER_MODEL_SELECTION.instanceId);
    setRouting("router-selected");
    setShowFirstUse(false);
    firstUseShown.current = false;
    return () => {
      generation.current++;
      capabilityGeneration.current++;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Both the client and environment identify the settings authority to invalidate.
  }, [client, environmentId]);
  const load = useCallback(
    async (current: number) => {
      const status = await client.settings();
      if (current === generation.current) setSettings(status);
    },
    [client],
  );
  useEffect(() => {
    if (client.environmentId !== environmentId) return;
    let active = true;
    void Promise.all([client.settings(), client.projects()])
      .then(([status, activeProjects]) => {
        if (active) {
          setSettings(status);
          setProjects(activeProjects);
        }
      })
      .catch(() => {
        if (active)
          setError(
            "Owner access and a connected selected environment are required for review setup.",
          );
      });
    return () => {
      active = false;
    };
  }, [client, environmentId]);
  useEffect(() => {
    if (client.environmentId !== environmentId) return;
    let active = true;
    void client.deepSecuritySettings().then(
      (status) => {
        if (active) setDeepSecuritySettings(status);
      },
      () => {
        if (active) setDeepSecuritySettingsError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [client, environmentId]);
  useEffect(() => {
    const element = root.current;
    return () => {
      for (const input of element?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input[type="password"],textarea[readonly]',
      ) ?? [])
        input.value = "";
    };
  }, []);
  const save = async (
    operation: (isCurrent: () => boolean) => Promise<string | void>,
    form?: HTMLFormElement,
  ) => {
    const current = generation.current;
    invalidateCapabilities();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const message = await operation(() => current === generation.current);
      if (current !== generation.current) return;
      form?.reset();
      setNotice(message ?? "Review setup saved.");
      await load(current);
    } catch {
      if (current !== generation.current) return;
      setError(
        "Review setup could not be saved. Check owner access, exact versions and input values. Private values were not returned by status.",
      );
    } finally {
      if (current === generation.current) setBusy(false);
    }
  };
  const executionFrom = (data: FormData) => {
    const selected = value(data, "preparationInstallation");
    const acknowledged = data.has("preparationTrust");
    const installation = settings?.secretPreparation.installations.find(
      (item) => `${item.installationId}:${item.rulesId}` === selected,
    );
    if ((selected || acknowledged) && (!installation || !acknowledged))
      throw new Error("Choose and acknowledge explicit preparation.");
    const imageId = value(data, "imageId");
    if (!imageId && !installation) return {};
    return decodeExecutionCommand({
      runtime: imageId
        ? {
            imageId,
            dockerPath: value(data, "dockerPath"),
            dockerHost: value(data, "dockerHost"),
          }
        : null,
      preparation: {
        registry: value(data, "registry"),
        commands: value(data, "commands") ? JSON.parse(value(data, "commands")) : [],
      },
      scripts: false,
      ...(installation && settings
        ? {
            schemaVersion: 2,
            secretPreparation: {
              mode: "trusted-static-host-v1",
              installationId: installation.installationId,
              rulesId: installation.rulesId,
              modelInputPolicy: "closed-model-text-v1",
              trustAcknowledgement: {
                contractId: settings.secretPreparation.contract.contractId,
                contractDigest: settings.secretPreparation.contract.contractDigest,
              },
            },
          }
        : {}),
    });
  };
  const prepareProfile = (form: HTMLFormElement, retry = false) => {
    const data = new FormData(form);
    void save(async (isCurrent) => {
      if (!settings) throw new Error("Preparation settings are unavailable.");
      const profile = settings.profiles.find(
        (record) =>
          `${record.profile.id}:${record.profile.version}` === value(data, "preparationProfile"),
      );
      const installation = settings.secretPreparation.installations.find(
        (item) =>
          `${item.installationId}:${item.rulesId}` === value(data, "preparationInstallation"),
      );
      if (!profile || (!retry && (!installation || !data.has("preparationTrust"))))
        throw new Error("Choose and acknowledge explicit preparation.");
      let executionId = retry ? preparedRevision : null;
      if (!retry && installation) {
        const result = await client.saveExecution(executionFrom(data));
        executionId = result.id;
        if (!isCurrent()) return;
        setPreparedRevision(executionId);
      }
      if (!executionId) throw new Error("No saved preparation revision.");
      try {
        const saved = await client.saveProfile({
          id: profile.profile.id,
          expectedVersion: profile.profile.version,
          routes: profile.profile.routes,
          limits: profile.profile.limits,
          securityMethod: profile.profile.securityMethod,
          executionId,
        });
        if (isCurrent()) setPreparedRevision(null);
        return `Saved prepared execution ${executionId}; profile ${saved.id} version ${saved.version}.`;
      } catch (cause) {
        if (isCurrent()) await load(generation.current);
        throw cause;
      }
    });
  };
  const submit = (
    event: FormEvent<HTMLFormElement>,
    operation: (data: FormData, isCurrent: () => boolean) => Promise<string | void>,
  ) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void save((isCurrent) => operation(data, isCurrent), form);
  };
  const describeRoute = (
    role: C.ReviewRole,
    route: SavedRoute | NonNullable<SavedRoute["fallback"]>,
  ) => {
    const connection = settings?.connections.find((item) => item.id === route.connectionId);
    const retained = settings?.retainedConnections?.find((item) => item.id === route.connectionId);
    const description = connection ?? retained;
    const native = connection?.native;
    const mode =
      route.nativeContract === "native-trusted-host-v1"
        ? "Trusted host v1"
        : native?.contract === "fixed-policy-v1"
          ? "Fixed policy v1 · unavailable"
          : description?.dialect
            ? `${description.kind} · ${description.dialect}${description.routing ? ` · requested ${description.routing.selection === "only" ? description.routing.providerSlug : "router-selected"}` : ""}`
            : (description?.kind ?? "original contract");
    const compatibility =
      native?.contract === "native-trusted-host-v1"
        ? (native.compatibility.find(
            (item) => item.role === role && item.requestedModel === route.model,
          )?.state ?? "unverified")
        : (connection?.availability.code ?? "unavailable");
    return `${route.connectionId} · ${route.model} · ${mode}${!connection && retained ? " · retired/unavailable" : ""} · compatibility: ${compatibility}${connection?.kind === "t3-provider" ? ` · instance ${native?.contract === "native-trusted-host-v1" ? native.providerInstanceId : "unavailable"} · ${connection.availability.code}: ${connection.availability.message}` : ""}`;
  };
  const retire = (operation: () => Promise<unknown>) =>
    void save(async () => {
      await operation();
    });
  if (client.environmentId !== environmentId)
    return <p role="alert">Select and reconnect the intended review environment.</p>;
  return (
    <section ref={root} aria-label="Review setup" className="flex flex-col gap-5 p-6">
      <div>
        <h2 className="text-lg font-semibold">Review setup</h2>
        <p>
          Setup requires owner access. Connections, execution and profiles are immutable revisions;
          save a new profile version to choose a new connection. Existing jobs retain their original
          choices.
        </p>
        <p className="text-sm text-muted-foreground">
          Direct Responses, Anthropic Messages and supported Chat Completions routes require
          separate direct connections. Existing T3 providers use their environment's setup and
          sign-in. Saving a connection does not establish live support. Trusted host v1 requires
          qualification of the exact runtime, model and role. Fixed policy v1 remains unavailable.
          Source-only execution is useful; optional checks remain unavailable until a supported
          managed runtime is configured.
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {settings && (
        <>
          <TargetProfileSettings
            key={client.environmentId}
            repositoryIds={settings.repositories
              .filter((repository) => !repository.retired)
              .map((repository) => repository.id)}
            load={(repositoryId) => client.targetProfiles(repositoryId)}
            save={(registration) => client.saveTargetProfile(registration)}
            remove={(repositoryId, profileId) =>
              client.removeTargetProfile(repositoryId, profileId)
            }
          />
          <DeepSecuritySettingsOption
            key={client.environmentId}
            status={deepSecuritySettings}
            unavailable={deepSecuritySettingsError}
            save={async (edit) => {
              const saved = await client.deepSecuritySave(edit);
              setDeepSecuritySettings(saved);
              setDeepSecuritySettingsError(false);
              return saved;
            }}
          />
          <section>
            <h3>Availability</h3>
            <p>
              {settings.storage.code}: {settings.storage.message}
            </p>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => retire(() => client.activateSources())}
            >
              Activate retained source storage
            </Button>
            <p className="text-sm text-muted-foreground">
              Canonical registered roots are retained. Saved symlinks are unsupported; pathname/Git
              containment has recorded limits. Capture uses 750 ms settling, 5000 ms coalescing and
              three retries.
            </p>
          </section>
          <form
            aria-label="Save review connection"
            onSubmit={(event) =>
              submit(event, async (data, isCurrent) => {
                const connection: C.ReviewConnectionCommand =
                  kind === "t3-provider"
                    ? (() => {
                        if (!data.has("nativeTrust"))
                          throw new Error("Trusted host acknowledgement required.");
                        // Streamed catalogs can remove a choice without a change event. Save only the explicit current selection.
                        if (
                          !selectedEntry?.enabled ||
                          !selectedEntry.isAvailable ||
                          value(data, "providerInstanceId") !== selectedInstance
                        )
                          throw new Error("Choose an available T3 instance explicitly.");
                        return {
                          kind,
                          label: value(data, "label"),
                          nativeContract: "native-trusted-host-v1" as const,
                          providerInstanceId: selectedInstance,
                          reviewProfileId: "opencode-2-review-v1",
                        };
                      })()
                    : kind === "openrouter-strict-v1"
                      ? {
                          kind: "chat-completions",
                          dialect: "openrouter-strict-v1",
                          label: value(data, "label"),
                          endpoint: "https://openrouter.ai/api/v1/chat/completions",
                          routing:
                            routing === "only"
                              ? { selection: "only", providerSlug: value(data, "providerSlug") }
                              : { selection: "router-selected" },
                        }
                      : kind === "deepseek-nonthinking-json-v1"
                        ? {
                            kind: "chat-completions",
                            dialect: "deepseek-nonthinking-json-v1",
                            label: value(data, "label"),
                            endpoint: "https://api.deepseek.com/beta/chat/completions",
                          }
                        : kind === "chat-completions"
                          ? {
                              kind,
                              dialect: "openai-strict",
                              label: value(data, "label"),
                              endpoint: value(data, "endpoint"),
                            }
                          : kind !== "claude-native"
                            ? {
                                kind,
                                label: value(data, "label"),
                                endpoint: value(data, "endpoint"),
                              }
                            : {
                                kind,
                                label: value(data, "label"),
                                nativeContract: "native-trusted-host-v1",
                                providerInstanceId: C.ProviderInstanceId.make(
                                  value(data, "providerInstanceId"),
                                ),
                                expectedRuntimeVersion: C.NativeRuntimeVersion.make(
                                  value(data, "expectedRuntimeVersion"),
                                ),
                              };
                const secret = value(data, "secret");
                const result = await client.saveConnection(
                  connection,
                  kind !== "claude-native" && kind !== "t3-provider" && secret ? secret : undefined,
                );
                if (isCurrent()) {
                  setKind("openai-responses");
                  setSelectedInstance(NO_PROVIDER_MODEL_SELECTION.instanceId);
                  setRouting("router-selected");
                }
                return `Saved new connection ${result.id}. Select this ID in a new profile version.`;
              })
            }
            className="flex flex-col gap-2"
          >
            <fieldset disabled={busy}>
              <legend>New immutable connection</legend>
              <label>
                Review route
                <select
                  value={kind}
                  onChange={(event) => {
                    const selected = event.target.value;
                    setSelectedInstance(NO_PROVIDER_MODEL_SELECTION.instanceId);
                    setKind(
                      selected === "t3-provider"
                        ? "t3-provider"
                        : selected === "openrouter-strict-v1"
                          ? "openrouter-strict-v1"
                          : selected === "deepseek-nonthinking-json-v1"
                            ? "deepseek-nonthinking-json-v1"
                            : selected === "claude-native"
                              ? "claude-native"
                              : selected === "chat-completions"
                                ? "chat-completions"
                                : selected === "anthropic-messages"
                                  ? "anthropic-messages"
                                  : "openai-responses",
                    );
                    setShowFirstUse(selected === "claude-native" && !firstUseShown.current);
                    if (selected === "claude-native") firstUseShown.current = true;
                  }}
                >
                  <option value="t3-provider">Existing T3 provider · Trusted host v1</option>
                  <option value="openai-responses">Direct Responses</option>
                  <option value="chat-completions">
                    Chat Completions · openai-strict · unverified
                  </option>
                  <option value="deepseek-nonthinking-json-v1">
                    DeepSeek · nonthinking JSON · unverified
                  </option>
                  <option value="openrouter-strict-v1">
                    OpenRouter · strict routed Chat · unverified
                  </option>
                  <option value="anthropic-messages">Anthropic Messages · unverified</option>
                  <option value="claude-native">
                    Claude native · Trusted host v1 · unavailable
                  </option>
                </select>
              </label>
              <label>
                Connection label
                <Input name="label" required />
              </label>
              {kind === "t3-provider" ? (
                <>
                  <p>
                    Use the provider already configured in environment {environmentId}. Sign in
                    through its existing provider settings.
                  </p>
                  <label>
                    Existing T3 instance
                    <select
                      name="providerInstanceId"
                      required
                      value={
                        selectedInstance === NO_PROVIDER_MODEL_SELECTION.instanceId
                          ? ""
                          : selectedInstance
                      }
                      onChange={(event) =>
                        setSelectedInstance(C.ProviderInstanceId.make(event.target.value))
                      }
                    >
                      <option value="" disabled>
                        Select T3 instance
                      </option>
                      {selectedInstance !== NO_PROVIDER_MODEL_SELECTION.instanceId &&
                        !selectedEntry && (
                          <option value={selectedInstance} disabled>
                            {selectedInstance} · missing
                          </option>
                        )}
                      {entries.map((entry) => (
                        <option
                          key={entry.instanceId}
                          value={entry.instanceId}
                          disabled={!entry.enabled || !entry.isAvailable}
                        >
                          {entry.displayName} · {entry.instanceId}
                          {!entry.enabled
                            ? " · disabled"
                            : !entry.isAvailable
                              ? " · unavailable"
                              : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedInstanceIssue && <p role="alert">{selectedInstanceIssue}</p>}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={selectedInstance === NO_PROVIDER_MODEL_SELECTION.instanceId}
                    onClick={() => openSetup(selectedInstance)}
                  >
                    Open selected provider setup
                  </Button>
                  <label>
                    <input type="checkbox" name="nativeTrust" required />I trust this environment's
                    provider installation, host and administrator settings.
                  </label>
                  <p>
                    The provider can load local configuration and helpers. There is no hard host,
                    filesystem or network sandbox. Review tools and evidence are validated; internal
                    requests, cost, remote work and detached-process stop are unknown. Saving
                    configures a connection; it does not qualify runtime support.
                  </p>
                </>
              ) : kind !== "claude-native" ? (
                <>
                  <label>
                    {kind === "openrouter-strict-v1"
                      ? "OpenRouter fixed HTTPS endpoint"
                      : kind === "deepseek-nonthinking-json-v1"
                        ? "DeepSeek fixed HTTPS endpoint"
                        : kind === "chat-completions"
                          ? "Chat Completions HTTPS endpoint"
                          : kind === "anthropic-messages"
                            ? "Messages HTTPS endpoint"
                            : "Responses HTTPS endpoint"}
                    <Input
                      key={kind}
                      name="endpoint"
                      type="url"
                      required
                      readOnly={
                        kind === "deepseek-nonthinking-json-v1" || kind === "openrouter-strict-v1"
                      }
                      defaultValue={
                        kind === "openrouter-strict-v1"
                          ? "https://openrouter.ai/api/v1/chat/completions"
                          : kind === "deepseek-nonthinking-json-v1"
                            ? "https://api.deepseek.com/beta/chat/completions"
                            : ""
                      }
                    />
                  </label>
                  {kind === "openrouter-strict-v1" && (
                    <>
                      <p>
                        OpenRouter strict routed Chat requires a supported literal namespace/model.
                        Presets, router models and variants are unsupported. Compatibility is
                        unverified; requested routing does not prove the serving provider.
                      </p>
                      <label>
                        Requested routing
                        <select
                          name="routing"
                          value={routing}
                          onChange={(event) =>
                            setRouting(event.target.value === "only" ? "only" : "router-selected")
                          }
                        >
                          <option value="router-selected">Router selected service</option>
                          <option value="only">One requested provider slug</option>
                        </select>
                      </label>
                      {routing === "only" && (
                        <label>
                          Requested provider slug
                          <Input name="providerSlug" required maxLength={256} />
                        </label>
                      )}
                    </>
                  )}
                  {kind === "deepseek-nonthinking-json-v1" && (
                    <p>
                      DeepSeek JSON output uses the official beta endpoint with thinking disabled.
                      Model compatibility is unverified; original local tool and evidence validation
                      remains required.
                    </p>
                  )}
                  <label>
                    Provider API key
                    <Input nativeInput name="secret" type="password" autoComplete="off" />
                  </label>
                </>
              ) : (
                <>
                  <p>Trusted host v1 · environment {environmentId} · exact runtime unavailable</p>
                  {showFirstUse && (
                    <p>
                      This route uses the signed-in Claude installation on the selected environment.
                      It trusts that host and its administrator settings. Review tools and evidence
                      are checked by the engine; the CLI can run local configuration or helpers.
                      Internal requests, billing and detached-process stop are unknown. Exact
                      runtime compatibility is required.
                    </p>
                  )}
                  <label>
                    Selected environment Claude instance
                    <select name="providerInstanceId" required defaultValue="">
                      <option value="" disabled>
                        Select Claude instance
                      </option>
                      {(settings.nativeInstances ?? []).map((instance) => (
                        <option
                          key={instance.providerInstanceId}
                          value={instance.providerInstanceId}
                          disabled={instance.availability.status !== "configured"}
                        >
                          {instance.providerInstanceId} · {instance.availability.code}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Expected runtime declaration
                    <Input name="expectedRuntimeVersion" required placeholder="2.1.295" />
                  </label>
                  <p>
                    Sign in with Claude on this environment using its native sign-in. Saving retains
                    an unverified revision; native credential status stays unknown. Managed
                    execution is configured separately.
                  </p>
                </>
              )}
            </fieldset>
            <Button type="submit" disabled={busy}>
              Save connection
            </Button>
          </form>
          <ul>
            {settings.connections.map((connection) => (
              <li key={connection.id}>
                {connection.label} · {connection.id} · {connection.kind}
                {connection.dialect && ` · ${connection.dialect}`}
                {connection.routing &&
                  ` · requested ${connection.routing.selection === "only" ? connection.routing.providerSlug : "router-selected"}`}
                <p>
                  {connection.availability.code}: {connection.availability.message}
                </p>
                {connection.native && (
                  <p>
                    {connection.native.contract === "fixed-policy-v1" ? (
                      "Fixed policy v1 · unavailable"
                    ) : (
                      <>
                        Trusted host v1 · {connection.native.providerInstanceId} · configuration:{" "}
                        {connection.native.configuration.code} · native credential:{" "}
                        {connection.native.credential.status} · compatibility:{" "}
                        {connection.native.compatibility.length
                          ? connection.native.compatibility
                              .map((item) => `${item.role}/${item.requestedModel}: ${item.state}`)
                              .join(", ")
                          : "unverified"}
                      </>
                    )}
                  </p>
                )}
                {!connection.retired && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => retire(() => client.retireConnection(connection.id))}
                  >
                    Retire connection {connection.id}
                  </Button>
                )}
                {connection.kind !== "claude-native" && connection.kind !== "t3-provider" && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => retire(() => client.removeCredential(connection.id))}
                  >
                    Remove credential {connection.id}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <form
            aria-label="Revise provider credential"
            onSubmit={(event) =>
              submit(event, async (data) => {
                const result = await client.putCredential(
                  value(data, "connectionId"),
                  value(data, "secret"),
                );
                return `Saved credential as new connection ${result.id}. Original profiles are unchanged; choose the new ID explicitly.`;
              })
            }
          >
            <fieldset disabled={busy}>
              <legend>Provider-key revision</legend>
              <label>
                Original direct connection ID
                <Input name="connectionId" required />
              </label>
              <label>
                Replacement provider key
                <Input nativeInput name="secret" type="password" autoComplete="off" required />
              </label>
            </fieldset>
            <Button type="submit" disabled={busy}>
              Save credential revision
            </Button>
          </form>
          <form
            aria-label="Save execution configuration"
            onSubmit={(event) =>
              submit(event, async (data) => {
                const imageId = value(data, "imageId");
                const result = await client.saveExecution(executionFrom(data));
                return `Saved execution ${result.id}. ${imageId ? "Runtime eligibility is checked when used." : "Source-only; requested checks will be recorded as unavailable."}`;
              })
            }
          >
            <fieldset disabled={busy}>
              <legend>Immutable check execution</legend>
              <p>
                Leave runtime fields empty to save source-only execution. Configured workers receive
                no provider keys or application tokens. Preparation uses a credentials-free bridge
                with source validation, which is not an egress firewall.
              </p>
              <label>
                Immutable managed image SHA-256 (optional)
                <Input name="imageId" />
              </label>
              <label>
                Owner-entered Docker executable
                <Input name="dockerPath" />
              </label>
              <label>
                Owner-entered local Docker socket URL
                <Input name="dockerHost" />
              </label>
              <label>
                HTTPS npm registry
                <Input name="registry" defaultValue="https://registry.npmjs.org/" />
              </label>
              <label>
                Explicit preparation commands as JSON arrays (optional)
                <textarea name="commands" />
              </label>
              <p>Lifecycle scripts remain disabled. Preparation commands default empty.</p>
            </fieldset>
            <section id="secretPreparation" aria-label="Explicit secret preparation">
              <h3>Static secret preparation · trusted host</h3>
              <p>Rule matches masked; some material withheld. Detection can miss secrets.</p>
              <p>{settings.secretPreparation.contract.description}</p>
              <p>
                Empty runtime fields create a new source-only execution. Enter private runtime and
                dependency preparation settings afresh; prior execution settings are not copied.
              </p>
              {settings.secretPreparation.installations.length === 0 && (
                <p>
                  Preparation unavailable: no qualified installation is declared. Setup locator:
                  secretPreparation.
                </p>
              )}
              <label>
                Qualified installation and rules
                <select
                  name="preparationInstallation"
                  defaultValue=""
                  disabled={busy || settings.secretPreparation.installations.length === 0}
                >
                  <option value="" disabled>
                    Select qualified installation
                  </option>
                  {settings.secretPreparation.installations.map((item) => (
                    <option
                      key={`${item.installationId}:${item.rulesId}`}
                      value={`${item.installationId}:${item.rulesId}`}
                    >
                      {item.installationId} · {item.rulesId} · {item.toolVersion} · {item.platform}/
                      {item.architecture}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Existing profile for new version
                <select name="preparationProfile" defaultValue="" disabled={busy}>
                  <option value="" disabled>
                    Select profile version
                  </option>
                  {settings.profiles
                    .filter((record) => !record.retired)
                    .map((record) => (
                      <option
                        key={`${record.profile.id}:${record.profile.version}`}
                        value={`${record.profile.id}:${record.profile.version}`}
                      >
                        {record.profile.id} version {record.profile.version}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  name="preparationTrust"
                  disabled={busy || settings.secretPreparation.installations.length === 0}
                />
                I acknowledge this displayed trusted host contract.
              </label>
              <Button
                type="button"
                disabled={busy || settings.secretPreparation.installations.length === 0}
                onClick={(event) => {
                  const form = event.currentTarget.form;
                  if (form) prepareProfile(form);
                }}
              >
                Create prepared execution and profile version
              </Button>
              {preparedRevision && (
                <div role="status">
                  <p>
                    Saved preparation execution {preparedRevision}. The unused execution is retained
                    if the profile version conflicts. Select the current profile version and retry
                    explicitly.
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={(event) => {
                      const form = event.currentTarget.form;
                      if (form) prepareProfile(form, true);
                    }}
                  >
                    Retry saved preparation revision
                  </Button>
                </div>
              )}
              <ul>
                {settings.secretPreparation.executions.map((entry) => (
                  <li key={entry.executionId}>
                    {entry.executionId} · {entry.selection?.mode ?? "legacy-unprepared"} ·{" "}
                    {entry.availability.code}: {entry.availability.message}
                  </li>
                ))}
              </ul>
            </section>
            <Button type="submit" disabled={busy}>
              Save execution
            </Button>
          </form>
          <ul>
            {settings.execution.map((execution) => (
              <li key={execution.id}>
                {execution.id} · {execution.availability.code}
                <p>{execution.availability.message}</p>
                {!execution.retired && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => retire(() => client.retireExecution(execution.id))}
                  >
                    Retire execution {execution.id}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <form
            key={editing ? `${editing.profile.id}:${editing.profile.version}` : "new-profile"}
            aria-label="Save review profile"
            onInput={invalidateCapabilities}
            onChange={invalidateCapabilities}
            onSubmit={(event) =>
              submit(event, async (data, isCurrent) => {
                const routes = Object.fromEntries(
                  roles.map((role) => {
                    const previous = editing?.profile.routes[role];
                    const connectionId = value(data, `${role}:connection`);
                    const connection = settings.connections.find(
                      (item) => item.id === connectionId,
                    );
                    if (!connection || connection.retired)
                      throw new Error("Choose an active saved connection explicitly.");
                    if (
                      connection.kind === "t3-provider" &&
                      (!data.has(`${role}:nativeTrust`) || !value(data, `${role}:model`))
                    )
                      throw new Error("Choose an exact model and acknowledge the trusted host.");
                    const contract =
                      connection?.native?.contract === "native-trusted-host-v1"
                        ? "native-trusted-host-v1"
                        : previous?.connectionId === connectionId
                          ? previous.nativeContract
                          : undefined;
                    return [
                      role,
                      {
                        connectionId,
                        model: value(data, `${role}:model`),
                        options: previous?.connectionId === connectionId ? previous.options : {},
                        ...(contract ? { nativeContract: contract } : {}),
                        fallback: data.has(`${role}:removeFallback`)
                          ? null
                          : (previous?.fallback ?? null),
                      },
                    ];
                  }),
                );
                const edit = decodeProfileEdit({
                  id: value(data, "profileId"),
                  expectedVersion: editing?.profile.version ?? 0,
                  executionId: value(data, "executionId"),
                  securityMethod: value(data, "securityMethod"),
                  routes,
                  limits: Object.fromEntries(
                    Object.keys(limits).map((name) => [name, Number(value(data, name))]),
                  ),
                });
                const saved = await client.saveProfile(edit);
                if (isCurrent()) setEditing(null);
                return `Saved profile ${saved.id} version ${saved.version}.`;
              })
            }
          >
            <fieldset disabled={busy}>
              <legend>
                {editing ? `New version after ${editing.profile.version}` : "New four-role profile"}
              </legend>
              <label>
                Profile ID
                <Input name="profileId" defaultValue={editing?.profile.id ?? ""} required />
              </label>
              <label>
                Execution ID
                <select name="executionId" defaultValue={editing?.executionId ?? ""} required>
                  <option value="" disabled>
                    Select execution
                  </option>
                  {settings.execution
                    .filter((record) => !record.retired)
                    .map((record) => (
                      <option key={record.id} value={record.id}>
                        {record.id} · {record.availability.code}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Security review method
                <select
                  name="securityMethod"
                  defaultValue={editing?.profile.securityMethod ?? "current"}
                  required
                >
                  <option value="current">Current</option>
                  <option value="adapted">Adapted · security coverage</option>
                </select>
              </label>
              <p>Adapted reviews track security investigation coverage and remaining work.</p>
              {roles.map((role) => (
                <div key={role}>
                  <ReviewRoleSelection
                    role={role}
                    previous={editing?.profile.routes[role]}
                    connections={settings.connections}
                    entries={entries}
                    environmentSettings={environmentSettings}
                    busy={busy}
                    openSetup={openSetup}
                    invalidate={invalidateCapabilities}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={(event) => {
                      const form = event.currentTarget.form;
                      if (form) void inspectCapabilities(form, role);
                    }}
                  >
                    Inspect capability {role}
                  </Button>
                  {inspections[role] && (
                    <section aria-label={`${role} capability inspection`}>
                      {inspections[role]?.pending && (
                        <p>Inspecting retained capability declarations…</p>
                      )}
                      {inspections[role]?.error && <p role="alert">{inspections[role]?.error}</p>}
                      {inspections[role]?.result &&
                        (() => {
                          const result = inspections[role]!.result!;
                          return (
                            <>
                              <p>Capability status: {result.status}</p>
                              <p>Implementation declarations: {result.advertised.join(", ")}</p>
                              <p>Observed capabilities: {result.observed.join(", ") || "None"}</p>
                              <p>Last validated check: {result.checkedAt ?? "None"}</p>
                              <ul>
                                {result.records.map((record) => (
                                  <li key={record.id}>
                                    {record.source} · {record.outcome} · {record.recordedAt}
                                  </li>
                                ))}
                              </ul>
                              <ul>
                                {result.limitations.map((limitation) => (
                                  <li key={limitation}>{limitationText[limitation]}</li>
                                ))}
                              </ul>
                            </>
                          );
                        })()}
                    </section>
                  )}
                  {editing && (
                    <p>
                      Saved primary: {describeRoute(role, editing.profile.routes[role])}; fallback:{" "}
                      {editing.profile.routes[role].fallback
                        ? describeRoute(role, editing.profile.routes[role].fallback)
                        : "None"}
                      .
                    </p>
                  )}
                  {editing?.profile.routes[role].fallback && (
                    <label>
                      <input type="checkbox" name={`${role}:removeFallback`} />
                      Remove saved {role} fallback
                    </label>
                  )}
                </div>
              ))}
              {Object.entries(limits).map(([name, maximum]) => (
                <label key={name}>
                  {name}
                  <Input
                    type="number"
                    min="1"
                    max={maximum}
                    name={name}
                    defaultValue={editing?.profile.limits[name as keyof C.ReviewLimits] ?? maximum}
                    required
                  />
                </label>
              ))}
              <p>
                Automatic mode additionally caps jobs at 90 seconds and six controllable requests.
                New routes default to no fallback. Existing fallback selections are retained unless
                explicitly removed.
              </p>
            </fieldset>
            <Button type="submit" disabled={busy}>
              Save profile version
            </Button>
            {editing && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  invalidateCapabilities();
                  setEditing(null);
                }}
              >
                New profile
              </Button>
            )}
          </form>
          <ul>
            {settings.profiles.map((record) => (
              <li key={`${record.profile.id}:${record.profile.version}`}>
                {record.profile.id} version {record.profile.version} · execution{" "}
                {record.executionId} · security method: {record.profile.securityMethod}
                {roles.map((role) => (
                  <p key={role}>
                    {role}: {describeRoute(role, record.profile.routes[role])}; fallback:{" "}
                    {record.profile.routes[role].fallback
                      ? describeRoute(role, record.profile.routes[role].fallback)
                      : "None"}
                  </p>
                ))}
                {!record.retired && (
                  <>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        invalidateCapabilities();
                        setEditing(record);
                      }}
                    >
                      Edit profile {record.profile.id}
                    </Button>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => retire(() => client.retireProfile(record.profile.id))}
                    >
                      Retire profile {record.profile.id}
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
          <form
            aria-label="Register review repository"
            onSubmit={(event) =>
              submit(event, async (data) => {
                const result = await client.registerRepository({
                  projectId: C.ProjectId.make(value(data, "projectId")),
                  untrackedPaths: value(data, "untrackedPaths").split("\n").filter(Boolean),
                  capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
                });
                return `Registered repository ${result.id}. Grant this new ID explicitly.`;
              })
            }
          >
            <fieldset disabled={busy}>
              <legend>Authorize a project repository</legend>
              <label>
                Active environment-local project
                <select name="projectId" defaultValue="" required>
                  <option value="" disabled>
                    Select a project
                  </option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Authorized untracked relative paths, one per line
                <textarea name="untrackedPaths" />
              </label>
              <p>A changed project path needs a new registration and new explicit grants.</p>
            </fieldset>
            <Button type="submit" disabled={busy}>
              Register repository
            </Button>
          </form>
          <ul>
            {settings.repositories.map((repository) => (
              <li key={repository.id}>
                {repository.id} · project {repository.projectId} · capture{" "}
                {repository.capture.settlingMs}/{repository.capture.maximumCoalescingMs}/
                {repository.capture.retries}
                <p>
                  {repository.availability.code}: {repository.availability.message}
                </p>
                {!repository.retired && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => retire(() => client.retireRepository(repository.id))}
                  >
                    Retire repository {repository.id}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <form
            aria-label="Save requirement source"
            onSubmit={(event) =>
              submit(event, async (data) => {
                const result = await client.saveSource({
                  repositoryId: value(data, "repositoryId"),
                  sourceId: value(data, "sourceId"),
                  expectedVersion: Number(value(data, "expectedVersion")),
                  path: value(data, "path"),
                });
                return `Saved document source ${result.sourceId} version ${result.version}.`;
              })
            }
          >
            <fieldset disabled={busy}>
              <legend>Versioned normative document</legend>
              <label>
                Registered repository ID
                <Input name="repositoryId" required />
              </label>
              <label>
                Opaque document source ID
                <Input name="sourceId" required />
              </label>
              <label>
                Expected current source version
                <Input name="expectedVersion" type="number" min="0" defaultValue="0" required />
              </label>
              <label>
                Exact safe relative document path
                <Input name="path" required />
              </label>
              <p>
                Use the strict v1 document format in the review guide. Manual expectations keep
                their literal submitted meaning.
              </p>
            </fieldset>
            <Button type="submit" disabled={busy}>
              Save document mapping
            </Button>
          </form>
          <ul>
            {settings.sources.map((source) => (
              <li key={`${source.repositoryId}:${source.sourceId}:${source.version}`}>
                {source.repositoryId} · {source.sourceId} version {source.version} · {source.path}
                {!source.retired && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      retire(() => client.retireSource(source.repositoryId, source.sourceId))
                    }
                  >
                    Retire source {source.sourceId}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <form
            aria-label="Grant current review session"
            onSubmit={(event) =>
              submit(event, async (data) => {
                await client.grantCurrentSession(grantsFrom(data, settings.repositories));
                return "Replaced grants for this verified current session only.";
              })
            }
          >
            <GrantFields repositories={settings.repositories} />
            <Button type="submit" disabled={busy}>
              Grant current session
            </Button>
          </form>
          <form
            aria-label="Issue application review token"
            onSubmit={(event) =>
              submit(event, async (data, isCurrent) => {
                const token = await client.issueToken({
                  label: value(data, "tokenLabel"),
                  ttlMs: Number(value(data, "ttlMs")),
                  grants: grantsFrom(data, settings.repositories),
                });
                if (isCurrent()) setIssued(token);
                return "Token returned once; store it privately outside the browser.";
              })
            }
          >
            <fieldset disabled={busy}>
              <legend>Restricted application token · separate from provider keys</legend>
              <label>
                Token label
                <Input name="tokenLabel" required />
              </label>
              <label>
                Token lifetime in milliseconds
                <Input
                  name="ttlMs"
                  type="number"
                  min="1"
                  max="2678400000"
                  defaultValue="3600000"
                  required
                />
              </label>
              <GrantFields repositories={settings.repositories} />
            </fieldset>
            <Button type="submit" disabled={busy}>
              Issue review token
            </Button>
          </form>
          {issued && (
            <div>
              <p>
                Session {issued.sessionId}; expires {issued.expiresAt}
              </p>
              <label>
                One-time application bearer token
                <textarea readOnly autoComplete="off" value={issued.token} />
              </label>
              <Button variant="outline" onClick={() => setIssued(null)}>
                Hide returned token
              </Button>
            </div>
          )}
          <form
            aria-label="Revoke application review token"
            onSubmit={(event) =>
              submit(event, async (data, isCurrent) => {
                await client.revokeToken(C.AuthSessionId.make(value(data, "sessionId")));
                if (isCurrent()) setIssued(null);
                return "Review grants and application session revoked.";
              })
            }
          >
            <label>
              Exact application session ID
              <Input name="sessionId" required />
            </label>
            <Button type="submit" disabled={busy}>
              Revoke review token
            </Button>
          </form>
        </>
      )}
    </section>
  );
}
