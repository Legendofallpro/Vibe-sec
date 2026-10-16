import { constants } from "node:fs";
import {
  open,
  mkdtemp,
  mkdir,
  writeFile,
  symlink,
  rename,
  rm,
  type FileHandle,
} from "node:fs/promises";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Path, Predicate } from "effect";

export interface ContainedFile {
  readonly bytes: Uint8Array;
  readonly mode: number;
}
/** Narrow Node boundary: callers supply production open, tests interpose on actual open. */
export class NodeSourceFiles extends Context.Service<
  NodeSourceFiles,
  {
    readonly open: (path: string, flags: number) => Promise<FileHandle>;
  }
>()("t3/review/NodeSourceFiles") {}
export class ContainedSourceReader extends Context.Service<
  ContainedSourceReader,
  {
    readonly assertRoot: (canonicalRoot: string) => Effect.Effect<void, C.ReviewError>;
    readonly read: (
      canonicalRoot: string,
      relativePath: string,
    ) => Effect.Effect<ContainedFile | null, C.ReviewError>;
  }
>()("t3/review/ContainedSourceReader") {}
// Darwin fcntl.h; tested on the supported macOS host with Node 24.13.1.
// O_NOFOLLOW_ANY rejects links in every component. Combining O_NOFOLLOW is invalid.
const NOFOLLOW_ANY = 0x20000000;
const LIMIT = 1024 * 1024;
const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const denied = () =>
  error("SOURCE_DENIED", "Source path changed or is outside the registered input.");
const safePath = (value: string) =>
  value.length > 0 &&
  !value.includes("\0") &&
  !value.includes("\\") &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const files = yield* NodeSourceFiles;
  // Verify kernel behavior, including runtimes that might ignore an unknown numeric flag.
  yield* Effect.tryPromise({
    try: async () => {
      const unsupported = () =>
        error("UNSUPPORTED_INPUT", "This host cannot enforce contained source reads.");
      if (process.platform !== "darwin") throw unsupported();
      const directory = await mkdtemp("/private/tmp/review-nofollow-probe-");
      try {
        const root = path.join(directory, "root");
        const outside = path.join(directory, "outside");
        await mkdir(root);
        await mkdir(outside);
        await mkdir(path.join(root, "dir"));
        await writeFile(path.join(root, "dir/file"), "INSIDE");
        await writeFile(path.join(outside, "file"), "OUTSIDE");
        const fileFlags = constants.O_RDONLY | constants.O_NONBLOCK | NOFOLLOW_ANY;
        const rootFlags = constants.O_RDONLY | constants.O_DIRECTORY | NOFOLLOW_ANY;
        const positive = await files.open(path.join(root, "dir/file"), fileFlags);
        try {
          if (!(await positive.stat()).isFile() || (await positive.readFile("utf8")) !== "INSIDE")
            throw unsupported();
        } finally {
          await positive.close();
        }
        const expectLinkDenial = async (name: string, flags: number) => {
          let handle: FileHandle;
          try {
            handle = await files.open(name, flags);
          } catch (cause) {
            if (Predicate.hasProperty(cause, "code") && cause.code === "ELOOP") return;
            throw unsupported();
          }
          await handle.close();
          throw unsupported();
        };
        await symlink(path.join(outside, "file"), path.join(root, "leaf"));
        await expectLinkDenial(path.join(root, "leaf"), fileFlags);
        await rename(path.join(root, "dir"), path.join(root, "original-dir"));
        await symlink(outside, path.join(root, "dir"));
        await expectLinkDenial(path.join(root, "dir/file"), fileFlags);
        await rename(root, path.join(directory, "original-root"));
        await symlink(outside, root);
        await expectLinkDenial(path.join(root, "file"), fileFlags);
        await expectLinkDenial(root, rootFlags);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
    catch: () => error("UNSUPPORTED_INPUT", "This host cannot enforce contained source reads."),
  });
  const validateRoot = Effect.fnUntraced(function* (root: string) {
    if (process.platform !== "darwin")
      return yield* error(
        "UNSUPPORTED_INPUT",
        "Contained source reads require the supported macOS host.",
      );
    // Registration must have authorized this physical path already. Never realpath it again.
    if (
      !path.isAbsolute(root) ||
      path.normalize(root) !== root ||
      root.includes("\0") ||
      root.includes("\\")
    )
      return yield* denied();
  });
  const descriptor = (name: string, flags: number) =>
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () => files.open(name, flags),
        catch: (cause) =>
          Predicate.hasProperty(cause, "code") && cause.code === "ENOENT"
            ? error("SOURCE_MISSING", "Source file is absent.")
            : denied(),
      }),
      (handle) =>
        Effect.tryPromise({ try: () => handle.close(), catch: denied }).pipe(Effect.orDie),
    );
  const assertRoot = Effect.fn("ContainedSourceReader.assertRoot")(
    function* (root: string) {
      yield* validateRoot(root);
      const handle = yield* descriptor(
        root,
        constants.O_RDONLY | constants.O_DIRECTORY | NOFOLLOW_ANY,
      );
      const info = yield* Effect.tryPromise({ try: () => handle.stat(), catch: denied });
      if (!info.isDirectory()) return yield* denied();
    },
    Effect.scoped,
    Effect.mapError((cause) => (cause.code === "SOURCE_MISSING" ? denied() : cause)),
  );
  const read = Effect.fn("ContainedSourceReader.read")(
    function* (root: string, relativePath: string) {
      yield* assertRoot(root);
      if (!safePath(relativePath)) return yield* denied();
      const handle = yield* descriptor(
        path.join(root, relativePath),
        constants.O_RDONLY | constants.O_NONBLOCK | NOFOLLOW_ANY,
      );
      const info = yield* Effect.tryPromise({ try: () => handle.stat(), catch: denied });
      if (!info.isFile())
        return yield* error("UNSUPPORTED_INPUT", "Contained saved source must be a regular file.");
      if (info.size > LIMIT)
        return yield* error("OUTPUT_LIMIT", "Source content exceeded its limit.");
      const bytes = yield* Effect.tryPromise({
        try: async () => {
          const chunks: Buffer[] = [];
          let total = 0;
          for (;;) {
            const buffer = Buffer.alloc(Math.min(65536, LIMIT + 1 - total));
            const result = await handle.read(buffer, 0, buffer.length, total);
            if (result.bytesRead === 0) break;
            chunks.push(buffer.subarray(0, result.bytesRead));
            total += result.bytesRead;
            if (total > LIMIT) throw error("OUTPUT_LIMIT", "Source content exceeded its limit.");
          }
          return Buffer.concat(chunks, total);
        },
        catch: (cause) => (cause instanceof C.ReviewError ? cause : denied()),
      });
      return { bytes, mode: (info.mode & 0o111) !== 0 ? 0o100755 : 0o100644 };
    },
    Effect.scoped,
    Effect.catchIf(
      (cause) => cause.code === "SOURCE_MISSING",
      () => Effect.succeed(null),
    ),
  );
  return ContainedSourceReader.of({ assertRoot, read });
});
export const layer = Layer.effect(ContainedSourceReader, make);
export const nodeLayer = layer.pipe(Layer.provide(Layer.succeed(NodeSourceFiles, { open })));
