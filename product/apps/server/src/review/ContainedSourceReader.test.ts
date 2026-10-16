import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, renameSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import * as R from "./ContainedSourceReader.ts";
const fixture = () => {
  const directory = mkdtempSync("/private/tmp/contained-reader-");
  const root = join(directory, "root");
  const outside = join(directory, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  mkdirSync(join(root, "dir"));
  writeFileSync(join(root, "dir/code"), "INSIDE");
  writeFileSync(join(outside, "code"), "OUTSIDE");
  return {
    directory,
    root,
    outside,
    dispose: () => rmSync(directory, { recursive: true, force: true }),
  };
};
const layer = R.nodeLayer.pipe(Layer.provide(NodeServices.layer));
it.effect("contained_reads_use_regular_descriptor_bytes_and_mode", () =>
  Effect.gen(function* () {
    const f = fixture();
    try {
      const reader = yield* R.ContainedSourceReader;
      yield* reader.assertRoot(f.root);
      const result = yield* reader.read(f.root, "dir/code");
      expect(Buffer.from(result!.bytes).toString()).toBe("INSIDE");
      expect(result?.mode).toBe(0o100644);
    } finally {
      f.dispose();
    }
  }).pipe(Effect.provide(layer)),
);
it.effect("leaf_ancestor_and_root_symlink_swaps_are_denied_at_actual_open", () =>
  Effect.gen(function* () {
    const f = fixture();
    try {
      const reader = yield* R.ContainedSourceReader;
      rmSync(join(f.root, "dir/code"));
      symlinkSync(join(f.outside, "code"), join(f.root, "dir/code"));
      expect((yield* Effect.flip(reader.read(f.root, "dir/code"))).code).toBe("SOURCE_DENIED");
      rmSync(join(f.root, "dir"), { recursive: true });
      symlinkSync(f.outside, join(f.root, "dir"));
      expect((yield* Effect.flip(reader.read(f.root, "dir/code"))).code).toBe("SOURCE_DENIED");
      renameSync(f.root, join(f.directory, "original-root"));
      symlinkSync(f.outside, f.root);
      expect((yield* Effect.flip(reader.assertRoot(f.root))).code).toBe("SOURCE_DENIED");
      expect((yield* Effect.flip(reader.read(f.root, "code"))).code).toBe("SOURCE_DENIED");
    } finally {
      f.dispose();
    }
  }).pipe(Effect.provide(layer)),
);
it.effect("path_swap_between_request_and_open_cannot_read_outside_bytes", () => {
  const f = fixture();
  let attempted = false;
  const files = Layer.succeed(R.NodeSourceFiles, {
    open: async (name, flags) => {
      if (name === join(f.root, "dir/code")) {
        attempted = true;
        renameSync(join(f.root, "dir"), join(f.root, "original-dir"));
        symlinkSync(f.outside, join(f.root, "dir"));
      }
      return open(name, flags);
    },
  });
  return Effect.gen(function* () {
    const reader = yield* R.ContainedSourceReader;
    const result = yield* Effect.flip(reader.read(f.root, "dir/code"));
    expect(attempted).toBe(true);
    expect(result.code).toBe("SOURCE_DENIED");
  }).pipe(
    Effect.provide(R.layer.pipe(Layer.provide(files), Layer.provide(NodeServices.layer))),
    Effect.ensuring(Effect.sync(f.dispose)),
  );
});
it.effect("opened_descriptor_keeps_inside_bytes_after_path_replacement", () => {
  const f = fixture();
  const files = Layer.succeed(R.NodeSourceFiles, {
    open: async (name, flags) => {
      const descriptor = await open(name, flags);
      if (name === join(f.root, "dir/code")) {
        renameSync(join(f.root, "dir"), join(f.root, "original-dir"));
        symlinkSync(f.outside, join(f.root, "dir"));
      }
      return descriptor;
    },
  });
  return Effect.gen(function* () {
    const reader = yield* R.ContainedSourceReader;
    const result = yield* reader.read(f.root, "dir/code");
    expect(Buffer.from(result!.bytes).toString()).toBe("INSIDE");
  }).pipe(
    Effect.provide(R.layer.pipe(Layer.provide(files), Layer.provide(NodeServices.layer))),
    Effect.ensuring(Effect.sync(f.dispose)),
  );
});
it.effect("missing_deleted_paths_and_invalid_paths_have_distinct_results", () =>
  Effect.gen(function* () {
    const f = fixture();
    try {
      const reader = yield* R.ContainedSourceReader;
      expect(yield* reader.read(f.root, "missing")).toBeNull();
      for (const name of ["../outside/code", "/etc/passwd", ".git/config", "./dir/code"])
        expect((yield* Effect.flip(reader.read(f.root, name))).code).toBe("SOURCE_DENIED");
    } finally {
      f.dispose();
    }
  }).pipe(Effect.provide(layer)),
);
it.effect("descriptor_fstat_rejects_directories_and_oversized_files", () =>
  Effect.gen(function* () {
    const f = fixture();
    try {
      const reader = yield* R.ContainedSourceReader;
      expect((yield* Effect.flip(reader.read(f.root, "dir"))).code).toBe("UNSUPPORTED_INPUT");
      writeFileSync(join(f.root, "large"), Buffer.alloc(1024 * 1024 + 1));
      expect((yield* Effect.flip(reader.read(f.root, "large"))).code).toBe("OUTPUT_LIMIT");
    } finally {
      f.dispose();
    }
  }).pipe(Effect.provide(layer)),
);
it.effect("ignored_no_follow_flags_fail_production_layer_acquisition", () => {
  const files = Layer.succeed(R.NodeSourceFiles, {
    open: (name, flags) => open(name, flags & ~0x20000000),
  });
  return Effect.gen(function* () {
    const result = yield* Effect.flatMap(R.ContainedSourceReader, (reader) =>
      reader.assertRoot("/private/tmp"),
    ).pipe(
      Effect.provide(R.layer.pipe(Layer.provide(files), Layer.provide(NodeServices.layer))),
      Effect.match({ onFailure: (error) => error.code, onSuccess: () => "accepted" }),
    );
    expect(result).toBe("UNSUPPORTED_INPUT");
  });
});
