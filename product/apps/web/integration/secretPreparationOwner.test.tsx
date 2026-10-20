// @vitest-environment jsdom
import { it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import {
  BearerConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { remoteHttpClientLayer } from "@t3tools/client-runtime/rpc";
import { Effect, Layer } from "effect";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, vi } from "vite-plus/test";
import * as PreparationRig from "../../server/src/review/testkit/PreparationRig.ts";
import { ReviewClient } from "../src/review/ReviewClient";
import { ReviewSettings } from "../src/review/ReviewSettings";
import { makeReviewTestRunner as promiseRunner } from "../src/review/ReviewTestRunner";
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
const form = (container: HTMLElement, label: string) =>
  container.querySelector<HTMLFormElement>(`form[aria-label="${label}"]`)!;
const fill = (element: HTMLFormElement, name: string, value: string) => {
  (element.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement).value = value;
};
const button = (container: HTMLElement, label: string) =>
  Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  )!;
it.live("owner_selects_explicit_preparation_revision_without_probing", () =>
  Effect.gen(function* () {
    const server = yield* PreparationRig.ownerSettingsHttpFixture();
    const connection = yield* server.asOwner(
      server.settings.saveConnection({
        kind: "openai-responses",
        label: "Owner route",
        endpoint: "https://provider.example.invalid/responses",
      }),
    );
    const executionId = yield* server.asOwner(server.settings.saveExecution({}));
    const route = {
      connectionId: connection.id,
      model: "exact-owner-model",
      options: {},
      fallback: null,
    };
    const original = yield* server.asOwner(
      server.settings.saveProfile({
        id: C.ProfileId.make("owner-profile"),
        expectedVersion: 0,
        executionId,
        routes: { discovery: route, investigation: route, challenge: route, reporting: route },
        limits: {
          jobMs: 900000,
          taskMs: 300000,
          checkMs: 60000,
          preparationMs: 300000,
          modelRequests: 24,
          interventionsPerCandidate: 8,
        },
      }),
    );
    const selected = {
      ...prepared,
      httpAuthorization: { _tag: "Bearer" as const, token: server.issued.token },
    };
    const calls: { url: URL; body: unknown }[] = [];
    const transport = yield* Layer.build(
      remoteHttpClientLayer(async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        calls.push({ url, body: request.method === "POST" ? await request.clone().json() : null });
        if (url.pathname === "/api/projects")
          return Response.json({ projects: [], updatedAt: "2026-10-20T00:00:00Z" });
        return server.routes.handler(request, server.context);
      }),
    );
    const run = yield* promiseRunner(transport);
    const client = new ReviewClient(environmentId, { prepared: () => selected, run });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      yield* Effect.promise(async () => {
        await act(async () => {
          root.render(<ReviewSettings environmentId={environmentId} client={client} />);
        });
        await act(async () => {
          await run.settle();
        });
        expect(
          calls
            .find((call) => call.url.pathname.endsWith("/status"))
            ?.url.searchParams.get("projection"),
        ).toBe("secret-preparation-v1");
        expect(container.textContent).toContain("Static secret preparation · trusted host");
        const executionForm = form(container, "Save execution configuration");
        fill(executionForm, "preparationInstallation", "synthetic-installation:synthetic-rules");
        fill(executionForm, "preparationProfile", "owner-profile:1");
        (executionForm.elements.namedItem("preparationTrust") as HTMLInputElement).checked = true;
        const actualSettings = client.settings.bind(client);
        let reloaded!: () => void;
        const reload = new Promise<void>((resolve) => {
          reloaded = resolve;
        });
        const spy = vi.spyOn(client, "settings").mockImplementationOnce(async () => {
          const result = await actualSettings();
          reloaded();
          return result;
        });
        try {
          await act(async () => {
            button(container, "Create prepared execution and profile version").click();
            await reload;
          });
        } finally {
          spy.mockRestore();
        }
        expect(container.textContent).toContain("Saved prepared execution");
      });
      const versions = yield* server.run(server.configuration.listProfiles());
      expect(versions.map((record) => record.value.profile.version)).toEqual([2]);
      const latest = versions[0]!.value;
      expect(latest.profile.routes).toEqual(original.routes);
      expect(latest.profile.limits).toEqual(original.limits);
      expect(latest.executionId).not.toBe(executionId);
      const saved = yield* server.run(server.configuration.getExecution(latest.executionId));
      expect(saved?.value).toMatchObject({
        schemaVersion: 2,
        runtime: null,
        secretPreparation: { mode: "trusted-static-host-v1" },
      });
      expect(yield* server.run(server.configuration.getProfile(original.id, 1))).toMatchObject({
        value: { profile: original, executionId },
      });
      const payload = calls.findLast((call) => call.url.pathname.endsWith("/execution"))!.body;
      expect(payload).toMatchObject({
        schemaVersion: 2,
        runtime: null,
        secretPreparation: {
          trustAcknowledgement: { contractId: "trusted-host-secret-preparation-v1" },
        },
      });
      const external = yield* server.asOwner(
        server.settings.saveProfile({
          id: original.id,
          expectedVersion: 2,
          executionId: latest.executionId,
          routes: original.routes,
          limits: original.limits,
        }),
      );
      yield* Effect.promise(async () => {
        const executionForm = form(container, "Save execution configuration");
        fill(executionForm, "preparationInstallation", "synthetic-installation:synthetic-rules");
        fill(executionForm, "preparationProfile", "owner-profile:2");
        (executionForm.elements.namedItem("preparationTrust") as HTMLInputElement).checked = true;
        const actualSettings = client.settings.bind(client);
        let onReload!: () => void;
        const reload = new Promise<void>((resolve) => {
          onReload = resolve;
        });
        const spy = vi.spyOn(client, "settings").mockImplementationOnce(async () => {
          const response = await actualSettings();
          onReload();
          return response;
        });
        try {
          await act(async () => {
            button(container, "Create prepared execution and profile version").click();
            await reload;
          });
        } finally {
          spy.mockRestore();
        }
        expect(container.textContent).toContain("The unused execution is retained");
        expect(container.textContent).toContain("Review setup could not be saved");
      });
      expect((yield* server.run(server.configuration.listProfiles()))[0]!.value.profile).toEqual(
        external,
      );
      const unused = (yield* server.run(server.configuration.listExecutions())).find(
        (record) => record.value.id !== executionId && record.value.id !== latest.executionId,
      )!;
      expect(unused).toBeDefined();
      yield* Effect.promise(async () => {
        const executionForm = form(container, "Save execution configuration");
        fill(executionForm, "preparationProfile", "owner-profile:3");
        const actualSettings = client.settings.bind(client);
        let onReload!: () => void;
        const reload = new Promise<void>((resolve) => {
          onReload = resolve;
        });
        const spy = vi.spyOn(client, "settings").mockImplementationOnce(async () => {
          const response = await actualSettings();
          onReload();
          return response;
        });
        try {
          await act(async () => {
            button(container, "Retry saved preparation revision").click();
            await reload;
          });
        } finally {
          spy.mockRestore();
        }
        expect(container.textContent).toContain(`Saved prepared execution ${unused.value.id}`);
      });
      expect((yield* server.run(server.configuration.listProfiles()))[0]!.value).toEqual({
        profile: { ...original, version: 4 },
        executionId: unused.value.id,
      });
      expect(calls.filter((call) => call.url.pathname.endsWith("/execution"))).toHaveLength(2);
      expect(server.probes()).toBe(0);
    } finally {
      yield* Effect.promise(async () => {
        await act(async () => root.unmount());
        container.remove();
      });
    }
  }).pipe(Effect.scoped),
);
