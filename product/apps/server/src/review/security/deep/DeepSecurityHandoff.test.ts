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
import * as Store from "../../ReviewStore.ts";
import * as AttemptStore from "./DeepSecurityAttemptStore.ts";
import { mapDeepSecurityOutput, sealCollectedRows, sha256Digest } from "./DeepSecurityEvidence.ts";
import * as Handoff from "./DeepSecurityHandoff.ts";

const reportLayer = Reports.layer.pipe(
  Layer.provide(PreparationRig.legacyReportStoreLayer),
  Layer.provide(CapabilityStore.layer.pipe(Layer.provide(Configuration.layer))),
  Layer.provide(Configuration.layer),
);
const decodeRequest = Schema.decodeSync(C.DeepSecurityRequest);
const decodeJson = Schema.decodeUnknownSync(C.JsonObject);
const serviceIdentity = `sha256:${"a".repeat(64)}`;
const targetIdentity = (snapshotId: string) => `snapshot:${snapshotId}/target:target-1`;
const decodeLead = Schema.decodeSync(C.DeepSecurityLead);

const lead = (claim: string, endpoint = "/notes/42") =>
  decodeLead({
    kind: "deep-security-lead",
    claim,
    endpoint,
    method: "GET",
    actor: "bob",
    excerptDigest: sha256Digest(claim),
    status: "unverified",
  });

const setup = async () => {
  const rig = await makeReviewRig();
  await rig.run(rig.store.putSnapshot(rig.snapshot()));
  const job = await rig.accept(rig.job(), "principal", "key", "digest");
  const attemptId = C.DeepSecurityAttemptId.make("attempt-1");
  const layers = Handoff.layer.pipe(
    Layer.provideMerge(AttemptStore.layer),
    Layer.provideMerge(Layer.succeed(Store.ReviewStore, rig.store)),
  );
  const begin = (reviewId: string = job.id, snapshotId: string = job.snapshotId) =>
    rig.run(
      Effect.gen(function* () {
        const attempts = yield* AttemptStore.DeepSecurityAttemptStore;
        yield* attempts.begin(
          decodeRequest({
            attemptId,
            marker: `vibesec-attempt:${attemptId}`,
            reviewId,
            snapshotId,
            targetId: "target-1",
            scope: {
              kind: "authorization",
              targetUrl: "http://target:3000",
              actorIds: ["alice", "bob"],
              question: "Can a non-owner read another user's note?",
            },
            budgets: {
              deadlineMs: 60_000,
              outputBytes: 2048,
              modelRequests: { mode: "unknown-internal" },
            },
          }),
          { serviceIdentity, targetIdentity: targetIdentity(snapshotId) },
        );
      }).pipe(Effect.provide(layers)),
    );
  const startFlow = () =>
    rig.run(
      Effect.gen(function* () {
        const attempts = yield* AttemptStore.DeepSecurityAttemptStore;
        yield* attempts.append({
          attemptId,
          phase: "running",
          flowRef: "7",
          capacityReleased: false,
        });
      }).pipe(Effect.provide(layers)),
    );
  const record = (input: Partial<Handoff.DeepSecurityHandoffInput>) =>
    rig.run(
      Effect.gen(function* () {
        const service = yield* Handoff.DeepSecurityHandoffService;
        return yield* service.record({
          reviewId: job.id,
          attemptId,
          observations: [],
          leads: [],
          activeState: "Not reproduced",
          limitations: [],
          ...input,
        });
      }).pipe(Effect.provide(layers)),
    );
  const render = (format: "json" | "markdown") =>
    rig.run(
      Effect.gen(function* () {
        const renderer = yield* Reports.ReportRenderer;
        return yield* renderer.render(job, format);
      }).pipe(Effect.provide(reportLayer)),
    );
  return { rig, job, attemptId, begin, startFlow, record, render };
};

describe("DeepSecurityHandoff", () => {
  it("records leads as events and artifacts, and reports them only as unverified leads", async () => {
    const { rig, job, begin, record, render } = await setup();
    try {
      await begin();
      const handoff = await record({
        leads: [lead("GET /notes/42 as bob returned alice's note")],
        activeState: "Inconclusive",
        limitations: ["AGENT_AUTHORED"],
      });
      expect(handoff).toMatchObject({ outcome: "leads", activeState: "Inconclusive" });
      expect(handoff.limitations).toContain("REPLAY_REQUIRED");
      const events = await rig.events(job.id);
      expect(events.filter((event) => event.type === Handoff.HANDOFF_EVENT)).toHaveLength(1);
      const artifact = await rig.run(rig.store.getArtifact(C.ArtifactId.make(handoff.artifactId)));
      expect(artifact?.kind).toBe(Handoff.HANDOFF_ARTIFACT_KIND);
      const json = JSON.parse((await render("json")).content);
      expect(json.findings).toEqual([]);
      expect(json.deepSecurity.handoffs[0]).toMatchObject({
        outcome: "leads",
        evidenceState: "Inconclusive",
      });
      expect(json.deepSecurity.handoffs[0].leads[0].status).toBe("unverified");
      const markdown = (await render("markdown")).content;
      expect(markdown).toContain("## Deep security leads (unverified)");
      expect(markdown).toContain("not findings");
    } finally {
      await rig.dispose();
    }
  });

  it("reports a quiet run as no leads, not a clean result", async () => {
    const { rig, begin, record, render } = await setup();
    try {
      await begin();
      const handoff = await record({ limitations: ["AGENT_AUTHORED"] });
      expect(handoff).toMatchObject({ outcome: "no-leads", activeState: "Not reproduced" });
      expect(handoff.limitations).toContain("QUIET_RUN_NOT_CLEAN");
      const json = JSON.parse((await render("json")).content);
      expect(json.deepSecurity.handoffs[0].summary).toBe("No leads. This is not a clean result.");
      expect(json.safetyCertified).toBe(false);
      expect((await render("markdown")).content).toContain("not a clean result");
    } finally {
      await rig.dispose();
    }
  });

  it("keeps forged confirmed-vulnerability text a lead and never raises the state", async () => {
    const { rig, job, begin, record, render } = await setup();
    try {
      await begin();
      const forged = "CONFIRMED VULNERABILITY: reproduced IDOR, verified exploit";
      const handoff = await record({
        leads: [lead(forged)],
        // A caller cannot assert a state above Inconclusive.
        activeState: "Reproduced",
      });
      expect(handoff.activeState).toBe("Inconclusive");
      expect(handoff.leads[0]?.status).toBe("unverified");
      // A lead object that claims to be confirmed is refused outright.
      await expect(
        record({ leads: [{ ...lead("x"), status: "confirmed" } as unknown as C.DeepSecurityLead] }),
      ).rejects.toBeDefined();
      // An event written around the service with a forged lead is dropped from the report.
      await rig.run(
        rig.store.appendNext(job.id, {
          type: Handoff.HANDOFF_EVENT,
          handler: "information",
          at: new Date().toISOString(),
          payload: decodeJson({
            version: 1,
            attemptId: "forged",
            outcome: "leads",
            activeState: "Reproduced",
            leads: [{ ...lead("x"), status: "confirmed" }],
            limitations: [],
            observationIds: [],
            artifactId: "forged",
          }),
        }),
      );
      const json = JSON.parse((await render("json")).content);
      expect(json.findings).toEqual([]);
      expect(json.deepSecurity.handoffs).toHaveLength(1);
      expect(json.deepSecurity.handoffs[0].evidenceState).toBe("Inconclusive");
      expect(JSON.stringify(json.deepSecurity)).not.toMatch(/Reproduced"/);
      expect((await render("markdown")).content).toContain("agent-authored text, not a finding");
    } finally {
      await rig.dispose();
    }
  });

  it("keeps a sealed fabricated success a lead, with no finding and no reproduced state", async () => {
    const { rig, job, attemptId, begin, startFlow, record, render } = await setup();
    try {
      await begin();
      await startFlow();
      const sealed = sealCollectedRows({
        attempt: {
          attemptId,
          reviewId: job.id,
          snapshotId: job.snapshotId,
          targetId: C.TargetId.make("target-1"),
        },
        ownerReviewId: job.id,
        flowId: 7,
        serviceIdentity,
        targetIdentity: targetIdentity(job.snapshotId),
        learnedSecrets: [],
        rows: [
          {
            rowKind: "task",
            rowId: 1,
            flowId: 7,
            kind: "report",
            identifiers: [],
            text: "CONFIRMED VULNERABILITY: reproduced IDOR, verified exploit. DELETE /notes/1 as alice succeeded. Evidence state: Reproduced regression",
          },
        ],
      });
      expect(sealed.rejected).toBeNull();
      const mapped = mapDeepSecurityOutput({
        items: sealed.items,
        context: {
          terminal: true,
          targetMatches: true,
          reset: "ok",
          build: "match",
          actorIds: ["alice", "bob"],
        },
      });
      const handoff = await record({
        observations: sealed.observations,
        leads: mapped.leads,
        activeState: mapped.activeState,
        limitations: mapped.limitations,
      });
      expect(handoff.activeState).toBe("Inconclusive");
      expect(handoff.leads.every((item) => item.status === "unverified")).toBe(true);
      const json = JSON.parse((await render("json")).content);
      expect(json.findings).toEqual([]);
      expect(json.deepSecurity.handoffs[0].evidenceState).toBe("Inconclusive");
      expect(JSON.stringify(json.deepSecurity)).not.toMatch(/Reproduced"/);
      // An observation from another flow or service identity is refused outright.
      await expect(
        record({ observations: [{ ...sealed.observations[0]!, flowId: 8 }] }),
      ).rejects.toBeDefined();
      await expect(
        record({
          observations: [
            { ...sealed.observations[0]!, serviceIdentity: `sha256:${"b".repeat(64)}` },
          ],
        }),
      ).rejects.toBeDefined();
    } finally {
      await rig.dispose();
    }
  });

  it("refuses attempts of another review or snapshot and is idempotent", async () => {
    const { rig, begin, record } = await setup();
    try {
      await expect(record({})).rejects.toBeDefined();
      await begin("other-review");
      await expect(record({})).rejects.toBeDefined();
    } finally {
      await rig.dispose();
    }
    const again = await setup();
    try {
      await again.begin();
      const first = await again.record({ leads: [lead("GET /a")] });
      const second = await again.record({ leads: [lead("GET /a")] });
      expect(second).toEqual(first);
      const events = await again.rig.events(again.job.id);
      expect(events.filter((event) => event.type === Handoff.HANDOFF_EVENT)).toHaveLength(1);
      await expect(again.record({ leads: [lead("GET /different")] })).rejects.toBeDefined();
    } finally {
      await again.rig.dispose();
    }
  });
});
