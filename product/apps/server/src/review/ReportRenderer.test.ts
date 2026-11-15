import * as PreparationRig from "./testkit/PreparationRig.ts";
import * as PreparationStore from "./input/SecretPreparationStore.ts";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as Capabilities from "../../../../packages/contracts/src/review/capabilities.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Projection from "./ReviewCapabilityProjection.ts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as C from "@t3tools/contracts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Store from "./ReviewStore.ts";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Layer from "effect/Layer";
import * as Tools from "./runners/ReviewTools.ts";
import * as NodeCrypto from "node:crypto";
import * as Result from "./worker/VitestResult.ts";
import * as Reports from "./ReportRenderer.ts";
import * as CoverageLedger from "./security/CoverageLedger.ts";
import * as Protection from "./specialist/ProtectionInvestigator.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

const reportLayer = Reports.layer.pipe(
  Layer.provide(PreparationRig.legacyReportStoreLayer),
  Layer.provide(CapabilityStore.layer.pipe(Layer.provide(Configuration.layer))),
  Layer.provide(Configuration.layer),
);
const decodeT3ReportConnection = Schema.decodeSync(C.T3ProviderConnectionConfiguration);
const decodeNativeReportJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeNativeReportTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeReportNativeProgress = Schema.decodeUnknownSync(Store.NativeProgress);
const decodeProtectionReportCandidate = Schema.decodeUnknownSync(C.Candidate);
const decodeProtectionReportContent = Schema.decodeUnknownSync(C.JsonObject);

it.each([undefined, true, false])(
  "exports effective automatic test protection mode %s from the accepted profile",
  async (automaticTestProtection) => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const initial = rig.job();
      const job = await rig.accept(
        {
          ...initial,
          profile:
            automaticTestProtection === undefined
              ? initial.profile
              : {
                  ...initial.profile,
                  automaticTestProtection,
                },
        },
        "owner",
        "protection-mode-report",
        "digest",
      );
      const render = (format: "json" | "markdown") =>
        rig.run(
          Effect.flatMap(Reports.ReportRenderer, (renderer) => renderer.render(job, format)).pipe(
            Effect.provide(reportLayer),
          ),
        );
      const enabled = automaticTestProtection !== false;
      expect(JSON.parse((await render("json")).content).profile.automaticTestProtection).toBe(
        enabled,
      );
      expect((await render("markdown")).content).toContain(
        `Automatic test-protection investigation: ${enabled ? "enabled" : "disabled"}.`,
      );
      expect((await rig.get(job.id))!.profile).toEqual(job.profile);
    } finally {
      await rig.dispose();
    }
  },
);

const withProtectionReport = async (
  kind:
    | "recorded"
    | "missing"
    | "foreign-review"
    | "foreign-snapshot"
    | "wrong-kind"
    | "bad-digest"
    | "malformed"
    | "excess-property"
    | "unknown-requirement"
    | "unknown-observation"
    | "unknown-intervention"
    | "production-candidate",
  operation: (value: {
    assessment: C.ProtectionAssessment;
    decision: C.FindingDecision;
    artifactId: C.ArtifactId;
    render: (format: "json" | "markdown") => Promise<Reports.ExportArtifact>;
  }) => Promise<void>,
) => {
  const rig = await makeReviewRig();
  try {
    await rig.run(rig.store.putSnapshot(rig.snapshot()));
    const baseId = C.SnapshotId.make("protection-base-snapshot");
    await rig.run(rig.store.putSnapshot({ ...rig.snapshot(), id: baseId }));
    const initial = { ...rig.job(), baseSnapshotId: baseId };
    const accepted = await rig.accept(initial, "owner", "protection-report", "digest");
    const job = await rig.run(rig.store.updateJob(accepted.id, { state: "partial" }));
    const candidate = decodeProtectionReportCandidate({
      id: "protection-report-candidate",
      type: kind === "production-candidate" ? "production_defect" : "test_protection_loss",
      claim: "The access test no longer checks denial.",
      conditions: "A non-owner requests a private note.",
      expected: "The denial expectation remains protected.",
      path: "test/access.test.ts",
      line: 4,
      requirementIds: [],
      sourceArtifactIds: ["protection-report-source"],
    });
    const source = { path: candidate.path, text: "test('retains denial', () => {});" };
    await rig.run(
      rig.store.putArtifact({
        id: candidate.sourceArtifactIds[0]!,
        reviewId: null,
        snapshotId: job.snapshotId,
        kind: "source",
        content: source,
        digest: Result.digest(JSON.stringify(source)),
      }),
    );
    await rig.run(rig.store.putCandidate(job.id, candidate));
    const decision: C.FindingDecision = {
      findingId: candidate.id,
      type: candidate.type,
      severity: "unknown",
      evidenceState: "Inconclusive",
      requirementIds: [],
      observationIds: [],
      limitations: ["The ordinary finding decision remains unresolved."],
    };
    await rig.run(rig.store.putDecision(job.id, decision));
    const assessment: C.ProtectionAssessment = {
      kind: "protection_only",
      scenario: "Observed loss of test protection",
      requirementIds: [],
      observationIds: [],
      interventionArtifactIds: [],
      limitations: ["A recorded specialist assessment does not replace the finding decision."],
    };
    const artifactId = Protection.assessmentArtifactId(job.id, candidate.id);
    if (kind === "foreign-review")
      await rig.accept(
        { ...initial, id: C.ReviewId.make("foreign-review") },
        "owner",
        "foreign",
        "digest",
      );
    const content = decodeProtectionReportContent({
      ...assessment,
      ...(kind === "malformed" ? { kind: "not-an-assessment" } : {}),
      ...(kind === "excess-property" ? { privateValue: "unexposed-assessment-canary" } : {}),
      ...(kind === "unknown-requirement" ? { requirementIds: ["unrelated-requirement"] } : {}),
      ...(kind === "unknown-observation" ? { observationIds: ["unregistered-observation"] } : {}),
      ...(kind === "unknown-intervention"
        ? { interventionArtifactIds: ["unregistered-intervention"] }
        : {}),
    });
    if (kind !== "missing")
      await rig.run(
        rig.store.putArtifact({
          id: artifactId,
          reviewId: kind === "foreign-review" ? C.ReviewId.make("foreign-review") : job.id,
          snapshotId: kind === "foreign-snapshot" ? baseId : job.snapshotId,
          kind: kind === "wrong-kind" ? "role-artifact" : "protection-assessment",
          content,
          digest:
            kind === "bad-digest" ? "0".repeat(64) : Result.digest(Result.canonicalJson(content)),
        }),
      );
    await operation({
      assessment,
      decision,
      artifactId,
      render: (format) =>
        rig.run(
          Effect.flatMap(Reports.ReportRenderer, (renderer) => renderer.render(job, format)).pipe(
            Effect.provide(reportLayer),
          ),
        ),
    });
  } finally {
    await rig.dispose();
  }
};

it("recorded specialist protection is exported separately from an inconclusive finding decision", () =>
  withProtectionReport("recorded", async ({ assessment, decision, artifactId, render }) => {
    const json = JSON.parse((await render("json")).content);
    const finding = json.findings[0];
    expect(finding.decision.evidenceState).toBe("Inconclusive");
    expect(finding.decision).toEqual(decision);
    expect(finding.protectionAssessment).toEqual({ status: "recorded", artifactId, assessment });
    const markdown = (await render("markdown")).content;
    expect(markdown).toContain(
      "Specialist protection assessment (separate from the finding evidence state)",
    );
    expect(markdown).toContain("Observed loss of test protection");
    expect(markdown).toContain("Evidence: Inconclusive");
  }));
it.each([
  "missing",
  "foreign-review",
  "foreign-snapshot",
  "wrong-kind",
  "bad-digest",
  "malformed",
  "excess-property",
  "unknown-requirement",
  "unknown-observation",
  "unknown-intervention",
] as const)(
  "%s specialist protection remains unavailable without changing the finding decision",
  (kind) =>
    withProtectionReport(kind, async ({ render }) => {
      const json = JSON.parse((await render("json")).content);
      const finding = json.findings[0];
      expect(finding.decision.evidenceState).toBe("Inconclusive");
      expect(finding.protectionAssessment).toMatchObject({ status: "unavailable" });
      expect(finding.protectionAssessment).not.toHaveProperty("assessment");
      expect(JSON.stringify(json)).not.toContain("unexposed-assessment-canary");
      expect((await render("markdown")).content).not.toContain("Observed loss of test protection");
    }),
);
it("a protection artifact cannot attach specialist semantics to a production-defect candidate", () =>
  withProtectionReport("production-candidate", async ({ render }) => {
    const json = JSON.parse((await render("json")).content);
    expect(json.findings[0].protectionAssessment).toBeNull();
    expect(json.findings[0].decision.evidenceState).toBe("Inconclusive");
  }));
it.each([false, true])(
  "T3 reports classify missing-facts=%s without losing exact slash model identity",
  async (missingFacts) => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const connection = decodeT3ReportConnection({
        id: "provider-report",
        identity: "private-revision-canary",
        label: "T3",
        kind: "t3-provider",
        nativeContract: "native-trusted-host-v1",
        providerInstanceId: "opencode-work",
        bindingIdentity: "a".repeat(64),
        reviewProfileId: "opencode-2-review-v1",
        bridgeVersion: "t3-review-bridge-v1",
      });
      await rig.run(
        Effect.flatMap(Configuration.ReviewConfigurationStore, (store) =>
          store.putConnection(connection),
        ).pipe(Effect.provide(Configuration.layer)),
      );
      const route = {
        connectionId: connection.id,
        model: "opencode-go/model-id",
        options: {},
        nativeContract: "native-trusted-host-v1",
        fallback: null,
      };
      const base = rig.job();
      const job = decodeNativeReportJob({
        ...base,
        input: { ...base.input, nativeContractIntent: "native-trusted-host-v1" },
        profile: {
          ...base.profile,
          routes: { discovery: route, investigation: route, challenge: route, reporting: route },
        },
      });
      await rig.accept(job, "owner", "provider-report", "digest");
      const task = decodeNativeReportTask({
        id: "provider-report-task",
        reviewId: job.id,
        snapshotId: job.snapshotId,
        role: "discovery",
        route,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      await rig.run(Tools.bindTaskFocus(rig.store, task, []));
      const attempt = {
        id: "provider-report-attempt",
        taskId: task.id,
        state: "running" as const,
        remoteStop: "unknown" as const,
        requestDigest: Result.digest(Result.canonicalJson(task)),
      };
      await rig.run(rig.store.putAttempt(attempt));
      const record = (progress: Store.T3ProviderProgress) =>
        rig.run(rig.store.recordT3ProviderProgress(task.id, attempt.id, progress));
      if (!missingFacts) {
        await record({
          phase: "prepared",
          driver: C.ProviderDriverKind.make("opencode"),
          bindingIdentity: connection.bindingIdentity,
          reviewProfileId: connection.reviewProfileId,
          bridgeVersion: connection.bridgeVersion,
          inventoryDigest: "b".repeat(64),
        });
        const reserved = await rig.run(rig.store.reserveRequest(task, "native-dispatch"));
        await record({ phase: "dispatch-reserved", reservationSequence: reserved.event.sequence });
        await record({
          phase: "initialized",
          policy: "accepted",
          observedRuntimeVersion: "2.0.1",
          actualModel: route.model,
          profileId: connection.reviewProfileId,
          inventoryDigest: "b".repeat(64),
          qualification: {
            runtimeVersion: "2.0.1",
            model: route.model,
            role: task.role,
            profileId: connection.reviewProfileId,
            evidenceId: "synthetic-qualified-report",
          },
        });
        await record({ phase: "terminal", reason: "unknown", inputTokens: 7, outputTokens: null });
        await record({
          phase: "closed",
          ownedSession: "stopped",
          pendingOwnedWork: "unknown",
          remoteStop: "unknown",
          descendants: "unknown",
          toolAdmission: "closed",
          toolsDrained: "drained",
        });
      }
      const exported = await rig.run(
        Effect.flatMap(Reports.ReportRenderer, (renderer) => renderer.render(job, "json")).pipe(
          Effect.provide(reportLayer),
        ),
      );
      const json = JSON.parse(exported.content);
      const markdown = await rig.run(
        Effect.flatMap(Reports.ReportRenderer, (renderer) => renderer.render(job, "markdown")).pipe(
          Effect.provide(reportLayer),
        ),
      );
      expect(markdown.content).toContain("## T3 provider attempts");
      expect(markdown.content).toContain(
        "Scanner leads require investigation and validated evidence",
      );
      expect(markdown.content).toContain("Remote work and detached processes may continue");
      expect(markdown.content).not.toMatch(
        /bindingIdentity|connectionIdentity|reservationSequence|private-revision-canary/,
      );
      if (missingFacts) {
        expect(markdown.content).toContain("T3 provider facts were not recorded");
        expect(markdown.content).toContain("cost and closure remain unknown");
        expect(json.nativeAttempts).toEqual([]);
        expect(json.providerAttempts).toMatchObject([
          {
            taskId: task.id,
            attemptId: attempt.id,
            requestedModel: route.model,
            providerReview: null,
            facts: "facts not recorded",
          },
        ]);
        expect(json.actualRoutes[0]).toMatchObject({
          requestedModel: route.model,
          actualModel: "unknown",
          providerReview: null,
        });
        return;
      }
      expect(json.actualRoutes[0]).toMatchObject({
        actualModel: route.model,
        providerReview: {
          terminal: "unknown",
          dispatchCount: 1,
          internalRequests: "unknown",
          cost: "unknown",
          ownedSession: "stopped",
          pendingOwnedWork: "unknown",
        },
      });
      expect(json.providerAttempts[0].providerReview.internalRequests).toBe("unknown");
      expect(json.providerAttempts[0].providerReview.cost).toBe("unknown");
      expect(markdown.content).toContain("Native dispatches: 1");
      expect(markdown.content).toContain(
        "Reported input tokens: 7; reported output tokens: unknown",
      );
      expect(markdown.content).toContain("Internal requests: unknown; cost: unknown");
      expect(markdown.content).toContain("Owned session: stopped; pending owned work: unknown");
      expect(markdown.content).toContain(route.model);
      expect(json.nativeAttempts).toEqual([]);
      expect(json.actualRoutes[0].nativeFacts).toBe("provider review facts recorded");
      expect(json.providerAttempts).toHaveLength(1);
      expect(json.providerAttempts[0]).toMatchObject({
        taskId: task.id,
        attemptId: attempt.id,
        providerReview: { actualModel: route.model, inputTokens: 7, outputTokens: null },
      });
      expect(exported.content).not.toMatch(
        /bindingIdentity|connectionIdentity|reservationSequence|private-revision-canary/,
      );
      expect(exported.content).not.toContain(connection.bindingIdentity);
    } finally {
      await rig.dispose();
    }
  },
);
describe("recorded review reports", () => {
  it("reports_uncertain_model_identity_and_preserves_manual_expectation_text", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const rawExpectation = '{"version":1,"expectation":"Literal submitted JSON"}';
      const job = Schema.decodeUnknownSync(C.ReviewJob)({
        ...rig.job(),
        input: {
          ...rig.job().input,
          requirements: [
            {
              id: "manual",
              source: "external-manual",
              revision: "submitted",
              digest: "submitted-digest",
              text: rawExpectation,
            },
          ],
        },
      });
      await rig.accept(job, "principal", "manual", "digest");
      const task = Schema.decodeUnknownSync(C.RoleTask)({
        id: "uncertain-model",
        reviewId: job.id,
        snapshotId: job.snapshotId,
        role: "discovery",
        route: job.profile.routes.discovery,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      await rig.run(
        rig.store.putAttempt({
          id: "legacy-capability-attempt",
          taskId: task.id,
          state: "planned",
          remoteStop: "unknown",
          requestDigest: Result.digest(Result.canonicalJson(task)),
        }),
      );
      await rig.run(
        rig.store.appendNext(job.id, {
          type: "task.limited",
          handler: "information",
          at: "2026-10-13T00:00:00Z",
          payload: {
            taskId: task.id,
            role: "discovery",
            code: "UNCERTAIN_DISPATCH",
            actualModel: "observed-model",
            actualConnectionId: task.route.connectionId,
            remoteStop: "unknown",
            usage: { providerUsage: { input_tokens: 9 }, apiKey: "sk-private-token-value" },
            reason: "/fixture/snapshot failed",
          },
        }),
      );
      const artifact = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "json");
        }).pipe(Effect.provide(reportLayer)),
      );
      const report = JSON.parse(artifact.content);
      expect(report.actualRoutes).toContainEqual(
        expect.objectContaining({
          taskId: "uncertain-model",
          actualModel: "observed-model",
          remoteStop: "unknown",
        }),
      );
      expect(report.capabilityAttempts).toEqual([
        {
          attemptId: "legacy-capability-attempt",
          taskId: task.id,
          role: "discovery",
          state: "planned",
          recordedAt: null,
          inspection: null,
          evidence: "unverified: capability evidence not recorded",
        },
      ]);
      expect(report.requirements[0].expectation).toBe(rawExpectation);
      expect(artifact.content).not.toContain("sk-private-token-value");
      expect(artifact.content).not.toContain("/fixture/snapshot");
      const markdown = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "markdown");
        }).pipe(Effect.provide(reportLayer)),
      );
      expect(markdown.content).toContain("## Attempt capability history");
      expect(markdown.content).toContain("unverified: capability evidence not recorded");
      expect(markdown.content).toContain("observed-model");
      expect(markdown.content).toContain("stop unknown");
      expect(markdown.content).toContain(rawExpectation);
      expect(markdown.content).toContain("literal submitted expectation");
      expect(markdown.content).toContain("submitted-digest");
      expect(markdown.content).toContain("external-manual");
      expect(markdown.content).not.toContain("sk-private-token-value");
      expect(markdown.content).not.toContain("/fixture/snapshot");
    } finally {
      await rig.dispose();
    }
  });
  it("report_limits_show_the_effective_automatic_ceiling", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = await rig.accept(
        {
          ...rig.job(),
          input: { ...rig.job().input, mode: "automatic" },
          profile: {
            ...rig.job().profile,
            limits: {
              jobMs: 900000,
              taskMs: 300000,
              checkMs: 60000,
              preparationMs: 300000,
              modelRequests: 24,
              interventionsPerCandidate: 8,
            },
          },
        },
        "owner",
        "automatic",
        "digest",
      );
      const artifact = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "json");
        }).pipe(Effect.provide(reportLayer)),
      );
      expect(JSON.parse(artifact.content).limits).toMatchObject({
        jobMs: 90000,
        taskMs: 90000,
        checkMs: 60000,
        preparationMs: 90000,
        modelRequests: 6,
      });
      const markdown = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "markdown");
        }).pipe(Effect.provide(reportLayer)),
      );
      expect(markdown.content).toContain("Job time limit: 90000 ms");
      expect(markdown.content).toContain("Model request limit: 6");
      expect(markdown.content).toContain("Check time limit: 60000 ms");
    } finally {
      await rig.dispose();
    }
  });
  it("markdown_retains_exact_partial_scope_and_source_only_finding_references", async () => {
    const rig = await makeReviewRig();
    try {
      const snapshot = {
        ...rig.snapshot(),
        files: ["app.ts", "pending.ts", "excluded.ts"].map((path) => ({
          path,
          digest: "fixture",
          mode: 0o100644,
          kind: "file" as const,
        })),
      };
      await rig.run(rig.store.putSnapshot(snapshot));
      const accepted = await rig.accept(
        { ...rig.job(), input: { ...rig.job().input, exclusions: ["excluded.ts"] } },
        "owner",
        "partial-scope",
        "digest",
      );
      const job = await rig.run(rig.store.updateJob(accepted.id, { state: "partial" }));
      const candidate = Schema.decodeUnknownSync(C.Candidate)({
        id: "source-finding-17",
        type: "production_defect",
        claim: "Unexpected null",
        conditions: "Empty input",
        expected: "An array",
        path: "app.ts",
        line: 2,
        requirementIds: ["REQ-array"],
        sourceArtifactIds: ["source-proof-19"],
      });
      const source = { path: "app.ts", text: "return null" };
      await rig.run(
        rig.store.putArtifact({
          id: C.ArtifactId.make("source-proof-19"),
          reviewId: null,
          snapshotId: job.snapshotId,
          kind: "source",
          content: source,
          digest: NodeCrypto.createHash("sha256").update(JSON.stringify(source)).digest("hex"),
        }),
      );
      await rig.run(rig.store.putCandidate(job.id, candidate));
      await rig.run(
        rig.store.putDecision(job.id, {
          findingId: candidate.id,
          type: candidate.type,
          severity: "low",
          evidenceState: "Supported by source evidence",
          requirementIds: ["REQ-array"],
          observationIds: [],
          limitations: ["Source inspection only."],
        }),
      );
      const task = Schema.decodeUnknownSync(C.RoleTask)({
        id: "partial-discovery",
        reviewId: job.id,
        snapshotId: job.snapshotId,
        role: "discovery",
        route: job.profile.routes.discovery,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      const discovery = {
        role: "discovery",
        candidates: [candidate],
        reviewedPaths: ["app.ts"],
        unreviewedPaths: ["pending.ts"],
      };
      await rig.run(
        rig.store.putArtifact({
          id: C.ArtifactId.make("partial-discovery-output"),
          reviewId: job.id,
          snapshotId: job.snapshotId,
          kind: "role-artifact",
          content: Schema.decodeUnknownSync(C.JsonObject)(discovery),
          digest: Result.digest(Result.canonicalJson(discovery)),
        }),
      );
      await rig.run(
        rig.store.appendNext(job.id, {
          type: "task.completed",
          at: "2026-10-15T00:00:00Z",
          handler: "information",
          payload: { taskId: task.id, artifactId: "partial-discovery-output" },
        }),
      );
      const render = (format: "json" | "markdown") =>
        rig.run(
          Effect.gen(function* () {
            return yield* (yield* Reports.ReportRenderer).render(job, format);
          }).pipe(Effect.provide(reportLayer)),
        );
      const json = JSON.parse((await render("json")).content);
      const markdown = (await render("markdown")).content;
      expect(json.scope).toEqual({
        reviewedPaths: ["app.ts"],
        unreviewedPaths: ["pending.ts", "excluded.ts"],
        exclusions: ["excluded.ts"],
      });
      expect(json.findings[0].candidate.id).toBe("source-finding-17");
      for (const fact of [
        json.repositoryId,
        json.snapshotId,
        json.baseSnapshotId,
        json.baseCommit,
        json.submittedCommit,
        ...json.scope.reviewedPaths,
        ...json.scope.unreviewedPaths,
        ...json.scope.exclusions,
        json.findings[0].candidate.id,
        ...json.findings[0].candidate.sourceArtifactIds,
        ...json.findings[0].candidate.requirementIds,
        json.findings[0].decision.findingId,
      ])
        expect(markdown).toContain(fact);
      expect(markdown).toContain('"exclusions": [');
      expect(markdown).toContain('"sourceArtifactIds": [');
      expect(markdown).toContain("Supported by source evidence");
      expect(markdown).toContain("partial");
      expect(markdown).toContain("Missing work");
    } finally {
      await rig.dispose();
    }
  });
  it("markdown_keeps_untrusted_expectation_lines_literal", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const text = "Expected array\n# Forged heading\n[open](javascript:alert(1))";
      const job = await rig.accept(
        {
          ...rig.job(),
          input: {
            ...rig.job().input,
            requirements: [
              { id: "literal", source: "manual", revision: "submitted", digest: "submitted", text },
            ],
          },
        },
        "owner",
        "literal",
        "digest",
      );
      const markdown = await rig.run(
        Effect.gen(function* () {
          return yield* (yield* Reports.ReportRenderer).render(job, "markdown");
        }).pipe(Effect.provide(reportLayer)),
      );
      expect(markdown.content).not.toContain(
        "Expectation (literal submitted expectation): Expected array\n# Forged heading",
      );
      expect(markdown.content).toContain("Expected array \\# Forged heading \\[open\\]");
      // The exact submitted bytes also remain available as a literal JSON record.
      expect(markdown.content).toContain(JSON.stringify(text));
    } finally {
      await rig.dispose();
    }
  });
  it("honest_zero_findings_never_certifies_repository_safety", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = await rig.accept(rig.job(), "principal", "key", "digest");
      const render = (format: "json" | "markdown") =>
        rig.run(
          Effect.gen(function* () {
            const renderer = yield* Reports.ReportRenderer;
            return yield* renderer.render(job, format);
          }).pipe(Effect.provide(reportLayer)),
        );
      const json = await render("json");
      expect(JSON.parse(json.content)).toMatchObject({ findings: [], safetyCertified: false });
      expect(json.content).not.toContain("/fixture/snapshot");
      const markdown = await render("markdown");
      expect(markdown.content).toContain("No findings were recorded");
      expect(markdown.content).toContain("does not certify repository safety");
      expect(markdown.content).toContain("Missing work");
    } finally {
      await rig.dispose();
    }
  });
});

it("native reports whitelist original attempt facts and distinguish late owned stop without rewriting uncertainty", async () => {
  const rig = await makeReviewRig();
  try {
    await rig.run(rig.store.putSnapshot(rig.snapshot()));
    const connection = {
      id: "native-report",
      identity: "native-report",
      label: "Historical native report",
      kind: "claude-native",
      nativeContract: "native-trusted-host-v1",
      inventoryContract: "review-four-operational-v1",
      launchBuilderVersion: "review-native-trusted-host-launch-v1",
      providerInstanceId: "claude-work",
      providerBindingIdentity: "binding-report",
      expectedRuntimeVersion: "2.1.295",
      executableDigest: "b".repeat(64),
    };
    await rig.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO review_configuration_connections (id, body) VALUES (${connection.id}, ${JSON.stringify({ ...connection, executable: "/private/native-report-canary", osHome: "/private/home-canary", configDir: "/private/config-canary" })})`;
      }),
    );
    const assigned = {
      connectionId: connection.id,
      model: "requested-native",
      options: {},
      nativeContract: "native-trusted-host-v1",
      fallback: null,
    };
    const base = rig.job();
    const job = decodeNativeReportJob({
      ...base,
      input: { ...base.input, nativeContractIntent: "native-trusted-host-v1" },
      profile: {
        ...base.profile,
        routes: {
          discovery: assigned,
          investigation: assigned,
          challenge: assigned,
          reporting: assigned,
        },
      },
    });
    await rig.accept(job, "principal", "native-report", "digest");
    const task = decodeNativeReportTask({
      id: "native-report-task",
      reviewId: job.id,
      snapshotId: job.snapshotId,
      role: "discovery",
      route: assigned,
      remaining: job.profile.limits,
      contextArtifactIds: [],
    });
    await rig.run(rig.store.putTask(task));
    await rig.run(Tools.bindTaskFocus(rig.store, task, []));
    const attempt: Store.StoredAttempt = {
      id: "native-report-attempt",
      taskId: task.id,
      state: "running",
      remoteStop: "unknown",
      requestDigest: Result.digest(Result.canonicalJson(task)),
    };
    await rig.run(rig.store.putAttempt(attempt));
    const reservation = await rig.run(rig.store.reserveRequest(task, "native-dispatch"));
    const record = (fact: Store.NativeProgress) =>
      rig.run(rig.store.recordNativeProgress(task.id, attempt.id, fact));
    await record(
      decodeReportNativeProgress({
        phase: "prepared",
        descriptorId: "descriptor-report",
        compatibilityEvidenceId: "synthetic-report-evidence",
        measuredExecutableDigest: connection.executableDigest,
        checkedAt: "2026-10-17T10:00:00.000Z",
        private: {
          schemaVersion: 1,
          configuredExecutable: "/private/native-report-canary",
          resolvedExecutable: "/private/resolved-canary",
          device: "1",
          inode: "2",
          sizeBytes: 40,
          mtimeMs: 10,
        },
      }),
    );
    await record({ phase: "spawn-attempted", reservationSequence: reservation.event.sequence });
    await record(
      decodeReportNativeProgress({
        phase: "initialized",
        initialization: "accepted",
        observedRuntimeVersion: "2.1.295",
        actualModel: "initial-safe-model",
        cwdMatched: true,
        inventoryMatched: true,
        mcpSource: "dynamic",
      }),
    );
    await record({ phase: "terminal", terminal: "transport-error", reportedModelUnsafe: true });
    await record({
      phase: "disposed",
      childExited: false,
      endpointClosed: true,
      toolsSettled: true,
      streamsClosed: true,
      disposalDeadlineExceeded: true,
    });
    await rig.run(rig.store.putAttempt({ ...attempt, state: "uncertain" }));
    await record({
      phase: "disposed",
      childExited: true,
      endpointClosed: true,
      toolsSettled: true,
      streamsClosed: true,
      disposalDeadlineExceeded: false,
    });
    const render = (format: "json" | "markdown") =>
      rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, format);
        }).pipe(Effect.provide(reportLayer)),
      );
    const json = await render("json");
    const report = JSON.parse(json.content);
    expect(report.safetyCertified).toBe(false);
    expect(report.actualRoutes[0]).toMatchObject({
      actualConnectionId: connection.id,
      actualModel: "unknown",
      remoteStop: "unknown",
      usage: {
        controllableDispatches: 1,
        nativeInternalRequests: "unknown",
        nativeCost: "unknown",
      },
    });
    expect(report.nativeAttempts[0]).toMatchObject({
      state: "uncertain",
      native: {
        contract: "native-trusted-host-v1",
        expectedRuntimeVersion: "2.1.295",
        measuredExecutableDigest: connection.executableDigest,
        observedRuntimeVersion: "2.1.295",
        actualModel: "unknown",
        localStop: "unknown",
      },
    });
    expect(report.nativeAttempts[0].lifecycle.at(-1)).toMatchObject({
      phase: "disposed",
      late: true,
      native: { localStop: "confirmed-owned-resources" },
    });
    const markdown = await render("markdown");
    expect(markdown.content).toContain("later disposal does not change the original outcome");
    expect(markdown.content).toContain('"state": "uncertain"');
    for (const exported of [json, markdown])
      expect(exported.content).not.toMatch(
        /nativePrivate|configuredExecutable|resolvedExecutable|private\/native-report-canary|private\/resolved-canary|private\/home-canary|private\/config-canary/,
      );
    expect(
      (await rig.run(rig.store.listAttempts(job.id)))[0]?.nativePrivate?.resolvedExecutable,
    ).toBe("/private/resolved-canary");
  } finally {
    await rig.dispose();
  }
});

const decodeHistoryConnection = Schema.decodeUnknownSync(
  Configuration.ResponsesConnectionConfiguration,
);
const decodeHistoryExecution = Schema.decodeUnknownSync(Configuration.ExecutionConfiguration);
const decodeHistoryProfile = Schema.decodeUnknownSync(C.SavedReviewProfile);
const decodeHistoryTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeHistoryRecord = Schema.decodeUnknownSync(Capabilities.CapabilityRecord);
const decodeHistoryBinding = Schema.decodeUnknownSync(Capabilities.AttemptCapabilityBinding);
it("historical snapshots survive later evidence rotation retirement and adapter changes without exposing private bindings", async () => {
  const rig = await makeReviewRig();
  try {
    const connection = decodeHistoryConnection({
      id: "connection",
      identity: "private-identity-canary",
      label: "Private label canary",
      kind: "openai-responses",
      endpoint: "https://private-endpoint-canary.invalid/responses",
    });
    const history = await rig.run(
      Effect.gen(function* () {
        const configuration = yield* Configuration.ReviewConfigurationStore;
        const capabilities = yield* CapabilityStore.ReviewCapabilityStore;
        yield* configuration.putConnection(connection);
        yield* configuration.putExecution(
          decodeHistoryExecution({
            id: "execution",
            runtime: null,
            preparation: { registry: "https://registry.npmjs.org/", commands: [] },
            scripts: false,
          }),
        );
        const job = rig.job();
        yield* configuration.appendProfile(
          {
            profile: decodeHistoryProfile(job.profile),
            executionId: "execution",
          },
          0,
        );
        yield* rig.store.putSnapshot(rig.snapshot());
        yield* rig.store.accept(job, "owner", "history", "digest");
        const task = decodeHistoryTask({
          id: "history-task",
          reviewId: job.id,
          snapshotId: job.snapshotId,
          role: "discovery",
          route: job.profile.routes.discovery,
          remaining: job.profile.limits,
          contextArtifactIds: [],
        });
        yield* rig.store.putTask(task);
        const attempt: Store.StoredAttempt = {
          id: "history-attempt",
          taskId: task.id,
          state: "planned",
          remoteStop: "confirmed",
          requestDigest: Result.digest(Result.canonicalJson(task)),
        };
        yield* rig.store.putAttempt(attempt);
        const key = yield* Key.deriveKey(connection, task.route.model, task.role);
        const record = decodeHistoryRecord({
          id: "original-synthetic",
          key,
          recordedAt: "2026-10-18T00:00:00.000Z",
          source: "synthetic",
          outcome: "passed",
          advertised: Key.declaration(connection).advertised,
          observed: Key.declaration(connection).advertised,
          limitations: [],
          evidenceArtifactIds: [],
        });
        yield* capabilities.appendEvidence(record);
        const binding = decodeHistoryBinding({
          attemptId: attempt.id,
          taskId: task.id,
          reviewId: job.id,
          requestDigest: attempt.requestDigest,
          key,
          keyDigest: Key.keyDigest(key),
          recordedAt: "2026-10-18T00:01:00.000Z",
          inspection: Projection.project(key, Key.declaration(connection), [record]),
        });
        yield* capabilities.bindAttempt(binding);
        yield* rig.store.putAttempt({ ...attempt, state: "completed" });
        const renderer = yield* Reports.ReportRenderer;
        const original = yield* renderer.render(job, "json");
        const artifact: Store.StoredArtifact = {
          id: C.ArtifactId.make("saved-report"),
          reviewId: job.id,
          snapshotId: job.snapshotId,
          kind: "review-report",
          content: { format: "json", content: original.content },
          digest: Result.digest(
            Result.canonicalJson({ format: "json", content: original.content }),
          ),
        };
        yield* rig.store.putArtifact(artifact);
        yield* capabilities.appendEvidence({
          ...record,
          id: "later-synthetic",
          outcome: "failed",
          recordedAt: "2026-10-18T00:02:00.000Z",
        });
        yield* configuration.putConnection({
          ...connection,
          id: C.ConnectionId.make("rotated"),
          identity: "rotated",
          endpoint: "https://rotated-private-canary.invalid/responses",
        });
        yield* configuration.retireConnection(connection.id);
        yield* configuration.retireProfile(job.profile.id);
        const after = yield* renderer.render(job, "json");
        expect(JSON.parse(after.content).capabilityAttempts).toEqual(
          JSON.parse(original.content).capabilityAttempts,
        );
        expect((yield* rig.store.getArtifact(artifact.id))?.content).toEqual(artifact.content);
        // A raw retained fixture models a different producing implementation, not live qualification.
        const historicalAttempt = {
          ...attempt,
          id: "historical-adapter-attempt",
          state: "failed" as const,
        };
        yield* rig.store.putAttempt(historicalAttempt);
        const originalKey = { ...key, adapterVersion: "retained-older-adapter-v0" };
        const originalInspection = { ...binding.inspection, keyDigest: Key.keyDigest(originalKey) };
        const historical = {
          ...binding,
          attemptId: historicalAttempt.id,
          key: originalKey,
          keyDigest: originalInspection.keyDigest,
          inspection: originalInspection,
        };
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO review_attempt_capabilities VALUES (${historical.attemptId}, ${historical.taskId}, ${historical.reviewId}, ${historical.keyDigest}, ${Result.canonicalJson(historical)})`;
        return {
          json: yield* renderer.render(job, "json"),
          markdown: yield* renderer.render(job, "markdown"),
          binding,
          historical,
        };
      }).pipe(
        Effect.provide(Reports.layer.pipe(Layer.provide(PreparationStore.layer))),
        Effect.provide(CapabilityStore.layer),
        Effect.provide(Configuration.layer),
      ),
    );
    const report = JSON.parse(history.json.content);
    expect(report.capabilityAttempts).toHaveLength(2);
    expect(
      report.capabilityAttempts.find(
        (item: { attemptId: string }) => item.attemptId === "history-attempt",
      ),
    ).toMatchObject({
      state: "completed",
      recordedAt: history.binding.recordedAt,
      inspection: history.binding.inspection,
    });
    expect(
      report.capabilityAttempts.find(
        (item: { attemptId: string }) => item.attemptId === "historical-adapter-attempt",
      ),
    ).toMatchObject({ state: "failed", inspection: history.historical.inspection });
    expect(history.markdown.content).toContain("original-synthetic");
    expect(history.markdown.content).not.toContain("later-synthetic");
    for (const exported of [history.json, history.markdown])
      expect(exported.content).not.toMatch(
        /private-identity-canary|private-endpoint-canary|Private label canary|rotated-private-canary|configurationIdentity|endpointDigest|optionsDigest|requestDigest|adapterVersion/,
      );
  } finally {
    await rig.dispose();
  }
});

it.effect.each(["missing", "malformed", "foreign", "bad-digest"] as const)(
  "prepared_export_refuses_%s_producing_report",
  (kind) => {
    const rig = PreparationRig.directFixture();
    return rig.use(({ job, store }) =>
      Effect.gen(function* () {
        const current = (yield* store.get(job.id))!;
        if (kind !== "missing") {
          const foreign = {
            ...current,
            id: C.ReviewId.make("foreign-report-job"),
            state: "queued" as const,
          };
          if (kind === "foreign")
            yield* store.accept(foreign, "owner", "foreign", "foreign-digest");
          const content = {
            format: "json",
            content:
              kind === "malformed" ? "{" : JSON.stringify({ version: 1, reviewId: foreign.id }),
          };
          yield* store.putArtifact({
            id: C.ArtifactId.make(`review-report-${current.id}`),
            reviewId: kind === "foreign" ? foreign.id : current.id,
            snapshotId: current.snapshotId,
            kind: "review-report",
            content,
            digest:
              kind === "bad-digest" ? "0".repeat(64) : Result.digest(Result.canonicalJson(content)),
          });
        }
        const renderer = yield* Reports.ReportRenderer.pipe(
          Effect.provide(Reports.layer),
          Effect.provide(PreparationStore.layer),
          Effect.provide(CapabilityStore.layer),
        );
        const failure = yield* renderer.renderPreparedView(current, "json").pipe(Effect.flip);
        expect(failure.code).toBe("REPORT_UNAVAILABLE");
        expect(failure.message).toBe("The original producing report is unavailable.");
      }),
    );
  },
);

it.effect(
  "prepared_report_withholds_structurally_masked_requirements_and_preserves_original_hashes",
  () => {
    const rig = PreparationRig.directFixture({ selectedKey: "task4-requirement" });
    return rig.use(({ job, store, input, task, preparationStore }) =>
      Effect.gen(function* () {
        yield* input.preflight(task);
        const renderer = yield* Reports.ReportRenderer.pipe(
          Effect.provide(Reports.layer),
          Effect.provideService(PreparationStore.SecretPreparationStore, preparationStore),
          Effect.provide(CapabilityStore.layer),
        );
        const current = (yield* store.get(job.id))!;
        const report = JSON.parse((yield* renderer.render(current, "json")).content);
        expect(report.secretPreparation.summary).toMatchObject({
          state: "partial",
          limitations: expect.arrayContaining(["scope-withheld"]),
        });
        expect(report.requirements[0]).toMatchObject({
          id: null,
          expectation: null,
          text: null,
          scope: "withheld",
          digest: job.input.requirements[0]!.digest,
        });
        expect(report.requirements[0].observationIds.length).toBeGreaterThan(0);
        expect(report.scope.withheldPathCount).toBe(0);
        expect(report.scope.reviewedPaths).toEqual([]);
        expect(report.scope.unreviewedPaths).toEqual(["app.ts"]);
        expect((yield* store.get(job.id))!.input.requirements).toEqual(job.input.requirements);
      }),
    );
  },
);

const decodeFixReportJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeFixReportProfile = Schema.decodeUnknownSync(C.SavedReviewProfile);
const fixReportLimits = {
  unitBytes: 65536,
  lineBytes: 32768,
  units: 256,
  originalBytes: 4194304,
  findingsPerUnit: 256,
  spansPerJob: 4096,
  stdoutBytes: 262144,
  stderrBytes: 65536,
  automaticMs: 10000,
  detailedMs: 30000,
  processMs: 2000,
};
const decodePreparedEnvelope = (artifact: Reports.ExportArtifact) => {
  if (artifact.format === "json") return JSON.parse(artifact.content);
  const block = artifact.content.match(/^(`{3,})json\n([\s\S]*)\n\1$/m);
  expect(block).not.toBeNull();
  return JSON.parse(block![2]!);
};
const fixRenderer = Reports.ReportRenderer.pipe(
  Effect.provide(Reports.layer),
  Effect.provide(PreparationStore.layer),
  Effect.provide(CapabilityStore.layer),
);

it.effect.each(["json", "markdown"] as const)(
  "fix1_prepared_capture_exclusions_remain_opaque_in_%s",
  (format) =>
    PreparationRig.directFixture().use(({ job, store }) =>
      Effect.gen(function* () {
        const excluded = "private-exclusion-canary/**";
        const accepted = decodeFixReportJob({
          ...job,
          id: "excluded-scope-review",
          input: { ...job.input, exclusions: [excluded] },
        });
        yield* store.accept(accepted, "owner", "excluded-scope", "excluded-scope-digest");
        const snapshot = (yield* store.getSnapshot(job.snapshotId))!;
        expect(snapshot.files.map((file) => file.path)).toEqual(["app.ts"]);
        const renderer = yield* fixRenderer;
        const artifact = yield* renderer.render(accepted, format);
        if (format === "json")
          expect(JSON.parse(artifact.content).scope.exclusions).toEqual({
            state: "withheld",
            count: 1,
            references: [{ reviewId: accepted.id, exclusionIndex: 0 }],
            limitations: ["capture-exclusions-withheld"],
          });
        else {
          expect(artifact.content).toContain('"exclusions": {');
          expect(artifact.content).toContain('"count": 1');
          expect(artifact.content).toContain('"exclusionIndex": 0');
          expect(artifact.content).toContain("capture-exclusions-withheld");
        }
        expect(artifact.content).not.toContain(excluded);
        expect((yield* store.get(accepted.id))!.input.exclusions).toEqual([excluded]);
      }),
    ),
);

it.effect.each(["masked", "structurally-withheld"] as const)(
  "fix1_prepared_markdown_requirement_%s_preserves_view_identity",
  (scope) => {
    const key = scope === "masked" ? "task4-selected-key" : "task4-requirement";
    return PreparationRig.directFixture({
      selectedKey: key,
      requirement: scope === "masked" ? `Keep ${key} private` : "Keep ordinary material",
    }).use(({ job, store, input, task }) =>
      Effect.gen(function* () {
        yield* input.preflight(task);
        const renderer = yield* fixRenderer;
        const current = (yield* store.get(job.id))!;
        const json = JSON.parse((yield* renderer.render(current, "json")).content);
        const requirement = json.requirements[0];
        expect(requirement.scope).toBe(scope === "masked" ? "prepared-view" : "withheld");
        const markdown = (yield* renderer.render(current, "markdown")).content;
        expect(markdown).toContain("Prepared requirement identity and scope");
        expect(markdown).toContain(`"originalDigest": "${job.input.requirements[0]!.digest}"`);
        expect(markdown).toContain(`"scope": "${requirement.scope}"`);
        expect(markdown).toContain(`"viewArtifactId": "${requirement.viewArtifactId}"`);
        expect(markdown).toContain(`"viewDigest": "${requirement.viewDigest}"`);
        for (const id of requirement.observationIds) expect(markdown).toContain(id);
        if (scope === "masked") {
          expect(markdown).toContain("Prepared requirement text");
          expect(markdown).toContain(requirement.text);
        } else expect(markdown).toContain("Requirement text withheld or unavailable");
        expect(markdown).not.toContain("literal submitted expectation");
        expect(markdown).not.toContain("Complete submitted text");
        expect(markdown).not.toContain(key);
      }),
    );
  },
);

it.effect.each(["json", "markdown"] as const)(
  "fix1_preparation_limits_follow_frozen_policy_in_%s_reports_and_saved_envelopes",
  (format) =>
    PreparationRig.directFixture().use(({ job, store, config, preparationStore }) =>
      Effect.gen(function* () {
        const accepted = decodeFixReportJob({
          ...job,
          id: "policy-limits-review",
          input: { ...job.input, limits: { ...job.profile.limits, preparationMs: 500 } },
        });
        yield* store.accept(accepted, "owner", "policy-limits", "policy-limits-digest");
        const summary = yield* preparationStore.summary(accepted.id);
        expect(summary.observationIds).toEqual([]);
        const renderer = yield* fixRenderer;
        const original = yield* renderer.render(accepted, "json");
        const json = JSON.parse(original.content);
        const expected = {
          schemaVersion: 1,
          state: "recorded-policy",
          modelInputPolicy: "closed-model-text-v1",
          executionId: summary.executionId,
          policyDigest: summary.policyDigest,
          nominal: fixReportLimits,
          effective: {
            initialSharedAllowanceUpperBoundMs: 500,
            remainingAllowanceMs: null,
            deadlineBoundedAllowanceMs: null,
          },
        };
        expect(json.secretPreparation.limits).toMatchObject(expected);
        if (format === "markdown") {
          const markdown = (yield* renderer.render(accepted, format)).content;
          expect(markdown).toContain('"nominal": {');
          expect(markdown).toContain('"automaticMs": 10000');
          expect(markdown).toContain('"processMs": 2000');
          expect(markdown).toContain('"initialSharedAllowanceUpperBoundMs": 500');
          expect(markdown).toContain(
            "Historical remaining and deadline-bounded allowances were not recorded",
          );
        }
        const content = { format: "json", content: original.content };
        const saved = {
          id: C.ArtifactId.make(`review-report-${accepted.id}`),
          reviewId: accepted.id,
          snapshotId: accepted.snapshotId,
          kind: "review-report",
          content,
          digest: Result.digest(Result.canonicalJson(content)),
        };
        yield* store.putArtifact(saved);
        const newer = {
          ...PreparationRig.execution,
          id: "newer-policy-execution",
          secretPreparation: {
            ...PreparationRig.execution.secretPreparation,
            installationId: "newer-installation",
          },
        };
        yield* config.putExecution(newer);
        yield* config.appendProfile(
          {
            profile: decodeFixReportProfile({ ...job.profile, version: 2 }),
            executionId: newer.id,
          },
          1,
        );
        yield* config.retireExecution(PreparationRig.execution.id);
        const artifact = yield* renderer.renderPreparedView(accepted, format);
        const envelope = decodePreparedEnvelope(artifact);
        expect(envelope.secretPreparation.limits).toMatchObject(expected);
        expect(envelope.report).toEqual(json);
        expect(envelope.sourceReportDigest).toBe(saved.digest);
        const { viewDigest, ...unsigned } = envelope;
        expect(viewDigest).toBe(Result.digest(Result.canonicalJson(unsigned)));
        expect(artifact.filename).toContain(envelope.viewId);
        expect(yield* store.getArtifact(saved.id)).toEqual(saved);
      }),
    ),
);

it.effect("fix1_legacy_reports_retain_original_exclusion_and_requirement_presentation", () =>
  PreparationRig.directFixture().use(({ job, store, config }) =>
    Effect.gen(function* () {
      const execution = {
        id: "legacy-fix-execution",
        runtime: null,
        preparation: { registry: "https://registry.npmjs.org/", commands: [] },
        scripts: false as const,
      };
      yield* config.putExecution(execution);
      const profile = decodeFixReportProfile({ ...job.profile, id: "legacy-fix-profile" });
      yield* config.appendProfile({ profile, executionId: execution.id }, 0);
      const accepted = decodeFixReportJob({
        ...job,
        id: "legacy-fix-review",
        profile,
        input: { ...job.input, profileId: profile.id, exclusions: ["legacy-excluded/**"] },
      });
      yield* store.accept(accepted, "owner", "legacy-fix", "legacy-fix-digest");
      const renderer = yield* fixRenderer;
      const json = JSON.parse((yield* renderer.render(accepted, "json")).content);
      expect(json.scope.exclusions).toEqual(["legacy-excluded/**"]);
      expect(json).not.toHaveProperty("secretPreparation");
      const markdown = (yield* renderer.render(accepted, "markdown")).content;
      expect(markdown).toContain("Exact reviewed scope and exclusions");
      expect(markdown).toContain("literal submitted expectation");
      expect(markdown).toContain("Complete submitted text");
      expect(markdown).toContain("legacy-excluded/**");
      expect(markdown).not.toContain("Prepared requirement identity and scope");
    }),
  ),
);

it.effect("fix1_unbound_preparation_policy_does_not_receive_nominal_current_limits", () =>
  PreparationRig.directFixture().use(({ job, store, preparationStore }) =>
    Effect.gen(function* () {
      const unavailable = {
        ...preparationStore,
        summary: (id: C.ReviewId) =>
          preparationStore
            .summary(id)
            .pipe(Effect.map((summary) => ({ ...summary, policyDigest: "0".repeat(64) }))),
      };
      const renderer = yield* Reports.ReportRenderer.pipe(
        Effect.provide(Reports.layer),
        Effect.provideService(PreparationStore.SecretPreparationStore, unavailable),
        Effect.provide(CapabilityStore.layer),
      );
      const current = (yield* store.get(job.id))!;
      const json = JSON.parse((yield* renderer.render(current, "json")).content);
      expect(json.secretPreparation.limits).toMatchObject({
        schemaVersion: 1,
        state: "unavailable",
        nominal: null,
        effective: null,
        limitations: ["producing-policy-unavailable"],
      });
    }),
  ),
);

const decodeHeadingExecution = Schema.decodeUnknownSync(
  Configuration.ReviewExecutionConfigurationV2,
);
it.effect.each(["managed-container-v1", "trusted-static-host-v1"] as const)(
  "final_fix_markdown_heading_matches_retained_%s_mode",
  (mode) =>
    PreparationRig.directFixture().use(({ job, store, config, preparationStore }) =>
      Effect.gen(function* () {
        const execution = decodeHeadingExecution({
          ...PreparationRig.execution,
          id: `heading-execution-${mode}`,
          secretPreparation:
            mode === "managed-container-v1"
              ? {
                  mode,
                  diagnosticExecutionId: "unavailable-managed-execution",
                  rulesId: "unavailable-managed-rules",
                  modelInputPolicy: "closed-model-text-v1",
                }
              : PreparationRig.execution.secretPreparation,
        });
        yield* config.putExecution(execution);
        const profile = decodeFixReportProfile({ ...job.profile, id: `heading-profile-${mode}` });
        yield* config.appendProfile({ profile, executionId: execution.id }, 0);
        const accepted = decodeFixReportJob({
          ...job,
          id: `heading-review-${mode}`,
          profile,
          input: { ...job.input, profileId: profile.id },
        });
        yield* store.accept(accepted, "owner", `heading-${mode}`, `heading-digest-${mode}`);
        const summary = yield* preparationStore.summary(accepted.id);
        const declaration = yield* PreparationConfiguration.PreparationConfiguration.pipe(
          Effect.provide(PreparationConfiguration.layer),
        );
        if (mode === "managed-container-v1")
          expect((yield* declaration.resolve(execution)).availability).toEqual({
            state: "unavailable",
            reason: "managed-preparation-unavailable",
          });
        const renderer = yield* fixRenderer;
        const markdown = (yield* renderer.render(accepted, "markdown")).content;
        const heading =
          mode === "trusted-static-host-v1"
            ? "## Static secret preparation · trusted host"
            : "## Recorded secret preparation · managed container";
        expect(markdown).toContain(heading);
        if (mode === "managed-container-v1")
          expect(markdown).not.toContain("## Static secret preparation · trusted host");
        expect(markdown).toContain(`"mode": "${mode}"`);
        expect(markdown).toContain('"state": "blocked"');
        expect(markdown).toContain(
          "Rule matches masked; some material withheld. Detection can miss secrets.",
        );
        expect(yield* preparationStore.summary(accepted.id)).toEqual(summary);
        expect(summary.observationIds).toEqual([]);
        expect(yield* store.get(accepted.id)).toEqual(accepted);
      }),
    ),
);

const decodeCoverageJob = Schema.decodeUnknownSync(C.ReviewJob);
const coverageTask = C.TaskId.make("coverage-task");
const adaptedCoverageJob = (job: C.ReviewJob, id = "coverage-review") =>
  decodeCoverageJob({
    ...job,
    id,
    profile: { ...job.profile, securityMethod: "adapted" },
  });
const coverageUnit = (
  id: string,
  attackClass: C.AttackClass,
  overrides: Partial<
    Omit<C.CoverageUnit, "id" | "producerTaskId" | "checks" | "evidenceRefs" | "disposition">
  > = {},
) => ({
  id: C.CoverageUnitId.make(id),
  surface: `${attackClass} surface ${id}`,
  boundary: "route",
  subsystem: "fixture",
  attackClass,
  sourceVersion: "coverage-source",
  blockers: [],
  remainingWork: [],
  ...overrides,
});
const addCoverageUnit = (
  reviewId: C.ReviewId,
  unit: Omit<C.CoverageUnit, "producerTaskId" | "checks" | "evidenceRefs" | "disposition">,
) =>
  Effect.flatMap(CoverageLedger.CoverageLedger, (ledger) =>
    ledger.propose(reviewId, coverageTask, { kind: "add_unit", unit }),
  );
const updateCoverageUnit = (
  reviewId: C.ReviewId,
  unitId: C.CoverageUnitId,
  requestedDisposition: C.CoverageDisposition,
  updates: {
    readonly blockers?: ReadonlyArray<string>;
    readonly remainingWork?: ReadonlyArray<string>;
    readonly checks?: ReadonlyArray<Omit<C.CoverageCheck, "producerTaskId">>;
  } = {},
) =>
  Effect.flatMap(CoverageLedger.CoverageLedger, (ledger) =>
    ledger.propose(reviewId, coverageTask, {
      kind: "update_unit",
      unitId,
      requestedDisposition,
      checks: updates.checks ?? [],
      evidenceRefs: [],
      blockers: updates.blockers ?? [],
      remainingWork: updates.remainingWork ?? [],
    }),
  );
const closeCoverage = (reviewId: C.ReviewId, reason: "complete" | "budget_exhausted") =>
  Effect.flatMap(CoverageLedger.CoverageLedger, (ledger) => ledger.close(reviewId, reason));
const renderAdapted = (job: C.ReviewJob, format: "json" | "markdown") =>
  Effect.gen(function* () {
    const renderer = yield* Reports.ReportRenderer;
    return yield* renderer.render(job, format);
  }).pipe(Effect.provide(reportLayer), Effect.provide(CoverageLedger.layer));

describe("adapted security coverage reports", () => {
  it("adapted_report_lists_coverage_units", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = adaptedCoverageJob(rig.job());
      await rig.accept(job, "owner", "coverage-units", "digest");
      await rig.run(
        addCoverageUnit(job.id, coverageUnit("unit-authentication", "authentication")).pipe(
          Effect.provide(CoverageLedger.layer),
        ),
      );
      await rig.run(
        updateCoverageUnit(
          job.id,
          C.CoverageUnitId.make("unit-authentication"),
          "in_progress",
        ).pipe(Effect.provide(CoverageLedger.layer)),
      );
      await rig.run(
        updateCoverageUnit(job.id, C.CoverageUnitId.make("unit-authentication"), "investigated", {
          checks: [
            {
              id: "check-authentication",
              kind: "source_assessment",
              summary: "The login gate was inspected.",
              sourceRefs: [],
              evidenceRefs: [],
            },
          ],
        }).pipe(Effect.provide(CoverageLedger.layer)),
      );
      await rig.run(closeCoverage(job.id, "complete").pipe(Effect.provide(CoverageLedger.layer)));
      await rig.run(
        rig.store.appendNext(job.id, {
          type: "security.planned",
          handler: "information",
          at: "2026-11-09T00:00:00Z",
          payload: { unavailableProfiles: ["injection"] },
        }),
      );
      const json = JSON.parse((await rig.run(renderAdapted(job, "json"))).content);
      expect(json.securityCoverage).toMatchObject({
        method: "adapted",
        closedReason: "complete",
        units: [
          {
            id: "unit-authentication",
            surface: "authentication surface unit-authentication",
            boundary: "route",
            attackClass: "authentication",
            disposition: "investigated",
          },
        ],
      });
      expect(json.securityCoverage.unexaminedAttackClasses).toEqual(
        expect.arrayContaining(["resource_exhaustion", "injection"]),
      );
      const markdown = (await rig.run(renderAdapted(job, "markdown"))).content;
      expect(markdown).toContain("## Security coverage");
      expect(markdown).toContain("authentication surface unit-authentication");
      expect(markdown).toContain("Disposition: investigated");
    } finally {
      await rig.dispose();
    }
  });

  it("unfinished_units_are_listed_with_remaining_work", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = adaptedCoverageJob(rig.job(), "coverage-unfinished");
      await rig.accept(job, "owner", "coverage-unfinished", "digest");
      const unit = coverageUnit("unit-unfinished", "tenant_isolation", {
        remainingWork: ["Inspect the tenant selector."],
      });
      await rig.run(addCoverageUnit(job.id, unit).pipe(Effect.provide(CoverageLedger.layer)));
      await rig.run(
        updateCoverageUnit(job.id, unit.id, "blocked", {
          blockers: ["The ownership control is unavailable."],
          remainingWork: ["Recheck the ownership control."],
        }).pipe(Effect.provide(CoverageLedger.layer)),
      );
      const blocked = JSON.parse((await rig.run(renderAdapted(job, "json"))).content);
      expect(blocked.securityCoverage.units[0]).toMatchObject({
        disposition: "blocked",
        blockers: ["The ownership control is unavailable."],
        remainingWork: ["Recheck the ownership control."],
      });
      await rig.run(
        closeCoverage(job.id, "budget_exhausted").pipe(Effect.provide(CoverageLedger.layer)),
      );
      const json = JSON.parse((await rig.run(renderAdapted(job, "json"))).content);
      expect(json.securityCoverage.closedReason).toBe("budget_exhausted");
      expect(json.securityCoverage.units).toEqual([
        expect.objectContaining({
          disposition: "unfinished",
          remainingWork: ["Recheck the ownership control."],
        }),
      ]);
      const markdown = (await rig.run(renderAdapted(job, "markdown"))).content;
      expect(markdown).toContain("Disposition: unfinished");
      expect(markdown).toContain("Remaining work: Recheck the ownership control.");
    } finally {
      await rig.dispose();
    }
  });

  it("investigated_is_never_described_as_secure", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = adaptedCoverageJob(rig.job(), "coverage-investigated");
      await rig.accept(job, "owner", "coverage-investigated", "digest");
      await rig.run(
        addCoverageUnit(job.id, coverageUnit("unit-investigated", "object_ownership")).pipe(
          Effect.provide(CoverageLedger.layer),
        ),
      );
      await rig.run(
        updateCoverageUnit(job.id, C.CoverageUnitId.make("unit-investigated"), "in_progress").pipe(
          Effect.provide(CoverageLedger.layer),
        ),
      );
      await rig.run(
        updateCoverageUnit(job.id, C.CoverageUnitId.make("unit-investigated"), "investigated", {
          checks: [
            {
              id: "check-investigated",
              kind: "source_assessment",
              summary: "The object lookup was inspected.",
              sourceRefs: [],
              evidenceRefs: [],
            },
          ],
        }).pipe(Effect.provide(CoverageLedger.layer)),
      );
      const json = JSON.parse((await rig.run(renderAdapted(job, "json"))).content);
      expect(json.securityCoverage.investigatedStatement).toBe(
        C.investigatedSecurityCoverageStatement,
      );
      expect(json.securityCoverage.units[0].disposition).toBe("investigated");
      const markdown = (await rig.run(renderAdapted(job, "markdown"))).content;
      expect(markdown).toContain("Investigated means an investigation was recorded");
      expect(markdown).toContain("It does not mean the code is secure.");
      expect(markdown).not.toContain("Investigated units are secure");
    } finally {
      await rig.dispose();
    }
  });

  it("report_names_method_as_adapted_not_conformant", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = adaptedCoverageJob(rig.job(), "coverage-method");
      await rig.accept(job, "owner", "coverage-method", "digest");
      await rig.run(closeCoverage(job.id, "complete").pipe(Effect.provide(CoverageLedger.layer)));
      const json = JSON.parse((await rig.run(renderAdapted(job, "json"))).content);
      expect(json.securityCoverage.method).toBe("adapted");
      expect(json.securityCoverage.methodStatement).toContain(C.AdaptedSecurityMethodRevision);
      expect(json.securityCoverage.methodStatement).toContain("not upstream-conformant");
      const markdown = (await rig.run(renderAdapted(job, "markdown"))).content;
      expect(markdown).toContain(C.AdaptedSecurityMethodRevision);
      expect(markdown).toContain("not upstream-conformant");
      expect(markdown).not.toContain("upstream-conformant method");
    } finally {
      await rig.dispose();
    }
  });

  it("current_report_is_unchanged", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = rig.job();
      expect(job.profile.securityMethod).toBe("current");
      await rig.accept(job, "owner", "current-report", "digest");
      const jsonArtifact = await rig.run(renderAdapted(job, "json"));
      const json = JSON.parse(jsonArtifact.content);
      expect(json).not.toHaveProperty("securityCoverage");
      const markdown = (await rig.run(renderAdapted(job, "markdown"))).content;
      expect(markdown).not.toContain("## Security coverage");
      expect(markdown).not.toContain(C.AdaptedSecurityMethodRevision);
    } finally {
      await rig.dispose();
    }
  });
});
