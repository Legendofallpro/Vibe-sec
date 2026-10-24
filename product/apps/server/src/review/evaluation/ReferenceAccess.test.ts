import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@effect/vitest";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
// Modules allowed to touch reference/: the manifest only builds its path; the materializer scans
// it for leaks and prepares replay trees; qualification and the adjudicator read reference files.
const ALLOWED = new Set([
  "CaseManifest.ts",
  "CaseMaterializer.ts",
  "CaseQualification.ts",
  "Adjudicator.ts",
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
    // Property access to a reference directory, or building a path into reference/. The bare
    // literal "reference" is also a replay scenario kind, so on its own it does not count.
    if (/\.referenceDirectory\b|join\([^)]*["']reference["']|["']reference\//.test(text))
      touching.push(relativePath);
  }
  return touching.sort();
};

describe("reference access", () => {
  it("only_allowed_modules_read_reference", async () => {
    const touching = await modulesTouchingReference(evaluationRoot);
    const disallowed = touching.filter(
      (module) => !ALLOWED.has(module) && !module.startsWith("scripts/"),
    );
    expect(disallowed).toEqual([]);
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
