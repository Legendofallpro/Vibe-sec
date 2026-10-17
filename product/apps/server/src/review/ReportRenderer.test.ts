import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as C from "@t3tools/contracts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Store from "./ReviewStore.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as NodeCrypto from "node:crypto";
import * as Result from "./worker/VitestResult.ts";
import * as Reports from "./ReportRenderer.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

const decodeNativeReportJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeNativeReportTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeReportNativeProgress = Schema.decodeUnknownSync(Store.NativeProgress);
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
        }).pipe(Effect.provide(Reports.layer)),
      );
      const report = JSON.parse(artifact.content);
      expect(report.actualRoutes).toContainEqual(
        expect.objectContaining({
          taskId: "uncertain-model",
          actualModel: "observed-model",
          remoteStop: "unknown",
        }),
      );
      expect(report.requirements[0].expectation).toBe(rawExpectation);
      expect(artifact.content).not.toContain("sk-private-token-value");
      expect(artifact.content).not.toContain("/fixture/snapshot");
      const markdown = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "markdown");
        }).pipe(Effect.provide(Reports.layer)),
      );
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
        }).pipe(Effect.provide(Reports.layer)),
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
        }).pipe(Effect.provide(Reports.layer)),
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
          }).pipe(Effect.provide(Reports.layer)),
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
        }).pipe(Effect.provide(Reports.layer)),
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
          }).pipe(Effect.provide(Reports.layer)),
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
      kind: "claude-native",
      nativeContract: "native-trusted-host-v1",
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
        }).pipe(Effect.provide(Reports.layer)),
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
