import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as C from "@t3tools/contracts";
import * as Policy from "./EvidencePolicy.ts";
import * as Source from "./SourceAccess.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Result from "./worker/VitestResult.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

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
  options: { impact?: "high" | "low"; conflict?: boolean; challenge?: boolean } = {},
) => {
  const rig = await makeReviewRig();
  const text = "export const empty = () => null;\n";
  const snapshots = ["base", "current"].map((id) =>
    Schema.decodeUnknownSync(C.SourceSnapshot)({
      ...rig.snapshot(),
      id,
      baseCommit: "base-commit",
      headCommit: id === "base" ? "base-commit" : "head-commit",
      files: [{ path: "app.ts", digest: hash(text), mode: 0o100644, kind: "file" }],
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
          source: "manual",
          revision: "head-commit",
          digest: hash("Return an array."),
          text: "Return an array.",
        },
      ],
    },
  });
  await rig.accept(job, "owner", "key", "digest");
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
    type: "production_defect",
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
  ) => {
    const content = {
      path: "check.test.ts",
      text: "import { expect, test } from 'vitest'; test('empty returns array', () => expect(empty()).toEqual([]));",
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
      assertionRequirementIds: ["array"],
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
      numTotalTests: 1,
      numPassedTests: passed ? 1 : 0,
      numFailedTests: passed ? 0 : 1,
      numPendingTests: 0,
      numTodoTests: 0,
      testResults: [
        {
          name: "/job/check.test.ts",
          status: passed ? "passed" : "failed",
          message: "",
          assertionResults: [
            {
              title: "empty returns array",
              fullName: "empty returns array",
              ancestorTitles: [],
              status: passed ? "passed" : "failed",
              failureMessages: passed ? [] : ["expected null to deeply equal []"],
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
      return {
        phase: name,
        handle: `isolated-${suffix}-${name}`,
        termination: "exited",
        exitCode: name === "preparation" || passed ? 0 : 1,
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
      truncated: false,
    });
    await rig.run(rig.store.putObservation(job.id, observation));
    observations.push(observation);
    return observation;
  };
  const completeRoles = async () => {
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
        Schema.decodeUnknownSync(C.ArtifactId)("output-investigation"),
        ...observations.flatMap((item) => [
          item.resultArtifactId!,
          Schema.decodeUnknownSync(C.ArtifactId)(`check-request-${item.request.checkId}`),
        ]),
      ],
    });
    await rig.run(rig.store.putTask(challenge));
    await rig.run(Tools.bindTaskFocus(rig.store, challenge, [candidate.id]));
    await putOutput(challenge, {
      role: "challenge",
      findingId: candidate.id,
      objections: options.challenge
        ? [
            {
              claim: "The fixture does not exercise the stated condition.",
              artifactIds: [source.id],
              observationIds: observations.map((item) => item.id),
            },
          ]
        : [],
    });
  };
  const decide = (
    applicability: Policy.RequirementApplicability = {
      state: "submitted",
      reason: "Manual expectation has no recorded history.",
    },
    observationIds = observations.map((item) => item.id),
  ) =>
    rig.run(
      Effect.gen(function* () {
        const policy = yield* Policy.EvidencePolicy;
        return yield* policy.decide(candidate, observationIds, ["array"]);
      }).pipe(
        Effect.provide(Policy.layer),
        Effect.provideService(Policy.RequirementVerification, {
          verify: () => Effect.succeed(applicability),
        }),
        Effect.provideService(Policy.EvidenceReview, { reviewId: job.id }),
      ),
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
    decide,
  };
};

describe("evidence meanings", () => {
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
  it("registered_document_bindings_are_frozen_and_scope_is_exact", async () => {
    const rig = await makeReviewRig();
    try {
      const raw =
        '{"version":1,"id":"array","scopePaths":["app.ts"],"expectation":"Return an array."}';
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
