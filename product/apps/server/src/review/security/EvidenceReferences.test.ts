import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as References from "./EvidenceReferences.ts";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeRequest = Schema.decodeUnknownSync(C.CheckRequest);
const decodeObservation = Schema.decodeUnknownSync(C.CheckObservation);
const sourceText = "export const read = () => null;\n";
const sourceId = C.ArtifactId.make("source-app");

const fixture = async () => {
  const rig = await makeReviewRig();
  const snapshot = decodeSnapshot({
    ...rig.snapshot(),
    files: [{ path: "src/app.ts", digest: hash(sourceText), kind: "file", mode: 0o100644 }],
  });
  await rig.run(rig.store.putSnapshot(snapshot));
  const source = { path: "src/app.ts", text: sourceText };
  await rig.run(
    rig.store.putArtifact({
      id: sourceId,
      reviewId: null,
      snapshotId: snapshot.id,
      kind: "source",
      content: source,
      digest: hash(JSON.stringify(source)),
    }),
  );
  const own = await rig.accept(rig.job(), "owner", "own", "digest");
  const foreign = await rig.accept(
    decodeJob({ ...rig.job(), id: "review-foreign" }),
    "owner",
    "foreign",
    "digest",
  );
  const record = async (
    job: C.ReviewJob,
    id: string,
    targetId: C.TargetId | null,
  ): Promise<C.CheckObservation> => {
    const task = decodeTask({
      id: `task-${id}`,
      reviewId: job.id,
      role: "investigation",
      snapshotId: job.snapshotId,
      route: job.profile.routes.investigation,
      remaining: job.profile.limits,
      contextArtifactIds: [],
    });
    await rig.run(rig.store.putTask(task));
    const request = decodeRequest({
      taskId: task.id,
      snapshotId: job.snapshotId,
      checkId: `check-${id}`,
      sourceArtifactId: sourceId,
      variantArtifactId: null,
      assertionRequirementIds: [],
      profile: targetId === null ? "vitest" : "http-access",
      targetId,
    });
    const observation = decodeObservation({
      id,
      request,
      outcome: "completed",
      exitCode: 0,
      resultArtifactId: null,
      environmentDigest: "environment",
      truncated: false,
    });
    await rig.run(rig.store.putObservation(job.id, observation));
    return observation;
  };
  return { rig, own, foreign, record };
};

describe("evidence references", () => {
  it("a_reference_owned_by_the_review_is_returned", async () => {
    const { rig, own, record } = await fixture();
    const observation = await record(own, "own-observation", null);
    const verified = await rig.run(References.validate([observation.id], own.id, null));
    expect(verified.map((item) => item.id)).toEqual(["own-observation"]);
  });

  it("unknown_exchange_reference_is_rejected", async () => {
    const { rig, own } = await fixture();
    const failure = await rig.run(
      Effect.flip(References.validate([C.ObservationId.make("missing")], own.id, null)),
    );
    expect(failure.code).toBe("EVIDENCE_REFERENCE_INVALID");
  });

  it("foreign_review_reference_is_rejected", async () => {
    const { rig, own, foreign, record } = await fixture();
    const observation = await record(foreign, "foreign-observation", null);
    const failure = await rig.run(Effect.flip(References.validate([observation.id], own.id, null)));
    expect(failure.code).toBe("EVIDENCE_REFERENCE_INVALID");
  });

  it("cross_target_reference_is_rejected", async () => {
    const { rig, own, record } = await fixture();
    const targetA = C.TargetId.make("target-a");
    const targetB = C.TargetId.make("target-b");
    const observation = await record(own, "targeted-observation", targetB);
    const failure = await rig.run(
      Effect.flip(References.validate([observation.id], own.id, targetA)),
    );
    expect(failure.code).toBe("EVIDENCE_REFERENCE_INVALID");
    const verified = await rig.run(References.validate([observation.id], own.id, targetB));
    expect(verified.map((item) => item.id)).toEqual(["targeted-observation"]);
  });
});
