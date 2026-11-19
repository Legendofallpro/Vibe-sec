import * as PreparationRig from "./testkit/PreparationRig.ts";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as C from "@t3tools/contracts";
import * as Policy from "./EvidencePolicy.ts";
import * as Projection from "./FindingProjection.ts";
import * as Reports from "./ReportRenderer.ts";
import * as Source from "./SourceAccess.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Result from "./worker/VitestResult.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

type ChallengeArtifact = Extract<C.RoleArtifact, { readonly role: "challenge" }>;
const decodeObservationId = Schema.decodeUnknownSync(C.ObservationId);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeReviewId = Schema.decodeUnknownSync(C.ReviewId);
const decodeReviewJob = Schema.decodeUnknownSync(C.ReviewJob);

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
const fixture = async (
  options: {
    impact?: "high" | "low";
    conflict?: boolean;
    challenge?: boolean;
    registered?: boolean;
    newPath?: boolean;
    scopePath?: string;
    lockDivergence?: boolean;
    retainBaseDocument?: boolean;
    type?: C.Candidate["type"];
    interpretation?: C.SemanticAssessment["interpretation"];
    testText?: string;
  } = {},
) => {
  const rig = await makeReviewRig();
  const text = "export const empty = () => null;\n";
  const document = JSON.stringify({
    version: 1,
    id: "array",
    scopePaths: [options.scopePath ?? "app.ts"],
    expectation: "Return an array.",
  });
  const snapshots = ["base", "current"].map((id) =>
    Schema.decodeUnknownSync(C.SourceSnapshot)({
      ...rig.snapshot(),
      id,
      baseCommit: "base-commit",
      headCommit: id === "base" ? "base-commit" : "head-commit",
      files: [
        ...(!(options.newPath && id === "base")
          ? [{ path: "app.ts", digest: hash(text), mode: 0o100644, kind: "file" }]
          : []),
        ...(options.registered &&
        (!(options.newPath && id === "base") || options.retainBaseDocument)
          ? [{ path: "requirements.json", digest: hash(document), mode: 0o100644, kind: "file" }]
          : []),
        ...(options.lockDivergence
          ? [{ path: "package-lock.json", digest: hash(id), mode: 0o100644, kind: "file" }]
          : []),
      ],
    }),
  );
  for (const snapshot of snapshots) await rig.run(rig.store.putSnapshot(snapshot));
  const job = Schema.decodeUnknownSync(C.ReviewJob)({
    ...rig.job(),
    snapshotId: "current",
    baseSnapshotId: "base",
    input: {
      ...rig.job().input,
      requirements: [
        {
          id: "array",
          source: options.registered ? "registered-source" : "manual",
          revision: "head-commit",
          digest: hash(options.registered ? document : "Return an array."),
          text: options.registered ? document : "Return an array.",
        },
      ],
    },
  });
  await rig.accept(job, "owner", "key", "digest");
  const documentBindings: Policy.DocumentBinding[] = [];
  if (options.registered)
    for (const snapshot of snapshots.filter((snapshot) =>
      snapshot.files.some((file) => file.path === "requirements.json"),
    )) {
      const content = { path: "requirements.json", text: document };
      const id = Schema.decodeUnknownSync(C.ArtifactId)(`requirement-${snapshot.id}`);
      await rig.run(
        rig.store.putArtifact({
          id,
          reviewId: null,
          snapshotId: snapshot.id,
          kind: "source",
          content,
          digest: hash(JSON.stringify(content)),
        }),
      );
      documentBindings.push({
        snapshotId: snapshot.id,
        sourceArtifactId: id,
        path: content.path,
        fileDigest: hash(document),
        revision: snapshot.headCommit!,
        scopePaths: [options.scopePath ?? "app.ts"],
      });
    }
  const publication: Policy.RequirementApplicability = options.registered
    ? options.newPath && !options.retainBaseDocument
      ? {
          state: "current",
          reason: "Current-only scoped publication.",
          submitted: documentBindings[0]!,
          base: { state: "absent", reason: "The registered document is absent from base." },
          baseInapplicability: null,
        }
      : {
          state: "continuing",
          reason: "The same scoped obligation is published at both commits.",
          base: documentBindings[0]!,
          submitted: documentBindings[1]!,
        }
    : { state: "submitted", reason: "Manual expectation has no recorded history." };
  const source = {
    id: Schema.decodeUnknownSync(C.ArtifactId)("current-source"),
    reviewId: null,
    snapshotId: job.snapshotId,
    kind: "source",
    content: { path: "app.ts", text },
    digest: hash(JSON.stringify({ path: "app.ts", text })),
  };
  await rig.run(rig.store.putArtifact(source));
  const candidate = Schema.decodeUnknownSync(C.Candidate)({
    id: "finding",
    type: options.type ?? "production_defect",
    claim: "Empty input returns null.",
    conditions: "Empty input",
    expected: "Return an array.",
    path: "app.ts",
    line: 1,
    requirementIds: ["array"],
    sourceArtifactIds: [source.id],
  });
  await rig.run(rig.store.putCandidate(job.id, candidate));
  const task = Schema.decodeUnknownSync(C.RoleTask)({
    id: "investigation",
    reviewId: job.id,
    role: "investigation",
    snapshotId: job.snapshotId,
    route: job.profile.routes.investigation,
    remaining: job.profile.limits,
    contextArtifactIds: [source.id],
  });
  await rig.run(rig.store.putTask(task));
  await rig.run(Tools.bindTaskFocus(rig.store, task, [candidate.id]));
  const observations: C.CheckObservation[] = [];
  const check = async (
    snapshotId: C.SnapshotId,
    passed: boolean,
    suffix: string,
    overrides: Partial<Result.ExecutionResultArtifact> = {},
    caseCopies = 1,
    assertionRequirementIds: string[] = ["array"],
    controlCases = false,
    controlStatuses: ("passed" | "failed")[] = ["passed", "passed"],
    runtime: Result.RuntimeEnvironment = environment,
  ) => {
    const content = {
      path: "check.test.ts",
      text:
        options.testText ??
        "import { expect, test } from 'vitest'; test('empty returns array', () => expect(empty()).toEqual([]));" +
          (controlCases
            ? "test('known array passes oracle', () => expect([]).toEqual([])); test('known null is detected', () => expect(() => expect(null).toEqual([])).toThrow());"
            : ""),
    };
    const sourceId = Schema.decodeUnknownSync(C.ArtifactId)(`check-source-${suffix}`);
    await rig.run(
      rig.store.putArtifact({
        id: sourceId,
        reviewId: job.id,
        snapshotId,
        kind: "check-source",
        content,
        digest: hash(JSON.stringify(content)),
      }),
    );
    const request = Schema.decodeUnknownSync(C.CheckRequest)({
      taskId: task.id,
      snapshotId,
      checkId: suffix,
      sourceArtifactId: sourceId,
      variantArtifactId: null,
      assertionRequirementIds,
      profile: "vitest",
      targetId: null,
    });
    await rig.run(
      rig.store.putArtifact({
        id: Schema.decodeUnknownSync(C.ArtifactId)(`check-request-${suffix}`),
        reviewId: job.id,
        snapshotId,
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
    const snapshot = snapshots.find((item) => item.id === snapshotId)!;
    const snapshotDigest = hash(Result.canonicalJson(snapshot.files));
    const report = JSON.stringify({
      numTotalTests: caseCopies + (controlCases ? 2 : 0),
      numPassedTests:
        (passed ? caseCopies : 0) +
        (controlCases ? controlStatuses.filter((status) => status === "passed").length : 0),
      numFailedTests:
        (passed ? 0 : caseCopies) +
        (controlCases ? controlStatuses.filter((status) => status === "failed").length : 0),
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [
        {
          name: "/job/check.test.ts",
          status: passed ? "passed" : "failed",
          message: "",
          assertionResults: [
            ...Array.from({ length: caseCopies }, () => ({
              title: "empty returns array",
              fullName: "empty returns array",
              ancestorTitles: [],
              status: passed ? "passed" : "failed",
              failureMessages: passed ? [] : ["expected null to deeply equal []"],
              duration: 2,
            })),
            ...(controlCases
              ? ["known array passes oracle", "known null is detected"].map((name, index) => ({
                  title: name,
                  fullName: name,
                  ancestorTitles: [],
                  status: controlStatuses[index]!,
                  failureMessages:
                    controlStatuses[index] === "passed" ? [] : ["The control assertion failed"],
                  duration: 2,
                }))
              : []),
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
      return {
        phase: name,
        handle: `isolated-${suffix}-${name}`,
        termination: "exited",
        exitCode: name === "preparation" || passed ? 0 : 1,
        command: ["node", "/opt/review/run.mjs", name],
        stdout: output(""),
        stderr: output(""),
        result,
        environment: runtime,
        stopped: true,
        integrity: {
          version: 1,
          phase: name,
          guard: runtime.metadataGuard,
          snapshotDigest,
          overlayDigest: Result.overlayDigest(overlay, null),
          toolsDigest: Result.toolsDigest(runtime),
          resultDigest: hash(result.text),
          childExitCode: name === "preparation" || passed ? 0 : 1,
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
      snapshotId,
      request,
      snapshotDigest,
      source: overlay,
      variant: null,
      environment: runtime,
      environmentDigest: Result.environmentDigest(runtime),
      preparationPlan: { manager: "npm", registry: "https://registry.npmjs.org/", commands: [] },
      preparation: phase("preparation"),
      check: phase("check"),
      outcome: "completed",
      evidence: "executed",
      tests: Result.decodeDetails(JSON.parse(report)),
      limits: [],
      startedAt: "2026-10-13T00:00:00Z",
      finishedAt: "2026-10-13T00:00:01Z",
      ...overrides,
    });
    const resultId = Schema.decodeUnknownSync(C.ArtifactId)(`check-result-${suffix}`);
    await rig.run(
      rig.store.putArtifact({
        id: resultId,
        reviewId: job.id,
        snapshotId,
        kind: "check-result",
        content: Schema.decodeUnknownSync(C.JsonObject)(result),
        digest: Result.artifactDigest(result),
      }),
    );
    const observation = Schema.decodeUnknownSync(C.CheckObservation)({
      id: `observation-${suffix}`,
      request,
      outcome: result.outcome,
      exitCode: result.check?.exitCode ?? null,
      resultArtifactId: resultId,
      environmentDigest: result.environmentDigest,
      truncated: [result.preparation, result.check].some(
        (phase) =>
          phase && [phase.stdout, phase.stderr, phase.result].some((stream) => stream?.truncated),
      ),
    });
    await rig.run(rig.store.putObservation(job.id, observation));
    observations.push(observation);
    return observation;
  };
  const assessment = (
    interpretation: C.SemanticAssessment["interpretation"],
  ): C.SemanticAssessment => ({
    interpretation,
    claim: candidate.claim,
    conditions: candidate.conditions,
    expected: candidate.expected,
    explanation: "The named assertion compares the result under empty input with an empty array.",
    requirementIds: ["array"],
    sourceArtifactIds: [source.id],
    checks: observations.map((observation) => ({
      observationId: observation.id,
      resultArtifactId: observation.resultArtifactId!,
      file: "/job/check.test.ts",
      name: "empty returns array",
      assertion: "expect(empty()).toEqual([])",
      inputs: "Empty input",
      setup: "A fresh empty collection",
    })),
  });
  const completeRoles = async (
    semanticAssessment: C.SemanticAssessment | null = options.interpretation
      ? assessment(options.interpretation)
      : null,
    challengeOptions?: {
      objections?: ChallengeArtifact["objections"];
      narrowedClaim?: NonNullable<ChallengeArtifact["narrowedClaim"]>;
      extraContextArtifactIds?: ReadonlyArray<C.ArtifactId>;
    },
  ) => {
    const investigation: C.RoleArtifact = {
      role: "investigation",
      findingId: candidate.id,
      requirementIds: ["array"],
      sourceArtifactIds: [source.id],
      checkRequests: observations.map((observation) => observation.request),
      assumptions: [],
      conflicts: options.conflict
        ? ["The new requirement intentionally removes the old obligation."]
        : [],
      ...(options.impact
        ? { impactAssessment: { impact: "Changes caller behavior.", severity: options.impact } }
        : {}),
    };
    const putOutput = async (roleTask: C.RoleTask, artifact: C.RoleArtifact) => {
      const id = Schema.decodeUnknownSync(C.ArtifactId)(`output-${roleTask.id}`);
      await rig.run(
        rig.store.putArtifact({
          id,
          reviewId: job.id,
          snapshotId: job.snapshotId,
          kind: "role-artifact",
          content: Schema.decodeUnknownSync(C.JsonObject)(artifact),
          digest: hash(Result.canonicalJson(artifact)),
        }),
      );
      await rig.run(
        rig.store.appendNext(job.id, {
          type: "task.completed",
          handler: "information",
          at: "2026-10-13T00:00:01Z",
          payload: { taskId: roleTask.id, artifactId: id },
        }),
      );
    };
    await putOutput(task, investigation);
    const challenge = Schema.decodeUnknownSync(C.RoleTask)({
      ...task,
      id: "challenge",
      role: "challenge",
      route: job.profile.routes.challenge,
      contextArtifactIds: [
        source.id,
        ...documentBindings.map((binding) => binding.sourceArtifactId),
        ...(challengeOptions?.extraContextArtifactIds ?? []),
        Schema.decodeUnknownSync(C.ArtifactId)("output-investigation"),
        ...observations.flatMap((item) => [
          item.resultArtifactId!,
          item.request.sourceArtifactId,
          ...(item.request.variantArtifactId ? [item.request.variantArtifactId] : []),
          Schema.decodeUnknownSync(C.ArtifactId)(`check-request-${item.request.checkId}`),
        ]),
      ],
    });
    await rig.run(rig.store.putTask(challenge));
    await rig.run(Tools.bindTaskFocus(rig.store, challenge, [candidate.id]));
    const challengeArtifact: ChallengeArtifact = {
      role: "challenge",
      findingId: candidate.id,
      ...(semanticAssessment ? { semanticAssessment } : {}),
      ...(challengeOptions?.narrowedClaim ? { narrowedClaim: challengeOptions.narrowedClaim } : {}),
      objections: challengeOptions
        ? (challengeOptions.objections ?? [])
        : options.challenge
          ? [
              {
                claim: "The fixture does not exercise the stated condition.",
                artifactIds: [source.id],
                observationIds: observations.map((item) => item.id),
              },
            ]
          : [],
    };
    await putOutput(challenge, challengeArtifact);
  };
  const validateChallenge = () =>
    rig.run(
      Effect.gen(function* () {
        const challenge = (yield* rig.store.listTasks(job.id)).find(
          (task) => task.role === "challenge",
        )!;
        const artifact = yield* rig.store.getArtifact(decodeArtifactId("output-challenge"));
        return yield* Effect.result(
          Tools.validateFocusedArtifact(rig.store, challenge, artifact!.content),
        );
      }),
    );
  const decide = (
    applicability: Policy.RequirementApplicability = publication,
    observationIds = observations.map((item) => item.id),
    requirementIds = candidate.requirementIds,
  ) =>
    rig.run(
      Effect.gen(function* () {
        const policy = yield* Policy.EvidencePolicy;
        return yield* policy.decide(candidate, observationIds, requirementIds);
      }).pipe(
        Effect.provide(Policy.layer),
        Effect.provideService(Policy.RequirementVerification, {
          verify: () => Effect.succeed(applicability),
        }),
        Effect.provideService(Policy.EvidenceReview, { reviewId: job.id }),
      ),
    );
  const render = (format: "json" | "markdown") =>
    rig.run(
      Effect.gen(function* () {
        const renderer = yield* Reports.ReportRenderer;
        return yield* renderer.render(job, format);
      }).pipe(
        Effect.provide(
          Reports.layer.pipe(
            Layer.provide(Configuration.layer),
            Layer.provide(PreparationRig.legacyReportStoreLayer),
            Layer.provide(CapabilityStore.layer.pipe(Layer.provide(Configuration.layer))),
          ),
        ),
      ),
    );
  const project = (observationIds = observations.map((item) => item.id)) =>
    rig.run(
      Effect.gen(function* () {
        const projection = yield* Projection.FindingProjection;
        return yield* projection.apply(job.id, job.snapshotId, observationIds);
      }).pipe(Effect.provide(Projection.layer)),
    );
  return {
    rig,
    job,
    candidate,
    source,
    task,
    snapshots,
    observations,
    check,
    completeRoles,
    validateChallenge,
    assessment,
    publication,
    decide,
    render,
    project,
  };
};

describe("evidence meanings", () => {
  it.each(["synthetic-control", "assertion", "inputs", "setup"])(
    "%s_baseline_must_correspond_to_the_failed_claim_case",
    async (difference) => {
      const test = await fixture({ registered: true, interpretation: "supports_claim" });
      try {
        await test.check(
          test.job.baseSnapshotId,
          difference !== "synthetic-control",
          "case-base",
          {},
          1,
          ["array"],
          true,
        );
        await test.check(test.job.snapshotId, false, "case-current", {}, 1, ["array"], true);
        const assessment = test.assessment("supports_claim");
        const base = assessment.checks[0]!;
        const changed =
          difference === "synthetic-control"
            ? {
                name: "known array passes oracle",
                assertion: "expect([]).toEqual([])",
                inputs: "A known conforming array",
                setup: "A synthetic return value",
              }
            : difference === "assertion"
              ? { assertion: "expect([]).toEqual([])" }
              : difference === "inputs"
                ? { inputs: "A different nonempty input" }
                : { setup: "A prepopulated collection" };
        await test.completeRoles({
          ...assessment,
          checks: [{ ...base, ...changed }, assessment.checks[1]!],
        });
        const decision = await test.decide();
        expect(decision.evidenceState).toBe("Inconclusive");
        expect(decision.observationIds).toHaveLength(2);
        expect(decision.limitations.join(" ")).toContain("correspond");
      } finally {
        await test.rig.dispose();
      }
    },
  );
  it("control_references_cannot_hide_a_failed_claim_from_specific_disproof", async () => {
    const test = await fixture({ registered: true, interpretation: "specific_disproof" });
    try {
      await test.check(test.job.snapshotId, true, "disproof-pass", {}, 1, ["array"], true);
      await test.check(
        test.job.snapshotId,
        false,
        "disproof-failed-repeat",
        {},
        1,
        ["array"],
        true,
      );
      const assessment = test.assessment("specific_disproof");
      const repeat = assessment.checks[1]!;
      const expectationSourceArtifactIds = [
        Schema.decodeUnknownSync(C.ArtifactId)("requirement-current"),
      ];
      await test.completeRoles({
        ...assessment,
        checks: [assessment.checks[0]!],
        controls: {
          positive: {
            ...repeat,
            name: "known array passes oracle",
            assertion: "expect([]).toEqual([])",
            inputs: "Known conforming array",
            setup: "Synthetic conforming result",
            expected: "The oracle accepts an array",
            expectationSourceArtifactIds,
          },
          negative: {
            ...repeat,
            name: "known null is detected",
            assertion: "expect(() => expect(null).toEqual([])).toThrow()",
            inputs: "Known violating null",
            setup: "Synthetic violating result",
            expected: "The oracle detects null",
            expectationSourceArtifactIds,
          },
        },
      });
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.observationIds).toHaveLength(2);
      expect(decision.limitations.join(" ")).toContain("Contrary");
    } finally {
      await test.rig.dispose();
    }
  });
  it("current_only_witness_needs_both_bound_controls_even_when_publication_continues", async () => {
    for (const retainBaseDocument of [false, true]) {
      const test = await fixture({
        registered: true,
        newPath: true,
        retainBaseDocument,
        interpretation: "supports_claim",
      });
      try {
        await test.check(test.job.snapshotId, false, "controlled-current", {}, 1, ["array"], true);
        const claim = test.assessment("supports_claim");
        const check = claim.checks[0]!;
        const controls = {
          positive: {
            ...check,
            name: "known array passes oracle",
            assertion: "expect([]).toEqual([])",
            inputs: "A known conforming empty array",
            setup: "Test-only synthetic conforming result",
            expected: "The empty array satisfies the published array obligation.",
            expectationSourceArtifactIds: [
              Schema.decodeUnknownSync(C.ArtifactId)("requirement-current"),
            ],
          },
          negative: {
            ...check,
            name: "known null is detected",
            assertion: "expect(() => expect(null).toEqual([])).toThrow()",
            inputs: "A known violating null return",
            setup: "Test-only synthetic violating result; production code is unchanged",
            expected: "The oracle detects the known non-array result by throwing.",
            expectationSourceArtifactIds: [
              Schema.decodeUnknownSync(C.ArtifactId)("requirement-current"),
            ],
          },
        };
        await test.completeRoles({ ...claim, controls });
        const decision = await test.decide();
        expect(decision.evidenceState).toBe("Reproduced requirement violation");
        expect(decision.observationIds).toHaveLength(1);
        expect(decision.limitations.join(" ")).toContain("fallible");
        await test.rig.run(test.rig.store.putDecision(test.job.id, decision));
        await test.rig.run(
          test.rig.store.appendNext(test.job.id, {
            type: "requirement.bound",
            handler: "information",
            at: "2026-10-13T00:00:00Z",
            payload: Schema.decodeUnknownSync(C.JsonObject)({
              version: 1,
              requirementId: "array",
              sourceId: "registered-source",
              path: "requirements.json",
              registrationVersion: 1,
              applicability: test.publication,
            }),
          }),
        );
        const render = (format: "json" | "markdown") =>
          test.rig.run(
            Effect.gen(function* () {
              const renderer = yield* Reports.ReportRenderer;
              return yield* renderer.render(test.job, format);
            }).pipe(
              Effect.provide(
                Reports.layer.pipe(
                  Layer.provide(Configuration.layer),
                  Layer.provide(PreparationRig.legacyReportStoreLayer),
                  Layer.provide(CapabilityStore.layer.pipe(Layer.provide(Configuration.layer))),
                ),
              ),
            ),
          );
        expect(
          JSON.parse((await render("json")).content).findings[0].semanticAssessment.controls
            .negative.name,
        ).toBe("known null is detected");
        const markdown = (await render("markdown")).content;
        expect(markdown).toContain("Control meaning (model judgment), negative");
        expect(markdown).toContain("Return an array.");
        expect(markdown).toContain("registered parsed expectation");
        expect(markdown).toContain(test.job.input.requirements[0]!.digest);
        expect(markdown).toContain("head-commit");
        expect(markdown).toContain("requirement-current");
        expect(markdown).toContain("empty returns array: failed");
        expect(markdown).toContain("known array passes oracle: passed");
        expect(markdown).toContain("known null is detected: passed");
        expect(markdown).toContain("expected null to deeply equal []");
        expect(markdown).toContain("assertion locator: expect(empty()).toEqual(\\[\\])");
        expect(markdown).toContain("Vitest");
        expect(markdown).toContain("4.0.18");
        expect(markdown).toContain(environment.imageId);
        expect(markdown).toContain(environment.nodeVersion);
        expect(markdown).toContain("exit code: 1");
        expect(markdown).toContain("truncated: false");
        expect(markdown).not.toContain("/fixture/snapshot");
      } finally {
        await test.rig.dispose();
      }
    }
  });
  it("markdown_retains_unsuccessful_check_errors_empty_selection_and_truncation", async () => {
    const test = await fixture();
    try {
      const original = await test.check(test.job.snapshotId, false, "diagnostic-reference");
      const originalArtifact = await test.rig.run(
        test.rig.store.getArtifact(original.resultArtifactId!),
      );
      const originalResult = Result.decodeArtifact(originalArtifact!.content);
      await test.check(test.job.snapshotId, false, "diagnostic-markdown", {
        evidence: "inconclusive",
        outcome: "setup_failed",
        limits: ["Dependency setup failed before assertions."],
        tests: {
          ...Result.emptyDetails(),
          setupErrors: ["Cannot find fixture module"],
          runtimeErrors: ["Runtime failed before the test body"],
          emptySelection: true,
        },
        check: {
          ...originalResult.check!,
          stdout: output("```\n# Fake evidence heading\n`````\nForged record"),
          stderr: { text: "Diagnostic output was cut short", bytes: 2048, truncated: true },
        },
      });
      const markdown = await test.rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(test.job, "markdown");
        }).pipe(
          Effect.provide(
            Reports.layer.pipe(
              Layer.provide(Configuration.layer),
              Layer.provide(PreparationRig.legacyReportStoreLayer),
              Layer.provide(CapabilityStore.layer.pipe(Layer.provide(Configuration.layer))),
            ),
          ),
        ),
      );
      expect(markdown.content).toContain("Cannot find fixture module");
      expect(markdown.content).toContain("Runtime failed before the test body");
      expect(markdown.content).toContain("Empty selection: true");
      expect(markdown.content).toContain("Dependency setup failed before assertions.");
      expect(markdown.content).toContain("truncated: true");
      expect(markdown.content).toContain("setup_failed");
      const literal = markdown.content.match(
        /(`{3,})text\n(```\n# Fake evidence heading\n`````\nForged record)\n\1(?:\n|$)/,
      );
      expect(
        literal,
        "Captured output must remain inside a single Markdown code block",
      ).not.toBeNull();
      expect(literal![1]!.length).toBeGreaterThan(5);
    } finally {
      await test.rig.dispose();
    }
  });
  it.each(["failed-case", "different-runtime", "hidden-contrary"])(
    "%s_control_evidence_keeps_the_current_only_witness_inconclusive",
    async (problem) => {
      const test = await fixture({
        registered: true,
        newPath: true,
        interpretation: "supports_claim",
      });
      try {
        await test.check(
          test.job.snapshotId,
          false,
          "main-controlled",
          {},
          1,
          ["array"],
          true,
          problem === "failed-case" ? ["passed", "failed"] : ["passed", "passed"],
        );
        if (problem !== "failed-case")
          await test.check(
            test.job.snapshotId,
            problem === "hidden-contrary",
            "control-repeat",
            {},
            1,
            ["array"],
            true,
            ["passed", "passed"],
            problem === "different-runtime"
              ? { ...environment, architecture: "amd64" }
              : environment,
          );
        const all = test.assessment("supports_claim");
        const control = all.checks[problem === "failed-case" ? 0 : 1]!;
        const controls = {
          positive: {
            ...control,
            name: "known array passes oracle",
            assertion: "expect([]).toEqual([])",
            inputs: "Known conforming array",
            setup: "Synthetic array result",
            expected: "The oracle accepts an empty array",
            expectationSourceArtifactIds: [
              Schema.decodeUnknownSync(C.ArtifactId)("requirement-current"),
            ],
          },
          negative: {
            ...control,
            name: "known null is detected",
            assertion: "expect(() => expect(null).toEqual([])).toThrow()",
            inputs: "Known violating null",
            setup: "Synthetic null result",
            expected: "The oracle detects null",
            expectationSourceArtifactIds: [
              Schema.decodeUnknownSync(C.ArtifactId)("requirement-current"),
            ],
          },
        };
        await test.completeRoles({ ...all, checks: [all.checks[0]!], controls });
        const decision = await test.decide();
        expect(decision.evidenceState).toBe("Inconclusive");
        expect(decision.observationIds).toHaveLength(problem === "failed-case" ? 1 : 2);
        const expectedLimit =
          problem === "hidden-contrary"
            ? "Contrary"
            : problem === "different-runtime"
              ? "compatibility"
              : "control cases";
        expect(decision.limitations.join(" ")).toContain(expectedLimit);
      } finally {
        await test.rig.dispose();
      }
    },
  );
  it("contrary_baseline_runs_cannot_choose_a_convenient_passing_control", async () => {
    const test = await fixture({ registered: true, interpretation: "supports_claim" });
    try {
      await test.check(test.job.baseSnapshotId, true, "baseline-pass");
      await test.check(test.job.baseSnapshotId, false, "baseline-fail");
      await test.check(test.job.snapshotId, false, "baseline-current");
      await test.completeRoles();
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.observationIds).toHaveLength(3);
      expect(decision.limitations.join(" ")).toContain("Contrary");
    } finally {
      await test.rig.dispose();
    }
  });
  it.each(["ungranted", "duplicate", "mismatched", "empty-expected", "wrong-role", "incomplete"])(
    "%s_control_cannot_upgrade_a_current_only_witness",
    async (mutation) => {
      const test = await fixture({
        registered: true,
        newPath: true,
        interpretation: "supports_claim",
      });
      try {
        await test.check(
          test.job.snapshotId,
          false,
          "invalid-controls",
          mutation === "incomplete"
            ? { evidence: "inconclusive", limits: ["Required completion was unavailable."] }
            : {},
          1,
          ["array"],
          true,
        );
        const claim = test.assessment("supports_claim");
        const check = claim.checks[0]!;
        const positive = {
          ...check,
          name: "known array passes oracle",
          assertion: "expect([]).toEqual([])",
          inputs: "A known empty array",
          setup: "A synthetic conforming result",
          expected: "A conforming result satisfies the requirement",
          expectationSourceArtifactIds: [
            Schema.decodeUnknownSync(C.ArtifactId)(
              mutation === "ungranted" ? "foreign-expectation" : "requirement-current",
            ),
          ],
        };
        const negative =
          mutation === "duplicate"
            ? { ...positive }
            : {
                ...check,
                name: mutation === "mismatched" ? "another case" : "known null is detected",
                assertion: "expect(() => expect(null).toEqual([])).toThrow()",
                inputs: "A known null",
                setup: "A synthetic violating result",
                expected: mutation === "empty-expected" ? "" : "The oracle detects the violation",
                expectationSourceArtifactIds: [
                  Schema.decodeUnknownSync(C.ArtifactId)("requirement-current"),
                ],
              };
        await test.completeRoles({ ...claim, controls: { positive, negative } });
        if (mutation === "wrong-role")
          await test.rig.run(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const wrongTask = { ...test.task, role: "reporting" };
              yield* sql`UPDATE review_tasks SET body = ${Result.canonicalJson(wrongTask)} WHERE id = ${test.task.id}`;
            }),
          );
        if (mutation === "incomplete")
          expect((await test.decide()).evidenceState).toBe("Inconclusive");
        else await expect(test.decide()).rejects.toMatchObject({ code: "EVIDENCE_DENIED" });
      } finally {
        await test.rig.dispose();
      }
    },
  );
  it("selected_requirements_cannot_erase_the_focused_candidates_obligation", async () => {
    const test = await fixture({ registered: true, interpretation: "specific_disproof" });
    try {
      await test.check(test.job.snapshotId, true, "omitted-obligation");
      await test.completeRoles();
      await expect(
        test.decide(
          test.publication,
          test.observations.map((item) => item.id),
          [],
        ),
      ).rejects.toMatchObject({ code: "EVIDENCE_DENIED" });
    } finally {
      await test.rig.dispose();
    }
  });
  it.each(["changed", "absent", "removed", "unavailable-base", "malformed-base"])(
    "real_registered_%s_document_preserves_explicit_publication_limits",
    async (change) => {
      const rig = await makeReviewRig();
      try {
        const currentText = JSON.stringify({
          version: 1,
          id: "array",
          scopePaths: ["app.ts"],
          expectation: "Return an array.",
        });
        const baseText =
          change === "malformed-base"
            ? '{"version":'
            : change === "changed"
              ? currentText.replace("Return an array.", "Return null.")
              : currentText;
        const sourceText = new Map<string, string>();
        const snapshots = ["publication-base", "publication-current"].map((id) => {
          const present = !(
            (id === "publication-base" && change === "absent") ||
            (id === "publication-current" && change === "removed")
          );
          const raw = id === "publication-base" ? baseText : currentText;
          if (present) sourceText.set(id, raw);
          return Schema.decodeUnknownSync(C.SourceSnapshot)({
            ...rig.snapshot(),
            id,
            headCommit: id,
            files: present
              ? [{ path: "requirements.json", digest: hash(raw), mode: 0o100644, kind: "file" }]
              : [],
          });
        });
        for (const snapshot of snapshots) await rig.run(rig.store.putSnapshot(snapshot));
        const ref = {
          id: "array",
          source: "registered",
          revision: "publication-current",
          digest: hash(currentText),
          text: currentText,
        };
        const job = Schema.decodeUnknownSync(C.ReviewJob)({
          ...rig.job(),
          snapshotId: "publication-current",
          baseSnapshotId: "publication-base",
          input: { ...rig.job().input, requirements: [ref] },
        });
        await rig.accept(job, "owner", change, "digest");
        const external = Layer.mergeAll(
          Layer.succeed(Policy.RegisteredRequirementSources, {
            resolve: () => Effect.succeed({ path: "requirements.json", registrationVersion: 3 }),
          }),
          Layer.succeed(Source.SourceAccess, {
            search: () => Effect.die("Unused source search"),
            read: (snapshotId, path) =>
              Effect.gen(function* () {
                if (snapshotId === "publication-base" && change === "unavailable-base")
                  return yield* new C.ReviewError({
                    code: "SOURCE_UNAVAILABLE",
                    message: "Base source is unavailable.",
                    field: null,
                    retry: "none",
                  });
                const content = { path, text: sourceText.get(snapshotId)! };
                const artifact = {
                  id: Schema.decodeUnknownSync(C.ArtifactId)(`publication-${snapshotId}`),
                  reviewId: null,
                  snapshotId,
                  kind: "source",
                  content,
                  digest: hash(JSON.stringify(content)),
                };
                yield* rig.store.putArtifact(artifact);
                return artifact;
              }),
          }),
        );
        await rig.run(Policy.freezeRequirements(job).pipe(Effect.provide(external)));
        const publication = await rig.run(
          Effect.gen(function* () {
            const verification = yield* Policy.RequirementVerification;
            return yield* verification.verify(job, ref);
          }).pipe(Effect.provide(Policy.requirementVerificationLayer)),
        );
        expect(publication).toMatchObject(
          change === "removed"
            ? { state: "unknown" }
            : {
                state: "current",
                base: { state: change.endsWith("-base") ? "unknown" : change },
                submitted: { snapshotId: job.snapshotId, scopePaths: ["app.ts"] },
              },
        );
        expect(
          (await rig.events(job.id)).filter((event) => event.type === "requirement.bound"),
        ).toHaveLength(1);
        if (change.endsWith("-base")) {
          const binding = (await rig.events(job.id)).find(
            (event) => event.type === "requirement.bound",
          )!;
          expect(binding.payload).toMatchObject({
            path: "requirements.json",
            registrationVersion: 3,
            applicability: {
              state: "current",
              submitted: { sourceArtifactId: "publication-publication-current" },
              base: { state: "unknown" },
            },
          });
          expect(
            (publication as Extract<Policy.RequirementApplicability, { state: "current" }>).base
              .reason,
          ).toContain("could not be verified");
        }
      } finally {
        await rig.dispose();
      }
    },
  );
  it("unchanged_publication_does_not_supply_current_only_controls", async () => {
    const test = await fixture({
      registered: true,
      newPath: true,
      retainBaseDocument: true,
      interpretation: "supports_claim",
    });
    try {
      await test.check(test.job.snapshotId, false, "new-path-continuing");
      await test.completeRoles();
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.limitations.join(" ")).toContain("control");
    } finally {
      await test.rig.dispose();
    }
  });
  it("dependency_lock_divergence_blocks_an_otherwise_bound_regression", async () => {
    const test = await fixture({
      registered: true,
      lockDivergence: true,
      interpretation: "supports_claim",
    });
    try {
      await test.check(test.job.baseSnapshotId, true, "locked-base");
      await test.check(test.job.snapshotId, false, "locked-current");
      await test.completeRoles();
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.limitations.join(" ")).toContain("dependency locks");
    } finally {
      await test.rig.dispose();
    }
  });
  it("manual_expectation_and_out_of_scope_publication_cannot_supply_continuity", async () => {
    for (const options of [{}, { registered: true, scopePath: "another.ts" }]) {
      const test = await fixture({ ...options, interpretation: "supports_claim" });
      try {
        await test.check(test.job.baseSnapshotId, true, "unverified-base");
        await test.check(test.job.snapshotId, false, "unverified-current");
        await test.completeRoles();
        const decision = await test.decide();
        expect(decision.evidenceState).toBe("Inconclusive");
        expect(decision.observationIds).toHaveLength(2);
      } finally {
        await test.rig.dispose();
      }
    }
  });
  it("test_only_profile_cannot_report_observed_loss_of_test_protection", async () => {
    const test = await fixture({
      registered: true,
      type: "test_protection_loss",
      interpretation: "supports_claim",
    });
    try {
      await test.check(test.job.baseSnapshotId, true, "protection-base");
      await test.check(test.job.snapshotId, false, "protection-current");
      await test.completeRoles();
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Supported by source evidence");
      expect(decision.limitations.join(" ")).toContain("violating production variant");
    } finally {
      await test.rig.dispose();
    }
  });
  it("semantic_requirements_must_be_registered_by_the_used_check", async () => {
    const test = await fixture({ registered: true, interpretation: "specific_disproof" });
    try {
      await test.check(test.job.snapshotId, true, "unbound-requirement", {}, 1, []);
      await test.completeRoles();
      await expect(test.decide()).rejects.toMatchObject({ code: "EVIDENCE_DENIED" });
    } finally {
      await test.rig.dispose();
    }
  });
  it("reproduced_regression_keeps_low_potential_impact_separate", async () => {
    const test = await fixture({
      registered: true,
      impact: "low",
      interpretation: "supports_claim",
    });
    try {
      await test.check(test.job.baseSnapshotId, true, "continuing-base");
      await test.check(test.job.snapshotId, false, "continuing-current");
      await test.completeRoles();
      expect(await test.decide()).toMatchObject({
        evidenceState: "Reproduced regression",
        severity: "low",
        observationIds: ["observation-continuing-base", "observation-continuing-current"],
      });
    } finally {
      await test.rig.dispose();
    }
  });
  it("a_reflowed_assertion_still_binds_to_the_checked_source", async () => {
    const test = await fixture({ registered: true, interpretation: "supports_claim" });
    try {
      await test.check(test.job.baseSnapshotId, true, "reflowed-base");
      await test.check(test.job.snapshotId, false, "reflowed-current");
      const reflowed = test.assessment("supports_claim");
      await test.completeRoles({
        ...reflowed,
        checks: reflowed.checks.map((check) => ({
          ...check,
          assertion: "expect( empty() )\n      .toEqual( [ ] )",
        })),
      });
      expect((await test.decide()).evidenceState).toBe("Reproduced regression");
    } finally {
      await test.rig.dispose();
    }
  });
  it("a_changed_assertion_is_still_rejected_after_layout_is_ignored", async () => {
    const test = await fixture({ registered: true, interpretation: "supports_claim" });
    try {
      await test.check(test.job.baseSnapshotId, true, "changed-base");
      await test.check(test.job.snapshotId, false, "changed-current");
      const changed = test.assessment("supports_claim");
      await test.completeRoles({
        ...changed,
        checks: changed.checks.map((check) => ({
          ...check,
          assertion: "expect(empty()).toEqual([1])",
        })),
      });
      const challenge = (await test.rig.run(test.rig.store.listTasks(test.job.id))).find(
        (task) => task.role === "challenge",
      )!;
      const output = await test.rig.run(
        test.rig.store.getArtifact(Schema.decodeUnknownSync(C.ArtifactId)("output-challenge")),
      );
      await expect(
        test.rig.run(Tools.validateFocusedArtifact(test.rig.store, challenge, output!.content)),
      ).rejects.toMatchObject({
        code: "INVALID_OUTPUT",
        message:
          "The named case or assertion is not unambiguously bound to the witness: assertion must be copied verbatim from the checked test source.",
      });
    } finally {
      await test.rig.dispose();
    }
  });
  it("reproduced_finding_exports_the_recorded_test_with_both_outcomes", async () => {
    const test = await fixture({ registered: true, interpretation: "supports_claim" });
    try {
      await test.check(test.job.baseSnapshotId, true, "handoff-base");
      await test.check(test.job.snapshotId, false, "handoff-current");
      await test.completeRoles();
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Reproduced regression");
      await test.rig.run(test.rig.store.putDecision(test.job.id, decision));
      const json = JSON.parse((await test.render("json")).content) as {
        findings: C.JsonObject[];
      };
      const block = json.findings[0]!.reproducingTest as C.ReproducingTest;
      expect(block.testPath).toBe("check.test.ts");
      expect(block.testSource).toContain("expect(empty()).toEqual([])");
      expect(block.runtime).toMatchObject({
        command: ["node", "/opt/review/run.mjs", "check"],
        nodeVersion: "v24.13.1",
        vitestVersion: "4.0.18",
        architecture: "arm64",
      });
      expect(block.onChange).toMatchObject({
        status: "failed",
        testName: "empty returns array",
        failureMessages: ["expected null to deeply equal []"],
        snapshotId: test.job.snapshotId,
      });
      expect(block.onBase).toMatchObject({
        status: "passed",
        testName: "empty returns array",
        snapshotId: test.job.baseSnapshotId,
      });
      expect(block.missing).toEqual([]);
      const markdown = (await test.render("markdown")).content;
      expect(markdown).toContain("Test the reviewer ran — fails on this change, passes before it");
      expect(markdown).toContain("Outcome on this change: failed");
      expect(markdown).toContain("Outcome on the base snapshot: passed");
      expect(markdown).toContain("Recorded test source (secrets masked)");
      const [view] = await test.project();
      expect(view!.reproducingTest).toEqual(block);
    } finally {
      await test.rig.dispose();
    }
  });
  it("inconclusive_finding_has_no_reproducing_test_block", async () => {
    const test = await fixture({ registered: true });
    try {
      await test.check(test.job.snapshotId, false, "inconclusive");
      await test.completeRoles();
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      await test.rig.run(test.rig.store.putDecision(test.job.id, decision));
      const json = JSON.parse((await test.render("json")).content) as {
        findings: C.JsonObject[];
      };
      expect(json.findings[0]).not.toHaveProperty("reproducingTest");
      expect((await test.render("markdown")).content).not.toContain("Test the reviewer ran");
      const [view] = await test.project();
      expect(view!.reproducingTest).toBeUndefined();
    } finally {
      await test.rig.dispose();
    }
  });
  it("missing_recorded_test_source_is_reported_instead_of_omitted", async () => {
    const test = await fixture({ registered: true, interpretation: "supports_claim" });
    try {
      await test.check(test.job.baseSnapshotId, true, "missing-base");
      await test.check(test.job.snapshotId, false, "missing-current");
      await test.completeRoles();
      const decision = await test.decide();
      await test.rig.run(test.rig.store.putDecision(test.job.id, decision));
      for (const observation of test.observations)
        await test.rig.run(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`DELETE FROM review_artifacts WHERE id = ${observation.request.sourceArtifactId}`,
          ),
        );
      const json = JSON.parse((await test.render("json")).content) as {
        findings: C.JsonObject[];
      };
      const block = json.findings[0]!.reproducingTest as C.ReproducingTest;
      expect(block).toBeDefined();
      expect(block.testSource).toBeNull();
      expect(block.onChange).toBeNull();
      expect(block.missing.join(" ")).toContain("unavailable or withheld");
      expect((await test.render("markdown")).content).toContain(
        "Recorded test source: withheld or unavailable.",
      );
      const [view] = await test.project();
      expect(view!.reproducingTest?.missing).toEqual(block.missing);
    } finally {
      await test.rig.dispose();
    }
  });
  it("secrets_in_recorded_test_source_stay_masked", async () => {
    const secret = "sk-live-secret-token-value";
    const test = await fixture({
      registered: true,
      interpretation: "supports_claim",
      testText: `const token = "${secret}";\nimport { expect, test } from 'vitest'; test('empty returns array', () => expect(empty()).toEqual([]));`,
    });
    try {
      await test.check(test.job.baseSnapshotId, true, "secret-base");
      await test.check(test.job.snapshotId, false, "secret-current");
      await test.completeRoles();
      const decision = await test.decide();
      await test.rig.run(test.rig.store.putDecision(test.job.id, decision));
      const exported = (await test.render("json")).content;
      expect(exported).not.toContain(secret);
      const block = (JSON.parse(exported) as { findings: C.JsonObject[] }).findings[0]!
        .reproducingTest as C.ReproducingTest;
      expect(block.testSource).toContain("[redacted]");
      expect(block.testSource).not.toContain(secret);
      const [view] = await test.project();
      expect(view!.reproducingTest?.testSource).toContain("[redacted]");
      expect(view!.reproducingTest?.testSource).not.toContain(secret);
    } finally {
      await test.rig.dispose();
    }
  });
  it("counts_and_empty_objections_cannot_unlock_reproduction", async () => {
    const test = await fixture({ registered: true });
    try {
      await test.check(test.job.baseSnapshotId, true, "counts-base");
      await test.check(test.job.snapshotId, false, "counts-current");
      await test.completeRoles();
      expect((await test.decide()).evidenceState).toBe("Inconclusive");
    } finally {
      await test.rig.dispose();
    }
  });
  it("scope_only_objections_with_a_valid_narrowed_claim_publish_both_claims", async () => {
    const test = await fixture({ registered: true });
    try {
      await test.check(test.job.baseSnapshotId, true, "narrow-base");
      await test.check(test.job.snapshotId, false, "narrow-current");
      const observationIds = test.observations.map((observation) => observation.id);
      const text = "Empty input returns null; expected array.";
      await test.completeRoles(test.assessment("supports_claim"), {
        objections: [
          {
            claim: "The claim adds an HTTP exchange that the executed check did not run.",
            artifactIds: [test.source.id],
            observationIds,
            classification: "scope",
          },
        ],
        narrowedClaim: { text, observationIds, resolvesObjections: [0] },
      });
      const decision = await test.decide();
      expect(decision).toMatchObject({
        evidenceState: "Reproduced regression",
        narrowedClaim: { text, observationIds },
      });
      expect(test.candidate.claim).toBe("Empty input returns null.");
      expect(decision.limitations.join(" ")).toContain("narrowed to the cited executed checks");
      await test.rig.run(test.rig.store.putDecision(test.job.id, decision));
      const json = JSON.parse((await test.render("json")).content) as {
        findings: C.JsonObject[];
      };
      expect((json.findings[0]!.candidate as C.JsonObject).claim).toBe(test.candidate.claim);
      expect((json.findings[0]!.decision as C.JsonObject).narrowedClaim).toMatchObject({ text });
      const markdown = (await test.render("markdown")).content;
      expect(markdown).toContain(text);
      expect(markdown).toContain(
        `Original claim (narrowed to the cited executed checks): ${test.candidate.claim}.`,
      );
    } finally {
      await test.rig.dispose();
    }
  });
  it("a_material_objection_stays_inconclusive_even_with_a_narrowed_claim", async () => {
    const test = await fixture({ registered: true });
    try {
      await test.check(test.job.baseSnapshotId, true, "material-base");
      await test.check(test.job.snapshotId, false, "material-current");
      const observationIds = test.observations.map((observation) => observation.id);
      await test.completeRoles(test.assessment("supports_claim"), {
        objections: [
          {
            claim: "The check setup does not exercise the stated condition.",
            artifactIds: [test.source.id],
            observationIds,
            classification: "material",
          },
        ],
        narrowedClaim: {
          text: "Empty input returns null; expected array.",
          observationIds,
          resolvesObjections: [0],
        },
      });
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.limitations.join(" ")).toContain("not classified scope");
    } finally {
      await test.rig.dispose();
    }
  });
  it.each([
    ["number", "Empty input returns 403."],
    ["path", "Empty input returns null at /api/notes."],
    ["quoted value", 'Empty input returns null with body "granted".'],
  ])("a_narrowed_claim_introducing_a_new_%s_is_rejected", async (kind, text) => {
    const test = await fixture({ registered: true });
    try {
      await test.check(test.job.baseSnapshotId, true, `novel-${kind}-base`);
      await test.check(test.job.snapshotId, false, `novel-${kind}-current`);
      const observationIds = test.observations.map((observation) => observation.id);
      await test.completeRoles(test.assessment("supports_claim"), {
        objections: [
          {
            claim: "The claim states more than the executed check observed.",
            artifactIds: [test.source.id],
            observationIds,
            classification: "scope",
          },
        ],
        narrowedClaim: { text, observationIds, resolvesObjections: [0] },
      });
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.limitations.join(" ")).toContain(`introduces a ${kind}`);
    } finally {
      await test.rig.dispose();
    }
  });
  it("a_narrowed_claim_citing_an_unselected_observation_is_rejected", async () => {
    const test = await fixture({ registered: true });
    try {
      await test.check(test.job.baseSnapshotId, true, "unselected-base");
      await test.check(test.job.snapshotId, false, "unselected-current");
      const observationIds = test.observations.map((observation) => observation.id);
      await test.completeRoles(test.assessment("supports_claim"), {
        objections: [
          {
            claim: "The claim states more than the executed check observed.",
            artifactIds: [test.source.id],
            observationIds,
            classification: "scope",
          },
        ],
        narrowedClaim: {
          text: "Empty input returns null; expected array.",
          observationIds: [...observationIds, decodeObservationId("observation-unselected")],
          resolvesObjections: [0],
        },
      });
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.limitations.join(" ")).toContain(
        "cite only observations named by the supports_claim assessment",
      );
    } finally {
      await test.rig.dispose();
    }
  });
  it("a_scope_objection_without_a_narrowed_claim_remains_blocking", async () => {
    const test = await fixture({ registered: true });
    try {
      await test.check(test.job.baseSnapshotId, true, "unresolved-base");
      await test.check(test.job.snapshotId, false, "unresolved-current");
      const observationIds = test.observations.map((observation) => observation.id);
      await test.completeRoles(test.assessment("supports_claim"), {
        objections: [
          {
            claim: "The claim states more than the executed check observed.",
            artifactIds: [test.source.id],
            observationIds,
            classification: "scope",
          },
        ],
      });
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.limitations.join(" ")).toContain("material objections");
    } finally {
      await test.rig.dispose();
    }
  });
  it("current_only_without_controls_remains_inconclusive_despite_a_verified_new_path", async () => {
    const test = await fixture({
      registered: true,
      newPath: true,
      interpretation: "supports_claim",
    });
    try {
      await test.check(test.job.snapshotId, false, "new-path");
      await test.completeRoles();
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.limitations.join(" ")).toContain("control");
    } finally {
      await test.rig.dispose();
    }
  });
  it("passing_without_specific_disproof_is_not_reproduced", async () => {
    const test = await fixture();
    try {
      await test.check(test.job.snapshotId, true, "passing");
      await test.completeRoles();
      expect((await test.decide()).evidenceState).toBe("Not reproduced");
    } finally {
      await test.rig.dispose();
    }
  });
  it("explicit_bound_passing_disproof_can_contradict_the_claim", async () => {
    const test = await fixture({ interpretation: "specific_disproof" });
    try {
      await test.check(test.job.snapshotId, true, "disproof");
      await test.completeRoles();
      expect((await test.decide()).evidenceState).toBe("Contradicted");
    } finally {
      await test.rig.dispose();
    }
  });
  it("same_focus_contrary_runs_are_retained_and_block_selected_reproduction", async () => {
    const test = await fixture({ registered: true, interpretation: "supports_claim" });
    try {
      await test.check(test.job.baseSnapshotId, true, "repeated-base");
      await test.check(test.job.snapshotId, false, "repeated-failure");
      await test.check(test.job.snapshotId, true, "repeated-pass");
      await test.completeRoles();
      const decision = await test.decide(test.publication, [
        Schema.decodeUnknownSync(C.ObservationId)("observation-repeated-failure"),
      ]);
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.observationIds).toHaveLength(3);
      expect(decision.limitations.join(" ")).toContain("Contrary");
    } finally {
      await test.rig.dispose();
    }
  });
  it.each([false, true])(
    "retained_check_pairs_are_not_discarded_when_selecting_all_is_%s",
    async (selectAll) => {
      const test = await fixture({ registered: true, interpretation: "supports_claim" });
      try {
        await test.check(test.job.baseSnapshotId, true, "first-base");
        await test.check(test.job.snapshotId, false, "first-head");
        await test.check(test.job.baseSnapshotId, true, "later-base");
        await test.check(test.job.snapshotId, false, "later-head");
        const assessment = test.assessment("supports_claim");
        await test.completeRoles({
          ...assessment,
          checks: selectAll ? assessment.checks : assessment.checks.slice(2),
        });
        const decision = await test.decide();
        expect(decision.evidenceState).toBe(selectAll ? "Reproduced regression" : "Inconclusive");
        expect(decision.observationIds).toHaveLength(4);
        if (!selectAll) expect(decision.limitations.join(" ")).toContain("uninterpreted");
      } finally {
        await test.rig.dispose();
      }
    },
  );
  it.each(["claim", "assertion", "file", "case", "result", "observation", "source"])(
    "%s_mismatched_semantic_assessment_is_rejected",
    async (mutation) => {
      const test = await fixture({ registered: true });
      try {
        await test.check(test.job.snapshotId, false, `invalid-${mutation}`);
        const assessment = test.assessment("supports_claim");
        const check = assessment.checks[0]!;
        const invalid =
          mutation === "claim"
            ? { ...assessment, claim: "An unrelated claim" }
            : mutation === "source"
              ? {
                  ...assessment,
                  sourceArtifactIds: [Schema.decodeUnknownSync(C.ArtifactId)("foreign-source")],
                }
              : {
                  ...assessment,
                  checks: [
                    {
                      ...check,
                      ...(mutation === "assertion"
                        ? { assertion: "expect(other()).toBe(true)" }
                        : mutation === "file"
                          ? { file: "check.test.ts" }
                          : mutation === "case"
                            ? { name: "another case" }
                            : mutation === "result"
                              ? {
                                  resultArtifactId: Schema.decodeUnknownSync(C.ArtifactId)(
                                    "foreign-result",
                                  ),
                                }
                              : {
                                  observationId: Schema.decodeUnknownSync(C.ObservationId)(
                                    "foreign-observation",
                                  ),
                                }),
                    },
                  ],
                };
        await test.completeRoles(invalid);
        if (mutation === "file" || mutation === "case") {
          const challenge = (await test.rig.run(test.rig.store.listTasks(test.job.id))).find(
            (task) => task.role === "challenge",
          )!;
          const output = await test.rig.run(
            test.rig.store.getArtifact(Schema.decodeUnknownSync(C.ArtifactId)("output-challenge")),
          );
          await expect(
            test.rig.run(Tools.validateFocusedArtifact(test.rig.store, challenge, output!.content)),
          ).rejects.toMatchObject({
            code: "INVALID_OUTPUT",
            message:
              "The named case or assertion is not unambiguously bound to the witness: file and name must equal exactly one reported test case of the observation.",
          });
        }
        await expect(test.decide()).rejects.toMatchObject({ code: "EVIDENCE_DENIED" });
      } finally {
        await test.rig.dispose();
      }
    },
  );
  it("duplicate_case_names_cannot_select_a_convenient_result", async () => {
    const test = await fixture({ registered: true, interpretation: "supports_claim" });
    try {
      await test.check(test.job.snapshotId, false, "ambiguous", {}, 2);
      await test.completeRoles();
      const task = (await test.rig.run(test.rig.store.listTasks(test.job.id))).find(
        (task) => task.role === "challenge",
      )!;
      const artifact = await test.rig.run(
        test.rig.store.getArtifact(Schema.decodeUnknownSync(C.ArtifactId)("output-challenge")),
      );
      expect(
        (
          await test.rig.run(
            Effect.flip(Tools.validateFocusedArtifact(test.rig.store, task, artifact!.content)),
          )
        ).code,
      ).toBe("SEMANTIC_CASE_AMBIGUOUS");
      await expect(test.decide()).rejects.toMatchObject({ code: "EVIDENCE_DENIED" });
    } finally {
      await test.rig.dispose();
    }
  });
  it("setup_exclusion_cannot_establish_a_requirement_violation", async () => {
    const test = await fixture({
      registered: true,
      newPath: true,
      interpretation: "supports_claim",
    });
    try {
      await test.check(test.job.snapshotId, false, "setup-exclusion", {
        evidence: "inconclusive",
        outcome: "setup_failed",
        limits: ["Import failed before the assertion."],
        tests: {
          ...Result.emptyDetails(),
          setupErrors: ["Cannot find module './fixture'"],
          emptySelection: true,
        },
      });
      // Missing a named case is rejected rather than being promoted by the failed observation envelope.
      await test.completeRoles();
      await expect(test.decide()).rejects.toMatchObject({ code: "EVIDENCE_DENIED" });
    } finally {
      await test.rig.dispose();
    }
  });
  it("registered_documents_reject_duplicate_keys_unsafe_scope_and_bad_utf8", () => {
    const raw =
      '{"version":1,"id":"array","scopePaths":["app.ts"],"expectation":"Return an array."}';
    expect(Policy.decodeRegisteredDocument(Buffer.from(raw))).toEqual({
      version: 1,
      id: "array",
      scopePaths: ["app.ts"],
      expectation: "Return an array.",
    });
    for (const invalid of [
      raw.replace('"id":"array"', '"id":"array","id":"other"'),
      raw.replace('"app.ts"', '"../app.ts"'),
      raw.replace('"app.ts"', '"app.ts","app.ts"'),
      raw.replace('"version":1', '"version":1,"continuing":true'),
      raw.replace('"array"', '" array"'),
    ]) {
      expect(() => Policy.decodeRegisteredDocument(Buffer.from(invalid))).toThrow();
    }
    expect(() => Policy.decodeRegisteredDocument(new Uint8Array([0xc3, 0x28]))).toThrow();
  });
  it("bom_document_bindings_are_frozen_and_scope_is_exact", async () => {
    const rig = await makeReviewRig();
    try {
      const raw =
        '\ufeff{"version":1,"id":"array","scopePaths":["app.ts"],"expectation":"Return an array."}';
      const snapshots = ["document-base", "document-current"].map((id) =>
        Schema.decodeUnknownSync(C.SourceSnapshot)({
          ...rig.snapshot(),
          id,
          headCommit: id,
          files: [
            { path: "requirements.json", digest: hash(raw), mode: 0o100644, kind: "file" },
            { path: "app.ts", digest: hash("source"), mode: 0o100644, kind: "file" },
          ],
        }),
      );
      for (const snapshot of snapshots) await rig.run(rig.store.putSnapshot(snapshot));
      const ref = {
        id: "array",
        source: "registered-source",
        revision: "document-current",
        digest: hash(raw),
        text: raw,
      };
      const job = Schema.decodeUnknownSync(C.ReviewJob)({
        ...rig.job(),
        snapshotId: "document-current",
        baseSnapshotId: "document-base",
        input: { ...rig.job().input, requirements: [ref] },
      });
      await rig.accept(job, "owner", "key", "digest");
      let registrationPath = "requirements.json";
      const external = Layer.mergeAll(
        Layer.succeed(Policy.RegisteredRequirementSources, {
          resolve: () => Effect.succeed({ path: registrationPath, registrationVersion: 1 }),
        }),
        Layer.succeed(Source.SourceAccess, {
          search: () =>
            Effect.fail(
              new C.ReviewError({ code: "unused", message: "Unused", field: null, retry: "none" }),
            ),
          read: (snapshotId, path) =>
            Effect.gen(function* () {
              const content = { path, text: raw };
              const artifact = {
                id: Schema.decodeUnknownSync(C.ArtifactId)(`document-${snapshotId}`),
                reviewId: null,
                snapshotId,
                kind: "source",
                content,
                digest: hash(JSON.stringify(content)),
              };
              yield* rig.store.putArtifact(artifact);
              return artifact;
            }),
        }),
      );
      await rig.run(Policy.freezeRequirements(job).pipe(Effect.provide(external)));
      registrationPath = "different.json";
      const applicability = await rig.run(
        Effect.gen(function* () {
          const verification = yield* Policy.RequirementVerification;
          return yield* verification.verify(job, ref);
        }).pipe(Effect.provide(Policy.requirementVerificationLayer), Effect.provide(external)),
      );
      expect(applicability).toMatchObject({
        state: "continuing",
        base: { snapshotId: "document-base", scopePaths: ["app.ts"] },
        submitted: { snapshotId: "document-current", scopePaths: ["app.ts"] },
      });
      expect(
        (await rig.events(job.id)).filter((event) => event.type === "requirement.bound"),
      ).toHaveLength(1);
      expect(
        (await rig.run(rig.store.listDispatches(job.id))).filter(
          (dispatch) => dispatch.state === "pending",
        ),
      ).toHaveLength(1);
    } finally {
      await rig.dispose();
    }
  });
  it("base_pass_head_fail_needs_continuing_requirement", async () => {
    const test = await fixture({ conflict: true });
    try {
      await test.check(test.job.baseSnapshotId, true, "base-pass");
      await test.check(test.job.snapshotId, false, "head-fail");
      await test.completeRoles();
      const decision = await test.decide();
      expect(decision.evidenceState).toBe("Inconclusive");
      expect(decision.limitations.join(" ")).toContain("obligation");
    } finally {
      await test.rig.dispose();
    }
  });
  it("foreign_observation_cannot_be_selected_for_a_real_candidate", async () => {
    const test = await fixture();
    try {
      await test.completeRoles();
      expect(
        (
          await test.rig.run(
            Effect.flip(
              Effect.gen(function* () {
                const policy = yield* Policy.EvidencePolicy;
                return yield* policy.decide(
                  test.candidate,
                  [Schema.decodeUnknownSync(C.ObservationId)("foreign")],
                  ["array"],
                );
              }).pipe(
                Effect.provide(Policy.layer),
                Effect.provideService(Policy.RequirementVerification, {
                  verify: () => Effect.succeed({ state: "submitted" as const, reason: "Manual" }),
                }),
                Effect.provideService(Policy.EvidenceReview, { reviewId: test.job.id }),
              ),
            ),
          )
        ).code,
      ).toBe("EVIDENCE_DENIED");
    } finally {
      await test.rig.dispose();
    }
  });
  it("weak_source_evidence_can_have_high_potential_impact", async () => {
    const test = await fixture({ impact: "high" });
    try {
      await test.completeRoles();
      expect(await test.decide()).toMatchObject({
        evidenceState: "Supported by source evidence",
        severity: "high",
      });
    } finally {
      await test.rig.dispose();
    }
  });
  it("absent_impact_assessment_is_unknown", async () => {
    const test = await fixture();
    try {
      await test.completeRoles();
      expect((await test.decide()).severity).toBe("unknown");
    } finally {
      await test.rig.dispose();
    }
  });
});

describe("challenge evidence references", () => {
  it("accepts granted check-source and check-result objection references", async () => {
    const test = await fixture({ registered: true });
    try {
      const observation = await test.check(test.job.snapshotId, false, "objection-check");
      await test.completeRoles(undefined, {
        objections: [
          {
            claim: "The executed check contradicts the stated expectation.",
            artifactIds: [
              decodeArtifactId(`check-source-${observation.request.checkId}`),
              observation.resultArtifactId!,
            ],
            observationIds: [observation.id],
          },
        ],
      });
      expect(await test.validateChallenge()).toMatchObject({ _tag: "Success" });
    } finally {
      await test.rig.dispose();
    }
  });

  it("names a check artifact from another review", async () => {
    const test = await fixture({ registered: true });
    try {
      const otherReviewId = decodeReviewId("other-review");
      const otherJob = decodeReviewJob({
        ...test.job,
        id: otherReviewId,
      });
      await test.rig.accept(otherJob, "other", "other", "digest");
      const foreign = decodeArtifactId("check-result-other-review");
      await test.rig.run(
        test.rig.store.putArtifact({
          id: foreign,
          reviewId: otherReviewId,
          snapshotId: test.job.snapshotId,
          kind: "check-result",
          content: {},
          digest: "foreign",
        }),
      );
      await test.completeRoles(undefined, {
        objections: [
          {
            claim: "A foreign check supposedly contradicts the claim.",
            artifactIds: [foreign],
            observationIds: [],
          },
        ],
      });
      expect(await test.validateChallenge()).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "INVALID_OUTPUT",
          message: "The check artifact belongs to another review.",
        },
      });
    } finally {
      await test.rig.dispose();
    }
  });

  it("names an ungranted artifact", async () => {
    const test = await fixture({ registered: true });
    try {
      const ungranted = decodeArtifactId("ungranted-source");
      await test.rig.run(
        test.rig.store.putArtifact({
          id: ungranted,
          reviewId: null,
          snapshotId: test.job.snapshotId,
          kind: "source",
          content: { path: "app.ts", text: "export const empty = () => null;\n" },
          digest: hash(
            JSON.stringify({ path: "app.ts", text: "export const empty = () => null;\n" }),
          ),
        }),
      );
      await test.completeRoles(undefined, {
        objections: [
          {
            claim: "An ungranted source supposedly contradicts the claim.",
            artifactIds: [ungranted],
            observationIds: [],
          },
        ],
      });
      expect(await test.validateChallenge()).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "INVALID_OUTPUT",
          message: "The artifact is not granted to this task.",
        },
      });
    } finally {
      await test.rig.dispose();
    }
  });

  it("names a tampered snapshot source", async () => {
    const test = await fixture({ registered: true });
    try {
      const tampered = decodeArtifactId("tampered-source");
      const content = { path: "app.ts", text: "export const empty = () => [];\n" };
      await test.rig.run(
        test.rig.store.putArtifact({
          id: tampered,
          reviewId: null,
          snapshotId: test.job.snapshotId,
          kind: "source",
          content,
          digest: hash(JSON.stringify(content)),
        }),
      );
      await test.completeRoles(undefined, {
        extraContextArtifactIds: [tampered],
        objections: [
          {
            claim: "A changed source supposedly contradicts the claim.",
            artifactIds: [tampered],
            observationIds: [],
          },
        ],
      });
      expect(await test.validateChallenge()).toMatchObject({
        _tag: "Failure",
        failure: {
          code: "INVALID_OUTPUT",
          message: "The snapshot source digest does not match.",
        },
      });
    } finally {
      await test.rig.dispose();
    }
  });

  it.each(["sourceArtifactIds", "expectationSourceArtifactIds"] as const)(
    "repository-source-only %s still rejects check artifacts",
    async (field) => {
      const test = await fixture({ registered: true, interpretation: "supports_claim" });
      try {
        const observation = await test.check(
          test.job.snapshotId,
          false,
          `strict-${field}`,
          {},
          1,
          ["array"],
          true,
        );
        const base = test.assessment("supports_claim");
        const check = base.checks[0]!;
        const assessment: C.SemanticAssessment =
          field === "sourceArtifactIds"
            ? { ...base, sourceArtifactIds: [observation.resultArtifactId!] }
            : {
                ...base,
                controls: {
                  positive: {
                    ...check,
                    name: "known array passes oracle",
                    assertion: "expect([]).toEqual([])",
                    inputs: "A known conforming array",
                    setup: "A synthetic return value",
                    expected: "The oracle accepts an array",
                    expectationSourceArtifactIds: [observation.resultArtifactId!],
                  },
                  negative: {
                    ...check,
                    name: "known null is detected",
                    assertion: "expect(() => expect(null).toEqual([])).toThrow()",
                    inputs: "A known violating null",
                    setup: "A synthetic violating result",
                    expected: "The oracle detects null",
                    expectationSourceArtifactIds: [test.source.id],
                  },
                },
              };
        await test.completeRoles(assessment);
        expect(await test.validateChallenge()).toMatchObject({
          _tag: "Failure",
          failure: {
            code: "INVALID_OUTPUT",
            message: "The artifact kind is not allowed for this field.",
          },
        });
      } finally {
        await test.rig.dispose();
      }
    },
  );
});
