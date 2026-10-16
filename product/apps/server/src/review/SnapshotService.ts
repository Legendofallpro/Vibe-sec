import { createHash } from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, FileSystem, Layer, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";
import * as ReviewStore from "./ReviewStore.ts";
import * as Reader from "./ContainedSourceReader.ts";

export type CaptureInput = C.ReviewInput;
export type CaptureRequirements = ReadonlyArray<C.RequirementRef>;
export interface RegisteredRepository {
  /** Pre-authorized canonical physical pathname; ordinary directory relocation is outside this profile. */
  readonly root: string;
  readonly untrackedPaths: ReadonlyArray<string>;
  readonly captureSettings: C.JsonObject;
}
/** Adapted from trusted environment-local project records, never a request path. */
export class RegisteredRepositories extends Context.Service<
  RegisteredRepositories,
  {
    readonly storageRoot: string;
    readonly get: (
      repositoryId: string,
    ) => Effect.Effect<RegisteredRepository | null, C.ReviewError>;
  }
>()("t3/review/RegisteredRepositories") {}
export class SnapshotService extends Context.Service<
  SnapshotService,
  {
    readonly capture: (
      repositoryId: string,
      input: CaptureInput,
      requirements: CaptureRequirements,
      exclusions: ReadonlyArray<string>,
    ) => Effect.Effect<
      { baseSnapshot: C.SourceSnapshot; snapshot: C.SourceSnapshot },
      C.ReviewError
    >;
  }
>()("t3/review/SnapshotService") {}

const error = (code: string, message: string) =>
  new C.ReviewError({
    code,
    message,
    field: null,
    retry: code === "UNSTABLE_INPUT" ? "safe" : "none",
  });
const mapError = (cause: unknown) =>
  cause instanceof C.ReviewError ? cause : error("CAPTURE_FAILED", "Repository capture failed.");
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
const digest = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
const safePath = (value: string) =>
  value.length > 0 &&
  !value.includes("\0") &&
  !value.includes("\\") &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
export const publicSnapshot = (snapshot: C.SourceSnapshot): C.PublicSourceSnapshot => ({
  id: snapshot.id,
  repositoryId: snapshot.repositoryId,
  baseCommit: snapshot.baseCommit,
  headCommit: snapshot.headCommit,
  files: snapshot.files,
  requirementsDigest: snapshot.requirementsDigest,
  configDigest: snapshot.configDigest,
});
export const symlinkArtifactId = (
  snapshotId: C.SnapshotId,
  fileDigest: string,
  relativePath: string,
) =>
  Schema.decodeUnknownSync(C.ArtifactId)(
    `source-link-${snapshotId}-${digest(JSON.stringify([relativePath, fileDigest]))}`,
  );
interface Entry {
  readonly path: string;
  readonly mode: number;
  readonly kind: "file" | "symlink";
  readonly bytes: Uint8Array;
}
const manifest = (entries: ReadonlyArray<Entry>): C.SnapshotFile[] =>
  entries.map(({ path, mode, kind, bytes }) => ({ path, mode, kind, digest: digest(bytes) }));
/** Validate fixed link text in POSIX component order, shared by capture and stored evidence. */
export const validateSourceLinks = Effect.fnUntraced(function* (
  entries: ReadonlyArray<{ readonly path: string; readonly kind: "file" | "symlink" }>,
  links: ReadonlyMap<string, string>,
) {
  for (const entry of entries) {
    if (!safePath(entry.path))
      return yield* error("SOURCE_DENIED", "Source path is outside the allowed input.");
    const parts = entry.path.split("/");
    for (let i = 1; i < parts.length; i++)
      if (links.has(parts.slice(0, i).join("/")))
        return yield* error("SOURCE_DENIED", "Source path traverses a symbolic link.");
  }
  // POSIX expands a link before interpreting later parent components.
  for (const [name, target] of links) {
    const pending = [...name.split("/").slice(0, -1), ...target.split("/")];
    const resolved: string[] = [];
    let expansions = 0;
    if (target.startsWith("/") || target.includes("\0") || target.includes("\\"))
      return yield* error("SOURCE_DENIED", "Symbolic link leaves the allowed input.");
    while (pending.length > 0) {
      const component = pending.shift()!;
      if (component === "" || component === ".") continue;
      if (component === "..") {
        if (resolved.length === 0)
          return yield* error("SOURCE_DENIED", "Symbolic link leaves the allowed input.");
        resolved.pop();
        continue;
      }
      if (component.toLowerCase() === ".git")
        return yield* error("SOURCE_DENIED", "Symbolic link leaves the allowed input.");
      const prefix = [...resolved, component].join("/");
      const next = links.get(prefix);
      if (next === undefined) {
        resolved.push(component);
        continue;
      }
      if (++expansions > 40)
        return yield* error("SOURCE_DENIED", "Symbolic link chain is cyclic or too long.");
      if (next.startsWith("/") || next.includes("\0") || next.includes("\\"))
        return yield* error("SOURCE_DENIED", "Symbolic link leaves the allowed input.");
      pending.unshift(...next.split("/"));
    }
  }
});
const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const repositories = yield* RegisteredRepositories;
  const store = yield* ReviewStore.ReviewStore;
  const contained = yield* Reader.ContainedSourceReader;
  const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
    Stream.runFoldEffect(
      stream,
      () => Buffer.alloc(0),
      (acc, chunk) =>
        acc.length + chunk.length > 1024 * 1024
          ? Effect.fail(error("OUTPUT_LIMIT", "Required Git output exceeded its limit."))
          : Effect.succeed(Buffer.concat([acc, chunk])),
    );
  const git = Effect.fnUntraced(
    function* (root: string, args: ReadonlyArray<string>) {
      const handle = yield* spawner.spawn(
        ChildProcess.make(
          "/usr/bin/git",
          [
            "--no-pager",
            "--no-lazy-fetch",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.attributesFile=/dev/null",
            ...args,
          ],
          {
            cwd: root,
            env: {
              PATH: "/usr/bin:/bin",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_NO_REPLACE_OBJECTS: "1",
              GIT_NO_LAZY_FETCH: "1",
              GIT_ALLOW_PROTOCOL: "",
              GIT_TERMINAL_PROMPT: "0",
              GIT_OPTIONAL_LOCKS: "0",
              LC_ALL: "C",
            },
            extendEnv: false,
            stdin: "ignore",
            forceKillAfter: "1 second",
          },
        ),
      );
      const [stdout, , exitCode] = yield* Effect.all(
        [collect(handle.stdout), collect(handle.stderr), handle.exitCode],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) return yield* error("INVALID_REF", "Git input could not be resolved.");
      return stdout;
    },
    Effect.scoped,
    Effect.timeout("60 seconds"),
    Effect.mapError(mapError),
  );
  const resolve = Effect.fnUntraced(function* (root: string, ref: string) {
    const result = (yield* git(root, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${ref}^{commit}`,
    ]))
      .toString()
      .trim();
    if (!/^[0-9a-f]{40,64}$/.test(result))
      return yield* error("INVALID_REF", "Git input could not be resolved.");
    return result;
  });
  const validateEntries = (entries: ReadonlyArray<Entry>) =>
    validateSourceLinks(
      entries,
      new Map(
        entries
          .filter((entry) => entry.kind === "symlink")
          .map((entry) => [entry.path, Buffer.from(entry.bytes).toString("utf8")]),
      ),
    );
  const committed = Effect.fnUntraced(function* (
    root: string,
    commit: string,
    excluded: (name: string) => boolean,
  ) {
    const tree = yield* git(root, ["ls-tree", "-rz", "--full-tree", commit]);
    const entries: Entry[] = [];
    for (const record of tree.toString("utf8").split("\0").filter(Boolean)) {
      const tab = record.indexOf("\t");
      const name = record.slice(tab + 1);
      const [modeText, kind, object] = record.slice(0, tab).split(" ");
      if (tab < 0 || !safePath(name))
        return yield* error("SOURCE_DENIED", "Source path is outside the allowed input.");
      if (excluded(name)) continue;
      if (
        kind !== "blob" ||
        !modeText ||
        !object ||
        !["100644", "100755", "120000"].includes(modeText)
      )
        return yield* error(
          "UNSUPPORTED_INPUT",
          "Gitlinks and unsupported tree entries cannot be captured.",
        );
      entries.push({
        path: name,
        mode: Number.parseInt(modeText, 8),
        kind: modeText === "120000" ? "symlink" : "file",
        bytes: yield* git(root, ["cat-file", "blob", object]),
      });
    }
    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    yield* validateEntries(entries);
    return entries;
  });
  const saved = Effect.fnUntraced(function* (
    root: string,
    names: ReadonlyArray<string>,
    excluded: (name: string) => boolean,
    knownLinks: ReadonlySet<string>,
  ) {
    const entries: Entry[] = [];
    for (const name of names) {
      if (!safePath(name))
        return yield* error("SOURCE_DENIED", "Source path is outside the allowed input.");
      if (excluded(name)) continue;
      const content = yield* contained
        .read(root, name)
        .pipe(
          Effect.mapError((cause) =>
            cause.code === "SOURCE_DENIED" && knownLinks.has(name)
              ? error(
                  "UNSUPPORTED_INPUT",
                  "Saved symbolic links are unsupported; use committed input or remove the link.",
                )
              : cause,
          ),
        );
      if (content === null) continue;
      entries.push({ path: name, mode: content.mode, kind: "file", bytes: content.bytes });
    }
    return entries;
  });
  const registerLinks = Effect.fnUntraced(function* (
    snapshot: C.SourceSnapshot,
    entries: ReadonlyArray<Entry>,
  ) {
    for (const entry of entries.filter((entry) => entry.kind === "symlink")) {
      const content = { path: entry.path, text: Buffer.from(entry.bytes).toString("utf8") };
      yield* store.putArtifact({
        id: symlinkArtifactId(snapshot.id, digest(entry.bytes), entry.path),
        reviewId: null,
        snapshotId: snapshot.id,
        kind: "source",
        content,
        digest: digest(JSON.stringify(content)),
      });
    }
  });
  const materialize = Effect.fnUntraced(function* (
    repositoryId: string,
    baseCommit: string,
    headCommit: string | null,
    entries: ReadonlyArray<Entry>,
    requirementsDigest: string,
    configDigest: string,
  ) {
    const files = manifest(entries);
    const identity = {
      repositoryId,
      baseCommit,
      headCommit,
      files,
      requirementsDigest,
      configDigest,
    };
    const id = Schema.decodeUnknownSync(C.SnapshotId)(`snapshot-${digest(canonical(identity))}`);
    const original = yield* store.getSnapshot(id);
    if (original) {
      yield* registerLinks(original, entries);
      return original;
    }
    yield* fs.makeDirectory(repositories.storageRoot, { recursive: true });
    yield* contained.assertRoot(repositories.storageRoot);
    const storageRoot = repositories.storageRoot;
    const publication = path.join(storageRoot, id);
    const root = path.join(publication, "source");
    const marker = canonical(identity);
    const stage = yield* Effect.acquireRelease(
      fs.makeTempDirectory({ directory: storageRoot, prefix: ".capture-" }),
      (directory) => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.orDie),
    );
    for (const entry of entries) {
      const location = path.join(stage, "source", entry.path);
      yield* fs.makeDirectory(path.dirname(location), { recursive: true });
      if (entry.kind === "file") {
        yield* fs.writeFile(location, entry.bytes, { flag: "wx" });
        yield* fs.chmod(location, entry.mode === 0o100755 ? 0o755 : 0o644);
      }
    }
    // All links were validated, and are created only after ordinary parent directories.
    for (const entry of entries.filter((entry) => entry.kind === "symlink")) {
      const location = path.join(stage, "source", entry.path);
      yield* fs.makeDirectory(path.dirname(location), { recursive: true });
      yield* fs.symlink(Buffer.from(entry.bytes).toString("utf8"), location);
    }
    yield* fs.makeDirectory(path.join(stage, "source"), { recursive: true });
    yield* fs.writeFileString(path.join(stage, "manifest.json"), marker, { flag: "wx" });
    yield* fs.rename(stage, publication).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          fs
            .readFileString(path.join(publication, "manifest.json"))
            .pipe(
              Effect.flatMap((existing) =>
                existing === marker ? Effect.void : Effect.fail(cause),
              ),
            ),
      }),
    );
    const snapshot = { ...identity, id, root };
    yield* store.putSnapshot(snapshot);
    yield* registerLinks(snapshot, entries);
    return snapshot;
  }, Effect.scoped);
  const capture = Effect.fn("SnapshotService.capture")(function* (
    repositoryId: string,
    input: CaptureInput,
    requirements: CaptureRequirements,
    exclusions: ReadonlyArray<string>,
  ) {
    const registered = yield* repositories.get(repositoryId);
    if (!registered) return yield* error("SOURCE_DENIED", "Repository is not registered.");
    const root = registered.root;
    yield* contained.assertRoot(root);
    const declared = [...new Set(registered.untrackedPaths)].sort();
    const excludedPaths = [...new Set(exclusions)].sort();
    if ([...declared, ...excludedPaths].some((name) => !safePath(name)))
      return yield* error("SOURCE_DENIED", "Capture configuration contains an invalid path.");
    const excluded = (name: string) =>
      excludedPaths.some((prefix) => name === prefix || name.startsWith(`${prefix}/`));
    const configDigest = digest(
      canonical({
        producer: "fixed-snapshot-v3",
        containedReadProfile: "darwin-nofollow-any-regular-v1",
        captureSettings: registered.captureSettings,
        untrackedPaths: declared,
        exclusions: excludedPaths,
      }),
    );
    const requirementsDigest = digest(canonical(requirements));
    const baseCommit = yield* resolve(root, input.baseRef);
    const headCommit = yield* resolve(root, input.kind === "committed" ? input.headRef : "HEAD");
    const baseEntries = yield* committed(root, baseCommit, excluded);
    const headEntries = yield* committed(root, headCommit, excluded);
    let entries = headEntries;
    if (input.kind === "saved") {
      let stable = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        const paths = Effect.gen(function* () {
          const index = (yield* git(root, ["ls-files", "--cached", "-z"]))
            .toString("utf8")
            .split("\0")
            .filter(Boolean);
          return [...new Set([...index, ...declared])].sort();
        });
        const knownLinks = new Set(
          headEntries.filter((entry) => entry.kind === "symlink").map((entry) => entry.path),
        );
        const first = yield* saved(root, yield* paths, excluded, knownLinks);
        const second = yield* saved(root, yield* paths, excluded, knownLinks);
        if (canonical(manifest(first)) === canonical(manifest(second))) {
          entries = first;
          stable = true;
          break;
        }
      }
      if (!stable) return yield* error("UNSTABLE_INPUT", "Saved input changed during capture.");
    }
    const baseSnapshot = yield* materialize(
      repositoryId,
      baseCommit,
      baseCommit,
      baseEntries,
      requirementsDigest,
      configDigest,
    );
    const snapshot = yield* materialize(
      repositoryId,
      baseCommit,
      input.kind === "committed" ? headCommit : null,
      entries,
      requirementsDigest,
      configDigest,
    );
    return { baseSnapshot, snapshot };
  }, Effect.mapError(mapError));
  return SnapshotService.of({ capture });
});
export const layer = Layer.effect(SnapshotService, make);
