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
import { expect, vi } from "vite-plus/test";
import { ReviewClient } from "./ReviewClient";
import { makeReviewTestRunner as promiseRunner } from "./ReviewTestRunner";
import { ReviewSettings } from "./ReviewSettings";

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
const decodeSettings = Schema.decodeUnknownSync(C.PublicReviewSettings);
const decodeProfileEdit = Schema.decodeUnknownSync(C.ReviewProfileEdit);
const decodeRepository = Schema.decodeUnknownSync(C.ReviewRepositoryRegistration);
const decodeSource = Schema.decodeUnknownSync(C.ReviewSourceEdit);
const decodeConnection = Schema.decodeUnknownSync(C.ReviewConnectionCommand);
const availability = {
  status: "limited" as const,
  code: "EXECUTION_UNAVAILABLE",
  message: "Source-only; executable checks unavailable.",
};

const fixture = Effect.fn(function* () {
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
  const calls: { url: URL; authorization: string | null; body: unknown }[] = [];
  const profiles: C.SavedReviewProfile[] = [];
  const context = yield* Layer.build(
    remoteHttpClientLayer(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body: unknown =
        request.method === "POST" && request.headers.get("content-type")?.includes("json")
          ? await request.json()
          : null;
      calls.push({ url, authorization: request.headers.get("authorization"), body });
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
      else if (url.pathname.endsWith("/settings/status")) response = settings;
      else if (url.pathname.endsWith("/connections") || url.pathname.endsWith("/credential")) {
        const revision = url.pathname.endsWith("/credential");
        response = {
          id: revision ? "connection-revised" : "connection-original",
          kind: revision
            ? settings.connections[0]!.kind
            : decodeConnection((body as { connection: unknown }).connection).kind,
          label: revision ? "Revised provider" : "Initial provider",
          retired: false,
          availability: {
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
  const client = new ReviewClient(environmentId, { prepared: () => prepared, run });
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
  const nextReload = () =>
    new Promise<C.PublicReviewSettings>((resolve) => {
      observeReload = resolve;
    });
  return { client, calls, profiles, nextReload };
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

it.live(
  "Chat setup saves in the selected environment, clears secrets and serves every role selector",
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
            Array.from(select.options).some((option) => option.value === "chat-completions"),
          ).toBe(true);
          await act(async () => {
            select.value = "chat-completions";
            select.dispatchEvent(new Event("change", { bubbles: true }));
          });
          expect(connection.textContent).toContain("Chat Completions HTTPS endpoint");
          fill(connection, "label", "Chat provider");
          fill(connection, "endpoint", "https://api.example.invalid/v1/chat/completions");
          fill(connection, "secret", "messages-dom-canary");
          await submit(connection, transport.nextReload);
          expect(
            transport.calls.find((call) => call.url.pathname.endsWith("/connections"))?.body,
          ).toEqual({
            connection: {
              kind: "chat-completions",
              dialect: "openai-strict",
              label: "Chat provider",
              endpoint: "https://api.example.invalid/v1/chat/completions",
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
