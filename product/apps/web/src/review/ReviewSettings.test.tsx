// @vitest-environment jsdom
import { it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import {
  BearerConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { remoteHttpClientLayer } from "@t3tools/client-runtime/rpc";
import { Effect, Layer, Schema } from "effect";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, vi } from "vite-plus/test";
import { ReviewClient } from "./ReviewClient";
import { makeReviewTestRunner as promiseRunner } from "./ReviewTestRunner";
import { ReviewSettings } from "./ReviewSettings";

const catalogState = vi.hoisted(() => ({
  providers: new Map<string, ReadonlyArray<C.ServerProvider>>(),
  settings: new Map<string, C.UnifiedSettings>(),
  reads: [] as string[],
  navigate: vi.fn(),
}));
vi.mock("../state/environments", () => ({
  useEnvironment: (id: string) => {
    catalogState.reads.push(id);
    const providers = catalogState.providers.get(id);
    return providers ? { environmentId: id, serverConfig: { providers } } : null;
  },
}));
vi.mock("../hooks/useSettings", () => ({
  useEnvironmentSettings: (id: string) =>
    catalogState.settings.get(id) ?? C.DEFAULT_UNIFIED_SETTINGS,
  useClientSettings: (select: (settings: C.ClientSettings) => unknown) =>
    select(C.DEFAULT_CLIENT_SETTINGS),
  useUpdateClientSettings: () => () => {},
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => catalogState.navigate }));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => [] }));
beforeEach(() => {
  catalogState.providers.clear();
  catalogState.settings.clear();
  catalogState.reads.length = 0;
  catalogState.navigate.mockClear();
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const environmentId = C.EnvironmentId.make("environment-b");
const prepared: PreparedConnection = {
  environmentId,
  label: "Selected environment",
  httpBaseUrl: "https://environment-b.example.invalid",
  socketUrl: "wss://environment-b.example.invalid/ws",
  httpAuthorization: { _tag: "Bearer", token: "disposable-selected-session" },
  target: new BearerConnectionTarget({
    environmentId,
    label: "Selected environment",
    connectionId: "connection-b",
  }),
};
const decodePublicConnection = Schema.decodeUnknownSync(C.PublicReviewConnection);
const decodeSettings = Schema.decodeUnknownSync(C.PublicReviewSettings);
const decodeProfileEdit = Schema.decodeUnknownSync(C.ReviewProfileEdit);
const decodeRepository = Schema.decodeUnknownSync(C.ReviewRepositoryRegistration);
const decodeSource = Schema.decodeUnknownSync(C.ReviewSourceEdit);
const decodeConnection = Schema.decodeUnknownSync(C.ReviewConnectionCommand);
const decodeTarget = Schema.decodeUnknownSync(C.TargetProfileRegistration);
const decodeDeepSecurityEdit = Schema.decodeUnknownSync(C.DeepSecuritySettingsEdit);
const decodeDeepSecurityStatus = Schema.decodeUnknownSync(C.DeepSecuritySettingsStatus);
const availability = {
  status: "limited" as const,
  code: "EXECUTION_UNAVAILABLE",
  message: "Source-only; executable checks unavailable.",
};

const preparationMetadata = {
  schemaVersion: 2 as const,
  secretPreparation: {
    contract: {
      contractId: "trusted-host-secret-preparation-v1" as const,
      contractDigest: "a".repeat(64),
      description: "Synthetic trusted host declaration.",
    },
    limits: {
      unitBytes: 65536 as const,
      lineBytes: 32768 as const,
      units: 256 as const,
      originalBytes: 4194304 as const,
      findingsPerUnit: 256 as const,
      spansPerJob: 4096 as const,
      stdoutBytes: 262144 as const,
      stderrBytes: 65536 as const,
      automaticMs: 10000 as const,
      detailedMs: 30000 as const,
      processMs: 2000 as const,
    },
    installations: [],
    executions: [],
  },
};
const fixture = Effect.fn(function* (
  options: {
    capabilities?: (url: URL) => Promise<Response>;
    selected?: PreparedConnection;
    installations?: ReadonlyArray<C.PublicPreparationInstallation>;
    legacyStatus?: boolean;
  } = {},
) {
  const selected = options.selected ?? prepared;
  let settings = decodeSettings({
    connections: [],
    profiles: [],
    repositories: [],
    sources: [],
    execution: [],
    storage: {
      status: "limited",
      code: "SOURCE_NOT_ACTIVATED",
      message: "Activate retained storage.",
    },
  });
  let deepSecurity = decodeDeepSecurityStatus({
    enabled: false,
    baseUrl: null,
    credential: "stored",
    ready: false,
    qualificationReason: "protocol-unqualified",
    appliesOn: "restart",
    unmetRequirements: [
      {
        code: "model-route-missing",
        message: "No model route is configured for the deep security worker.",
      },
      {
        code: "runtime-unqualified",
        message: "The PentAGI runtime is not installed and qualified.",
      },
    ],
  });
  const calls: { url: URL; authorization: string | null; body: unknown }[] = [];
  const profiles: C.SavedReviewProfile[] = [];
  let targets: C.TargetProfileRegistration[] = [];
  const retiredConnections: C.PublicReviewConnection[] = [];
  const context = yield* Layer.build(
    remoteHttpClientLayer(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body: unknown =
        request.method === "POST" && request.headers.get("content-type")?.includes("json")
          ? await request.json()
          : null;
      calls.push({ url, authorization: request.headers.get("authorization"), body });
      if (url.pathname.endsWith("/capabilities")) {
        if (options.capabilities) return options.capabilities(url);
        return Response.json({
          keyDigest: "a".repeat(64),
          status: "unverified",
          advertised: ["four-review-tools-v1", "local-schema-validation-v1"],
          observed: [],
          checkedAt: null,
          recordIds: ["synthetic-record"],
          limitations: ["live-support-unverified", "billing-unknown"],
          records: [
            {
              id: "synthetic-record",
              source: "synthetic",
              outcome: "passed",
              recordedAt: "2026-10-18T00:00:00.000Z",
            },
          ],
        });
      }
      let response: unknown = { ok: true };
      if (url.pathname === "/api/projects")
        response = {
          projects: [
            {
              id: "active-project",
              title: "Synthetic Node project",
              workspaceRoot: "/fixture/private-root",
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-10-14T00:00:00Z",
              updatedAt: "2026-10-14T00:00:00Z",
              deletedAt: null,
            },
          ],
          updatedAt: "2026-10-14T00:00:00Z",
        };
      else if (url.pathname.endsWith("/settings/status")) {
        const referenced = new Set(
          settings.profiles.flatMap((record) =>
            Object.values(record.profile.routes).flatMap((route) => [
              route.connectionId,
              ...(route.fallback ? [route.fallback.connectionId] : []),
            ]),
          ),
        );
        response = options.legacyStatus
          ? settings
          : {
              ...settings,
              ...preparationMetadata,
              secretPreparation: {
                ...preparationMetadata.secretPreparation,
                installations: options.installations ?? [],
              },
              retainedConnections: retiredConnections
                .filter((connection) => referenced.has(connection.id))
                .map((connection) => ({
                  id: connection.id,
                  kind: connection.kind,
                  ...(connection.dialect ? { dialect: connection.dialect } : {}),
                  ...(connection.routing ? { routing: connection.routing } : {}),
                })),
            };
      } else if (url.pathname.endsWith("/settings/deep-security")) {
        if (request.method === "POST") {
          const edit = decodeDeepSecurityEdit(body);
          deepSecurity = decodeDeepSecurityStatus({
            ...deepSecurity,
            enabled: edit.enabled,
            baseUrl: edit.baseUrl,
            credential:
              edit.token === null
                ? "none"
                : edit.token === undefined
                  ? deepSecurity.credential
                  : "stored",
          });
        }
        response = deepSecurity;
      } else if (
        url.pathname.includes("/settings/connections/") &&
        url.pathname.endsWith("/retire")
      ) {
        const id = url.pathname.split("/").at(-2);
        const original = settings.connections.find((connection) => connection.id === id);
        if (original) retiredConnections.push(original);
        settings = decodeSettings({
          ...settings,
          connections: settings.connections.filter((connection) => connection.id !== id),
        });
      } else if (url.pathname.endsWith("/connections") || url.pathname.endsWith("/credential")) {
        const revision = url.pathname.endsWith("/credential");
        const command = revision
          ? null
          : decodeConnection((body as { connection: unknown }).connection);
        const selected = command ?? settings.connections[0]!;
        response = {
          ...("dialect" in selected ? { dialect: selected.dialect } : {}),
          ...("routing" in selected ? { routing: selected.routing } : {}),
          id: revision ? "connection-revised" : "connection-original",
          kind: selected.kind,
          label: revision ? "Revised provider" : "Initial provider",
          retired: false,
          ...(command?.kind === "t3-provider"
            ? {
                native: {
                  contract: "native-trusted-host-v1",
                  providerInstanceId: command.providerInstanceId,
                  reviewProfileId: command.reviewProfileId,
                  configuration: {
                    status: "configured",
                    code: "READY",
                    message: "Saved instance.",
                  },
                  credential: { mechanism: "native", status: "unknown" },
                  compatibility: [],
                },
              }
            : {}),
          availability:
            selected.kind === "t3-provider"
              ? {
                  status: "limited",
                  code: "T3_REVIEW_UNQUALIFIED",
                  message:
                    "Exact runtime generation, version, model and role support have not been qualified.",
                }
              : {
                  status: "configured",
                  code: "READY",
                  message: "Configured; live support unverified.",
                },
        };
        settings = decodeSettings({
          ...settings,
          connections: [...settings.connections, response],
        });
      } else if (url.pathname.endsWith("/execution")) {
        response = { id: "source-only-execution" };
        settings = decodeSettings({
          ...settings,
          execution: [{ id: "source-only-execution", retired: false, availability }],
        });
      } else if (url.pathname.endsWith("/profiles")) {
        const edit = decodeProfileEdit(body);
        const profile = {
          id: edit.id,
          version: edit.expectedVersion + 1,
          routes: edit.routes,
          limits: edit.limits,
          securityMethod: edit.securityMethod,
        };
        profiles.push(profile);
        settings = decodeSettings({
          ...settings,
          profiles: [{ profile, executionId: edit.executionId, retired: false }],
        });
        response = profile;
      } else if (url.pathname.endsWith("/repositories")) {
        const registration = decodeRepository(body);
        response = {
          id: "registered-repository",
          ...registration,
          version: 1,
          retired: false,
          availability,
        };
        settings = decodeSettings({ ...settings, repositories: [response] });
      } else if (url.pathname.endsWith("/settings/targets")) {
        if (request.method === "POST") {
          const target = decodeTarget(body);
          targets = [...targets.filter((saved) => saved.profile.id !== target.profile.id), target];
          response = target;
        } else
          response = targets.filter(
            (target) => target.repositoryId === url.searchParams.get("repositoryId"),
          );
      } else if (url.pathname.endsWith("/settings/targets/remove")) {
        const id = (body as { profileId: string }).profileId;
        targets = targets.filter((target) => target.profile.id !== id);
      } else if (url.pathname.endsWith("/sources")) {
        const source = decodeSource(body);
        response = {
          repositoryId: source.repositoryId,
          sourceId: source.sourceId,
          version: source.expectedVersion + 1,
          path: source.path,
          retired: false,
        };
        settings = decodeSettings({ ...settings, sources: [response] });
      } else if (url.pathname.endsWith("/sources/activate"))
        settings = decodeSettings({
          ...settings,
          storage: { status: "configured", code: "READY", message: "Retained storage active." },
        });
      else if (url.pathname.endsWith("/tokens"))
        response = {
          sessionId: "issued-session",
          token: "one-time-disposable-app-token",
          expiresAt: "2026-10-14T01:00:00Z",
        };
      return Response.json(response);
    }),
  );
  const run = yield* promiseRunner(context);
  const client = new ReviewClient(selected.environmentId, { prepared: () => selected, run });
  let observeReload: ((response: Promise<C.PublicReviewSettings>) => void) | undefined;
  const settingsRequest = client.settings.bind(client);
  const reloadSpy = vi.spyOn(client, "settings").mockImplementation(() => {
    const response = settingsRequest();
    const notify = observeReload;
    observeReload = undefined;
    notify?.(response);
    return response;
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => reloadSpy.mockRestore()));
  let observeTargets:
    | ((response: Promise<ReadonlyArray<C.TargetProfileRegistration>>) => void)
    | undefined;
  const targetsRequest = client.targetProfiles.bind(client);
  const targetsSpy = vi.spyOn(client, "targetProfiles").mockImplementation((repositoryId) => {
    const response = targetsRequest(repositoryId);
    const notify = observeTargets;
    observeTargets = undefined;
    notify?.(response);
    return response;
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => targetsSpy.mockRestore()));
  const nextTargetsReload = () =>
    new Promise<ReadonlyArray<C.TargetProfileRegistration>>((resolve) => {
      observeTargets = resolve;
    });
  let observeCapability: ((response: Promise<C.PublicCapabilityInspection>) => void) | undefined;
  const capabilityRequest = client.capabilities.bind(client);
  const capabilitySpy = vi.spyOn(client, "capabilities").mockImplementation((...args) => {
    const response = capabilityRequest(...args);
    const notify = observeCapability;
    observeCapability = undefined;
    notify?.(response);
    return response;
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => capabilitySpy.mockRestore()));
  const nextCapability = () =>
    new Promise<C.PublicCapabilityInspection>((resolve, reject) => {
      observeCapability = (response) => {
        void response.then(resolve, reject);
      };
    });
  const nextReload = () =>
    new Promise<C.PublicReviewSettings>((resolve) => {
      observeReload = resolve;
    });
  let observeDeepSecuritySave:
    | ((response: Promise<C.DeepSecuritySettingsStatus>) => void)
    | undefined;
  const deepSecuritySaveRequest = client.deepSecuritySave.bind(client);
  const deepSecuritySaveSpy = vi.spyOn(client, "deepSecuritySave").mockImplementation((edit) => {
    const response = deepSecuritySaveRequest(edit);
    const notify = observeDeepSecuritySave;
    observeDeepSecuritySave = undefined;
    notify?.(response);
    return response;
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => deepSecuritySaveSpy.mockRestore()));
  const nextDeepSecuritySave = () =>
    new Promise<C.DeepSecuritySettingsStatus>((resolve, reject) => {
      observeDeepSecuritySave = (response) => {
        void response.then(resolve, reject);
      };
    });
  return {
    nextTargetsReload,
    client,
    calls,
    profiles,
    nextReload,
    nextCapability,
    nextDeepSecuritySave,
    synchronize: () => run.settle(),
    seed: (value: unknown) => {
      settings = decodeSettings(value);
    },
  };
});
const waitForText = (container: HTMLElement, expected: string) =>
  new Promise<void>((resolve) => {
    if (container.textContent?.includes(expected)) {
      resolve();
      return;
    }
    const observer = new MutationObserver(() => {
      if (container.textContent?.includes(expected)) {
        observer.disconnect();
        resolve();
      }
    });
    observer.observe(container, { childList: true, characterData: true, subtree: true });
  });
const form = (container: HTMLElement, label: string) =>
  container.querySelector<HTMLFormElement>(`form[aria-label="${label}"]`)!;
const fill = (element: HTMLFormElement, name: string, value: string) => {
  (element.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement).value = value;
};
const submit = async (
  element: HTMLFormElement,
  nextReload: () => Promise<C.PublicReviewSettings>,
) => {
  const reloaded = nextReload();
  await act(async () => {
    element.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await reloaded;
  });
};
const button = (container: HTMLElement, label: string) =>
  Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  )!;

it.live(
  "Messages setup saves in the selected environment, clears secrets and serves every role selector",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "Activate retained storage.");
          const connection = form(container, "Save review connection");
          const select = connection.querySelector("select")!;
          expect(
            Array.from(select.options).some((option) => option.value === "anthropic-messages"),
          ).toBe(true);
          await act(async () => {
            select.value = "anthropic-messages";
            select.dispatchEvent(new Event("change", { bubbles: true }));
          });
          expect(connection.textContent).toContain("Messages HTTPS endpoint");
          fill(connection, "label", "Messages provider");
          fill(connection, "endpoint", "https://api.example.invalid/v1/messages");
          fill(connection, "secret", "messages-dom-canary");
          await submit(connection, transport.nextReload);
          expect(
            transport.calls.find((call) => call.url.pathname.endsWith("/connections"))?.body,
          ).toEqual({
            connection: {
              kind: "anthropic-messages",
              label: "Messages provider",
              endpoint: "https://api.example.invalid/v1/messages",
            },
            secret: "messages-dom-canary",
          });
          expect((connection.elements.namedItem("secret") as HTMLInputElement).value).toBe("");
          expect(container.textContent).not.toContain("messages-dom-canary");
          const profile = form(container, "Save review profile");
          for (const role of ["discovery", "investigation", "challenge", "reporting"]) {
            const choices = profile.elements.namedItem(`${role}:connection`) as HTMLSelectElement;
            expect(
              Array.from(choices.options).some((option) => option.value === "connection-original"),
            ).toBe(true);
          }
          expect(button(container, "Remove credential connection-original")).toBeDefined();
          expect(
            transport.calls.every(
              (call) =>
                call.url.origin === prepared.httpBaseUrl &&
                call.authorization === "Bearer disposable-selected-session",
            ),
          ).toBe(true);
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("shows the deep security option with every server-derived reason unmet", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
        );
        await waitForText(container, "No model route is configured for the deep security worker.");
        expect(container.textContent).toContain(
          "The PentAGI runtime is not installed and qualified.",
        );
        expect(container.textContent).toContain(
          "An optional security tester attacks a throwaway copy of your app and its findings are replayed before anything is called proven.",
        );
        expect(container.textContent).toContain("Token stored");
        expect(container.textContent).toContain("Applies after the next restart.");
        const control = container.querySelector<HTMLInputElement>(
          '[aria-label="Deep security settings"] input[type="checkbox"]',
        );
        expect(control?.disabled).toBe(true);
        expect(
          transport.calls.some((call) =>
            call.url.pathname.endsWith("/api/reviews/settings/deep-security"),
          ),
        ).toBe(true);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("removes the stored deep security token through the owner endpoint while unmet", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
        );
        await waitForText(container, "No model route is configured for the deep security worker.");
        const saved = transport.nextDeepSecuritySave();
        await act(async () => {
          button(container, "Remove stored token").click();
          await saved;
        });
        const call = transport.calls.find(
          (candidate) =>
            candidate.url.pathname.endsWith("/api/reviews/settings/deep-security") &&
            candidate.body !== null,
        );
        expect(call?.body).toEqual({ enabled: false, baseUrl: null, token: null });
        expect(container.textContent).toContain("No token");
        expect(container.textContent).not.toContain("Token stored");
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live.each([
  {
    selection: "chat-completions",
    dialect: "openai-strict",
    endpoint: "https://api.example.invalid/v1/chat/completions",
  },
  {
    selection: "deepseek-nonthinking-json-v1",
    dialect: "deepseek-nonthinking-json-v1",
    endpoint: "https://api.deepseek.com/beta/chat/completions",
  },
  {
    selection: "openrouter-strict-v1",
    dialect: "openrouter-strict-v1",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    requestedRouting: { selection: "only", providerSlug: "Provider/region-1" },
  },
  {
    selection: "openrouter-strict-v1",
    dialect: "openrouter-strict-v1",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    requestedRouting: { selection: "router-selected" },
  },
])(
  "$dialect Chat setup saves in the selected environment, clears secrets and serves every role selector",
  ({ selection, dialect, endpoint, requestedRouting }) =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "Activate retained storage.");
          const connection = form(container, "Save review connection");
          const select = connection.querySelector("select")!;
          expect(Array.from(select.options).some((option) => option.value === selection)).toBe(
            true,
          );
          await act(async () => {
            select.value = selection;
            select.dispatchEvent(new Event("change", { bubbles: true }));
          });
          expect(connection.textContent).toContain(
            dialect === "openai-strict"
              ? "Chat Completions HTTPS endpoint"
              : dialect === "openrouter-strict-v1"
                ? "OpenRouter strict routed Chat"
                : "DeepSeek JSON output",
          );
          fill(connection, "label", "Chat provider");
          if (dialect === "openai-strict") fill(connection, "endpoint", endpoint);
          else
            expect((connection.elements.namedItem("endpoint") as HTMLInputElement).readOnly).toBe(
              true,
            );
          if (requestedRouting?.selection === "only") {
            const routing = connection.elements.namedItem("routing") as HTMLSelectElement;
            await act(async () => {
              routing.value = "only";
              routing.dispatchEvent(new Event("change", { bubbles: true }));
            });
            fill(connection, "providerSlug", "Provider/region-1");
          }
          fill(connection, "secret", "messages-dom-canary");
          await submit(connection, transport.nextReload);
          expect(
            transport.calls.find((call) => call.url.pathname.endsWith("/connections"))?.body,
          ).toEqual({
            connection: {
              kind: "chat-completions",
              dialect,
              ...(requestedRouting ? { routing: requestedRouting } : {}),
              label: "Chat provider",
              endpoint,
            },
            secret: "messages-dom-canary",
          });
          expect((connection.elements.namedItem("secret") as HTMLInputElement).value).toBe("");
          expect(container.textContent).not.toContain("messages-dom-canary");
          const savedRow = Array.from(container.querySelectorAll("li")).find((row) =>
            row.textContent?.includes("connection-original"),
          );
          expect(savedRow?.textContent).toContain(dialect);
          if (requestedRouting)
            expect(savedRow?.textContent).toContain(
              requestedRouting.selection === "only"
                ? requestedRouting.providerSlug
                : "router-selected",
            );
          const profile = form(container, "Save review profile");
          for (const role of ["discovery", "investigation", "challenge", "reporting"]) {
            const choices = profile.elements.namedItem(`${role}:connection`) as HTMLSelectElement;
            expect(
              Array.from(choices.options).some((option) => option.value === "connection-original"),
            ).toBe(true);
            expect(
              Array.from(choices.options).find((option) => option.value === "connection-original")
                ?.textContent,
            ).toContain(dialect);
            if (requestedRouting)
              expect(choices.textContent).toContain(
                requestedRouting.selection === "only"
                  ? requestedRouting.providerSlug
                  : "router-selected",
              );
          }
          if (requestedRouting) {
            await submit(form(container, "Save execution configuration"), transport.nextReload);
            fill(profile, "profileId", "router-profile");
            fill(profile, "executionId", "source-only-execution");
            for (const role of ["discovery", "investigation", "challenge", "reporting"]) {
              fill(profile, `${role}:connection`, "connection-original");
              fill(profile, `${role}:model`, "vendor/owner-model");
            }
            await submit(profile, transport.nextReload);
            await waitForText(container, "Saved profile router-profile version 1");
            const requested =
              requestedRouting.selection === "only"
                ? requestedRouting.providerSlug
                : "router-selected";
            const savedProfile = Array.from(container.querySelectorAll("li")).find((row) =>
              row.textContent?.includes("router-profile"),
            );
            expect(savedProfile?.textContent).toContain(`requested ${requested}`);
            expect(savedProfile?.textContent).toContain("vendor/owner-model");
            const credential = form(container, "Revise provider credential");
            fill(credential, "connectionId", "connection-original");
            fill(credential, "secret", "revised-dom-private-canary");
            await submit(credential, transport.nextReload);
            const reloaded = transport.nextReload();
            await act(async () => {
              button(container, "Retire connection connection-original").click();
              await reloaded;
            });
            const retained = Array.from(container.querySelectorAll("li")).find((row) =>
              row.textContent?.includes("router-profile"),
            );
            expect(retained?.textContent).toContain("openrouter-strict-v1");
            expect(retained?.textContent).toContain(`requested ${requested}`);
            expect(retained?.textContent).toContain("retired/unavailable");
            for (const role of ["discovery", "investigation", "challenge", "reporting"]) {
              const choices = profile.elements.namedItem(`${role}:connection`) as HTMLSelectElement;
              expect(
                Array.from(choices.options).some(
                  (option) => option.value === "connection-original",
                ),
              ).toBe(false);
              expect(
                Array.from(choices.options).some((option) => option.value === "connection-revised"),
              ).toBe(true);
            }
            expect(button(container, "Remove credential connection-original")).toBeUndefined();
            expect(container.textContent).not.toContain("revised-dom-private-canary");
            await act(async () => button(container, "Edit profile router-profile").click());
            const edited = form(container, "Save review profile");
            for (const role of ["discovery", "investigation", "challenge", "reporting"])
              fill(edited, `${role}:connection`, "connection-revised");
            await submit(edited, transport.nextReload);
            const successor = Array.from(container.querySelectorAll("li")).find((row) =>
              row.textContent?.includes("router-profile"),
            );
            expect(successor?.textContent).not.toContain("connection-original");
            expect(successor?.textContent).not.toContain("retired/unavailable");
          } else expect(button(container, "Remove credential connection-original")).toBeDefined();
          expect(
            transport.calls.every(
              (call) =>
                call.url.origin === prepared.httpBaseUrl &&
                call.authorization === "Bearer disposable-selected-session",
            ),
          ).toBe(true);
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live(
  "owner_setup_saves_selected_routes_and_explicit_profile_revision_without_replacing_old_profile",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "Activate retained storage.");
          const repositoryForm = form(container, "Register review repository");
          expect(repositoryForm.querySelector('select[name="projectId"]')).not.toBeNull();
          expect(container.textContent).toContain("Synthetic Node project");
          expect(container.textContent).not.toContain("/fixture/private-root");
          const connection = form(container, "Save review connection");
          fill(connection, "label", "Initial provider");
          fill(connection, "endpoint", "https://responses.example.invalid/v1/responses");
          fill(connection, "secret", "disposable-provider-secret");
          await submit(connection, transport.nextReload);
          await waitForText(container, "Saved new connection connection-original");
          expect((connection.elements.namedItem("secret") as HTMLInputElement).value).toBe("");
          const execution = form(container, "Save execution configuration");
          await submit(execution, transport.nextReload);
          await waitForText(container, "Saved execution source-only-execution");
          const profile = form(container, "Save review profile");
          fill(profile, "profileId", "owner-profile");
          fill(profile, "executionId", "source-only-execution");
          for (const role of ["discovery", "investigation", "challenge", "reporting"]) {
            fill(profile, `${role}:connection`, "connection-original");
            fill(profile, `${role}:model`, `owner-${role}-model`);
          }
          await submit(profile, transport.nextReload);
          await waitForText(container, "Saved profile owner-profile version 1");
          const credential = form(container, "Revise provider credential");
          fill(credential, "connectionId", "connection-original");
          fill(credential, "secret", "disposable-revised-secret");
          await submit(credential, transport.nextReload);
          await waitForText(container, "Saved credential as new connection connection-revised");
          expect(transport.profiles).toHaveLength(1);
          expect(transport.profiles[0]?.routes.discovery.connectionId).toBe("connection-original");
          await act(async () => button(container, "Edit profile owner-profile").click());
          const edited = form(container, "Save review profile");
          for (const role of ["discovery", "investigation", "challenge", "reporting"])
            fill(edited, `${role}:connection`, "connection-revised");
          await submit(edited, transport.nextReload);
          await waitForText(container, "Saved profile owner-profile version 2");
          expect(transport.profiles[0]?.routes.discovery.connectionId).toBe("connection-original");
          expect(transport.profiles[1]?.routes.discovery.connectionId).toBe("connection-revised");
          fill(repositoryForm, "projectId", "active-project");
          await submit(repositoryForm, transport.nextReload);
          await waitForText(container, "Registered repository registered-repository");
          const source = form(container, "Save requirement source");
          fill(source, "repositoryId", "registered-repository");
          fill(source, "sourceId", "normative-source");
          fill(source, "path", "spec.json");
          await submit(source, transport.nextReload);
          await waitForText(container, "Saved document source normative-source version 1");
          const grants = form(container, "Grant current review session");
          for (const input of grants.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
            input.checked = input.value === "create" || input.value === "read";
          await submit(grants, transport.nextReload);
          await waitForText(container, "Replaced grants for this verified current session only.");
          expect(
            transport.calls.find((call) => call.url.pathname === "/api/reviews/grants")?.body,
          ).toEqual([{ repositoryId: "registered-repository", operations: ["create", "read"] }]);
          const token = form(container, "Issue application review token");
          fill(token, "tokenLabel", "Disposable API client");
          for (const input of token.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
            input.checked = input.value === "read";
          await submit(token, transport.nextReload);
          await waitForText(container, "Token returned once");
          expect(container.querySelector<HTMLTextAreaElement>("textarea[readonly]")?.value).toBe(
            "one-time-disposable-app-token",
          );
          await act(async () => button(container, "Hide returned token").click());
          expect(container.textContent).not.toContain("one-time-disposable-app-token");
          const revoke = form(container, "Revoke application review token");
          fill(revoke, "sessionId", "issued-session");
          await submit(revoke, transport.nextReload);
          await waitForText(container, "Review grants and application session revoked.");
          const activated = transport.nextReload();
          await act(async () => {
            button(container, "Activate retained source storage").click();
            await activated;
          });
          await waitForText(container, "Retained storage active.");
          expect(
            transport.calls.every(
              (call) =>
                call.url.origin === prepared.httpBaseUrl &&
                call.authorization === "Bearer disposable-selected-session",
            ),
          ).toBe(true);
          expect(
            transport.calls.some((call) => call.url.href.includes("disposable-provider-secret")),
          ).toBe(false);
          const originalSave = transport.calls.find((call) =>
            call.url.pathname.endsWith("/connections"),
          );
          expect(originalSave?.body).toEqual({
            connection: {
              kind: "openai-responses",
              label: "Initial provider",
              endpoint: "https://responses.example.invalid/v1/responses",
            },
            secret: "disposable-provider-secret",
          });
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("unmount_clears_temporary_provider_secret_values", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      await act(async () =>
        root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
      );
      await waitForText(container, "Activate retained storage.");
      const connection = form(container, "Save review connection");
      fill(connection, "secret", "unsubmitted-disposable-secret");
      const input = connection.elements.namedItem("secret") as HTMLInputElement;
      await act(async () => root.unmount());
      expect(input.value).toBe("");
    });
  }).pipe(Effect.scoped),
);

const trustedSetup = {
  connections: [
    {
      id: "native-selected",
      kind: "claude-native",
      label: "Selected Claude",
      retired: false,
      availability,
      native: {
        contract: "native-trusted-host-v1",
        providerInstanceId: "claude-work",
        configuration: availability,
        credential: { mechanism: "native", status: "unknown" },
        compatibility: [],
      },
    },
    {
      id: "legacy-native",
      kind: "claude-native",
      label: "Retained strict",
      retired: false,
      availability,
      native: { contract: "fixed-policy-v1" },
    },
  ],
  profiles: [],
  repositories: [],
  sources: [],
  execution: [{ id: "source-only-execution", retired: false, availability }],
  storage: availability,
  nativeInstances: [{ providerInstanceId: "claude-work", driver: "claudeAgent", availability }],
};
it.live(
  "trusted native setup selects the environment instance and declares runtime without private inputs",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      transport.seed(trustedSetup);
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await act(async () => transport.synchronize());
          await waitForText(container, "Selected Claude");
          const connection = form(container, "Save review connection");
          await act(async () => {
            const select = connection.querySelector("select")!;
            select.value = "claude-native";
            select.dispatchEvent(new Event("change", { bubbles: true }));
          });
          expect(connection.textContent).toContain("Trusted host v1");
          expect(connection.textContent).toContain(
            "This route uses the signed-in Claude installation on the selected environment.",
          );
          expect(container.textContent).toContain("Fixed policy v1 · unavailable");
          await act(async () => {
            const select = connection.querySelector("select")!;
            select.value = "openai-responses";
            select.dispatchEvent(new Event("change", { bubbles: true }));
          });
          await act(async () => {
            const select = connection.querySelector("select")!;
            select.value = "claude-native";
            select.dispatchEvent(new Event("change", { bubbles: true }));
          });
          expect(connection.textContent).not.toContain(
            "This route uses the signed-in Claude installation on the selected environment.",
          );
          expect(connection.elements.namedItem("executable")).toBeNull();
          expect(connection.elements.namedItem("secret")).toBeNull();
          fill(connection, "label", "Trusted Claude");
          fill(connection, "providerInstanceId", "claude-work");
          fill(connection, "expectedRuntimeVersion", "2.1.295");
          await submit(connection, transport.nextReload);
          expect(
            transport.calls.find((call) => call.url.pathname.endsWith("/connections"))?.body,
          ).toEqual({
            connection: {
              kind: "claude-native",
              nativeContract: "native-trusted-host-v1",
              label: "Trusted Claude",
              providerInstanceId: "claude-work",
              expectedRuntimeVersion: "2.1.295",
            },
          });
          expect(container.textContent).toContain("native credential: unknown");
          expect(container.textContent).toContain("compatibility: unverified");
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);
it.live(
  "native fallback retention preserves saved fallback and primary contract on profile revision",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      const fallback = {
        connectionId: "native-selected",
        model: "fallback-model",
        options: {},
        nativeContract: "native-trusted-host-v1",
      };
      const assigned = {
        connectionId: "native-selected",
        model: "saved-model",
        options: {},
        nativeContract: "native-trusted-host-v1",
        fallback,
      };
      transport.seed({
        ...trustedSetup,
        profiles: [
          {
            profile: {
              id: "native-profile",
              version: 3,
              routes: {
                discovery: assigned,
                investigation: assigned,
                challenge: assigned,
                reporting: assigned,
              },
              limits: {
                jobMs: 900000,
                taskMs: 300000,
                checkMs: 60000,
                preparationMs: 300000,
                modelRequests: 24,
                interventionsPerCandidate: 8,
              },
            },
            executionId: "source-only-execution",
            retired: false,
          },
        ],
      });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await act(async () => transport.synchronize());
          await waitForText(container, "Edit profile native-profile");
          await act(async () => button(container, "Edit profile native-profile").click());
          const edited = form(container, "Save review profile");
          fill(edited, "discovery:model", "revised-model");
          await submit(edited, transport.nextReload);
          expect(transport.profiles.at(-1)?.routes.discovery.fallback).toEqual(fallback);
          expect(transport.profiles.at(-1)?.routes.discovery.nativeContract).toBe(
            "native-trusted-host-v1",
          );
          expect(container.textContent).toContain("fallback-model");
          await act(async () => button(container, "Edit profile native-profile").click());
          const remove = form(container, "Save review profile");
          (remove.elements.namedItem("discovery:removeFallback") as HTMLInputElement).checked =
            true;
          await submit(remove, transport.nextReload);
          expect(transport.profiles.at(-1)?.routes.discovery.fallback).toBeNull();
          expect(transport.profiles.at(-1)?.routes.investigation.fallback).toEqual(fallback);
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live(
  "trusted native setup ignores a stale client mutation after switching the selected client",
  () =>
    Effect.gen(function* () {
      const first = yield* fixture();
      const second = yield* fixture();
      second.seed(trustedSetup);
      let release: (value: C.PublicReviewConnection) => void;
      const response = new Promise<C.PublicReviewConnection>((resolve) => {
        release = resolve;
      });
      let started: () => void;
      const requestStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const spy = vi.spyOn(first.client, "saveConnection").mockImplementation(() => {
        started();
        return response;
      });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={first.client} />),
          );
          await act(async () => first.synchronize());
          const pending = form(container, "Save review connection");
          fill(pending, "label", "Old pending");
          fill(pending, "endpoint", "https://api.example.invalid/v1/responses");
          await act(async () =>
            pending.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
          );
          await requestStarted;
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={second.client} />),
          );
          await act(async () => second.synchronize());
          const selected = form(container, "Save review connection");
          await act(async () => {
            const select = selected.querySelector("select")!;
            select.value = "claude-native";
            select.dispatchEvent(new Event("change", { bubbles: true }));
          });
          await act(async () => {
            release(
              decodePublicConnection({
                id: "stale-native",
                kind: "openai-responses",
                label: "Stale native",
                retired: false,
                availability,
              }),
            );
            await response;
          });
          expect(selected.querySelector("select")?.value).toBe("claude-native");
          expect(container.textContent).not.toContain("Saved new connection stale-native");
          expect(container.textContent).toContain("Selected Claude");
        } finally {
          spy.mockRestore();
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("capability inspection is offered for the actual editable role selection", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
        );
        await act(async () => transport.synchronize());
        expect(button(container, "Inspect capability discovery")).toBeDefined();
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

const inspectionSetup = {
  ...trustedSetup,
  connections: ["connection-one", "connection-two"].map((id) => ({
    id,
    kind: "openai-responses",
    label: id,
    retired: false,
    availability,
  })),
  profiles: [
    {
      profile: {
        id: "inspection-profile",
        version: 1,
        routes: Object.fromEntries(
          ["discovery", "investigation", "challenge", "reporting"].map((role) => [
            role,
            {
              connectionId: "connection-one",
              model: "saved-default-model",
              options: {},
              fallback: null,
            },
          ]),
        ),
        limits: {
          jobMs: 900000,
          taskMs: 300000,
          preparationMs: 300000,
          checkMs: 60000,
          modelRequests: 24,
          interventionsPerCandidate: 8,
        },
      },
      executionId: "source-only-execution",
      retired: false,
    },
  ],
};
it.live.each(["current", "adapted"] as const)(
  "profile method %s is saved, retained on revision and can be changed explicitly",
  (method) =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      transport.seed({ ...inspectionSetup, profiles: [] });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await act(async () => transport.synchronize());
          const profile = form(container, "Save review profile");
          expect((profile.elements.namedItem("securityMethod") as HTMLSelectElement).value).toBe(
            "current",
          );
          fill(profile, "profileId", "method-profile");
          fill(profile, "executionId", "source-only-execution");
          fill(profile, "securityMethod", method);
          for (const role of ["discovery", "investigation", "challenge", "reporting"]) {
            fill(profile, `${role}:connection`, "connection-one");
            fill(profile, `${role}:model`, "saved-default-model");
          }
          await submit(profile, transport.nextReload);
          expect(transport.profiles.at(-1)?.securityMethod).toBe(method);
          expect(container.textContent).toContain(`security method: ${method}`);
          await act(async () => button(container, "Edit profile method-profile").click());
          const revision = form(container, "Save review profile");
          expect((revision.elements.namedItem("securityMethod") as HTMLSelectElement).value).toBe(
            method,
          );
          fill(revision, "discovery:model", "revised-model");
          await submit(revision, transport.nextReload);
          expect(transport.profiles.at(-1)?.securityMethod).toBe(method);
          await act(async () => button(container, "Edit profile method-profile").click());
          const changed = method === "current" ? "adapted" : "current";
          fill(form(container, "Save review profile"), "securityMethod", changed);
          await submit(form(container, "Save review profile"), transport.nextReload);
          expect(transport.profiles.at(-1)?.securityMethod).toBe(changed);
          expect(transport.profiles[0]?.securityMethod).toBe(method);
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live(
  "capability inspection sends only an explicit exact editable selection through the selected client",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      transport.seed(inspectionSetup);
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await act(async () => transport.synchronize());
          const profile = form(container, "Save review profile");
          expect(transport.calls.some((call) => call.url.pathname.endsWith("/capabilities"))).toBe(
            false,
          );
          await act(async () => button(container, "Inspect capability discovery").click());
          expect(transport.calls.some((call) => call.url.pathname.endsWith("/capabilities"))).toBe(
            false,
          );
          const model = "vendor/model +&?= ü";
          fill(profile, "discovery:connection", "connection-two");
          fill(profile, "discovery:model", model);
          const inspected = transport.nextCapability();
          await act(async () => {
            button(container, "Inspect capability discovery").click();
            await inspected;
          });
          expect(container.textContent).toContain("Capability status: unverified");
          expect(container.textContent).toContain("synthetic · passed · 2026-10-18T00:00:00.000Z");
          expect(container.textContent).toContain("Live support is unverified.");
          expect(container.textContent).toContain("Last validated check: None");
          const request = transport.calls.find((call) =>
            call.url.pathname.endsWith("/capabilities"),
          )!;
          expect(request.url.origin).toBe(prepared.httpBaseUrl);
          expect(request.url.pathname).toBe(
            "/api/reviews/settings/connections/connection-two/capabilities",
          );
          expect(request.url.searchParams.get("model")).toBe(model);
          expect(request.url.searchParams.get("role")).toBe("discovery");
          expect([...request.url.searchParams.keys()].sort()).toEqual(["model", "role"]);
          expect(request.authorization).toBe("Bearer disposable-selected-session");
          expect(request.body).toBeNull();
          expect(container.textContent).not.toContain("Capability status: validated");
          await act(async () => {
            fill(profile, "discovery:model", "changed-model");
            (profile.elements.namedItem("discovery:model") as HTMLInputElement).dispatchEvent(
              new Event("input", { bubbles: true }),
            );
          });
          expect(container.textContent).not.toContain("Capability status:");
          expect(
            transport.calls.filter((call) => call.url.pathname.endsWith("/capabilities")),
          ).toHaveLength(1);
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live.each(["model", "connection", "environment", "client", "edit", "save"] as const)(
  "capability inspection ignores delayed %s responses after selection changes",
  (change) =>
    Effect.gen(function* () {
      let release!: (response: Response) => void;
      const response = new Promise<Response>((resolve) => {
        release = resolve;
      });
      let started!: () => void;
      const requestStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const first = yield* fixture({
        capabilities: () => {
          started();
          return response;
        },
      });
      first.seed(inspectionSetup);
      const otherId = C.EnvironmentId.make("environment-c");
      const selected: PreparedConnection = {
        ...prepared,
        environmentId: otherId,
        httpBaseUrl: "https://environment-c.example.invalid",
        socketUrl: "wss://environment-c.example.invalid/ws",
        target: new BearerConnectionTarget({
          environmentId: otherId,
          label: "Other environment",
          connectionId: "connection-c",
        }),
      };
      const second = yield* fixture({ selected: change === "environment" ? selected : prepared });
      second.seed(inspectionSetup);
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={first.client} />),
          );
          await act(async () => first.synchronize());
          const profile = form(container, "Save review profile");
          fill(profile, "discovery:connection", "connection-one");
          fill(profile, "discovery:model", "old-exact-model");
          await act(async () => button(container, "Inspect capability discovery").click());
          await requestStarted;
          if (change === "environment" || change === "client") {
            await act(async () =>
              root.render(
                <ReviewSettings
                  environmentId={change === "environment" ? otherId : environmentId}
                  client={second.client}
                />,
              ),
            );
            await act(async () => second.synchronize());
          } else if (change === "edit") {
            await act(async () => button(container, "Edit profile inspection-profile").click());
            expect(
              (
                form(container, "Save review profile").elements.namedItem(
                  "discovery:model",
                ) as HTMLInputElement
              ).value,
            ).toBe("saved-default-model");
          } else if (change === "save") {
            fill(profile, "profileId", "saved-during-inspection");
            fill(profile, "executionId", "source-only-execution");
            for (const role of ["investigation", "challenge", "reporting"]) {
              fill(profile, `${role}:connection`, "connection-one");
              fill(profile, `${role}:model`, "exact");
            }
            await submit(profile, first.nextReload);
          } else {
            const field = change === "model" ? "discovery:model" : "discovery:connection";
            await act(async () => {
              fill(profile, field, change === "model" ? "new-exact-model" : "connection-two");
              (
                profile.elements.namedItem(field) as HTMLInputElement | HTMLSelectElement
              ).dispatchEvent(new Event("change", { bubbles: true }));
            });
          }
          await act(async () => {
            release(
              Response.json({
                keyDigest: "b".repeat(64),
                status: "unsupported",
                advertised: [],
                observed: [],
                checkedAt: null,
                recordIds: ["stale-record"],
                limitations: [],
                records: [
                  {
                    id: "stale-record",
                    source: "synthetic",
                    outcome: "unsupported",
                    recordedAt: "2026-10-18T00:00:00.000Z",
                  },
                ],
              }),
            );
            await response;
            await first.synchronize();
          });
          expect(container.textContent).not.toContain("Capability status: unsupported");
          expect(container.textContent).not.toContain("stale-record");
          expect(second.calls.some((call) => call.url.pathname.endsWith("/capabilities"))).toBe(
            false,
          );
          if (change === "model")
            expect((profile.elements.namedItem("discovery:model") as HTMLInputElement).value).toBe(
              "new-exact-model",
            );
          if (change === "connection")
            expect(
              (profile.elements.namedItem("discovery:connection") as HTMLSelectElement).value,
            ).toBe("connection-two");
        } finally {
          release(Response.json({}));
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live.each([200, 500])(
  "capability client and attached GUI mask malformed and failed responses (%s)",
  (status) =>
    Effect.gen(function* () {
      const transport = yield* fixture({
        capabilities: async () =>
          Response.json(
            {
              endpoint: "https://private-error-endpoint-canary.invalid",
              secret: "private-error-secret-canary",
            },
            { status },
          ),
      });
      transport.seed(inspectionSetup);
      yield* Effect.promise(async () => {
        await expect(
          transport.client.capabilities(
            C.ConnectionId.make("connection-one"),
            "exact",
            "reporting",
          ),
        ).rejects.toThrow("The selected environment could not complete the review request");
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await act(async () => transport.synchronize());
          const profile = form(container, "Save review profile");
          fill(profile, "discovery:connection", "connection-one");
          fill(profile, "discovery:model", "exact");
          const failed = transport.nextCapability().catch(() => undefined);
          await act(async () => {
            button(container, "Inspect capability discovery").click();
            await failed;
          });
          expect(container.textContent).toContain("Capability inspection is unavailable.");
          expect(container.textContent).not.toMatch(/private-error|Capability status:/);
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("explicit preparation settings reject a legacy status projection", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({ legacyStatus: true });
    yield* Effect.promise(async () => {
      await expect(transport.client.settings()).rejects.toThrow(
        "The selected environment could not complete the review request.",
      );
    });
  }).pipe(Effect.scoped),
);

const qualifiedInstallation: C.PublicPreparationInstallation = {
  installationId: C.ReviewConfigurationId.make("synthetic-installation"),
  rulesId: C.ReviewConfigurationId.make("synthetic-rules"),
  protocolId: "gitleaks-stdin-unredacted-v1",
  toolSourceRef: "synthetic",
  toolVersion: "fixture",
  platform: "fixture",
  architecture: "fixture",
  executableDigest: "b".repeat(64),
  rulesDigest: "c".repeat(64),
  qualification: "qualified",
  qualificationEvidenceId: C.ReviewConfigurationId.make("synthetic-evidence"),
  declaredClasses: ["fixture"],
  omissions: [],
  containment: "trusted-host-unconfined",
  network: "not-requested-not-enforced",
  trustDescription: "Trusted local software.",
};

it.live.each([false, true])(
  "save execution retains explicit secret preparation with runtime %s",
  (runtime) =>
    Effect.gen(function* () {
      const transport = yield* fixture({ installations: [qualifiedInstallation] });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "Activate retained storage.");
          const execution = form(container, "Save execution configuration");
          fill(execution, "preparationInstallation", "synthetic-installation:synthetic-rules");
          (execution.elements.namedItem("preparationTrust") as HTMLInputElement).checked = true;
          if (runtime) {
            fill(execution, "imageId", `sha256:${"d".repeat(64)}`);
            fill(execution, "dockerPath", "/fixture/docker");
            fill(execution, "dockerHost", "unix:///fixture/docker.sock");
          }
          await submit(execution, transport.nextReload);
          expect(
            transport.calls.find((call) => call.url.pathname.endsWith("/execution"))?.body,
          ).toEqual({
            schemaVersion: 2,
            runtime: runtime
              ? {
                  imageId: `sha256:${"d".repeat(64)}`,
                  dockerPath: "/fixture/docker",
                  dockerHost: "unix:///fixture/docker.sock",
                }
              : null,
            preparation: { registry: "https://registry.npmjs.org/", commands: [] },
            scripts: false,
            secretPreparation: {
              mode: "trusted-static-host-v1",
              installationId: "synthetic-installation",
              rulesId: "synthetic-rules",
              modelInputPolicy: "closed-model-text-v1",
              trustAcknowledgement: {
                contractId: preparationMetadata.secretPreparation.contract.contractId,
                contractDigest: preparationMetadata.secretPreparation.contract.contractDigest,
              },
            },
          });
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live.each(["installation", "acknowledgement"])(
  "save execution rejects incomplete preparation selection: %s only",
  (selection) =>
    Effect.gen(function* () {
      const transport = yield* fixture({ installations: [qualifiedInstallation] });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "Activate retained storage.");
          const execution = form(container, "Save execution configuration");
          if (selection === "installation")
            fill(execution, "preparationInstallation", "synthetic-installation:synthetic-rules");
          else
            (execution.elements.namedItem("preparationTrust") as HTMLInputElement).checked = true;
          await act(async () => button(container, "Save execution").click());
          await waitForText(container, "Review setup could not be saved.");
          expect(transport.calls.some((call) => call.url.pathname.endsWith("/execution"))).toBe(
            false,
          );
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("prepared_action_unavailable_without_qualified_installation_has_setup_locator", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />);
        });
        await act(async () => {
          await transport.synchronize();
        });
        expect(container.textContent).toContain("Setup locator: secretPreparation");
        expect(button(container, "Create prepared execution and profile version").disabled).toBe(
          true,
        );
        expect(
          (
            form(container, "Save execution configuration").elements.namedItem(
              "preparationInstallation",
            ) as HTMLSelectElement
          ).options,
        ).toHaveLength(1);
        expect(
          transport.calls.filter(
            (call) =>
              call.url.pathname.endsWith("/execution") ||
              call.url.pathname.endsWith("/capabilities"),
          ),
        ).toEqual([]);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

const reviewProvider = (id: string, driver = "opencode"): C.ServerProvider => ({
  instanceId: C.ProviderInstanceId.make(id),
  driver: C.ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  version: "2.0.1",
  checkedAt: "2026-10-24T00:00:00.000Z",
  models: [
    { slug: "opencode-go/first", name: "First model", isCustom: false, capabilities: null },
    { slug: "opencode-go/exact-model", name: "Exact model", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
});
const selectValue = async (form: HTMLFormElement, name: string, selected: string) => {
  await act(async () => {
    fill(form, name, selected);
    (form.elements.namedItem(name) as HTMLSelectElement).dispatchEvent(
      new Event("change", { bubbles: true }),
    );
  });
};
it.live(
  "T3 setup reuses the selected environment picker and saves an exact model with profile version",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      transport.seed({ ...inspectionSetup, connections: [], profiles: [] });
      catalogState.providers.set(environmentId, [reviewProvider("opencode-work")]);
      catalogState.settings.set(environmentId, {
        ...C.DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [C.ProviderInstanceId.make("opencode-work")]: {
            driver: C.ProviderDriverKind.make("opencode"),
            enabled: true,
            config: {},
          },
        },
      });
      catalogState.providers.set("other-environment", [reviewProvider("other-instance")]);
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        // jsdom has no layout engine; the real virtualized picker needs a measured viewport.
        const geometry = vi
          .spyOn(HTMLElement.prototype, "getBoundingClientRect")
          .mockImplementation(function (this: HTMLElement) {
            return DOMRect.fromRect({
              width: 360,
              height: this.getAttribute("role") === "option" ? 52 : 320,
            });
          });
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "New immutable connection");
          const connection = form(container, "Save review connection");
          const kind = connection.querySelector("select")!;
          await act(async () => {
            kind.value = "t3-provider";
            kind.dispatchEvent(new Event("change", { bubbles: true }));
          });
          expect(kind.value).toBe("t3-provider");
          expect(connection.elements.namedItem("secret")).toBeNull();
          expect(connection.textContent).not.toContain("other-instance");
          fill(connection, "label", "Work T3");
          await selectValue(connection, "providerInstanceId", "opencode-work");
          expect(connection.checkValidity()).toBe(false);
          await act(async () =>
            connection.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
          );
          expect(transport.calls.some((call) => call.url.pathname.endsWith("/connections"))).toBe(
            false,
          );
          await act(async () =>
            (connection.elements.namedItem("nativeTrust") as HTMLInputElement).click(),
          );
          expect(connection.checkValidity()).toBe(true);
          await submit(connection, transport.nextReload);
          const savedConnection = transport.calls.find((call) =>
            call.url.pathname.endsWith("/connections"),
          );
          expect(savedConnection?.body).toEqual({
            connection: {
              kind: "t3-provider",
              label: "Work T3",
              providerInstanceId: "opencode-work",
              nativeContract: "native-trusted-host-v1",
              reviewProfileId: "opencode-2-review-v1",
            },
          });
          expect(container.textContent).toContain("T3_REVIEW_UNQUALIFIED");
          expect(button(container, "Remove credential connection-original")).toBeUndefined();
          const profile = form(container, "Save review profile");
          fill(profile, "profileId", "exact-profile");
          fill(profile, "executionId", "source-only-execution");
          for (const role of ["discovery", "investigation", "challenge", "reporting"]) {
            await selectValue(profile, `${role}:connection`, "connection-original");
            await act(async () =>
              profile
                .querySelector<HTMLButtonElement>(`button[aria-label="${role} T3 model"]`)!
                .click(),
            );
            await act(async () => {
              await waitForText(document.body, "Exact model");
            });
            const option = Array.from(
              document.querySelectorAll<HTMLElement>('[role="option"]'),
            ).find((item) => item.textContent?.includes("Exact model"));
            expect(option).toBeDefined();
            await act(async () => option!.click());
            await act(async () =>
              (profile.elements.namedItem(`${role}:nativeTrust`) as HTMLInputElement).click(),
            );
            expect((profile.elements.namedItem(`${role}:model`) as HTMLInputElement).value).toBe(
              "opencode-go/exact-model",
            );
          }
          await submit(profile, transport.nextReload);
          expect(transport.profiles.at(-1)?.version).toBe(1);
          expect(transport.profiles.at(-1)?.routes.discovery).toEqual({
            connectionId: "connection-original",
            model: "opencode-go/exact-model",
            options: {},
            nativeContract: "native-trusted-host-v1",
            fallback: null,
          });
          await act(async () => button(container, "Edit profile exact-profile").click());
          const revision = form(container, "Save review profile");
          expect((revision.elements.namedItem("discovery:model") as HTMLInputElement).value).toBe(
            "opencode-go/exact-model",
          );
          for (const role of ["discovery", "investigation", "challenge", "reporting"])
            await act(async () =>
              (revision.elements.namedItem(`${role}:nativeTrust`) as HTMLInputElement).click(),
            );
          await submit(revision, transport.nextReload);
          const edits = transport.calls.filter((call) => call.url.pathname.endsWith("/profiles"));
          expect(edits.at(-1)?.body).toMatchObject({ id: "exact-profile", expectedVersion: 1 });
          expect(transport.profiles.at(-1)?.version).toBe(2);
          expect(catalogState.reads.every((id) => id === environmentId)).toBe(true);
        } finally {
          await act(async () => root.unmount());
          container.remove();
          geometry.mockRestore();
        }
      });
    }).pipe(Effect.scoped),
);

const t3Setup = (
  code = "T3_REVIEW_UNQUALIFIED",
  message = "Exact runtime generation, version, model and role support have not been qualified.",
  model = "opencode-go/exact-model",
) => ({
  ...inspectionSetup,
  connections: [
    {
      id: "saved-t3",
      kind: "t3-provider",
      label: "Saved T3",
      retired: false,
      availability: { status: "limited", code, message },
      native: {
        contract: "native-trusted-host-v1",
        providerInstanceId: "opencode-work",
        reviewProfileId: "opencode-2-review-v1",
        configuration: { status: "configured", code: "READY", message: "Saved instance." },
        credential: { mechanism: "native", status: "unknown" },
        compatibility: [],
      },
    },
    ...inspectionSetup.connections,
  ],
  profiles: [
    {
      ...inspectionSetup.profiles[0]!,
      profile: {
        ...inspectionSetup.profiles[0]!.profile,
        id: "t3-profile",
        version: 3,
        routes: Object.fromEntries(
          ["discovery", "investigation", "challenge", "reporting"].map((role) => [
            role,
            {
              connectionId: "saved-t3",
              model,
              options: {},
              fallback: null,
              nativeContract: "native-trusted-host-v1",
            },
          ]),
        ),
      },
    },
  ],
});
const configureCatalog = (id: C.EnvironmentId, provider: C.ServerProvider) => {
  catalogState.providers.set(id, [provider]);
  catalogState.settings.set(id, {
    ...C.DEFAULT_UNIFIED_SETTINGS,
    providerInstances: {
      [provider.instanceId]: { driver: provider.driver, enabled: provider.enabled, config: {} },
    },
  });
};
it.live.each([
  { state: "missing instance", reason: "The saved T3 instance is missing", provider: null },
  {
    state: "disabled",
    reason: "The saved T3 instance is disabled",
    provider: { ...reviewProvider("opencode-work"), enabled: false },
  },
  {
    state: "missing model",
    reason: "The saved model is unavailable",
    provider: {
      ...reviewProvider("opencode-work"),
      models: [reviewProvider("opencode-work").models[0]!],
    },
  },
  {
    state: "unsupported driver",
    reason: "T3_REVIEW_DRIVER_UNSUPPORTED",
    provider: reviewProvider("opencode-work", "codex"),
    code: "T3_REVIEW_DRIVER_UNSUPPORTED",
    message: "This T3 driver has no qualified review binding.",
  },
  {
    state: "changed binding",
    reason: "T3_BINDING_UNAVAILABLE",
    provider: reviewProvider("opencode-work"),
    code: "T3_BINDING_UNAVAILABLE",
    message:
      "The selected T3 instance or its saved binding is unavailable. Save a new connection revision.",
  },
  {
    state: "external",
    reason: "T3_EXTERNAL_UNSUPPORTED",
    provider: reviewProvider("opencode-work"),
    code: "T3_EXTERNAL_UNSUPPORTED",
    message: "External provider servers are unavailable for review.",
  },
  {
    state: "unsupported model",
    reason: "This exact model identifier is unsupported",
    provider: reviewProvider("opencode-work"),
    model: "provider/model with spaces",
  },
])("saved T3 selection remains exact and explains $state", (test) =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    const setup = t3Setup(test.code, test.message, test.model);
    transport.seed(setup);
    if (test.provider) configureCatalog(environmentId, test.provider);
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
        );
        await waitForText(container, "Edit profile t3-profile");
        await act(async () => button(container, "Edit profile t3-profile").click());
        const profile = form(container, "Save review profile");
        expect(profile.textContent).toContain(test.reason);
        expect(
          (profile.elements.namedItem("discovery:connection") as HTMLSelectElement).value,
        ).toBe("saved-t3");
        expect((profile.elements.namedItem("discovery:model") as HTMLInputElement).value).toBe(
          test.model ?? "opencode-go/exact-model",
        );
        expect(profile.querySelector('input[name="discovery:model"]')?.getAttribute("type")).toBe(
          "hidden",
        );
        await act(async () => button(profile, "Open provider setup for discovery").click());
        expect(catalogState.navigate).toHaveBeenLastCalledWith({
          to: "/settings/providers",
          search: { environmentId, instanceId: "opencode-work" },
        });
        expect(transport.calls.some((call) => call.url.pathname.endsWith("/profiles"))).toBe(false);
        await selectValue(profile, "discovery:connection", "connection-one");
        expect(profile.querySelector('button[aria-label="discovery T3 model"]')).toBeNull();
        expect(
          profile.querySelector('input[name="discovery:model"]')?.getAttribute("type"),
        ).not.toBe("hidden");
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);
it.live(
  "missing saved connection retains its selected ID and exact model without substitution",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      const setup = t3Setup();
      transport.seed({
        ...setup,
        connections: setup.connections.filter((item) => item.id !== "saved-t3"),
      });
      configureCatalog(environmentId, reviewProvider("opencode-work"));
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "Edit profile t3-profile");
          await act(async () => button(container, "Edit profile t3-profile").click());
          const profile = form(container, "Save review profile");
          expect(profile.textContent).toContain("Saved connection saved-t3 is missing or retired");
          expect(
            (profile.elements.namedItem("discovery:connection") as HTMLSelectElement).value,
          ).toBe("saved-t3");
          expect((profile.elements.namedItem("discovery:model") as HTMLInputElement).value).toBe(
            "opencode-go/exact-model",
          );
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);
it.live(
  "environment changes reset T3 editing and read only the new environment catalog and settings",
  () =>
    Effect.gen(function* () {
      const first = yield* fixture();
      first.seed(t3Setup());
      const secondId = C.EnvironmentId.make("environment-c");
      const second = yield* fixture({
        selected: {
          ...prepared,
          environmentId: secondId,
          httpBaseUrl: "https://environment-c.example.invalid",
          socketUrl: "wss://environment-c.example.invalid/ws",
          target: new BearerConnectionTarget({
            environmentId: secondId,
            label: "Second environment",
            connectionId: "connection-c",
          }),
        },
      });
      second.seed(
        t3Setup(
          "T3_REVIEW_UNQUALIFIED",
          "Second environment is unqualified.",
          "second/exact-model",
        ),
      );
      configureCatalog(environmentId, reviewProvider("opencode-work"));
      configureCatalog(secondId, {
        ...reviewProvider("opencode-work"),
        models: [
          {
            slug: "second/exact-model",
            name: "Second environment model",
            isCustom: false,
            capabilities: null,
          },
        ],
      });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        const geometry = vi
          .spyOn(HTMLElement.prototype, "getBoundingClientRect")
          .mockImplementation(() => DOMRect.fromRect({ width: 360, height: 320 }));
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={first.client} />),
          );
          await waitForText(container, "Edit profile t3-profile");
          await act(async () => button(container, "Edit profile t3-profile").click());
          await act(async () =>
            root.render(<ReviewSettings environmentId={secondId} client={second.client} />),
          );
          await waitForText(container, "Second environment is unqualified.");
          expect(container.textContent).not.toContain("New version after 3");
          await act(async () => button(container, "Edit profile t3-profile").click());
          const profile = form(container, "Save review profile");
          expect((profile.elements.namedItem("discovery:model") as HTMLInputElement).value).toBe(
            "second/exact-model",
          );
          await act(async () =>
            profile
              .querySelector<HTMLButtonElement>('button[aria-label="discovery T3 model"]')!
              .click(),
          );
          await act(async () => {
            await waitForText(document.body, "Second environment model");
          });
          const picker = document.querySelector("[data-model-picker-content]")!;
          expect(picker.textContent).not.toContain("First model");
          expect(picker.textContent).not.toContain("Exact model");
          const choice = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
            (item) => item.textContent?.includes("Second environment model"),
          );
          await act(async () => choice!.click());
          await act(async () => button(profile, "Open provider setup for discovery").click());
          expect(catalogState.navigate).toHaveBeenLastCalledWith({
            to: "/settings/providers",
            search: { environmentId: secondId, instanceId: "opencode-work" },
          });
          expect(first.calls.filter((call) => call.body !== null)).toEqual([]);
          expect(second.calls.filter((call) => call.body !== null)).toEqual([]);
          expect(catalogState.reads).toContain(secondId);
        } finally {
          await act(async () => root.unmount());
          container.remove();
          geometry.mockRestore();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("the real T3 picker opens the existing provider setup for its exact instance", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    transport.seed(t3Setup());
    configureCatalog(environmentId, {
      ...reviewProvider("opencode-work"),
      models: [],
      setup: { canAuthenticate: true, canInstall: true },
      status: "warning",
      auth: { status: "unauthenticated" },
    });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      const geometry = vi
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockImplementation(() => DOMRect.fromRect({ width: 360, height: 320 }));
      try {
        await act(async () =>
          root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
        );
        await waitForText(container, "Edit profile t3-profile");
        await act(async () => button(container, "Edit profile t3-profile").click());
        const profile = form(container, "Save review profile");
        await act(async () =>
          profile
            .querySelector<HTMLButtonElement>('button[aria-label="discovery T3 model"]')!
            .click(),
        );
        await act(async () => {
          await waitForText(
            document.querySelector<HTMLElement>("[data-model-picker-content]")!,
            "Open provider setup",
          );
        });
        const setup = Array.from(
          document.querySelectorAll<HTMLButtonElement>("[data-model-picker-content] button"),
        ).find((item) => item.textContent === "Open provider setup");
        expect(setup).toBeDefined();
        await act(async () => setup!.click());
        expect(catalogState.navigate).toHaveBeenLastCalledWith({
          to: "/settings/providers",
          search: { environmentId, instanceId: "opencode-work" },
        });
        expect((profile.elements.namedItem("discovery:model") as HTMLInputElement).value).toBe(
          "opencode-go/exact-model",
        );
        expect(transport.calls.some((call) => call.url.pathname.endsWith("/connections"))).toBe(
          false,
        );
      } finally {
        await act(async () => root.unmount());
        container.remove();
        geometry.mockRestore();
      }
    });
  }).pipe(Effect.scoped),
);

it.live.each(["missing", "disabled", "unavailable"] as const)(
  "new T3 connection retains its explicit instance when the mounted catalog becomes %s",
  (change) =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      transport.seed({ ...inspectionSetup, connections: [], profiles: [] });
      const first = reviewProvider("opencode-first");
      const second = reviewProvider("opencode-second");
      const setCatalog = (providers: ReadonlyArray<C.ServerProvider>) => {
        catalogState.providers.set(environmentId, providers);
        catalogState.settings.set(environmentId, {
          ...C.DEFAULT_UNIFIED_SETTINGS,
          providerInstances: {
            [first.instanceId]: {
              driver: first.driver,
              enabled: change !== "disabled" || providers.includes(first),
              config: {},
            },
            [second.instanceId]: { driver: second.driver, enabled: true, config: {} },
          },
        });
      };
      setCatalog([first, second]);
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        const requests: Array<ReturnType<ReviewClient["saveConnection"]>> = [];
        const saveConnection = transport.client.saveConnection.bind(transport.client);
        const observedSave = vi
          .spyOn(transport.client, "saveConnection")
          .mockImplementation((...args) => {
            const response = saveConnection(...args);
            requests.push(response);
            return response;
          });
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "New immutable connection");
          const connection = form(container, "Save review connection");
          await act(async () => {
            const route = connection.querySelector("select")!;
            route.value = "t3-provider";
            route.dispatchEvent(new Event("change", { bubbles: true }));
          });
          fill(connection, "label", "Exact instance");
          await selectValue(connection, "providerInstanceId", first.instanceId);
          await act(async () =>
            (connection.elements.namedItem("nativeTrust") as HTMLInputElement).click(),
          );
          expect(connection.checkValidity()).toBe(true);
          setCatalog(
            change === "missing"
              ? [second]
              : [
                  {
                    ...first,
                    enabled: change !== "disabled",
                    availability: change === "unavailable" ? "unavailable" : "available",
                  },
                  second,
                ],
          );
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await act(async () => button(connection, "Open selected provider setup").click());
          expect(catalogState.navigate).toHaveBeenLastCalledWith({
            to: "/settings/providers",
            search: { environmentId, instanceId: first.instanceId },
          });
          // Submit directly as well as through native validation: authority must check the live exact selection.
          await act(async () => {
            connection.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
            await Promise.allSettled(requests);
            await transport.synchronize();
          });
          expect(
            transport.calls.filter((call) => call.url.pathname.endsWith("/connections")),
          ).toEqual([]);
          const selected = connection.elements.namedItem("providerInstanceId") as HTMLSelectElement;
          expect(selected.value).toBe(first.instanceId);
          expect(selected.selectedOptions[0]?.textContent).toContain(change);
          expect(container.querySelector('[role="alert"]')?.textContent).toBeTruthy();
          expect(connection.elements.namedItem("secret")).toBeNull();
          await selectValue(connection, "providerInstanceId", second.instanceId);
          await act(async () => button(connection, "Open selected provider setup").click());
          expect(catalogState.navigate).toHaveBeenLastCalledWith({
            to: "/settings/providers",
            search: { environmentId, instanceId: second.instanceId },
          });
          await submit(connection, transport.nextReload);
          const sent = transport.calls.filter((call) => call.url.pathname.endsWith("/connections"));
          expect(sent).toHaveLength(1);
          expect(sent[0]?.authorization).toBe("Bearer disposable-selected-session");
          expect(sent[0]?.body).toEqual({
            connection: {
              kind: "t3-provider",
              label: "Exact instance",
              nativeContract: "native-trusted-host-v1",
              providerInstanceId: second.instanceId,
              reviewProfileId: "opencode-2-review-v1",
            },
          });
          // A successful immutable save resets the next native connection draft.
          await act(async () => {
            const route = connection.querySelector("select")!;
            route.value = "t3-provider";
            route.dispatchEvent(new Event("change", { bubbles: true }));
          });
          expect(
            (connection.elements.namedItem("providerInstanceId") as HTMLSelectElement).value,
          ).toBe("");
          expect(button(connection, "Open selected provider setup").disabled).toBe(true);
          expect((connection.elements.namedItem("nativeTrust") as HTMLInputElement).checked).toBe(
            false,
          );
        } finally {
          observedSave.mockRestore();
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live(
  "target_profiles_in_settings_save_list_and_remove_with_masked_references_in_selected_environment",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewSettings environmentId={environmentId} client={transport.client} />),
          );
          await waitForText(container, "Activate retained storage.");
          const repository = form(container, "Register review repository");
          fill(repository, "projectId", "active-project");
          await submit(repository, transport.nextReload);
          const section = container.querySelector<HTMLElement>(
            'section[aria-label="HTTP target profiles"]',
          )!;
          const select = section.querySelector("select")!;
          expect(select.value).toBe("");
          const selected = transport.nextTargetsReload();
          await act(async () => {
            select.value = "registered-repository";
            select.dispatchEvent(new Event("change", { bubbles: true }));
            await selected;
          });
          const target = form(container, "Save target profile");
          fill(target, "id", "saved-http");
          fill(target, "startCommandId", "start");
          fill(target, "resetCommandId", "reset");
          fill(target, "port", "3000");
          fill(target, "seedDigest", `sha256:${"a".repeat(64)}`);
          fill(target, "accountRefs", "private-reference-canary");
          fill(
            target,
            "rules",
            '[{"actorId":"alice","resourceId":"note","method":"GET","path":"/notes/1","expectedStatus":403,"bodyCondition":null}]',
          );
          expect((target.elements.namedItem("accountRefs") as HTMLInputElement).type).toBe(
            "password",
          );
          const saved = transport.nextTargetsReload();
          await act(async () => {
            target.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
            await saved;
          });
          expect(section.textContent).toContain("saved-http");
          for (const value of ["alice", "note", "GET", "/notes/1", "403", "••••"])
            expect(section.textContent).toContain(value);
          expect(section.innerHTML).not.toContain("private-reference-canary");
          expect((target.elements.namedItem("accountRefs") as HTMLInputElement).value).toBe("");
          const removed = transport.nextTargetsReload();
          await act(async () => {
            button(container, "Remove target profile saved-http").click();
            await removed;
          });
          expect(section.textContent).toContain("No target profiles saved.");
          const requests = transport.calls.filter((call) =>
            call.url.pathname.includes("/settings/targets"),
          );
          expect(
            requests.some(
              (call) =>
                (call.body as C.TargetProfileRegistration | null)?.profile?.id === "saved-http",
            ),
          ).toBe(true);
          expect(
            requests.every(
              (call) =>
                call.url.origin === prepared.httpBaseUrl &&
                call.authorization === "Bearer disposable-selected-session",
            ),
          ).toBe(true);
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);
