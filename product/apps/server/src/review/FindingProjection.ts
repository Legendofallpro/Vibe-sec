import * as NodeCrypto from "node:crypto";
import { Context, Effect, Layer, Option, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as C from "@t3tools/contracts";
import * as Store from "./ReviewStore.ts";
import * as Protection from "./specialist/ProtectionInvestigator.ts";
import * as Reproducing from "./ReproducingEvidence.ts";
import * as Result from "./worker/VitestResult.ts";

const Identity = Schema.Struct({
  path: Schema.String,
  semanticLocation: Schema.NullOr(Schema.String),
  conditions: Schema.String,
  expected: Schema.String,
  requirementIds: Schema.Array(Schema.String),
});
const Entry = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("revision"), revision: C.FindingRevision }),
  Schema.Struct({ kind: Schema.Literal("dismissal"), dismissed: Schema.Boolean }),
]);
const denied = () =>
  new C.ReviewError({
    code: "FINDING_CONTEXT_INVALID",
    message: "Finding inputs or supporting records are unavailable or incompatible.",
    field: null,
    retry: "none",
  });
const parseIdentity = Schema.decodeUnknownEffect(Schema.fromJsonString(Identity));
const parseEntry = Schema.decodeUnknownEffect(Schema.fromJsonString(Entry));
const findingId = Schema.decodeUnknownSync(C.FindingId);
const decodeProtectionAssessment = Schema.decodeUnknownEffect(C.ProtectionAssessment);
const same = (a: unknown, b: unknown) => Result.canonicalJson(a) === Result.canonicalJson(b);
/** Full investigation-group comparison deliberately includes callers and setup files, not only citations. */
const relevantInputs = (snapshot: C.SourceSnapshot) => ({
  repositoryId: snapshot.repositoryId,
  baseCommit: snapshot.baseCommit,
  requirementsDigest: snapshot.requirementsDigest,
  configDigest: snapshot.configDigest,
  files: [...snapshot.files].sort((a, b) => a.path.localeCompare(b.path)),
});
/** M3.3 applicability comparison, shared with cross-run coverage reuse instead of re-derived. */
export const assessSnapshotApplicability = (
  original: C.SourceSnapshot,
  target: C.SourceSnapshot,
): C.FindingApplicability => {
  if (
    !original.requirementsDigest ||
    !original.configDigest ||
    !target.requirementsDigest ||
    !target.configDigest
  )
    return "unknown";
  return same(relevantInputs(original), relevantInputs(target)) ? "current" : "historical";
};
export class FindingProjection extends Context.Service<
  FindingProjection,
  {
    readonly apply: (
      reviewId: C.ReviewId,
      snapshotId: C.SnapshotId,
      observations: ReadonlyArray<C.ObservationId>,
    ) => Effect.Effect<ReadonlyArray<C.FindingView>, C.ReviewError>;
    readonly list: (
      repositoryId: string,
    ) => Effect.Effect<ReadonlyArray<C.FindingView>, C.ReviewError>;
    readonly assessApplicability: (
      findingId: C.FindingId,
      snapshotId: C.SnapshotId,
    ) => Effect.Effect<C.FindingApplicability, C.ReviewError>;
    readonly correct: (
      findingId: C.FindingId,
      reason: string,
      observationIds: ReadonlyArray<C.ObservationId>,
    ) => Effect.Effect<C.FindingView, C.ReviewError>;
    readonly setDismissed: (
      findingId: C.FindingId,
      dismissed: boolean,
    ) => Effect.Effect<C.FindingView, C.ReviewError>;
  }
>()("t3/review/FindingProjection") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* Store.ReviewStore;
  const transaction = <A, E>(effect: Effect.Effect<A, E>) =>
    sql.withTransaction(effect).pipe(Effect.mapError(denied));
  const history = Effect.fnUntraced(function* (id: C.FindingId) {
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_finding_history WHERE finding_id = ${id} ORDER BY seq`;
    return yield* Effect.forEach(rows, (row) => parseEntry(row.body));
  });
  const equivalent = Effect.fnUntraced(function* (
    originalId: C.SnapshotId,
    targetId: C.SnapshotId,
  ): Effect.fn.Return<C.FindingApplicability, C.ReviewError> {
    const original = yield* store.getSnapshot(originalId);
    const target = yield* store.getSnapshot(targetId);
    if (!original || !target) return "unknown";
    return assessSnapshotApplicability(original, target);
  });
  const view = Effect.fnUntraced(function* (id: C.FindingId, targetId?: C.SnapshotId) {
    const rows = yield* sql<{
      repository_id: string;
      body: string;
    }>`SELECT repository_id, body FROM review_finding_identities WHERE id = ${id}`;
    if (!rows[0]) return yield* denied();
    const identity = yield* parseIdentity(rows[0].body);
    const entries = yield* history(id);
    const revisions = entries.flatMap((entry) =>
      entry.kind === "revision" ? [entry.revision] : [],
    );
    const latest = revisions.at(-1);
    if (!latest) return yield* denied();
    const target = targetId ?? latest.snapshotId;
    // A delayed historical completion cannot hide an already applicable decision.
    let applicable: C.FindingRevision | undefined;
    let applicability: C.FindingApplicability = "historical";
    for (const revision of revisions) {
      const state = yield* equivalent(revision.snapshotId, target);
      if (state === "current") {
        applicable = revision;
        applicability = "current";
      } else if (state === "unknown" && !applicable) applicability = "unknown";
    }
    const currentObservationIds: C.ObservationId[] = [];
    if (applicable) {
      const observations = yield* store.listObservations(applicable.reviewId);
      for (const observation of observations) {
        if (
          applicable.observationIds.includes(observation.id) &&
          (yield* equivalent(observation.request.snapshotId, target)) === "current"
        )
          currentObservationIds.push(observation.id);
      }
    }
    const relatedFindingIds: C.FindingId[] = [];
    const others = yield* sql<{
      id: string;
      body: string;
    }>`SELECT id, body FROM review_finding_identities WHERE repository_id = ${rows[0].repository_id} AND id <> ${id} ORDER BY id`;
    for (const other of others) {
      const candidate = yield* parseIdentity(other.body);
      // A shared semantic anchor links findings without requiring requirement overlap.
      // The query already scopes candidates to this repository.
      const sharesAnchor =
        identity.semanticLocation !== null &&
        candidate.semanticLocation === identity.semanticLocation;
      const sharesPathAndRequirement =
        candidate.path === identity.path &&
        (candidate.requirementIds.some((requirement) =>
          identity.requirementIds.includes(requirement),
        ) ||
          same(candidate.requirementIds, identity.requirementIds));
      if (sharesAnchor || sharesPathAndRequirement) relatedFindingIds.push(findingId(other.id));
    }
    // Protection evidence is recorded per review and finding; a historical revision keeps its own
    // assessment and never inherits the current run's specialist result.
    let protection: C.ProtectionAssessment | undefined;
    if (applicable) {
      const artifact = yield* store.getArtifact(
        Protection.assessmentArtifactId(applicable.reviewId, applicable.decision.findingId),
      );
      if (
        artifact?.kind === "protection-assessment" &&
        artifact.reviewId === applicable.reviewId &&
        artifact.snapshotId === applicable.snapshotId
      ) {
        const decoded = yield* decodeProtectionAssessment(artifact.content).pipe(Effect.option);
        if (Option.isSome(decoded)) protection = decoded.value;
      }
    }
    // Only a reproduced decision carries a hand-off block, and only from observations it cites.
    let reproducingTest: C.ReproducingTest | undefined;
    if (applicable && Reproducing.isReproducedState(applicable.decision.evidenceState)) {
      const job = yield* store.get(applicable.reviewId);
      const built = job
        ? yield* Reproducing.fromDecision(store, job, applicable.decision)
        : ({
            testPath: null,
            testSource: null,
            runtime: null,
            onChange: null,
            onBase: null,
            missing: ["The recorded review for this reproducing test is unavailable."],
          } satisfies C.ReproducingTest);
      if (built) reproducingTest = built;
    }
    return {
      id,
      relatedFindingIds,
      revisions,
      dismissed: entries.findLast((entry) => entry.kind === "dismissal")?.dismissed ?? false,
      applicability,
      currentObservationIds,
      currentDecision: applicable?.decision ?? null,
      ...(protection ? { protection } : {}),
      ...(reproducingTest ? { reproducingTest } : {}),
    } satisfies C.FindingView;
  });
  const append = (id: C.FindingId, key: string, entry: typeof Entry.Type) =>
    sql`INSERT INTO review_finding_history (finding_id, entry_key, body) VALUES (${id}, ${key}, ${Result.canonicalJson(entry)})`;
  const list = Effect.fn("FindingProjection.list")(function* (repositoryId: string) {
    const rows = yield* sql<{
      id: string;
    }>`SELECT id FROM review_finding_identities WHERE repository_id = ${repositoryId} ORDER BY id`;
    return yield* Effect.forEach(rows, (row) => view(findingId(row.id)));
  }, Effect.mapError(denied));
  const apply = Effect.fn("FindingProjection.apply")(function* (
    reviewId: C.ReviewId,
    snapshotId: C.SnapshotId,
    observationIds: ReadonlyArray<C.ObservationId>,
  ) {
    const job = yield* store.get(reviewId);
    const target = yield* store.getSnapshot(snapshotId);
    if (
      !job ||
      !target ||
      target.repositoryId !== job.input.repositoryId ||
      !(yield* store.getSnapshot(job.snapshotId))
    )
      return yield* denied();
    const observations = yield* store.listObservations(reviewId);
    if (
      new Set(observationIds).size !== observationIds.length ||
      observationIds.some((id) => !observations.some((observation) => observation.id === id))
    )
      return yield* denied();
    const candidates = yield* store.listCandidates(reviewId);
    const decisions = yield* store.listDecisions(reviewId);
    const ids = new Set<C.FindingId>();
    for (const decision of decisions) {
      const candidate = candidates.find((candidate) => candidate.id === decision.findingId);
      if (!candidate || decision.observationIds.some((id) => !observationIds.includes(id)))
        return yield* denied();
      const key = Result.canonicalJson([reviewId, candidate.id]);
      const previous = yield* sql<{
        finding_id: string;
      }>`SELECT finding_id FROM review_finding_history WHERE entry_key = ${key}`;
      if (previous[0]) {
        ids.add(findingId(previous[0].finding_id));
        continue;
      }
      const identity: typeof Identity.Type = {
        path: candidate.path,
        semanticLocation: candidate.semanticLocation ?? null,
        conditions: candidate.conditions,
        expected: candidate.expected,
        requirementIds: [...new Set(candidate.requirementIds)].sort(),
      };
      // Without a recorded semantic anchor, preserve the backend candidate as a separate uncertain match.
      const identityKey = Result.canonicalJson(
        identity.semanticLocation ? identity : { candidateId: candidate.id },
      );
      const existing = yield* sql<{
        id: string;
      }>`SELECT id FROM review_finding_identities WHERE repository_id = ${target.repositoryId} AND identity_key = ${identityKey}`;
      const id = existing[0]
        ? findingId(existing[0].id)
        : findingId(`finding-${NodeCrypto.randomUUID()}`);
      if (!existing[0])
        yield* sql`INSERT INTO review_finding_identities (id, repository_id, identity_key, body) VALUES (${id}, ${target.repositoryId}, ${identityKey}, ${Result.canonicalJson(identity)})`;
      yield* append(id, key, {
        kind: "revision",
        revision: {
          reviewId,
          snapshotId: job.snapshotId,
          decision,
          observationIds: [...decision.observationIds],
          reason: null,
        },
      });
      ids.add(id);
    }
    return yield* Effect.forEach([...ids], (id) => view(id, snapshotId));
  }, transaction);
  const assessApplicability = Effect.fn("FindingProjection.assessApplicability")(function* (
    id: C.FindingId,
    snapshotId: C.SnapshotId,
  ) {
    return (yield* view(id, snapshotId)).applicability;
  }, Effect.mapError(denied));
  const correct = Effect.fn("FindingProjection.correct")(function* (
    id: C.FindingId,
    reason: string,
    observationIds: ReadonlyArray<C.ObservationId>,
  ) {
    if (!reason.trim() || new Set(observationIds).size !== observationIds.length)
      return yield* denied();
    const before = yield* view(id);
    // Corrections select a recorded decision, never invent a verdict from model text or dismissal.
    const revision = before.revisions.findLast((entry) =>
      same([...entry.observationIds].sort(), [...observationIds].sort()),
    );
    if (!revision) return yield* denied();
    yield* append(id, `correction-${NodeCrypto.randomUUID()}`, {
      kind: "revision",
      revision: { ...revision, reason: reason.trim() },
    });
    return yield* view(id);
  }, transaction);
  const setDismissed = Effect.fn("FindingProjection.setDismissed")(function* (
    id: C.FindingId,
    dismissed: boolean,
  ) {
    const before = yield* view(id);
    if (before.dismissed !== dismissed)
      yield* append(id, `dismissal-${NodeCrypto.randomUUID()}`, { kind: "dismissal", dismissed });
    return yield* view(id);
  }, transaction);
  return FindingProjection.of({ apply, list, assessApplicability, correct, setDismissed });
});
export const layer = Layer.effect(FindingProjection, make);
