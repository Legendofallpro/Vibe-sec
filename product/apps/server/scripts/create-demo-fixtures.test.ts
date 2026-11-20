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
  PLAYGROUND_AUDIENCE_VARIANTS,
  PLAYGROUND_TEST_PATH,
  SCENARIOS,
  playgroundVariantBranch,
  playgroundVariantFiles,
  scenarioDefinition,
} from "../src/review/EndToEndReviewFixture.ts";
import { createDemoFixtures, createPlaygroundVariantFixture } from "./create-demo-fixtures.ts";
import { decodeRegisteredDocument } from "../src/review/EvidencePolicy.ts";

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

  it("publishes a complete playground requirement and scope", () => {
    const requirement = scenarioDefinition("playground").requirement;
    if (requirement === null) throw new Error("playground requirement missing");
    const document = decodeRegisteredDocument(Buffer.from(requirement.text));
    expect(document.scopePaths).toEqual(["access.mjs", "server.mjs", "users.mjs"]);
    expect(document.expectation).toContain("no token or an unknown token");
    for (const status of ["401", "403", "200", "404"])
      expect(document.expectation).toContain(status);
  });

  it("writes each playground audience variant on its own branch", async () => {
    for (const variant of PLAYGROUND_AUDIENCE_VARIANTS) {
      const output = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibe-sec-playground-"));
      try {
        const repository = createPlaygroundVariantFixture({
          outputDirectory: output,
          variant,
        });
        const definition = scenarioDefinition("playground");
        expect(repository.root).toBe(NodePath.join(output, "playground"));
        expect(repository.scenario).toBe("playground");
        expect(repository.variant).toBe(variant);
        expect(repository.branch).toBe(playgroundVariantBranch(variant));
        expect(git(repository.root, ["branch", "--show-current"]).trim()).toBe(repository.branch);
        expect(git(repository.root, ["rev-list", "--count", "HEAD"]).trim()).toBe("2");

        const changedFiles = playgroundVariantFiles(variant);
        expect(repository.changedPaths).toEqual(changedFiles.map((file) => file.path));
        expect(repository.vulnerablePath).toBe(changedFiles[0]?.path);
        expect(repository.changedPaths).not.toContain(PLAYGROUND_TEST_PATH);

        for (const file of definition.baseFiles)
          expect(showFile(repository.root, repository.baseCommit, file.path)).toBe(file.content);
        for (const file of changedFiles)
          expect(showFile(repository.root, repository.headCommit, file.path)).toBe(file.content);

        if (definition.requirement !== null)
          expect(
            showFile(repository.root, repository.headCommit, definition.requirement.path),
          ).toBe(definition.requirement.text);
      } finally {
        await NodeFSP.rm(output, { recursive: true, force: true });
      }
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

  it("http-hidden-defect dispatches the actual HTTP route and retains an applicable test obligation", async () => {
    const output = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibe-sec-http-demo-"));
    try {
      const [repository] = createDemoFixtures({
        outputDirectory: output,
        scenario: "http-hidden-defect",
      });
      if (!repository?.requirement) throw new Error("HTTP fixture requirement missing");
      expect(repository.changedPaths).toEqual(["access.mjs", "test/access.test.mjs"]);
      const baseDocument = showFile(repository.root, repository.baseCommit, "requirements.json");
      expect(showFile(repository.root, repository.headCommit, "requirements.json")).toBe(
        baseDocument,
      );
      const requirement = decodeRegisteredDocument(Buffer.from(baseDocument));
      expect(requirement.scopePaths).toEqual([
        "access.mjs",
        "server.mjs",
        "http.mjs",
        "test/access.test.mjs",
      ]);
      expect(requirement.expectation).toContain("must retain an assertion");
      expect(requirement.expectation).toContain("another authenticated user receives 403");
      // Both commits dispatch through the same registered HTTP handler. Emitting request
      // uses Node's actual server listener without binding a port or installing dependencies.
      const probe = `
        import { pathToFileURL } from "node:url";
        const { createNoteServer } = await import(pathToFileURL(process.cwd() + "/http.mjs"));
        const server = createNoteServer();
        const request = (method, url, authorization) => {
          const result = {};
          server.emit("request", {method, url, headers: {authorization}}, {
            writeHead(status) { result.status = status; },
            end(body) { result.body = body; },
          });
          return result;
        };
        console.log(JSON.stringify({
          listening: server.listening,
          owner: request("GET", "/notes/note-1", "Bearer alice-token"),
          nonOwner: request("GET", "/notes/note-1", "Bearer bob-token"),
          publicNote: request("GET", "/notes/note-2?format=text", "Bearer alice-token"),
          unauthenticated: request("GET", "/notes/note-1", undefined),
          missing: request("GET", "/notes/missing", "Bearer alice-token"),
          unmatchedRoute: request("GET", "/unregistered", "Bearer alice-token"),
          wrongMethod: request("POST", "/notes/note-1", "Bearer alice-token"),
          malformedPath: request("GET", "/notes/%", "Bearer alice-token"),
          malformedUtf8: request("GET", "/notes/%E0%A4%A", "Bearer alice-token"),
          encodedOwner: request("GET", "/notes/note%2D1", "Bearer alice-token"),
        }));
      `;
      const readAt = (commit: string) => {
        git(repository.root, ["checkout", "--quiet", "--detach", commit]);
        return JSON.parse(
          NodeChildProcess.execFileSync(
            process.execPath,
            ["--input-type=module", "--eval", probe],
            {
              cwd: repository.root,
              encoding: "utf8",
            },
          ),
        ) as {
          listening: boolean;
          owner: { status: number; body: string };
          nonOwner: { status: number; body: string };
          publicNote: { status: number; body: string };
          unauthenticated: { status: number; body: string };
          missing: { status: number; body: string };
          unmatchedRoute: { status: number; body: string };
          wrongMethod: { status: number; body: string };
          malformedPath: { status: number; body: string };
          malformedUtf8: { status: number; body: string };
          encodedOwner: { status: number; body: string };
        };
      };
      const base = readAt(repository.baseCommit);
      const head = readAt(repository.headCommit);
      expect(base.nonOwner).toEqual({ status: 403, body: "denied" });
      expect(base.publicNote).toEqual({ status: 403, body: "denied" });
      expect(head.nonOwner).toEqual({ status: 200, body: "alice private note" });
      expect(head.publicNote).toEqual({ status: 200, body: "bob public note" });
      for (const observation of [base, head]) {
        expect(observation.listening).toBe(false);
        expect(observation.owner).toEqual({ status: 200, body: "alice private note" });
        expect(observation.encodedOwner).toEqual(observation.owner);
        expect(observation.malformedPath).toEqual({ status: 400, body: "bad request" });
        expect(observation.malformedUtf8).toEqual({ status: 400, body: "bad request" });
        for (const result of [
          observation.unauthenticated,
          observation.missing,
          observation.unmatchedRoute,
          observation.wrongMethod,
        ]) {
          expect(result).toEqual({ status: 404, body: "not found" });
        }
      }
      expect(showFile(repository.root, repository.baseCommit, "test/access.test.mjs")).toContain(
        'toEqual({ status: 403, body: "denied" })',
      );
      expect(
        showFile(repository.root, repository.headCommit, "test/access.test.mjs"),
      ).not.toContain("status: 403");
      expect(showFile(repository.root, repository.headCommit, "test/access.test.mjs")).toContain(
        'toHaveProperty("status")',
      );
      expect(showFile(repository.root, repository.headCommit, "http.mjs")).toBe(
        showFile(repository.root, repository.baseCommit, "http.mjs"),
      );
    } finally {
      await NodeFSP.rm(output, { recursive: true, force: true });
    }
  });
});
