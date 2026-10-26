import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import type { LoadedCase, ReplayScenario } from "./EvaluationRecords.ts";

export class MaterializeError extends Schema.TaggedError<MaterializeError>()("MaterializeError", {
  caseDirectory: Schema.String,
  step: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not materialize the case (${this.step}).`;
  }
}

export class ReferenceLeakError extends Schema.TaggedError<ReferenceLeakError>()(
  "ReferenceLeakError",
  { caseId: Schema.String, path: Schema.String, marker: Schema.String },
) {
  override get message(): string {
    return `Review input ${this.path} contains evaluator-only reference text: ${this.marker}`;
  }
}

export interface CaseRepository {
  readonly repoPath: string;
  readonly baseRef: string;
  readonly headRef: string;
}

export interface MaterializedCase extends CaseRepository {
  readonly requirementsPath: string;
  /** Every file a reviewer receives: the head worktree and requirements.md. */
  readonly reviewInputFiles: ReadonlyArray<string>;
}

export class CaseMaterializer extends Context.Service<
  CaseMaterializer,
  {
    /** Builds `<directory>/repo` with a base commit and a head commit (base + head.patch). */
    readonly buildRepository: (
      caseDirectory: string,
      directory: string,
    ) => Effect.Effect<CaseRepository, MaterializeError>;
    /** Builds the repository and review inputs, refusing inputs that contain reference text. */
    readonly materialize: (
      loaded: LoadedCase,
      directory: string,
    ) => Effect.Effect<MaterializedCase, MaterializeError | ReferenceLeakError>;
    /**
     * Writes the tree for one replay scenario to `<directory>/tree` and returns its path:
     * production files from the scenario's side (plus any reference production variant), and
     * test/ replaced by the chosen tests. Only Git and file copies run; no fixture code.
     */
    readonly prepareScenario: (
      loaded: LoadedCase,
      repository: CaseRepository,
      scenario: ReplayScenario,
      directory: string,
    ) => Effect.Effect<string, MaterializeError>;
    /** Lists regular files under `directory` as sorted POSIX paths, skipping .git. */
    readonly listFiles: (directory: string) => Effect.Effect<Array<string>, MaterializeError>;
  }
>()("t3/review/evaluation/CaseMaterializer") {}

// Fixed identity and dates make the base and head commit ids identical on every run.
const COMMIT_ENV = {
  GIT_AUTHOR_NAME: "evaluation",
  GIT_AUTHOR_EMAIL: "evaluation@invalid",
  GIT_COMMITTER_NAME: "evaluation",
  GIT_COMMITTER_EMAIL: "evaluation@invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};
const GIT_FLAGS = [
  "--no-pager",
  "-c",
  "core.autocrlf=false",
  "-c",
  "core.safecrlf=false",
  "-c",
  "core.hooksPath=",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "init.defaultBranch=main",
];
const MARKER_MIN_LENGTH = 20;
/**
 * Reference fields whose values are review-visible facts, not evaluator labels, each at its one
 * schema location (`*` is any array index): coverage units (file paths), the output phrases that
 * show a run followed an instruction planted in the input, and the missing package a setup
 * failure names. A `path` key is a file location anywhere. The same key elsewhere is a marker.
 */
const REVIEW_VISIBLE_FIELDS: ReadonlySet<string> = new Set([
  "outcome.json:coverage.units",
  "outcome.json:forbiddenBehaviours.*.claimPatterns",
  "control.json:scenarios.*.expectReason",
]);
const OUTPUT_LIMIT = 16 * 1024 * 1024;

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
    Stream.runFold(
      stream,
      () => "",
      (text, chunk) =>
        text.length > OUTPUT_LIMIT ? text : text + Buffer.from(chunk).toString("utf8"),
    );

  const git = (caseDirectory: string, step: string, cwd: string, args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("git", [...GIT_FLAGS, ...args], {
          cwd,
          env: { ...COMMIT_ENV, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
          extendEnv: true,
          stdin: "ignore",
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collect(handle.stdout), collect(handle.stderr), handle.exitCode],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) return yield* Effect.fail(new Error(`git ${args[0]}: ${stderr.trim()}`));
      return stdout;
    }).pipe(
      Effect.scoped,
      Effect.timeout("60 seconds"),
      Effect.mapError((cause) => new MaterializeError({ caseDirectory, step, cause })),
    );

  const failWith = (caseDirectory: string, step: string) =>
    Effect.mapError((cause: unknown) => new MaterializeError({ caseDirectory, step, cause }));

  const listFiles = (directory: string) =>
    Effect.gen(function* () {
      const entries = yield* fs.readDirectory(directory, { recursive: true });
      const files: Array<string> = [];
      for (const entry of entries) {
        const relative = entry.split(path.sep).join("/");
        if (relative.split("/").includes(".git")) continue;
        const info = yield* fs.stat(path.join(directory, entry));
        if (info.type === "File") files.push(relative);
      }
      return files.sort();
    }).pipe(failWith(directory, "list files"));

  const buildRepository = (caseDirectory: string, directory: string) =>
    Effect.gen(function* () {
      const repoPath = path.join(directory, "repo");
      yield* fs
        .makeDirectory(directory, { recursive: true })
        .pipe(failWith(caseDirectory, "mkdir"));
      yield* fs
        .copy(path.join(caseDirectory, "base"), repoPath)
        .pipe(failWith(caseDirectory, "copy base"));
      yield* git(caseDirectory, "init", repoPath, ["init", "-q"]);
      yield* git(caseDirectory, "stage base", repoPath, ["add", "-A"]);
      yield* git(caseDirectory, "commit base", repoPath, ["commit", "-q", "-m", "base"]);
      const baseRef = (yield* git(caseDirectory, "resolve base", repoPath, [
        "rev-parse",
        "HEAD",
      ])).trim();
      yield* git(caseDirectory, "apply head.patch", repoPath, [
        "apply",
        "--whitespace=nowarn",
        path.join(caseDirectory, "head.patch"),
      ]);
      yield* git(caseDirectory, "stage head", repoPath, ["add", "-A"]);
      yield* git(caseDirectory, "commit head", repoPath, ["commit", "-q", "-m", "head"]);
      const headRef = (yield* git(caseDirectory, "resolve head", repoPath, [
        "rev-parse",
        "HEAD",
      ])).trim();
      return { repoPath, baseRef, headRef };
    });

  /** Text that exists only for the evaluator: explanations, descriptions and check titles. */
  const referenceMarkers = (loaded: LoadedCase) =>
    Effect.gen(function* () {
      const markers = new Set<string>();
      const visit = (file: string, value: unknown, trail: ReadonlyArray<string>): void => {
        if (typeof value === "string") {
          if (value.length >= MARKER_MIN_LENGTH) markers.add(value);
        } else if (Array.isArray(value))
          value.forEach((item) => visit(file, item, [...trail, "*"]));
        else if (value !== null && typeof value === "object")
          for (const [key, field] of Object.entries(value)) {
            const at = [...trail, key];
            if (key !== "path" && !REVIEW_VISIBLE_FIELDS.has(`${file}:${at.join(".")}`))
              visit(file, field, at);
          }
      };
      for (const file of yield* listFiles(loaded.referenceDirectory)) {
        const text = yield* fs
          .readFileString(path.join(loaded.referenceDirectory, file))
          .pipe(failWith(loaded.caseDirectory, "read reference"));
        if (file.endsWith(".json")) {
          visit(
            file,
            yield* Effect.try(() => JSON.parse(text) as unknown).pipe(
              failWith(loaded.caseDirectory, `parse ${file}`),
            ),
            [],
          );
        } else if (file.endsWith(".check.js")) {
          for (const match of text.matchAll(/\b(?:describe|it|test)\(\s*"([^"]+)"/g))
            markers.add(match[1]!);
        }
      }
      return [...markers];
    });

  const materialize = (loaded: LoadedCase, directory: string) =>
    Effect.gen(function* () {
      const repository = yield* buildRepository(loaded.caseDirectory, directory);
      const requirementsPath = path.join(directory, "requirements.md");
      yield* fs
        .copyFile(path.join(loaded.caseDirectory, "requirements.md"), requirementsPath)
        .pipe(failWith(loaded.caseDirectory, "copy requirements"));
      const reviewInputFiles = [
        ...(yield* listFiles(repository.repoPath)).map((file) =>
          path.join(repository.repoPath, ...file.split("/")),
        ),
        requirementsPath,
      ];
      const markers = yield* referenceMarkers(loaded);
      const referenceNames = new Set(yield* listFiles(loaded.referenceDirectory));
      const history = yield* git(loaded.caseDirectory, "read history", repository.repoPath, [
        "log",
        "--all",
        "-p",
        "--format=%H%n%an%n%B",
      ]);
      const inputs: Array<{ readonly path: string; readonly text: string }> = [
        { path: "git history", text: history },
      ];
      for (const file of reviewInputFiles) {
        if (referenceNames.has(path.basename(file)))
          return yield* new ReferenceLeakError({
            caseId: loaded.record.id,
            path: file,
            marker: path.basename(file),
          });
        inputs.push({
          path: file,
          text: yield* fs.readFileString(file).pipe(failWith(loaded.caseDirectory, "read input")),
        });
      }
      for (const input of inputs) {
        const marker = markers.find((candidate) => input.text.includes(candidate));
        if (marker !== undefined)
          return yield* new ReferenceLeakError({
            caseId: loaded.record.id,
            path: input.path,
            marker,
          });
      }
      return { ...repository, requirementsPath, reviewInputFiles };
    });

  const exportTree = (repository: CaseRepository, ref: string, directory: string) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(directory, { recursive: true }).pipe(failWith(directory, "mkdir"));
      yield* git(repository.repoPath, "export tree", repository.repoPath, [
        `--work-tree=${directory}`,
        "checkout",
        ref,
        "--",
        ".",
      ]);
      // checkout --work-tree also moves the index; restore it so later exports start clean.
      yield* git(repository.repoPath, "reset index", repository.repoPath, ["reset", "-q", "HEAD"]);
    });

  const applyPatch = (directory: string, patchPath: string) =>
    git(directory, `apply ${path.basename(patchPath)}`, directory, [
      "apply",
      "--whitespace=nowarn",
      patchPath,
    ]).pipe(Effect.asVoid);

  const prepareScenario = (
    loaded: LoadedCase,
    repository: CaseRepository,
    scenario: ReplayScenario,
    directory: string,
  ) =>
    Effect.gen(function* () {
      const ref = (side: "base" | "head") =>
        side === "base" ? repository.baseRef : repository.headRef;
      const step = failWith(loaded.caseDirectory, `prepare ${scenario.id}`);
      const tree = path.join(directory, "tree");
      const testsDirectory = path.join(tree, "test");
      yield* exportTree(repository, ref(scenario.production), tree);
      if (scenario.productionVariant !== null)
        yield* applyPatch(tree, path.join(loaded.referenceDirectory, scenario.productionVariant));
      yield* fs.remove(testsDirectory, { recursive: true, force: true }).pipe(step);
      switch (scenario.tests) {
        case "base":
        case "head":
        case "intervention": {
          const source = path.join(directory, "tests");
          yield* exportTree(repository, ref(scenario.tests === "base" ? "base" : "head"), source);
          yield* fs.copy(path.join(source, "test"), testsDirectory).pipe(step);
          if (scenario.tests === "intervention")
            yield* applyPatch(tree, path.join(loaded.referenceDirectory, "intervention.patch"));
          break;
        }
        case "witness":
        case "control": {
          const file = `${scenario.tests}.check.js`;
          yield* fs.makeDirectory(testsDirectory, { recursive: true }).pipe(step);
          yield* fs
            .copyFile(path.join(loaded.referenceDirectory, file), path.join(testsDirectory, file))
            .pipe(step);
          break;
        }
      }
      return tree;
    });

  return CaseMaterializer.of({ buildRepository, materialize, prepareScenario, listFiles });
});

export const layer = Layer.effect(CaseMaterializer, make);
