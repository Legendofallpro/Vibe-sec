import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Intervention from "./TestIntervention.ts";

/** Bounded set of recorded production paths replayed as one violating variant. */
export const MAX_PRODUCTION_VARIANT_FILES = 64;

export const productionVariantArtifactId = (reviewId: C.ReviewId, digest: string) =>
  C.ArtifactId.make(`production-variant-${reviewId}-${digest}`);

const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);

const denied = (message: string) =>
  new C.ReviewError({
    code: "PRODUCTION_VARIANT_DENIED",
    message,
    field: null,
    retry: "none",
  });

/** The recorded base files replace their submitted counterparts; current-only files remain. */
export const effectiveProductionFiles = (
  submitted: C.SourceSnapshot,
  base: C.SourceSnapshot,
  paths: ReadonlyArray<string>,
): ReadonlyArray<C.SnapshotFile> => {
  const effective = new Map(submitted.files.map((file) => [file.path, file]));
  const recorded = new Map(base.files.map((file) => [file.path, file]));
  for (const path of paths) {
    const entry = recorded.get(path);
    if (entry) effective.set(path, entry);
  }
  return [...effective.values()].sort((first, second) => first.path.localeCompare(second.path));
};

/**
 * Record the earlier snapshot's changed production files as a variant of the submitted snapshot.
 * Nothing here is model-authored: every path and byte is read from registered snapshots later.
 */
export const record = Effect.fn("ProductionVariant.record")(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  submitted: C.SourceSnapshot,
  candidatePath: string,
) {
  const base = yield* store.getSnapshot(job.baseSnapshotId);
  if (!base || base.repositoryId !== job.input.repositoryId)
    return yield* denied("The recorded base snapshot is unavailable for this review.");
  const submittedPaths = new Map(submitted.files.map((file) => [file.path, file]));
  const changed = base.files
    .filter((file) => {
      if (file.kind !== "file" || Intervention.isTestPath(file.path)) return false;
      const current = submittedPaths.get(file.path);
      // Replacing a submitted symlink would leave the job layout type ambiguous.
      if (current && current.kind !== "file") return false;
      return (
        !current ||
        current.digest !== file.digest ||
        current.mode !== file.mode ||
        current.kind !== file.kind
      );
    })
    .map((file) => file.path)
    .sort((first, second) => first.localeCompare(second));
  // The candidate's own production file is the scenario under investigation; keep it first.
  const ordered = changed.includes(candidatePath)
    ? [candidatePath, ...changed.filter((path) => path !== candidatePath)]
    : changed;
  const paths = ordered.slice(0, MAX_PRODUCTION_VARIANT_FILES);
  if (paths.length === 0) return null;
  const files = effectiveProductionFiles(submitted, base, paths);
  const productionDigest = Intervention.productionDigest({ ...submitted, files });
  const content: C.ProductionVariant = {
    version: 1,
    sourceSnapshotId: base.id,
    productionDigest,
    paths,
  };
  const digest = Result.digest(Result.canonicalJson(content));
  const id = productionVariantArtifactId(job.id, digest);
  const existing = yield* store.getArtifact(id);
  if (existing) {
    if (
      existing.kind !== "production-variant" ||
      existing.reviewId !== job.id ||
      existing.snapshotId !== submitted.id ||
      existing.digest !== digest
    )
      return yield* denied("The production variant artifact is already bound inconsistently.");
    return id;
  }
  yield* store.putArtifact({
    id,
    reviewId: job.id,
    snapshotId: submitted.id,
    kind: "production-variant",
    content: decodeJsonObject(content),
    digest,
  });
  return id;
});
