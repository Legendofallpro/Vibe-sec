import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Materializer from "./CaseMaterializer.ts";
import {
  EvaluationCase,
  contentDigest,
  decodeStrict,
  treeDigest,
  type CaseDigests,
  type LoadedCase,
} from "./EvaluationRecords.ts";

export class ManifestError extends Schema.TaggedError<ManifestError>()("ManifestError", {
  path: Schema.String,
  detail: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Invalid evaluation case at ${this.path}: ${this.detail}`;
  }
}

/** This manifest is the development split; held-out cases must never be loaded from it. */
export class HeldoutCaseRejected extends Schema.TaggedError<HeldoutCaseRejected>()(
  "HeldoutCaseRejected",
  { caseId: Schema.String },
) {
  override get message(): string {
    return `Case ${this.caseId} is held out and cannot be part of the development manifest.`;
  }
}

export class CaseManifest extends Context.Service<
  CaseManifest,
  {
    /**
     * Loads `<root>/fixtures/cases/<id>/case.json` for every case, decodes it strictly, and
     * recomputes its digests from the files. Recorded and computed digests are both returned;
     * CaseQualification decides what a mismatch means.
     */
    readonly load: (
      root: string,
    ) => Effect.Effect<ReadonlyArray<LoadedCase>, ManifestError | HeldoutCaseRejected>;
    /** Recomputes the digests of one case directory. */
    readonly digests: (
      root: string,
      caseDirectory: string,
    ) => Effect.Effect<CaseDigests, ManifestError>;
  }
>()("t3/review/evaluation/CaseManifest") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const materializer = yield* Materializer.CaseMaterializer;

  const invalid = (at: string, detail: string) =>
    Effect.mapError((cause: unknown) => new ManifestError({ path: at, detail, cause }));

  const readTree = (directory: string) =>
    Effect.gen(function* () {
      const files = yield* materializer.listFiles(directory);
      return yield* Effect.forEach(files, (file) =>
        Effect.map(fs.readFile(path.join(directory, ...file.split("/"))), (bytes) => ({
          path: file,
          bytes,
        })),
      );
    }).pipe(invalid(directory, "unreadable tree"));

  const digests = (root: string, caseDirectory: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const base = treeDigest(yield* readTree(path.join(caseDirectory, "base")));
        const scratch = yield* fs
          .makeTempDirectoryScoped({ prefix: "evaluation-head-" })
          .pipe(invalid(caseDirectory, "no temporary directory"));
        const repository = yield* materializer
          .buildRepository(caseDirectory, scratch)
          .pipe(invalid(caseDirectory, "head.patch does not apply to base"));
        const head = treeDigest(yield* readTree(repository.repoPath));
        const requirementDigest = contentDigest(
          yield* fs
            .readFile(path.join(caseDirectory, "requirements.md"))
            .pipe(invalid(caseDirectory, "missing requirements.md")),
        );
        // The replay image is built only from scripts/image, which pins the Node image digest
        // and the toolchain lockfile; any change there changes every case's environment.
        const environmentDigest = treeDigest(yield* readTree(path.join(root, "scripts", "image")));
        return { base, head, requirementDigest, environmentDigest };
      }),
    );

  const load = (root: string) =>
    Effect.gen(function* () {
      const casesDirectory = path.join(root, "fixtures", "cases");
      const ids = (yield* fs
        .readDirectory(casesDirectory)
        .pipe(invalid(casesDirectory, "missing case directory"))).sort();
      const loaded: Array<LoadedCase> = [];
      for (const id of ids) {
        const caseDirectory = path.join(casesDirectory, id);
        const casePath = path.join(caseDirectory, "case.json");
        const json = yield* fs
          .readFileString(casePath)
          .pipe(invalid(casePath, "missing case.json"));
        const parsed = yield* Effect.try(() => JSON.parse(json) as unknown).pipe(
          invalid(casePath, "not JSON"),
        );
        const record = yield* decodeStrict(EvaluationCase)(parsed).pipe(
          invalid(casePath, "does not match the EvaluationCase schema"),
        );
        if (record.id !== id)
          return yield* new ManifestError({
            path: casePath,
            detail: `case id ${record.id} does not match its directory`,
            cause: null,
          });
        if (record.split !== "development") return yield* new HeldoutCaseRejected({ caseId: id });
        loaded.push({
          record,
          caseDirectory,
          referenceDirectory: path.join(root, "reference", id),
          computed: yield* digests(root, caseDirectory),
        });
      }
      return loaded;
    });

  return CaseManifest.of({ load, digests });
});

export const layer = Layer.effect(CaseManifest, make);
