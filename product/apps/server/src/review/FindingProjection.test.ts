import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as C from "@t3tools/contracts";
import * as Store from "./ReviewStore.ts";
import * as Projection from "./FindingProjection.ts";
import * as Protection from "./specialist/ProtectionInvestigator.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";
import { runMigrations } from "../persistence/Migrations.ts";
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeCandidate = Schema.decodeUnknownSync(C.Candidate);
const decodeReviewId = Schema.decodeUnknownSync(C.ReviewId);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeObservation = Schema.decodeUnknownSync(C.CheckObservation);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeSnapshotId = Schema.decodeUnknownSync(C.SnapshotId);
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const testLayer = Projection.layer.pipe(
  Layer.provideMerge(Store.layer),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);
const setup = Effect.fnUntraced(function* () {
  const fixtures = yield* Effect.acquireRelease(
    Effect.promise(() => makeReviewRig()),
    (rig) => Effect.promise(rig.dispose),
  );
  yield* runMigrations();
  const store = yield* Store.ReviewStore;
  const projection = yield* Projection.FindingProjection;
  const run = <A, E>(effect: Effect.Effect<A, E>) => effect;
  const snapshot = (id: string, changes: Partial<C.SourceSnapshot> = {}) =>
    decodeSnapshot({
      ...fixtures.snapshot(),
      id,
      files: [
        { path: "src.ts", digest: "source", kind: "file", mode: 420 },
        { path: "caller.ts", digest: "caller", kind: "file", mode: 420 },
      ],
      ...changes,
    });
  const publish = Effect.fnUntraced(function* (
    name: string,
    snap = snapshot(name),
    changes: { readonly [K in keyof C.Candidate]?: C.Candidate[K] | undefined } = {},
    state: C.EvidenceState = "Supported by source evidence",
  ) {
    yield* store.putSnapshot(snap);
    const job = {
      ...fixtures.job(),
      id: decodeReviewId(`review-${name}`),
      snapshotId: snap.id,
      baseSnapshotId: snap.id,
    };
    yield* store.accept(job, "principal", name, name);
    const raw: Record<string, unknown> = {
      id: `candidate-${name}`,
      type: "production_defect",
      claim: "A model title",
      conditions: "empty input",
      expected: "reject",
      path: "src.ts",
      semanticLocation: "parse/input-validation",
      line: 1,
      requirementIds: [],
      sourceArtifactIds: [],
      ...changes,
    };
    if (raw.semanticLocation === undefined) delete raw.semanticLocation;
    const candidate = decodeCandidate(raw);
    yield* store.putCandidate(job.id, candidate);
    const artifactId = decodeArtifactId(`artifact-${name}`);
    yield* store.putArtifact({
      id: artifactId,
      reviewId: job.id,
      snapshotId: snap.id,
      kind: "fixture",
      content: {},
      digest: "fixture",
    });
    const task = decodeTask({
      id: `task-${name}`,
      reviewId: job.id,
      snapshotId: snap.id,
      role: "investigation",
      route: job.profile.routes.investigation,
      remaining: job.profile.limits,
      contextArtifactIds: [artifactId],
    });
    yield* store.putTask(task);
    const observation = decodeObservation({
      id: `observation-${name}`,
      request: {
        taskId: task.id,
        snapshotId: snap.id,
        checkId: `check-${name}`,
        sourceArtifactId: artifactId,
        variantArtifactId: null,
        profile: "vitest",
        targetId: null,
        assertionRequirementIds: [],
      },
      outcome: "completed",
      exitCode: 0,
      resultArtifactId: artifactId,
      environmentDigest: "environment",
      truncated: false,
    });
    yield* store.putObservation(job.id, observation);
    yield* store.putDecision(job.id, {
      findingId: candidate.id,
      type: candidate.type,
      severity: "high",
      evidenceState: state,
      requirementIds: [],
      observationIds: [observation.id],
      limitations: [],
    });
    return { job, candidate, snap, observation };
  });
  const apply = (
    entry: { job: C.ReviewJob; snap: C.SourceSnapshot; observation: C.CheckObservation },
    target = entry.snap.id,
  ) => projection.apply(entry.job.id, target, [entry.observation.id]);
  return { store, projection, run, snapshot, publish, apply };
});
it.effect("late_result_is_historical", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const old = yield* r.publish("old");
    const current = r.snapshot("new", { configDigest: "changed" });
    yield* r.run(r.store.putSnapshot(current));
    const [view] = yield* r.apply(old, current.id);
    expect(view!.applicability).toBe("historical");
    expect(view!.currentObservationIds).not.toContain(old.observation.id);
    expect(view!.currentDecision).toBeNull();
    expect(yield* r.store.listObservations(old.job.id)).toEqual([old.observation]);
    expect(view!.revisions[0]!.snapshotId).toBe(old.snap.id);
  }).pipe(Effect.provide(testLayer)),
);
it.effect("equivalent_staging_preserves_evidence", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const original = yield* r.publish("saved");
    const staged = r.snapshot("staged", {
      root: "/different/staging-root",
      headCommit: "staged-head",
      files: original.snap.files.toReversed(),
    });
    yield* r.run(r.store.putSnapshot(staged));
    const [view] = yield* r.apply(original, staged.id);
    expect(view!.applicability).toBe("current");
    expect(view!.currentObservationIds).toEqual([original.observation.id]);
  }).pipe(Effect.provide(testLayer)),
);
it.effect.each(["caller", "requirements", "dependencies", "configuration"])(
  "unchanged_file_changed_%s_invalidates",
  (input) =>
    Effect.gen(function* () {
      const r = yield* setup();
      const original = yield* r.publish("old");
      const changes =
        input === "requirements"
          ? { requirementsDigest: "changed" }
          : input === "configuration"
            ? { configDigest: "changed" }
            : {
                files:
                  input === "caller"
                    ? original.snap.files.map((file: (typeof original.snap.files)[number]) =>
                        file.path === "caller.ts" ? { ...file, digest: "changed" } : file,
                      )
                    : [
                        ...original.snap.files,
                        {
                          path: "pnpm-lock.yaml",
                          digest: "changed",
                          kind: "file" as const,
                          mode: 420,
                        },
                      ],
              };
      const current = r.snapshot("new", changes);
      yield* r.run(r.store.putSnapshot(current));
      const [view] = yield* r.apply(original, current.id);
      expect(view!.applicability).toBe("historical");
    }).pipe(Effect.provide(testLayer)),
);
it.effect("line_shift_keeps_identity", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const first = (yield* r.apply(yield* r.publish("first")))[0]!;
    const second = (yield* r.apply(
      yield* r.publish("second", r.snapshot("second"), { line: 90, claim: "Rewritten title" }),
    ))[0]!;
    expect(second.id).toBe(first.id);
    expect(second.revisions).toHaveLength(2);
    expect(
      (yield* r.apply(
        yield* r.publish("second", r.snapshot("second"), { line: 90, claim: "Rewritten title" }),
      ))[0]!.revisions,
    ).toHaveLength(2);
  }).pipe(Effect.provide(testLayer)),
);
it.effect("reclassification_preserves_prior_decision", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const first = (yield* r.apply(yield* r.publish("first")))[0]!;
    const second = (yield* r.apply(
      yield* r.publish(
        "second",
        r.snapshot("second"),
        { type: "test_protection_loss" },
        "Inconclusive",
      ),
    ))[0]!;
    const corrected = yield* r.run(
      r.projection.correct(
        second.id,
        "Attribution was unsupported",
        second.revisions.at(-1)!.observationIds,
      ),
    );
    expect(corrected.revisions[0]!.decision.type).toBe("production_defect");
    expect(corrected.revisions.at(-1)!.decision.type).toBe("test_protection_loss");
    expect(corrected.revisions.at(-1)!.reason).toBe("Attribution was unsupported");
    expect(corrected.id).toBe(first.id);
  }).pipe(Effect.provide(testLayer)),
);
it.effect("dismissal_is_not_contradiction", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const view = (yield* r.apply(yield* r.publish("first")))[0]!;
    const dismissed = yield* r.run(r.projection.setDismissed(view.id, true));
    expect(dismissed.dismissed).toBe(true);
    expect(dismissed.revisions.at(-1)!.decision.evidenceState).toBe("Supported by source evidence");
    expect((yield* r.run(r.projection.setDismissed(view.id, false))).dismissed).toBe(false);
  }).pipe(Effect.provide(testLayer)),
);
it.effect("unknown inputs cannot establish current applicability", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const view = (yield* r.apply(yield* r.publish("first")))[0]!;
    expect(
      yield* r.run(r.projection.assessApplicability(view.id, decodeSnapshotId("missing"))),
    ).toBe("unknown");
  }).pipe(Effect.provide(testLayer)),
);
it.effect("uncertain semantic matches stay separate and related", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const first = (yield* r.apply(
      yield* r.publish("first", r.snapshot("first"), { semanticLocation: undefined }),
    ))[0]!;
    const second = (yield* r.apply(
      yield* r.publish("second", r.snapshot("second"), { semanticLocation: undefined }),
    ))[0]!;
    expect(second.id).not.toBe(first.id);
    expect(second.relatedFindingIds).toContain(first.id);
  }).pipe(Effect.provide(testLayer)),
);
it.effect("shared_semantic_location_links_without_requirement_overlap", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const firstEntry = yield* r.publish("first", r.snapshot("first"), {
      requirementIds: ["requirement-a"],
    });
    const first = (yield* r.apply(firstEntry))[0]!;
    const secondEntry = yield* r.publish("second", r.snapshot("second"), {
      requirementIds: ["requirement-b"],
    });
    const second = (yield* r.apply(secondEntry))[0]!;
    expect(second.id).not.toBe(first.id);
    expect(second.relatedFindingIds).toContain(first.id);
    expect((yield* r.apply(firstEntry))[0]!.relatedFindingIds).toContain(second.id);
  }).pipe(Effect.provide(testLayer)),
);
it.effect("null_semantic_location_does_not_link_on_anchor", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const firstEntry = yield* r.publish("first", r.snapshot("first"), {
      semanticLocation: null,
      requirementIds: ["requirement-a"],
    });
    const first = (yield* r.apply(firstEntry))[0]!;
    const secondEntry = yield* r.publish("second", r.snapshot("second"), {
      semanticLocation: null,
      requirementIds: ["requirement-b"],
    });
    const second = (yield* r.apply(secondEntry))[0]!;
    expect(second.id).not.toBe(first.id);
    expect(second.relatedFindingIds).not.toContain(first.id);
    expect((yield* r.apply(firstEntry))[0]!.relatedFindingIds).not.toContain(second.id);
  }).pipe(Effect.provide(testLayer)),
);
it.effect("anchor_link_does_not_merge_identity", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const first = (yield* r.apply(
      yield* r.publish(
        "first",
        r.snapshot("first"),
        { requirementIds: ["requirement-a"] },
        "Inconclusive",
      ),
    ))[0]!;
    const second = (yield* r.apply(
      yield* r.publish(
        "second",
        r.snapshot("second"),
        { requirementIds: ["requirement-b"] },
        "Contradicted",
      ),
    ))[0]!;
    expect(second.id).not.toBe(first.id);
    expect(second.revisions).toHaveLength(1);
    expect(second.revisions[0]!.decision.evidenceState).toBe("Contradicted");
    expect(second.applicability).toBe("current");
    expect(second.relatedFindingIds).toContain(first.id);
  }).pipe(Effect.provide(testLayer)),
);

it.effect("a late historical completion preserves the applicable decision", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const old = yield* r.publish("old");
    const fresh = yield* r.publish(
      "fresh",
      r.snapshot("fresh", { configDigest: "new-config" }),
      {},
      "Contradicted",
    );
    const first = (yield* r.apply(fresh))[0]!;
    const late = (yield* r.apply(old, fresh.snap.id))[0]!;
    expect(late.id).toBe(first.id);
    expect(late.applicability).toBe("current");
    expect(late.currentDecision).toEqual(first.currentDecision);
    expect(late.currentObservationIds).toEqual([fresh.observation.id]);
    expect(late.revisions).toHaveLength(2);
  }).pipe(Effect.provide(testLayer)),
);
it.effect("corrections retain prior support and reject unrelated observations", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const original = yield* r.publish("original");
    const first = (yield* r.apply(original))[0]!;
    const revised = yield* r.publish("revised", r.snapshot("revised"), {}, "Contradicted");
    yield* r.apply(revised);
    const corrected = yield* r.projection.correct(
      first.id,
      "The disproof used the wrong conditions",
      [original.observation.id],
    );
    expect(corrected.currentDecision).toEqual(first.currentDecision);
    expect(corrected.revisions.map((revision) => revision.decision.evidenceState)).toEqual([
      "Supported by source evidence",
      "Contradicted",
      "Supported by source evidence",
    ]);
    expect(corrected.revisions.at(-1)!.reason).toBe("The disproof used the wrong conditions");
    const unrelated = yield* r.publish("unrelated", r.snapshot("unrelated"), {
      conditions: "different conditions",
    });
    expect(
      (yield* Effect.result(
        r.projection.correct(first.id, "Unrelated", [unrelated.observation.id]),
      ))._tag,
    ).toBe("Failure");
    expect(
      (yield* Effect.result(r.projection.correct(first.id, "  ", [original.observation.id])))._tag,
    ).toBe("Failure");
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "apply rejects foreign or incomplete observation sets without projecting a decision",
  () =>
    Effect.gen(function* () {
      const r = yield* setup();
      const original = yield* r.publish("original");
      const foreign = yield* r.publish("foreign");
      for (const ids of [
        [],
        [foreign.observation.id],
        [original.observation.id, original.observation.id],
      ]) {
        expect(
          (yield* Effect.result(r.projection.apply(original.job.id, original.snap.id, ids)))._tag,
        ).toBe("Failure");
      }
      const [view] = yield* r.apply(original);
      expect(view!.revisions).toHaveLength(1);
      expect(view!.currentObservationIds).toEqual([original.observation.id]);
    }).pipe(Effect.provide(testLayer)),
);
it.effect("missing recorded input digests cannot establish applicability", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const original = yield* r.publish("original");
    const incomplete = r.snapshot("incomplete", { requirementsDigest: "" });
    yield* r.store.putSnapshot(incomplete);
    const [view] = yield* r.apply(original, incomplete.id);
    expect(view!.applicability).toBe("unknown");
    expect(view!.currentObservationIds).toEqual([]);
    expect(view!.currentDecision).toBeNull();
  }).pipe(Effect.provide(testLayer)),
);
it.effect("recorded_protection_assessment_is_attached_to_the_applicable_revision", () =>
  Effect.gen(function* () {
    const r = yield* setup();
    const entry = yield* r.publish("protection");
    const assessment = {
      kind: "protection_only",
      scenario: "Observed loss of test protection",
      requirementIds: ["R1"],
      observationIds: [entry.observation.id],
      interventionArtifactIds: ["test-intervention-1"],
      limitations: ["One small recorded comparison is not a claim of global minimality."],
    };
    yield* r.store.putArtifact({
      id: Protection.assessmentArtifactId(entry.job.id, entry.candidate.id),
      reviewId: entry.job.id,
      snapshotId: entry.snap.id,
      kind: "protection-assessment",
      content: decodeJsonObject(assessment),
      digest: "fixture",
    });
    const [view] = yield* r.apply(entry);
    expect(view!.protection).toEqual(assessment);
  }).pipe(Effect.provide(testLayer)),
);
