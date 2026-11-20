#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - CLI writes fixture files and reports them.
/**
 * Create one reproducible Git repository per review demo scenario.
 *
 * Run from the repository root:
 *
 *   node apps/server/scripts/create-demo-fixtures.ts --out <directory> --scenario all
 *
 * The output directory must not exist or must be empty. Each scenario becomes a
 * separate repository with a base commit and a head commit, because Reviews
 * submits a committed change by base and submitted ref. Protection scenarios
 * also need the requirement document unchanged at both commits.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  buildPlaygroundVariantRepository,
  buildThrowawayRepository,
  DEFAULT_PLAYGROUND_VARIANT,
  PLAYGROUND_AUDIENCE_VARIANTS,
  SCENARIOS,
  type PlaygroundAudienceVariant,
  type PlaygroundVariantRepository,
  type ReviewScenario,
  type ThrowawayRepository,
} from "../src/review/EndToEndReviewFixture.ts";

export const DEMO_SCENARIO_CHOICES = ["all", ...SCENARIOS] as const;
export type DemoScenarioChoice = (typeof DEMO_SCENARIO_CHOICES)[number];

export interface CreateDemoFixturesOptions {
  readonly outputDirectory: string;
  readonly scenario: DemoScenarioChoice;
}

export class DemoFixtureOutputError extends Error {
  constructor(directory: string, reason: string) {
    super(`${reason}: ${directory}`);
    this.name = "DemoFixtureOutputError";
  }
}

const assertEmptyOutputDirectory = (directory: string): void => {
  if (!NodeFS.existsSync(directory)) return;
  if (!NodeFS.statSync(directory).isDirectory())
    throw new DemoFixtureOutputError(directory, "Output path is not a directory");
  if (NodeFS.readdirSync(directory).length > 0)
    throw new DemoFixtureOutputError(directory, "Refusing non-empty output directory");
};

/** Write the selected scenarios into separate repositories below `outputDirectory`. */
export const createDemoFixtures = ({
  outputDirectory,
  scenario,
}: CreateDemoFixturesOptions): ReadonlyArray<ThrowawayRepository> => {
  const root = NodePath.resolve(outputDirectory);
  assertEmptyOutputDirectory(root);
  NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
  const selected: ReadonlyArray<ReviewScenario> = scenario === "all" ? SCENARIOS : [scenario];
  return selected.map((name) => buildThrowawayRepository(NodePath.join(root, name), name));
};

export interface CreatePlaygroundVariantFixtureOptions {
  readonly outputDirectory: string;
  readonly variant: PlaygroundAudienceVariant;
}

/**
 * Write the playground repository with one audience variant committed on its own
 * `audience/<variant>` branch. The presenter or a test calls this once per mistake.
 */
export const createPlaygroundVariantFixture = ({
  outputDirectory,
  variant,
}: CreatePlaygroundVariantFixtureOptions): PlaygroundVariantRepository => {
  const root = NodePath.resolve(outputDirectory);
  assertEmptyOutputDirectory(root);
  NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
  return buildPlaygroundVariantRepository(NodePath.join(root, "playground"), variant);
};

const main = (): void => {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      scenario: { type: "string", default: "all" },
      "playground-variant": { type: "string", default: DEFAULT_PLAYGROUND_VARIANT },
    },
  });
  if (!values.out) throw new Error("Use --out <directory>.");
  if (!DEMO_SCENARIO_CHOICES.some((choice) => choice === values.scenario))
    throw new Error(`--scenario must be one of ${DEMO_SCENARIO_CHOICES.join(", ")}.`);
  const variant = PLAYGROUND_AUDIENCE_VARIANTS.find(
    (entry) => entry === values["playground-variant"],
  );
  if (variant === undefined)
    throw new Error(
      `--playground-variant must be one of ${PLAYGROUND_AUDIENCE_VARIANTS.join(", ")}.`,
    );
  if (
    values.scenario !== "playground" &&
    values["playground-variant"] !== DEFAULT_PLAYGROUND_VARIANT
  )
    throw new Error("--playground-variant requires --scenario playground.");
  const repositories: ReadonlyArray<PlaygroundVariantRepository | ThrowawayRepository> =
    values.scenario === "playground"
      ? [createPlaygroundVariantFixture({ outputDirectory: values.out, variant })]
      : createDemoFixtures({
          outputDirectory: values.out,
          scenario: values.scenario as DemoScenarioChoice,
        });
  for (const repository of repositories) {
    console.log(`${repository.scenario}: ${repository.root}`);
    console.log(`  base commit: ${repository.baseCommit}`);
    console.log(`  head commit: ${repository.headCommit}`);
    console.log(`  changed files: ${repository.changedPaths.join(", ")}`);
    if ("variant" in repository) console.log(`  variant branch: ${repository.branch}`);
  }
};

if (process.argv[1] !== undefined && NodePath.resolve(process.argv[1]) === import.meta.filename) {
  try {
    main();
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
  }
}
