import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Evidence from "../ManagedEvidence.ts";
import * as Result from "../worker/VitestResult.ts";

type StoreUnavailableDetail =
  | "storage-failure"
  | "schema-invalid"
  | "job-missing"
  | "profile-mismatch"
  | "execution-missing"
  | "artifact-not-owned"
  | "artifact-not-granted"
  | "snapshot-repository-mismatch"
  | "task-text-origin-mismatch"
  | "requirement-missing"
  | "source-snapshot-mismatch"
  | "source-path-field-mismatch"
  | "source-file-missing"
  | "artifact-snapshot-mismatch"
  | "source-artifact-verification"
  | "source-file-digest-mismatch"
  | "unsupported-content-state"
  | "artifact-digest-mismatch"
  | "check-request-identity-mismatch"
  | "check-request-digest-mismatch"
  | "security-context-bounds"
  | "security-context-identity-mismatch"
  | "coverage-view-bounds"
  | "security-artifact-bounds"
  | "check-result-missing"
  | "check-result-verification"
  | "artifact-kind-unsupported"
  | "origin-field-missing"
  | "selection-digest-mismatch"
  | "task-snapshot-mismatch"
  | "captured-task-text-invalid"
  | "captured-active-task-invalid"
  | "captured-task-not-dispatched"
  | "material-identity-mismatch"
  | "text-not-utf8"
  | "span-bounds-invalid"
  | "provenance-rules-mismatch"
  | "provenance-installation-mismatch"
  | "provenance-containment-invalid"
  | "provenance-limitations-missing"
  | "provenance-managed-invalid"
  | "scanner-input-digest-mismatch"
  | "scanner-absent-inconsistent"
  | "process-counters-invalid"
  | "process-output-limit-invalid"
  | "prepared-state-invalid"
  | "provenance-installation-missing"
  | "provenance-qualification-missing"
  | "prepared-view-mismatch"
  | "withheld-state-invalid"
  | "unsupported-original-inconsistent"
  | "view-null-invalid"
  | "view-envelope-mismatch"
  | "artifact-read-mismatch"
  | "observation-identity-mismatch"
  | "observation-limit"
  | "observation-event-mismatch"
  | "task-text-capture-missing"
  | "revision-prior-invalid"
  | "revision-conflict"
  | "store-limit"
  | "view-artifact-exists"
  | "body-execution-mismatch"
  | "body-task-mismatch"
  | "body-route-mismatch"
  | "body-connection-invalid"
  | "body-selection-mismatch"
  | "body-observation-mismatch"
  | "body-conflict"
  | "body-admission-invalid";
const error = (
  detail: StoreUnavailableDetail,
  code:
    | "PREPARATION_INVALID"
    | "PREPARATION_CONFLICT"
    | "PREPARATION_STORAGE" = "PREPARATION_INVALID",
) =>
  new C.ReviewError({
    code,
    message: `Retained input preparation is unavailable (${detail}).`,
    field: null,
    retry: "none",
  });
const mapError = (cause: unknown) =>
  cause instanceof C.ReviewError &&
  ["PREPARATION_INVALID", "PREPARATION_CONFLICT", "PREPARATION_STORAGE"].includes(cause.code)
    ? cause
    : error("storage-failure", "PREPARATION_STORAGE");
const canonical = Result.canonicalJson;
const hash = (bytes: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(() => error("schema-invalid")),
  );
const artifactId = Schema.decodeUnknownSync(C.ArtifactId);
const observationArtifactId = (id: C.ObservationId) =>
  artifactId(`secret-preparation-observation-${id}`);
const viewArtifactId = (id: C.ObservationId) => artifactId(`secret-preparation-view-${id}`);
/** Producing identities shared with preparation; retirement never substitutes a current execution. */
export const preparationDigests = (execution: Configuration.ReviewExecutionConfigurationV2) => ({
  configurationDigest: hash(canonical(execution)),
  policyDigest: hash(canonical(execution.secretPreparation)),
});

/** Only fields emitted by the closed transient projector, never user-supplied locator keys. */
export const transientField = (field: string): boolean =>
  field === "search.query" ||
  /^provider\.(?:responses|messages|openai-strict|deepseek-nonthinking-json-v1|openrouter-strict-v1)\.body\.(?:[0-9]|1[0-9]|2[0-3])\.unit\.(?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])\.(?:text|structure)$/.test(
    field,
  ) ||
  /^(?:candidate\.(?:[0-9]|[1-5][0-9]|6[0-3])|result\.candidate)\.(?:claim|conditions|expected|path|requirementIds\.(?:[0-9]|[1-5][0-9]|6[0-3]))$/.test(
    field,
  ) ||
  /^result\.check-request\.(?:profile|targetId|assertionRequirementIds\.(?:[0-9]|[1-5][0-9]|6[0-3]))$/.test(
    field,
  ) ||
  /^result\.security-proposal\.coverageUnitIds\.(?:[0-9]|[1-5][0-9]|6[0-3])$/.test(field);
export class SecretPreparationStore extends Context.Service<
  SecretPreparationStore,
  {
    readonly commit: (
      observation: C.SecretPreparationObservationV1,
      view: C.SecretPreparationViewV1 | null,
    ) => Effect.Effect<C.PreparedMaterial, C.ReviewError>;
    /** Trusted transient producer: exact originals are validated here and never persisted. */
    readonly commitTransient: (
      observation: C.SecretPreparationObservationV1,
      view: C.SecretPreparationViewV1 | null,
      bytes: Uint8Array,
    ) => Effect.Effect<C.PreparedMaterial, C.ReviewError>;
    /** Conservative derivative of the latest retained capture; never new consuming authority. */
    readonly reviseTransient: (
      prior: C.ObservationId,
      observation: C.SecretPreparationObservationV1,
      view: C.SecretPreparationViewV1 | null,
      bytes: Uint8Array,
      initiatingTaskId: C.TaskId,
    ) => Effect.Effect<C.PreparedMaterial, C.ReviewError>;
    readonly get: (
      reviewId: C.ReviewId,
      observationId: C.ObservationId,
    ) => Effect.Effect<
      { observation: C.SecretPreparationObservationV1; view: C.SecretPreparationViewV1 | null },
      C.ReviewError
    >;
    readonly list: (
      reviewId: C.ReviewId,
    ) => Effect.Effect<ReadonlyArray<C.SecretPreparationObservationV1>, C.ReviewError>;
    readonly summary: (
      reviewId: C.ReviewId,
    ) => Effect.Effect<C.SecretPreparationSummaryV1, C.ReviewError>;
    readonly recordProviderBody: (
      record: C.ProviderBodyViewV1,
    ) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/input/SecretPreparationStore") {}

const textSource = Schema.Struct({ path: Schema.String, text: Schema.String });
const searchableSource = Schema.Union([
  textSource,
  Schema.Struct({
    query: Schema.String,
    matches: Schema.Array(
      Schema.Struct({ path: Schema.String, line: Schema.Int, text: Schema.String }),
    ),
  }),
]);
// Only traverse a closed decoded producer shape. Arbitrary stored JSON never supplies locator keys.
const leaves = (value: unknown, prefix = ""): ReadonlyMap<string, string> => {
  const output = new Map<string, string>();
  const visit = (item: unknown, field: string): void => {
    if (typeof item === "string") {
      if (/^[A-Za-z0-9._[\]-]{1,256}$/.test(field)) output.set(field, item);
    } else if (Array.isArray(item))
      item.forEach((child, index) => visit(child, `${field}[${index}]`));
    else if (item !== null && typeof item === "object")
      for (const [key, child] of Object.entries(item))
        visit(child, field ? `${field}.${key}` : key);
  };
  visit(value, prefix);
  return output;
};
const mask = (original: Uint8Array, spans: ReadonlyArray<C.SecretSpan>) => {
  const bytes = Buffer.from(original);
  for (const span of spans)
    for (let index = span.startByte; index < span.endByte; index++)
      if (bytes[index] !== 10 && bytes[index] !== 13) bytes[index] = 42;
  return bytes;
};
const material = (observation: C.SecretPreparationObservationV1): C.PreparedMaterial => ({
  observationId: observation.id,
  viewArtifactId: observation.viewArtifactId,
  state: observation.state,
  rawDigest: observation.rawDigest,
  scannerInputDigest: observation.scannerInputDigest,
  viewDigest: observation.viewDigest,
  reasons: observation.reasons,
  limitations: observation.limitations,
});
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const reviews = yield* Reviews.ReviewStore;
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const transaction = <A, E>(effect: Effect.Effect<A, E>) =>
    sql.withTransaction(effect).pipe(Effect.mapError(mapError));
  const producing = Effect.fnUntraced(function* (id: C.ReviewId) {
    const job = yield* reviews.get(id);
    if (!job) return yield* error("job-missing");
    const profile = yield* configuration.getProfile(job.input.profileId, job.input.profileVersion);
    if (!profile || !same(profile.value.profile, job.profile))
      return yield* error("profile-mismatch");
    const saved = yield* configuration.getExecution(profile.value.executionId);
    if (!saved) return yield* error("execution-missing");
    return { job, execution: saved.value };
  });
  // Share common reads only within one transaction; every retained artifact is still verified.
  const validationContext = Effect.fnUntraced(function* (id: C.ReviewId) {
    const producingContext = yield* producing(id);
    const tasks = yield* reviews.listTasks(id);
    return { ...producingContext, tasks };
  });
  type ValidationContext = Effect.Success<ReturnType<typeof validationContext>>;
  const ownedArtifact = Effect.fnUntraced(function* (
    job: C.ReviewJob,
    id: C.ArtifactId,
    task: C.RoleTask | null,
  ) {
    const artifact = yield* reviews.getArtifact(id);
    if (
      !artifact ||
      ![job.snapshotId, job.baseSnapshotId].includes(artifact.snapshotId) ||
      (artifact.reviewId !== job.id && !(artifact.reviewId === null && artifact.kind === "source"))
    )
      return yield* error("artifact-not-owned");
    if (task && !task.contextArtifactIds.includes(id)) {
      const sourceGrant =
        artifact.kind === "source" &&
        (yield* reviews.events(job.id)).some(
          (event) =>
            event.type === "task.source-granted" &&
            event.payload.handler === "information" &&
            event.payload.taskId === task.id &&
            event.payload.artifactId === id,
        );
      const own = (yield* reviews.listObservations(job.id)).some(
        (entry) =>
          entry.request.taskId === task.id &&
          [
            entry.request.sourceArtifactId,
            entry.request.variantArtifactId,
            entry.resultArtifactId,
            artifactId(`check-request-${entry.request.checkId}`),
          ].includes(id),
      );
      if (!sourceGrant && !own) return yield* error("artifact-not-granted");
    }
    const snapshot = yield* reviews.getSnapshot(artifact.snapshotId);
    if (!snapshot || snapshot.repositoryId !== job.input.repositoryId)
      return yield* error("snapshot-repository-mismatch");
    return artifact;
  });
  const originBytes = Effect.fnUntraced(function* (
    observation: C.SecretPreparationObservationV1,
    job: C.ReviewJob,
    task: C.RoleTask | null,
  ) {
    const origin = observation.origin;
    if (origin.kind === "task-text") {
      if (
        !task ||
        origin.taskId !== task.id ||
        observation.taskId !== task.id ||
        !transientField(origin.field)
      )
        return yield* error("task-text-origin-mismatch");
      // Historical immutable metadata has no replayable original text. Only insert validation receives it.
      return { bytes: null, text: null, unsupported: false };
    }
    if (origin.kind === "requirement") {
      const requirement = job.input.requirements[origin.requirementIndex];
      if (!requirement) return yield* error("requirement-missing");
      return {
        bytes: Buffer.from(requirement[origin.field]),
        text: requirement[origin.field],
        unsupported: false,
      };
    }
    if (origin.kind === "source") {
      if (![job.snapshotId, job.baseSnapshotId].includes(origin.snapshotId))
        return yield* error("source-snapshot-mismatch");
      const snapshot = yield* reviews.getSnapshot(origin.snapshotId);
      if (!snapshot || snapshot.repositoryId !== job.input.repositoryId)
        return yield* error("snapshot-repository-mismatch");
      if (origin.artifactId === null) {
        if (origin.field !== "path") return yield* error("source-path-field-mismatch");
        const file = snapshot.files.find(
          (file) => file.digest === origin.fileDigest && hash(file.path) === observation.rawDigest,
        );
        if (!file) return yield* error("source-file-missing");
        return { bytes: Buffer.from(file.path), text: file.path, unsupported: false };
      }
      const artifact = yield* ownedArtifact(job, origin.artifactId, task);
      if (artifact.snapshotId !== origin.snapshotId)
        return yield* error("artifact-snapshot-mismatch");
      yield* Evidence.verifySourceArtifact(reviews, job, artifact.id).pipe(
        Effect.mapError(() => error("source-artifact-verification")),
      );
      const content = yield* decode(textSource, artifact.content);
      if (
        !snapshot.files.some(
          (file) => file.path === content.path && file.digest === origin.fileDigest,
        ) ||
        hash(content.text) !== origin.fileDigest
      )
        return yield* error("source-file-digest-mismatch");
      return {
        bytes: Buffer.from(content[origin.field]),
        text: content[origin.field],
        unsupported: false,
      };
    }
    const artifact = yield* ownedArtifact(job, origin.artifactId, task);
    if (origin.field === "content") {
      if (
        observation.state !== "withheld" ||
        !observation.reasons.some(
          (reason) => reason === "unsupported-artifact" || reason === "unsupported-content",
        )
      )
        return yield* error("unsupported-content-state");
      return { bytes: Buffer.from(canonical(artifact.content)), text: null, unsupported: true };
    }
    let content: unknown;
    switch (artifact.kind) {
      case "source":
        yield* Evidence.verifySourceArtifact(reviews, job, artifact.id).pipe(
          Effect.mapError(() => error("source-artifact-verification")),
        );
        content = yield* decode(searchableSource, artifact.content);
        break;
      case "check-source":
      case "check-variant": {
        const decoded = yield* decode(textSource, artifact.content);
        if (
          ![
            JSON.stringify({ path: decoded.path, text: decoded.text }),
            JSON.stringify({ text: decoded.text, path: decoded.path }),
          ].some((body) => hash(body) === artifact.digest)
        )
          return yield* error("artifact-digest-mismatch");
        content = decoded;
        break;
      }
      case "check-request": {
        const request = yield* decode(C.CheckRequest, artifact.content);
        const producer = (yield* reviews.listTasks(job.id)).find(
          (entry) => entry.id === request.taskId,
        );
        if (
          !producer ||
          request.snapshotId !== artifact.snapshotId ||
          ![producer.snapshotId, job.baseSnapshotId].includes(request.snapshotId) ||
          artifact.id !== artifactId(`check-request-${request.checkId}`)
        )
          return yield* error("check-request-identity-mismatch");
        const body = JSON.stringify({
          taskId: request.taskId,
          snapshotId: request.snapshotId,
          checkId: request.checkId,
          sourceArtifactId: request.sourceArtifactId,
          variantArtifactId: request.variantArtifactId,
          assertionRequirementIds: request.assertionRequirementIds,
          profile: request.profile,
          targetId: request.targetId,
        });
        if (
          hash(body) !== artifact.digest ||
          !request.assertionRequirementIds.every((id) =>
            job.input.requirements.some((ref) => ref.id === id),
          )
        )
          return yield* error("check-request-digest-mismatch");
        yield* ownedArtifact(job, request.sourceArtifactId, null);
        if (request.variantArtifactId) yield* ownedArtifact(job, request.variantArtifactId, null);
        content = request;
        break;
      }
      case "role-artifact":
        if (hash(canonical(artifact.content)) !== artifact.digest)
          return yield* error("artifact-digest-mismatch");
        content = yield* decode(C.RoleArtifact, artifact.content);
        break;
      case "security-context": {
        if (
          hash(canonical(artifact.content)) !== artifact.digest ||
          Buffer.byteLength(canonical(artifact.content)) > 65536
        )
          return yield* error("security-context-bounds");
        const context = yield* decode(C.SecurityContext, artifact.content);
        if (context.id !== artifact.id || context.snapshotId !== artifact.snapshotId)
          return yield* error("security-context-identity-mismatch");
        content = context;
        break;
      }
      case "coverage-view":
        if (
          hash(canonical(artifact.content)) !== artifact.digest ||
          Buffer.byteLength(canonical(artifact.content)) > 65536
        )
          return yield* error("coverage-view-bounds");
        content = yield* decode(
          Schema.Struct({ units: Schema.Array(C.CoverageUnit) }),
          artifact.content,
        );
        break;
      case "security-guidance":
      case "security-hypothesis":
        if (
          hash(canonical(artifact.content)) !== artifact.digest ||
          Buffer.byteLength(canonical(artifact.content)) > 65536
        )
          return yield* error("security-artifact-bounds");
        content =
          artifact.kind === "security-guidance"
            ? yield* decode(C.SecurityGuidanceContent, artifact.content)
            : yield* decode(C.SecurityHypothesis, artifact.content);
        break;
      case "diagnostic-leads":
        if (hash(canonical(artifact.content)) !== artifact.digest)
          return yield* error("artifact-digest-mismatch");
        content = yield* decode(
          Schema.Struct({
            observationId: C.ObservationId,
            leads: Schema.Array(C.DiagnosticLead),
          }),
          artifact.content,
        );
        break;
      case "check-result": {
        const stored = (yield* reviews.listObservations(job.id)).find(
          (entry) => entry.resultArtifactId === artifact.id,
        );
        if (!stored) return yield* error("check-result-missing");
        const verified = yield* Evidence.verifyObservation(
          reviews,
          job,
          stored,
          task ?? undefined,
        ).pipe(Effect.mapError(() => error("check-result-verification")));
        content = yield* decode(Result.ExecutionResultArtifact, verified.result);
        break;
      }
      default:
        return yield* error("artifact-kind-unsupported");
    }
    const text = leaves(content).get(origin.field);
    if (text === undefined) return yield* error("origin-field-missing");
    return { bytes: Buffer.from(text), text, unsupported: false };
  });
  const validate = Effect.fnUntraced(function* (
    observation: C.SecretPreparationObservationV1,
    view: C.SecretPreparationViewV1 | null,
    captured?: Uint8Array,
    initiatingTaskId?: C.TaskId,
    context?: ValidationContext,
  ) {
    const { job, execution } = context ?? (yield* producing(observation.reviewId));
    if (
      !("schemaVersion" in execution) ||
      !same(execution.secretPreparation, observation.selection) ||
      !same(preparationDigests(execution), {
        configurationDigest: observation.configurationDigest,
        policyDigest: observation.policyDigest,
      })
    )
      return yield* error("selection-digest-mismatch");
    const task =
      observation.taskId === null
        ? null
        : ((context?.tasks ?? (yield* reviews.listTasks(job.id))).find(
            (entry) => entry.id === observation.taskId,
          ) ?? null);
    if (observation.taskId !== null && (!task || task.snapshotId !== job.snapshotId))
      return yield* error("task-snapshot-mismatch");
    const history = yield* originBytes(observation, job, task);
    if (captured !== undefined) {
      if (
        observation.origin.kind !== "task-text" ||
        !task ||
        !(captured instanceof Uint8Array) ||
        !Buffer.from(captured).equals(Buffer.from(Buffer.from(captured).toString("utf8"))) ||
        captured.includes(0)
      )
        return yield* error("captured-task-text-invalid");
      const activeTask =
        initiatingTaskId === undefined
          ? task
          : (yield* reviews.listTasks(job.id)).find((entry) => entry.id === initiatingTaskId);
      if (
        !activeTask ||
        activeTask.reviewId !== job.id ||
        activeTask.snapshotId !== job.snapshotId ||
        (initiatingTaskId !== undefined && activeTask.id === task.id)
      )
        return yield* error("captured-active-task-invalid");
      const events = yield* reviews.events(job.id);
      const dispatches = events.filter(
        (event) => event.type === "task.dispatch" && event.payload.taskId === activeTask.id,
      );
      const dispatch = dispatches.length === 1 ? dispatches[0] : undefined;
      const accepted = events.find(
        (event) => event.type === "review.accepted" && event.sequence === 1,
      );
      const attempt = (yield* reviews.listAttempts(job.id)).find(
        (entry) => entry.id === dispatch?.payload.attemptId,
      );
      const limits = Reviews.effectiveLimits(job);
      const originalTaskDeadline = dispatch
        ? Reviews.taskDeadline(activeTask, dispatch, limits.taskMs)
        : NaN;
      const originalJobDeadline = accepted ? Date.parse(accepted.at) + limits.jobMs : NaN;
      const route = job.profile.routes[activeTask.role];
      if (
        !Number.isSafeInteger(originalTaskDeadline) ||
        !Number.isSafeInteger(originalJobDeadline) ||
        (!same(activeTask.route, route) &&
          !same(activeTask.route, route.fallback ? { ...route.fallback, fallback: null } : null)) ||
        dispatch?.payload.handler !== "dispatch" ||
        dispatch.payload.intentId !== `task:${activeTask.id}` ||
        dispatch.payload.role !== activeTask.role ||
        job.state !== "running" ||
        job.cancellationReason !== null ||
        !dispatch ||
        !accepted ||
        !attempt ||
        attempt.taskId !== activeTask.id ||
        !["planned", "running"].includes(attempt.state) ||
        attempt.requestDigest !== hash(canonical(activeTask)) ||
        (yield* Clock.currentTimeMillis) >= Math.min(originalTaskDeadline, originalJobDeadline) ||
        events.some(
          (event) =>
            ["task.completed", "task.failed", "task.cancelled"].includes(event.type) &&
            event.payload.taskId === activeTask.id,
        )
      )
        return yield* error("captured-task-not-dispatched");
    }
    const original =
      captured === undefined
        ? history
        : {
            bytes: Buffer.from(captured),
            text: Buffer.from(captured).toString("utf8"),
            unsupported: false,
          };
    if (
      (original.bytes !== null &&
        (hash(original.bytes) !== observation.rawDigest ||
          original.bytes.length !== observation.originalBytes)) ||
      observation.materialId !==
        `preparation-material-${hash(canonical({ reviewId: job.id, origin: observation.origin, rawDigest: observation.rawDigest }))}`
    )
      return yield* error("material-identity-mismatch");
    if (
      original.bytes !== null &&
      original.text !== null &&
      original.bytes.toString("utf8") !== original.text &&
      !(
        observation.state === "withheld" &&
        observation.reasons.includes("invalid-utf8") &&
        observation.scannerInputDigest === null
      )
    )
      return yield* error("text-not-utf8");
    let end = 0;
    for (const span of observation.spans) {
      if (
        span.startByte < end ||
        span.endByte > observation.originalBytes ||
        (original.bytes !== null &&
          span.startByte < original.bytes.length &&
          (original.bytes[span.startByte]! & 0xc0) === 0x80) ||
        (original.bytes !== null &&
          span.endByte < original.bytes.length &&
          (original.bytes[span.endByte]! & 0xc0) === 0x80)
      )
        return yield* error("span-bounds-invalid");
      end = span.endByte;
    }
    const provenance = observation.provenance;
    if (provenance.rulesId !== observation.selection.rulesId)
      return yield* error("provenance-rules-mismatch");
    if (observation.selection.mode === "trusted-static-host-v1") {
      if (
        provenance.installationId !== null &&
        provenance.installationId !== observation.selection.installationId
      )
        return yield* error("provenance-installation-mismatch");
      if (
        !(
          (provenance.containment === "trusted-host-unconfined" &&
            provenance.network === "not-requested-not-enforced") ||
          (provenance.containment === "unavailable" && provenance.network === "unavailable")
        ) ||
        provenance.imageDigest !== null
      )
        return yield* error("provenance-containment-invalid");
      if (
        provenance.containment === "trusted-host-unconfined" &&
        (!observation.limitations.includes("trusted-host-unconfined") ||
          !observation.limitations.includes("network-not-enforced"))
      )
        return yield* error("provenance-limitations-missing");
    } else if (
      provenance.installationId !== null ||
      !(
        (provenance.containment === "managed-container" &&
          provenance.network === "managed-enforced") ||
        (provenance.containment === "unavailable" && provenance.network === "unavailable")
      )
    )
      return yield* error("provenance-managed-invalid");
    if (observation.scannerInputDigest !== null) {
      if (
        original.unsupported ||
        (original.bytes !== null &&
          hash(
            mask(
              original.bytes,
              observation.spans.filter((span) => span.reason === "known-credential"),
            ),
          ) !== observation.scannerInputDigest)
      )
        return yield* error("scanner-input-digest-mismatch");
    } else if (
      observation.process.termination !== "not-started" ||
      observation.spans.some((span) => span.reason !== "known-credential") ||
      observation.mapping !== "none"
    )
      return yield* error("scanner-absent-inconsistent");
    if (
      observation.process.termination === "not-started" &&
      (observation.process.exitCode !== null ||
        observation.process.stdoutBytes !== 0 ||
        observation.process.stderrBytes !== 0)
    )
      return yield* error("process-counters-invalid");
    if (
      (observation.process.stdoutBytes > 262144 || observation.process.stderrBytes > 65536) &&
      !(
        observation.state === "withheld" &&
        observation.reasons.includes("output-limit") &&
        observation.process.truncated
      )
    )
      return yield* error("process-output-limit-invalid");
    if (observation.state === "prepared") {
      if (
        original.unsupported ||
        observation.originalBytes > 65536 ||
        (original.bytes !== null &&
          original.bytes
            .toString("utf8")
            .split(/\r?\n/)
            .some((line) => Buffer.byteLength(line) > 32768)) ||
        observation.scannerInputDigest === null ||
        observation.process.termination !== "closed" ||
        ![0, 10].includes(observation.process.exitCode ?? -1) ||
        observation.process.truncated ||
        observation.reasons.length !== 0 ||
        provenance.protocolId === null ||
        provenance.toolSourceRef === null ||
        provenance.toolVersion === null ||
        provenance.executableDigest === null ||
        provenance.rulesDigest === null ||
        provenance.containment === "unavailable" ||
        !observation.limitations.includes("detection-may-miss-secrets") ||
        !observation.limitations.includes("stdin-fragment-context")
      )
        return yield* error("prepared-state-invalid");
      if (
        observation.selection.mode === "trusted-static-host-v1" &&
        provenance.installationId === null
      )
        return yield* error("provenance-installation-missing");
      if (
        provenance.qualificationEvidenceId === null &&
        !observation.limitations.includes("physical-qualification-unverified")
      )
        return yield* error("provenance-qualification-missing");
      if (
        observation.mapping !== "all_exact_match_occurrences" ||
        !view ||
        view.text === null ||
        (original.bytes !== null &&
          view.text !== mask(original.bytes, observation.spans).toString("utf8")) ||
        hash(view.text) !== observation.viewDigest
      )
        return yield* error("prepared-view-mismatch");
    } else if (
      observation.reasons.length === 0 ||
      observation.viewDigest !== null ||
      view?.text != null
    )
      return yield* error("withheld-state-invalid");
    if (
      original.unsupported &&
      (observation.scannerInputDigest !== null || observation.spans.length !== 0)
    )
      return yield* error("unsupported-original-inconsistent");
    if (view === null) {
      if (observation.viewArtifactId !== null || observation.viewDigest !== null)
        return yield* error("view-null-invalid");
    } else if (
      observation.viewArtifactId !== viewArtifactId(observation.id) ||
      !same(
        {
          schemaVersion: 1,
          reviewId: observation.reviewId,
          observationId: observation.id,
          origin: observation.origin,
          rawDigest: observation.rawDigest,
          scannerInputDigest: observation.scannerInputDigest,
          viewDigest: observation.viewDigest,
          state: observation.state,
          reasons: observation.reasons,
          limitations: observation.limitations,
        },
        { ...view, text: undefined },
      )
    )
      return yield* error("view-envelope-mismatch");
    return job;
  });
  const readArtifact = Effect.fnUntraced(function* (
    id: C.ArtifactId,
    reviewId: C.ReviewId,
    kind: string,
    context?: ValidationContext,
  ) {
    const stored = yield* reviews.getArtifact(id);
    const job = context?.job ?? (yield* reviews.get(reviewId));
    if (
      !stored ||
      !job ||
      stored.id !== id ||
      stored.reviewId !== reviewId ||
      stored.kind !== kind ||
      stored.snapshotId !== job.snapshotId ||
      hash(canonical(stored.content)) !== stored.digest
    )
      return yield* error("artifact-read-mismatch");
    return stored;
  });
  const get = Effect.fn("SecretPreparationStore.get")(function* (
    reviewId: C.ReviewId,
    id: C.ObservationId,
    context?: ValidationContext,
  ) {
    const stored = yield* readArtifact(
      observationArtifactId(id),
      reviewId,
      "secret-preparation-observation",
      context,
    );
    const observation = yield* decode(C.SecretPreparationObservationV1, stored.content);
    if (observation.id !== id || observation.reviewId !== reviewId)
      return yield* error("observation-identity-mismatch");
    const view =
      observation.viewArtifactId === null
        ? null
        : yield* decode(
            C.SecretPreparationViewV1,
            (yield* readArtifact(
              observation.viewArtifactId,
              reviewId,
              "secret-preparation-view",
              context,
            )).content,
          );
    yield* validate(observation, view, undefined, undefined, context);
    return { observation, view };
  }, Effect.mapError(mapError));
  const list = Effect.fn("SecretPreparationStore.list")(function* (
    reviewId: C.ReviewId,
    context?: ValidationContext,
  ) {
    const current = context ?? (yield* validationContext(reviewId));
    const events = (yield* reviews.events(reviewId)).filter(
      (event) => event.type === "secret-preparation.observed",
    );
    if (events.length > 4096) return yield* error("observation-limit");
    const ids = new Set<string>();
    return yield* Effect.forEach(events, (event) =>
      Effect.gen(function* () {
        const id = yield* decode(C.ObservationId, event.payload.observationId);
        const record = yield* get(reviewId, id, current);
        if (
          ids.has(id) ||
          event.payload.handler !== "information" ||
          event.payload.intentId !== `secret-preparation:${id}` ||
          event.payload.observationArtifactId !== observationArtifactId(id) ||
          event.payload.viewArtifactId !== record.observation.viewArtifactId
        )
          return yield* error("observation-event-mismatch");
        ids.add(id);
        return record.observation;
      }),
    );
  }, transaction);
  const artifact = (
    id: C.ArtifactId,
    job: C.ReviewJob,
    kind: string,
    content: C.JsonObject,
  ): Reviews.StoredArtifact => ({
    id,
    reviewId: job.id,
    snapshotId: job.snapshotId,
    kind,
    content,
    digest: hash(canonical(content)),
  });
  const commit = Effect.fn("SecretPreparationStore.commit")(function* (
    input: C.SecretPreparationObservationV1,
    inputView: C.SecretPreparationViewV1 | null,
    captured?: Uint8Array,
    revision?: { readonly prior: C.ObservationId; readonly initiatingTaskId: C.TaskId },
  ) {
    const observation = yield* decode(C.SecretPreparationObservationV1, input);
    const view = inputView === null ? null : yield* decode(C.SecretPreparationViewV1, inputView);
    if (observation.origin.kind === "task-text" && captured === undefined)
      return yield* error("task-text-capture-missing");
    const bytes = captured?.slice();
    return yield* transaction(
      Effect.gen(function* () {
        const context = yield* validationContext(observation.reviewId);
        if (revision) {
          const prior = (yield* get(observation.reviewId, revision.prior, context)).observation;
          const history = yield* list(observation.reviewId, context);
          const latest = history.findLast((entry) => entry.materialId === prior.materialId);
          if (
            prior.origin.kind !== "task-text" ||
            prior.state !== "prepared" ||
            latest?.id !== prior.id ||
            prior.id === observation.id ||
            !same(
              {
                ...prior,
                id: observation.id,
                viewArtifactId: observation.viewArtifactId,
                viewDigest: observation.viewDigest,
                state: observation.state,
                spans: observation.spans,
                reasons: observation.reasons,
                limitations: observation.limitations,
              },
              observation,
            ) ||
            (observation.state === "prepared" &&
              prior.spans.some((span) => {
                let end = span.startByte;
                for (const next of observation.spans) {
                  if (next.startByte > end) break;
                  if (next.endByte > end) end = next.endByte;
                  if (end >= span.endByte) return false;
                }
                return true;
              })) ||
            (yield* reviews.getArtifact(observationArtifactId(observation.id))) !== null
          )
            return yield* error("revision-prior-invalid");
        }
        const job = yield* validate(observation, view, bytes, revision?.initiatingTaskId, context);
        const old = yield* reviews.getArtifact(observationArtifactId(observation.id));
        if (old) {
          const existing = yield* get(observation.reviewId, observation.id, context);
          if (!same(existing, { observation, view }))
            return yield* error("revision-conflict", "PREPARATION_CONFLICT");
          return material(observation);
        }
        const history = yield* list(observation.reviewId, context);
        // Identical content under another origin is one retained unit; origins are provenance.
        const unique = new Map(history.map((entry) => [entry.rawDigest, entry.originalBytes]));
        unique.set(observation.rawDigest, observation.originalBytes);
        if (
          history.length >= 4096 ||
          unique.size > 256 ||
          [...unique.values()].reduce((sum, count) => sum + count, 0) > 4 * 1024 * 1024 ||
          history.reduce((sum, entry) => sum + entry.spans.length, observation.spans.length) > 4096
        )
          return yield* error("store-limit");
        if (view) {
          const id = viewArtifactId(observation.id);
          if (yield* reviews.getArtifact(id))
            return yield* error("view-artifact-exists", "PREPARATION_CONFLICT");
          yield* reviews.putArtifact(
            artifact(id, job, "secret-preparation-view", yield* decode(C.JsonObject, view)),
          );
        }
        yield* reviews.putArtifact(
          artifact(
            observationArtifactId(observation.id),
            job,
            "secret-preparation-observation",
            yield* decode(C.JsonObject, observation),
          ),
        );
        yield* reviews.appendNext(job.id, {
          type: "secret-preparation.observed",
          handler: "information",
          intentId: `secret-preparation:${observation.id}`,
          at: new Date().toISOString(),
          payload: {
            observationId: observation.id,
            observationArtifactId: observationArtifactId(observation.id),
            viewArtifactId: observation.viewArtifactId,
          },
        });
        return material(observation);
      }),
    );
  }, Effect.mapError(mapError));
  const summary = Effect.fn("SecretPreparationStore.summary")(function* (reviewId: C.ReviewId) {
    const { job, execution } = yield* producing(reviewId);
    if (!("schemaVersion" in execution))
      return yield* decode(C.SecretPreparationSummaryV1, {
        schemaVersion: 1,
        reviewId,
        state: "legacy-unprepared",
        mode: null,
        executionId: null,
        policyDigest: null,
        observationIds: [],
        preparedUnits: 0,
        withheldUnits: 0,
        limitations: ["legacy-unprepared"],
      });
    const latest = new Map((yield* list(reviewId)).map((entry) => [entry.materialId, entry]));
    const observations = [...latest.values()];
    const unavailableStructure = new Set<C.ObservationId>();
    for (const entry of observations) {
      if (
        entry.state !== "prepared" ||
        !(
          (entry.origin.kind === "source" && entry.origin.field === "path") ||
          (entry.origin.kind === "requirement" && entry.origin.field === "id")
        )
      )
        continue;
      const task =
        entry.taskId === null
          ? null
          : ((yield* reviews.listTasks(job.id)).find((task) => task.id === entry.taskId) ?? null);
      const original = yield* originBytes(entry, job, task);
      const retained = yield* get(reviewId, entry.id);
      if (retained.view?.text !== original.text) unavailableStructure.add(entry.id);
    }
    // Counts describe effective model scope; successful masking records keep their original identity.
    const preparedUnits = observations.filter(
      (entry) => entry.state === "prepared" && !unavailableStructure.has(entry.id),
    ).length;
    const withheldUnits = observations.length - preparedUnits;
    return yield* decode(C.SecretPreparationSummaryV1, {
      schemaVersion: 1,
      reviewId,
      state: preparedUnits === 0 ? "blocked" : withheldUnits > 0 ? "partial" : "prepared",
      mode: execution.secretPreparation.mode,
      executionId: execution.id,
      policyDigest: preparationDigests(execution).policyDigest,
      observationIds: observations.map((entry) => entry.id),
      preparedUnits,
      withheldUnits,
      limitations: [
        ...new Set([
          ...observations.flatMap((entry) => entry.limitations),
          ...(unavailableStructure.size ? ["scope-withheld"] : []),
        ]),
      ],
    });
  }, Effect.mapError(mapError));
  const recordProviderBody = Effect.fn("SecretPreparationStore.recordProviderBody")(function* (
    input: C.ProviderBodyViewV1,
  ) {
    const record = yield* decode(C.ProviderBodyViewV1, input);
    yield* transaction(
      Effect.gen(function* () {
        const { job, execution } = yield* producing(record.reviewId);
        if (
          !("schemaVersion" in execution) ||
          record.executionId !== execution.id ||
          !same(preparationDigests(execution), {
            configurationDigest: record.configurationDigest,
            policyDigest: record.policyDigest,
          })
        )
          return yield* error("body-execution-mismatch");
        const task = (yield* reviews.listTasks(job.id)).find((entry) => entry.id === record.taskId);
        if (
          !task ||
          task.snapshotId !== job.snapshotId ||
          record.selectedConnectionId !== task.route.connectionId
        )
          return yield* error("body-task-mismatch");
        const route = job.profile.routes[task.role];
        if (
          !same(task.route, route) &&
          !same(task.route, route.fallback ? { ...route.fallback, fallback: null } : null)
        )
          return yield* error("body-route-mismatch");
        const selected = yield* configuration.getConnection(record.selectedConnectionId);
        const primary = yield* configuration.getConnection(route.connectionId);
        const fallback = route.fallback
          ? yield* configuration.getConnection(route.fallback.connectionId)
          : null;
        if (
          !selected ||
          !primary ||
          (route.fallback && !fallback) ||
          !Configuration.routeContractsMatch(route, primary.value, fallback?.value ?? null)
        )
          return yield* error("body-connection-invalid");
        const selection =
          selected.value.kind === "openai-responses"
            ? "responses"
            : selected.value.kind === "anthropic-messages"
              ? "messages"
              : selected.value.kind === "chat-completions"
                ? selected.value.dialect
                : null;
        if (
          selection !== record.selection ||
          new Set(record.observationIds).size !== record.observationIds.length
        )
          return yield* error("body-selection-mismatch");
        const history = yield* list(job.id);
        const materialHistory = new Map<string, C.SecretPreparationObservationV1[]>();
        for (const entry of history) {
          const entries = materialHistory.get(entry.materialId) ?? [];
          entries.push(entry);
          materialHistory.set(entry.materialId, entries);
        }
        // A concurrent sibling task may prepare the same bytes after this task. That later
        // observation supersedes this one only if it belongs to this task (a revision of this
        // task's own capture) or exposes a different masked view. An equivalent sibling view is
        // still the exact prepared result, so the task may record it.
        const superseded = (observation: C.SecretPreparationObservationV1) => {
          const entries = materialHistory.get(observation.materialId) ?? [];
          const index = entries.findIndex((entry) => entry.id === observation.id);
          if (index < 0) return true;
          return entries
            .slice(index + 1)
            .some(
              (newer) =>
                newer.taskId === observation.taskId ||
                newer.state !== observation.state ||
                newer.viewDigest !== observation.viewDigest,
            );
        };
        for (const id of record.observationIds) {
          const { observation } = yield* get(job.id, id);
          if (
            observation.policyDigest !== record.policyDigest ||
            observation.configurationDigest !== record.configurationDigest ||
            (observation.taskId !== null && observation.taskId !== task.id) ||
            superseded(observation)
          )
            return yield* error("body-observation-mismatch");
          yield* originBytes(observation, job, task);
        }
        const stored = artifact(
          record.id,
          job,
          "secret-preparation-body",
          yield* decode(C.JsonObject, record),
        );
        const old = yield* reviews.getArtifact(record.id);
        if (old && !same(old, stored)) return yield* error("body-conflict", "PREPARATION_CONFLICT");
        const events = yield* reviews.events(job.id);
        const accepted = events.find(
          (event) => event.sequence === 1 && event.type === "review.accepted",
        );
        const selections = events.filter((event) => event.type === "execution.selected");
        const starts = events.filter((event) => event.type === "review.start");
        const dispatches = events.filter(
          (event) => event.type === "task.dispatch" && event.payload.taskId === task.id,
        );
        const dispatch = dispatches.length === 1 ? dispatches[0] : undefined;
        const attempt = (yield* reviews.listAttempts(job.id)).find(
          (entry) => entry.id === dispatch?.payload.attemptId,
        );
        const terminal = events.some(
          (event) =>
            ["task.completed", "task.failed", "task.cancelled"].includes(event.type) &&
            event.payload.taskId === task.id,
        );
        const limits = Reviews.effectiveLimits(job);
        const now = yield* Clock.currentTimeMillis;
        if (
          job.state !== "running" ||
          job.cancellationReason !== null ||
          !accepted ||
          selections.length !== 1 ||
          selections[0]?.payload.handler !== "information" ||
          selections[0].payload.intentId !== "execution-selection" ||
          selections[0].payload.identity !== record.executionId ||
          starts.length !== 1 ||
          starts[0]?.payload.handler !== "dispatch" ||
          starts[0].payload.intentId !== "review-pipeline" ||
          starts[0].payload.operation !== "review.pipeline" ||
          starts[0].payload.executionIdentity !== record.executionId ||
          !dispatch ||
          dispatch.payload.handler !== "dispatch" ||
          dispatch.payload.intentId !== `task:${task.id}` ||
          dispatch.payload.role !== task.role ||
          !attempt ||
          attempt.taskId !== task.id ||
          attempt.requestDigest !== hash(canonical(task)) ||
          !["planned", "running"].includes(attempt.state) ||
          terminal ||
          !Number.isFinite(Date.parse(accepted.at)) ||
          now >= Date.parse(accepted.at) + limits.jobMs ||
          !Number.isFinite(Reviews.taskDeadline(task, dispatch, limits.taskMs)) ||
          now >= Reviews.taskDeadline(task, dispatch, limits.taskMs)
        )
          return yield* error("body-admission-invalid");
        if (!old) yield* reviews.putArtifact(stored);
        yield* reviews.appendNext(job.id, {
          type: "secret-preparation.body-finalized",
          handler: "information",
          intentId: `secret-preparation-body:${record.id}`,
          at: new Date().toISOString(),
          payload: { bodyArtifactId: record.id },
        });
      }),
    );
  }, Effect.mapError(mapError));
  return SecretPreparationStore.of({
    commit: (observation, view) => commit(observation, view),
    commitTransient: (observation, view, bytes) => commit(observation, view, bytes),
    reviseTransient: (prior, observation, view, bytes, initiatingTaskId) =>
      commit(observation, view, bytes, { prior, initiatingTaskId }),
    get,
    list,
    summary,
    recordProviderBody,
  });
});
export const layer = Layer.effect(SecretPreparationStore, make);
