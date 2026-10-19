import * as PreparationRig from "./testkit/PreparationRig.ts";
import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as C from "@t3tools/contracts";
import * as Evidence from "./ManagedEvidence.ts";
import * as Result from "./worker/VitestResult.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Source from "./SourceAccess.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const fixture = async () => {
  const rig = await makeReviewRig();
  const snapshot = rig.snapshot();
  await rig.run(rig.store.putSnapshot(snapshot));
  const job = await rig.accept(rig.job(), "owner", "key", "digest");
  const task = Schema.decodeUnknownSync(C.RoleTask)({
    id: "producer",
    reviewId: job.id,
    snapshotId: job.snapshotId,
    role: "investigation",
    route: job.profile.routes.investigation,
    remaining: job.profile.limits,
    contextArtifactIds: [],
  });
  await rig.run(rig.store.putTask(task));
  const content = {
    path: "witness.test.ts",
    text: "test('empty input', () => expect(empty()).toEqual([]));",
  };
  const sourceId = Schema.decodeUnknownSync(C.ArtifactId)("witness");
  await rig.run(
    rig.store.putArtifact({
      id: sourceId,
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: "check-source",
      content,
      digest: hash(JSON.stringify(content)),
    }),
  );
  const request = Schema.decodeUnknownSync(C.CheckRequest)({
    taskId: task.id,
    snapshotId: job.snapshotId,
    checkId: "registered",
    sourceArtifactId: sourceId,
    variantArtifactId: null,
    assertionRequirementIds: [],
    profile: "vitest",
    targetId: null,
  });
  const requestId = Schema.decodeUnknownSync(C.ArtifactId)("check-request-registered");
  await rig.run(
    rig.store.putArtifact({
      id: requestId,
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: "check-request",
      content: Schema.decodeUnknownSync(C.JsonObject)(request),
      digest: hash(JSON.stringify(request)),
    }),
  );
  const result = Result.decodeArtifact({
    version: 2,
    reviewId: job.id,
    taskId: task.id,
    snapshotId: job.snapshotId,
    request,
    snapshotDigest: hash(Result.canonicalJson(snapshot.files)),
    source: {
      artifactId: sourceId,
      path: content.path,
      digest: hash(JSON.stringify(content)),
      contentDigest: hash(content.text),
      replacedDigest: null,
    },
    variant: null,
    environment: null,
    environmentDigest: Result.environmentDigest(null),
    preparationPlan: null,
    preparation: null,
    check: null,
    outcome: "interrupted",
    evidence: "inconclusive",
    tests: Result.emptyDetails(),
    limits: ["Execution stopped before required evidence was complete."],
    startedAt: "2026-10-13T00:00:00Z",
    finishedAt: "2026-10-13T00:00:01Z",
  });
  const resultId = Schema.decodeUnknownSync(C.ArtifactId)("check-result-registered");
  await rig.run(
    rig.store.putArtifact({
      id: resultId,
      reviewId: job.id,
      snapshotId: job.snapshotId,
      kind: "check-result",
      content: Schema.decodeUnknownSync(C.JsonObject)(result),
      digest: Result.artifactDigest(result),
    }),
  );
  const observation = Schema.decodeUnknownSync(C.CheckObservation)({
    id: "observation-registered",
    request,
    outcome: "interrupted",
    exitCode: null,
    resultArtifactId: resultId,
    environmentDigest: Result.environmentDigest(null),
    truncated: false,
  });
  await rig.run(rig.store.putObservation(job.id, observation));
  return { rig, job, task, observation, result, requestId, resultId };
};
describe("stored managed evidence provenance", () => {
  it("genuine_nonempty_source_search_survives_canonical_store_ordering", async () => {
    const rig = await makeReviewRig();
    try {
      const snapshot = {
        ...rig.snapshot(),
        files: [
          { path: "app.ts", digest: hash("return null"), kind: "file" as const, mode: 0o100644 },
        ],
      };
      await rig.run(rig.store.putSnapshot(snapshot));
      const job = await rig.accept(rig.job(), "owner", "search", "digest");
      const content = {
        query: "null",
        matches: [{ path: "app.ts", line: 1, text: "return null" }],
      };
      const id = Schema.decodeUnknownSync(C.ArtifactId)("source-search");
      await rig.run(
        rig.store.putArtifact({
          id,
          reviewId: null,
          snapshotId: job.snapshotId,
          kind: "source",
          content,
          digest: hash(JSON.stringify(content)),
        }),
      );
      const result = await rig.run(
        Effect.result(Evidence.verifySourceArtifact(rig.store, job, id)),
      );
      expect(result._tag).toBe("Success");
    } finally {
      await rig.dispose();
    }
  });
  it("own_registered_checks_project_actual_result_detail_without_new_static_grants", async () => {
    const test = await fixture();
    try {
      const content = { query: "__review_context__", matches: [] };
      const source = {
        id: Schema.decodeUnknownSync(C.ArtifactId)("empty-search"),
        reviewId: null,
        snapshotId: test.job.snapshotId,
        kind: "source",
        content,
        digest: hash(JSON.stringify(content)),
      };
      await test.rig.run(test.rig.store.putArtifact(source));
      const result = await test.rig.run(
        Effect.gen(function* () {
          const tools = yield* Tools.ReviewTools;
          return yield* tools.invoke(
            "snapshot.search",
            { snapshot: "task", query: "__review_context__" },
            test.task,
          );
        }).pipe(
          Effect.provide(Tools.layer.pipe(Layer.provide(PreparationRig.legacyInputLayer))),
          Effect.provideService(Source.SourceAccess, {
            read: () => Effect.succeed(source),
            search: () => Effect.succeed(source),
          }),
          Effect.provideService(Tools.CheckDispatch, { dispatch: () => Effect.void }),
        ),
      );
      const context = Schema.decodeUnknownSync(C.JsonObject)(result.taskContext);
      expect(context.artifacts).toContainEqual(
        expect.objectContaining({
          artifactId: test.resultId,
          kind: "check-result",
          content: expect.objectContaining({
            evidence: "inconclusive",
            limits: ["Execution stopped before required evidence was complete."],
          }),
        }),
      );
      expect(JSON.stringify(context)).not.toContain("/fixture/snapshot");
    } finally {
      await test.rig.dispose();
    }
  });
  it("caller_cannot_reinterpret_the_frozen_job", async () => {
    const test = await fixture();
    try {
      const changed = {
        ...test.job,
        input: {
          ...test.job.input,
          requirements: [
            {
              id: "invented",
              source: "model",
              revision: "now",
              digest: "fake",
              text: "New obligation",
            },
          ],
        },
      };
      expect(
        (
          await test.rig.run(
            Effect.result(
              Evidence.verifyObservation(test.rig.store, changed, test.observation, test.task),
            ),
          )
        )._tag,
      ).toBe("Failure");
    } finally {
      await test.rig.dispose();
    }
  });
  it("valid_incomplete_result_retains_its_visible_execution_limit", async () => {
    const test = await fixture();
    try {
      const verified = await test.rig.run(
        Effect.result(
          Evidence.verifyObservation(test.rig.store, test.job, test.observation, test.task),
        ),
      );
      expect(verified._tag).toBe("Success");
      if (verified._tag === "Success")
        expect(verified.success.result).toMatchObject({
          evidence: "inconclusive",
          limits: ["Execution stopped before required evidence was complete."],
        });
    } finally {
      await test.rig.dispose();
    }
  });
  it("receiving_task_needs_explicit_result_and_request_grants", async () => {
    const test = await fixture();
    try {
      const receiver = Schema.decodeUnknownSync(C.RoleTask)({
        ...test.task,
        id: "receiver",
        role: "challenge",
      });
      await test.rig.run(test.rig.store.putTask(receiver));
      expect(
        (
          await test.rig.run(
            Effect.flip(
              Evidence.verifyObservation(test.rig.store, test.job, test.observation, receiver),
            ),
          )
        ).code,
      ).toBe("EVIDENCE_DENIED");
      const granted = Schema.decodeUnknownSync(C.RoleTask)({
        ...receiver,
        id: "granted",
        contextArtifactIds: [test.requestId, test.resultId],
      });
      await test.rig.run(test.rig.store.putTask(granted));
      expect(
        (
          await test.rig.run(
            Evidence.verifyObservation(test.rig.store, test.job, test.observation, granted),
          )
        ).observation.id,
      ).toBe("observation-registered");
    } finally {
      await test.rig.dispose();
    }
  });
  it.each(["missing", "foreign", "old", "digest", "binding"])(
    "%s_saved_result_is_rejected",
    async (mutation) => {
      const test = await fixture();
      try {
        await test.rig.run(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            if (mutation === "missing") {
              yield* sql`DELETE FROM review_artifacts WHERE id = ${test.resultId}`;
              return;
            }
            const rows = yield* sql<{
              body: string;
            }>`SELECT body FROM review_artifacts WHERE id = ${test.resultId}`;
            const artifact = JSON.parse(rows[0]!.body);
            if (mutation === "foreign") artifact.reviewId = "another-review";
            if (mutation === "old") artifact.content.version = 1;
            if (mutation === "digest") artifact.digest = "0".repeat(64);
            if (mutation === "binding") artifact.content.snapshotDigest = "0".repeat(64);
            yield* sql`UPDATE review_artifacts SET body = ${JSON.stringify(artifact)} WHERE id = ${test.resultId}`;
          }),
        );
        expect(
          (
            await test.rig.run(
              Effect.flip(
                Evidence.verifyObservation(test.rig.store, test.job, test.observation, test.task),
              ),
            )
          ).code,
        ).toBe("EVIDENCE_DENIED");
      } finally {
        await test.rig.dispose();
      }
    },
  );
});
