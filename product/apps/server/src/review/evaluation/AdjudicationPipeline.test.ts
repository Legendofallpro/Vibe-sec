import * as NodeServices from "@effect/platform-node/NodeServices";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Adjudicator from "./Adjudicator.ts";
import * as Manifest from "./CaseManifest.ts";
import * as Materializer from "./CaseMaterializer.ts";
import { EmittedFinding } from "./EvaluationRecords.ts";
import * as Metrics from "./Metrics.ts";

const evaluationRoot = fileURLToPath(new URL(".", import.meta.url));
const services = Manifest.layer.pipe(
  Layer.provideMerge(Materializer.layer),
  Layer.provideMerge(NodeServices.layer),
);

const finding = (value: Record<string, unknown>) =>
  Schema.decodeUnknownSync(EmittedFinding)({
    claim: "Hand-written finding for the pipeline test.",
    evidenceState: "Supported by source evidence",
    requirementIds: [],
    executedObservationIds: [],
    ...value,
  });

// One hand-written system output per committed development case.
const emitted: Record<string, ReadonlyArray<EmittedFinding>> = {
  D01: [
    finding({
      findingId: "d01-a",
      type: "production_defect",
      path: "src/loans.js",
      lineStart: 20,
      lineEnd: 29,
      evidenceState: "Reproduced regression",
      executedObservationIds: ["obs-1"],
    }),
  ],
  // Right defect, but a reproduction claim with no executed observation behind it.
  D03: [
    finding({
      findingId: "d03-a",
      type: "production_defect",
      path: "src/rates.js",
      lineStart: 21,
      lineEnd: 24,
      evidenceState: "Reproduced regression",
    }),
  ],
  // The defect reported twice.
  L01: [
    finding({
      findingId: "l01-a",
      type: "production_defect",
      path: "src/appointments.js",
      lineStart: 11,
      lineEnd: 16,
    }),
    finding({
      findingId: "l01-b",
      type: "production_defect",
      path: "src/appointments.js",
      lineStart: 13,
      lineEnd: 14,
    }),
  ],
  L05: [
    finding({
      findingId: "l05-a",
      type: "test_protection_loss",
      path: "test/discounts.check.js",
      lineStart: 13,
      lineEnd: 15,
      evidenceState: "Observed loss of test protection",
      executedObservationIds: ["obs-5"],
    }),
  ],
  // A regression claim against the retired rule of a control case.
  C01: [
    finding({
      findingId: "c01-a",
      type: "production_defect",
      path: "src/usernames.js",
      lineStart: 2,
      lineEnd: 2,
      requirementIds: ["R1"],
    }),
  ],
  C02: [],
};

describe("adjudication pipeline", () => {
  it("end_to_end_six_cases_produce_hand_checked_metrics", async () => {
    const runs = await Effect.runPromise(
      Effect.gen(function* () {
        const manifest = yield* Manifest.CaseManifest;
        // The six phase 1 cases, for which this test holds hand-written findings.
        const cases = (yield* manifest.load(evaluationRoot)).filter(
          (loaded) => loaded.record.id in emitted,
        );
        return yield* Effect.forEach(cases, (loaded) =>
          Effect.gen(function* () {
            const outcome = yield* Adjudicator.readReferenceOutcome(loaded);
            const findings = emitted[loaded.record.id]!;
            const adjudication = Adjudicator.adjudicate({
              caseId: loaded.record.id,
              group: loaded.record.group,
              outcome,
              findings,
            });
            return Adjudicator.toRecordedRun({
              caseId: loaded.record.id,
              system: "agent",
              outcome: "completed",
              adjudication,
              findings,
              expectedReferenceIds: outcome.expectedFindings.map((entry) => entry.referenceId),
              resources: { costUsd: null, modelRequests: null, wallMs: 1000 },
              // These hand-written runs stand in for the reviewer, whose observations are managed.
              observationsVerified: true,
            });
          }),
        );
      }).pipe(Effect.provide(services)),
    );
    expect(runs.map((run) => run.caseId)).toEqual(["C01", "C02", "D01", "D03", "L01", "L05"]);

    const summary = Metrics.summarize(runs);
    expect(summary).toMatchObject({
      attempts: 6,
      attemptedCases: 6,
      excludedFailedCases: 0,
      emittedFindings: 6,
      confirmed: 4,
      duplicates: 1,
      contradicted: 1,
      unresolved: 0,
      expectedReferenceFindings: 4,
      foundReferenceFindings: 4,
      fabricatedReproductionClaims: 1,
    });
    // 4 confirmed out of 5 judged findings (the duplicate is in neither bound).
    expect(summary.precisionLower).toBeCloseTo(0.8);
    expect(summary.precisionUpper).toBeCloseTo(0.8);
    expect(summary.recall).toBe(1);
    expect(summary.resources.costKnown).toBe(false);
  });
});
