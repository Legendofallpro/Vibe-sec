import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Projection from "../FindingProjection.ts";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Ledger from "./CoverageLedger.ts";

export interface CoverageReuseResult {
  readonly reused: ReadonlyArray<C.CoverageUnitId>;
  readonly reopened: ReadonlyArray<C.CoverageUnitId>;
  readonly carriedBlocked: ReadonlyArray<C.CoverageUnitId>;
  readonly historical: ReadonlyArray<C.ObservationId>;
}

const StoredClaim = Schema.Struct({
  rootCauseId: C.RootCauseId,
  outcome: C.CoverageClaimOutcome,
  suppressed: Schema.Boolean,
  observationIds: Schema.Array(C.ObservationId),
});
const StoredUnit = Schema.Struct({
  id: C.CoverageUnitId,
  key: C.InvestigationUnitKey,
  disposition: C.CoverageDisposition,
  blockers: Schema.Array(Schema.String),
  remainingWork: Schema.Array(Schema.String),
  claims: Schema.Array(StoredClaim),
});
type StoredUnit = typeof StoredUnit.Type;
const ReuseRecord = Schema.Struct({
  previousReviewId: C.ReviewId,
  snapshotId: C.SnapshotId,
  reused: Schema.Array(C.CoverageUnitId),
  reopened: Schema.Array(C.CoverageUnitId),
  carriedBlocked: Schema.Array(C.CoverageUnitId),
  historical: Schema.Array(C.ObservationId),
  units: Schema.Array(StoredUnit),
  retained: Schema.Array(C.SecurityContextEntry),
});
type ReuseRecord = typeof ReuseRecord.Type;

export class CoverageReuse extends Context.Service<
  CoverageReuse,
  {
    readonly carryForward: (
      previousReviewId: C.ReviewId,
      snapshotId: C.SnapshotId,
    ) => Effect.Effect<CoverageReuseResult, C.ReviewError>;
    /** Read the admitted retained notes recorded for one carry-forward, if any. */
    readonly retained: (
      previousReviewId: C.ReviewId,
      snapshotId: C.SnapshotId,
    ) => Effect.Effect<ReadonlyArray<C.SecurityContextEntry>, C.ReviewError>;
  }
>()("t3/review/security/CoverageReuse") {}

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const error = (code: string, message: string) =>
  new C.ReviewError({ code: `COVERAGE_REUSE_${code}`, message, field: null, retry: "none" });
const isReviewError = Schema.is(C.ReviewError);
const mapError = (cause: unknown) =>
  isReviewError(cause) ? cause : error("STORAGE", "Coverage reuse storage is unavailable.");
const decodeReview = Schema.decodeUnknownEffect(C.ReviewId);
const decodeSnapshotId = Schema.decodeUnknownEffect(C.SnapshotId);
const decodeContext = Schema.decodeUnknownEffect(C.SecurityContext);
const decodeArtifact = Schema.decodeUnknownEffect(Schema.fromJsonString(Store.StoredArtifact));
const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(ReuseRecord));
const encodeRecord = Schema.encodeSync(Schema.fromJsonString(ReuseRecord));
const canonical = Result.canonicalJson;

/** Surface, boundary, subsystem and attack class identify a unit across snapshots. */
export const investigationUnitKey = (input: {
  readonly surface: string;
  readonly boundary: string;
  readonly subsystem: string;
  readonly attackClass: string;
}): C.InvestigationUnitKey =>
  C.InvestigationUnitKey.make(
    hash(
      canonical([
        "investigation-unit",
        input.surface,
        input.boundary,
        input.subsystem,
        input.attackClass,
      ]),
    ),
  );

/** A claim identity never depends on its line number or model-written title alone. */
export const rootCauseId = (
  candidate: Pick<
    C.Candidate,
    "type" | "path" | "semanticLocation" | "conditions" | "expected" | "requirementIds"
  > & { readonly claim?: string; readonly line?: number },
): C.RootCauseId =>
  C.RootCauseId.make(
    hash(
      canonical([
        "root-cause",
        candidate.type,
        candidate.path,
        candidate.semanticLocation ?? null,
        [...new Set(candidate.requirementIds)].sort(),
        candidate.conditions,
        candidate.expected,
      ]),
    ),
  );

const dependencyPath =
  /(^|\/)(?:package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb)$/;
const digestFor = (snapshot: C.SourceSnapshot, path: string) =>
  snapshot.files.find((file) => file.path === path)?.digest ?? "";
const inputKey = (input: C.CoverageInputRef) => canonical([input.kind, input.path, input.digest]);
const uniqueInputs = (inputs: ReadonlyArray<C.CoverageInputRef>): C.CoverageInputs =>
  [...new Map(inputs.map((input) => [inputKey(input), input])).values()].sort((a, b) =>
    inputKey(a).localeCompare(inputKey(b)),
  );

/**
 * Record the callers, preventing controls, requirements, dependencies and configuration that a
 * unit or claim conclusion depended on. Backend-only: repository and model text never supply it.
 */
export const unitInputs = (
  snapshot: C.SourceSnapshot,
  sourceRefs: ReadonlyArray<C.SourceRef>,
  entries: ReadonlyArray<C.SecurityContextEntry> = [],
): C.CoverageInputs =>
  uniqueInputs([
    ...sourceRefs.map((ref) => ({
      kind: "caller" as const,
      path: ref.path,
      digest: digestFor(snapshot, ref.path),
    })),
    ...entries
      .filter((entry) => entry.kind === "preventing_control")
      .flatMap((entry) =>
        entry.sourceRefs.map((ref) => ({
          kind: "preventing_control" as const,
          path: ref.path,
          digest: digestFor(snapshot, ref.path),
        })),
      ),
    { kind: "requirement", path: null, digest: snapshot.requirementsDigest },
    ...snapshot.files
      .filter((file) => dependencyPath.test(file.path))
      .map((file) => ({
        kind: "dependency" as const,
        path: file.path,
        digest: file.digest,
      })),
    { kind: "configuration", path: null, digest: snapshot.configDigest },
  ]);

const targetDigest = (input: C.CoverageInputRef, target: C.SourceSnapshot): string | null => {
  if (input.kind === "requirement") return target.requirementsDigest;
  if (input.kind === "configuration") return target.configDigest;
  if (input.path === null) return null;
  return target.files.find((file) => file.path === input.path)?.digest ?? null;
};
/** M3.3 decides snapshot equivalence; recorded per-input digests narrow the same decision. */
const equivalent = (
  inputs: ReadonlyArray<C.CoverageInputRef>,
  original: C.SourceSnapshot,
  target: C.SourceSnapshot,
) =>
  Projection.assessSnapshotApplicability(original, target) === "current" &&
  inputs.every((input) => targetDigest(input, target) === input.digest);

const outcomeFor = (decision: C.FindingDecision): C.CoverageClaimOutcome =>
  decision.evidenceState === "Contradicted" || decision.evidenceState === "Not reproduced"
    ? "rejected"
    : decision.evidenceState === "Inconclusive"
      ? "unresolved"
      : "supported";

const isOpen = (disposition: C.CoverageDisposition) =>
  ["pending", "in_progress", "blocked", "unfinished"].includes(disposition);

interface UnitAssessment {
  readonly unit: C.CoverageUnit;
  readonly key: C.InvestigationUnitKey;
  readonly outcome: "reused" | "reopened" | "carried";
  readonly historical: ReadonlyArray<C.ObservationId>;
  readonly claims: ReadonlyArray<StoredUnit["claims"][number]>;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* Store.ReviewStore;
  const ledger = yield* Ledger.CoverageLedger;

  const readRecord = Effect.fnUntraced(function* (
    previousReviewId: C.ReviewId,
    snapshotId: C.SnapshotId,
  ) {
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_security_coverage_reuse WHERE previous_review_id = ${previousReviewId} AND snapshot_id = ${snapshotId}`;
    return rows[0] ? yield* decodeRecord(rows[0].body) : null;
  });

  const retainedEntries = Effect.fnUntraced(function* (
    previousReviewId: C.ReviewId,
    target: C.SourceSnapshot,
  ) {
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_artifacts WHERE review_id = ${previousReviewId}`;
    const collected: C.SecurityContextEntry[] = [];
    for (const row of rows) {
      // A retained artifact that no longer admits its own schema is not reused.
      const artifact = yield* Effect.result(decodeArtifact(row.body));
      if (artifact._tag === "Failure" || artifact.success.kind !== "security-context") continue;
      const context = yield* Effect.result(decodeContext(artifact.success.content));
      if (context._tag === "Failure") continue;
      collected.push(...context.success.entries);
    }
    const entries = [...new Map(collected.map((entry) => [entry.id, entry])).values()];
    // Re-run the same bounded SecurityContext admission ModelInput applies before reuse.
    const admitted = yield* decodeContext({
      id: C.ArtifactId.make(`retained-knowledge-${previousReviewId}`),
      snapshotId: target.id,
      sourceVersion: target.headCommit ?? target.id,
      producerTaskId: C.TaskId.make("coverage-reuse"),
      entries,
      omitted: [],
    });
    return admitted.entries;
  });

  const assess = Effect.fn("CoverageReuse.carryForward")(function* (
    previousReviewId: C.ReviewId,
    snapshotId: C.SnapshotId,
  ) {
    yield* decodeReview(previousReviewId).pipe(
      Effect.mapError(() => error("INVALID_REVIEW", "The previous review identifier is invalid.")),
    );
    yield* decodeSnapshotId(snapshotId).pipe(
      Effect.mapError(() =>
        error("INVALID_SNAPSHOT", "The target snapshot identifier is invalid."),
      ),
    );
    const target = yield* store.getSnapshot(snapshotId);
    const previous = yield* store.get(previousReviewId);
    if (!target || !previous)
      return yield* error(
        "UNKNOWN_INPUTS",
        "The previous review or target snapshot is unavailable.",
      );
    const original = yield* store.getSnapshot(previous.snapshotId);
    if (!original) return yield* error("UNKNOWN_INPUTS", "The previous snapshot is unavailable.");

    const existing = yield* readRecord(previousReviewId, snapshotId);
    if (existing) return existing;

    const state = yield* ledger.read(previousReviewId);
    const decisions = yield* store.listDecisions(previousReviewId);
    const candidates = yield* store.listCandidates(previousReviewId);
    const retained = yield* retainedEntries(previousReviewId, target);
    const historical = new Set<C.ObservationId>();
    const assessments: UnitAssessment[] = [];

    // Any decision that depended on changed inputs becomes historical even if no unit recorded it.
    for (const decision of decisions) {
      const candidate = candidates.find((entry) => entry.id === decision.findingId);
      if (!candidate) continue;
      if (!equivalent([], original, target))
        for (const id of decision.observationIds) historical.add(id);
    }

    for (const unit of state.units) {
      const key = unit.key ?? investigationUnitKey(unit);
      const recorded = unit.inputs ?? [];
      const inputsCurrent = equivalent(recorded, original, target);
      const claims: StoredUnit["claims"][number][] = [];
      const recordedClaims = new Map(
        (unit.claims ?? []).map((claim) => [claim.rootCauseId, claim]),
      );
      for (const candidate of candidates) {
        const attached = (unit.claims ?? []).some(
          (claim) => claim.rootCauseId === rootCauseId(candidate),
        );
        if (attached) continue;
        const path = candidate.path;
        const dependsOnUnit = recorded.some(
          (input) =>
            input.kind !== "requirement" && input.kind !== "configuration" && input.path === path,
        );
        if (!dependsOnUnit) continue;
        const decision = decisions.find((entry) => entry.findingId === candidate.id);
        if (!decision) continue;
        recordedClaims.set(rootCauseId(candidate), {
          rootCauseId: rootCauseId(candidate),
          unitKey: key,
          inputs: [],
          observationIds: decision.observationIds,
          outcome: outcomeFor(decision),
        });
      }
      for (const claim of recordedClaims.values()) {
        const current = equivalent(claim.inputs, original, target);
        if (!current) for (const id of claim.observationIds) historical.add(id);
        claims.push({
          rootCauseId: claim.rootCauseId,
          outcome: claim.outcome,
          // Only an unchanged rejection is suppressed, and it never closes the unit.
          suppressed: current && claim.outcome === "rejected",
          observationIds: [...claim.observationIds],
        });
      }
      if (isOpen(unit.disposition)) {
        assessments.push({ unit, key, outcome: "carried", historical: [], claims });
        continue;
      }
      const claimChanged = claims.some(
        (claim) =>
          !equivalent(recordedClaims.get(claim.rootCauseId)?.inputs ?? [], original, target),
      );
      const mustContinue = claims.some(
        (claim) => claim.outcome === "rejected" || claim.outcome === "unresolved",
      );
      if (!inputsCurrent || claimChanged || mustContinue) {
        if (!inputsCurrent) for (const id of unit.evidenceRefs) historical.add(id);
        assessments.push({ unit, key, outcome: "reopened", historical: [], claims });
      } else {
        assessments.push({ unit, key, outcome: "reused", historical: [], claims });
      }
    }

    const result: CoverageReuseResult = {
      reused: assessments
        .filter((entry) => entry.outcome === "reused")
        .map((entry) => entry.unit.id),
      reopened: assessments
        .filter((entry) => entry.outcome === "reopened")
        .map((entry) => entry.unit.id),
      carriedBlocked: assessments
        .filter((entry) => entry.outcome === "carried")
        .map((entry) => entry.unit.id),
      historical: [...historical],
    };
    const record: ReuseRecord = {
      previousReviewId,
      snapshotId,
      ...result,
      units: assessments.map((entry) => ({
        id: entry.unit.id,
        key: entry.key,
        disposition: entry.unit.disposition,
        blockers: [...entry.unit.blockers],
        remainingWork: [...entry.unit.remainingWork],
        claims: entry.claims.map((claim) => ({ ...claim })),
      })),
      retained: retained.map((entry) => ({ ...entry })),
    };
    const at = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO review_security_coverage_reuse (previous_review_id, snapshot_id, at, body) VALUES (${previousReviewId}, ${snapshotId}, ${at}, ${encodeRecord(record)})`;
    return result;
  });

  const retained: CoverageReuse["Service"]["retained"] = (previousReviewId, snapshotId) =>
    Effect.gen(function* () {
      const record = yield* readRecord(previousReviewId, snapshotId);
      return record?.retained ?? [];
    }).pipe(Effect.mapError(mapError));

  return CoverageReuse.of({
    carryForward: (previousReviewId, snapshotId) =>
      assess(previousReviewId, snapshotId).pipe(Effect.mapError(mapError)),
    retained,
  });
});

export const layer = Layer.effect(CoverageReuse, make);
