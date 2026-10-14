// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it } from "@effect/vitest";
import * as NodeCrypto from "node:crypto";
import { expect, vi } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import {
  BearerConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { remoteHttpClientLayer } from "@t3tools/client-runtime/rpc";
import { RemoteEnvironmentAuthorization } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { type Context, Effect, Layer, Queue, Schema } from "effect";
import type { HttpClient } from "effect/unstable/http";
import { ReviewClient, type ReviewEffectRunner } from "./ReviewClient";
import { ReviewPage, ReviewMarkdown } from "./ReviewPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
const environmentId = C.EnvironmentId.make("environment-b");
const prepared = (id: string): PreparedConnection => ({
  environmentId: C.EnvironmentId.make(id),
  label: id,
  httpBaseUrl: `https://${id}.example.invalid`,
  socketUrl: `wss://${id}.example.invalid/ws`,
  httpAuthorization: { _tag: "Bearer", token: `${id}-synthetic-token` },
  target: new BearerConnectionTarget({
    environmentId: C.EnvironmentId.make(id),
    label: id,
    connectionId: `${id}-connection`,
  }),
});
const limits = {
  jobMs: 900000,
  taskMs: 300000,
  checkMs: 60000,
  preparationMs: 300000,
  modelRequests: 24,
  interventionsPerCandidate: 8,
};
const route = {
  connectionId: "saved-connection",
  model: "owner-model",
  options: {},
  fallback: null,
};
const sampleInput = Schema.decodeUnknownSync(C.CreateReviewInput)({
  repositoryId: "registered-repo",
  mode: "detailed",
  input: { kind: "committed", baseRef: "main", headRef: "feature" },
  profileId: "saved-profile",
  profileVersion: 1,
  requirements: [],
  exclusions: [],
  limits: null,
  targetProfileId: null,
});
const sampleJob = Schema.decodeUnknownSync(C.ReviewJob)({
  id: "review-wire",
  state: "running",
  input: sampleInput,
  snapshotId: "submitted-snapshot",
  baseSnapshotId: "base-snapshot",
  profile: {
    id: "saved-profile",
    version: 1,
    routes: { discovery: route, investigation: route, challenge: route, reporting: route },
    limits,
  },
  cancellationReason: null,
});
const decodeCreate = Schema.decodeUnknownSync(
  Schema.Struct({ input: C.CreateReviewInput, idempotencyKey: Schema.String }),
);
const decodeCancel = Schema.decodeUnknownSync(Schema.Struct({ reason: Schema.String }));
const event = (sequence: number, type: string) => ({
  reviewId: "review-wire",
  sequence,
  type,
  payload: {},
  at: "2026-10-14T00:00:00Z",
});
// React callbacks are serviced by this test's scoped fiber, with no second Effect runtime.
const promiseRunner = Effect.fn(function* (context: Context.Context<HttpClient.HttpClient>) {
  const requests = yield* Queue.unbounded<Effect.Effect<void>>();
  yield* Queue.take(requests).pipe(
    Effect.flatMap((operation) => operation),
    Effect.forever,
    Effect.forkChild,
  );
  const run: ReviewEffectRunner = (operation) =>
    new Promise((resolve, reject) => {
      Queue.offerUnsafe(
        requests,
        operation.pipe(
          Effect.provide(context),
          Effect.matchCause({ onSuccess: resolve, onFailure: reject }),
        ),
      );
    });
  return run;
});
const fixture = Effect.fn(function* (
  options: { rejectCreateOnce?: boolean; holdNextFindings?: boolean } = {},
) {
  const calls: { url: URL; method: string; authorization: string | null; body: unknown }[] = [];
  let job: C.ReviewJob | null = null;
  let replayCount = 0;
  let creates = 0;
  let releaseNextFindings: () => void;
  const nextFindings = new Promise<void>((resolve) => {
    releaseNextFindings = resolve;
  });
  const context = yield* Layer.build(
    remoteHttpClientLayer(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const body: unknown = request.method === "POST" ? await request.json() : null;
      calls.push({
        url,
        method: request.method,
        authorization: request.headers.get("authorization"),
        body,
      });
      let response: unknown;
      if (url.pathname === "/api/reviews/requirements/prepare")
        response = {
          input: { kind: "committed", baseRef: "b".repeat(40), headRef: "a".repeat(40) },
          requirements: [
            {
              id: "obligation",
              source: "normative",
              revision: "a".repeat(40),
              digest: "1".repeat(64),
              text: '{"version":1,"id":"obligation","scopePaths":["app.ts"],"expectation":"Return an array."}\n',
            },
          ],
        };
      else if (url.pathname === "/api/reviews" && request.method === "POST") {
        creates++;
        if (options.rejectCreateOnce && creates === 1)
          throw new Error("Synthetic disconnected transport");
        const create = decodeCreate(body);
        job = { ...sampleJob, input: create.input };
        response = job;
      } else if (url.pathname === "/api/reviews")
        response = { jobs: job ? [job] : [], nextCursor: null };
      else if (url.pathname.endsWith("/events")) {
        replayCount++;
        response =
          replayCount === 1
            ? [event(1, "review.accepted")]
            : [
                event(3, "review.completed"),
                event(1, "review.accepted"),
                event(2, "task.completed"),
                event(2, "task.completed"),
              ];
        if (replayCount > 1 && job) job = { ...job, state: "completed" };
        if (options.holdNextFindings) response = [];
      } else if (url.pathname.endsWith("/findings")) {
        if (options.holdNextFindings && url.pathname.includes("/review-next/")) await nextFindings;
        response = options.holdNextFindings
          ? [
              {
                findingId: url.pathname.includes("/review-next/")
                  ? "next-finding"
                  : "first-finding",
                type: "production_defect",
                severity: "unknown",
                evidenceState: "Inconclusive",
                requirementIds: [],
                observationIds: [],
                limitations: ["Checks unavailable"],
              },
            ]
          : [];
      } else if (url.pathname.includes("/evidence/"))
        response = {
          id: "recorded-source",
          reviewId: "review-wire",
          snapshotId: "submitted-snapshot",
          kind: "source",
          content: { text: "AUTHORIZED_RECORDED_EVIDENCE" },
          digest: "evidence-digest",
        };
      else if (url.pathname.endsWith("/cancel")) {
        job = {
          ...(job ?? sampleJob),
          state: "cancelled",
          cancellationReason: decodeCancel(body).reason,
        };
        response = job;
      } else if (url.pathname.endsWith("/export")) {
        const format = url.searchParams.get("format") ?? "json";
        response = {
          format,
          mediaType: format === "json" ? "application/json" : "text/markdown",
          filename: `review-wire.${format === "json" ? "json" : "md"}`,
          content:
            format === "json"
              ? JSON.stringify({
                  reviewId: "review-wire",
                  state: job?.state,
                  actualRoutes: [{ actualModel: "actual-recorded-model" }],
                  missingWork: ["Checks unavailable"],
                  zeroFindingsNotice: "No findings do not certify safety",
                })
              : "# Recorded report\nNo findings do not certify safety.\n<script>window.exposed = true</script>\n[unsafe](javascript:alert(1))\n<img src=x onerror=alert(1)>",
        };
      } else
        response = job ? { ...job, id: C.ReviewId.make(url.pathname.split("/").at(-1)!) } : null;
      return Response.json(response);
    }),
  );
  const run = yield* promiseRunner(context);
  const client = new ReviewClient(environmentId, { prepared: () => prepared(environmentId), run });
  return {
    client,
    calls,
    getJob: () => job,
    run,
    releaseNext: () => releaseNextFindings(),
    synchronize: () => run(Effect.void),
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
    observer.observe(container, { subtree: true, childList: true, characterData: true });
  });
const fill = (form: HTMLFormElement, name: string, value: string) => {
  (form.elements.namedItem(name) as HTMLInputElement).value = value;
};
const button = (container: HTMLElement, label: string) =>
  Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  )!;

it.live(
  "gui_and_api_use_same_job_and_selected_endpoint_through_create_progress_evidence_export",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture();
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        const download = vi
          .spyOn(HTMLAnchorElement.prototype, "click")
          .mockImplementation(() => undefined);
        const originalCreateUrl = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
        const originalRevokeUrl = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
        Object.defineProperty(URL, "createObjectURL", {
          configurable: true,
          value: () => "blob:synthetic-export",
        });
        Object.defineProperty(URL, "revokeObjectURL", {
          configurable: true,
          value: () => undefined,
        });
        try {
          await act(async () => {
            root.render(<ReviewPage client={transport.client} />);
          });
          const form = container.querySelector<HTMLFormElement>(
            'form[aria-label="Create review"]',
          )!;
          fill(form, "repositoryId", "registered-repo");
          fill(form, "profileId", "saved-profile");
          fill(form, "baseRef", "main");
          fill(form, "headRef", "feature");
          await act(async () => {
            form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
          });
          await waitForText(container, "Review review-wire");
          await waitForText(container, "saved-profile version 1");
          const wire = transport.getJob()!;
          expect(wire.input).toEqual(sampleInput);
          expect(container.textContent).toContain(wire.id);
          expect(JSON.parse(container.querySelector("details pre")?.textContent ?? "null")).toEqual(
            { profile: wire.profile, input: wire.input },
          );
          expect(await transport.client.inspect(wire.id)).toEqual(wire);
          await waitForText(container, "1. review.accepted");
          const cancellation = container.querySelector<HTMLFormElement>(
            'form[aria-label="Cancel review"]',
          )!;
          fill(cancellation, "reason", "Stop this disposable review.");
          await act(async () => {
            cancellation.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
          });
          await waitForText(container, "State: cancelled");
          expect(
            transport.calls.find((call) => call.url.pathname.endsWith("/cancel"))?.body,
          ).toEqual({ reason: "Stop this disposable review." });
          const evidence = container.querySelector<HTMLFormElement>(
            'form[aria-label="Read evidence"]',
          )!;
          fill(evidence, "artifactId", "recorded-source");
          await act(async () => {
            evidence.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
          });
          await waitForText(container, "AUTHORIZED_RECORDED_EVIDENCE");
          await act(async () => {
            button(container, "Export Markdown").click();
          });
          await waitForText(container, "Recorded report");
          expect(container.querySelector("script")).toBeNull();
          expect(container.querySelector("img")).toBeNull();
          expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
          expect(container.textContent).toContain("No findings do not certify safety");
          expect(
            transport.calls.every(
              (call) =>
                call.url.origin === "https://environment-b.example.invalid" &&
                call.authorization === "Bearer environment-b-synthetic-token",
            ),
          ).toBe(true);
          expect(download).toHaveBeenCalledOnce();
        } finally {
          await act(async () => {
            root.unmount();
          });
          container.remove();
          download.mockRestore();
          if (originalCreateUrl) Object.defineProperty(URL, "createObjectURL", originalCreateUrl);
          else Reflect.deleteProperty(URL, "createObjectURL");
          if (originalRevokeUrl) Object.defineProperty(URL, "revokeObjectURL", originalRevokeUrl);
          else Reflect.deleteProperty(URL, "revokeObjectURL");
        }
      });
    }).pipe(Effect.scoped),
);

it.live("reconnect_recovers_missing_events_in_order_without_duplicates", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await transport.client.create(sampleInput, "key");
        await act(async () => {
          root.render(
            <ReviewPage client={transport.client} reviewId={C.ReviewId.make("review-wire")} />,
          );
        });
        await waitForText(container, "1. review.accepted");
        await act(async () => {
          button(container, "Reconnect progress").click();
        });
        await waitForText(container, "3. review.completed");
        const progress = container.querySelector('ol[aria-label="Recorded review progress"]')!;
        expect(Array.from(progress.children, (item) => item.textContent?.split("{}")[0])).toEqual([
          "1. review.accepted",
          "2. task.completed",
          "3. review.completed",
        ]);
        expect(
          transport.calls
            .filter((call) => call.url.pathname.endsWith("/events"))
            .map((call) => call.url.searchParams.get("afterSequence")),
        ).toEqual(["0", "1"]);
        expect(
          transport.calls.every((call) => call.url.hostname === "environment-b.example.invalid"),
        ).toBe(true);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live(
  "committed_prepare_and_create_retry_retain_exact_body_key_despite_new_refs_or_mapping",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture({ rejectCreateOnce: true });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () => {
            root.render(<ReviewPage client={transport.client} />);
          });
          const form = container.querySelector<HTMLFormElement>(
            'form[aria-label="Create review"]',
          )!;
          fill(form, "repositoryId", "registered-repo");
          fill(form, "profileId", "saved-profile");
          fill(form, "baseRef", "main");
          fill(form, "headRef", "feature");
          fill(form, "sourceId", "normative");
          await act(async () => {
            form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
          });
          await waitForText(container, "could not complete the review request");
          fill(form, "headRef", "moved-branch");
          fill(form, "sourceId", "moved-source");
          await act(async () => {
            form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
          });
          await waitForText(container, "Review review-wire");
          const creates = transport.calls.filter(
            (call) => call.method === "POST" && call.url.pathname === "/api/reviews",
          );
          expect(creates).toHaveLength(2);
          expect(creates[0]!.body).toEqual(creates[1]!.body);
          expect(
            transport.calls.filter((call) => call.url.pathname.endsWith("/prepare")),
          ).toHaveLength(1);
          expect(transport.getJob()!.input.input).toEqual({
            kind: "committed",
            baseRef: "b".repeat(40),
            headRef: "a".repeat(40),
          });
          expect(transport.getJob()!.input.requirements[0]?.text).toContain("Return an array.");
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("a_disconnected_or_different_selected_environment_cannot_fall_back_to_primary", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      for (const selected of [null, prepared("environment-a")]) {
        const client = new ReviewClient(environmentId, {
          prepared: () => selected,
          run: transport.run,
        });
        await expect(client.list()).rejects.toThrow("Reconnect the selected environment");
      }
      expect(transport.calls).toHaveLength(0);
    });
  }).pipe(Effect.scoped),
);

it.live(
  "changing_the_review_route_replaces_selection_and_clears_old_findings_before_new_reads_complete",
  () =>
    Effect.gen(function* () {
      const transport = yield* fixture({ holdNextFindings: true });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        const root = createRoot(container);
        try {
          await transport.client.create(sampleInput, "route-selection");
          await act(async () =>
            root.render(
              <ReviewPage client={transport.client} reviewId={C.ReviewId.make("review-wire")} />,
            ),
          );
          await act(async () => {
            await transport.synchronize();
          });
          await waitForText(container, "first-finding");
          await act(async () =>
            root.render(
              <ReviewPage client={transport.client} reviewId={C.ReviewId.make("review-next")} />,
            ),
          );
          expect(container.textContent).toContain("Review review-next");
          expect(container.textContent).not.toContain("first-finding");
          await act(async () => {
            transport.releaseNext();
            await transport.synchronize();
          });
          await waitForText(container, "next-finding");
          expect(
            transport.calls.some((call) => call.url.pathname === "/api/reviews/review-next"),
          ).toBe(true);
        } finally {
          transport.releaseNext();
          await act(async () => root.unmount());
        }
      });
    }).pipe(Effect.scoped),
);

it.live(
  "selected_relay_requests_reuse_existing_authorization_and_renew_once_without_changing_create_body",
  () =>
    Effect.gen(function* () {
      const calls: {
        url: URL;
        authorization: string | null;
        proof: string | null;
        body: unknown;
      }[] = [];
      const authorizations: Parameters<
        RemoteEnvironmentAuthorization["Service"]["authorizeDpopHttp"]
      >[0][] = [];
      const proofs: ManagedRelay.ManagedRelayDpopProofInput[] = [];
      let renewed = false;
      const authorization = RemoteEnvironmentAuthorization.of({
        authorizeBearer: () => Effect.die("No bearer fallback is allowed."),
        authorizeDpop: () => Effect.die("A review HTTP request must not create a socket."),
        authorizeDpopHttp: (input) =>
          Effect.sync(() => {
            authorizations.push(input);
            if (input.rejectedAccessToken) renewed = true;
            return {
              environmentId,
              label: "Selected relay",
              httpBaseUrl: renewed
                ? "https://renewed-environment-b.example.invalid"
                : "https://environment-b.example.invalid",
              httpAuthorization: {
                _tag: "Dpop" as const,
                accessToken: renewed ? "renewed-token" : "current-token",
                expiresAtEpochMs: 3600000,
              },
            };
          }),
      });
      const signer = ManagedRelay.ManagedRelayDpopSigner.of({
        thumbprint: Effect.succeed("synthetic-thumbprint"),
        createProof: (input) =>
          Effect.sync(() => {
            proofs.push(input);
            return `synthetic-proof-${proofs.length}`;
          }),
      });
      const context = yield* Layer.build(
        Layer.mergeAll(
          Layer.succeed(RemoteEnvironmentAuthorization, authorization),
          Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, signer),
          remoteHttpClientLayer(async (input, init) => {
            const request = new Request(input, init);
            const url = new URL(request.url);
            const body: unknown = request.method === "POST" ? await request.json() : null;
            calls.push({
              url,
              authorization: request.headers.get("authorization"),
              proof: request.headers.get("dpop"),
              body,
            });
            if (calls.length === 1)
              return Response.json(
                {
                  _tag: "EnvironmentAuthInvalidError",
                  code: "auth_invalid",
                  reason: "invalid_credential",
                  traceId: "synthetic-rejection",
                },
                { status: 401 },
              );
            if (url.pathname.endsWith("/events")) return Response.json([]);
            if (url.pathname.endsWith("/settings/status"))
              return Response.json({
                connections: [],
                execution: [],
                profiles: [],
                repositories: [],
                sources: [],
                storage: {
                  status: "limited",
                  code: "SOURCE_NOT_ACTIVATED",
                  message: "Activate storage.",
                },
              });
            return Response.json(sampleJob);
          }),
        ),
      );
      const run = yield* promiseRunner(context);
      const relay: PreparedConnection = {
        ...prepared(environmentId),
        httpAuthorization: {
          _tag: "Dpop",
          accessToken: "stale-captured-token",
          expiresAtEpochMs: 1,
        },
        target: new RelayConnectionTarget({ environmentId, label: "Selected relay" }),
      };
      const client = new ReviewClient(environmentId, { prepared: () => relay, run });
      yield* Effect.promise(async () => {
        expect(await client.create(sampleInput, "original-create-key")).toEqual(sampleJob);
        await client.inspect(sampleJob.id);
        await client.replay(sampleJob.id, 7);
        await client.settings();
      });
      expect(authorizations[0]).toEqual({ expectedEnvironmentId: environmentId });
      expect(authorizations[1]).toEqual({
        expectedEnvironmentId: environmentId,
        rejectedAccessToken: "current-token",
      });
      expect(authorizations.every((input) => input.expectedEnvironmentId === environmentId)).toBe(
        true,
      );
      expect(calls.map((call) => call.authorization)).toEqual([
        "DPoP current-token",
        "DPoP renewed-token",
        "DPoP renewed-token",
        "DPoP renewed-token",
        "DPoP renewed-token",
      ]);
      expect(calls[0]?.body).toEqual(calls[1]?.body);
      expect(calls[0]?.body).toEqual({ input: sampleInput, idempotencyKey: "original-create-key" });
      expect(
        calls
          .slice(1)
          .every((call) => call.url.origin === "https://renewed-environment-b.example.invalid"),
      ).toBe(true);
      expect(calls[3]?.url.searchParams.get("afterSequence")).toBe("7");
      expect(proofs[1]).toEqual({
        method: "POST",
        url: "https://renewed-environment-b.example.invalid/api/reviews",
        accessToken: "renewed-token",
      });
      expect(calls.map((call) => call.proof)).toEqual([
        "synthetic-proof-1",
        "synthetic-proof-2",
        "synthetic-proof-3",
        "synthetic-proof-4",
        "synthetic-proof-5",
      ]);
    }).pipe(Effect.scoped),
);

it.live("manual_expectations_keep_literal_text_and_digest_without_registered_preparation", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      const root = createRoot(container);
      const manual = "Retain literal <script> text and whitespace.\n";
      document.body.append(container);
      const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
      Object.defineProperty(globalThis, "crypto", {
        configurable: true,
        value: NodeCrypto.webcrypto,
      });
      try {
        await act(async () => root.render(<ReviewPage client={transport.client} />));
        const form = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        fill(form, "repositoryId", "registered-repo");
        fill(form, "profileId", "saved-profile");
        fill(form, "baseRef", "main");
        fill(form, "headRef", "feature");
        fill(form, "manual", manual);
        await act(async () =>
          form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
        );
        await waitForText(container, "saved-profile version 1");
        expect(transport.getJob()?.input.requirements).toEqual([
          {
            id: "submitted-expectation",
            source: "manual",
            revision: "submitted",
            text: manual,
            digest: NodeCrypto.createHash("sha256").update(manual, "utf8").digest("hex"),
          },
        ]);
        expect(transport.calls.some((call) => call.url.pathname.endsWith("/prepare"))).toBe(false);
        expect(container.querySelector("script")).toBeNull();
      } finally {
        await act(async () => root.unmount());
        container.remove();
        if (originalCrypto) Object.defineProperty(globalThis, "crypto", originalCrypto);
        else Reflect.deleteProperty(globalThis, "crypto");
      }
    });
  }).pipe(Effect.scoped),
);

it("explicit_invalid_route_environment_is_rejected_before_primary_selection", async () => {
  const [{ Route: listRoute }, { Route: detailRoute }] = await Promise.all([
    import("../routes/reviews"),
    import("../routes/reviews.$reviewId"),
  ]);
  for (const route of [listRoute, detailRoute]) {
    const validate = route.options.validateSearch;
    if (typeof validate !== "function")
      throw new Error("Expected the actual route search validator.");
    expect(() => validate({ environmentId: "" })).toThrow();
    expect(() => validate({ environmentId: 123 })).toThrow();
    expect(validate({})).toEqual({});
    expect(validate({ environmentId })).toEqual({ environmentId });
  }
});

it("untrusted_markdown_is_sanitized", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ReviewMarkdown>
          {
            '<script>throw new Error("unsafe")</script>\n\n<img src=x onerror="alert(1)">\n\n[unsafe](javascript:alert(1))\n\n**Recorded interpretation**'
          }
        </ReviewMarkdown>,
      ),
    );
    expect(container.querySelector("script,img,iframe")).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(container.textContent).toContain("Recorded interpretation");
  } finally {
    await act(async () => root.unmount());
  }
});
