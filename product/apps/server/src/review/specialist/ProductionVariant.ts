import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Mutants from "./Mutants.ts";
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

const sourcePath = (content: C.JsonObject) =>
  typeof content.path === "string" && typeof content.text === "string" ? content.path : null;

/** Production paths named by the focused finding's readable source refs, candidate path first. */
const sourcePaths = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  candidate: C.Candidate,
) {
  const paths: string[] = [];
  for (const id of candidate.sourceArtifactIds) {
    const artifact = yield* store.getArtifact(id);
    if (!artifact || artifact.kind !== "source") continue;
    const path = sourcePath(artifact.content);
    if (path !== null) paths.push(path);
  }
  // A candidate without readable source refs still names its own production path.
  if (paths.length === 0) paths.push(candidate.path);
  const unique = [...new Set(paths)].sort((first, second) => first.localeCompare(second));
  return candidate.path && unique.includes(candidate.path)
    ? [candidate.path, ...unique.filter((path) => path !== candidate.path)]
    : unique;
});

const register = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  submitted: C.SourceSnapshot,
  content: C.ProductionVariant,
) {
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

/**
 * Record the earlier snapshot's changed production files as a variant of the submitted snapshot.
 * When production did not change, derive a bounded set of deterministic single-site mutants of
 * the production files the focused finding's source refs name. Nothing here is model-authored:
 * paths and bytes come from registered snapshots, and mutations are engine-owned edits.
 */
export const record = Effect.fn("ProductionVariant.record")(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  submitted: C.SourceSnapshot,
  candidate: C.Candidate,
  readText: (path: string) => Effect.Effect<string | null> = () => Effect.succeed(null),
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
  const ordered = changed.includes(candidate.path)
    ? [candidate.path, ...changed.filter((path) => path !== candidate.path)]
    : changed;
  const paths = ordered.slice(0, MAX_PRODUCTION_VARIANT_FILES);
  if (paths.length > 0) {
    const files = effectiveProductionFiles(submitted, base, paths);
    return [
      yield* register(store, job, submitted, {
        version: 1,
        sourceSnapshotId: base.id,
        productionDigest: Intervention.productionDigest({ ...submitted, files }),
        paths,
      }),
    ];
  }
  const recorded = new Map(base.files.map((file) => [file.path, file]));
  const ids: C.ArtifactId[] = [];
  for (const path of yield* sourcePaths(store, candidate)) {
    if (ids.length >= Mutants.MAX_MUTANTS) break;
    if (Intervention.isTestPath(path) || !Mutants.isMutablePath(path)) continue;
    const entry = recorded.get(path);
    const current = submittedPaths.get(path);
    if (!entry || entry.kind !== "file" || !current || current.kind !== "file") continue;
    const text = yield* readText(path);
    if (text === null) continue;
    for (const mutant of Mutants.generate({ path, text })) {
      if (ids.length >= Mutants.MAX_MUTANTS) break;
      const effective = new Map(submitted.files.map((file) => [file.path, file]));
      effective.set(path, { ...entry, digest: mutant.digest });
      ids.push(
        yield* register(store, job, submitted, {
          version: 1,
          sourceSnapshotId: base.id,
          productionDigest: Intervention.productionDigest({
            ...submitted,
            files: [...effective.values()].sort((first, second) =>
              first.path.localeCompare(second.path),
            ),
          }),
          paths: [path],
          mutations: [
            { path, operator: mutant.operator, line: mutant.line, fileDigest: mutant.digest },
          ],
        }),
      );
    }
  }
  return ids;
});
