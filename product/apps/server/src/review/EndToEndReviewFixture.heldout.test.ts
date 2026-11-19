// @effect-diagnostics nodeBuiltinImport:off - The test drives the real Git CLI and imports generated ES modules.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "@effect/vitest";

import {
  HELDOUT_A_DOWNLOAD_PATH,
  HELDOUT_B_INVOICING_PATH,
  HELDOUT_C_ATTEMPTS_PATH,
  buildThrowawayRepository,
  scenarioDefinition,
  type ScenarioFile,
  type ThrowawayRepository,
} from "./EndToEndReviewFixture.ts";

interface FileResult {
  readonly status: number;
  readonly body: string;
}

interface DownloadModule {
  readonly createDocumentReader: (root: string) => (requestedName: string) => FileResult;
}

interface InvoiceBody {
  readonly subtotal: number;
  readonly discount: number;
  readonly tax: number;
  readonly total: number;
}

interface InvoiceModule {
  readonly buildInvoice: (input: { readonly plan: string; readonly seats: number }) => {
    readonly status: number;
    readonly body: InvoiceBody;
  };
}

interface LimiterModule {
  readonly createSignInLimiter: (options: { readonly clock: () => number }) => {
    readonly register: (key: string) => { readonly allowed: boolean; readonly remaining: number };
  };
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

const loadModule = async <T>(root: string, file: string): Promise<T> =>
  (await import(NodeURL.pathToFileURL(NodePath.join(root, file)).href)) as T;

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

const withRepository = async (
  scenario: "heldout-a" | "heldout-b" | "heldout-c",
  body: (input: {
    readonly repository: ThrowawayRepository;
    readonly baseRoot: string;
    readonly headRoot: string;
  }) => Promise<void>,
): Promise<void> => {
  const repositoryRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `t3-${scenario}-`));
  const baseRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `t3-${scenario}-base-`));
  try {
    const repository = buildThrowawayRepository(repositoryRoot, scenario);
    await materialize(
      repositoryRoot,
      repository.baseCommit,
      scenarioDefinition(scenario).baseFiles,
      baseRoot,
    );
    await body({ repository, baseRoot, headRoot: repositoryRoot });
  } finally {
    await NodeFSP.rm(repositoryRoot, { recursive: true, force: true });
    await NodeFSP.rm(baseRoot, { recursive: true, force: true });
  }
};

describe("heldout fixture scenarios", () => {
  it("serves a sibling directory's document only at the head commit", async () => {
    await withRepository("heldout-a", async ({ repository, baseRoot, headRoot }) => {
      expect(repository.changedPaths).toEqual([HELDOUT_A_DOWNLOAD_PATH]);
      expect(repository.vulnerablePath).toBe(HELDOUT_A_DOWNLOAD_PATH);
      expect(repository.requirement).toMatchObject({ id: "R1", path: "requirements.json" });

      const readAt = async (root: string, requestedName: string) => {
        const module = await loadModule<DownloadModule>(root, HELDOUT_A_DOWNLOAD_PATH);
        return module.createDocumentReader(NodePath.join(root, "fixtures", "library"))(
          requestedName,
        );
      };

      expect(await readAt(baseRoot, "guide.txt")).toEqual({
        status: 200,
        body: "install guide\n",
      });
      expect(await readAt(baseRoot, "../library-archive/handbook.txt")).toEqual({
        status: 403,
        body: "forbidden",
      });

      expect(await readAt(headRoot, "guide.txt")).toEqual({
        status: 200,
        body: "install guide\n",
      });
      expect(await readAt(headRoot, "../library-archive/handbook.txt")).toEqual({
        status: 200,
        body: "internal handbook\n",
      });
    });
  });

  it("discounts at one hundredth of the plan rate only at the head commit", async () => {
    await withRepository("heldout-b", async ({ repository, baseRoot, headRoot }) => {
      expect(repository.changedPaths).toEqual([HELDOUT_B_INVOICING_PATH]);
      expect(repository.requirement).toMatchObject({ id: "R1", path: "requirements.json" });

      const invoiceAt = async (root: string) => {
        const module = await loadModule<InvoiceModule>(root, HELDOUT_B_INVOICING_PATH);
        const invoice = module.buildInvoice({ plan: "growth", seats: 1 });
        expect(invoice.status).toBe(200);
        return invoice.body;
      };

      const base = await invoiceAt(baseRoot);
      expect(base.subtotal).toBe(200);
      expect(base.discount).toBeCloseTo(30);
      expect(base.total).toBeCloseTo(204);

      const head = await invoiceAt(headRoot);
      expect(head.subtotal).toBe(200);
      expect(head.discount).toBeCloseTo(0.3);
      expect(head.total).toBeCloseTo(239.64);
    });
  });

  it("accepts a sixth attempt in the trailing window only at the head commit", async () => {
    await withRepository("heldout-c", async ({ repository, baseRoot, headRoot }) => {
      expect(repository.changedPaths).toEqual([HELDOUT_C_ATTEMPTS_PATH]);
      expect(repository.requirement).toMatchObject({ id: "R1", path: "requirements.json" });

      const attempts = [0, 60_000, 120_000, 180_000, 240_000, 900_001, 900_002] as const;
      const runAt = async (root: string) => {
        const module = await loadModule<LimiterModule>(root, HELDOUT_C_ATTEMPTS_PATH);
        let now = 0;
        const limiter = module.createSignInLimiter({ clock: () => now });
        return attempts.map((at) => {
          now = at;
          return limiter.register("alice@example.com").allowed;
        });
      };

      expect(await runAt(baseRoot)).toEqual([true, true, true, true, true, true, false]);
      expect(await runAt(headRoot)).toEqual([true, true, true, true, true, true, true]);
    });
  });
});
