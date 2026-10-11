import { mkdtempSync, writeFileSync, rmSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Schema } from "effect";
import * as C from "@t3tools/contracts";
import * as A from "./SourceAccess.ts";
import * as Reader from "./ContainedSourceReader.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";
const fixture = async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "source-access-")));
  const rig = await makeReviewRig();
  writeFileSync(join(root, "code.txt"), "hello needle\nsecond needle\n");
  const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
    id: "source-fixed",
    repositoryId: "repo",
    baseCommit: "base",
    headCommit: "head",
    root,
    requirementsDigest: "r",
    configDigest: "c",
    files: [
      {
        path: "code.txt",
        mode: 33188,
        kind: "file",
        digest: createHash("sha256").update("hello needle\nsecond needle\n").digest("hex"),
      },
    ],
  });
  await rig.run(rig.store.putSnapshot(snapshot));
  const layer = A.layer.pipe(Layer.provide(Reader.nodeLayer), Layer.provide(NodeServices.layer));
  const read = (path: string) =>
    rig.run(
      Effect.flatMap(A.SourceAccess, (service) => service.read(snapshot.id, path)).pipe(
        Effect.provide(layer),
      ),
    );
  return {
    root,
    rig,
    snapshot,
    layer,
    read,
    dispose: async () => {
      await rig.dispose();
      rmSync(root, { force: true, recursive: true });
    },
  };
};
it("source_reads_and_literal_search_register_root_free_artifacts", async () => {
  const f = await fixture();
  try {
    const artifact = await f.read("code.txt");
    expect(artifact.content).toEqual({ path: "code.txt", text: "hello needle\nsecond needle\n" });
    expect(await f.rig.run(f.rig.store.getArtifact(artifact.id))).toEqual(artifact);
    const search = await f.rig.run(
      Effect.flatMap(A.SourceAccess, (service) => service.search(f.snapshot.id, "needle")).pipe(
        Effect.provide(f.layer),
      ),
    );
    expect(search.content).toEqual({
      query: "needle",
      matches: [
        { path: "code.txt", line: 1, text: "hello needle" },
        { path: "code.txt", line: 2, text: "second needle" },
      ],
    });
    expect(JSON.stringify(search)).not.toContain(f.root);
    expect(search.reviewId).toBeNull();
    expect(search.kind).toBe("source");
  } finally {
    await f.dispose();
  }
});
it("escaping_symlink_is_denied", async () => {
  const f = await fixture();
  try {
    rmSync(join(f.root, "code.txt"));
    symlinkSync("/etc/passwd", join(f.root, "code.txt"));
    await expect(f.read("code.txt")).rejects.toThrow();
  } finally {
    await f.dispose();
  }
});
it("unregistered_paths_and_snapshots_are_denied", async () => {
  const f = await fixture();
  try {
    for (const path of ["../outside", "/etc/passwd", ".git/config", "missing", "./code.txt"])
      await expect(f.read(path)).rejects.toThrow();
    const error = await f.rig.run(
      Effect.flatMap(A.SourceAccess, (service) =>
        Effect.flip(service.read(Schema.decodeUnknownSync(C.SnapshotId)("unknown"), "code.txt")),
      ).pipe(Effect.provide(f.layer)),
    );
    expect(error.code).toBe("SOURCE_DENIED");
  } finally {
    await f.dispose();
  }
});
it("modified_snapshot_bytes_are_denied", async () => {
  const f = await fixture();
  try {
    writeFileSync(join(f.root, "code.txt"), "tampered");
    await expect(f.read("code.txt")).rejects.toThrow();
  } finally {
    await f.dispose();
  }
});
it("literal_search_works_with_binary_files_in_a_snapshot", async () => {
  const f = await fixture();
  try {
    const bytes = Buffer.from([0, 255, 128]);
    writeFileSync(join(f.root, "binary"), bytes);
    const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
      ...f.snapshot,
      id: "binary-snapshot",
      files: [
        ...f.snapshot.files,
        {
          path: "binary",
          mode: 33188,
          kind: "file",
          digest: createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    });
    await f.rig.run(f.rig.store.putSnapshot(snapshot));
    const result = await f.rig.run(
      Effect.flatMap(A.SourceAccess, (service) => service.search(snapshot.id, "needle")).pipe(
        Effect.provide(f.layer),
      ),
    );
    expect(result.content.matches).toHaveLength(2);
    const read = await f.rig.run(
      Effect.flatMap(A.SourceAccess, (service) => service.read(snapshot.id, "binary")).pipe(
        Effect.provide(f.layer),
      ),
    );
    expect(read.content).toEqual({ path: "binary", encoding: "base64", data: "AP+A" });
  } finally {
    await f.dispose();
  }
});
it("registered_symlink_evidence_returns_target_without_following_it", async () => {
  const f = await fixture();
  try {
    symlinkSync("code.txt", join(f.root, "link"));
    const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
      ...f.snapshot,
      id: "link-snapshot",
      files: [
        {
          path: "link",
          mode: 40960,
          kind: "symlink",
          digest: createHash("sha256").update("code.txt").digest("hex"),
        },
      ],
    });
    await f.rig.run(f.rig.store.putSnapshot(snapshot));
    const content = { path: "link", text: "code.txt" };
    await f.rig.run(
      f.rig.store.putArtifact({
        id: Schema.decodeUnknownSync(C.ArtifactId)(
          `source-link-${snapshot.id}-${createHash("sha256")
            .update(JSON.stringify(["link", snapshot.files[0]!.digest]))
            .digest("hex")}`,
        ),
        reviewId: null,
        snapshotId: snapshot.id,
        kind: "source",
        content,
        digest: createHash("sha256").update(JSON.stringify(content)).digest("hex"),
      }),
    );
    const result = await f.rig.run(
      Effect.flatMap(A.SourceAccess, (s) => s.read(snapshot.id, "link")).pipe(
        Effect.provide(f.layer),
      ),
    );
    expect(result.content).toEqual({ path: "link", text: "code.txt" });
  } finally {
    await f.dispose();
  }
});
it.each(["/etc/passwd", "../outside"])(
  "registered_escaping_symlink_%s_is_denied",
  async (target) => {
    const f = await fixture();
    try {
      symlinkSync(target, join(f.root, "link"));
      const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
        ...f.snapshot,
        id: "escape-snapshot",
        files: [
          {
            path: "link",
            mode: 40960,
            kind: "symlink",
            digest: createHash("sha256").update(target).digest("hex"),
          },
        ],
      });
      await f.rig.run(f.rig.store.putSnapshot(snapshot));
      const content = { path: "link", text: target };
      await f.rig.run(
        f.rig.store.putArtifact({
          id: Schema.decodeUnknownSync(C.ArtifactId)(
            `source-link-${snapshot.id}-${createHash("sha256")
              .update(JSON.stringify(["link", snapshot.files[0]!.digest]))
              .digest("hex")}`,
          ),
          reviewId: null,
          snapshotId: snapshot.id,
          kind: "source",
          content,
          digest: createHash("sha256").update(JSON.stringify(content)).digest("hex"),
        }),
      );
      const error = await f.rig.run(
        Effect.flatMap(A.SourceAccess, (s) => Effect.flip(s.read(snapshot.id, "link"))).pipe(
          Effect.provide(f.layer),
        ),
      );
      expect(error.code).toBe("SOURCE_DENIED");
    } finally {
      await f.dispose();
    }
  },
);
it("source_access_denies_a_swap_at_actual_open_even_when_outside_bytes_match", async () => {
  const f = await fixture();
  const outside = mkdtempSync("/private/tmp/source-outside-");
  let attempted = false;
  try {
    writeFileSync(join(outside, "code"), "hello needle\nsecond needle\n");
    const files = Layer.succeed(Reader.NodeSourceFiles, {
      open: async (name, flags) => {
        if (name === join(f.root, "code.txt")) {
          attempted = true;
          rmSync(name);
          symlinkSync(join(outside, "code"), name);
        }
        return open(name, flags);
      },
    });
    const layer = A.layer.pipe(
      Layer.provide(Reader.layer.pipe(Layer.provide(files))),
      Layer.provide(NodeServices.layer),
    );
    const result = await f.rig.run(
      Effect.flatMap(A.SourceAccess, (s) => Effect.flip(s.read(f.snapshot.id, "code.txt"))).pipe(
        Effect.provide(layer),
      ),
    );
    expect(attempted).toBe(true);
    expect(result.code).toBe("SOURCE_DENIED");
  } finally {
    await f.dispose();
    rmSync(outside, { recursive: true, force: true });
  }
});
