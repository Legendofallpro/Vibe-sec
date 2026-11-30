// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { it } from "@effect/vitest";
import * as NodeCrypto from "node:crypto";
import { beforeEach, expect, vi } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import {
  BearerConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { remoteHttpClientLayer } from "@t3tools/client-runtime/rpc";
import { RemoteEnvironmentAuthorization } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { Effect, Layer, Schema } from "effect";
import { ReviewClient } from "./ReviewClient";
import { makeReviewTestRunner as promiseRunner } from "./ReviewTestRunner";
import { ReviewPage, ReviewMarkdown } from "./ReviewPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/reviews");
});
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
const decodeReviewJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeSavedProfile = Schema.decodeUnknownSync(C.SavedReviewProfile);
const defaultSavedProfile = decodeSavedProfile(sampleJob.profile);
const decodeDeepSecurity = Schema.decodeUnknownSync(C.DeepSecurityJobView);
const decodeReviewFinding = Schema.decodeUnknownSync(C.ReviewFinding);
const decodeCreate = Schema.decodeUnknownSync(
  Schema.Struct({ input: C.CreateReviewInput, idempotencyKey: Schema.String }),
);
const decodeCancel = Schema.decodeUnknownSync(Schema.Struct({ reason: Schema.String }));
const event = (sequence: number, type: string) => ({
  reviewId: C.ReviewId.make("review-wire"),
  sequence,
  type,
  payload: {},
  at: "2026-10-14T00:00:00Z",
});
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
    rejectCreateOnce?: boolean;
    holdNextFindings?: boolean;
    holdAction?: "evidence" | "export" | "cancel" | "create" | "profile" | "inspect";
    replayBurst?: number;
    selectedEnvironmentId?: C.EnvironmentId;
    initialJob?: boolean | C.ReviewJob;
    /** Keep the selected job state when the synthetic event stream replays. */
    holdJobState?: boolean;
    providerAttempts?: ReadonlyArray<C.JsonObject>;
    findings?: ReadonlyArray<C.ReviewFinding>;
    reportFindings?: ReadonlyArray<C.JsonObject>;
    reportMissingWork?: ReadonlyArray<string>;
    savedProfile?: C.SavedReviewProfile;
    preparation?: C.SecretPreparationSummaryV1;
    securityMethod?: "current" | "adapted";
    coverage?: C.SecurityCoverageView;
    deepSecurity?: C.DeepSecurityJobView | "error";
  } = {},
) {
  const calls: { url: URL; method: string; authorization: string | null; body: unknown }[] = [];
  let job: C.ReviewJob | null =
    options.initialJob === undefined || options.initialJob === false
      ? null
      : options.initialJob === true
        ? sampleJob
        : options.initialJob;
  let releaseAction: (response: Response) => void;
  const actionResponse = new Promise<Response>((resolve) => {
    releaseAction = resolve;
  });
  let markActionStarted: () => void;
  const actionStarted = new Promise<void>((resolve) => {
    markActionStarted = resolve;
  });
  let replayCount = 0;
  let heldInspection = false;
  let creates = 0;
  let releaseNextFindings: () => void;
  const nextFindings = new Promise<void>((resolve) => {
    releaseNextFindings = resolve;
  });
  const context = yield* Layer.build(
    remoteHttpClientLayer(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const bodyText = request.method === "POST" ? await request.text() : "";
      const body: unknown = bodyText ? JSON.parse(bodyText) : null;
      calls.push({
        url,
        method: request.method,
        authorization: request.headers.get("authorization"),
        body,
      });
      if (
        options.holdAction === "inspect" &&
        !heldInspection &&
        url.pathname === `/api/v1/reviews/${sampleJob.id}`
      ) {
        heldInspection = true;
        markActionStarted();
        return actionResponse;
      }
      if (
        (options.holdAction === "profile" && url.pathname.endsWith("/settings/status")) ||
        (options.holdAction === "evidence" && url.pathname.includes("/evidence/")) ||
        (options.holdAction === "export" && url.searchParams.get("format") === "markdown") ||
        (options.holdAction === "cancel" && url.pathname.endsWith("/cancel")) ||
        (options.holdAction === "create" &&
          url.pathname === "/api/v1/reviews" &&
          request.method === "POST")
      ) {
        markActionStarted();
        return actionResponse;
      }
      let response: unknown;
      if (url.pathname.endsWith("/settings/status"))
        response = {
          ...preparationMetadata,
          connections: [],
          repositories: [],
          sources: [],
          execution: [],
          storage: { status: "limited", code: "UNAVAILABLE", message: "Source only" },
          profiles: [
            {
              profile: options.savedProfile ?? defaultSavedProfile,
              executionId: "execution",
              retired: false,
            },
          ],
        };
      else if (url.pathname.endsWith("/secret-preparation"))
        response = options.preparation ?? {
          schemaVersion: 1,
          reviewId: sampleJob.id,
          state: "legacy-unprepared",
          mode: null,
          executionId: null,
          policyDigest: null,
          observationIds: [],
          preparedUnits: 0,
          withheldUnits: 0,
          limitations: ["legacy-unprepared"],
        };
      else if (url.pathname === "/api/v1/reviews/requirements/prepare")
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
      else if (url.pathname === "/api/v1/reviews" && request.method === "POST") {
        creates++;
        if (options.rejectCreateOnce && creates === 1)
          throw new Error("Synthetic disconnected transport");
        const create = decodeCreate(body);
        job = { ...sampleJob, input: create.input };
        response = job;
      } else if (url.pathname === "/api/v1/reviews")
        response = { jobs: job ? [job] : [], nextCursor: null };
      else if (url.pathname.endsWith("/events")) {
        replayCount++;
        response =
          replayCount === 1
            ? [event(1, "review.accepted")]
            : [
                event(1, "review.accepted"),
                event(2, "task.completed"),
                event(2, "task.completed"),
                event(3, "review.completed"),
              ];
        if (replayCount > 1 && job && !options.holdJobState) job = { ...job, state: "completed" };
        if (options.holdNextFindings || options.holdAction) response = [];
        if (options.replayBurst) {
          response = Array.from({ length: options.replayBurst }, (_, index) =>
            event(index + 1, "task.completed"),
          );
          if (job && !options.holdJobState) job = { ...job, state: "completed" };
        }
        const records = response as C.ReviewEvent[];
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              if (records.length)
                controller.enqueue(
                  new TextEncoder().encode(
                    records
                      .map(
                        (record) =>
                          `id: ${record.sequence}\nevent: review\ndata: ${JSON.stringify(record)}\n\n`,
                      )
                      .join(""),
                  ),
                );
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      } else if (url.pathname.endsWith("/coverage")) {
        response = options.coverage ?? {
          schemaVersion: 1,
          reviewId: C.ReviewId.make(url.pathname.split("/")[4]!),
          method: "adapted",
          methodStatement: C.adaptedSecurityMethodStatement,
          investigatedStatement: C.investigatedSecurityCoverageStatement,
          unexaminedAttackClasses: ["resource_exhaustion"],
          closedReason: "complete",
          units: [],
        };
      } else if (url.pathname.endsWith("/deep-security")) {
        if (options.deepSecurity === "error") throw new Error("Synthetic deep security failure");
        response = options.deepSecurity ?? {
          reviewId: C.ReviewId.make(url.pathname.split("/")[4]!),
          availability: "disabled",
          attempts: [],
          handoffs: [],
        };
      } else if (url.pathname.endsWith("/plain-baseline")) {
        response =
          request.method === "POST"
            ? {
                reviewId: C.ReviewId.make(url.pathname.split("/")[4]!),
                state: "running",
                model: "owner-model",
                baseRef: "main",
                headRef: "feature",
                startedAt: "2026-10-14T00:00:00Z",
                finishedAt: null,
                durationMs: null,
                exitCode: null,
                timedOut: false,
                truncated: false,
                output: null,
                failure: null,
              }
            : null;
      } else if (url.pathname.endsWith("/findings")) {
        if (options.holdNextFindings && url.pathname.includes("/review-next/")) await nextFindings;
        response =
          options.findings ??
          (options.holdNextFindings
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
            : []);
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
                  reviewId: url.pathname.split("/")[4],
                  state: url.pathname.includes("/review-next/") ? "completed" : job?.state,
                  selectionMarker: url.pathname.includes("/review-next/")
                    ? "REPLACEMENT_RECORDED_REPORT"
                    : "ORIGINAL_RECORDED_REPORT",
                  actualRoutes: [{ actualModel: "actual-recorded-model" }],
                  ...(options.providerAttempts
                    ? { providerAttempts: options.providerAttempts }
                    : {}),
                  findings: options.reportFindings ?? [],
                  missingWork: options.reportMissingWork
                    ? url.pathname.includes("/review-next/")
                      ? []
                      : options.reportMissingWork
                    : ["Checks unavailable"],
                  zeroFindingsNotice: "No findings do not certify safety",
                })
              : "# Recorded report\nNo findings do not certify safety.\n<script>window.exposed = true</script>\n[unsafe](javascript:alert(1))\n<img src=x onerror=alert(1)>",
        };
      } else {
        const id = C.ReviewId.make(url.pathname.split("/").at(-1)!);
        const selected = job
          ? options.holdAction && id === "review-next"
            ? {
                ...job,
                id,
                state: "completed",
                input: {
                  ...job.input,
                  repositoryId: "replacement-repository",
                  profileId: C.ProfileId.make("replacement-profile"),
                },
                profile: { ...job.profile, id: C.ProfileId.make("replacement-profile") },
              }
            : { ...job, id }
          : null;
        response =
          selected && options.securityMethod === "adapted"
            ? { ...selected, profile: { ...selected.profile, securityMethod: "adapted" } }
            : selected;
      }
      return Response.json(response);
    }),
  );
  const run = yield* promiseRunner(context);
  const selectedEnvironment = options.selectedEnvironmentId ?? environmentId;
  const client = new ReviewClient(selectedEnvironment, {
    prepared: () => prepared(selectedEnvironment),
    run,
  });
  return {
    client,
    calls,
    getJob: () => job,
    run,
    releaseNext: () => releaseNextFindings(),
    synchronize: () => run.settle(),
    actionStarted,
    releaseAction: (response: Response) => releaseAction(response),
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
          await waitForText(container, "Frozen profile");
          const wire = transport.getJob()!;
          expect(wire.input).toEqual(sampleInput);
          expect(container.textContent).toContain(wire.id);
          // @effect-diagnostics-next-line preferSchemaOverJson:off - asserts the rendered JSON text verbatim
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

it.live("compare_view_starts_the_plain_baseline_with_a_post_for_a_committed_review", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({ initialJob: true, holdJobState: true });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<ReviewPage client={transport.client} reviewId={sampleJob.id} />),
        );
        await waitForText(container, "Compare with plain AI review");
        await act(async () => button(container, "Compare with plain AI review").click());
        await waitForText(container, "Run plain review");
        const comparison = container.querySelector('[aria-label="Compare with plain AI review"]')!;
        const stateLine = container.querySelector('[aria-live="polite"]')!;
        expect(
          stateLine.compareDocumentPosition(comparison) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        const preparation = Array.from(container.querySelectorAll("summary")).find((element) =>
          element.textContent?.includes("Recorded review progress"),
        )!;
        expect(
          comparison.compareDocumentPosition(preparation) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        await act(async () => button(container, "Run plain review").click());
        await waitForText(container, "The plain review is running");
        const request = transport.calls.find(
          (call) =>
            call.method === "POST" &&
            call.url.pathname === `/api/v1/reviews/${sampleJob.id}/plain-baseline`,
        );
        expect(request).toBeDefined();
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("event_replay_coalesces_snapshot_reads_and_still_renders_the_latest_state", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({ initialJob: true, holdAction: "inspect", replayBurst: 100 });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<ReviewPage client={transport.client} reviewId={sampleJob.id} />),
        );
        await transport.actionStarted;
        await waitForText(container, "100. task.completed");
        const reads = () =>
          transport.calls.filter(
            (call) =>
              call.method === "GET" && call.url.pathname === `/api/v1/reviews/${sampleJob.id}`,
          );
        expect(reads()).toHaveLength(1);
        await act(async () => {
          transport.releaseAction(Response.json({ ...sampleJob, state: "running" }));
          await transport.synchronize();
        });
        await waitForText(container, "State: completed");
        expect(reads()).toHaveLength(2);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }),
);

it.live("effect_remount_does_not_reuse_a_stale_snapshot_read", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({ initialJob: true, holdAction: "inspect", replayBurst: 100 });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(
            <StrictMode>
              <ReviewPage client={transport.client} reviewId={sampleJob.id} />
            </StrictMode>,
          ),
        );
        await transport.actionStarted;
        await waitForText(container, "State: completed");
        await act(async () => {
          transport.releaseAction(Response.json({ ...sampleJob, state: "failed" }));
          await transport.synchronize();
        });
        expect(container.textContent).toContain("State: completed");
        expect(container.textContent).not.toContain("State: failed");
        expect(
          transport.calls.filter(
            (call) =>
              call.method === "GET" && call.url.pathname === `/api/v1/reviews/${sampleJob.id}`,
          ).length,
        ).toBeLessThanOrEqual(3);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }),
);

it.live("shows_the_derived_partial_reason_beside_the_review_state", () =>
  Effect.gen(function* () {
    const partialJob = decodeReviewJob({
      ...sampleJob,
      state: "partial",
      partialReason: {
        kind: "coverage_gaps_only",
        codes: ["DIAGNOSTIC_PARTIAL", "UNREVIEWED_SCOPE"],
      },
    });
    const transport = yield* fixture({ initialJob: partialJob, holdJobState: true });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<ReviewPage client={transport.client} reviewId={sampleJob.id} />),
        );
        await waitForText(container, "State: partial");
        await waitForText(
          container,
          "Partial: all review steps finished; coverage gaps disclosed below.",
        );
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }),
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

it.live("deep_security_state_is_shown_separately_and_disabled_is_plain", () =>
  Effect.gen(function* () {
    const recorded = yield* fixture({
      initialJob: true,
      deepSecurity: decodeDeepSecurity({
        reviewId: "review-wire",
        availability: "ready",
        attempts: [
          {
            attemptId: "attempt-1",
            phase: "quarantined",
            state: "unresolved cleanup",
            capacityReleased: false,
            startedAt: 1,
          },
        ],
        handoffs: [],
      }),
    });
    const disabled = yield* fixture({ initialJob: true });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(
            <ReviewPage client={recorded.client} reviewId={C.ReviewId.make("review-wire")} />,
          ),
        );
        await waitForText(container, "unresolved cleanup");
        expect(container.textContent).toContain("review remains partial");
        expect(recorded.calls.some((call) => call.url.pathname.endsWith("/deep-security"))).toBe(
          true,
        );
        await act(async () =>
          root.render(
            <ReviewPage client={disabled.client} reviewId={C.ReviewId.make("review-wire")} />,
          ),
        );
        await waitForText(container, "Deep security testing is off");
        expect(container.textContent).toContain("no controls are shown");
        expect(container.querySelector('[aria-label="Deep security"] button')).toBeNull();
      } finally {
        await act(async () => root.unmount());
      }
    });
  }).pipe(Effect.scoped),
);

it.live("coverage_view_is_mounted_only_for_adapted_reviews", () =>
  Effect.gen(function* () {
    const adapted = yield* fixture({ initialJob: true, securityMethod: "adapted" });
    const current = yield* fixture({ initialJob: true });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(
            <ReviewPage client={adapted.client} reviewId={C.ReviewId.make("review-wire")} />,
          ),
        );
        await waitForText(container, "Security coverage");
        expect(container.textContent).toContain(
          "No security coverage units recorded; coverage was not established.",
        );
        expect(container.textContent).not.toContain("Coverage closed: complete");
        expect(container.textContent).toContain("does not mean the code is secure");
        expect(container.textContent).toContain(C.AdaptedSecurityMethodRevision);
        expect(adapted.calls.some((call) => call.url.pathname.endsWith("/coverage"))).toBe(true);
        await act(async () =>
          root.render(
            <ReviewPage client={current.client} reviewId={C.ReviewId.make("review-wire")} />,
          ),
        );
        await waitForText(container, "saved-profile version 1");
        expect(container.textContent).not.toContain("Security coverage");
        expect(current.calls.some((call) => call.url.pathname.endsWith("/coverage"))).toBe(false);
      } finally {
        await act(async () => root.unmount());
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
            (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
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
            transport.calls.some((call) => call.url.pathname === "/api/v1/reviews/review-next"),
          ).toBe(true);
        } finally {
          transport.releaseNext();
          await act(async () => root.unmount());
        }
      });
    }).pipe(Effect.scoped),
);

it.live.each([
  { operation: "evidence", outcome: "success", destination: "review" },
  { operation: "evidence", outcome: "error", destination: "review" },
  { operation: "export", outcome: "success", destination: "review" },
  { operation: "export", outcome: "error", destination: "review" },
  { operation: "cancel", outcome: "success", destination: "review" },
  { operation: "cancel", outcome: "error", destination: "review" },
  { operation: "create", outcome: "success", destination: "review" },
  { operation: "create", outcome: "error", destination: "review" },
  { operation: "evidence", outcome: "success", destination: "environment" },
  { operation: "evidence", outcome: "error", destination: "environment" },
] as const)(
  "stale $operation $outcome after $destination change cannot replace a terminal selection",
  ({ operation, outcome, destination }) =>
    Effect.gen(function* () {
      const transport = yield* fixture({ holdAction: operation, initialJob: true });
      yield* Effect.promise(async () => {
        const replacementReads: Promise<unknown>[] = [];
        const replacementClient =
          destination === "environment"
            ? new ReviewClient(C.EnvironmentId.make("environment-c"), {
                prepared: () => prepared("environment-c"),
                run: transport.run,
              })
            : transport.client;
        const originalInspect = replacementClient.inspect.bind(replacementClient);
        const originalFindings = replacementClient.findings.bind(replacementClient);
        const originalExport = replacementClient.export.bind(replacementClient);
        let markSettled: () => void;
        const settled = new Promise<void>((resolve) => {
          markSettled = resolve;
        });
        const restores = [
          vi.spyOn(replacementClient, "inspect").mockImplementation((id) => {
            const result = originalInspect(id);
            if (id === "review-next") replacementReads.push(result);
            return result;
          }),
          vi.spyOn(replacementClient, "findings").mockImplementation((id) => {
            const result = originalFindings(id);
            if (id === "review-next") replacementReads.push(result);
            return result;
          }),
          vi.spyOn(replacementClient, "export").mockImplementation((id, format) => {
            const result = originalExport(id, format);
            if (id === "review-next") replacementReads.push(result);
            return operation === "export" && format === "markdown"
              ? result.finally(() => markSettled())
              : result;
          }),
        ].map((spy) => () => spy.mockRestore());
        if (operation === "evidence") {
          const original = transport.client.evidence.bind(transport.client);
          const spy = vi
            .spyOn(transport.client, "evidence")
            .mockImplementation((id, artifact) =>
              original(id, artifact).finally(() => markSettled()),
            );
          restores.push(() => spy.mockRestore());
        }
        if (operation === "cancel") {
          const original = transport.client.cancel.bind(transport.client);
          const spy = vi
            .spyOn(transport.client, "cancel")
            .mockImplementation((id, reason) => original(id, reason).finally(() => markSettled()));
          restores.push(() => spy.mockRestore());
        }
        if (operation === "create") {
          const original = transport.client.create.bind(transport.client);
          const spy = vi
            .spyOn(transport.client, "create")
            .mockImplementation((input, key) => original(input, key).finally(() => markSettled()));
          restores.push(() => spy.mockRestore());
        }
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
          value: () => "blob:stale-export",
        });
        Object.defineProperty(URL, "revokeObjectURL", {
          configurable: true,
          value: () => undefined,
        });
        try {
          await act(async () =>
            root.render(<ReviewPage client={transport.client} reviewId={sampleJob.id} />),
          );
          await act(async () => transport.synchronize());
          await waitForText(container, "saved-profile version 1");
          if (operation === "export")
            await act(async () => {
              button(container, "Export Markdown").click();
              await transport.actionStarted;
            });
          else if (operation === "create") {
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
              await transport.actionStarted;
            });
          } else {
            const form = container.querySelector<HTMLFormElement>(
              operation === "evidence"
                ? 'form[aria-label="Read evidence"]'
                : 'form[aria-label="Cancel review"]',
            )!;
            fill(
              form,
              operation === "evidence" ? "artifactId" : "reason",
              operation === "evidence" ? "recorded-source" : "Cancel original selection.",
            );
            await act(async () => {
              form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
              await transport.actionStarted;
            });
          }
          await act(async () =>
            root.render(
              <ReviewPage client={replacementClient} reviewId={C.ReviewId.make("review-next")} />,
            ),
          );
          expect(replacementReads).toHaveLength(3);
          await act(async () => {
            await Promise.all(replacementReads);
          });
          await waitForText(container, "replacement-profile version 1");
          expect(container.textContent).toContain("State: completed");
          const response =
            outcome === "error"
              ? Response.json(
                  {
                    _tag: "ReviewHttpError",
                    code: "OLD_FAILURE",
                    message: "Old request failed.",
                    retry: "none",
                  },
                  { status: 400 },
                )
              : Response.json(
                  operation === "evidence"
                    ? {
                        id: "old-artifact",
                        reviewId: sampleJob.id,
                        snapshotId: sampleJob.snapshotId,
                        kind: "source",
                        content: { text: "OLD_SELECTION_EVIDENCE" },
                        digest: "old-digest",
                      }
                    : operation === "export"
                      ? {
                          format: "markdown",
                          mediaType: "text/markdown",
                          filename: "old.md",
                          content: "OLD_SELECTION_REPORT",
                        }
                      : operation === "cancel"
                        ? {
                            ...sampleJob,
                            state: "cancelled",
                            cancellationReason: "Original cancellation.",
                          }
                        : sampleJob,
                );
          await act(async () => {
            transport.releaseAction(response);
            await settled;
          });
          expect(container.textContent).toContain("Review review-next");
          expect(container.textContent).toContain("replacement-profile version 1");
          expect(container.textContent).toContain("State: completed");
          expect(container.querySelector('[aria-label="Recorded report"]')?.textContent).toContain(
            "REPLACEMENT_RECORDED_REPORT",
          );
          expect(container.querySelector('[aria-label="Authorized evidence"]')).toBeNull();
          expect(container.textContent).not.toContain("OLD_SELECTION_");
          expect(container.querySelector('[role="alert"]')).toBeNull();
          expect(download).not.toHaveBeenCalled();
          if (destination === "environment")
            expect(
              transport.calls.some(
                (call) =>
                  call.url.origin === "https://environment-c.example.invalid" &&
                  call.authorization === "Bearer environment-c-synthetic-token",
              ),
            ).toBe(true);
          if (operation === "create") {
            const creates = transport.calls.filter(
              (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
            );
            expect(creates).toHaveLength(1);
            expect(creates[0]!.body).toMatchObject({
              input: {
                input: { baseRef: "b".repeat(40), headRef: "a".repeat(40) },
                requirements: [{ source: "normative" }],
              },
            });
            expect(
              container.querySelector<HTMLFieldSetElement>(
                'form[aria-label="Create review"] fieldset',
              )!.disabled,
            ).toBe(outcome === "error");
            expect(
              button(container, outcome === "error" ? "Retry original Create" : "Create review")
                .disabled,
            ).toBe(false);
          }
        } finally {
          transport.releaseAction(Response.json({}));
          await act(async () => root.unmount());
          container.remove();
          for (const restore of restores) restore();
          download.mockRestore();
          if (originalCreateUrl) Object.defineProperty(URL, "createObjectURL", originalCreateUrl);
          else Reflect.deleteProperty(URL, "createObjectURL");
          if (originalRevokeUrl) Object.defineProperty(URL, "revokeObjectURL", originalRevokeUrl);
          else Reflect.deleteProperty(URL, "revokeObjectURL");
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
            if (url.pathname.endsWith("/events/replay")) return Response.json([]);
            if (url.pathname.endsWith("/settings/status"))
              return Response.json({
                ...preparationMetadata,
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
        url: "https://renewed-environment-b.example.invalid/api/v1/reviews",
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
      document.body.append(container);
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
        await waitForText(container, "Frozen profile");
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

it.live(
  "known_public_review_errors_preserve_actionable_fields_and_unknown_failures_stay_generic",
  () =>
    Effect.gen(function* () {
      let requests = 0;
      const context = yield* Layer.build(
        remoteHttpClientLayer(async () => {
          if (++requests > 1) throw new Error("Bearer unsafe-transport-secret /private/root");
          return Response.json(
            {
              _tag: "ReviewHttpError",
              code: "LIMITS_EXCEEDED",
              message: "Requested limits exceed the saved profile. Lower limits and retry.",
              retry: "safe",
              locator: { kind: "field", field: "limits" },
            },
            { status: 400 },
          );
        }),
      );
      const run = yield* promiseRunner(context);
      const client = new ReviewClient(environmentId, {
        prepared: () => prepared(environmentId),
        run,
      });
      yield* Effect.promise(async () => {
        await expect(client.create(sampleInput, "known-error")).rejects.toMatchObject({
          code: "LIMITS_EXCEEDED",
          retry: "safe",
          locator: { kind: "field", field: "limits" },
          message: expect.stringContaining("Lower limits and retry"),
        });
        const error = await client
          .create(sampleInput, "unknown-error")
          .catch((cause: Error) => cause);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).not.toContain("unsafe-transport-secret");
        expect((error as Error).message).not.toContain("/private/root");
      });
    }).pipe(Effect.scoped),
);

it.live("sse_subscription_delivers_continued_frames_once_and_aborts_the_open_body", () =>
  Effect.gen(function* () {
    const calls: URL[] = [];
    const milestone = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((complete) => {
        resolve = complete;
      });
      return { promise, resolve: () => resolve() };
    };
    const first = milestone();
    const second = milestone();
    const cancelled = milestone();
    let body: ReadableStreamDefaultController<Uint8Array> | undefined;
    const encode = (record: C.ReviewEvent) =>
      new TextEncoder().encode(
        `id: ${record.sequence}\nevent: review\ndata: ${JSON.stringify(record)}\n\n`,
      );
    const context = yield* Layer.build(
      remoteHttpClientLayer(async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        calls.push(url);
        if (url.pathname.endsWith("/replay")) return Response.json([event(1, "review.accepted")]);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              body = controller;
              controller.enqueue(encode(event(1, "review.accepted")));
            },
            cancel() {
              cancelled.resolve();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }),
    );
    const run = yield* promiseRunner(context);
    const client = new ReviewClient(environmentId, {
      prepared: () => prepared(environmentId),
      run,
    });
    yield* Effect.promise(async () => {
      const seen: number[] = [];
      const errors: Error[] = [];
      const stop = client.subscribe(
        sampleJob.id,
        0,
        (records) => {
          seen.push(...records.map((record) => record.sequence));
          if (seen.includes(1)) first.resolve();
          if (seen.includes(2)) second.resolve();
        },
        (error) => errors.push(error),
      );
      try {
        await first.promise;
        expect(calls[0]!.pathname).toBe(`/api/v1/reviews/${sampleJob.id}/events`);
        body!.enqueue(encode(event(1, "review.accepted")));
        body!.enqueue(encode(event(2, "task.completed")));
        await second.promise;
        expect(seen).toEqual([1, 2]);
        expect(errors).toEqual([]);
        expect(calls).toHaveLength(1);
        stop();
        await cancelled.promise;
        await run.settle();
      } finally {
        stop();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("stopping_before_prepared_connection_resolves_prevents_sse_dispatch", () =>
  Effect.gen(function* () {
    let preparedReady!: () => void;
    const started = new Promise<void>((resolve) => {
      preparedReady = resolve;
    });
    let release!: (value: PreparedConnection) => void;
    const selection = new Promise<PreparedConnection>((resolve) => {
      release = resolve;
    });
    const calls: URL[] = [];
    const context = yield* Layer.build(
      remoteHttpClientLayer(async (input, init) => {
        calls.push(new URL(new Request(input, init).url));
        return Response.json({ jobs: [], nextCursor: null });
      }),
    );
    const run = yield* promiseRunner(context);
    const client = new ReviewClient(environmentId, {
      prepared: () => {
        preparedReady();
        return selection;
      },
      run,
    });
    yield* Effect.promise(async () => {
      const errors: Error[] = [];
      const stop = client.subscribe(
        sampleJob.id,
        0,
        () => {
          throw new Error("Cancelled subscription delivered data");
        },
        (error) => errors.push(error),
      );
      try {
        await started;
        stop();
        release(prepared(environmentId));
        // This later finite request crosses the same resolved selection and runner milestone.
        expect(await client.list()).toEqual({ jobs: [], nextCursor: null });
        expect(calls.map((url) => url.pathname)).toEqual(["/api/v1/reviews"]);
        expect(errors).toEqual([]);
      } finally {
        stop();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("sse_uses_selected_relay_proofs_and_renews_once_before_consuming_the_stream", () =>
  Effect.gen(function* () {
    const proofs: ManagedRelay.ManagedRelayDpopProofInput[] = [];
    const authorizations: Parameters<
      RemoteEnvironmentAuthorization["Service"]["authorizeDpopHttp"]
    >[0][] = [];
    const calls: Request[] = [];
    let arrived!: () => void;
    const delivered = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    let cancelled!: () => void;
    const closed = new Promise<void>((resolve) => {
      cancelled = resolve;
    });
    let renewed = false;
    const authorization = RemoteEnvironmentAuthorization.of({
      authorizeBearer: () => Effect.die("No bearer fallback"),
      authorizeDpop: () => Effect.die("No socket replacement"),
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
    const context = yield* Layer.build(
      Layer.mergeAll(
        Layer.succeed(RemoteEnvironmentAuthorization, authorization),
        Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, {
          thumbprint: Effect.succeed("fixture"),
          createProof: (input) =>
            Effect.sync(() => {
              proofs.push(input);
              return `proof-${proofs.length}`;
            }),
        }),
        remoteHttpClientLayer(async (input, init) => {
          const request = new Request(input, init);
          calls.push(request);
          if (calls.length === 1)
            return Response.json(
              {
                _tag: "EnvironmentAuthInvalidError",
                code: "auth_invalid",
                reason: "invalid_credential",
                traceId: "sse-rejection",
              },
              { status: 401 },
            );
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    `id: 8\nevent: review\ndata: ${JSON.stringify(event(8, "task.completed"))}\n\n`,
                  ),
                );
              },
              cancel() {
                cancelled();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }),
      ),
    );
    const run = yield* promiseRunner(context);
    const relay: PreparedConnection = {
      ...prepared(environmentId),
      httpAuthorization: { _tag: "Dpop", accessToken: "captured-stale", expiresAtEpochMs: 1 },
      target: new RelayConnectionTarget({ environmentId, label: "Selected relay" }),
    };
    const client = new ReviewClient(environmentId, { prepared: () => relay, run });
    yield* Effect.promise(async () => {
      const errors: Error[] = [];
      const records: number[] = [];
      const stop = client.subscribe(
        sampleJob.id,
        7,
        (events) => {
          records.push(...events.map((event) => event.sequence));
          arrived();
        },
        (error) => errors.push(error),
      );
      try {
        await delivered;
        expect(records).toEqual([8]);
        expect(errors).toEqual([]);
        expect(authorizations).toEqual([
          { expectedEnvironmentId: environmentId },
          { expectedEnvironmentId: environmentId, rejectedAccessToken: "current-token" },
        ]);
        expect(calls.map((request) => request.headers.get("authorization"))).toEqual([
          "DPoP current-token",
          "DPoP renewed-token",
        ]);
        expect(calls.map((request) => request.headers.get("dpop"))).toEqual(["proof-1", "proof-2"]);
        expect(
          calls.every(
            (request) =>
              new URL(request.url).searchParams.get("afterSequence") === "7" &&
              request.headers.get("last-event-id") === "7",
          ),
        ).toBe(true);
        expect(proofs).toEqual([
          {
            method: "GET",
            url: "https://environment-b.example.invalid/api/v1/reviews/review-wire/events",
            accessToken: "current-token",
          },
          {
            method: "GET",
            url: "https://renewed-environment-b.example.invalid/api/v1/reviews/review-wire/events",
            accessToken: "renewed-token",
          },
        ]);
        stop();
        await closed;
      } finally {
        stop();
      }
    });
  }).pipe(Effect.scoped),
);

it.live(
  "trusted native start displays exact saved primary and fallback limits before adding intent",
  () =>
    Effect.gen(function* () {
      const savedProfile = decodeSavedProfile({
        ...sampleJob.profile,
        version: 4,
        routes: {
          ...sampleJob.profile.routes,
          discovery: {
            ...route,
            fallback: {
              connectionId: "native-fallback",
              model: "claude-model",
              options: {},
              nativeContract: "native-trusted-host-v1",
            },
          },
        },
      });
      const transport = yield* fixture({ savedProfile, rejectCreateOnce: true });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () => root.render(<ReviewPage client={transport.client} />));
          const form = container.querySelector<HTMLFormElement>(
            'form[aria-label="Create review"]',
          )!;
          fill(form, "repositoryId", "registered-repo");
          fill(form, "profileId", savedProfile.id);
          fill(form, "profileVersion", "4");
          fill(form, "baseRef", "main");
          fill(form, "headRef", "feature");
          expect(button(container, "Load saved profile")).toBeDefined();
          await act(async () => button(container, "Load saved profile").click());
          expect(container.textContent).toContain("Trusted host v1");
          expect(container.textContent).toContain("native-fallback");
          expect(container.textContent).toContain(
            "Internal requests, cost and detached-process stop unknown",
          );
          expect(form.checkValidity()).toBe(true);
          await act(async () => button(container, "Create review").click());
          await waitForText(container, "could not complete the review request");
          fill(form, "profileVersion", "99");
          await act(async () => button(container, "Retry original Create").click());
          await waitForText(container, "Review review-wire");
          const requests = transport.calls.filter(
            (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
          );
          expect(requests).toHaveLength(2);
          expect(requests[1]?.body).toEqual(requests[0]?.body);
          const request = transport.calls.find(
            (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
          );
          expect(request?.body).toMatchObject({
            input: {
              profileId: savedProfile.id,
              profileVersion: 4,
              nativeContractIntent: "native-trusted-host-v1",
            },
          });
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("trusted native profile loading discards a stale environment response", () =>
  Effect.gen(function* () {
    const nativeProfile = decodeSavedProfile({
      ...sampleJob.profile,
      routes: {
        ...sampleJob.profile.routes,
        discovery: { ...route, nativeContract: "native-trusted-host-v1" },
      },
    });
    const first = yield* fixture({
      savedProfile: nativeProfile,
      holdAction: "profile",
      selectedEnvironmentId: C.EnvironmentId.make("environment-a"),
    });
    const second = yield* fixture({ savedProfile: sampleJob.profile });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => root.render(<ReviewPage client={first.client} />));
        let form = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        fill(form, "profileId", "saved-profile");
        await act(async () => button(container, "Load saved profile").click());
        await first.actionStarted;
        await act(async () => root.render(<ReviewPage client={second.client} />));
        await act(async () => {
          first.releaseAction(
            Response.json({
              connections: [],
              profiles: [{ profile: nativeProfile, executionId: "execution", retired: false }],
              repositories: [],
              sources: [],
              execution: [],
              storage: { status: "limited", code: "UNAVAILABLE", message: "Source only" },
            }),
          );
          await first.synchronize();
        });
        expect(container.querySelector('[aria-label="Selected saved profile"]')).toBeNull();
        expect(container.textContent).not.toContain("Trusted host v1");
        form = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        fill(form, "repositoryId", "registered-repo");
        fill(form, "baseRef", "main");
        fill(form, "headRef", "feature");
        await act(async () => button(container, "Create review").click());
        await waitForText(container, "Review review-wire");
        const create = second.calls.find(
          (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
        );
        expect(create?.body).toMatchObject({
          input: { profileId: "saved-profile", profileVersion: 1 },
        });
        expect(decodeCreate(create?.body).input.nativeContractIntent).toBeUndefined();
        expect(create?.url.origin).toBe("https://environment-b.example.invalid");
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live(
  "trusted native start does not substitute a current version for an unavailable exact version",
  () =>
    Effect.gen(function* () {
      const current = decodeSavedProfile({
        ...sampleJob.profile,
        version: 4,
        routes: {
          ...sampleJob.profile.routes,
          discovery: { ...route, nativeContract: "native-trusted-host-v1" },
        },
      });
      const transport = yield* fixture({ savedProfile: current });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () => root.render(<ReviewPage client={transport.client} />));
          const form = container.querySelector<HTMLFormElement>(
            'form[aria-label="Create review"]',
          )!;
          fill(form, "profileId", current.id);
          fill(form, "profileVersion", "3");
          await act(async () => button(container, "Load saved profile").click());
          await waitForText(container, "The exact saved profile ID/version was not loaded.");
          expect(container.querySelector('[aria-label="Selected saved profile"]')).toBeNull();
          expect(container.textContent).not.toContain("Trusted host v1");
          expect((form.elements.namedItem("profileVersion") as HTMLInputElement).value).toBe("3");
          expect(
            transport.calls.some(
              (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
            ),
          ).toBe(false);
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("preparation_history_distinguishes_no_record_from_withheld_scope", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({
      initialJob: true,
      preparation: {
        schemaVersion: 1,
        reviewId: sampleJob.id,
        state: "blocked",
        mode: "trusted-static-host-v1",
        executionId: "producing-execution",
        policyDigest: "b".repeat(64),
        observationIds: [],
        preparedUnits: 0,
        withheldUnits: 0,
        limitations: [],
      },
    });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(<ReviewPage client={transport.client} reviewId={sampleJob.id} />);
        });
        await act(async () => {
          await transport.synchronize();
        });
        expect(container.textContent).toContain("No preparation has been recorded");
        expect(container.textContent).toContain("producing-execution");
        expect(container.textContent).not.toContain("Scanner failed");
        expect(
          transport.calls.some((call) => call.url.pathname.endsWith("/secret-preparation")),
        ).toBe(true);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live.each([false, true])(
  "recorded T3 attempts keep unknown accounting and closure visible (missing facts %s)",
  (missingFacts) =>
    Effect.gen(function* () {
      const transport = yield* fixture({
        initialJob: true,
        providerAttempts: [
          {
            taskId: "native-task",
            attemptId: "native-attempt",
            state: "uncertain",
            connectionId: "saved-t3-connection",
            requestedModel: "opencode-go/exact-model",
            providerReview: missingFacts
              ? null
              : {
                  providerInstanceId: "opencode-work",
                  driver: "opencode",
                  actualModel: "opencode-go/exact-model",
                  observedRuntimeVersion: "2.0.1",
                  reviewProfileId: "opencode-2-review-v1",
                  bridgeVersion: "t3-review-bridge-v1",
                  dispatchCount: 1,
                  inputTokens: 7,
                  outputTokens: null,
                  internalRequests: "unknown",
                  cost: "unknown",
                  ownedSession: "stopped",
                  pendingOwnedWork: "unknown",
                  toolAdmission: "closed",
                  toolsDrained: "drained",
                  remoteStop: "unknown",
                  descendants: "unknown",
                },
          },
        ],
      });
      yield* Effect.promise(async () => {
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        try {
          await act(async () =>
            root.render(<ReviewPage client={transport.client} reviewId={sampleJob.id} />),
          );
          await waitForText(container, "Recorded T3 provider attempts");
          const summary = container.querySelector('[aria-label="Recorded T3 provider attempts"]')!;
          expect(summary.textContent).toContain("opencode-go/exact-model");
          expect(summary.textContent).toContain(
            "Scanner leads require investigation and validated evidence",
          );
          if (missingFacts)
            expect(summary.textContent).toContain("cost and closure remain unknown");
          else {
            expect(summary.textContent).toContain("Native dispatches: 1");
            expect(summary.textContent).toContain(
              "Reported input tokens: 7; reported output tokens: unknown",
            );
            expect(summary.textContent).toContain("Internal requests: unknown; cost: unknown");
            expect(summary.textContent).toContain(
              "Owned session: stopped; pending owned work: unknown",
            );
            expect(summary.textContent).toContain(
              "Remote stop: unknown; detached descendants: unknown",
            );
          }
          expect(
            container.querySelector('[aria-label="Recorded findings"]')?.textContent ?? "",
          ).not.toContain("native-task");
        } finally {
          await act(async () => root.unmount());
          container.remove();
        }
      });
    }).pipe(Effect.scoped),
);

it.live("create_retains_the_optional_target_profile_selection", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => root.render(<ReviewPage client={transport.client} />));
        const form = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        fill(form, "repositoryId", "registered-repo");
        fill(form, "profileId", "saved-profile");
        fill(form, "baseRef", "main");
        fill(form, "headRef", "feature");
        expect((form.elements.namedItem("targetProfileId") as HTMLInputElement).value).toBe("");
        fill(form, "targetProfileId", "saved-http");
        await act(async () =>
          form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
        );
        await waitForText(container, "Review review-wire");
        expect(transport.getJob()?.input.targetProfileId).toBe("saved-http");
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("create_loads_the_entered_saved_profile_before_creating", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({ savedProfile: defaultSavedProfile });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => root.render(<ReviewPage client={transport.client} />));
        const form = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        fill(form, "repositoryId", "registered-repo");
        fill(form, "profileId", defaultSavedProfile.id);
        fill(form, "profileVersion", String(defaultSavedProfile.version));
        fill(form, "baseRef", "main");
        fill(form, "headRef", "feature");
        await act(async () =>
          form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
        );
        await waitForText(container, "Review review-wire");
        const settingsIndex = transport.calls.findIndex((call) =>
          call.url.pathname.endsWith("/settings/status"),
        );
        const createIndex = transport.calls.findIndex(
          (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
        );
        expect(settingsIndex).toBeGreaterThanOrEqual(0);
        expect(createIndex).toBeGreaterThan(settingsIndex);
        expect(transport.getJob()?.input.profileId).toBe(defaultSavedProfile.id);
        expect(transport.getJob()?.input.input).toEqual({
          kind: "committed",
          baseRef: "main",
          headRef: "feature",
        });
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("create_reports_a_profile_load_failure_without_creating_a_review", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({ savedProfile: defaultSavedProfile });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => root.render(<ReviewPage client={transport.client} />));
        const form = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        fill(form, "repositoryId", "registered-repo");
        fill(form, "profileId", "missing-profile");
        fill(form, "profileVersion", "9");
        fill(form, "baseRef", "main");
        fill(form, "headRef", "feature");
        await act(async () =>
          form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
        );
        await waitForText(container, "The exact saved profile ID/version was not loaded.");
        expect(
          transport.calls.some(
            (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
          ),
        ).toBe(false);
        expect(container.querySelector('[aria-label="Selected saved profile"]')).toBeNull();
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("url_search_params_prefill_the_create_form_without_submitting", () =>
  Effect.gen(function* () {
    const transport = yield* fixture();
    yield* Effect.promise(async () => {
      window.history.replaceState(
        null,
        "",
        "/reviews?repositoryId=url-repo&profileId=url-profile&profileVersion=7&baseRef=url-base&headRef=url-head&documentSourceId=url-source",
      );
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => root.render(<ReviewPage client={transport.client} />));
        const form = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        const value = (name: string) =>
          (form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement).value;
        expect(value("repositoryId")).toBe("url-repo");
        expect(value("profileId")).toBe("url-profile");
        expect(value("profileVersion")).toBe("7");
        expect(value("baseRef")).toBe("url-base");
        expect(value("headRef")).toBe("url-head");
        expect(value("sourceId")).toBe("url-source");
        expect(value("mode")).toBe("detailed");
        expect(value("kind")).toBe("committed");
        expect(form.closest("details")?.open).toBe(true);
        expect(
          transport.calls.some(
            (call) => call.method === "POST" && call.url.pathname === "/api/v1/reviews",
          ),
        ).toBe(false);
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("last_successful_create_values_are_remembered_without_the_submitted_ref", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({ savedProfile: defaultSavedProfile });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      let root = createRoot(container);
      try {
        await act(async () => root.render(<ReviewPage client={transport.client} />));
        const form = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        fill(form, "repositoryId", "remembered-repo");
        fill(form, "targetProfileId", "remembered-target");
        fill(form, "profileId", defaultSavedProfile.id);
        fill(form, "profileVersion", String(defaultSavedProfile.version));
        fill(form, "baseRef", "remembered-base");
        fill(form, "headRef", "submitted-head");
        fill(form, "sourceId", "normative");
        fill(form, "exclusions", "src/\nREADME.md");
        await act(async () =>
          form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
        );
        await waitForText(container, "Review review-wire");
        await act(async () => root.unmount());
        container.replaceChildren();

        root = createRoot(container);
        await act(async () => root.render(<ReviewPage client={transport.client} />));
        const next = container.querySelector<HTMLFormElement>('form[aria-label="Create review"]')!;
        const value = (name: string) =>
          (next.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement).value;
        expect(value("repositoryId")).toBe("remembered-repo");
        expect(value("targetProfileId")).toBe("remembered-target");
        expect(value("profileId")).toBe(defaultSavedProfile.id);
        expect(value("profileVersion")).toBe(String(defaultSavedProfile.version));
        expect(value("baseRef")).toBe("remembered-base");
        expect(value("headRef")).toBe("");
        expect(value("sourceId")).toBe("normative");
        expect(value("exclusions")).toBe("src/\nREADME.md");
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

const reproducedFailureMessage =
  "AssertionError: expected { status: 200, ...(1) } to deeply equal { status: 403, body: 'denied' }\n" +
  "    at file:///opt/review/node_modules/@vitest/runner/dist/chunk-hooks.js:1:1\n" +
  "    at file:///opt/review/node_modules/@vitest/runner/dist/tasks.js:2:2";
const reproducedReviewFinding = decodeReviewFinding({
  findingId: "reproduced-finding",
  type: "production_defect",
  severity: "high",
  evidenceState: "Reproduced regression",
  requirementIds: [],
  observationIds: ["observation-change", "observation-base"],
  limitations: [],
  reproducingTest: {
    testPath: "test/access.test.ts",
    testSource:
      "import { expect, test } from 'vitest'; test('denies', () => expect(deny()).toBe(true));",
    runtime: {
      command: ["node", "/opt/review/run.mjs", "check"],
      nodeVersion: "v24.13.1",
      vitestVersion: "4.0.18",
      imageId: `sha256:${"a".repeat(64)}`,
      architecture: "arm64",
    },
    onChange: {
      observationId: "observation-change",
      snapshotId: "submitted-snapshot",
      testName: "denies",
      status: "failed",
      exitCode: 1,
      failureMessages: [reproducedFailureMessage],
    },
    onBase: {
      observationId: "observation-base",
      snapshotId: "base-snapshot",
      testName: "denies",
      status: "passed",
      exitCode: 0,
      failureMessages: [],
    },
    missing: [],
  },
});
const inconclusiveReviewFinding = decodeReviewFinding({
  findingId: "inconclusive-finding",
  type: "production_defect",
  severity: "low",
  evidenceState: "Inconclusive",
  requirementIds: [],
  observationIds: [],
  limitations: ["Checks unavailable"],
});

it.live("detailed_review_page_shows_the_reproducing_test_for_a_reproduced_finding", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({
      initialJob: true,
      findings: [reproducedReviewFinding, inconclusiveReviewFinding],
    });
    yield* Effect.promise(async () => {
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () =>
          root.render(<ReviewPage client={transport.client} reviewId={sampleJob.id} />),
        );
        await waitForText(container, "Test the reviewer ran");
        const findings = container.querySelector('[aria-label="Recorded findings"]')!;
        expect(findings.textContent).toContain("Reproduced regression · severity high");
        expect(findings.textContent).toContain("Test path: test/access.test.ts");
        expect(findings.textContent).toContain("Failed on this change (exit code 1)");
        expect(findings.textContent).toContain("Passed on the base snapshot (exit code 0)");
        expect(findings.textContent).toContain("Inconclusive · severity low");
        const blocks = container.querySelectorAll('section[aria-label="Reproducing test"]');
        expect(blocks).toHaveLength(1);
        const block = blocks[0]!;
        const assertion = block.querySelector('[aria-label="Failing assertion"]')!;
        expect(assertion.textContent).toContain(
          "Failing assertion: AssertionError: expected { status: 200, ...(1) } to deeply equal { status: 403, body: 'denied' }",
        );
        expect(assertion.textContent).not.toContain("node_modules/@vitest");
        const disclosure = block.querySelector("details")!;
        expect(disclosure.open).toBe(false);
        expect(disclosure.querySelector("summary")!.textContent).toBe("Full failure output");
        expect(disclosure.textContent).toContain(reproducedFailureMessage);
        expect(disclosure.textContent).toContain("at file:///opt/review/node_modules/@vitest/");
        expect(block.textContent).toContain("test('denies'");
        expect(block.querySelector('button[aria-label="Copy test source"]')).not.toBeNull();
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    });
  }).pipe(Effect.scoped),
);

it.live("markdown_export_retains_canonical_candidate_descriptions_and_recorded_decisions", () =>
  Effect.gen(function* () {
    const transport = yield* fixture({
      initialJob: true,
      holdNextFindings: true,
      providerAttempts: [
        {
          taskId: "recorded-provider-task",
          attemptId: "recorded-provider-attempt",
          state: "completed",
          connectionId: "saved-connection",
          requestedModel: "recorded-model",
        },
      ],
      reportMissingWork: ["reporting output is missing"],
      reportFindings: [
        {
          candidate: {
            id: "first-finding",
            path: "access.mjs",
            line: 2,
            claim: "A string false flag admits another user's private note.",
          },
          decision: { evidenceState: "Reproduced regression", severity: "high" },
        },
        { candidate: { id: "unrecorded-finding", claim: "UNRECORDED_CLAIM" } },
      ],
    });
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
        value: () => "blob:canonical-report-export",
      });
      Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => undefined });
      try {
        await act(async () =>
          root.render(<ReviewPage client={transport.client} reviewId={sampleJob.id} />),
        );
        await waitForText(container, "access.mjs:2");
        const findings = container.querySelector('[aria-label="Recorded findings"]')!;
        expect(findings.textContent).toContain(
          "A string false flag admits another user's private note.",
        );
        expect(findings.textContent).toContain("Inconclusive · severity unknown");
        expect(findings.textContent).not.toContain("Reproduced regression");
        expect(findings.textContent).not.toContain("UNRECORDED_CLAIM");
        await act(async () => button(container, "Export Markdown").click());
        await waitForText(container, "No findings do not certify safety.");
        expect(container.querySelector('[aria-label="Recorded report"] h1')?.textContent).toBe(
          "Recorded report",
        );
        expect(findings.textContent).toContain("access.mjs:2");
        expect(findings.textContent).toContain(
          "A string false flag admits another user's private note.",
        );
        expect(findings.textContent).toContain("Inconclusive · severity unknown");
        expect(
          container.querySelector('[aria-label="Recorded T3 provider attempts"]')?.textContent,
        ).toContain("recorded-provider-task");
        expect(
          container.querySelector('[aria-label="Recorded missing work"]')?.textContent,
        ).toContain("reporting output is missing");
        expect(download).toHaveBeenCalledOnce();
        transport.releaseNext();
        await act(async () =>
          root.render(
            <ReviewPage client={transport.client} reviewId={C.ReviewId.make("review-next")} />,
          ),
        );
        await waitForText(container, "REPLACEMENT_RECORDED_REPORT");
        expect(container.querySelector('[aria-label="Recorded missing work"]')).toBeNull();
        expect(container.querySelector('[aria-label="Recorded report"] h1')).toBeNull();
        expect(
          container.querySelector('[aria-label="Recorded findings"]')?.textContent,
        ).not.toContain("A string false flag admits another user's private note.");
      } finally {
        await act(async () => root.unmount());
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
