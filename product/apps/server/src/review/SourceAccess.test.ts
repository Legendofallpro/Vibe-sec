import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, Schema } from "effect";
import * as C from "@t3tools/contracts";
import * as A from "./SourceAccess.ts";
import * as Reader from "./ContainedSourceReader.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";
const fixture = async (bytes: string | Uint8Array = "hello needle\nsecond needle\n") => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "source-access-")),
  );
  const rig = await makeReviewRig();
  NodeFS.writeFileSync(NodePath.join(root, "code.txt"), bytes);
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
        digest: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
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
      NodeFS.rmSync(root, { force: true, recursive: true });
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
it("complete_utf8_read_preserves_bom_bytes_and_retained_normalized_artifact", async () => {
  const document =
    '{"version":1,"id":"bom","scopePaths":["app.ts"],"expectation":"Keep literal meaning."}\n';
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(document)]);
  const f = await fixture(bytes);
  try {
    const content = { path: "code.txt", text: document };
    const digest = NodeCrypto.createHash("sha256").update(JSON.stringify(content)).digest("hex");
    const historical = {
      id: C.ArtifactId.make(
        `source-${NodeCrypto.createHash("sha256").update(`${f.snapshot.id}:${digest}`).digest("hex")}`,
      ),
      reviewId: null,
      snapshotId: f.snapshot.id,
      kind: "source" as const,
      content,
      digest,
    };
    await f.rig.run(f.rig.store.putArtifact(historical));
    const artifact = await f.read("code.txt");
    expect(artifact.content.text).toBe(`\ufeff${document}`);
    expect(Buffer.from(String(artifact.content.text), "utf8")).toEqual(bytes);
    expect(
      NodeCrypto.createHash("sha256")
        .update(Buffer.from(String(artifact.content.text), "utf8"))
        .digest("hex"),
    ).toBe(f.snapshot.files[0]!.digest);
    expect(artifact.id).not.toBe(historical.id);
    expect(await f.rig.run(f.rig.store.getArtifact(historical.id))).toEqual(historical);
  } finally {
    await f.dispose();
  }
});
it("escaping_symlink_is_denied", async () => {
  const f = await fixture();
  try {
    NodeFS.rmSync(NodePath.join(f.root, "code.txt"));
    NodeFS.symlinkSync("/etc/passwd", NodePath.join(f.root, "code.txt"));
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
    NodeFS.writeFileSync(NodePath.join(f.root, "code.txt"), "tampered");
    await expect(f.read("code.txt")).rejects.toThrow();
  } finally {
    await f.dispose();
  }
});
it("literal_search_works_with_binary_files_in_a_snapshot", async () => {
  const f = await fixture();
  try {
    const bytes = Buffer.from([0, 255, 128]);
    NodeFS.writeFileSync(NodePath.join(f.root, "binary"), bytes);
    const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
      ...f.snapshot,
      id: "binary-snapshot",
      files: [
        ...f.snapshot.files,
        {
          path: "binary",
          mode: 33188,
          kind: "file",
          digest: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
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
    NodeFS.symlinkSync("code.txt", NodePath.join(f.root, "link"));
    const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
      ...f.snapshot,
      id: "link-snapshot",
      files: [
        {
          path: "link",
          mode: 40960,
          kind: "symlink",
          digest: NodeCrypto.createHash("sha256").update("code.txt").digest("hex"),
        },
      ],
    });
    await f.rig.run(f.rig.store.putSnapshot(snapshot));
    const content = { path: "link", text: "code.txt" };
    await f.rig.run(
      f.rig.store.putArtifact({
        id: Schema.decodeUnknownSync(C.ArtifactId)(
          `source-link-${snapshot.id}-${NodeCrypto.createHash("sha256")
            .update(JSON.stringify(["link", snapshot.files[0]!.digest]))
            .digest("hex")}`,
        ),
        reviewId: null,
        snapshotId: snapshot.id,
        kind: "source",
        content,
        digest: NodeCrypto.createHash("sha256").update(JSON.stringify(content)).digest("hex"),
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
      NodeFS.symlinkSync(target, NodePath.join(f.root, "link"));
      const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
        ...f.snapshot,
        id: "escape-snapshot",
        files: [
          {
            path: "link",
            mode: 40960,
            kind: "symlink",
            digest: NodeCrypto.createHash("sha256").update(target).digest("hex"),
          },
        ],
      });
      await f.rig.run(f.rig.store.putSnapshot(snapshot));
      const content = { path: "link", text: target };
      await f.rig.run(
        f.rig.store.putArtifact({
          id: Schema.decodeUnknownSync(C.ArtifactId)(
            `source-link-${snapshot.id}-${NodeCrypto.createHash("sha256")
              .update(JSON.stringify(["link", snapshot.files[0]!.digest]))
              .digest("hex")}`,
          ),
          reviewId: null,
          snapshotId: snapshot.id,
          kind: "source",
          content,
          digest: NodeCrypto.createHash("sha256").update(JSON.stringify(content)).digest("hex"),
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
  const outside = NodeFS.mkdtempSync("/private/tmp/source-outside-");
  let attempted = false;
  try {
    NodeFS.writeFileSync(NodePath.join(outside, "code"), "hello needle\nsecond needle\n");
    const files = Layer.succeed(Reader.NodeSourceFiles, {
      open: async (name, flags) => {
        if (name === NodePath.join(f.root, "code.txt")) {
          attempted = true;
          NodeFS.rmSync(name);
          NodeFS.symlinkSync(NodePath.join(outside, "code"), name);
        }
        return NodeFSP.open(name, flags);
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
    NodeFS.rmSync(outside, { recursive: true, force: true });
  }
});
