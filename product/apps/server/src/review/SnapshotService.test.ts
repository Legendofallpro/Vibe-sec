import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  symlinkSync,
  chmodSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Layer } from "effect";
import * as S from "./SnapshotService.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

const fixture = async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "review-snapshot-")));
  const root = join(directory, "repository");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, {
      cwd: root,
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    })
      .toString()
      .trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(root, "code.txt"), "original\n");
  writeFileSync(join(root, ".gitignore"), ".env\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const rig = await makeReviewRig();
  const repository: S.RegisteredRepository = {
    root,
    untrackedPaths: ["declared.txt"],
    captureSettings: { schemaVersion: 1, producer: "fixture-v1" },
  };
  const environment = Layer.succeed(S.RegisteredRepositories, {
    storageRoot: join(directory, "snapshots"),
    get: (id) => Effect.succeed(id === "repo" ? repository : null),
  });
  const serviceLayer = S.layer.pipe(Layer.provide(environment), Layer.provide(NodeServices.layer));
  const capture = (
    input: S.CaptureInput = { kind: "committed", baseRef: base, headRef: "HEAD" },
    requirements: S.CaptureRequirements = [],
    exclusions: string[] = [],
  ) =>
    rig.run(
      Effect.flatMap(S.SnapshotService, (service) =>
        service.capture("repo", input, requirements, exclusions),
      ).pipe(Effect.provide(serviceLayer)),
    );
  return {
    root,
    directory,
    git,
    base,
    rig,
    repository,
    environment,
    capture,
    dispose: async () => {
      await rig.dispose();
      rmSync(directory, { recursive: true, force: true });
    },
  };
};
describe("fixed snapshot capture", () => {
  it("committed_content_survives_branch_movement", async () => {
    const f = await fixture();
    try {
      const first = await f.capture();
      writeFileSync(join(f.root, "code.txt"), "later\n");
      f.git("add", ".");
      f.git("commit", "-qm", "later");
      expect(readFileSync(join(first.snapshot.root, "code.txt"), "utf8")).toBe("original\n");
      expect(first.snapshot.files.find((file) => file.path === "code.txt")?.digest).toBe(
        "25718360e05d3c2d0963d1381e9dd4dae5fca789244ee4b9f861adcc0cc96218",
      );
      expect((await f.rig.run(f.rig.store.getSnapshot(first.snapshot.id)))?.headCommit).toBe(
        f.base,
      );
      expect((await f.capture()).snapshot.id).not.toBe(first.snapshot.id);
    } finally {
      await f.dispose();
    }
  });
  it("saved_capture_retries_three_times", async () => {
    const f = await fixture();
    let reads = 0;
    try {
      const racingFs = Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          return {
            ...fs,
            readFile: (path: string) =>
              fs.readFile(path).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    if (path === join(f.root, "code.txt")) writeFileSync(path, `race-${++reads}\n`);
                  }),
                ),
              ),
          };
        }),
      ).pipe(Layer.provide(NodeServices.layer));
      const layer = S.layer.pipe(
        Layer.provide(f.environment),
        Layer.provide(racingFs),
        Layer.provide(NodeServices.layer),
      );
      const error = await f.rig.run(
        Effect.flatMap(S.SnapshotService, (service) =>
          Effect.flip(service.capture("repo", { kind: "saved", baseRef: f.base }, [], [])),
        ).pipe(Effect.provide(layer)),
      );
      expect(error.code).toBe("UNSTABLE_INPUT");
      expect(reads).toBe(6);
    } finally {
      await f.dispose();
    }
  });
  it("git_hooks_are_not_run", async () => {
    const f = await fixture();
    try {
      const canary = join(f.directory, "canary");
      const hook = join(f.root, ".git/hooks/post-checkout");
      writeFileSync(hook, `#!/bin/sh\ntouch '${canary}'\n`);
      chmodSync(hook, 0o755);
      const before = f.git("status", "--porcelain=v1");
      await f.capture();
      expect(existsSync(canary)).toBe(false);
      expect(f.git("status", "--porcelain=v1")).toBe(before);
    } finally {
      await f.dispose();
    }
  });
  it("public_snapshot_omits_backend_root", async () => {
    const f = await fixture();
    try {
      const captured = await f.capture();
      expect(JSON.stringify(S.publicSnapshot(captured.snapshot))).not.toContain(f.directory);
      expect(S.publicSnapshot(captured.snapshot)).not.toHaveProperty("root");
    } finally {
      await f.dispose();
    }
  });
  it("saved_capture_includes_declared_untracked_and_deletions_only", async () => {
    const f = await fixture();
    try {
      rmSync(join(f.root, "code.txt"));
      writeFileSync(join(f.root, "declared.txt"), "declared");
      writeFileSync(join(f.root, ".env"), "secret");
      writeFileSync(join(f.root, "unknown.txt"), "unknown");
      const result = await f.capture({ kind: "saved", baseRef: f.base });
      expect(result.snapshot.files.map((file) => file.path)).toEqual([
        ".gitignore",
        "declared.txt",
      ]);
      expect(result.baseSnapshot.files.map((file) => file.path)).toEqual([
        ".gitignore",
        "code.txt",
      ]);
    } finally {
      await f.dispose();
    }
  });
  it("staging_metadata_does_not_change_content_identity", async () => {
    const f = await fixture();
    try {
      writeFileSync(join(f.root, "code.txt"), "edited\n");
      const first = await f.capture({ kind: "saved", baseRef: f.base });
      f.git("add", "code.txt");
      const second = await f.capture({ kind: "saved", baseRef: f.base });
      expect(second.snapshot).toEqual(first.snapshot);
    } finally {
      await f.dispose();
    }
  });
  it("requirements_and_versioned_configuration_enter_identity", async () => {
    const f = await fixture();
    try {
      const first = await f.capture();
      const required = await f.capture(undefined, [
        { id: "r", source: "spec", revision: "1", digest: "digest", text: "must work" },
      ]);
      const excluded = await f.capture(undefined, [], ["code.txt"]);
      Object.assign(f.repository, {
        captureSettings: { schemaVersion: 2, producer: "fixture-v2" },
      });
      const configured = await f.capture();
      expect(required.snapshot.id).not.toBe(first.snapshot.id);
      expect(required.snapshot.requirementsDigest).not.toBe(first.snapshot.requirementsDigest);
      expect(excluded.snapshot.id).not.toBe(first.snapshot.id);
      expect(excluded.snapshot.files.map((file) => file.path)).toEqual([".gitignore"]);
      expect(configured.snapshot.configDigest).not.toBe(first.snapshot.configDigest);
    } finally {
      await f.dispose();
    }
  });
  it("escaping_symlink_is_denied_before_materialization", async () => {
    const f = await fixture();
    try {
      symlinkSync("../../outside", join(f.root, "link"));
      f.git("add", "link");
      f.git("commit", "-qm", "link");
      const error = await f.rig.run(
        Effect.flatMap(S.SnapshotService, (s) =>
          Effect.flip(
            s.capture("repo", { kind: "committed", baseRef: f.base, headRef: "HEAD" }, [], []),
          ),
        ).pipe(
          Effect.provide(
            S.layer.pipe(Layer.provide(f.environment), Layer.provide(NodeServices.layer)),
          ),
        ),
      );
      expect(error.code).toBe("SOURCE_DENIED");
    } finally {
      await f.dispose();
    }
  });
  it("option_shaped_refs_are_not_git_options", async () => {
    const f = await fixture();
    try {
      await expect(
        f.capture({ kind: "committed", baseRef: "--help", headRef: "HEAD" }),
      ).rejects.toThrow();
    } finally {
      await f.dispose();
    }
  });
});
it("concurrent_capture_preserves_registered_fixed_roots", async () => {
  const f = await fixture();
  try {
    const [a, b] = await Promise.all([f.capture(), f.capture()]);
    expect(b).toEqual(a);
    expect(readFileSync(join(a.snapshot.root, "code.txt"), "utf8")).toBe("original\n");
  } finally {
    await f.dispose();
  }
});
it("internal_publication_metadata_does_not_conflict_with_repository_names", async () => {
  const f = await fixture();
  try {
    writeFileSync(join(f.root, ".capture-manifest"), "repository file");
    f.git("add", ".");
    f.git("commit", "-qm", "file");
    const result = await f.capture();
    expect(readFileSync(join(result.snapshot.root, ".capture-manifest"), "utf8")).toBe(
      "repository file",
    );
  } finally {
    await f.dispose();
  }
});
it("safe_symlinks_are_preserved_and_gitlinks_are_explicitly_rejected", async () => {
  const f = await fixture();
  try {
    symlinkSync("code.txt", join(f.root, "link"));
    f.git("add", "link");
    f.git("commit", "-qm", "link");
    const captured = await f.capture();
    expect(captured.snapshot.files.find((file) => file.path === "link")?.kind).toBe("symlink");
    expect(readFileSync(join(captured.snapshot.root, "link"), "utf8")).toBe("original\n");
    f.git("update-index", "--add", "--cacheinfo", `160000,${f.base},submodule`);
    f.git("commit", "-qm", "gitlink");
    const error = await f.rig.run(
      Effect.flatMap(S.SnapshotService, (s) =>
        Effect.flip(
          s.capture("repo", { kind: "committed", baseRef: f.base, headRef: "HEAD" }, [], []),
        ),
      ).pipe(
        Effect.provide(
          S.layer.pipe(Layer.provide(f.environment), Layer.provide(NodeServices.layer)),
        ),
      ),
    );
    expect(error.code).toBe("UNSUPPORTED_INPUT");
  } finally {
    await f.dispose();
  }
});
it("repository_authority_and_declared_configuration_cannot_select_host_paths", async () => {
  const f = await fixture();
  try {
    const effect = Effect.flatMap(S.SnapshotService, (s) =>
      Effect.flip(
        s.capture("unknown", { kind: "committed", baseRef: f.base, headRef: "HEAD" }, [], []),
      ),
    );
    const denied = await f.rig.run(
      effect.pipe(
        Effect.provide(
          S.layer.pipe(Layer.provide(f.environment), Layer.provide(NodeServices.layer)),
        ),
      ),
    );
    expect(denied.code).toBe("SOURCE_DENIED");
    await expect(f.capture(undefined, [], ["../outside"])).rejects.toThrow();
  } finally {
    await f.dispose();
  }
});
it("output_limit_rejects_incomplete_required_git_evidence", async () => {
  const f = await fixture();
  try {
    writeFileSync(join(f.root, "large"), Buffer.alloc(1024 * 1024 + 1, 97));
    f.git("add", "large");
    f.git("commit", "-qm", "large");
    const error = await f.rig.run(
      Effect.flatMap(S.SnapshotService, (s) =>
        Effect.flip(
          s.capture("repo", { kind: "committed", baseRef: f.base, headRef: "HEAD" }, [], []),
        ),
      ).pipe(
        Effect.provide(
          S.layer.pipe(Layer.provide(f.environment), Layer.provide(NodeServices.layer)),
        ),
      ),
    );
    expect(error.code).toBe("OUTPUT_LIMIT");
  } finally {
    await f.dispose();
  }
});
