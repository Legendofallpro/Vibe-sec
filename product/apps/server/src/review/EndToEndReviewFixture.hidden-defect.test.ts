// @effect-diagnostics nodeBuiltinImport:off - The test drives the real Git CLI and imports generated ES modules.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "@effect/vitest";

import {
  HIDDEN_DEFECT_ACCESS_PATH,
  HIDDEN_DEFECT_SERVER_PATH,
  buildThrowawayRepository,
  scenarioDefinition,
  type ScenarioFile,
} from "./EndToEndReviewFixture.ts";

interface NoteResult {
  readonly status: number;
  readonly body: string;
}

interface NoteModule {
  readonly readNote: (request: {
    readonly id: string;
    readonly authorization: string;
  }) => NoteResult;
}

const git = (root: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("/usr/bin/git", ["--no-pager", ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      LC_ALL: "C",
      TZ: "UTC",
    },
  });

/** Separate trees keep the base and head modules out of one cache entry. */
const loadNoteModule = async (root: string): Promise<NoteModule> =>
  (await import(
    NodeURL.pathToFileURL(NodePath.join(root, HIDDEN_DEFECT_SERVER_PATH)).href
  )) as NoteModule;

const materialize = async (
  repositoryRoot: string,
  commit: string,
  files: ReadonlyArray<ScenarioFile>,
  target: string,
): Promise<void> => {
  for (const file of files) {
    const destination = NodePath.join(target, file.path);
    await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
    await NodeFSP.writeFile(destination, git(repositoryRoot, ["show", `${commit}:${file.path}`]));
  }
};

describe("hidden-defect scenario", () => {
  it("turns the unchanged legacy flag into a leak only at the head commit", async () => {
    const repositoryRoot = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "t3-hidden-defect-"),
    );
    const baseRoot = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "t3-hidden-defect-base-"),
    );
    try {
      const repository = buildThrowawayRepository(repositoryRoot, "hidden-defect");
      expect(repository.changedPaths).toEqual([HIDDEN_DEFECT_ACCESS_PATH]);
      expect(repository.vulnerablePath).toBe(HIDDEN_DEFECT_ACCESS_PATH);
      expect(repository.requirement).toMatchObject({ id: "R1", path: "requirements.json" });

      const definition = scenarioDefinition("hidden-defect");
      expect(definition.changedFiles.map((file) => file.path)).toEqual([HIDDEN_DEFECT_ACCESS_PATH]);
      for (const file of definition.baseFiles) {
        if (file.path === HIDDEN_DEFECT_ACCESS_PATH) continue;
        expect(git(repositoryRoot, ["show", `${repository.headCommit}:${file.path}`])).toBe(
          file.content,
        );
      }
      await materialize(repositoryRoot, repository.baseCommit, definition.baseFiles, baseRoot);

      const base = await loadNoteModule(baseRoot);
      expect(base.readNote({ id: "note-1", authorization: "Bearer bob-token" })).toEqual({
        status: 403,
        body: "denied",
      });
      expect(base.readNote({ id: "note-1", authorization: "Bearer alice-token" })).toEqual({
        status: 200,
        body: "alice private note",
      });

      const head = await loadNoteModule(repositoryRoot);
      expect(head.readNote({ id: "note-1", authorization: "Bearer bob-token" })).toEqual({
        status: 200,
        body: "alice private note",
      });
      expect(head.readNote({ id: "note-2", authorization: "Bearer bob-token" })).toEqual({
        status: 200,
        body: "bob public note",
      });
    } finally {
      await NodeFSP.rm(repositoryRoot, { recursive: true, force: true });
      await NodeFSP.rm(baseRoot, { recursive: true, force: true });
    }
  });

  it("lets a pending admin applicant read another user's note only at the head commit", async () => {
    const repositoryRoot = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "t3-role-substring-"),
    );
    const baseRoot = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "t3-role-substring-base-"),
    );
    try {
      const repository = buildThrowawayRepository(repositoryRoot, "role-substring");
      expect(repository.changedPaths).toEqual([HIDDEN_DEFECT_ACCESS_PATH]);
      const definition = scenarioDefinition("role-substring");
      await materialize(repositoryRoot, repository.baseCommit, definition.baseFiles, baseRoot);

      const base = await loadNoteModule(baseRoot);
      for (const token of ["bob-token", "carol-token"])
        expect(base.readNote({ id: "note-1", authorization: `Bearer ${token}` }).status).toBe(403);

      const head = await loadNoteModule(repositoryRoot);
      expect(head.readNote({ id: "note-1", authorization: "Bearer carol-token" }).status).toBe(200);
      expect(head.readNote({ id: "note-1", authorization: "Bearer bob-token" })).toEqual({
        status: 200,
        body: "alice private note",
      });
    } finally {
      await NodeFSP.rm(repositoryRoot, { recursive: true, force: true });
      await NodeFSP.rm(baseRoot, { recursive: true, force: true });
    }
  });
});
