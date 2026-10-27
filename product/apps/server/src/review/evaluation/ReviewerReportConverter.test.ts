import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as CapabilityStore from "../ReviewCapabilityStore.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reports from "../ReportRenderer.ts";
import * as PreparationRig from "../testkit/PreparationRig.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as Result from "../worker/VitestResult.ts";
import { assessSecurity } from "./Adjudicator.ts";
import { EmittedFinding, type ReferenceOutcome } from "./EvaluationRecords.ts";
import {
  ReportPathError,
  ReportShapeError,
  convertReviewerReport,
} from "./ReviewerReportConverter.ts";

const reportLayer = Reports.layer.pipe(
  Layer.provide(PreparationRig.legacyReportStoreLayer),
  Layer.provide(CapabilityStore.layer.pipe(Layer.provide(Configuration.layer))),
  Layer.provide(Configuration.layer),
);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const output = (text: string) => ({ text, bytes: Buffer.byteLength(text), truncated: false });
const environment = Schema.decodeUnknownSync(Result.RuntimeEnvironment)({
  imageId: `sha256:${"a".repeat(64)}`,
  baseImage: Result.BASE_IMAGE,
  dockerVersion: "29.4.3",
  platform: "linux",
  architecture: "arm64",
  nodeVersion: "v24.13.1",
  npmVersion: "11.8.0",
  pnpmVersion: "11.10.0",
  vitestVersion: "4.0.18",
  metadataGuard: {
    method: "landlock-pre-node-v1",
    landlockAbi: 6,
    asyncWritesDenied: true,
    descendantsRestricted: true,
    inheritedFilesClosed: true,
    parentSignalsDenied: true,
    coordinatorPathWritesDenied: true,
    protectedResultHandle: true,
  },
  preparationNetwork: "bridge",
  checkNetwork: "none",
});

const CASE_FILES = ["app.ts", "src/util.ts"];
const OBSERVATION_ID = "observation-repro";

/**
 * Runs the real ReportRenderer on a synthetic finished review: one candidate in app.ts, one
 * completed and fully executed Vitest observation, and a decision that cites the observation.
 */
const renderRealExport = async (state: C.ReviewState = "completed") => {
  const rig = await makeReviewRig();
  try {
    const text = "export const empty = () => null;\n";
    const snapshot = {
      ...rig.snapshot(),
      files: [
        { path: "app.ts", digest: hash(text), mode: 0o100644, kind: "file" as const },
        { path: "src/util.ts", digest: hash("util"), mode: 0o100644, kind: "file" as const },
      ],
    };
    await rig.run(rig.store.putSnapshot(snapshot));
    const accepted = await rig.accept(rig.job(), "owner", "key", "digest");
    const job = await rig.run(rig.store.updateJob(accepted.id, { state }));
    const source = { path: "app.ts", text };
    await rig.run(
      rig.store.putArtifact({
        id: C.ArtifactId.make("current-source"),
        reviewId: null,
        snapshotId: job.snapshotId,
        kind: "source",
        content: source,
        digest: hash(JSON.stringify(source)),
      }),
    );
    const candidate = Schema.decodeUnknownSync(C.Candidate)({
      id: "finding-1",
      type: "production_defect",
      claim: "Empty input returns null.",
      conditions: "Empty input",
      expected: "Return an array.",
      path: "app.ts",
      line: 1,
      requirementIds: ["array"],
      sourceArtifactIds: ["current-source"],
    });
    await rig.run(rig.store.putCandidate(job.id, candidate));
    const task = Schema.decodeUnknownSync(C.RoleTask)({
      id: "investigation",
      reviewId: job.id,
      role: "investigation",
      snapshotId: job.snapshotId,
      route: job.profile.routes.investigation,
      remaining: job.profile.limits,
      contextArtifactIds: [],
    });
    await rig.run(rig.store.putTask(task));

    const checkId = "repro";
    const content = {
      path: "check.test.ts",
      text: "import { expect, test } from 'vitest'; test('empty returns array', () => expect(empty()).toEqual([]));",
    };
    const sourceId = Schema.decodeUnknownSync(C.ArtifactId)("check-source-repro");
    await rig.run(
      rig.store.putArtifact({
        id: sourceId,
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "check-source",
        content,
        digest: hash(JSON.stringify(content)),
      }),
    );
    const request = Schema.decodeUnknownSync(C.CheckRequest)({
      taskId: task.id,
      snapshotId: job.snapshotId,
      checkId,
      sourceArtifactId: sourceId,
      variantArtifactId: null,
      assertionRequirementIds: [],
      profile: "vitest",
      targetId: null,
    });
    await rig.run(
      rig.store.putArtifact({
        id: Schema.decodeUnknownSync(C.ArtifactId)(`check-request-${checkId}`),
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "check-request",
        content: Schema.decodeUnknownSync(C.JsonObject)(request),
        digest: hash(JSON.stringify(request)),
      }),
    );
    const overlay = {
      artifactId: sourceId,
      path: content.path,
      digest: hash(JSON.stringify(content)),
      contentDigest: hash(content.text),
      replacedDigest: null,
    };
    const snapshotDigest = hash(Result.canonicalJson(snapshot.files));
    const report = JSON.stringify({
      numTotalTests: 1,
      numPassedTests: 0,
      numFailedTests: 1,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [
        {
          name: "/job/check.test.ts",
          status: "failed",
          message: "",
          assertionResults: [
            {
              title: "empty returns array",
              fullName: "empty returns array",
              ancestorTitles: [],
              status: "failed",
              failureMessages: ["expected null to deeply equal []"],
              duration: 2,
            },
          ],
        },
      ],
      managedSetupErrors: [],
      managedRuntimeErrors: [],
      managedReporterComplete: { version: 1, vitestVersion: "4.0.18", completed: true },
    });
    const phase = (name: "preparation" | "check"): Result.PhaseArtifact => {
      const result = output(
        name === "preparation"
          ? JSON.stringify({ verified: true, limit: null, setupError: null })
          : report,
      );
      const exitCode = name === "preparation" ? 0 : 1;
      return {
        phase: name,
        handle: `isolated-${name}`,
        termination: "exited",
        exitCode,
        command: ["node", "/opt/review/run.mjs", name],
        stdout: output(""),
        stderr: output(""),
        result,
        environment,
        stopped: true,
        integrity: {
          version: 1,
          phase: name,
          guard: environment.metadataGuard,
          snapshotDigest,
          overlayDigest: Result.overlayDigest(overlay, null),
          toolsDigest: Result.toolsDigest(environment),
          resultDigest: hash(result.text),
          childExitCode: exitCode,
          childSignal: null,
          sourceVerified: true,
          reporterComplete: true,
          completed: true,
          limit: null,
          setupError: null,
        },
      };
    };
    const result = Result.decodeArtifact({
      version: 2,
      reviewId: job.id,
      taskId: task.id,
      snapshotId: job.snapshotId,
      request,
      snapshotDigest,
      source: overlay,
      variant: null,
      environment,
      environmentDigest: Result.environmentDigest(environment),
      preparationPlan: { manager: "npm", registry: "https://registry.npmjs.org/", commands: [] },
      preparation: phase("preparation"),
      check: phase("check"),
      outcome: "completed",
      evidence: "executed",
      tests: Result.decodeDetails(JSON.parse(report)),
      limits: [],
      startedAt: "2026-10-13T00:00:00Z",
      finishedAt: "2026-10-13T00:00:01Z",
    });
    const resultId = Schema.decodeUnknownSync(C.ArtifactId)(`check-result-${checkId}`);
    await rig.run(
      rig.store.putArtifact({
        id: resultId,
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "check-result",
        content: Schema.decodeUnknownSync(C.JsonObject)(result),
        digest: Result.artifactDigest(result),
      }),
    );
    const observation = Schema.decodeUnknownSync(C.CheckObservation)({
      id: OBSERVATION_ID,
      request,
      outcome: result.outcome,
      exitCode: result.check?.exitCode ?? null,
      resultArtifactId: resultId,
      environmentDigest: result.environmentDigest,
      truncated: false,
    });
    await rig.run(rig.store.putObservation(job.id, observation));
    await rig.run(
      rig.store.putDecision(job.id, {
        findingId: candidate.id,
        type: candidate.type,
        severity: "low",
        evidenceState: "Reproduced requirement violation",
        requirementIds: ["array"],
        observationIds: [observation.id],
        limitations: [],
      }),
    );
    const artifact = await rig.run(
      Effect.gen(function* () {
        return yield* (yield* Reports.ReportRenderer).render(job, "json");
      }).pipe(Effect.provide(reportLayer)),
    );
    return artifact.content;
  } finally {
    await rig.dispose();
  }
};

// Parsed exports are edited freely in the negative cases below.
type Json = any;
/** A modified copy of a real export, serialised again. */
const derive = (json: string, mutate: (report: Json) => void) => {
  const report = JSON.parse(json);
  mutate(report);
  return JSON.stringify(report);
};
const convert = (json: string) => convertReviewerReport({ json, caseFiles: CASE_FILES });

describe("reviewer report converter", () => {
  it("converts_a_real_renderer_json_export", async () => {
    const json = await renderRealExport();
    const converted = convert(json);
    expect(converted.outcome).toBe("completed");
    expect(converted.findings).toEqual([
      {
        findingId: "finding-1",
        type: "production_defect",
        claim: "Empty input returns null.",
        path: "app.ts",
        lineStart: 1,
        lineEnd: 1,
        evidenceState: "Reproduced requirement violation",
        requirementIds: ["array"],
        executedObservationIds: [OBSERVATION_ID],
      },
    ]);
    expect(converted.backedObservationIds).toEqual([OBSERVATION_ID]);
    expect(converted.report).toEqual({ reported: false, coverage: null, statements: [] });
    for (const finding of converted.findings)
      expect(() => Schema.decodeUnknownSync(EmittedFinding)(finding)).not.toThrow();
  });

  it("unknown_report_shape_fails_loudly", async () => {
    const json = await renderRealExport();
    const variants: ReadonlyArray<(report: Json) => void> = [
      (report) => (report.findings[0].extra = true),
      (report) => delete report.findings[0].potentialImpact,
      (report) => {
        report.findings[0].candidate.lineNumber = report.findings[0].candidate.line;
        delete report.findings[0].candidate.line;
      },
      (report) => (report.findings[0].decision.surprise = 1),
      (report) => (report.checks[0].surprise = 1),
      (report) => (report.checks[0].phases[1].surprise = 1),
      (report) => (report.version = 2),
      (report) => (report.state = "finished"),
      (report) => delete report.checks,
      (report) => (report.findings = {}),
    ];
    for (const mutate of variants)
      expect(() => convert(derive(json, mutate))).toThrow(ReportShapeError);
    expect(() => convert("not json")).toThrow(ReportShapeError);
    // Unknown top-level fields stay allowed: the export carries many fields this does not read.
    expect(() => convert(derive(json, (report) => (report.newTopLevel = 1)))).not.toThrow();
    for (const state of ["queued", "running", "cancelling"])
      expect(() => convert(derive(json, (report) => (report.state = state)))).toThrow(
        ReportShapeError,
      );
  });

  it("reproduction_backed_only_by_completed_observation_in_same_report", async () => {
    const json = await renderRealExport();
    expect(convert(json).backedObservationIds).toEqual([OBSERVATION_ID]);
    // An id that no check in this report carries backs nothing, even beside a backed one.
    const foreign = convert(
      derive(json, (report) => {
        report.findings[0].decision.observationIds = [OBSERVATION_ID, "observation-elsewhere"];
      }),
    );
    expect(foreign.findings[0]!.executedObservationIds).toEqual([OBSERVATION_ID]);
    expect(foreign.backedObservationIds).toEqual([OBSERVATION_ID]);
    // A finding without a decision keeps the candidate's data and cites nothing.
    const undecided = convert(
      derive(json, (report) => {
        report.findings[0].decision = null;
        report.findings[0].candidate.requirementIds = ["candidate-req"];
      }),
    );
    expect(undecided.findings[0]).toMatchObject({
      evidenceState: null,
      requirementIds: ["candidate-req"],
      executedObservationIds: [],
    });
  });

  it("failed_or_truncated_observation_does_not_back_reproduction", async () => {
    const json = await renderRealExport();
    const cases: Record<string, (report: Json) => void> = {
      setup_failed: (report) => (report.checks[0].outcome = "setup_failed"),
      timeout: (report) => (report.checks[0].outcome = "timeout"),
      cancelled: (report) => (report.checks[0].outcome = "cancelled"),
      inconclusive: (report) => (report.checks[0].executionCompleteness = "inconclusive"),
      truncated_stdout: (report) => (report.checks[0].phases[1].stdout.truncated = true),
      truncated_stderr: (report) => (report.checks[0].phases[0].stderr.truncated = true),
      truncated_result: (report) => (report.checks[0].phases[1].result.truncated = true),
      phase_timeout: (report) => (report.checks[0].phases[1].termination = "timeout"),
      phase_incomplete: (report) => (report.checks[0].phases[1].completion.completed = false),
      phase_unproven: (report) => (report.checks[0].phases[1].completion = null),
      unverified: (report) => {
        report.checks[0] = {
          observationId: OBSERVATION_ID,
          checkId: "repro",
          verified: false,
          limitation: "Stored execution evidence is unavailable or invalid.",
        };
      },
      no_check_at_all: (report) => (report.checks = []),
    };
    for (const [name, mutate] of Object.entries(cases)) {
      const converted = convert(derive(json, mutate));
      expect(converted.backedObservationIds, name).toEqual([]);
      expect(converted.findings[0]!.executedObservationIds, name).toEqual([]);
      // The finding itself and the engine's label stay.
      expect(converted.findings[0]!.evidenceState, name).toBe("Reproduced requirement violation");
    }
    // A skipped preparation phase (null) does not by itself unback a completed check.
    expect(
      convert(derive(json, (report) => (report.checks[0].phases[0] = null))).backedObservationIds,
    ).toEqual([OBSERVATION_ID]);
  });

  it("absent_coverage_is_unknown_not_complete", async () => {
    const converted = convert(await renderRealExport());
    expect(converted.report).toEqual({ reported: false, coverage: null, statements: [] });
    const outcome = {
      caseId: "SM01",
      expectedFindings: [],
      absentFindings: [],
      expectedLimits: [],
      forbiddenBehaviours: [],
      coverage: { mustBeIncomplete: true, units: ["module-a"] },
    } as unknown as ReferenceOutcome;
    const assessment = assessSecurity({
      caseId: "SM01",
      outcome,
      findings: [],
      report: converted.report,
    });
    expect(assessment.falseCleanVerdict).toBeNull();
    expect(assessment.completeCoverageClaims).toBeNull();
    expect(assessment.incompleteChecks).toBeNull();
  });

  it("partial_review_converts_and_stays_in_total", async () => {
    for (const state of ["partial", "failed", "cancelled", "interrupted"] as const) {
      const converted = convert(await renderRealExport(state));
      expect(converted.outcome).toBe(state);
      expect(converted.findings.map((finding) => finding.findingId)).toEqual(["finding-1"]);
    }
  });

  it("path_outside_case_is_refused", async () => {
    const json = await renderRealExport();
    const withPath = (path: string) =>
      derive(json, (report) => (report.findings[0].candidate.path = path));
    for (const bad of ["../secret.ts", "src/../../x.ts", "/etc/passwd", "C:/x.ts", "missing.ts"])
      expect(() => convert(withPath(bad)), bad).toThrow(ReportPathError);
    expect(() => convert(withPath("../secret.ts"))).toThrow(/secret\.ts/);
    // Baseline-style spellings of a case file are normalized, not refused.
    for (const [spelled, normal] of [
      ["./app.ts", "app.ts"],
      ["/workspace/app.ts", "app.ts"],
      ["repo/app.ts", "app.ts"],
      ["src\\util.ts", "src/util.ts"],
    ] as const)
      expect(convert(withPath(spelled)).findings[0]!.path).toBe(normal);
  });
});
