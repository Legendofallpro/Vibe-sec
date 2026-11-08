import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Store from "../ReviewStore.ts";
import * as Result from "../worker/VitestResult.ts";

const text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(8192));
const path = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024));
const line = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/**
 * Shape of one imported external/static result. `status`, `reproduction` and `poc` are accepted so
 * a caller can submit a real scanner record, but they are never forwarded: an external label or
 * proof-of-concept text is not an observation and cannot select an evidence state.
 */
const ExternalFinding = Schema.Struct({
  id: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))),
  type: C.FindingType,
  claim: text,
  conditions: Schema.optionalKey(text),
  expected: Schema.optionalKey(text),
  path,
  line,
  requirementIds: Schema.optionalKey(Schema.Array(Schema.String)),
  sourceArtifactIds: Schema.optionalKey(Schema.Array(C.ArtifactId)),
  status: Schema.optionalKey(Schema.Literals(["confirmed", "needs_validation", "rejected"])),
  reproduction: Schema.optionalKey(text),
  poc: Schema.optionalKey(text),
});

/** A single static-tool run over one captured snapshot revision. */
const ExternalReport = Schema.Struct({
  revision: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  findings: Schema.Array(ExternalFinding).check(Schema.isMaxLength(1024)),
});

const decodeReport = Schema.decodeUnknownEffect(ExternalReport, { onExcessProperty: "error" });
const decodeCandidate = Schema.decodeUnknownEffect(C.Candidate, { onExcessProperty: "error" });
const decodeSnapshotId = Schema.decodeUnknownEffect(C.SnapshotId);
const decodeFindingId = Schema.decodeUnknownEffect(C.FindingId);
const isSafePath = (value: string) =>
  value.length > 0 &&
  value.length <= 1024 &&
  !/[\\\0:]/.test(value) &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const reject = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const invalid = (message: string) => reject("STATIC_FINDING_INVALID", message);
const revisionDenied = (message: string) => reject("STATIC_FINDING_REVISION", message);
const locationDenied = (message: string) => reject("STATIC_FINDING_LOCATION", message);

/**
 * Map an external or static result to leads. The output is only `Candidate[]`: importing a record
 * proves nothing about its source or execution, so this adapter never writes an observation,
 * decision or executed evidence state. Locations must resolve inside the captured snapshot and
 * every source reference must be an already-registered source artifact for that snapshot.
 */
export const decode = Effect.fn("StaticFindingAdapter.decode")(function* (
  raw: unknown,
  snapshotId: C.SnapshotId,
) {
  const store = yield* Store.ReviewStore;
  const id = yield* decodeSnapshotId(snapshotId).pipe(
    Effect.mapError(() => invalid("The snapshot identifier is invalid.")),
  );
  const report = yield* decodeReport(raw).pipe(
    Effect.mapError(() => invalid("The static finding report has an unknown or invalid field.")),
  );
  const snapshot = yield* store.getSnapshot(id);
  if (!snapshot)
    return yield* invalid("The static finding report does not target a captured snapshot.");
  const expectedRevision = snapshot.headCommit ?? snapshot.id;
  if (report.revision !== expectedRevision)
    return yield* revisionDenied("The static finding report targets an unknown revision.");

  const seen = new Set<string>();
  const candidates: C.Candidate[] = [];
  for (const finding of report.findings) {
    if (!isSafePath(finding.path))
      return yield* locationDenied("The static finding location is outside the snapshot.");
    const file = snapshot.files.find((entry) => entry.path === finding.path);
    if (!file || file.kind !== "file")
      return yield* locationDenied("The static finding location does not map to the snapshot.");
    for (const sourceArtifactId of finding.sourceArtifactIds ?? []) {
      const artifact = yield* store.getArtifact(sourceArtifactId);
      if (
        !artifact ||
        artifact.kind !== "source" ||
        artifact.snapshotId !== snapshot.id ||
        artifact.reviewId !== null
      )
        return yield* invalid(
          "A static finding source reference does not belong to this snapshot.",
        );
    }
    const candidateShape = {
      type: finding.type,
      claim: finding.claim,
      conditions: finding.conditions ?? "",
      expected: finding.expected ?? "",
      path: finding.path,
      line: finding.line,
      requirementIds: finding.requirementIds ?? [],
      sourceArtifactIds: finding.sourceArtifactIds ?? [],
    };
    const candidate = yield* decodeCandidate({
      id:
        finding.id === undefined
          ? `static-${Result.digest(Result.canonicalJson(candidateShape))}`
          : yield* decodeFindingId(finding.id).pipe(
              Effect.mapError(() => invalid("The static finding identifier is invalid.")),
            ),
      ...candidateShape,
    }).pipe(Effect.mapError(() => invalid("The static finding does not form a valid candidate.")));
    if (seen.has(candidate.id))
      return yield* invalid("The static finding report contains duplicate identifiers.");
    seen.add(candidate.id);
    candidates.push(candidate);
  }
  return candidates;
});
