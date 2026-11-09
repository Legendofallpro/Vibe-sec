import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema } from "effect";
import * as Policy from "../EvidencePolicy.ts";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as Challenge from "./RequirementChallenge.ts";
import * as Intervention from "./TestIntervention.ts";
import * as Investigator from "./ProtectionInvestigator.ts";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeSnapshotId = Schema.decodeUnknownSync(C.SnapshotId);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeJob = Schema.decodeUnknownSync(C.ReviewJob);
const currentSnapshotId = decodeSnapshotId("current");
const decodeCandidate = Schema.decodeUnknownSync(C.Candidate);
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const decodeVariant = Schema.decodeUnknownSync(C.ManagedTestVariant);
const decodeObservation = Schema.decodeUnknownSync(C.CheckObservation);
const production =
  "export const cancel = (actor, appointment) => actor.id === appointment.patientId;\n";
const currentTest =
  "test('cancels another patient booking', () => expect(cancel({id:'patient-2'}, booking)).toBe(false));\n";
const oldTest =
  "test('cancels another patient booking', () => expect(() => cancel({id:'patient-2'}, booking)).toThrow());\n";

type Status = "passed" | "failed" | "setup_failed";
interface FixtureOptions {
  readonly candidateType?: C.Candidate["type"];
  readonly edits?: number;
  readonly withProductionVariant?: boolean;
  readonly productionVariantIds?: ReadonlyArray<C.ArtifactId>;
  readonly scenarios?: Readonly<Record<string, Status>>;
  readonly applicability?: Policy.RequirementApplicability;
}

const binding: Policy.DocumentBinding = {
  snapshotId: C.SnapshotId.make("current"),
  sourceArtifactId: C.ArtifactId.make("requirement-current"),
  path: "requirements.json",
  fileDigest: hash("Cancel only own booking"),
  revision: "current",
  scopePaths: ["src/app.ts"],
};
const continuing: Policy.RequirementApplicability = {
  state: "continuing",
  reason: "The same scoped obligation is published at both captured commits.",
  base: binding,
  submitted: binding,
};
const intendedChange: Policy.RequirementApplicability = {
  state: "current",
  reason: "The submitted obligation changed its publication.",
  submitted: binding,
  base: { state: "changed", reason: "The base document changed its publication." },
  baseInapplicability: null,
};

const setup = async (options: FixtureOptions = {}) => {
  const rig = await makeReviewRig();
  const files = [
    { path: "src/app.ts", digest: hash(production), mode: 0o100644, kind: "file" },
    { path: "test/app.test.ts", digest: hash(currentTest), mode: 0o100644, kind: "file" },
  ];
  const snapshots = ["base", "current"].map((id) =>
    decodeSnapshot({ ...rig.snapshot(), id, headCommit: id, files }),
  );
  for (const snapshot of snapshots) await rig.run(rig.store.putSnapshot(snapshot));
  const job = decodeJob({
    ...rig.job(),
    snapshotId: "current",
    baseSnapshotId: "base",
    input: {
      ...rig.job().input,
      requirements: [
        {
          id: "R1",
          source: "manual",
          revision: "current",
          digest: hash("Cancel only own booking"),
          text: "Cancel only own booking",
        },
      ],
    },
  });
  await rig.accept(job, "owner", "key", "digest");
  const sourceId = C.ArtifactId.make("source-current");
  await rig.run(
    rig.store.putArtifact({
      id: sourceId,
      reviewId: null,
      snapshotId: currentSnapshotId,
      kind: "source",
      content: { path: "src/app.ts", text: production },
      digest: hash(JSON.stringify({ path: "src/app.ts", text: production })),
    }),
  );
  const candidate = decodeCandidate({
    id: "candidate",
    type: options.candidateType ?? "production_defect",
    claim: "A patient can cancel another patient's booking.",
    conditions: "A different patient cancels a booking.",
    expected: "The cancellation is refused.",
    path: "src/app.ts",
    line: 1,
    requirementIds: ["R1"],
    sourceArtifactIds: [sourceId],
  });
  await rig.run(rig.store.putCandidate(job.id, candidate));
  const submittedDigest = Intervention.productionDigest(snapshots[1]!);
  const variants =
    options.productionVariantIds ??
    (options.withProductionVariant ? [C.ArtifactId.make("production-variant")] : []);
  const edits: Investigator.RecordedTestEdit[] = [];
  for (let index = 0; index < (options.edits ?? 1); index++) {
    const patchId = C.ArtifactId.make(`patch-${index}`);
    const patch = {
      version: 1,
      productionDigest: submittedDigest,
      changes: [{ path: "test/app.test.ts", text: `${oldTest}// intervention ${index}\n` }],
    };
    await rig.run(
      rig.store.putArtifact({
        id: patchId,
        reviewId: job.id,
        snapshotId: currentSnapshotId,
        kind: "test-intervention-patch",
        content: decodeJsonObject(patch),
        digest: Result.digest(Result.canonicalJson(patch)),
      }),
    );
    edits.push({
      patchArtifactId: patchId,
      testArtifactId: C.ArtifactId.make("test-current"),
      witnessArtifactId: variants.length > 0 ? C.ArtifactId.make("test-witness") : null,
      productionVariantArtifactIds: variants,
    });
  }
  const counters = {
    calls: 0,
    interventions: new Set<string>(),
    productionVariantCalls: 0,
    submittedProductionCalls: 0,
  };
  let sequence = 0;
  const worker: Investigator.ProtectionWorker["Service"] = {
    run: (input) =>
      Effect.sync(() => {
        counters.calls++;
        if (input.productionVariantArtifactId) counters.productionVariantCalls++;
        else counters.submittedProductionCalls++;
        if (input.interventionArtifactId) counters.interventions.add(input.interventionArtifactId);
        const key = `${input.testArtifactId}|${input.interventionArtifactId ?? "-"}|${input.productionVariantArtifactId ?? "-"}`;
        const status = options.scenarios?.[key] ?? "setup_failed";
        const failed = status === "failed";
        const setupFailed = status === "setup_failed";
        const tests: Result.TestDetails = {
          executed: setupFailed ? 0 : 1,
          passed: status === "passed" ? 1 : 0,
          failed: failed ? 1 : 0,
          setupErrors: setupFailed ? ["Cannot find module './fixture'"] : [],
          runtimeErrors: [],
          emptySelection: setupFailed,
          tests: setupFailed
            ? []
            : [
                {
                  file: "/job/test/app.test.ts",
                  name: "cancels another patient booking",
                  status: failed ? "failed" : "passed",
                  durationMs: 1,
                  failureMessages: failed ? ["expected Forbidden"] : [],
                },
              ],
        };
        const checkId = `check-${++sequence}`;
        return {
          observation: decodeObservation({
            id: `observation-${sequence}`,
            request: {
              taskId: input.taskId,
              snapshotId: input.snapshotId,
              checkId,
              sourceArtifactId: input.testArtifactId,
              variantArtifactId: input.interventionArtifactId,
              assertionRequirementIds: input.assertionRequirementIds,
              profile: "vitest",
              targetId: null,
            },
            outcome: setupFailed ? "setup_failed" : "completed",
            exitCode: setupFailed ? null : failed ? 1 : 0,
            resultArtifactId: `check-result-${sequence}`,
            environmentDigest: "environment",
            truncated: false,
          }),
          tests,
          productionDigest: input.productionVariantArtifactId ? "variant-digest" : submittedDigest,
        } satisfies Investigator.ProtectionObservation;
      }),
  };
  const applicability = options.applicability ?? continuing;
  const runInvestigation = () =>
    rig.run(
      Effect.gen(function* () {
        const service = yield* Investigator.ProtectionInvestigator;
        return yield* service.investigate(candidate, currentSnapshotId, job.profile.limits);
      }).pipe(
        Effect.provide(
          Investigator.layer.pipe(
            Layer.provide(Challenge.layer),
            Layer.provide(Intervention.layer),
          ),
        ),
        Effect.provideService(Store.ReviewStore, rig.store),
        Effect.provideService(Challenge.ProtectionReview, {
          reviewId: job.id,
          taskId: C.TaskId.make("protection-task"),
        }),
        Effect.provideService(Policy.RequirementVerification, {
          verify: () => Effect.succeed(applicability),
        }),
        Effect.provideService(Investigator.ProtectionWorker, worker),
        Effect.provideService(Investigator.RecordedTestEdits, {
          list: () => Effect.succeed(edits),
        }),
      ),
    );
  return { rig, job, candidate, edits, counters, submittedDigest, runInvestigation };
};

it("actor_only_intervention_exposes_same_defect", async () => {
  const fixture = await setup({
    scenarios: { "test-current|test-intervention-patch-0|-": "failed" },
  });
  try {
    const result = await fixture.runInvestigation();
    expect(result.kind).toBe("current_defect");
    expect(result.scenario).toBe("cancels another patient booking");
    expect(result.observationIds).toHaveLength(1);
    expect(result.interventionArtifactIds).toHaveLength(1);
    expect(result.limitations.join(" ")).toContain("minimality");
    expect(fixture.counters.interventions.size).toBe(1);
  } finally {
    await fixture.rig.dispose();
  }
});

it("production_correct_protection_loss_is_separate", async () => {
  const fixture = await setup({
    candidateType: "test_protection_loss",
    withProductionVariant: true,
    scenarios: {
      "test-current|test-intervention-patch-0|-": "passed",
      "test-witness|-|-": "passed",
      "test-witness|-|production-variant": "failed",
      "test-current|-|production-variant": "passed",
      "test-current|test-intervention-patch-0|production-variant": "failed",
    },
  });
  try {
    const result = await fixture.runInvestigation();
    expect(result.kind).toBe("protection_only");
    expect(result.kind).not.toBe("current_defect");
    expect(result.observationIds).toHaveLength(5);
    expect(result.interventionArtifactIds).toHaveLength(1);
    expect(result.limitations.join(" ")).toContain("minimality");
  } finally {
    await fixture.rig.dispose();
  }
});

it("protection_only_established_with_negative_control", async () => {
  const fixture = await setup({
    candidateType: "test_protection_loss",
    withProductionVariant: true,
    scenarios: {
      // Negative control: both checks pass on the unchanged submitted production.
      "test-current|test-intervention-patch-0|-": "passed",
      "test-witness|-|-": "passed",
      // The witness detects the recorded violating production; the weakened check does not.
      "test-witness|-|production-variant": "failed",
      "test-current|-|production-variant": "passed",
      "test-current|test-intervention-patch-0|production-variant": "failed",
    },
  });
  try {
    const result = await fixture.runInvestigation();
    expect(result.kind).toBe("protection_only");
    expect(result.observationIds).toHaveLength(5);
    expect(fixture.counters.submittedProductionCalls).toBe(2);
    expect(fixture.counters.productionVariantCalls).toBe(3);
    expect(fixture.counters.calls).toBe(5);
  } finally {
    await fixture.rig.dispose();
  }
});

it("protection_only_established_with_mutant_and_negative_control", async () => {
  const first = C.ArtifactId.make("mutant-one");
  const second = C.ArtifactId.make("mutant-two");
  const fixture = await setup({
    candidateType: "test_protection_loss",
    productionVariantIds: [first, second],
    scenarios: {
      // The unmodified production passes the submitted-before and weakened head checks.
      "test-current|test-intervention-patch-0|-": "passed",
      "test-witness|-|-": "passed",
      // The first mutant survives the base tests; the second is killed by them.
      "test-witness|-|mutant-one": "passed",
      "test-witness|-|mutant-two": "failed",
      "test-current|-|mutant-two": "passed",
      "test-current|test-intervention-patch-0|mutant-two": "failed",
    },
  });
  try {
    const result = await fixture.runInvestigation();
    expect(result.kind).toBe("protection_only");
    expect(result.observationIds).toHaveLength(6);
    expect(fixture.counters.submittedProductionCalls).toBe(2);
    expect(fixture.counters.productionVariantCalls).toBe(4);
    expect(fixture.counters.calls).toBe(6);
    expect(result.limitations.join(" ")).toContain("not killed by the submitted-before tests");
  } finally {
    await fixture.rig.dispose();
  }
});

it("mutant_not_killed_by_base_tests_is_rejected", async () => {
  const fixture = await setup({
    candidateType: "test_protection_loss",
    productionVariantIds: [C.ArtifactId.make("surviving-mutant")],
    scenarios: {
      "test-current|test-intervention-patch-0|-": "passed",
      "test-witness|-|-": "passed",
      // The submitted-before test passes on the mutant, so it does not violate the rule.
      "test-witness|-|surviving-mutant": "passed",
    },
  });
  try {
    const result = await fixture.runInvestigation();
    expect(result.kind).toBe("inconclusive");
    expect(result.kind).not.toBe("protection_only");
    expect(result.observationIds).toHaveLength(3);
    expect(fixture.counters.calls).toBe(3);
    expect(result.limitations.join(" ")).toContain("not killed by the submitted-before tests");
  } finally {
    await fixture.rig.dispose();
  }
});

it("intended_policy_change_is_not_regression", async () => {
  const fixture = await setup({
    applicability: intendedChange,
    scenarios: { "test-current|test-intervention-patch-0|-": "failed" },
  });
  try {
    const result = await fixture.runInvestigation();
    expect(result.kind).toBe("inconclusive");
    expect(result.observationIds).toHaveLength(0);
    expect(result.limitations.join(" ")).toContain("intended");
    expect(fixture.counters.calls).toBe(0);
  } finally {
    await fixture.rig.dispose();
  }
});

it("equivalent_helper_retains_protection", async () => {
  const fixture = await setup({
    candidateType: "test_protection_loss",
    withProductionVariant: true,
    scenarios: {
      "test-current|test-intervention-patch-0|-": "passed",
      "test-witness|-|-": "passed",
      "test-witness|-|production-variant": "failed",
      "test-current|-|production-variant": "failed",
    },
  });
  try {
    const result = await fixture.runInvestigation();
    expect(result.kind).toBe("inconclusive");
    expect(result.kind).not.toBe("protection_only");
    expect(result.limitations.join(" ")).toContain("protection is retained");
  } finally {
    await fixture.rig.dispose();
  }
});

it("incompatible_old_test_is_inconclusive", async () => {
  const fixture = await setup({
    candidateType: "test_protection_loss",
    scenarios: { "test-current|test-intervention-patch-0|-": "setup_failed" },
  });
  try {
    const result = await fixture.runInvestigation();
    expect(result.kind).toBe("inconclusive");
    expect(result.observationIds).toHaveLength(1);
    expect(result.limitations.join(" ")).toContain("Cannot find module");
  } finally {
    await fixture.rig.dispose();
  }
});

it("eight_interventions_are_the_limit", async () => {
  const fixture = await setup({
    candidateType: "test_protection_loss",
    edits: 12,
    scenarios: Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        `test-current|test-intervention-patch-${index}|-`,
        "passed" as const,
      ]),
    ),
  });
  try {
    const result = await fixture.runInvestigation();
    const interventionCount = fixture.counters.interventions.size;
    expect(interventionCount).toBeLessThanOrEqual(8);
    expect(interventionCount).toBe(8);
    expect(result.kind).toBe("inconclusive");
    const variantId = decodeArtifactId([...fixture.counters.interventions][0]!);
    const artifact = await fixture.rig.run(fixture.rig.store.getArtifact(variantId));
    const variant = decodeVariant(artifact!.content);
    expect(variant.productionDigest).toBe(fixture.submittedDigest);
    expect(fixture.counters.calls).toBe(8);
  } finally {
    await fixture.rig.dispose();
  }
});
