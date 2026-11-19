import * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Store from "./ReviewStore.ts";
import * as Source from "./SourceAccess.ts";
import * as Evidence from "./ManagedEvidence.ts";
import * as Narrowed from "./NarrowedClaim.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Result from "./worker/VitestResult.ts";

const text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65536));
export const RegisteredRequirementDocument = Schema.Struct({
  version: Schema.Literal(1),
  id: text,
  scopePaths: Schema.Array(text).check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  expectation: text,
});
export type RegisteredRequirementDocument = typeof RegisteredRequirementDocument.Type;
export const DocumentBinding = Schema.Struct({
  snapshotId: C.SnapshotId,
  sourceArtifactId: C.ArtifactId,
  path: text,
  fileDigest: text,
  revision: text,
  scopePaths: Schema.Array(text),
});
export type DocumentBinding = typeof DocumentBinding.Type;
export const RequirementApplicability = Schema.Union([
  Schema.Struct({ state: Schema.Literal("submitted"), reason: text }),
  Schema.Struct({
    state: Schema.Literals(["unknown", "conflict"]),
    reason: text,
    sourceArtifactIds: Schema.Array(C.ArtifactId),
  }),
  Schema.Struct({
    state: Schema.Literal("continuing"),
    reason: text,
    base: DocumentBinding,
    submitted: DocumentBinding,
  }),
  Schema.Struct({
    state: Schema.Literal("current"),
    reason: text,
    submitted: DocumentBinding,
    base: Schema.Struct({ state: Schema.Literals(["absent", "changed", "unknown"]), reason: text }),
    baseInapplicability: Schema.NullOr(text),
  }),
]);
export type RequirementApplicability = typeof RequirementApplicability.Type;
export class EvidenceReview extends Context.Service<
  EvidenceReview,
  { readonly reviewId: C.ReviewId }
>()("t3/review/EvidenceReview") {}
export class RegisteredRequirementSources extends Context.Service<
  RegisteredRequirementSources,
  {
    readonly resolve: (
      repositoryId: string,
      sourceId: string,
    ) => Effect.Effect<
      { readonly path: string; readonly registrationVersion: number } | null,
      C.ReviewError
    >;
  }
>()("t3/review/RegisteredRequirementSources") {}
export class RequirementVerification extends Context.Service<
  RequirementVerification,
  {
    readonly verify: (
      job: C.ReviewJob,
      ref: C.RequirementRef,
    ) => Effect.Effect<RequirementApplicability, C.ReviewError>;
  }
>()("t3/review/RequirementVerification") {}
export class EvidencePolicy extends Context.Service<
  EvidencePolicy,
  {
    readonly decide: (
      candidate: C.Candidate,
      observationIds: ReadonlyArray<C.ObservationId>,
      requirementIds: ReadonlyArray<string>,
    ) => Effect.Effect<C.FindingDecision, C.ReviewError, EvidenceReview>;
  }
>()("t3/review/EvidencePolicy") {}

const denied = () =>
  new C.ReviewError({
    code: "EVIDENCE_DENIED",
    message: "The evidence does not belong to the accepted finding and review.",
    field: null,
    retry: "none",
  });
const same = (left: unknown, right: unknown) =>
  Result.canonicalJson(left) === Result.canonicalJson(right);
const safePath = (value: string) =>
  value.length > 0 &&
  !/[\\\0:]/.test(value) &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const strict = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(denied),
  );

/** Preserve raw byte identity and reject duplicate keys before JSON.parse could discard them. */
export const decodeRegisteredDocument = (bytes: Uint8Array): RegisteredRequirementDocument => {
  if (bytes.byteLength > 65536)
    throw new Error("The registered requirement document exceeds its byte limit.");
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const keys = new Set<string>();
  let depth = 0;
  for (let cursor = 0; cursor < raw.length; cursor++) {
    const character = raw[cursor];
    if (character === "{" || character === "[") depth++;
    else if (character === "}" || character === "]") depth--;
    else if (character === '"') {
      const start = cursor++;
      while (cursor < raw.length) {
        if (raw[cursor] === "\\") cursor += 2;
        else if (raw[cursor] === '"') break;
        else cursor++;
      }
      let following = cursor + 1;
      while (/\s/.test(raw[following] ?? "") && following < raw.length) following++;
      if (depth === 1 && raw[following] === ":") {
        const key = JSON.parse(raw.slice(start, cursor + 1)) as string;
        if (keys.has(key))
          throw new Error("The registered requirement document has duplicate keys.");
        keys.add(key);
      }
    }
  }
  const document = Schema.decodeUnknownSync(RegisteredRequirementDocument, {
    onExcessProperty: "error",
  })(JSON.parse(raw));
  if (
    document.id.trim() !== document.id ||
    document.expectation.trim() !== document.expectation ||
    !document.id.trim() ||
    !document.expectation.trim() ||
    new Set(document.scopePaths).size !== document.scopePaths.length ||
    document.scopePaths.some((path) => !safePath(path))
  )
    throw new Error("The registered requirement document has invalid identity or scope.");
  return document;
};
const readDocument = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  snapshotId: C.SnapshotId,
  path: string,
) {
  const snapshot = yield* store.getSnapshot(snapshotId);
  if (
    !snapshot ||
    snapshot.repositoryId !== job.input.repositoryId ||
    ![job.snapshotId, job.baseSnapshotId].includes(snapshotId)
  )
    return yield* denied();
  const file = snapshot.files.find((entry) => entry.path === path);
  if (!file) return null;
  const source = yield* Source.SourceAccess;
  const artifact = yield* source.read(snapshotId, path);
  yield* Evidence.verifySourceArtifact(store, job, artifact.id);
  const content = yield* strict(
    Schema.Struct({ path: Schema.String, text: Schema.String }),
    artifact.content,
  );
  if (
    content.path !== path ||
    artifact.snapshotId !== snapshotId ||
    file.kind !== "file" ||
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.from(content.text)) !==
      content.text
  )
    return yield* denied();
  const document = yield* Effect.try({
    try: () => decodeRegisteredDocument(Buffer.from(content.text)),
    catch: denied,
  });
  const binding: DocumentBinding = {
    snapshotId,
    sourceArtifactId: artifact.id,
    path,
    fileDigest: file.digest,
    revision: snapshot.headCommit ?? snapshot.id,
    scopePaths: document.scopePaths,
  };
  return { document, binding, raw: content.text };
});
const validateDocumentBinding = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  ref: C.RequirementRef,
  raw: DocumentBinding,
  submitted: boolean,
) {
  const binding = yield* strict(DocumentBinding, raw);
  const snapshot = yield* store.getSnapshot(binding.snapshotId);
  if (
    !snapshot ||
    snapshot.repositoryId !== job.input.repositoryId ||
    binding.snapshotId !== (submitted ? job.snapshotId : job.baseSnapshotId) ||
    binding.revision !== (snapshot.headCommit ?? snapshot.id)
  )
    return yield* denied();
  const artifact = yield* Evidence.verifySourceArtifact(store, job, binding.sourceArtifactId);
  const content = yield* strict(
    Schema.Struct({ path: Schema.String, text: Schema.String }),
    artifact.content,
  );
  const document = yield* Effect.try({
    try: () => decodeRegisteredDocument(Buffer.from(content.text)),
    catch: denied,
  });
  const file = snapshot.files.find((file) => file.path === binding.path);
  if (
    artifact.snapshotId !== binding.snapshotId ||
    content.path !== binding.path ||
    !file ||
    file.kind !== "file" ||
    file.digest !== binding.fileDigest ||
    document.id !== ref.id ||
    !same(document.scopePaths, binding.scopePaths) ||
    (submitted &&
      (content.text !== ref.text ||
        Result.digest(content.text) !== ref.digest ||
        job.input.input.kind !== "committed" ||
        binding.revision !== ref.revision))
  )
    return yield* denied();
  return { document, raw: content.text };
});
const frozenBinding = Schema.Struct({
  version: Schema.Literal(1),
  requirementId: Schema.String,
  sourceId: Schema.String,
  path: Schema.NullOr(Schema.String),
  registrationVersion: Schema.NullOr(Schema.Int),
  applicability: RequirementApplicability,
  handler: Schema.Literal("information"),
  intentId: Schema.String,
});
const bindingForNewJob = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  ref: C.RequirementRef,
) {
  const sources = yield* RegisteredRequirementSources;
  const registration = yield* sources.resolve(job.input.repositoryId, ref.source);
  if (!registration)
    return {
      path: null,
      registrationVersion: null,
      applicability: {
        state: "submitted",
        reason: "Submitted expectation has no verified historical publication.",
      } as RequirementApplicability,
    };
  if (
    !safePath(registration.path) ||
    !Number.isSafeInteger(registration.registrationVersion) ||
    registration.registrationVersion < 1
  )
    return {
      path: null,
      registrationVersion: null,
      applicability: {
        state: "unknown",
        reason: "The registered requirement mapping is invalid.",
        sourceArtifactIds: [],
      } as RequirementApplicability,
    };
  const current = yield* readDocument(store, job, job.snapshotId, registration.path);
  let applicability: RequirementApplicability;
  if (
    !current ||
    current.document.id !== ref.id ||
    current.raw !== ref.text ||
    Result.digest(current.raw) !== ref.digest
  )
    applicability = {
      state: "unknown",
      reason: "The submitted requirement does not match the complete registered document.",
      sourceArtifactIds: current ? [current.binding.sourceArtifactId] : [],
    };
  else if (job.input.input.kind === "saved")
    applicability = {
      state: "submitted",
      reason: "Saved registered-document history is unavailable in this profile.",
    };
  else if (current.binding.revision !== ref.revision)
    applicability = {
      state: "unknown",
      reason: "The requirement revision is not the captured submitted commit.",
      sourceArtifactIds: [current.binding.sourceArtifactId],
    };
  else {
    const baseRead = yield* readDocument(store, job, job.baseSnapshotId, registration.path).pipe(
      Effect.result,
    );
    const base = baseRead._tag === "Success" ? baseRead.success : null;
    applicability =
      baseRead._tag === "Failure"
        ? {
            state: "current",
            reason:
              "The scoped obligation is verified at the submitted commit; base publication is unknown.",
            submitted: current.binding,
            base: {
              state: "unknown",
              reason: `Base publication could not be verified (${baseRead.failure.code}).`,
            },
            baseInapplicability: null,
          }
        : base && base.raw === current.raw && same(base.document, current.document)
          ? {
              state: "continuing",
              reason: "The same scoped obligation is published at both captured commits.",
              base: base.binding,
              submitted: current.binding,
            }
          : {
              state: "current",
              reason:
                "The scoped obligation is verified at the submitted commit; historical continuity is unavailable.",
              submitted: current.binding,
              base: {
                state: base ? "changed" : "absent",
                reason: base
                  ? "The base document changed its publication."
                  : "The base snapshot has no registered document.",
              },
              baseInapplicability: null,
            };
  }
  return {
    path: registration.path,
    registrationVersion: registration.registrationVersion,
    applicability,
  };
});
/** Called only for the acceptance winner, before dispatch. Receipt/recovery reads never resolve current settings. */
export const freezeRequirements = Effect.fn("EvidencePolicy.freezeRequirements")(function* (
  job: C.ReviewJob,
) {
  const store = yield* Store.ReviewStore;
  for (const ref of job.input.requirements) {
    if (
      (yield* store.events(job.id)).some(
        (event) => event.type === "requirement.bound" && event.payload.requirementId === ref.id,
      )
    )
      continue;
    const binding = yield* bindingForNewJob(store, job, ref).pipe(
      Effect.catch((failure) =>
        Effect.succeed({
          path: null,
          registrationVersion: null,
          applicability: {
            state: "unknown" as const,
            reason: `Registered publication could not be verified (${failure.code}).`,
            sourceArtifactIds: [],
          },
        }),
      ),
    );
    yield* store.appendNext(job.id, {
      type: "requirement.bound",
      handler: "information",
      intentId: `requirement:${ref.id}`,
      at: new Date().toISOString(),
      payload: Schema.decodeUnknownSync(C.JsonObject)({
        version: 1,
        requirementId: ref.id,
        sourceId: ref.source,
        ...binding,
      }),
    });
  }
});
const makeVerification = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const verify = Effect.fn("RequirementVerification.verify")(function* (
    job: C.ReviewJob,
    ref: C.RequirementRef,
  ) {
    if (!job.input.requirements.some((saved) => same(saved, ref))) return yield* denied();
    const event = (yield* store.events(job.id)).find(
      (event) => event.type === "requirement.bound" && event.payload.requirementId === ref.id,
    );
    if (!event)
      return {
        state: "unknown" as const,
        reason: "No frozen registered publication is available.",
        sourceArtifactIds: [],
      };
    const binding = yield* strict(frozenBinding, event.payload);
    if (
      binding.sourceId !== ref.source ||
      (binding.path !== null && (!safePath(binding.path) || (binding.registrationVersion ?? 0) < 1))
    )
      return yield* denied();
    const applicability = binding.applicability;
    if (applicability.state === "continuing" || applicability.state === "current") {
      if (binding.path !== applicability.submitted.path) return yield* denied();
      const current = yield* validateDocumentBinding(
        store,
        job,
        ref,
        applicability.submitted,
        true,
      );
      if (applicability.state === "continuing") {
        const base = yield* validateDocumentBinding(store, job, ref, applicability.base, false);
        if (
          binding.path !== applicability.base.path ||
          !same(base.document, current.document) ||
          base.raw !== current.raw
        )
          return yield* denied();
      }
    }
    return applicability;
  });
  return RequirementVerification.of({ verify });
});
export const requirementVerificationLayer = Layer.effect(RequirementVerification, makeVerification);

interface CompletedRole {
  readonly task: C.RoleTask;
  readonly artifact: C.RoleArtifact;
}
const completedRoles = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  candidate: C.Candidate,
) {
  const roles: CompletedRole[] = [];
  const tasks = yield* store.listTasks(job.id);
  for (const event of yield* store.events(job.id)) {
    if (event.type !== "task.completed" || event.payload.handler !== "information") continue;
    const task = tasks.find((entry) => entry.id === event.payload.taskId);
    if (!task) return yield* denied();
    const focus = yield* Tools.readTaskFocus(store, task);
    if (!focus?.findingIds.includes(candidate.id)) continue;
    const artifactId = yield* strict(C.ArtifactId, event.payload.artifactId);
    const saved = yield* store.getArtifact(artifactId);
    if (
      !saved ||
      saved.kind !== "role-artifact" ||
      saved.reviewId !== job.id ||
      saved.snapshotId !== task.snapshotId ||
      saved.digest !== Result.digest(Result.canonicalJson(saved.content))
    )
      return yield* denied();
    const artifact = yield* Tools.validateFocusedArtifact(store, task, saved.content).pipe(
      Effect.mapError(denied),
    );
    if ("findingId" in artifact && artifact.findingId !== candidate.id) continue;
    roles.push({ task, artifact });
  }
  return roles;
});
/** Pair only controlled witness/dependency/runtime facts; snapshot and artifact identities naturally differ. */
const pairLimit = (
  base: Evidence.VerifiedObservation,
  current: Evidence.VerifiedObservation,
  snapshots: ReadonlyArray<C.SourceSnapshot>,
): string | null => {
  const witness = (result: Result.ExecutionResultArtifact) => ({
    source: { path: result.source.path, contentDigest: result.source.contentDigest },
    variant: result.variant
      ? { path: result.variant.path, contentDigest: result.variant.contentDigest }
      : null,
    requirementIds: [...result.request.assertionRequirementIds].sort(),
    environment: result.environment,
    preparationPlan: result.preparationPlan,
  });
  if (!same(witness(base.result), witness(current.result)))
    return "The paired checks have different witnesses, requirements, preparation plans or actual runtime tools.";
  const controlled = (snapshot: C.SourceSnapshot) => ({
    configDigest: snapshot.configDigest,
    files: snapshot.files.filter((file) =>
      ["package.json", "package-lock.json", "pnpm-lock.yaml", ".npmrc", ".pnpmfile.cjs"].includes(
        file.path,
      ),
    ),
  });
  if (!same(controlled(snapshots[0]!), controlled(snapshots[1]!)))
    return "The paired snapshots have different dependency locks or controlled setup configuration.";
  return null;
};
/** Passing named controls may share a suite with the failed claim; suite exit status is not their case status. */
const currentControlLimit = (
  controls: ReadonlyArray<{
    readonly check: C.SemanticControl;
    readonly evidence: Evidence.VerifiedObservation;
  }>,
  claim: Evidence.VerifiedObservation,
  snapshot: C.SourceSnapshot,
): string | null => {
  if (controls.length !== 2)
    return "Current-only reproduction requires bound positive and negative control cases.";
  for (const { check, evidence } of controls) {
    const status = evidence.result.tests.tests.find(
      (item) => item.file === check.file && item.name === check.name,
    )?.status;
    if (
      evidence.result.snapshotId !== snapshot.id ||
      evidence.result.evidence !== "executed" ||
      status !== "passed"
    )
      return "Required control cases did not complete with passing case results.";
    const compatibility = pairLimit(claim, evidence, [snapshot, snapshot]);
    if (compatibility) return `Control compatibility is unavailable: ${compatibility}`;
  }
  return null;
};
const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const verification = yield* RequirementVerification;
  const decide = Effect.fn("EvidencePolicy.decide")(function* (
    raw: C.Candidate,
    observationIds: ReadonlyArray<C.ObservationId>,
    requirementIds: ReadonlyArray<string>,
  ) {
    const { reviewId } = yield* EvidenceReview;
    const job = yield* store.get(reviewId);
    const candidate = yield* strict(C.Candidate, raw);
    if (
      !job ||
      !(yield* store.listCandidates(reviewId)).some((saved) => same(saved, candidate)) ||
      new Set(requirementIds).size !== requirementIds.length ||
      !same([...requirementIds].sort(), [...candidate.requirementIds].sort()) ||
      requirementIds.some(
        (id) =>
          !candidate.requirementIds.includes(id) ||
          !job.input.requirements.some((ref) => ref.id === id),
      )
    )
      return yield* denied();
    const limitations: string[] = [];
    for (const id of candidate.sourceArtifactIds)
      yield* Evidence.verifySourceArtifact(store, job, id);
    const roles = yield* completedRoles(store, job, candidate);
    const investigations = roles.flatMap(({ artifact }) =>
      artifact.role === "investigation" && !("candidateIds" in artifact) ? [artifact] : [],
    );
    const challenges = roles.flatMap(({ artifact }) =>
      artifact.role === "challenge" ? [artifact] : [],
    );
    const impact = investigations.flatMap((artifact) =>
      artifact.impactAssessment?.impact.trim() && artifact.sourceArtifactIds.length > 0
        ? [artifact.impactAssessment]
        : [],
    );
    const severity: C.FindingDecision["severity"] =
      impact.length === 1 ? impact[0]!.severity : "unknown";
    if (severity === "unknown") limitations.push("Potential impact assessment is unavailable.");
    const relevant: Evidence.VerifiedObservation[] = [];
    for (const observation of yield* store.listObservations(job.id)) {
      const producer = (yield* store.listTasks(job.id)).find(
        (task) => task.id === observation.request.taskId,
      );
      if (!producer) return yield* denied();
      const focus = yield* Tools.readTaskFocus(store, producer);
      if (focus?.findingIds.includes(candidate.id))
        relevant.push(yield* Evidence.verifyObservation(store, job, observation));
    }
    if (
      new Set(observationIds).size !== observationIds.length ||
      observationIds.some((id) => !relevant.some((item) => item.observation.id === id))
    )
      return yield* denied();
    for (const item of relevant) {
      limitations.push(...item.result.limits);
      if (item.result.evidence !== "executed")
        limitations.push("An attempted check lacks complete protected execution evidence.");
    }
    const pendingChecks = (yield* store.events(job.id)).filter(
      (event) =>
        event.type === "check.requested" &&
        Array.isArray(event.payload.findingIds) &&
        event.payload.findingIds.includes(candidate.id) &&
        !relevant.some((item) => item.result.request.checkId === event.payload.checkId),
    );
    if (pendingChecks.length) limitations.push("A requested check has no completed observation.");
    const applicability: RequirementApplicability[] = [];
    for (const id of requirementIds) {
      const ref = job.input.requirements.find((ref) => ref.id === id)!;
      const publication = yield* strict(
        RequirementApplicability,
        yield* verification.verify(job, ref),
      );
      if (publication.state === "continuing" || publication.state === "current") {
        const current = yield* validateDocumentBinding(
          store,
          job,
          ref,
          publication.submitted,
          true,
        );
        if (!current.document.scopePaths.includes(candidate.path))
          limitations.push(
            "The registered obligation does not apply to this exact candidate path.",
          );
        else if (publication.state === "continuing") {
          const base = yield* validateDocumentBinding(store, job, ref, publication.base, false);
          if (!same(base.document, current.document) || base.raw !== current.raw)
            return yield* denied();
          applicability.push(publication);
        } else applicability.push(publication);
      } else {
        applicability.push(publication);
        limitations.push(publication.reason);
      }
    }
    const assessments = challenges.flatMap((challenge) =>
      challenge.semanticAssessment ? [challenge.semanticAssessment] : [],
    );
    const assessment = assessments.length === 1 ? assessments[0]! : null;
    if (assessment)
      limitations.push(
        "Check inputs, setup and meaning are fallible model judgments; an assertion locator is not proof that an assertion ran correctly.",
      );
    const claimObservations = relevant.map((item) => ({
      observationId: item.observation.id,
      sourcePath: item.result.source.path,
      sourceText: item.sourceText,
      tests: item.result.tests.tests.map((test) => ({
        file: test.file,
        name: test.name,
        failureMessages: test.failureMessages,
      })),
    }));
    const validNarrowed = challenges.flatMap((artifact) => {
      const claim = artifact.narrowedClaim ?? null;
      if (!claim) return [];
      const validation = Narrowed.validateNarrowedClaim({
        candidate,
        assessment: artifact.semanticAssessment ?? null,
        objections: artifact.objections,
        narrowedClaim: claim,
        observations: claimObservations,
      });
      if (!validation.valid) {
        limitations.push(`A narrowed claim was rejected: ${validation.reason}`);
        return [];
      }
      return [{ artifact, claim }];
    });
    if (validNarrowed.length > 1)
      limitations.push("More than one challenge supplied a narrowed claim.");
    const narrowedClaim = validNarrowed.length === 1 ? validNarrowed[0]!.claim : null;
    const unresolvedObjections = challenges.some(
      (artifact) =>
        artifact.objections.length > 0 &&
        !validNarrowed.some((entry) => entry.artifact === artifact),
    );
    const materialConflict =
      candidate.type === "requirement_conflict" ||
      investigations.some(
        (artifact) => artifact.conflicts.length > 0 || artifact.assumptions.length > 0,
      ) ||
      unresolvedObjections ||
      validNarrowed.length > 1 ||
      assessment?.interpretation === "unresolved" ||
      applicability.some((item) => item.state === "conflict");
    let state: C.EvidenceState = "Inconclusive";
    if (!investigations.length || !challenges.length)
      limitations.push("Planned investigation or challenge work is missing.");
    else if (materialConflict)
      limitations.push(
        "The obligation, conditions or check interpretation has unresolved material objections.",
      );
    else {
      const executed = relevant.filter((item) => item.result.evidence === "executed");
      const selectedClaims =
        assessment?.checks.map((check) => ({
          check,
          evidence: relevant.find((item) => item.observation.id === check.observationId)!,
        })) ?? [];
      const selectedControls = assessment?.controls
        ? [assessment.controls.positive, assessment.controls.negative].map((check) => ({
            check,
            evidence: relevant.find((item) => item.observation.id === check.observationId)!,
          }))
        : [];
      const selected = [...selectedClaims, ...selectedControls];
      const current = selectedClaims.filter(
        (item) =>
          item.evidence.result.snapshotId === job.snapshotId &&
          item.evidence.result.evidence === "executed",
      );
      const failing = current.filter(
        (item) =>
          item.evidence.result.tests.tests.find(
            (test) => test.file === item.check.file && test.name === item.check.name,
          )?.status === "failed",
      );
      const passing = current.filter(
        (item) =>
          item.evidence.result.tests.tests.find(
            (test) => test.file === item.check.file && test.name === item.check.name,
          )?.status === "passed",
      );
      const unchecked = executed.some(
        (item) => !selected.some((check) => check.evidence.observation.id === item.observation.id),
      );
      const contrary = passing.some((pass) =>
        failing.some(
          (fail) =>
            pass.check.assertion === fail.check.assertion &&
            pass.check.inputs === fail.check.inputs &&
            pass.check.setup === fail.check.setup &&
            pass.evidence.result.source.path === fail.evidence.result.source.path &&
            pass.evidence.result.source.contentDigest === fail.evidence.result.source.contentDigest,
        ),
      );
      // Control references and selected baselines cannot hide contrary repetitions of an actual named claim case.
      const contraryRecordedCase = selectedClaims.some(({ check, evidence }) => {
        const status = evidence.result.tests.tests.find(
          (test) => test.file === check.file && test.name === check.name,
        )?.status;
        if (!["passed", "failed"].includes(status ?? "") || evidence.result.evidence !== "executed")
          return false;
        return relevant.some(({ result }) => {
          if (
            result.snapshotId !== evidence.result.snapshotId ||
            result.evidence !== "executed" ||
            result.source.path !== evidence.result.source.path ||
            result.source.contentDigest !== evidence.result.source.contentDigest
          )
            return false;
          const matches = result.tests.tests.filter(
            (test) => test.file === check.file && test.name === check.name,
          );
          return (
            matches.length > 1 ||
            (matches.length === 1 &&
              ["passed", "failed"].includes(matches[0]!.status) &&
              matches[0]!.status !== status)
          );
        });
      });
      const completeInterpretation =
        assessment &&
        assessment.checks.length > 0 &&
        assessment.sourceArtifactIds.length > 0 &&
        requirementIds.every((id) => assessment.requirementIds.includes(id)) &&
        !unchecked &&
        !pendingChecks.length &&
        relevant.every((item) => item.result.evidence === "executed");
      if (contrary || contraryRecordedCase || (unchecked && failing.length))
        limitations.push("Contrary or uninterpreted checks for this candidate remain unresolved.");
      else if (
        completeInterpretation &&
        assessment.interpretation === "specific_disproof" &&
        passing.length > 0 &&
        failing.length === 0
      )
        state = "Contradicted";
      else if (
        completeInterpretation &&
        assessment.interpretation === "supports_claim" &&
        failing.length > 0
      ) {
        const base = selectedClaims.find(
          (item) =>
            item.evidence.result.snapshotId === job.baseSnapshotId &&
            item.evidence.result.evidence === "executed" &&
            item.check.file === failing[0]!.check.file &&
            item.check.name === failing[0]!.check.name &&
            item.check.assertion === failing[0]!.check.assertion &&
            item.check.inputs === failing[0]!.check.inputs &&
            item.check.setup === failing[0]!.check.setup &&
            item.evidence.result.tests.tests.find(
              (test) => test.file === item.check.file && test.name === item.check.name,
            )?.status === "passed",
        );
        if (
          !base &&
          selectedClaims.some((item) => item.evidence.result.snapshotId === job.baseSnapshotId)
        )
          limitations.push(
            "No passing baseline case corresponds to the failed current case, assertion, inputs and setup.",
          );
        const baseSnapshot = yield* store.getSnapshot(job.baseSnapshotId);
        const currentSnapshot = yield* store.getSnapshot(job.snapshotId);
        if (!baseSnapshot || !currentSnapshot) return yield* denied();
        const continuity =
          applicability.length === requirementIds.length &&
          requirementIds.length > 0 &&
          applicability.every((item) => item.state === "continuing");
        if (candidate.type === "test_protection_loss") {
          state = "Supported by source evidence";
          limitations.push(
            "M1 test-only variants cannot establish observed loss of test protection; a violating production variant is required.",
          );
        } else if (base && continuity) {
          const limit = pairLimit(base.evidence, failing[0]!.evidence, [
            baseSnapshot,
            currentSnapshot,
          ]);
          if (limit) limitations.push(limit);
          else state = "Reproduced regression";
        } else if (
          !base &&
          !baseSnapshot.files.some((file) => file.path === candidate.path) &&
          applicability.length === requirementIds.length &&
          requirementIds.length > 0 &&
          applicability.every(
            (item) =>
              item.state === "continuing" ||
              (item.state === "current" && item.base.state === "absent"),
          )
        ) {
          limitations.push(
            "Base comparison is inapplicable because the candidate path is absent from the captured base snapshot.",
          );
          const controlLimit = currentControlLimit(
            selectedControls,
            failing[0]!.evidence,
            currentSnapshot,
          );
          if (controlLimit) limitations.push(controlLimit);
          else {
            state = "Reproduced requirement violation";
            limitations.push(
              "Positive/negative control inputs, expectations and oracle meaning remain fallible model interpretations of named passing cases; counts or assertion locators alone cannot establish control truth.",
            );
          }
        } else
          limitations.push(
            "A continuing scoped obligation or justified base-inapplicability is unavailable.",
          );
      } else if (
        executed.some((item) => item.result.snapshotId === job.snapshotId) &&
        !executed.some(
          (item) => item.result.snapshotId === job.snapshotId && item.result.tests.failed > 0,
        )
      ) {
        state = "Not reproduced";
        limitations.push(
          "A passing attempted witness does not establish a specific disproof without a bound interpretation.",
        );
      } else if (
        relevant.length === 0 &&
        pendingChecks.length === 0 &&
        candidate.sourceArtifactIds.length > 0 &&
        investigations.some((artifact) =>
          artifact.sourceArtifactIds.some((id) => candidate.sourceArtifactIds.includes(id)),
        )
      )
        state = "Supported by source evidence";
      else
        limitations.push(
          "No complete bound semantic assessment establishes the claimed violation.",
        );
    }
    const publishedClaim =
      narrowedClaim &&
      (state === "Reproduced regression" || state === "Reproduced requirement violation")
        ? narrowedClaim
        : null;
    if (publishedClaim)
      limitations.push(
        "The published claim is narrowed to the cited executed checks; the original recorded claim is retained.",
      );
    return {
      findingId: candidate.id,
      type: candidate.type,
      severity,
      evidenceState: state,
      requirementIds: [...requirementIds],
      observationIds: relevant.map((item) => item.observation.id),
      limitations: [...new Set(limitations)],
      ...(publishedClaim
        ? {
            narrowedClaim: {
              text: publishedClaim.text,
              observationIds: [...publishedClaim.observationIds],
            },
          }
        : {}),
    } satisfies C.FindingDecision;
  });
  return EvidencePolicy.of({ decide });
});
export const layer = Layer.effect(EvidencePolicy, make);
