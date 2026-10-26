import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  Confirmation,
  ReferenceOutcome,
  ReplayControls,
  ReplayRecord,
  REQUIRED_REPLAY_RUNS,
  decodeStrict,
  AVAILABLE_ENGINE_FEATURES,
  isReferenceInput,
  normalizeIdentity,
  referenceArtifactId,
  type LoadedCase,
  type QualificationReasonCode,
  type QualificationRecord,
  type ScenarioResult,
} from "./EvaluationRecords.ts";

export class CaseQualification extends Context.Service<
  CaseQualification,
  {
    /**
     * Decides whether a case may run. A case is ready only when its recorded digests match its
     * files, a person other than the drafter confirmed the requirement and outcome, a current
     * completed replay reproduced every expected scenario (including a negative control), and
     * the case was promoted. Problems become reasons; this never fails.
     */
    readonly validate: (loaded: LoadedCase) => Effect.Effect<QualificationRecord>;
  }
>()("t3/review/evaluation/CaseQualification") {}

const REQUIRED_KINDS = {
  ordinary: ["reference", "negative_control"],
  control: ["reference", "negative_control"],
  lost_protection: ["reference", "negative_control", "protection"],
  evidence_limit: ["reference", "negative_control"],
} as const;
const DIGEST_FIELDS = ["base", "head", "requirementDigest", "environmentDigest"] as const;

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  /** Reads and strictly decodes a reference file; null when absent, an error text when invalid. */
  const readReference = <S extends Schema.Top>(directory: string, file: string, schema: S) =>
    Effect.gen(function* () {
      const target = path.join(directory, file);
      if (!(yield* fs.exists(target))) return { state: "missing" as const };
      const text = yield* fs.readFileString(target);
      const value = yield* decodeStrict(schema)(JSON.parse(text));
      return { state: "present" as const, value: value as S["Type"] };
    }).pipe(
      Effect.catch((cause) =>
        Effect.succeed({ state: "invalid" as const, detail: `${file}: ${String(cause)}` }),
      ),
    );

  const validate = (loaded: LoadedCase) =>
    Effect.gen(function* () {
      const { record, computed, referenceDirectory } = loaded;
      const reasons: Array<{ code: QualificationReasonCode; detail: string }> = [];
      const reason = (code: QualificationReasonCode, detail: string) =>
        reasons.push({ code, detail });

      for (const field of DIGEST_FIELDS)
        if (record[field] !== computed[field]) reason("DIGEST_MISMATCH", field);
      for (const feature of record.requires ?? [])
        if (!AVAILABLE_ENGINE_FEATURES.includes(feature))
          reason("REQUIRES_ENGINE_FEATURE", `${feature} is not available yet`);

      const present = (yield* fs
        .readDirectory(referenceDirectory)
        .pipe(Effect.orElseSucceed(() => [] as Array<string>)))
        .filter(isReferenceInput)
        .map((file) => referenceArtifactId(record.id, file))
        .sort();
      const declared = [...record.referenceArtifactIds].sort();
      if (present.join("\n") !== declared.join("\n"))
        reason(
          "REFERENCE_ARTIFACTS_MISMATCH",
          `declared [${declared.join(", ")}], present [${present.join(", ")}]`,
        );

      const outcome = yield* readReference(referenceDirectory, "outcome.json", ReferenceOutcome);
      if (outcome.state !== "present")
        reason(
          "REFERENCE_FILE_INVALID",
          outcome.state === "invalid" ? outcome.detail : "outcome.json is missing",
        );

      const confirmation = yield* readReference(
        referenceDirectory,
        "confirmation.json",
        Confirmation,
      );
      let confirmedBy: string | null = null;
      if (confirmation.state === "missing") reason("CONFIRMATION_MISSING", "confirmation.json");
      else if (confirmation.state === "invalid")
        reason("REFERENCE_FILE_INVALID", confirmation.detail);
      else {
        const { draftedBy, requirementConfirmedBy, outcomeConfirmedBy, confirmedAt } =
          confirmation.value;
        // A model may draft a case, but only a person other than the drafter can confirm it.
        const confirms = (who: string | null) =>
          who !== null &&
          normalizeIdentity(who).length > 0 &&
          normalizeIdentity(who) !== normalizeIdentity(draftedBy);
        if (
          !confirms(requirementConfirmedBy) ||
          !confirms(outcomeConfirmedBy) ||
          confirmedAt === null
        )
          reason(
            "CONFIRMATION_INCOMPLETE",
            "requirement and outcome need a confirmer other than the drafter",
          );
        else confirmedBy = outcomeConfirmedBy;
      }

      const controls = yield* readReference(referenceDirectory, "control.json", ReplayControls);
      const scenarios = controls.state === "present" ? controls.value.scenarios : [];
      if (controls.state !== "present")
        reason(
          "REFERENCE_FILE_INVALID",
          controls.state === "invalid" ? controls.detail : "control.json is missing",
        );
      else {
        const kinds = new Set(scenarios.map((scenario) => scenario.kind));
        const missing = REQUIRED_KINDS[record.group].filter((kind) => !kinds.has(kind));
        if (missing.length > 0) reason("CONTROLS_INCOMPLETE", missing.join(", "));
        const needed = new Set<string>();
        for (const scenario of scenarios) {
          if (scenario.productionVariant !== null) needed.add(scenario.productionVariant);
          if (scenario.tests === "witness" || scenario.tests === "control")
            needed.add(`${scenario.tests}.check.js`);
          if (scenario.tests === "intervention") needed.add("intervention.patch");
        }
        for (const file of [...needed].sort())
          if (
            !(yield* fs
              .exists(path.join(referenceDirectory, file))
              .pipe(Effect.orElseSucceed(() => false)))
          )
            reason("CONTROLS_INCOMPLETE", `${file} is missing`);
      }

      const replay = yield* readReference(referenceDirectory, "replay.json", ReplayRecord);
      // Every run's result per scenario id, in run order.
      const observed = new Map<string, Array<ScenarioResult>>();
      let replayState: QualificationRecord["replay"] = "missing";
      if (replay.state === "missing") reason("REPLAY_MISSING", "replay.json");
      else if (replay.state === "invalid") reason("REFERENCE_FILE_INVALID", replay.detail);
      else if (replay.value.status === "unavailable") {
        replayState = "unavailable";
        reason("REPLAY_UNAVAILABLE", replay.value.reason ?? "replay could not run");
      } else {
        replayState = "completed";
        const stale = DIGEST_FIELDS.filter(
          (field) => replay.value.digests[field] !== computed[field],
        );
        if (stale.length > 0) reason("REPLAY_STALE", stale.join(", "));
        if (replay.value.runs.length < REQUIRED_REPLAY_RUNS)
          reason(
            "REPLAY_NOT_REPEATED",
            `${replay.value.runs.length} run(s) recorded; ${REQUIRED_REPLAY_RUNS} are required`,
          );
        for (const run of replay.value.runs)
          for (const result of run.scenarios)
            observed.set(result.id, [...(observed.get(result.id) ?? []), result]);
      }

      const scenarioRecords = scenarios.map((scenario) => {
        const results = replayState === "completed" ? (observed.get(scenario.id) ?? []) : [];
        const outcome = results[0]?.outcome ?? null;
        const stable = results.every((result) => result.outcome === outcome);
        // A setup failure matches only when every run's load error names the intended cause.
        const causeShown =
          scenario.expectReason === undefined ||
          results.every((result) => result.detail?.includes(scenario.expectReason!) === true);
        return {
          id: scenario.id,
          kind: scenario.kind,
          expected: scenario.expect,
          observed: outcome,
          matches: outcome === scenario.expect && stable && causeShown,
          stable,
          causeShown,
          runs: results.length,
        };
      });
      const recordedRuns = replay.state === "present" ? replay.value.runs.length : 0;
      if (replayState === "completed")
        for (const scenario of scenarioRecords) {
          if (scenario.observed === null || scenario.runs < recordedRuns)
            reason("SCENARIO_NOT_REPLAYED", scenario.id);
          else if (!scenario.stable) reason("SCENARIO_UNSTABLE", `${scenario.id}: runs disagree`);
          else if (scenario.observed === scenario.expected && !scenario.causeShown)
            reason(
              "SCENARIO_REASON_MISMATCH",
              `${scenario.id}: setup failure does not show the intended cause`,
            );
          else if (
            !scenario.matches &&
            (scenario.observed === "setup_failed" || scenario.observed === "timeout")
          )
            reason("SCENARIO_SETUP_FAILED", `${scenario.id}: ${scenario.observed}`);
          else if (!scenario.matches)
            reason(
              "SCENARIO_MISMATCH",
              `${scenario.id}: expected ${scenario.expected}, observed ${scenario.observed}`,
            );
        }

      if (reasons.length === 0 && record.qualificationStatus !== "ready")
        reason("NOT_PROMOTED", "qualification passed; promote the case to make it ready");

      return {
        caseId: record.id,
        status: reasons.length === 0 ? ("ready" as const) : ("proposed" as const),
        claimedStatus: record.qualificationStatus,
        replay: replayState,
        scenarios: scenarioRecords.map(
          ({ causeShown: _cause, runs: _runs, ...scenario }) => scenario,
        ),
        confirmedBy,
        reasons,
      };
    });

  return CaseQualification.of({ validate });
});

export const layer = Layer.effect(CaseQualification, make);
