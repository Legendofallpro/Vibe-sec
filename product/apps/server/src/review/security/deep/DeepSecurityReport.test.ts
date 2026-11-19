import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as PreparationRig from "../../testkit/PreparationRig.ts";
import { makeReviewRig } from "../../testkit/ReviewRig.ts";
import * as CapabilityStore from "../../ReviewCapabilityStore.ts";
import * as Configuration from "../../ReviewConfigurationStore.ts";
import * as Reports from "../../ReportRenderer.ts";
import * as AttemptStore from "./DeepSecurityAttemptStore.ts";
import { sha256Digest } from "./DeepSecurityEvidence.ts";
import * as Handoff from "./DeepSecurityHandoff.ts";

const decodeRequest = Schema.decodeSync(C.DeepSecurityRequest);
const decodeLead = Schema.decodeSync(C.DeepSecurityLead);
const decodeJson = Schema.decodeUnknownSync(C.JsonObject);

const request = decodeRequest({
  attemptId: "attempt-1",
  marker: "vibesec-attempt:attempt-1",
  reviewId: "placeholder",
  snapshotId: "placeholder",
  targetId: "target-1",
  scope: {
    kind: "authorization",
    targetUrl: "http://target:3000",
    actorIds: ["alice", "bob"],
    question: "Can a non-owner read another user's note?",
  },
  budgets: { deadlineMs: 60_000, outputBytes: 2048, modelRequests: { mode: "unknown-internal" } },
});

const lead = decodeLead({
  kind: "deep-security-lead",
  claim: "GET /notes/42 as bob returned alice's note",
  endpoint: "/notes/42",
  method: "GET",
  actor: "bob",
  excerptDigest: sha256Digest("GET /notes/42 as bob returned alice's note"),
  status: "unverified",
});

const attemptStore = (attempts: ReadonlyArray<AttemptStore.StoredDeepSecurityAttempt>) =>
  AttemptStore.DeepSecurityAttemptStore.of({
    begin: () => Effect.die("unused"),
    append: () => Effect.die("unused"),
    get: (attemptId) =>
      Effect.succeed(attempts.find((attempt) => attempt.request.attemptId === attemptId) ?? null),
    listOpen: () => Effect.succeed({ open: [], unreadable: [] }),
    listForReview: () => Effect.succeed(attempts),
  });

const reportLayer = (attempts: ReadonlyArray<AttemptStore.StoredDeepSecurityAttempt>) =>
  Layer.mergeAll(
    Layer.succeed(AttemptStore.DeepSecurityAttemptStore, attemptStore(attempts)),
    Reports.layer.pipe(
      Layer.provide(PreparationRig.legacyReportStoreLayer),
      Layer.provide(CapabilityStore.layer.pipe(Layer.provide(Configuration.layer))),
      Layer.provide(Configuration.layer),
    ),
  );

const setup = async (options: { readonly attempt: boolean; readonly handoff: boolean }) => {
  const rig = await makeReviewRig();
  await rig.run(rig.store.putSnapshot(rig.snapshot()));
  const job = await rig.accept(rig.job(), "principal", "key", "digest");
  const stored: AttemptStore.StoredDeepSecurityAttempt = {
    request: {
      ...request,
      reviewId: job.id,
      snapshotId: job.snapshotId,
    },
    status: {
      attemptId: request.attemptId,
      phase: "finished",
      flowRef: "7",
      capacityReleased: true,
    },
    startedAt: 1,
    serviceIdentity: null,
    targetIdentity: null,
  };
  if (options.handoff) {
    const handoff: C.DeepSecurityHandoff = {
      version: 1,
      attemptId: request.attemptId,
      outcome: "leads",
      activeState: "Inconclusive",
      leads: [lead],
      limitations: ["AGENT_AUTHORED", "REPLAY_REQUIRED"],
      observationIds: [C.ObservationId.make("obs-1")],
      artifactId: "deep-security-leads-attempt-1",
    };
    await rig.run(
      rig.store.appendNext(job.id, {
        type: Handoff.HANDOFF_EVENT,
        payload: decodeJson(handoff),
        handler: "information",
        intentId: `deep-security:${request.attemptId}`,
        at: "2026-10-14T00:00:00Z",
      }),
    );
  }
  const render = (format: "json" | "markdown") =>
    rig.run(
      Effect.flatMap(Reports.ReportRenderer, (renderer) => renderer.render(job, format)).pipe(
        Effect.provide(reportLayer(options.attempt ? [stored] : [])),
      ),
    );
  return { rig, job, render };
};

describe("DeepSecurityReport", () => {
  it("report_lists_unverified_leads_separately", async () => {
    const { rig, render } = await setup({ attempt: true, handoff: true });
    try {
      const json = JSON.parse((await render("json")).content);
      expect(json.findings).toEqual([]);
      expect(json.deepSecurity.attempts).toHaveLength(1);
      expect(json.deepSecurity.attempts[0]).toMatchObject({
        attemptId: "attempt-1",
        phase: "finished",
        state: "completed",
        capacityReleased: true,
      });
      expect(json.deepSecurity.attempts[0].scope.targetId).toBe("target-1");
      expect(json.deepSecurity.attempts[0].scope.actorIds).toEqual(["alice", "bob"]);
      expect(json.deepSecurity.attempts[0].scope).not.toHaveProperty("targetUrl");
      expect(json.deepSecurity.unexaminedScope.statement).toContain("not examined");
      expect(json.deepSecurity.handoffs[0].mappedEvidence).toEqual({
        observationIds: ["obs-1"],
        artifactId: "deep-security-leads-attempt-1",
      });
      expect(json.deepSecurity.handoffs[0].leads[0].status).toBe("unverified");

      const markdown = (await render("markdown")).content;
      expect(markdown).toContain("## Deep security leads (unverified)");
      expect(markdown).toContain("### Unexamined scope");
      expect(markdown).toContain("### Unverified leads");
      expect(markdown).toContain("Mapped evidence:");
      expect(markdown).toContain("Unverified lead (agent-authored text, not a finding)");
      expect(markdown).toContain("GET /notes/42 as bob returned alice's note");
    } finally {
      await rig.dispose();
    }
  });

  it("report_without_attempt_is_unchanged", async () => {
    const { rig, render } = await setup({ attempt: false, handoff: false });
    try {
      const json = JSON.parse((await render("json")).content);
      expect(json.deepSecurity).toBeNull();
      expect(json.findings).toEqual([]);
      const markdown = (await render("markdown")).content;
      expect(markdown).not.toContain("Deep security");
      expect(markdown).not.toContain("Unexamined scope");
    } finally {
      await rig.dispose();
    }
  });
});
