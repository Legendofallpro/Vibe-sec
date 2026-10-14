import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as C from "@t3tools/contracts";
import * as Reports from "./ReportRenderer.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

describe("recorded review reports", () => {
  it("reports_uncertain_model_identity_and_preserves_manual_expectation_text", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const rawExpectation = '{"version":1,"expectation":"Literal submitted JSON"}';
      const job = Schema.decodeUnknownSync(C.ReviewJob)({
        ...rig.job(),
        input: {
          ...rig.job().input,
          requirements: [
            {
              id: "manual",
              source: "external-manual",
              revision: "submitted",
              digest: "submitted-digest",
              text: rawExpectation,
            },
          ],
        },
      });
      await rig.accept(job, "principal", "manual", "digest");
      const task = Schema.decodeUnknownSync(C.RoleTask)({
        id: "uncertain-model",
        reviewId: job.id,
        snapshotId: job.snapshotId,
        role: "discovery",
        route: job.profile.routes.discovery,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      await rig.run(
        rig.store.appendNext(job.id, {
          type: "task.limited",
          handler: "information",
          at: "2026-10-13T00:00:00Z",
          payload: {
            taskId: task.id,
            role: "discovery",
            code: "UNCERTAIN_DISPATCH",
            actualModel: "observed-model",
            actualConnectionId: task.route.connectionId,
            remoteStop: "unknown",
            usage: { providerUsage: { input_tokens: 9 }, apiKey: "sk-private-token-value" },
            reason: "/fixture/snapshot failed",
          },
        }),
      );
      const artifact = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "json");
        }).pipe(Effect.provide(Reports.layer)),
      );
      const report = JSON.parse(artifact.content);
      expect(report.actualRoutes).toContainEqual(
        expect.objectContaining({
          taskId: "uncertain-model",
          actualModel: "observed-model",
          remoteStop: "unknown",
        }),
      );
      expect(report.requirements[0].expectation).toBe(rawExpectation);
      expect(artifact.content).not.toContain("sk-private-token-value");
      expect(artifact.content).not.toContain("/fixture/snapshot");
      const markdown = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "markdown");
        }).pipe(Effect.provide(Reports.layer)),
      );
      expect(markdown.content).toContain("observed-model");
      expect(markdown.content).toContain("stop unknown");
      expect(markdown.content).toContain(rawExpectation);
      expect(markdown.content).toContain("literal submitted expectation");
      expect(markdown.content).toContain("submitted-digest");
      expect(markdown.content).toContain("external-manual");
      expect(markdown.content).not.toContain("sk-private-token-value");
      expect(markdown.content).not.toContain("/fixture/snapshot");
    } finally {
      await rig.dispose();
    }
  });
  it("report_limits_show_the_effective_automatic_ceiling", async () => {
    const rig = await makeReviewRig();
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      const job = await rig.accept(
        {
          ...rig.job(),
          input: { ...rig.job().input, mode: "automatic" },
          profile: {
            ...rig.job().profile,
            limits: {
              jobMs: 900000,
              taskMs: 300000,
              checkMs: 60000,
              preparationMs: 300000,
              modelRequests: 24,
              interventionsPerCandidate: 8,
            },
          },
        },
        "owner",
        "automatic",
        "digest",
      );
      const artifact = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "json");
        }).pipe(Effect.provide(Reports.layer)),
      );
      expect(JSON.parse(artifact.content).limits).toMatchObject({
        jobMs: 90000,
        taskMs: 90000,
        checkMs: 60000,
        preparationMs: 90000,
        modelRequests: 6,
      });
      const markdown = await rig.run(
        Effect.gen(function* () {
          const renderer = yield* Reports.ReportRenderer;
          return yield* renderer.render(job, "markdown");
        }).pipe(Effect.provide(Reports.layer)),
      );
      expect(markdown.content).toContain("Job time limit: 90000 ms");
      expect(markdown.content).toContain("Model request limit: 6");
      expect(markdown.content).toContain("Check time limit: 60000 ms");
    } finally {
      await rig.dispose();
    }
  });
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
