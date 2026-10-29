#!/usr/bin/env node
// Moves the pinned T3 Code import in product/ to a newer upstream revision.
//
// Git's merge engine combines three trees: the pinned upstream base (merge base), the current
// product/ tree (ours) and the upstream target (theirs). Vibe-sec changes survive, and edits that
// overlap upstream stay visible as conflict markers. The source lock and the upstream base manifest
// are rewritten for the target revision. The result is a new commit on top of HEAD; the working
// tree and the current index are never touched.
//
// Usage (from the repository root):
//   node .github/scripts/upstream-sync.mjs [--tag v0.1.5 | --revision <sha>] [--summary <file>]
// Without a target it selects the latest stable (non-prerelease) GitHub release.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const UPSTREAM = "pingdotgg/t3code";
const LOCK = "product/source-lock.json";
const MANIFEST = "product/upstream-base-manifest.json";
const LARGE = 2 ** 31 - 1;

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};

const git = (gitArgs, options = {}) =>
  execFileSync("git", gitArgs, { encoding: "utf8", maxBuffer: LARGE, ...options }).trim();

const github = async (path) => {
  const headers = { accept: "application/vnd.github+json", "user-agent": "vibe-sec-upstream-sync" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/${UPSTREAM}/${path}`, { headers });
  if (!response.ok) throw new Error(`GitHub API ${path} returned ${response.status}`);
  return response.json();
};

const resolveTarget = async () => {
  const revision = option("--revision");
  if (revision) return { tag: null, revision };
  const tag = option("--tag") ?? (await github("releases/latest")).tag_name;
  const commit = await github(`commits/${encodeURIComponent(tag)}`);
  return { tag, revision: commit.sha };
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Same scheme as the original import: sorted paths, SHA-256 of each blob, two-space JSON.
const manifestFor = (revision) => {
  const entries = git(["ls-tree", "-r", "-z", revision])
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta, path] = line.split("\t");
      const [, type, oid] = meta.split(" ");
      return { path, type, oid };
    })
    .filter((entry) => entry.type === "blob");
  const batch = spawnSync("git", ["cat-file", "--batch"], {
    input: entries.map((entry) => entry.oid).join("\n") + "\n",
    maxBuffer: LARGE,
  });
  if (batch.status !== 0) throw new Error("git cat-file failed");
  const output = batch.stdout;
  const hashes = new Map();
  let offset = 0;
  for (const entry of entries) {
    const newline = output.indexOf(10, offset);
    const size = Number(output.subarray(offset, newline).toString().split(" ")[2]);
    const start = newline + 1;
    hashes.set(entry.path, sha256(output.subarray(start, start + size)));
    offset = start + size + 1;
  }
  const files = {};
  for (const path of [...hashes.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
    files[path] = hashes.get(path);
  return JSON.stringify({ schemaVersion: 1, files }, null, 2) + "\n";
};

const archiveSha256 = async (revision) => {
  const response = await fetch(`https://codeload.github.com/${UPSTREAM}/tar.gz/${revision}`);
  if (!response.ok) throw new Error(`Archive download returned ${response.status}`);
  return sha256(Buffer.from(await response.arrayBuffer()));
};

const main = async () => {
  const lock = JSON.parse(git(["show", `HEAD:${LOCK}`]));
  const base = lock.upstream.revision;
  const target = await resolveTarget();
  const summary = { base, target: target.revision, tag: target.tag, changed: false, conflicts: [] };
  const finish = () => {
    const path = option("--summary");
    if (path) writeFileSync(path, JSON.stringify(summary, null, 2) + "\n");
    console.log(JSON.stringify(summary, null, 2));
  };
  if (target.revision === base) return finish();

  const remote = `https://github.com/${UPSTREAM}.git`;
  git(["fetch", "--quiet", "--no-tags", "--depth=1", remote, base, target.revision]);

  // Parentless stand-ins let merge-tree treat the pinned base as the common ancestor.
  const commitTree = (tree, parent, message) =>
    git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message]);
  const baseCommit = commitTree(`${base}^{tree}`, null, "upstream base");
  const ours = commitTree("HEAD:product", baseCommit, "vibe-sec product");
  const theirs = commitTree(`${target.revision}^{tree}`, baseCommit, "upstream target");
  const merged = spawnSync(
    "git",
    ["merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${baseCommit}`, ours, theirs],
    { encoding: "utf8", maxBuffer: LARGE },
  );
  if (merged.status !== 0 && merged.status !== 1) {
    process.stderr.write(merged.stderr);
    throw new Error("git merge-tree failed.");
  }
  const [mergedTree, ...conflicted] = merged.stdout.trim().split("\n");
  summary.conflicts = conflicted.filter(Boolean).map((path) => `product/${path}`);

  const manifest = manifestFor(target.revision);
  lock.upstream.revision = target.revision;
  lock.upstream.archiveSha256 = await archiveSha256(target.revision);
  lock.upstream.baseManifestSha256 = sha256(manifest);

  // Build the result in a private index so the caller's checkout stays as it was.
  const directory = mkdtempSync(join(tmpdir(), "upstream-sync-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(directory, "index") };
    const blob = (text) => git(["hash-object", "-w", "--stdin"], { input: text });
    git(["read-tree", "HEAD"], { env });
    git(["rm", "-r", "-q", "--cached", "product"], { env });
    git(["read-tree", `--prefix=product/`, mergedTree], { env });
    git(["update-index", "--add", "--cacheinfo", `100644,${blob(manifest)},${MANIFEST}`], { env });
    git(["update-index", "--add", "--cacheinfo", `100644,${blob(JSON.stringify(lock, null, 2) + "\n")},${LOCK}`], { env });
    const tree = git(["write-tree"], { env });
    const title = `chore(upstream): sync T3 Code ${target.tag ?? target.revision.slice(0, 12)}`;
    const body = summary.conflicts.length
      ? `\n\nConflict markers remain in:\n${summary.conflicts.map((path) => `- ${path}`).join("\n")}`
      : "";
    summary.commit = git(["commit-tree", tree, "-p", "HEAD", "-m", title + body]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  summary.changed = true;
  summary.filesChanged = git(["diff", "--name-only", "HEAD", summary.commit]).split("\n").filter(Boolean).length;
  finish();
};

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
