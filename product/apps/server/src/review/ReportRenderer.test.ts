import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Reports from "./ReportRenderer.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

describe("recorded review reports", () => {
  it("honest_zero_findings_never_certifies_repository_safety", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = await rig.accept(rig.job(), "principal", "key", "digest");
      const render = (format: "json" | "markdown") =>
        rig.run(
          Effect.gen(function* () {
            const renderer = yield* Reports.ReportRenderer;
            return yield* renderer.render(job, format);
          }).pipe(Effect.provide(Reports.layer)),
        );
      const json = await render("json");
      expect(JSON.parse(json.content)).toMatchObject({ findings: [], safetyCertified: false });
      expect(json.content).not.toContain("/fixture/snapshot");
      const markdown = await render("markdown");
      expect(markdown.content).toContain("No findings were recorded");
      expect(markdown.content).toContain("does not certify repository safety");
      expect(markdown.content).toContain("Missing work");
    } finally {
      await rig.dispose();
    }
  });
});
