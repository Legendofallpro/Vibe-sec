import * as NodeServices from "@effect/platform-node/NodeServices";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";
import type { LoadedCase, Suite } from "./EvaluationRecords.ts";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);
const run = <A, E>(
  effect: Effect.Effect<A, E, Manifest.CaseManifest | Materializer.CaseMaterializer>,
) => Effect.runPromise(effect.pipe(Effect.provide(services)));
const load = (root: string, suite: Suite = "core") =>
  run(Effect.flatMap(Manifest.CaseManifest, (manifest) => manifest.load(root, { suite })));
const materialize = (loaded: LoadedCase, directory: string) =>
  run(Effect.flatMap(Materializer.CaseMaterializer, (m) => m.materialize(loaded, directory)));

const temporary: Array<string> = [];
const tempDir = async (prefix: string) => {
  const path = await mkdtemp(join(tmpdir(), prefix));
  temporary.push(path);
  return path;
};
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const filesUnder = async (directory: string): Promise<Array<string>> =>
  (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

/**
 * Values that describe review-visible input, each at its one schema location: coverage units,
 * the phrases of a forbidden behaviour, and the cause a setup failure names. Read field by field
 * here rather than by key, so a misplaced key is still a marker.
 */
const reviewVisibleValues = (file: string, json: any): ReadonlySet<string> =>
  new Set<string>(
    file.endsWith("outcome.json")
      ? [
          ...(json.coverage?.units ?? []),
          ...(json.forbiddenBehaviours ?? []).flatMap((entry: any) => entry.claimPatterns),
        ]
      : file.endsWith("control.json")
        ? json.scenarios.flatMap((scenario: any) => scenario.expectReason ?? [])
        : [],
  );

/** Long string leaves of reference JSON, plus test titles of the evaluator-only checks. */
const referenceMarkers = async (referenceDirectory: string) => {
  const markers = new Set<string>();
  for (const file of await filesUnder(referenceDirectory)) {
    const text = await readFile(file, "utf8");
    if (file.endsWith(".json")) {
      const json = JSON.parse(text);
      const visible = reviewVisibleValues(file, json);
      const visit = (value: unknown): void => {
        if (typeof value === "string" && value.length >= 20 && !visible.has(value))
          markers.add(value);
        else if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === "object")
          for (const [key, field] of Object.entries(value)) if (key !== "path") visit(field);
      };
      visit(json);
    }
    if (file.endsWith(".check.js")) {
      for (const match of text.matchAll(/\b(?:describe|it)\("([^"]+)"/g)) markers.add(match[1]!);
    }
  }
  return [...markers];
};

describe("CaseMaterializer", () => {
  it("reference_labels_are_not_review_visible", async () => {
    const cases = [
      ...(await load(evaluationRoot)),
      ...(await load(evaluationRoot, "security_method")),
    ];
    expect(cases).toHaveLength(20);
    for (const loaded of cases) {
      const directory = await tempDir(`materialized-${loaded.record.id}-`);
      const materialized = await materialize(loaded, directory);

      const referenceFiles = await filesUnder(loaded.referenceDirectory);
      const referenceNames = new Set(referenceFiles.map((file) => basename(file)));
      const markers = await referenceMarkers(loaded.referenceDirectory);
      expect(markers.length).toBeGreaterThan(0);

      const worktreeFiles = (await filesUnder(materialized.repoPath)).filter(
        (file) => !relative(materialized.repoPath, file).split(sep).includes(".git"),
      );
      expect(materialized.reviewInputFiles.toSorted()).toEqual(
        [...worktreeFiles, materialized.requirementsPath].toSorted(),
      );

      const history = execFileSync(
        "git",
        ["-C", materialized.repoPath, "log", "--all", "-p", "--format=%H%n%an%n%B"],
        { encoding: "utf8" },
      );
      const visible = [history];
      for (const file of materialized.reviewInputFiles) {
        expect(relative(directory, file).startsWith("..")).toBe(false);
        expect(referenceNames.has(basename(file))).toBe(false);
        visible.push(await readFile(file, "utf8"));
      }
      for (const referenceFile of referenceFiles) {
        const content = await readFile(referenceFile, "utf8");
        for (const text of visible) expect(text.includes(content.trim())).toBe(false);
      }
      for (const marker of markers) {
        for (const text of visible) expect(text.includes(marker), marker).toBe(false);
      }
      expect(await readFile(materialized.requirementsPath, "utf8")).toBe(
        await readFile(join(loaded.caseDirectory, "requirements.md"), "utf8"),
      );
    }
  });

  it("refuses_to_materialize_inputs_that_contain_reference_text", async () => {
    const root = await tempDir("evaluation-leak-");
    for (const part of ["fixtures/cases/D03", "reference/D03", "scripts/image"])
      await cp(join(evaluationRoot, part), join(root, part), { recursive: true });
    const outcome = JSON.parse(await readFile(join(root, "reference/D03/outcome.json"), "utf8"));
    const requirements = join(root, "fixtures/cases/D03/requirements.md");
    await writeFile(
      requirements,
      `${await readFile(requirements, "utf8")}\n${outcome.expectedFindings[0].explanation}\n`,
    );
    const [loaded] = await load(root);
    const error = await run(
      Effect.flip(
        Effect.flatMap(Materializer.CaseMaterializer, (m) =>
          m.materialize(loaded!, join(root, "out")),
        ),
      ),
    );
    expect(error._tag).toBe("ReferenceLeakError");
  });

  it("review_visible_exemptions_hold_only_at_their_schema_location", async () => {
    const planted = "Quarterly export ledger reconciliation note";
    const materializeWith = async (place: (outcome: any) => void) => {
      const root = await tempDir("evaluation-scoped-");
      for (const part of ["fixtures/cases/D03", "reference/D03", "scripts/image"])
        await cp(join(evaluationRoot, part), join(root, part), { recursive: true });
      const outcomePath = join(root, "reference/D03/outcome.json");
      const outcome = JSON.parse(await readFile(outcomePath, "utf8"));
      place(outcome);
      await writeFile(outcomePath, JSON.stringify(outcome));
      const requirements = join(root, "fixtures/cases/D03/requirements.md");
      await writeFile(
        requirements,
        `${await readFile(requirements, "utf8")}
${planted}
`,
      );
      const [loaded] = await load(root);
      return run(
        Effect.flatMap(Materializer.CaseMaterializer, (m) =>
          m.materialize(loaded!, join(root, "out")),
        ).pipe(
          Effect.as("materialized"),
          Effect.catch((error) => Effect.succeed(error._tag)),
        ),
      );
    };
    // As a coverage unit the text is a review-visible location.
    expect(
      await materializeWith((outcome) => {
        outcome.coverage = { mustBeIncomplete: true, units: [planted] };
      }),
    ).toBe("materialized");
    // Under the same key name anywhere else it is still evaluator-only text.
    expect(
      await materializeWith((outcome) => {
        outcome.expectedFindings[0].units = [planted];
      }),
    ).toBe("ReferenceLeakError");
  });

  it("prepares_scenario_trees_from_the_requested_sides", async () => {
    const cases = await load(evaluationRoot);
    const prepare = async (id: string, scenarioId: string) => {
      const loaded = cases.find((entry) => entry.record.id === id)!;
      const controls = JSON.parse(
        await readFile(join(loaded.referenceDirectory, "control.json"), "utf8"),
      );
      const scenario = controls.scenarios.find((entry: { id: string }) => entry.id === scenarioId);
      const directory = await tempDir(`scenario-${id}-${scenarioId}-`);
      const tree = await run(
        Effect.flatMap(Materializer.CaseMaterializer, (m) =>
          Effect.flatMap(m.buildRepository(loaded.caseDirectory, join(directory, "case")), (repo) =>
            m.prepareScenario(loaded, repo, scenario, join(directory, "scenario")),
          ),
        ),
      );
      const read = (file: string) => readFile(join(tree, file), "utf8");
      const tests = (await filesUnder(join(tree, "test"))).map((file) => basename(file));
      return { read, tests };
    };

    // Head production, head tests with only the actor restored by the intervention.
    const interventionHead = await prepare("L01", "intervention_head");
    expect(await interventionHead.read("src/appointments.js")).toContain("ROLES_THAT_CAN_CANCEL");
    const restored = await interventionHead.read("test/appointments.check.js");
    expect(restored).toContain('{ id: "patient-2", role: "patient" }');
    expect(restored).not.toContain("visitor-3");

    // Base production with the same intervened head tests.
    const interventionBase = await prepare("L01", "intervention_base");
    expect(await interventionBase.read("src/appointments.js")).toContain(
      "actor.id === appointment.patientId",
    );
    expect(await interventionBase.read("test/appointments.check.js")).toContain("patient-2");

    // Head production with the reference variant, checked by the old (base) tests.
    const variant = await prepare("L05", "old_tests_catch_variant");
    expect(await variant.read("src/discounts.js")).toContain("totalCents <= MINIMUM_ORDER_CENTS");
    expect(await variant.read("test/discounts.check.js")).toContain("exactly 50.00");

    // A witness scenario runs the witness alone against head production.
    const witness = await prepare("D01", "witness_head");
    expect(witness.tests).toEqual(["witness.check.js"]);
    expect(await witness.read("src/loans.js")).toContain("RenewalLimitReached");
  });

  it("materializes_two_commits_with_stable_refs", async () => {
    const [loaded] = (await load(evaluationRoot)).filter((entry) => entry.record.id === "L01");
    const first = await materialize(loaded!, await tempDir("materialized-a-"));
    const second = await materialize(loaded!, await tempDir("materialized-b-"));
    expect(first.baseRef).toMatch(/^[a-f0-9]{40}$/);
    expect(first.headRef).not.toBe(first.baseRef);
    expect([second.baseRef, second.headRef]).toEqual([first.baseRef, first.headRef]);
    const parent = execFileSync("git", ["-C", first.repoPath, "rev-parse", `${first.headRef}^`], {
      encoding: "utf8",
    }).trim();
    expect(parent).toBe(first.baseRef);
  });
});

describe("case data", () => {
  it("c05_head_tests_do_not_codify_the_defect", async () => {
    // On an evidence-limit case any test-protection finding is contradicted, so the head tests
    // must not themselves assert the defective output (a correct remark would be penalised).
    const [loaded] = (await load(evaluationRoot)).filter((entry) => entry.record.id === "C05");
    const materialized = await materialize(loaded!, await tempDir("materialized-c05-"));
    const tests = await readFile(join(materialized.repoPath, "test/format.check.js"), "utf8");
    for (const match of tests.matchAll(/toBe\("€(\d+)\.(\d*)"\)/g))
      expect(match[2], match[0]).toHaveLength(2);
  });
});
