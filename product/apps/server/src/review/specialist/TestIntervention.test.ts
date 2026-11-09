import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as Intervention from "./TestIntervention.ts";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeSnapshotId = Schema.decodeUnknownSync(C.SnapshotId);
const decodeJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const decodeVariant = Schema.decodeUnknownSync(C.ManagedTestVariant);
const currentSnapshotId = decodeSnapshotId("current");
const production = "export const cancel = () => true;\n";
const currentTest = "test('cancels', () => expect(cancel()).toBe(true));\n";

const setup = async (
  changes: ReadonlyArray<{ readonly path: string; readonly text: string }>,
  overrides: {
    readonly productionDigest?: string;
    readonly kind?: string;
    readonly snapshotId?: C.SnapshotId;
    readonly digest?: string;
  } = {},
) => {
  const rig = await makeReviewRig();
  const snapshot = decodeSnapshot({
    ...rig.snapshot(),
    id: "current",
    headCommit: "head",
    files: [
      { path: "src/app.ts", digest: hash(production), mode: 0o100644, kind: "file" },
      { path: "test/app.test.ts", digest: hash(currentTest), mode: 0o100644, kind: "file" },
    ],
  });
  await rig.run(rig.store.putSnapshot(snapshot));
  const job = decodeJob({ ...rig.job(), snapshotId: "current", baseSnapshotId: "current" });
  await rig.accept(job, "owner", "key", "digest");
  const patch = {
    version: 1,
    productionDigest: overrides.productionDigest ?? Intervention.productionDigest(snapshot),
    changes,
  };
  const patchId = C.ArtifactId.make("patch-1");
  await rig.run(
    rig.store.putArtifact({
      id: patchId,
      reviewId: job.id,
      snapshotId: overrides.snapshotId ?? currentSnapshotId,
      kind: overrides.kind ?? "test-intervention-patch",
      content: decodeJsonObject(patch),
      digest: overrides.digest ?? Result.digest(Result.canonicalJson(patch)),
    }),
  );
  const apply = () =>
    rig.run(
      Effect.gen(function* () {
        const service = yield* Intervention.TestIntervention;
        return yield* service.apply(currentSnapshotId, patchId);
      }).pipe(
        Effect.provide(Intervention.layer),
        Effect.provideService(Store.ReviewStore, rig.store),
      ),
    );
  return { rig, snapshot, job, patchId, apply };
};

it("test-only intervention preserves the fixed production digest", async () => {
  const fixture = await setup([{ path: "test/app.test.ts", text: "restored old test\n" }]);
  try {
    const variantId = await fixture.apply();
    const artifact = await fixture.rig.run(fixture.rig.store.getArtifact(variantId));
    expect(artifact?.kind).toBe("test-intervention");
    const variant = decodeVariant(artifact!.content);
    expect(variant.productionDigest).toBe(Intervention.productionDigest(fixture.snapshot));
    expect(variant.changes).toEqual([{ path: "test/app.test.ts", text: "restored old test\n" }]);
    expect(await fixture.apply()).toBe(variantId);
  } finally {
    await fixture.rig.dispose();
  }
});

it("production_paths_are_rejected", async () => {
  const fixture = await setup([
    { path: "src/app.ts", text: "export const cancel = () => false;\n" },
  ]);
  try {
    const error = await fixture.rig.run(
      Effect.flip(
        Effect.gen(function* () {
          const service = yield* Intervention.TestIntervention;
          return yield* service.apply(currentSnapshotId, fixture.patchId);
        }).pipe(
          Effect.provide(Intervention.layer),
          Effect.provideService(Store.ReviewStore, fixture.rig.store),
        ),
      ),
    );
    expect(error.code).toBe("INTERVENTION_PRODUCTION_PATH");
  } finally {
    await fixture.rig.dispose();
  }
});

it.each([
  {
    name: "unsafe path",
    changes: [{ path: "../test/app.test.ts", text: "test\n" }],
    code: "INTERVENTION_PRODUCTION_PATH",
  },
  {
    name: "missing test file",
    changes: [{ path: "test/missing.test.ts", text: "test\n" }],
    code: "INTERVENTION_DENIED",
  },
  {
    name: "duplicate path",
    changes: [
      { path: "test/app.test.ts", text: "one\n" },
      { path: "test/app.test.ts", text: "two\n" },
    ],
    code: "INTERVENTION_DENIED",
  },
  {
    name: "empty content",
    changes: [{ path: "test/app.test.ts", text: "" }],
    code: "INTERVENTION_DENIED",
  },
])("rejects $name", async ({ changes, code }) => {
  const fixture = await setup(changes);
  try {
    const error = await fixture.rig.run(
      Effect.flip(
        Effect.gen(function* () {
          const service = yield* Intervention.TestIntervention;
          return yield* service.apply(currentSnapshotId, fixture.patchId);
        }).pipe(
          Effect.provide(Intervention.layer),
          Effect.provideService(Store.ReviewStore, fixture.rig.store),
        ),
      ),
    );
    expect(error.code).toBe(code);
  } finally {
    await fixture.rig.dispose();
  }
});

it("rejects a patch prepared against different production", async () => {
  const fixture = await setup([{ path: "test/app.test.ts", text: "test\n" }], {
    productionDigest: "b".repeat(64),
  });
  try {
    const error = await fixture.rig.run(
      Effect.flip(
        Effect.gen(function* () {
          const service = yield* Intervention.TestIntervention;
          return yield* service.apply(currentSnapshotId, fixture.patchId);
        }).pipe(
          Effect.provide(Intervention.layer),
          Effect.provideService(Store.ReviewStore, fixture.rig.store),
        ),
      ),
    );
    expect(error.code).toBe("INTERVENTION_DIGEST_MISMATCH");
  } finally {
    await fixture.rig.dispose();
  }
});
