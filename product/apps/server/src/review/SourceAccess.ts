import { createHash } from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import * as ReviewStore from "./ReviewStore.ts";

export class SourceAccess extends Context.Service<
  SourceAccess,
  {
    readonly read: (
      snapshotId: C.SnapshotId,
      path: string,
    ) => Effect.Effect<ReviewStore.StoredArtifact, C.ReviewError>;
    readonly search: (
      snapshotId: C.SnapshotId,
      query: string,
    ) => Effect.Effect<ReviewStore.StoredArtifact, C.ReviewError>;
  }
>()("t3/review/SourceAccess") {}
const denied = () =>
  new C.ReviewError({
    code: "SOURCE_DENIED",
    message: "Source is outside the registered snapshot or has changed.",
    field: null,
    retry: "none",
  });
const mapError = (cause: unknown) => (cause instanceof C.ReviewError ? cause : denied());
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const safePath = (value: string) =>
  value.length > 0 &&
  !value.includes("\0") &&
  !value.includes("\\") &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const store = yield* ReviewStore.ReviewStore;
  const snapshot = Effect.fnUntraced(function* (id: C.SnapshotId) {
    const value = yield* store.getSnapshot(id);
    if (!value) return yield* denied();
    return value;
  });
  const content = Effect.fnUntraced(function* (value: C.SourceSnapshot, name: string) {
    const file = value.files.find((item) => item.path === name);
    if (!safePath(name) || !file) return yield* denied();
    const root = yield* fs.realPath(value.root);
    const location = path.join(root, name);
    const pieces = name.split("/");
    for (let i = 1; i < pieces.length; i++) {
      const link = yield* fs
        .readLink(path.join(root, ...pieces.slice(0, i)))
        .pipe(Effect.orElseSucceed(() => null));
      if (link !== null) return yield* denied();
    }
    let bytes: Uint8Array;
    if (file.kind === "symlink") {
      // Source evidence records a link's target text; it never follows the link.
      const target = yield* fs.readLink(location);
      const destination = path.relative(root, path.resolve(path.dirname(location), target));
      if (
        path.isAbsolute(target) ||
        target.includes("\0") ||
        target.includes("\\") ||
        !safePath(destination)
      )
        return yield* denied();
      bytes = Buffer.from(target);
    } else {
      const link = yield* fs.readLink(location).pipe(Effect.orElseSucceed(() => null));
      if (link !== null) return yield* denied();
      const relative = path.relative(root, yield* fs.realPath(location));
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
        return yield* denied();
      bytes = yield* fs.readFile(location);
    }
    if (bytes.length > 1024 * 1024 || digest(bytes) !== file.digest) return yield* denied();
    return bytes;
  });
  const register = Effect.fnUntraced(function* (snapshotId: C.SnapshotId, content: C.JsonObject) {
    const body = JSON.stringify(content);
    if (Buffer.byteLength(body) > 1024 * 1024)
      return yield* new C.ReviewError({
        code: "OUTPUT_LIMIT",
        message: "Source result exceeded its limit.",
        field: null,
        retry: "none",
      });
    const hash = digest(body);
    const artifact: ReviewStore.StoredArtifact = {
      id: Schema.decodeUnknownSync(C.ArtifactId)(`source-${digest(`${snapshotId}:${hash}`)}`),
      reviewId: null,
      snapshotId,
      kind: "source",
      content,
      digest: hash,
    };
    yield* store.putArtifact(artifact);
    return artifact;
  });
  const read = Effect.fn("SourceAccess.read")(function* (id: C.SnapshotId, name: string) {
    const value = yield* snapshot(id);
    const bytes = yield* content(value, name);
    const text = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    return yield* register(
      id,
      text !== null && !text.includes("\0")
        ? { path: name, text }
        : { path: name, encoding: "base64", data: Buffer.from(bytes).toString("base64") },
    );
  }, Effect.mapError(mapError));
  const search = Effect.fn("SourceAccess.search")(function* (id: C.SnapshotId, query: string) {
    if (!query || Buffer.byteLength(query) > 4096) return yield* denied();
    const value = yield* snapshot(id);
    const matches: Array<{ path: string; line: number; text: string }> = [];
    let size = Buffer.byteLength(query);
    for (const file of value.files) {
      const bytes = yield* content(value, file.path);
      const text = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (text === null || text.includes("\0")) continue;
      for (const [index, line] of text.split("\n").entries()) {
        if (!line.includes(query)) continue;
        const match = { path: file.path, line: index + 1, text: line };
        size += Buffer.byteLength(JSON.stringify(match));
        if (size > 1024 * 1024)
          return yield* new C.ReviewError({
            code: "OUTPUT_LIMIT",
            message: "Source result exceeded its limit.",
            field: null,
            retry: "none",
          });
        matches.push(match);
      }
    }
    return yield* register(id, { query, matches });
  }, Effect.mapError(mapError));
  return SourceAccess.of({ read, search });
});
export const layer = Layer.effect(SourceAccess, make);
