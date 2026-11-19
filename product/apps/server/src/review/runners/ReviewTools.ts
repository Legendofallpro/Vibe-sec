import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import * as SchemaIssue from "effect/SchemaIssue";
import * as Store from "../ReviewStore.ts";
import * as Input from "../input/ModelInput.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Evidence from "../ManagedEvidence.ts";
import * as Result from "../worker/VitestResult.ts";
import { readTaskFocus } from "../TaskFocus.ts";

const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeRoleArtifact = Schema.decodeUnknownEffect(C.RoleArtifact, {
  onExcessProperty: "error",
});

import {
  ReadProposal,
  ArtifactReadProposal,
  SearchProposal,
  FindingProposal,
  CheckProposal,
  CheckSource,
} from "./ReviewToolDefinitions.ts";
export {
  ReadProposal,
  ArtifactReadProposal,
  SearchProposal,
  FindingProposal,
  CheckSource,
  CheckProposal,
  toolDefinitions,
  toolDefinitionsFor,
  securityProposalDefinition,
  inputSchema,
} from "./ReviewToolDefinitions.ts";

/** Inline and task-granted code have the same inert content boundary. */
const validCheckContent = (content: { readonly path: string; readonly text: string }) =>
  Runner.safePath(content.path) &&
  Buffer.byteLength(content.text, "utf8") <= 65536 &&
  !content.text.includes("\0");

interface LocatedSchemaIssue {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly issue: SchemaIssue.Issue;
}

/** Follow the first reported failure, accumulating only the pointers the schema itself supplied. */
const firstSchemaIssue = (
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<PropertyKey> = [],
): LocatedSchemaIssue => {
  switch (issue._tag) {
    case "Encoding":
      return firstSchemaIssue(issue.issue, path);
    case "Pointer":
      return firstSchemaIssue(issue.issue, [...path, ...issue.path]);
    case "Composite":
    case "AnyOf": {
      const [first] = issue.issues;
      return first === undefined ? { path, issue } : firstSchemaIssue(first, path);
    }
    default:
      return { path, issue };
  }
};

const formatSchemaPath = (path: ReadonlyArray<PropertyKey>): string =>
  path.reduce<string>((text, segment) => {
    if (typeof segment === "number") return `${text}[${segment}]`;
    // Schema property names are identifiers. Drop anything else so a model-supplied key cannot
    // leak through a pointer that the validator did not derive from its own schema.
    if (typeof segment !== "string" || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment)) return text;
    return text.length === 0 ? segment : `${text}.${segment}`;
  }, "");

/** A fixed repair hint built only from schema-derived paths and issue kinds, never model text. */
const describeRoleArtifactIssue = (root: SchemaIssue.Issue): string => {
  const { path, issue } = firstSchemaIssue(root);
  const formatted = formatSchemaPath(path);
  const at = formatted.length === 0 ? "" : ` at ${formatted}`;
  const description = (() => {
    switch (issue._tag) {
      case "MissingKey":
        return formatted.length === 0 ? "a required key is missing" : `missing required key${at}`;
      case "UnexpectedKey": {
        const parent = formatSchemaPath(path.slice(0, -1));
        return parent.length === 0
          ? "an undeclared key at the top level"
          : `an undeclared key under ${parent}`;
      }
      case "InvalidType":
        return formatted.length === 0 ? "wrong type" : `wrong type${at}`;
      case "AnyOf":
        return `a value outside the allowed values or forms at ${formatted.length === 0 ? "role" : formatted} (omit an optional field instead of sending null)`;
      case "Filter":
      case "InvalidValue":
        return formatted.length === 0
          ? "a length or limit violation"
          : `a length or limit violation${at}`;
      case "OneOf":
        return formatted.length === 0
          ? "more than one allowed shape matched"
          : `more than one allowed shape matched${at}`;
      case "Forbidden":
        return formatted.length === 0 ? "a forbidden operation" : `a forbidden operation${at}`;
      default:
        return formatted.length === 0
          ? "an unsupported schema issue"
          : `an unsupported schema issue${at}`;
    }
  })();
  return description.slice(0, 300);
};

export class CheckDispatch extends Context.Service<
  CheckDispatch,
  {
    /** Enqueue once by checkId. The worker owns execution, concurrency and durable deduplication. */
    readonly dispatch: (request: C.CheckRequest) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/CheckDispatch") {}
/** Present only for adapted profiles. It owns ledger and hypothesis writes for one task. */
export class SecurityProposalPort extends Context.Service<
  SecurityProposalPort,
  {
    readonly apply: (
      proposal: C.SecurityProposal,
    ) => Effect.Effect<
      { readonly coverageUnitIds: ReadonlyArray<C.CoverageUnitId> },
      C.ReviewError
    >;
  }
>()("t3/review/ReviewTools/SecurityProposalPort") {}
export class ReviewTools extends Context.Service<ReviewTools, Runner.ReviewToolPorts>()(
  "t3/review/ReviewTools",
) {}
export type { TaskContext } from "../input/ModelInput.ts";
const denied = () =>
  Runner.error("TOOL_DENIED", "The tool proposal is not authorized for this review task.");
export { TaskFocus, bindTaskFocus, readTaskFocus } from "../TaskFocus.ts";
/** Select only a schema hint; final validation independently rechecks backend authority. */
export const scannerTriage = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  task: C.RoleTask,
) {
  if (task.role !== "investigation") return false;
  const focus = yield* readTaskFocus(store, task);
  if (!focus || focus.findingIds.length !== 0) return false;
  yield* store.validateScannerTriage(task, []);
  return true;
});
/** Code text with layout removed: whitespace runs collapse, and none survives next to punctuation. */
const sameCode = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/\s*([()[\]{},.;:=+\-*/<>!?&|])\s*/g, "$1")
    .trim();
/** Apply the same recorded focus and grants to final output, including optional model judgments. */
export const validateFocusedArtifact = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  task: C.RoleTask,
  value: unknown,
) {
  const job = yield* store.get(task.reviewId);
  const savedTask = (yield* store.listTasks(task.reviewId)).find((entry) => entry.id === task.id);
  if (!job || !savedTask || Result.canonicalJson(savedTask) !== Result.canonicalJson(task))
    return yield* Runner.error("INVALID_OUTPUT", "The output task is not registered.");
  const artifact = yield* decodeRoleArtifact(value).pipe(
    Effect.mapError((error) =>
      Runner.error(
        "INVALID_OUTPUT",
        `The role output does not match the required RoleArtifact schema: ${describeRoleArtifactIssue(error.issue)}`,
      ),
    ),
  );
  const focus = yield* readTaskFocus(store, task);
  // Legacy tasks retain their original validation. New engine tasks always persist explicit focus.
  if (!focus) return yield* Runner.validateArtifact(store, task, value);
  if (artifact.role !== task.role)
    return yield* Runner.error("INVALID_OUTPUT", "The role does not match the assigned task.");
  const candidates = yield* store.listCandidates(job.id);
  const observations = yield* store.listObservations(job.id);
  const events = yield* store.events(job.id);
  const granted = (id: C.ArtifactId) =>
    task.contextArtifactIds.includes(id) ||
    events.some(
      (event) =>
        event.type === "task.source-granted" &&
        event.payload.handler === "information" &&
        event.payload.taskId === task.id &&
        event.payload.artifactId === id,
    );
  // Fixed reasons only. A repair attempt needs to know which rule failed, never model text.
  const invalidOutput = (reason: string) => Runner.error("INVALID_OUTPUT", reason);
  const checkKinds = new Set(["check-source", "check-result"]);
  /** Objection evidence may be a verified snapshot source or a check artifact bound to this review. */
  const requireEvidence = Effect.fnUntraced(function* (ids: ReadonlyArray<C.ArtifactId>) {
    for (const id of ids) {
      const artifact = yield* store.getArtifact(id);
      if (!artifact) return yield* invalidOutput("The artifact is unknown to this review.");
      if (checkKinds.has(artifact.kind) && artifact.reviewId !== job.id)
        return yield* invalidOutput("The check artifact belongs to another review.");
      if (!granted(id)) return yield* invalidOutput("The artifact is not granted to this task.");
      if (artifact.kind === "source") {
        yield* Evidence.verifySourceArtifact(store, job, id).pipe(
          Effect.mapError(() => invalidOutput("The snapshot source digest does not match.")),
        );
        continue;
      }
      if (checkKinds.has(artifact.kind)) {
        const observation = observations.find((entry) =>
          artifact.kind === "check-result"
            ? entry.resultArtifactId === id
            : entry.request.sourceArtifactId === id || entry.request.variantArtifactId === id,
        );
        if (!observation)
          return yield* invalidOutput("The check artifact is not bound to registered evidence.");
        yield* Evidence.verifyObservation(store, job, observation, task).pipe(
          Effect.mapError(() =>
            invalidOutput("The check artifact does not match its registered evidence."),
          ),
        );
        continue;
      }
      return yield* invalidOutput("The artifact kind is not allowed for this field.");
    }
  });
  /** Repository-source fields stay strict: check artifacts are not snapshot sources. */
  const requireSources = Effect.fnUntraced(function* (ids: ReadonlyArray<C.ArtifactId>) {
    for (const id of ids) {
      const artifact = yield* store.getArtifact(id);
      if (!artifact) return yield* invalidOutput("The artifact is unknown to this review.");
      if (!granted(id)) return yield* invalidOutput("The artifact is not granted to this task.");
      if (artifact.kind !== "source")
        return yield* invalidOutput("The artifact kind is not allowed for this field.");
      yield* Evidence.verifySourceArtifact(store, job, id).pipe(
        Effect.mapError(() => invalidOutput("The snapshot source digest does not match.")),
      );
    }
  });
  const requireObservations = Effect.fnUntraced(function* (ids: ReadonlyArray<C.ObservationId>) {
    for (const id of ids) {
      const observation = observations.find((entry) => entry.id === id);
      if (!observation)
        return yield* Runner.error("INVALID_OUTPUT", "The observation is not registered.");
      const verified = yield* Evidence.verifyObservation(store, job, observation, task).pipe(
        Effect.mapError(() =>
          Runner.error("INVALID_OUTPUT", "The observation is not granted to this task."),
        ),
      );
      const producerFocus = yield* readTaskFocus(store, verified.producer);
      if (!producerFocus?.findingIds.some((id) => focus.findingIds.includes(id)))
        return yield* Runner.error(
          "INVALID_OUTPUT",
          "The observation belongs to another candidate task.",
        );
    }
  });
  if (artifact.role === "discovery") {
    if (
      artifact.candidates.some(
        (candidate) =>
          !candidates.some(
            (saved) => Result.canonicalJson(saved) === Result.canonicalJson(candidate),
          ),
      )
    )
      return yield* Runner.error(
        "INVALID_OUTPUT",
        "Each discovery candidate must exactly match a candidate registered for this review.",
      );
    const snapshot = yield* store.getSnapshot(job.snapshotId);
    if (
      [...artifact.reviewedPaths, ...artifact.unreviewedPaths].some(
        (path) => !Runner.safePath(path) || !snapshot?.files.some((file) => file.path === path),
      )
    )
      return yield* Runner.error("INVALID_OUTPUT", "A reviewed source path is unknown.");
  } else if (artifact.role === "reporting") {
    if (artifact.findingIds.some((id) => !focus.findingIds.includes(id)))
      return yield* Runner.error("INVALID_OUTPUT", "Reporting references an unrelated candidate.");
    yield* requireObservations(artifact.observationIds);
  } else if (artifact.role === "investigation" && "candidateIds" in artifact) {
    yield* store
      .validateScannerTriage(task, artifact.candidateIds)
      .pipe(
        Effect.mapError(() =>
          Runner.error("INVALID_OUTPUT", "The scanner completion is not authorized."),
        ),
      );
    for (const id of artifact.candidateIds)
      yield* requireSources(candidates.find((candidate) => candidate.id === id)!.sourceArtifactIds);
  } else {
    if (!focus.findingIds.includes(artifact.findingId))
      return yield* Runner.error(
        "INVALID_OUTPUT",
        "The output findingId must equal the focused finding id recorded for this task.",
      );
    if (artifact.role === "investigation") {
      yield* requireSources(artifact.sourceArtifactIds);
      if (
        artifact.requirementIds.some((id) => !job.input.requirements.some((ref) => ref.id === id))
      )
        return yield* Runner.error("INVALID_OUTPUT", "The requirement is unknown.");
      for (const request of artifact.checkRequests) {
        const registration = yield* store.getArtifact(
          decodeArtifactId(`check-request-${request.checkId}`),
        );
        if (
          request.taskId !== task.id ||
          !registration ||
          registration.kind !== "check-request" ||
          registration.reviewId !== job.id ||
          registration.snapshotId !== request.snapshotId ||
          Result.canonicalJson(registration.content) !== Result.canonicalJson(request)
        )
          return yield* Runner.error(
            "INVALID_OUTPUT",
            "The check was not registered by this task.",
          );
      }
    } else {
      for (const objection of artifact.objections) {
        yield* requireEvidence(objection.artifactIds);
        yield* requireObservations(objection.observationIds);
      }
      const assessment = artifact.semanticAssessment;
      if (assessment) {
        const candidate = candidates.find((candidate) => candidate.id === artifact.findingId)!;
        if (
          assessment.claim !== candidate.claim ||
          assessment.conditions !== candidate.conditions ||
          assessment.expected !== candidate.expected ||
          !assessment.explanation.trim() ||
          assessment.requirementIds.some((id) => !candidate.requirementIds.includes(id))
        )
          return yield* Runner.error(
            "INVALID_OUTPUT",
            "The semanticAssessment must restate the focused candidate's claim, conditions, and expected text exactly.",
          );
        yield* requireSources(assessment.sourceArtifactIds);
        const validateNamedCase = Effect.fnUntraced(function* (check: C.SemanticCheck) {
          yield* requireObservations([check.observationId]);
          const observation = observations.find((item) => item.id === check.observationId)!;
          const verified = yield* Evidence.verifyObservation(store, job, observation, task);
          const matches = verified.result.tests.tests.filter(
            (item) => item.file === check.file && item.name === check.name,
          );
          if (matches.length > 1)
            return yield* Runner.error(
              "SEMANTIC_CASE_AMBIGUOUS",
              "The named check case matches multiple reported cases; its interpretation is unavailable.",
            );
          // Each fixed reason names one rule so a repair attempt can correct exactly that mistake.
          const unbound = (reason: string) =>
            Runner.error(
              "INVALID_OUTPUT",
              `The named case or assertion is not unambiguously bound to the witness: ${reason}`,
            );
          if (check.resultArtifactId !== observation.resultArtifactId)
            return yield* unbound("resultArtifactId must be the observation's result artifact.");
          if (matches.length !== 1)
            return yield* unbound(
              "file and name must equal exactly one reported test case of the observation.",
            );
          if (!check.assertion.trim() || !check.inputs.trim() || !check.setup.trim())
            return yield* unbound("assertion, inputs and setup must be non-empty.");
          if (!["investigation", "challenge"].includes(verified.producer.role))
            return yield* unbound(
              "the observation must come from an investigation or challenge check.",
            );
          if (
            assessment.requirementIds.some(
              (id) => !verified.result.request.assertionRequirementIds.includes(id),
            )
          )
            return yield* unbound(
              "every requirementId must be one the check request's assertions were registered for.",
            );
          // Layout may differ (a wrapped expect(...) restated on one line); the characters may not.
          if (!sameCode(verified.sourceText).includes(sameCode(check.assertion)))
            return yield* unbound(
              "assertion must be copied verbatim from the checked test source.",
            );
          return verified;
        });
        for (const check of assessment.checks) yield* validateNamedCase(check);
        if (assessment.controls) {
          const controls = [assessment.controls.positive, assessment.controls.negative];
          const caseIdentity = (check: C.SemanticCheck) =>
            Result.canonicalJson({ file: check.file, name: check.name });
          if (
            new Set(controls.map(caseIdentity)).size !== 2 ||
            controls.some((control) =>
              assessment.checks.some((check) => caseIdentity(check) === caseIdentity(control)),
            )
          )
            return yield* Runner.error(
              "INVALID_OUTPUT",
              "Controls must identify distinct cases separate from the claim case.",
            );
          for (const control of controls) {
            const verified = yield* validateNamedCase(control);
            if (verified.result.snapshotId !== job.snapshotId || !control.expected.trim())
              return yield* Runner.error(
                "INVALID_OUTPUT",
                "A control is not bound to the submitted snapshot and expectation.",
              );
            yield* requireSources(control.expectationSourceArtifactIds);
          }
        }
      }
    }
  }
  return artifact;
});
const make = (proposalPort: Option.Option<SecurityProposalPort["Service"]>) =>
  Effect.gen(function* () {
    const store = yield* Store.ReviewStore;
    const input = yield* Input.ModelInput;
    const checks = yield* CheckDispatch;
    const register = Effect.fnUntraced(function* (
      task: C.RoleTask,
      snapshotId: C.SnapshotId,
      kind: string,
      id: string,
      content: C.JsonObject,
    ) {
      const artifact: Store.StoredArtifact = {
        id: decodeArtifactId(id),
        reviewId: task.reviewId,
        snapshotId,
        kind,
        content,
        digest: NodeCrypto.createHash("sha256").update(JSON.stringify(content)).digest("hex"),
      };
      yield* store.putArtifact(artifact);
      return artifact.id;
    });
    const invoke = Effect.fn("ReviewTools.invoke")(function* (
      name: string,
      args: C.JsonObject,
      task: C.RoleTask,
    ) {
      if (Buffer.byteLength(JSON.stringify(args)) > 256 * 1024) return yield* denied();
      const job = yield* Runner.authorize(store, task);
      const requirementIds = (values: ReadonlyArray<string>) =>
        values.every((id) => job.input.requirements.some((requirement) => requirement.id === id));
      switch (name) {
        case "snapshot.read": {
          const proposal = yield* Runner.decode(ReadProposal, args);
          if (!Runner.safePath(proposal.path)) return yield* denied();
          return yield* input.source(
            task,
            proposal.snapshot === "task" ? task.snapshotId : job.baseSnapshotId,
            proposal.path,
          );
        }
        case "artifact.read": {
          const proposal = yield* Runner.decode(ArtifactReadProposal, args);
          return yield* input.projectArtifact(task, proposal.artifactId);
        }
        case "snapshot.search": {
          const proposal = yield* Runner.decode(SearchProposal, args);
          return yield* input.search(
            task,
            proposal.snapshot === "task" ? task.snapshotId : job.baseSnapshotId,
            proposal.query,
          );
        }
        case "finding.submit": {
          const proposal = yield* Runner.decode(FindingProposal, args);
          yield* input.assertSafeOutput(task, "candidate", Runner.json(proposal));
          if (!Runner.safePath(proposal.path) || !requirementIds(proposal.requirementIds))
            return yield* denied();
          const snapshot = yield* store.getSnapshot(task.snapshotId);
          if (!snapshot?.files.some((file) => file.path === proposal.path)) return yield* denied();
          for (const id of proposal.sourceArtifactIds) {
            const artifact = yield* store.getArtifact(id);
            if (
              !artifact ||
              artifact.kind !== "source" ||
              ![task.snapshotId, job.baseSnapshotId].includes(artifact.snapshotId) ||
              (artifact.reviewId !== null && artifact.reviewId !== task.reviewId)
            )
              return yield* denied();
          }
          const candidate = yield* Runner.decode(C.Candidate, {
            id: NodeCrypto.randomUUID(),
            ...proposal,
          });
          yield* input.retain(
            task,
            Effect.gen(function* () {
              yield* store.putCandidate(task.reviewId, candidate);
              yield* store.appendNext(task.reviewId, {
                type: "candidate.submitted",
                handler: "information",
                at: DateTime.formatIso(yield* DateTime.now),
                payload: {
                  taskId: task.id,
                  snapshotId: task.snapshotId,
                  findingId: candidate.id,
                  candidateDigest: Result.digest(Result.canonicalJson(candidate)),
                },
              });
            }),
          );
          return yield* input.projectResult(task, "candidate", Runner.json(candidate));
        }
        case "check.request": {
          const proposal = yield* Runner.decode(CheckProposal, args);
          yield* input.assertSafeOutput(task, "check-request", Runner.json(proposal));
          yield* input.requireRequirements(task, proposal.assertionRequirementIds);
          const focus = yield* readTaskFocus(store, task);
          if (
            !focus ||
            !["investigation", "challenge"].includes(task.role) ||
            focus.findingIds.length !== 1
          )
            return yield* denied();
          if (!requirementIds(proposal.assertionRequirementIds)) return yield* denied();
          const snapshotId = proposal.snapshot === "task" ? task.snapshotId : job.baseSnapshotId;
          const validateSource = Effect.fnUntraced(function* (
            value: typeof CheckSource.Type,
            kind: "check-source" | "check-variant",
          ) {
            if ("artifactId" in value) {
              const artifact = yield* store.getArtifact(value.artifactId);
              if (
                !task.contextArtifactIds.includes(value.artifactId) ||
                !artifact ||
                artifact.reviewId !== task.reviewId ||
                artifact.snapshotId !== snapshotId ||
                artifact.kind !== kind
              )
                return yield* denied();
              const content = yield* Runner.decode(
                Schema.Struct({
                  path: ReadProposal.fields.path,
                  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65536)),
                }),
                artifact.content,
              );
              if (!validCheckContent(content)) return yield* denied();
              return { id: artifact.id, write: Effect.void };
            }
            if (!validCheckContent(value)) return yield* denied();
            const id = decodeArtifactId(`${kind}-${NodeCrypto.randomUUID()}`);
            return {
              id,
              write: register(task, snapshotId, kind, id, Runner.json(value)).pipe(Effect.asVoid),
            };
          });
          const source = yield* validateSource(proposal.source, "check-source");
          const variant = proposal.variant
            ? yield* validateSource(proposal.variant, "check-variant")
            : null;
          const request = yield* Runner.decode(C.CheckRequest, {
            taskId: task.id,
            snapshotId,
            checkId: NodeCrypto.randomUUID(),
            sourceArtifactId: source.id,
            variantArtifactId: variant?.id ?? null,
            assertionRequirementIds: proposal.assertionRequirementIds,
            profile: proposal.profile,
            targetId: null,
          });
          yield* input.retain(
            task,
            Effect.gen(function* () {
              yield* source.write;
              if (variant) yield* variant.write;
              yield* register(
                task,
                snapshotId,
                "check-request",
                `check-request-${request.checkId}`,
                Runner.json(request),
              );
              yield* store.registerCheckIntent(task, request);
            }),
          );
          // External execution is outside the local transaction and needs current authority again.
          yield* input.assertSafeOutput(task, "check-request", Runner.json(proposal));
          yield* checks.dispatch(request);
          return yield* input.projectResult(task, "check-request", Runner.json(request));
        }
        case "security.propose": {
          if (Option.isNone(proposalPort) || job.profile.securityMethod !== "adapted")
            return yield* denied();
          if (
            !["discovery", "investigation", "challenge"].includes(task.role) ||
            !task.contextArtifactIds.some((id) => String(id).startsWith("security-guidance-"))
          )
            return yield* denied();
          if (!input.securityGuidance || !(yield* input.securityGuidance(task)).trim())
            return yield* denied();
          const rawHypotheses = yield* Runner.decode(
            Schema.Struct({
              coverageUpdates: Schema.Array(Schema.Unknown),
              hypotheses: Schema.Array(Schema.Unknown),
            }),
            args,
          );
          for (const hypothesis of rawHypotheses.hypotheses)
            yield* Runner.decode(C.SecurityHypothesis, hypothesis).pipe(
              Effect.mapError(() =>
                Runner.error(
                  "SECURITY_HYPOTHESIS_INVALID",
                  "A hypothesis is missing its actor, resource or violated rule.",
                ),
              ),
            );
          const proposal = yield* Runner.decode(C.SecurityProposal, args);
          yield* input.assertSafeOutput(task, "security-proposal", Runner.json(proposal));
          const applied = yield* proposalPort.value.apply(proposal);
          yield* input.assertSafeOutput(task, "security-proposal", Runner.json(applied));
          return yield* input.projectResult(task, "security-proposal", Runner.json(applied));
        }
        default:
          return yield* denied();
      }
    });
    return ReviewTools.of({ invoke });
  });
export const layer = Layer.effect(ReviewTools, make(Option.none()));
export const layerWithSecurityProposal = (proposalPort: SecurityProposalPort["Service"]) =>
  Layer.effect(ReviewTools, make(Option.some(proposalPort)));
