// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off - The test reads the checked-in sample records directly.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";

import {
  buildComparison,
  countPlainClaims,
  normalizeRunSummary,
  renderComparisonHtml,
  renderComparisonMarkdown,
  splitPlainClaims,
} from "./demo-compare.ts";

const fixture = (name: string): unknown =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(import.meta.dirname, "testdata", name), "utf8"));

const samples = () => ({
  plain: fixture("demo-plain-review.json"),
  summary: fixture("demo-run-summary.json"),
});

describe("demo comparison", () => {
  it("renders the plain claims beside the Vibe-sec findings and computes the counts", () => {
    const { plain, summary } = samples();
    const comparison = buildComparison(plain, summary, "adapted");
    expect(comparison.claimCount).toBe(3);
    expect(comparison.findingCount).toBe(2);
    expect(comparison.reproducedCount).toBe(2);

    const markdown = renderComparisonMarkdown(comparison);
    expect(markdown).toContain("| | Plain model review | Vibe-sec review |");
    expect(markdown).toContain("3 unverified model claims");
    expect(markdown).toContain("2 findings");
    expect(markdown).toContain("2 reproduced by an executed check");
    expect(markdown).toContain("2 limitations stated");
    expect(markdown).toContain("4 units, closed reason not recorded");
    expect(markdown).toContain("## What this shows");
    expect(markdown).toContain("## Plain model review (unverified model claims)");
    expect(markdown).toContain("No check was executed");
    expect(markdown).toContain("## Vibe-sec review");
    expect(markdown).toContain("finding-adapted-1");
    expect(markdown).toContain("The export route no longer checks note ownership");
    expect(markdown).toContain("**Reproduced regression**");
    expect(markdown).toContain("failed on the changed code and passed on the base code");
    expect(markdown).toContain("**Observed loss of test protection**");
    expect(markdown).toContain("observation-export");
    expect(markdown).toContain("kind `current_defect`");
  });

  it("says not recorded when an input field is absent", () => {
    const comparison = buildComparison({}, { runs: [{ label: "adapted" }] }, "adapted");
    expect(comparison.claimCount).toBeNull();
    expect(comparison.findingCount).toBeNull();
    expect(comparison.reproducedCount).toBeNull();

    const markdown = renderComparisonMarkdown(comparison);
    expect(markdown).toContain("Plain review: output not recorded.");
    expect(markdown).toContain("Vibe-sec: findings not recorded.");
    expect(markdown).toContain("Findings not recorded in this run summary.");
    expect(markdown).toContain("Not recorded in this run summary.");
    expect(markdown).not.toContain("0 findings");
  });

  it("does not present an empty completed ledger as established security coverage", () => {
    const { plain } = samples();
    const comparison = buildComparison(
      plain,
      {
        runs: [{ label: "adapted", coverage: { unitCount: 0, closedReason: "complete" } }],
      },
      "adapted",
    );
    for (const output of [renderComparisonMarkdown(comparison), renderComparisonHtml(comparison)]) {
      expect(output).toContain(
        "No security coverage units recorded; coverage was not established.",
      );
      expect(output).not.toContain("0 units, closed: complete");
    }
  });

  it("selects the requested run and defaults to adapted", () => {
    const { summary } = samples();
    expect(normalizeRunSummary(summary, "current").label).toBe("current");
    expect(normalizeRunSummary(summary, "current").findings).toHaveLength(1);
    expect(normalizeRunSummary(summary).label).toBe("adapted");
    expect(() => normalizeRunSummary({ runs: [{ label: "adapted" }] }, "current")).toThrow(
      "No run labeled",
    );
  });

  it("renders a self-contained HTML page and escapes the plain output", () => {
    const { summary } = samples();
    const comparison = buildComparison(
      { output: "<script>alert(1)</script>", exitCode: 0 },
      summary,
      "adapted",
    );
    const html = renderComparisonHtml(comparison);
    expect(html).toContain("<style>");
    expect(html).toContain("What this shows");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("counts list items, then paragraphs, without inventing claims", () => {
    expect(countPlainClaims("1. first\n2. second\n- third")).toBe(3);
    expect(countPlainClaims("Only paragraph.\n\nSecond paragraph.")).toBe(2);
    expect(
      countPlainClaims(
        "## Review\n\n### 1. `a.ts:3` — Critical\n- detail\n- detail\n\n### 2. `b.ts:9` — High\n- detail",
      ),
    ).toBe(2);
    expect(countPlainClaims("")).toBe(0);
  });
});

describe("splitPlainClaims formats", () => {
  it("treats Issue headings and bold numbered items as separate claims", () => {
    const output = [
      "## Review",
      "### Issue 1 — Possible 100× billing error",
      "detail a",
      "### Issue 2 — Unbounded seats",
      "detail b",
      "**3. Missing tests**",
      "detail c",
    ].join("\n");
    const claims = splitPlainClaims(output);
    expect(claims).toHaveLength(3);
    expect(claims[0]).toContain("detail a");
    expect(claims[2]).toContain("detail c");
  });
});
