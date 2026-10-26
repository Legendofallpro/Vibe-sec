import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@effect/vitest";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
// Modules allowed to touch reference/, by name: the manifest only builds its path; the
// materializer scans it for leaks and prepares replay trees; qualification and the adjudicator
// read reference files; and the three evaluator scripts that seal (cases), replay and adjudicate.
const ALLOWED = new Set([
  "CaseManifest.ts",
  "CaseMaterializer.ts",
  "CaseQualification.ts",
  "Adjudicator.ts",
  "scripts/cases.ts",
  "scripts/replay.ts",
  "scripts/adjudicate.ts",
]);

/** Non-test TypeScript modules under `root` that access a reference directory or path. */
const modulesTouchingReference = async (root: string) => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const touching: Array<string> = [];
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    const relativePath = relative(root, path).split("\\").join("/");
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
    if (/^(fixtures|reference|runs)\//.test(relativePath)) continue;
    const text = await readFile(path, "utf8");
    // Property access to a reference directory, or building a path into reference/, including
    // from a path-segment array such as ["reference", "security"]. The bare literal "reference"
    // is also a replay scenario kind, so on its own it does not count.
    if (
      /\.referenceDirectory\b|join\([^)]*["']reference["']|["']reference\/|\[\s*["']reference["']\s*[,\]]/.test(
        text,
      )
    )
      touching.push(relativePath);
  }
  return touching.sort();
};

const disallowedModules = async (root: string) =>
  (await modulesTouchingReference(root)).filter((module) => !ALLOWED.has(module));

describe("reference access", () => {
  it("a_new_script_reading_reference_is_caught", async () => {
    const planted = await mkdtemp(join(tmpdir(), "reference-access-scripts-"));
    try {
      await mkdir(join(planted, "scripts"));
      await writeFile(
        join(planted, "scripts", "leaky.ts"),
        'import { join } from "node:path";\nexport const outcome = (root: string) => join(root, "reference", "D01");\n',
      );
      await writeFile(
        join(planted, "Spread.ts"),
        'import { join } from "node:path";\nconst segments = ["reference", "security"];\nexport const outcome = (root: string) => join(root, ...segments, "SM01");\n',
      );
      expect(await disallowedModules(planted)).toEqual(["Spread.ts", "scripts/leaky.ts"]);
    } finally {
      await rm(planted, { recursive: true, force: true });
    }
  });

  it("only_allowed_modules_read_reference", async () => {
    const touching = await modulesTouchingReference(evaluationRoot);
    expect(await disallowedModules(evaluationRoot)).toEqual([]);
    expect(touching).toContain("Adjudicator.ts");

    // The scan itself must notice a new module that reaches into reference/.
    const planted = await mkdtemp(join(tmpdir(), "reference-access-"));
    try {
      await writeFile(
        join(planted, "Leaky.ts"),
        "export const read = (loaded: { referenceDirectory: string }) => loaded.referenceDirectory;\n",
      );
      expect(await modulesTouchingReference(planted)).toEqual(["Leaky.ts"]);
    } finally {
      await rm(planted, { recursive: true, force: true });
    }
  });
});
