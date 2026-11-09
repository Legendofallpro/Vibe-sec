import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as ProductionVariant from "./ProductionVariant.ts";
import * as Intervention from "./TestIntervention.ts";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeSnapshotId = Schema.decodeUnknownSync(C.SnapshotId);
const decodeJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeCandidate = Schema.decodeUnknownSync(C.Candidate);
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const decodeProductionVariant = Schema.decodeUnknownSync(C.ProductionVariant);
const decodeManagedTestVariant = Schema.decodeUnknownSync(C.ManagedTestVariant);
const baseSnapshotId = decodeSnapshotId("base");
const currentSnapshotId = decodeSnapshotId("current");
const baseProduction = "export const cancel = (actor) => actor.id === 'owner';\n";
const currentProduction =
  "export const cancel = (actor, appointment) => actor.id === appointment.ownerId;\n";
const guardProduction = `export const read = (user, note) => {
  if (user !== note.owner) return false;
  return true;
};
`;
const oldTest =
  "test('cancels another patient booking', () => expect(() => cancel({id:'patient-2'}, booking)).toThrow());\n";
const weakenedTest =
  "test('cancels another patient booking', () => expect(cancel({id:'patient-2'}, booking)).toBe(false));\n";

const setup = async (
  files: { readonly base: string; readonly current: string } = {
    base: baseProduction,
    current: currentProduction,
  },
) => {
  const rig = await makeReviewRig();
  const base = decodeSnapshot({
    ...rig.snapshot(),
    id: baseSnapshotId,
    headCommit: "base-head",
    files: [
      { path: "src/app.ts", digest: hash(files.base), mode: 0o100644, kind: "file" },
      { path: "test/app.test.ts", digest: hash(oldTest), mode: 0o100644, kind: "file" },
    ],
  });
  const current = decodeSnapshot({
    ...rig.snapshot(),
    id: currentSnapshotId,
    headCommit: "current-head",
    files: [
      { path: "src/app.ts", digest: hash(files.current), mode: 0o100644, kind: "file" },
      { path: "test/app.test.ts", digest: hash(weakenedTest), mode: 0o100644, kind: "file" },
    ],
  });
  await rig.run(rig.store.putSnapshot(base));
  await rig.run(rig.store.putSnapshot(current));
  const job = decodeJob({
    ...rig.job(),
    snapshotId: currentSnapshotId,
    baseSnapshotId,
  });
  await rig.accept(job, "owner", "key", "digest");
  const sourceId = C.ArtifactId.make("source-current");
  await rig.run(
    rig.store.putArtifact({
      id: sourceId,
      reviewId: null,
      snapshotId: currentSnapshotId,
      kind: "source",
      content: { path: "src/app.ts", text: files.current },
      digest: hash(JSON.stringify({ path: "src/app.ts", text: files.current })),
    }),
  );
  const candidate = decodeCandidate({
    id: "candidate",
    type: "test_protection_loss",
    claim: "The ownership rule is no longer protected.",
    conditions: "A non-owner reads another owner's note.",
    expected: "The read is refused.",
    path: "src/app.ts",
    line: 2,
    requirementIds: [],
    sourceArtifactIds: [sourceId],
  });
  await rig.run(rig.store.putCandidate(job.id, candidate));
  const record = (readText?: (path: string) => Effect.Effect<string | null>) =>
    rig.run(
      ProductionVariant.record(
        rig.store,
        job,
        current,
        candidate,
        readText ?? (() => Effect.succeed(files.current)),
      ),
    );
  const applyTestEdit = async () => {
    const patch = {
      version: 1,
      productionDigest: Intervention.productionDigest(current),
      changes: [{ path: "test/app.test.ts", text: oldTest }],
    };
    const patchId = C.ArtifactId.make("patch");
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
    return rig.run(
      Effect.gen(function* () {
        const service = yield* Intervention.TestIntervention;
        return yield* service.apply(currentSnapshotId, patchId);
      }).pipe(
        Effect.provide(Intervention.layer),
        Effect.provideService(Store.ReviewStore, rig.store),
      ),
    );
  };
  return { rig, job, base, current, candidate, record, applyTestEdit };
};

it("production_variant_comes_only_from_recorded_snapshot", async () => {
  const fixture = await setup();
  try {
    const ids = await fixture.record();
    expect(ids).toHaveLength(1);
    const artifact = await fixture.rig.run(fixture.rig.store.getArtifact(ids[0]!));
    expect(artifact?.kind).toBe("production-variant");
    expect(artifact?.snapshotId).toBe(currentSnapshotId);
    const variant = decodeProductionVariant(artifact!.content);
    expect(variant.sourceSnapshotId).toBe(baseSnapshotId);
    expect(variant.paths).toEqual(["src/app.ts"]);
    expect(variant.mutations).toBeUndefined();
    // Test files are never part of a production variant.
    expect(variant.paths).not.toContain("test/app.test.ts");
    const effective = {
      ...fixture.current,
      files: [
        fixture.base.files.find((file) => file.path === "src/app.ts")!,
        fixture.current.files.find((file) => file.path === "test/app.test.ts")!,
      ],
    };
    expect(variant.productionDigest).toBe(Intervention.productionDigest(effective));
    expect(variant.productionDigest).not.toBe(Intervention.productionDigest(fixture.current));
    // Only recorded paths are named; the artifact carries no production text.
    expect(Object.keys(variant).sort()).toEqual([
      "paths",
      "productionDigest",
      "sourceSnapshotId",
      "version",
    ]);
  } finally {
    await fixture.rig.dispose();
  }
});

it("mutant_fallback_when_only_tests_changed", async () => {
  const fixture = await setup({ base: currentProduction, current: currentProduction });
  try {
    const ids = await fixture.record();
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const artifact = await fixture.rig.run(fixture.rig.store.getArtifact(id));
      expect(decodeProductionVariant(artifact!.content).mutations).toHaveLength(1);
    }
  } finally {
    await fixture.rig.dispose();
  }
});

it("fallback_used_only_when_snapshot_variant_absent", async () => {
  const unchanged = await setup({ base: guardProduction, current: guardProduction });
  let reads = 0;
  try {
    const ids = await unchanged.record((path) => {
      reads += 1;
      expect(path).toBe("src/app.ts");
      return Effect.succeed(guardProduction);
    });
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.length).toBeLessThanOrEqual(8);
    expect(reads).toBe(1);
    const artifacts = await Promise.all(
      ids.map((id) => unchanged.rig.run(unchanged.rig.store.getArtifact(id))),
    );
    for (const artifact of artifacts) {
      expect(artifact?.kind).toBe("production-variant");
      const variant = decodeProductionVariant(artifact!.content);
      expect(variant.paths).toEqual(["src/app.ts"]);
      expect(variant.mutations).toHaveLength(1);
      expect(variant.productionDigest).not.toBe(Intervention.productionDigest(unchanged.current));
    }
  } finally {
    await unchanged.rig.dispose();
  }

  const changed = await setup();
  let changedReads = 0;
  try {
    const ids = await changed.record(() => {
      changedReads += 1;
      return Effect.succeed(currentProduction);
    });
    expect(ids).toHaveLength(1);
    expect(changedReads).toBe(0);
    const artifact = await changed.rig.run(changed.rig.store.getArtifact(ids[0]!));
    expect(decodeProductionVariant(artifact!.content).mutations).toBeUndefined();
  } finally {
    await changed.rig.dispose();
  }
});

it("test_only_comparison_keeps_production_digest", async () => {
  const fixture = await setup();
  try {
    const submittedDigest = Intervention.productionDigest(fixture.current);
    const variantId = await fixture.applyTestEdit();
    const artifact = await fixture.rig.run(fixture.rig.store.getArtifact(variantId));
    const variant = decodeManagedTestVariant(artifact!.content);
    expect(variant.productionDigest).toBe(submittedDigest);
    const productionVariantIds = await fixture.record();
    const productionArtifact = await fixture.rig.run(
      fixture.rig.store.getArtifact(productionVariantIds[0]!),
    );
    expect(decodeProductionVariant(productionArtifact!.content).productionDigest).not.toBe(
      submittedDigest,
    );
  } finally {
    await fixture.rig.dispose();
  }
});
