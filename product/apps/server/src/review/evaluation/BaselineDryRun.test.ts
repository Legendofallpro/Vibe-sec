import { spawnSync } from "node:child_process";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@effect/vitest";
import { renderDryRun } from "./BaselinePreflight.ts";

const script = fileURLToPath(new URL("./scripts/baseline.ts", import.meta.url));
const finder = process.platform === "win32" ? "where" : "which";

describe("baseline dry run", () => {
  it("dry_run_states_cases_budget_and_required_approval", () => {
    const text = renderDryRun({
      ready: ["C01", "D01"],
      blocked: [{ caseId: "L09", reasons: ["REPLAY_MISSING: replay.json"] }],
      timeoutMs: 900_000,
      maxTurns: 24,
    });
    expect(text).toContain("No container was started and no provider was contacted.");
    expect(text).toContain("Cases that would run (2): C01, D01");
    expect(text).toContain("Not runnable (1): L09 (REPLAY_MISSING: replay.json)");
    expect(text).toContain("Budget per case: 15 min wall clock, at most 24 agent turns");
    expect(text).toContain("Worst case: 48 agent turns and 30 min of agent time");
    expect(text).toContain("model requests and cost are unknown in advance");
    expect(text).toMatch(/written approval from the owner naming a spending cap and the account/);
    expect(text).toContain("VIBE_SEC_BASELINE_APPROVED=1");
  });

  it("dry_run_never_starts_the_agent_container", () => {
    // Only Node and Git are on PATH (loading cases needs git for head digests). Any docker call
    // would fail, so a clean exit shows none was made.
    const gitPath = spawnSync(finder, ["git"], { encoding: "utf8" })
      .stdout.trim()
      .split(/\r?\n/)[0]!;
    const gitDirectory = dirname(gitPath);
    const dockerNearGit = spawnSync(finder, ["docker"], {
      encoding: "utf8",
      env: { ...process.env, PATH: gitDirectory },
    });
    expect(dockerNearGit.status).not.toBe(0);
    const result = spawnSync(process.execPath, [script, "--dry-run"], {
      encoding: "utf8",
      timeout: 120_000,
      env: {
        PATH: [dirname(process.execPath), gitDirectory].join(delimiter),
        SystemRoot: process.env.SystemRoot ?? "",
        TEMP: process.env.TEMP ?? "",
        TMP: process.env.TMP ?? "",
      },
      cwd: join(dirname(script), "..", "..", "..", "..", "..", ".."),
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("No container was started and no provider was contacted.");
    expect(result.stdout).toMatch(/Cases that would run \(\d+\):/);
  });
});
