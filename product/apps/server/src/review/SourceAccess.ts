import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as ReviewStore from "./ReviewStore.ts";
import * as Reader from "./ContainedSourceReader.ts";
import * as Snapshots from "./SnapshotService.ts";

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
const digest = (bytes: Uint8Array | string) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const safePath = (value: string) =>
  value.length > 0 &&
  !value.includes("\0") &&
  !value.includes("\\") &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const make = Effect.gen(function* () {
  const contained = yield* Reader.ContainedSourceReader;
  const store = yield* ReviewStore.ReviewStore;
  const snapshot = Effect.fnUntraced(function* (id: C.SnapshotId) {
    const value = yield* store.getSnapshot(id);
    if (!value) return yield* denied();
    return value;
  });
  const content = Effect.fnUntraced(function* (value: C.SourceSnapshot, name: string) {
    const file = value.files.find((item) => item.path === name);
    if (!safePath(name) || !file) return yield* denied();
    let bytes: Uint8Array;
    if (file.kind === "symlink") {
      // Validate the complete fixed link manifest; no mutable host target is reopened.
      const links = new Map<string, string>();
      for (const link of value.files.filter((entry) => entry.kind === "symlink")) {
        const artifact = yield* store.getArtifact(
          Snapshots.symlinkArtifactId(value.id, link.digest, link.path),
        );
        if (
          !artifact ||
          artifact.kind !== "source" ||
          artifact.snapshotId !== value.id ||
          artifact.reviewId !== null
        )
          return yield* denied();
        const evidence = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ path: Schema.String, text: Schema.String }),
        )(artifact.content).pipe(Effect.mapError(denied));
        if (
          evidence.path !== link.path ||
          digest(JSON.stringify(artifact.content)) !== artifact.digest ||
          Buffer.byteLength(evidence.text) > 1024 * 1024 ||
          digest(evidence.text) !== link.digest
        )
          return yield* denied();
        links.set(link.path, evidence.text);
      }
      yield* Snapshots.validateSourceLinks(value.files, links);
      bytes = Buffer.from(links.get(name)!);
    } else {
      const result = yield* contained.read(value.root, name);
      if (result === null) return yield* denied();
      bytes = result.bytes;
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
      try: () => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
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
