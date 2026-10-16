import { execFileSync, spawnSync } from "node:child_process";
import { open } from "node:fs/promises";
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
import { Effect, Layer } from "effect";
import * as Reader from "./ContainedSourceReader.ts";
import * as Source from "./SourceAccess.ts";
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
  const serviceLayer = S.layer.pipe(
    Layer.provide(environment),
    Layer.provide(Reader.nodeLayer),
    Layer.provide(NodeServices.layer),
  );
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
      const racingFiles = Layer.succeed(Reader.NodeSourceFiles, {
        open: async (name, flags) => {
          const handle = await open(name, flags);
          if (name === join(f.root, "code.txt")) writeFileSync(name, `race-${++reads}\n`);
          return handle;
        },
      });
      const contained = Reader.layer.pipe(Layer.provide(racingFiles));
      const layer = S.layer.pipe(
        Layer.provide(f.environment),
        Layer.provide(contained),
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
            S.layer.pipe(
              Layer.provide(f.environment),
              Layer.provide(Reader.nodeLayer),
              Layer.provide(NodeServices.layer),
            ),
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
          S.layer.pipe(
            Layer.provide(f.environment),
            Layer.provide(Reader.nodeLayer),
            Layer.provide(NodeServices.layer),
          ),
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
          S.layer.pipe(
            Layer.provide(f.environment),
            Layer.provide(Reader.nodeLayer),
            Layer.provide(NodeServices.layer),
          ),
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
          S.layer.pipe(
            Layer.provide(f.environment),
            Layer.provide(Reader.nodeLayer),
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    );
    expect(error.code).toBe("OUTPUT_LIMIT");
  } finally {
    await f.dispose();
  }
});

it("posix_link_expansion_precedes_remaining_parent_components", async () => {
  const f = await fixture();
  try {
    mkdirSync(join(f.root, "a/b"), { recursive: true });
    mkdirSync(join(f.root, "d"));
    writeFileSync(join(f.root, "a/b/file"), "a");
    writeFileSync(join(f.root, "d/file"), "d");
    symlinkSync("../../d", join(f.root, "a/b/c"));
    symlinkSync("a/b/c/../../outside", join(f.root, "leak"));
    f.git("add", ".");
    f.git("commit", "-qm", "link chain");
    const result = await f.rig.run(
      Effect.flatMap(S.SnapshotService, (s) =>
        Effect.flip(
          s.capture("repo", { kind: "committed", baseRef: f.base, headRef: "HEAD" }, [], []),
        ),
      ).pipe(
        Effect.provide(
          S.layer.pipe(
            Layer.provide(f.environment),
            Layer.provide(Reader.nodeLayer),
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    );
    expect(result.code).toBe("SOURCE_DENIED");
  } finally {
    await f.dispose();
  }
});
it("safe_internal_link_chains_preserve_posix_resolution", async () => {
  const f = await fixture();
  try {
    mkdirSync(join(f.root, "a/b"), { recursive: true });
    mkdirSync(join(f.root, "d"));
    writeFileSync(join(f.root, "a/b/file"), "a");
    writeFileSync(join(f.root, "d/file"), "d");
    symlinkSync("../../d", join(f.root, "a/b/c"));
    symlinkSync("a/b/c/../code.txt", join(f.root, "safe"));
    symlinkSync("safe", join(f.root, "safe-chain"));
    f.git("add", ".");
    f.git("commit", "-qm", "safe chain");
    const result = await f.capture();
    expect(readFileSync(join(result.snapshot.root, "safe"), "utf8")).toBe("original\n");
    expect(readFileSync(join(result.snapshot.root, "safe-chain"), "utf8")).toBe("original\n");
  } finally {
    await f.dispose();
  }
});
it("historical_base_paths_do_not_authorize_undeclared_ignored_replacements", async () => {
  const f = await fixture();
  try {
    writeFileSync(join(f.root, ".env"), "historical fixture");
    f.git("add", "-f", ".env");
    f.git("commit", "-qm", "historical env");
    const base = f.git("rev-parse", "HEAD");
    f.git("rm", ".env");
    f.git("commit", "-qm", "remove env");
    writeFileSync(join(f.root, ".env"), "private replacement");
    const result = await f.capture({ kind: "saved", baseRef: base });
    expect(result.baseSnapshot.files.map((file) => file.path)).toContain(".env");
    expect(result.snapshot.files.map((file) => file.path)).not.toContain(".env");
  } finally {
    await f.dispose();
  }
});
it("promisor_missing_objects_cannot_launch_repository_configured_helpers", async () => {
  const f = await fixture();
  try {
    const helper = join(f.directory, "trusted-fixture-helper.sh");
    const canary = join(f.directory, "helper-canary");
    writeFileSync(helper, `#!/bin/sh\n/usr/bin/touch '${canary}'\nexit 1\n`);
    chmodSync(helper, 0o755);
    f.git("config", "core.repositoryformatversion", "1");
    f.git("config", "extensions.partialclone", "origin");
    f.git("config", "remote.origin.promisor", "true");
    f.git("config", "remote.origin.partialclonefilter", "blob:none");
    f.git("config", "remote.origin.url", `ext::/bin/sh ${helper}`);
    f.git("config", "protocol.ext.allow", "always");
    const object = f.git("rev-parse", "HEAD:code.txt");
    rmSync(join(f.root, ".git/objects", object.slice(0, 2), object.slice(2)));
    // Prove this synthetic helper can be reached by an unrestricted missing-object read.
    const control = spawnSync("/usr/bin/git", ["cat-file", "blob", object], {
      cwd: f.root,
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(control.error).toBeUndefined();
    expect(control.status).not.toBe(0);
    expect(control.stderr).toContain("bad file");
    expect(existsSync(canary)).toBe(true);
    rmSync(canary);
    const result = await f.rig.run(
      Effect.flatMap(S.SnapshotService, (s) =>
        Effect.flip(
          s.capture("repo", { kind: "committed", baseRef: f.base, headRef: "HEAD" }, [], []),
        ),
      ).pipe(
        Effect.provide(
          S.layer.pipe(
            Layer.provide(f.environment),
            Layer.provide(Reader.nodeLayer),
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    );
    expect(result.code).toBe("INVALID_REF");
    expect(existsSync(canary)).toBe(false);
  } finally {
    await f.dispose();
  }
});
it("saved_safe_symlink_profile_fails_closed_with_actionable_error", async () => {
  const f = await fixture();
  try {
    symlinkSync("code.txt", join(f.root, "link"));
    f.git("add", "link");
    f.git("commit", "-qm", "safe saved link");
    const result = await f.rig.run(
      Effect.flatMap(S.SnapshotService, (s) =>
        Effect.flip(s.capture("repo", { kind: "saved", baseRef: f.base }, [], [])),
      ).pipe(
        Effect.provide(
          S.layer.pipe(
            Layer.provide(f.environment),
            Layer.provide(Reader.nodeLayer),
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    );
    expect(result.code).toBe("UNSUPPORTED_INPUT");
  } finally {
    await f.dispose();
  }
});
it("saved_contained_read_denies_swap_at_the_actual_open_boundary", async () => {
  const f = await fixture();
  let attempted = false;
  try {
    const outside = join(f.directory, "outside");
    writeFileSync(outside, "outside fixture bytes");
    const files = Layer.succeed(Reader.NodeSourceFiles, {
      open: async (name, flags) => {
        if (name === join(f.root, "code.txt")) {
          attempted = true;
          rmSync(name);
          symlinkSync(outside, name);
        }
        return open(name, flags);
      },
    });
    const reader = Reader.layer.pipe(Layer.provide(files));
    const result = await f.rig.run(
      Effect.flatMap(S.SnapshotService, (s) =>
        Effect.flip(s.capture("repo", { kind: "saved", baseRef: f.base }, [], [])),
      ).pipe(
        Effect.provide(
          S.layer.pipe(
            Layer.provide(f.environment),
            Layer.provide(reader),
            Layer.provide(NodeServices.layer),
          ),
        ),
      ),
    );
    expect(attempted).toBe(true);
    expect(result.code).toBe("SOURCE_DENIED");
  } finally {
    await f.dispose();
  }
});
it("committed_symlink_source_evidence_is_fixed_without_pathname_reopening", async () => {
  const f = await fixture();
  try {
    symlinkSync("code.txt", join(f.root, "link"));
    f.git("add", "link");
    f.git("commit", "-qm", "fixed link evidence");
    const result = await f.capture();
    rmSync(join(result.snapshot.root, "link"));
    symlinkSync("/etc/passwd", join(result.snapshot.root, "link"));
    const artifact = await f.rig.run(
      Effect.flatMap(Source.SourceAccess, (s) => s.read(result.snapshot.id, "link")).pipe(
        Effect.provide(
          Source.layer.pipe(Layer.provide(Reader.nodeLayer), Layer.provide(NodeServices.layer)),
        ),
      ),
    );
    expect(artifact.content).toEqual({ path: "link", text: "code.txt" });
    expect(artifact.snapshotId).toBe(result.snapshot.id);
  } finally {
    await f.dispose();
  }
});
it("symlinks_with_equal_targets_register_distinct_path_evidence", async () => {
  const f = await fixture();
  try {
    symlinkSync("code.txt", join(f.root, "first-link"));
    symlinkSync("code.txt", join(f.root, "second-link"));
    f.git("add", ".");
    f.git("commit", "-qm", "equal link targets");
    const result = await f.capture();
    const layer = Source.layer.pipe(
      Layer.provide(Reader.nodeLayer),
      Layer.provide(NodeServices.layer),
    );
    const first = await f.rig.run(
      Effect.flatMap(Source.SourceAccess, (s) => s.read(result.snapshot.id, "first-link")).pipe(
        Effect.provide(layer),
      ),
    );
    const second = await f.rig.run(
      Effect.flatMap(Source.SourceAccess, (s) => s.read(result.snapshot.id, "second-link")).pipe(
        Effect.provide(layer),
      ),
    );
    expect(first.content).toEqual({ path: "first-link", text: "code.txt" });
    expect(second.content).toEqual({ path: "second-link", text: "code.txt" });
    expect(first.id).not.toBe(second.id);
  } finally {
    await f.dispose();
  }
});

it.each([
  ["safe", "alias/../../code.txt"],
  ["root-link", "."],
])("captured_committed_link_%s_can_be_read_and_searched", async (name, target) => {
  const f = await fixture();
  try {
    mkdirSync(join(f.root, "a/b"), { recursive: true });
    writeFileSync(join(f.root, "a/b/file"), "inside");
    symlinkSync("a/b", join(f.root, "alias"));
    symlinkSync(target, join(f.root, name));
    f.git("add", ".");
    f.git("commit", "-qm", "safe manifest links");
    const result = await f.capture();
    const layer = Source.layer.pipe(
      Layer.provide(Reader.nodeLayer),
      Layer.provide(NodeServices.layer),
    );
    const artifact = await f.rig.run(
      Effect.flatMap(Source.SourceAccess, (s) => s.read(result.snapshot.id, name)).pipe(
        Effect.provide(layer),
      ),
    );
    expect(artifact.content).toEqual({ path: name, text: target });
    const search = await f.rig.run(
      Effect.flatMap(Source.SourceAccess, (s) => s.search(result.snapshot.id, target)).pipe(
        Effect.provide(layer),
      ),
    );
    expect(search.content.matches).toContainEqual({ path: name, line: 1, text: target });
  } finally {
    await f.dispose();
  }
});
