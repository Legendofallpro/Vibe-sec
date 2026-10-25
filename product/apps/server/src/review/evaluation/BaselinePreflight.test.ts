import * as NodeServices from "@effect/platform-node/NodeServices";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { preflightBaselineRun } from "./BaselinePreflight.ts";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);
const temporary: Array<string> = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});
const loadFrom = (root: string) =>
  Effect.runPromise(
    Effect.flatMap(Manifest.CaseManifest, (manifest) => manifest.load(root)).pipe(
      Effect.provide(services),
    ),
  );
const preflight = (root: string, env: Record<string, string | undefined>) =>
  Effect.runPromise(
    Effect.flatMap(
      Effect.promise(() => loadFrom(root)),
      (cases) => preflightBaselineRun({ cases, env }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

describe("preflightBaselineRun", () => {
  it("passes_when_the_key_and_every_outcome_are_present", async () => {
    expect(await preflight(evaluationRoot, { ANTHROPIC_API_KEY: "set" })).toEqual({ problems: [] });
  });

  it("missing_key_stops_the_run_before_any_case", async () => {
    const result = await preflight(evaluationRoot, {});
    expect(result.problems).toEqual([
      "ANTHROPIC_API_KEY is not set; no case was started and no attempt was recorded.",
    ]);
  });

  it("missing_outcome_is_refused_before_launch", async () => {
    const root = await mkdtemp(join(tmpdir(), "preflight-"));
    temporary.push(root);
    for (const part of ["fixtures/cases/D01", "reference/D01", "scripts/image"])
      await cp(join(evaluationRoot, part), join(root, part), { recursive: true });
    await rm(join(root, "reference/D01/outcome.json"));
    const result = await preflight(root, { ANTHROPIC_API_KEY: "set" });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatch(/^D01: reference outcome is missing or invalid/);
  });
});
