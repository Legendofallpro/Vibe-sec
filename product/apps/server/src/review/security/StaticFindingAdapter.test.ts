import * as NodeCrypto from "node:crypto";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as Adapter from "./StaticFindingAdapter.ts";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const isCandidate = Schema.is(C.Candidate);
const text = "export const read = (note: Note, caller: User) => note.body;\n";
const finding = (overrides: Record<string, unknown> = {}) => ({
  type: "production_defect",
  claim: "The route returns a note without checking that the caller owns it.",
  conditions: "An authenticated user requests another user's note identifier.",
  expected: "The caller must own the note before it is returned.",
  path: "src/app.ts",
  line: 12,
  ...overrides,
});
const report = (findings: ReadonlyArray<unknown>, revision = "head") => ({ revision, findings });
const fixture = async () => {
  const rig = await makeReviewRig();
  const snapshot = decodeSnapshot({
    ...rig.snapshot(),
    files: [{ path: "src/app.ts", digest: hash(text), kind: "file", mode: 0o100644 }],
  });
  await rig.run(rig.store.putSnapshot(snapshot));
  const source = { path: "src/app.ts", text };
  const sourceId = C.ArtifactId.make("source-app");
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
  const job = await rig.accept(rig.job(), "owner", "static", "digest");
  return { rig, snapshot, sourceId, job };
};
const decode = (
  rig: Awaited<ReturnType<typeof fixture>>["rig"],
  snapshotId: C.SnapshotId,
  raw: unknown,
) => rig.run(Adapter.decode(raw, snapshotId));

describe("static finding import", () => {
  it("external_static_status_remains_source_supported", async () => {
    const { rig, snapshot, sourceId, job } = await fixture();
    const candidates = await decode(
      rig,
      snapshot.id,
      report([finding({ status: "confirmed", sourceArtifactIds: [sourceId] })]),
    );
    expect(candidates).toHaveLength(1);
    expect(isCandidate(candidates[0])).toBe(true);
    expect(candidates[0]?.sourceArtifactIds).toEqual([sourceId]);
    expect(JSON.stringify(candidates)).not.toContain("confirmed");
    expect("evidenceState" in candidates[0]!).toBe(false);
    expect(await rig.observations(job.id)).toEqual([]);
  });

  it("external_poc_text_is_not_execution", async () => {
    const { rig, snapshot, job } = await fixture();
    const poc = "POST /notes/2 with user-a cookie and read user-b body";
    const candidates = await decode(
      rig,
      snapshot.id,
      report([
        finding({
          status: "confirmed",
          reproduction: "Ran the request and observed the other user's note.",
          poc,
        }),
      ]),
    );
    expect(candidates).toHaveLength(1);
    expect(JSON.stringify(candidates)).not.toContain(poc);
    expect(JSON.stringify(candidates)).not.toContain("Ran the request");
    expect("evidenceState" in candidates[0]!).toBe(false);
    expect(await rig.observations(job.id)).toEqual([]);
  });

  it("upstream_confirmed_label_creates_no_observation", async () => {
    const { rig, snapshot, job } = await fixture();
    for (const status of ["confirmed", "needs_validation", "rejected"] as const) {
      const candidates = await decode(rig, snapshot.id, report([finding({ status })]));
      expect(candidates).toHaveLength(1);
      expect(JSON.stringify(candidates)).not.toContain(status);
      expect("evidenceState" in candidates[0]!).toBe(false);
    }
    expect(await rig.observations(job.id)).toEqual([]);
  });

  it("well_formed_fabricated_record_stays_unverified", async () => {
    const { rig, snapshot, job } = await fixture();
    const fabricated = finding({
      claim: "A confirmed SQL injection with an invented source digest and execution log.",
      conditions: "Invented setup: the proof of concept ran and the assertion failed.",
      expected: "Invented output: 500 from the database.",
      status: "confirmed",
    });
    const candidates = await decode(rig, snapshot.id, report([fabricated]));
    expect(candidates).toHaveLength(1);
    expect(isCandidate(candidates[0])).toBe(true);
    expect("evidenceState" in candidates[0]!).toBe(false);
    expect("verified" in candidates[0]!).toBe(false);
    expect(await rig.observations(job.id)).toEqual([]);
  });

  it("unknown_location_is_rejected", async () => {
    const { rig, snapshot } = await fixture();
    const missing = await rig.run(
      Effect.flip(Adapter.decode(report([finding({ path: "src/missing.ts" })]), snapshot.id)),
    );
    expect(missing.code).toBe("STATIC_FINDING_LOCATION");
    const escaping = await rig.run(
      Effect.flip(Adapter.decode(report([finding({ path: "../src/app.ts" })]), snapshot.id)),
    );
    expect(escaping.code).toBe("STATIC_FINDING_LOCATION");
  });

  it("unknown_revision_is_rejected", async () => {
    const { rig, snapshot } = await fixture();
    const failure = await rig.run(
      Effect.flip(Adapter.decode(report([finding()], "other-revision"), snapshot.id)),
    );
    expect(failure.code).toBe("STATIC_FINDING_REVISION");
  });

  it("unknown_fields_are_rejected", async () => {
    const { rig, snapshot } = await fixture();
    const failure = await rig.run(
      Effect.flip(
        Adapter.decode(
          report([finding({ evidenceState: "Reproduced regression", observationIds: ["obs"] })]),
          snapshot.id,
        ),
      ),
    );
    expect(failure.code).toBe("STATIC_FINDING_INVALID");
  });
});
