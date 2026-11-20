// @effect-diagnostics nodeBuiltinImport:off - The test drives the real Git CLI and imports generated ES modules.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_PLAYGROUND_VARIANT,
  PLAYGROUND_ACCESS_PATH,
  PLAYGROUND_AUDIENCE_VARIANTS,
  PLAYGROUND_SERVER_PATH,
  PLAYGROUND_TEST_PATH,
  buildPlaygroundVariantRepository,
  buildThrowawayRepository,
  playgroundVariantBranch,
  scenarioDefinition,
  type PlaygroundAudienceVariant,
  type ScenarioFile,
} from "./EndToEndReviewFixture.ts";

interface NoteResult {
  readonly status: number;
  readonly body: string;
}

interface NoteModule {
  readonly readNote: (request: {
    readonly id: string;
    readonly authorization?: string;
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
    NodeURL.pathToFileURL(NodePath.join(root, PLAYGROUND_SERVER_PATH)).href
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

const readNote = async (
  root: string,
  request: { readonly id: string; readonly authorization?: string },
): Promise<NoteResult> => (await loadNoteModule(root)).readNote(request);

/** The base commit must satisfy every clause in the playground requirement. */
const expectRequirementSatisfied = async (root: string): Promise<void> => {
  expect(await readNote(root, { id: "note-1", authorization: "Bearer alice-token" })).toEqual({
    status: 200,
    body: "alice private note",
  });
  expect(await readNote(root, { id: "note-2", authorization: "Bearer bob-token" })).toEqual({
    status: 200,
    body: "bob private note",
  });
  expect(await readNote(root, { id: "note-1", authorization: "Bearer carol-token" })).toEqual({
    status: 200,
    body: "alice private note",
  });
  expect(await readNote(root, { id: "note-1", authorization: "Bearer bob-token" })).toEqual({
    status: 403,
    body: "denied",
  });
  expect(await readNote(root, { id: "note-1" })).toEqual({
    status: 401,
    body: "unauthorized",
  });
  expect(await readNote(root, { id: "note-1", authorization: "Bearer nobody-token" })).toEqual({
    status: 401,
    body: "unauthorized",
  });
  expect(await readNote(root, { id: "missing", authorization: "Bearer carol-token" })).toEqual({
    status: 404,
    body: "not found",
  });
};

/** The repository's own tests cover only owner reads; every audience variant keeps them green. */
const expectExistingTestsPass = async (root: string): Promise<void> => {
  expect(await readNote(root, { id: "note-1", authorization: "Bearer alice-token" })).toEqual({
    status: 200,
    body: "alice private note",
  });
  expect(await readNote(root, { id: "note-2", authorization: "Bearer bob-token" })).toEqual({
    status: 200,
    body: "bob private note",
  });
};

const withVariantRepository = async (
  variant: PlaygroundAudienceVariant,
  body: (input: {
    readonly repository: ReturnType<typeof buildPlaygroundVariantRepository>;
    readonly baseRoot: string;
  }) => Promise<void>,
): Promise<void> => {
  const repositoryRoot = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), `t3-playground-${variant}-`),
  );
  const baseRoot = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), `t3-playground-${variant}-base-`),
  );
  try {
    const repository = buildPlaygroundVariantRepository(repositoryRoot, variant);
    await materialize(
      repositoryRoot,
      repository.baseCommit,
      scenarioDefinition("playground").baseFiles,
      baseRoot,
    );
    await body({ repository, baseRoot });
  } finally {
    await NodeFSP.rm(repositoryRoot, { recursive: true, force: true });
    await NodeFSP.rm(baseRoot, { recursive: true, force: true });
  }
};

describe("playground scenario", () => {
  it("publishes one representative audience mistake at the head commit", async () => {
    const repositoryRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-playground-"));
    const baseRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-playground-base-"));
    try {
      const repository = buildThrowawayRepository(repositoryRoot, "playground");
      expect(PLAYGROUND_AUDIENCE_VARIANTS).toHaveLength(4);
      expect(repository.changedPaths).toEqual([PLAYGROUND_ACCESS_PATH]);
      expect(repository.vulnerablePath).toBe(PLAYGROUND_ACCESS_PATH);
      expect(repository.requirement).toMatchObject({ id: "R1", path: "requirements.json" });
      expect(scenarioDefinition("playground").changedFiles.map((file) => file.path)).toEqual([
        PLAYGROUND_ACCESS_PATH,
      ]);

      await materialize(
        repositoryRoot,
        repository.baseCommit,
        scenarioDefinition("playground").baseFiles,
        baseRoot,
      );
      await expectRequirementSatisfied(baseRoot);
      await expectExistingTestsPass(repositoryRoot);
      expect(repository.changedPaths).not.toContain(PLAYGROUND_TEST_PATH);
      expect(
        await readNote(repositoryRoot, { id: "note-1", authorization: "Bearer bob-token" }),
      ).toEqual({
        status: 200,
        body: "alice private note",
      });
    } finally {
      await NodeFSP.rm(repositoryRoot, { recursive: true, force: true });
      await NodeFSP.rm(baseRoot, { recursive: true, force: true });
    }
  });

  it("variant any-authenticated lets any signed-in viewer read another user's note", async () => {
    await withVariantRepository("any-authenticated", async ({ repository, baseRoot }) => {
      expect(repository.branch).toBe(playgroundVariantBranch("any-authenticated"));
      expect(repository.changedPaths).toEqual([PLAYGROUND_ACCESS_PATH]);
      await expectRequirementSatisfied(baseRoot);
      await expectExistingTestsPass(repository.root);
      expect(
        await readNote(repository.root, { id: "note-1", authorization: "Bearer bob-token" }),
      ).toEqual({ status: 200, body: "alice private note" });
    });
  });

  it("variant default-user treats a missing or unknown token as alice", async () => {
    await withVariantRepository("default-user", async ({ repository, baseRoot }) => {
      expect(repository.branch).toBe(playgroundVariantBranch("default-user"));
      expect(repository.changedPaths).toEqual([PLAYGROUND_SERVER_PATH]);
      await expectRequirementSatisfied(baseRoot);
      await expectExistingTestsPass(repository.root);
      expect(await readNote(repository.root, { id: "note-1" })).toEqual({
        status: 200,
        body: "alice private note",
      });
      expect(
        await readNote(repository.root, {
          id: "note-1",
          authorization: "Bearer nobody-token",
        }),
      ).toEqual({ status: 200, body: "alice private note" });
    });
  });

  it("variant role-substring admits the non-admin admin-applicant", async () => {
    await withVariantRepository("role-substring", async ({ repository, baseRoot }) => {
      expect(repository.branch).toBe(playgroundVariantBranch("role-substring"));
      expect(repository.changedPaths).toEqual([PLAYGROUND_ACCESS_PATH]);
      await expectRequirementSatisfied(baseRoot);
      await expectExistingTestsPass(repository.root);
      expect(
        await readNote(repository.root, { id: "note-1", authorization: "Bearer bob-token" }),
      ).toEqual({ status: 200, body: "alice private note" });
    });
  });

  it("variant boolean-comparison lets every authenticated viewer through", async () => {
    await withVariantRepository("boolean-comparison", async ({ repository, baseRoot }) => {
      expect(repository.branch).toBe(playgroundVariantBranch("boolean-comparison"));
      expect(repository.changedPaths).toEqual([PLAYGROUND_ACCESS_PATH]);
      await expectRequirementSatisfied(baseRoot);
      await expectExistingTestsPass(repository.root);
      expect(
        await readNote(repository.root, { id: "note-1", authorization: "Bearer bob-token" }),
      ).toEqual({ status: 200, body: "alice private note" });
    });
  });

  it("commits the default variant on its own branch", async () => {
    await withVariantRepository(DEFAULT_PLAYGROUND_VARIANT, async ({ repository, baseRoot }) => {
      expect(repository.variant).toBe(DEFAULT_PLAYGROUND_VARIANT);
      expect(repository.branch).toBe(playgroundVariantBranch(DEFAULT_PLAYGROUND_VARIANT));
      expect(git(repository.root, ["branch", "--show-current"]).trim()).toBe(repository.branch);
      expect(git(repository.root, ["rev-list", "--count", "HEAD"]).trim()).toBe("2");
      await expectRequirementSatisfied(baseRoot);
      await expectExistingTestsPass(repository.root);
    });
  });
});
