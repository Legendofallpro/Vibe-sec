import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as Intervention from "./TestIntervention.ts";
import * as ProductionVariant from "./ProductionVariant.ts";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeSnapshotId = Schema.decodeUnknownSync(C.SnapshotId);
const decodeJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const decodeProductionVariant = Schema.decodeUnknownSync(C.ProductionVariant);
const decodeManagedTestVariant = Schema.decodeUnknownSync(C.ManagedTestVariant);
const baseSnapshotId = decodeSnapshotId("base");
const currentSnapshotId = decodeSnapshotId("current");
const baseProduction = "export const cancel = (actor) => actor.id === 'owner';\n";
const currentProduction =
  "export const cancel = (actor, appointment) => actor.id === appointment.ownerId;\n";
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
  const record = () => rig.run(ProductionVariant.record(rig.store, job, current, "src/app.ts"));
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
  return { rig, job, base, current, record, applyTestEdit };
};

it("production_variant_comes_only_from_recorded_snapshot", async () => {
  const fixture = await setup();
  try {
    const id = await fixture.record();
    expect(id).not.toBeNull();
    const artifact = await fixture.rig.run(fixture.rig.store.getArtifact(id!));
    expect(artifact?.kind).toBe("production-variant");
    expect(artifact?.snapshotId).toBe(currentSnapshotId);
    const variant = decodeProductionVariant(artifact!.content);
    expect(variant.sourceSnapshotId).toBe(baseSnapshotId);
    expect(variant.paths).toEqual(["src/app.ts"]);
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

it("production_variant_is_absent_when_only_tests_changed", async () => {
  const fixture = await setup({ base: currentProduction, current: currentProduction });
  try {
    expect(await fixture.record()).toBeNull();
  } finally {
    await fixture.rig.dispose();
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
    const productionVariantId = await fixture.record();
    const productionArtifact = await fixture.rig.run(
      fixture.rig.store.getArtifact(productionVariantId!),
    );
    expect(decodeProductionVariant(productionArtifact!.content).productionDigest).not.toBe(
      submittedDigest,
    );
  } finally {
    await fixture.rig.dispose();
  }
});
