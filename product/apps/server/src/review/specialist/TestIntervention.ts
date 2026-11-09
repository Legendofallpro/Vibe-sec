import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";

/** The design permits eight test interventions per candidate within remaining limits. */
export const MAX_INTERVENTIONS = 8;

export class TestIntervention extends Context.Service<
  TestIntervention,
  {
    /** Register a managed test-only variant and return its immutable artifact identifier. */
    readonly apply: (
      snapshotId: C.SnapshotId,
      patchArtifactId: C.ArtifactId,
    ) => Effect.Effect<C.ArtifactId, C.ReviewError>;
  }
>()("t3/review/specialist/TestIntervention") {}

const failure = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const denied = (message: string) => failure("INTERVENTION_DENIED", message);
const productionPath = () =>
  failure(
    "INTERVENTION_PRODUCTION_PATH",
    "A test intervention may change test files only; the changed path is production code.",
  );
const digestMismatch = () =>
  failure(
    "INTERVENTION_DIGEST_MISMATCH",
    "The intervention was not prepared against the fixed submitted production digest.",
  );
const safePath = (value: string) =>
  value.length > 0 &&
  value.length <= 1024 &&
  !/[\\\0:*?[\]{}]/.test(value) &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const reservedPath = (value: string) =>
  value
    .split("/")
    .some((part) =>
      /^(?:node_modules|\.git|\.codex|\.claude|\.agents|\.aws|\.npmrc|\.yarnrc(?:\.yml)?|\.pnpmfile\.cjs|\.pnp\..*|\.env(?:\..*)?|\.review(?:[-.].*)?)$/i.test(
        part,
      ),
    );
/** Keep the same test-file grammar the managed worker already accepts. */
export const isTestPath = (path: string) =>
  safePath(path) && !reservedPath(path) && /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(path);

/** Production files are fixed for test-only comparisons; test files never enter this digest. */
export const productionDigest = (snapshot: C.SourceSnapshot) =>
  Result.digest(
    Result.canonicalJson(
      snapshot.files
        .filter((file) => !isTestPath(file.path))
        .map((file) => ({
          path: file.path,
          digest: file.digest,
          mode: file.mode,
          kind: file.kind,
        }))
        .sort((first, second) => first.path.localeCompare(second.path)),
    ),
  );

const decodePatch = Schema.decodeUnknownEffect(C.TestInterventionPatch, {
  onExcessProperty: "error",
});
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);

const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const apply = Effect.fn("TestIntervention.apply")(function* (
    snapshotId: C.SnapshotId,
    patchArtifactId: C.ArtifactId,
  ) {
    const patchArtifact = yield* store.getArtifact(patchArtifactId);
    if (
      !patchArtifact ||
      patchArtifact.kind !== "test-intervention-patch" ||
      patchArtifact.reviewId === null ||
      patchArtifact.snapshotId !== snapshotId
    )
      return yield* denied("The intervention patch is not registered for this snapshot.");
    const job = yield* store.get(patchArtifact.reviewId);
    const snapshot = yield* store.getSnapshot(snapshotId);
    if (!job || !snapshot || snapshot.repositoryId !== job.input.repositoryId)
      return yield* denied("The intervention snapshot does not belong to the review.");
    const patch = yield* decodePatch(patchArtifact.content).pipe(
      Effect.mapError(() => denied("The intervention patch is invalid.")),
    );
    if (patchArtifact.digest !== Result.digest(Result.canonicalJson(patch)))
      return yield* denied("The intervention patch digest does not match its content.");
    const seen = new Set<string>();
    for (const change of patch.changes) {
      if (!isTestPath(change.path)) return yield* productionPath();
      if (seen.has(change.path))
        return yield* denied("The intervention patch changes the same path more than once.");
      seen.add(change.path);
      const file = snapshot.files.find((entry) => entry.path === change.path);
      if (!file || file.kind !== "file")
        return yield* denied("A changed test path is not a captured file in this snapshot.");
      if (!change.text || change.text.includes("\0") || Buffer.byteLength(change.text) > 65536)
        return yield* denied("A changed test file has invalid or oversized content.");
    }
    if (patch.productionDigest !== productionDigest(snapshot)) return yield* digestMismatch();
    const variant: C.ManagedTestVariant = {
      version: 1,
      snapshotId,
      productionDigest: patch.productionDigest,
      changes: patch.changes,
    };
    const id = C.ArtifactId.make(`test-intervention-${patchArtifactId}`);
    const content = decodeJsonObject(variant);
    yield* store.putArtifact({
      id,
      reviewId: patchArtifact.reviewId,
      snapshotId,
      kind: "test-intervention",
      content,
      digest: Result.digest(Result.canonicalJson(content)),
    });
    return id;
  });
  return TestIntervention.of({ apply });
});

export const layer = Layer.effect(TestIntervention, make);
