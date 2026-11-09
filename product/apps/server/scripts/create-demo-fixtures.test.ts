// @effect-diagnostics nodeBuiltinImport:off - The test drives the real Git CLI and temporary filesystem.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";

import {
  FIXTURE_AUTHOR_EMAIL,
  FIXTURE_AUTHOR_NAME,
  FIXTURE_BASE_DATE,
  FIXTURE_HEAD_DATE,
  SCENARIOS,
  scenarioDefinition,
} from "../src/review/EndToEndReviewFixture.ts";
import { createDemoFixtures } from "./create-demo-fixtures.ts";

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

const showFile = (root: string, commit: string, path: string): string =>
  git(root, ["show", `${commit}:${path}`]);

const identity = (root: string, commit: string): ReadonlyArray<string> =>
  git(root, ["show", "-s", "--format=%an%n%ae%n%at%n%cn%n%ce%n%ct", commit]).trim().split("\n");

describe("create-demo-fixtures", () => {
  it("writes one reproducible two-commit repository per scenario", async () => {
    const output = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibe-sec-demo-"));
    try {
      const repositories = createDemoFixtures({ outputDirectory: output, scenario: "all" });
      expect(repositories.map((repository) => repository.scenario)).toEqual([...SCENARIOS]);

      for (const repository of repositories) {
        const definition = scenarioDefinition(repository.scenario);
        expect(repository.root).toBe(NodePath.join(output, repository.scenario));
        expect(git(repository.root, ["rev-list", "--count", "HEAD"]).trim()).toBe("2");
        expect(
          git(repository.root, ["log", "--reverse", "--format=%s"]).trim().split("\n"),
        ).toEqual([definition.baseMessage, definition.headMessage]);
        expect(repository.changedPaths).toEqual(definition.changedFiles.map((file) => file.path));

        for (const file of definition.baseFiles)
          expect(showFile(repository.root, repository.baseCommit, file.path)).toBe(file.content);
        for (const file of definition.changedFiles)
          expect(showFile(repository.root, repository.headCommit, file.path)).toBe(file.content);

        const changed = new Set(definition.changedFiles.map((file) => file.path));
        for (const file of definition.baseFiles) {
          if (changed.has(file.path)) continue;
          expect(showFile(repository.root, repository.headCommit, file.path)).toBe(file.content);
        }

        if (definition.requirement !== null) {
          expect(
            showFile(repository.root, repository.baseCommit, definition.requirement.path),
          ).toBe(definition.requirement.text);
          expect(
            showFile(repository.root, repository.headCommit, definition.requirement.path),
          ).toBe(definition.requirement.text);
        }

        for (const [commit, date] of [
          [repository.baseCommit, FIXTURE_BASE_DATE],
          [repository.headCommit, FIXTURE_HEAD_DATE],
        ] as const) {
          const timestamp = String(Date.parse(date) / 1000);
          expect(identity(repository.root, commit)).toEqual([
            FIXTURE_AUTHOR_NAME,
            FIXTURE_AUTHOR_EMAIL,
            timestamp,
            FIXTURE_AUTHOR_NAME,
            FIXTURE_AUTHOR_EMAIL,
            timestamp,
          ]);
        }
      }
    } finally {
      await NodeFSP.rm(output, { recursive: true, force: true });
    }
  });

  it("writes only the requested scenario", async () => {
    const output = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibe-sec-demo-"));
    try {
      const repositories = createDemoFixtures({
        outputDirectory: output,
        scenario: "protection-only",
      });
      expect(repositories.map((repository) => repository.scenario)).toEqual(["protection-only"]);
      expect(NodeFS.readdirSync(output)).toEqual(["protection-only"]);
    } finally {
      await NodeFSP.rm(output, { recursive: true, force: true });
    }
  });

  it("produces the same commits on a second run", async () => {
    const first = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibe-sec-demo-a-"));
    const second = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibe-sec-demo-b-"));
    try {
      const commits = (directory: string) =>
        createDemoFixtures({ outputDirectory: directory, scenario: "all" }).map((repository) => [
          repository.baseCommit,
          repository.headCommit,
        ]);
      expect(commits(second)).toEqual(commits(first));
    } finally {
      await NodeFSP.rm(first, { recursive: true, force: true });
      await NodeFSP.rm(second, { recursive: true, force: true });
    }
  });

  it("refuses a non-empty output directory without writing anything", async () => {
    const output = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibe-sec-demo-"));
    try {
      NodeFS.writeFileSync(NodePath.join(output, "keep.txt"), "keep\n");
      expect(() => createDemoFixtures({ outputDirectory: output, scenario: "all" })).toThrow(
        "Refusing non-empty output directory",
      );
      expect(NodeFS.readdirSync(output)).toEqual(["keep.txt"]);
    } finally {
      await NodeFSP.rm(output, { recursive: true, force: true });
    }
  });
});
