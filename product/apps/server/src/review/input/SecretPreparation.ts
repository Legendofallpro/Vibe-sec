import * as C from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import { Clock, Context, Effect, Layer, Schema, Semaphore } from "effect";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Evidence from "../ManagedEvidence.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Store from "./SecretPreparationStore.ts";
import * as Guard from "./CredentialGuard.ts";
import type { SealText, SealedText } from "../diagnostics/SecretMask.ts";
import { containsKnownSecret, maskKnownText } from "../diagnostics/SecretMask.ts";
import * as Process from "./ScannerProcess.ts";
import { validateQualifiedDeclaration } from "./PreparationConfiguration.ts";
import { isSourceReviewQualifiedDeclaration } from "./PreparationCatalog.ts";
import type {
  FrozenPreparationConfiguration,
  LegacyPreparationConfiguration,
} from "./PreparationConfiguration.ts";
import type { InputChildSink } from "./ScannerProcess.ts";

export interface SecretMaterial {
  readonly id: typeof C.ReviewConfigurationId.Type;
  readonly reviewId: C.ReviewId;
  readonly origin: C.PreparationOriginV1;
  readonly bytes: Uint8Array;
}
export interface PreparationWindow {
  readonly taskId: C.TaskId;
  readonly taskDeadline: number;
  readonly jobDeadline: number;
  readonly preparationDeadline: number;
}
export interface FinalizedProviderBody {
  readonly body: C.JsonObject;
  readonly serializedBody: string;
  readonly bodyDigest: string;
  readonly observationIds: ReadonlyArray<C.ObservationId>;
}
export class SecretPreparation extends Context.Service<
  SecretPreparation,
  {
    readonly mode: "legacy-unprepared" | "closed-model-text-v1";
    readonly preScan?: (
      materials: ReadonlyArray<SecretMaterial>,
      window: PreparationWindow,
      signal: AbortSignal,
      inputOwned: InputChildSink,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly prepare: (
      material: SecretMaterial,
      window: PreparationWindow,
      signal: AbortSignal,
      inputOwned: InputChildSink,
    ) => Effect.Effect<C.PreparedMaterial, C.ReviewError>;
    readonly readView: (
      material: C.PreparedMaterial,
    ) => Effect.Effect<C.SecretPreparationViewV1, C.ReviewError>;
    readonly summary: () => Effect.Effect<C.SecretPreparationSummaryV1, C.ReviewError>;
    readonly registerSelected: (
      task: C.RoleTask,
      selectedConnectionId: C.ConnectionId,
      actualCredential: string,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly assertNoKnownValue: (
      task: C.RoleTask,
      value: C.JsonObject,
    ) => Effect.Effect<void, C.ReviewError>;
    /**
     * Mask scanner prose with the secrets known at this moment.
     * Paths and rule ids that contain a secret are null, not starred.
     */
    /**
     * Seal and publish in one permit. A secret learned by another fiber cannot
     * land between the mask and the store write.
     */
    readonly sealOutput: <A>(
      text: SealText,
      admit: (sealed: SealedText) => Effect.Effect<A, C.ReviewError>,
    ) => Effect.Effect<A, C.ReviewError>;
    readonly finalizeProviderBody: (
      task: C.RoleTask,
      selectedConnectionId: C.ConnectionId,
      body: C.JsonObject,
      actualCredential: string,
    ) => Effect.Effect<FinalizedProviderBody, C.ReviewError>;
    readonly sealProviderRequest: (
      task: C.RoleTask,
      selection: C.DirectPreparationSelection,
      selectedConnectionId: C.ConnectionId,
      body: C.JsonObject,
      actualCredential: string,
    ) => Effect.Effect<FinalizedProviderBody, C.ReviewError>;
    readonly close: () => Effect.Effect<void>;
  }
>()("t3/review/input/SecretPreparation") {}
export class SecretPreparationFactory extends Context.Service<
  SecretPreparationFactory,
  {
    readonly open: (
      job: C.ReviewJob,
      configuration: LegacyPreparationConfiguration | FrozenPreparationConfiguration,
    ) => Effect.Effect<SecretPreparation["Service"], C.ReviewError>;
  }
>()("t3/review/input/SecretPreparationFactory") {}
type PreparationUnavailableDetail =
  | "schema-invalid"
  | "text-not-utf8"
  | "scanner-output-json"
  | "scanner-output-shape"
  | "scanner-exit-mismatch"
  | "scanner-finding-invalid"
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
  | "job-profile-mismatch"
  | "execution-missing"
  | "legacy-execution-mismatch"
  | "body-over-1mib"
  | "legacy-prepare-unsupported"
  | "legacy-read-view-unsupported"
  | "legacy-register-unsupported"
  | "legacy-seal-output-unsupported"
  | "selection-digest-mismatch"
  | "qualified-host-mismatch"
  | "managed-availability-mismatch"
  | "admission-job-not-running"
  | "admission-dispatch-mismatch"
  | "admission-task-ended"
  | "admission-deadline-invalid"
  | "span-limit"
  | "vocabulary-limit"
  | "material-over-4mib"
  | "material-identity-mismatch"
  | "material-original-mismatch"
  | "admission-limit"
  | "scanner-run-failed"
  | "prepared-after-deadline"
  | "prepared-after-abort"
  | "read-view-blocked"
  | "read-view-entry-invalid"
  | "read-view-expired"
  | "read-view-missing"
  | "admission-dispatch-mismatch"
  | "admission-expired"
  | "register-selected-blocked"
  | "credential-registration-failed"
  | "generation-changed"
  | "detected-value-reflection"
  | "finalize-blocked"
  | "finalize-entry-unusable"
  | "finalize-expired"
  | "provider-body-finalize-failed"
  | "provider-selection-mismatch"
  | "seal-blocked"
  | "provider-body-changed"
  | "seal-output-blocked"
  | "cached-view-stale"
  | "availability-not-qualified";
const unavailable = (detail: PreparationUnavailableDetail) =>
  new C.ReviewError({
    code: "PREPARATION_UNAVAILABLE",
    message: `Input preparation is unavailable (${detail}).`,
    field: null,
    retry: "none",
  });
const error = unavailable;
const canonical = Result.canonicalJson;
const hash = (bytes: string | Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const artifactId = Schema.decodeUnknownSync(C.ArtifactId);
const configurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const observationId = Schema.decodeUnknownSync(C.ObservationId);
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(() => error("schema-invalid")),
  );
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
const leaves = (value: unknown): ReadonlyMap<string, string> => {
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
  visit(value, "");
  return output;
};
export const materialIdFor = (
  reviewId: C.ReviewId,
  origin: C.PreparationOriginV1,
  rawDigest: string,
) => configurationId(`preparation-material-${hash(canonical({ reviewId, origin, rawDigest }))}`);
export const materialFromString = (
  reviewId: C.ReviewId,
  origin: C.PreparationOriginV1,
  text: string,
): Effect.Effect<SecretMaterial, C.ReviewError> =>
  Effect.gen(function* () {
    if (Buffer.from(text).toString("utf8") !== text || text.includes("\0"))
      return yield* error("text-not-utf8");
    const checked = yield* decode(C.PreparationOriginV1, origin);
    const bytes = Buffer.from(text);
    return {
      reviewId,
      origin: checked,
      bytes,
      id: materialIdFor(reviewId, checked, hash(bytes)),
    };
  });
const findingText = Schema.String.check(
  Schema.makeFilter(
    (value) => Buffer.from(value).toString("utf8") === value && Buffer.byteLength(value) <= 262144,
  ),
);
const count = Schema.Number.check(
  Schema.makeFilter((value) => Number.isSafeInteger(value) && value >= 0),
);
const finding = Schema.Struct({
  RuleID: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  Match: findingText.check(
    Schema.isMinLength(1),
    Schema.makeFilter((value) => Buffer.byteLength(value) <= 65536),
  ),
  Secret: findingText.check(
    Schema.isMinLength(1),
    Schema.makeFilter((value) => Buffer.byteLength(value) <= 65536),
  ),
  Description: Schema.optionalKey(findingText),
  Line: Schema.optionalKey(findingText),
  Commit: Schema.optionalKey(findingText),
  Author: Schema.optionalKey(findingText),
  Email: Schema.optionalKey(findingText),
  Date: Schema.optionalKey(findingText),
  Message: Schema.optionalKey(findingText),
  Fingerprint: Schema.optionalKey(findingText),
  StartLine: Schema.optionalKey(count),
  EndLine: Schema.optionalKey(count),
  StartColumn: Schema.optionalKey(count),
  EndColumn: Schema.optionalKey(count),
  Entropy: Schema.optionalKey(
    Schema.Number.check(Schema.makeFilter((value) => Number.isFinite(value) && value >= 0)),
  ),
  Tags: Schema.optionalKey(
    Schema.Array(
      findingText.check(Schema.makeFilter((value) => Buffer.byteLength(value) <= 4096)),
    ).check(Schema.isMaxLength(128)),
  ),
  File: Schema.optionalKey(Schema.Literals(["", "stdin"])),
  SymlinkFile: Schema.optionalKey(Schema.Literal("")),
});
const parseReport = Effect.fnUntraced(function* (
  report: Uint8Array,
  exitCode: number | null,
  ruleIds: ReadonlySet<string>,
  input: Uint8Array,
) {
  const value = yield* Effect.try({
    try: () =>
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(report),
      ) as unknown,
    catch: () => error("scanner-output-json"),
  });
  if (!Array.isArray(value)) return yield* error("scanner-output-shape");
  if (value.length > 256) return { reason: "finding-limit" as const, spans: [], values: [] };
  const findings = yield* decode(Schema.Array(finding), value);
  if (!((exitCode === 0 && findings.length === 0) || (exitCode === 10 && findings.length > 0)))
    return yield* error("scanner-exit-mismatch");
  let spans: ReadonlyArray<C.SecretSpan> = [];
  const values: { value: string; ruleId: string }[] = [];
  for (const item of findings) {
    if (!ruleIds.has(item.RuleID) || !item.Match.includes(item.Secret))
      return yield* error("scanner-finding-invalid");
    const matches = Guard.exactSpans(input, item.Match, "scanner-match", item.RuleID);
    const secrets = Guard.exactSpans(input, item.Secret, "detected-value", item.RuleID);
    if (matches.length === 0 || secrets.length === 0)
      return { reason: "unmappable-match" as const, spans: [], values: [] };
    spans = Guard.unionSpans([...spans, ...matches, ...secrets]);
    values.push(
      { value: item.Secret, ruleId: item.RuleID },
      { value: item.Match, ruleId: item.RuleID },
    );
    if (spans.length > 4096) return { reason: "span-limit" as const, spans: [], values: [] };
  }
  return { reason: null, spans, values };
});
const cancelled = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const abort = () => resume(Effect.void);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });
const make = Effect.gen(function* () {
  const reviews = yield* Reviews.ReviewStore;
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const store = yield* Store.SecretPreparationStore;
  const guards = yield* Guard.CredentialGuard;
  const scanner = yield* Process.ScannerProcess;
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
      const own =
        artifact.kind !== "source" &&
        (yield* reviews.listObservations(job.id)).some(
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
    observation: Pick<
      C.SecretPreparationObservationV1,
      "origin" | "rawDigest" | "state" | "reasons"
    >,
    job: C.ReviewJob,
    task: C.RoleTask | null,
  ) {
    const origin = observation.origin;
    if (origin.kind === "task-text") {
      if (!task || origin.taskId !== task.id || !Store.transientField(origin.field))
        return yield* error("task-text-origin-mismatch");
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
        // Same bounds as ModelInput's open path: engine-owned guidance and validated hypotheses.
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
        // Leads are prepared text. A secret in a message is masked; the alert is not a finding.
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
  const open = Effect.fn("SecretPreparationFactory.open")(function* (
    input: C.ReviewJob,
    selected: LegacyPreparationConfiguration | FrozenPreparationConfiguration,
  ) {
    const job = yield* reviews.get(input.id);
    const profile = yield* configuration.getProfile(
      input.input.profileId,
      input.input.profileVersion,
    );
    if (
      !job ||
      !profile ||
      !same(job.profile, input.profile) ||
      !same(job.input, input.input) ||
      !same(profile.value.profile, input.profile) ||
      job.snapshotId !== input.snapshotId ||
      job.baseSnapshotId !== input.baseSnapshotId
    )
      return yield* error("job-profile-mismatch");
    const execution = yield* configuration.getExecution(profile.value.executionId);
    if (!execution) return yield* error("execution-missing");
    if (selected.kind === "legacy-unprepared") {
      if ("schemaVersion" in execution.value || selected.executionId !== execution.value.id)
        return yield* error("legacy-execution-mismatch");
      const finalize = (_task: C.RoleTask, _id: C.ConnectionId, body: C.JsonObject) =>
        Effect.gen(function* () {
          const frozen = Guard.freezeBody(body),
            serializedBody = JSON.stringify(frozen);
          if (Buffer.byteLength(serializedBody) > 1024 * 1024)
            return yield* error("body-over-1mib");
          return {
            body: frozen,
            serializedBody,
            bodyDigest: hash(serializedBody),
            observationIds: [],
          };
        });
      return SecretPreparation.of({
        mode: "legacy-unprepared",
        prepare: () => Effect.fail(error("legacy-prepare-unsupported")),
        readView: () => Effect.fail(error("legacy-read-view-unsupported")),
        summary: () => store.summary(job.id),
        registerSelected: () => Effect.fail(error("legacy-register-unsupported")),
        assertNoKnownValue: () => Effect.void,
        sealOutput: () => Effect.fail(error("legacy-seal-output-unsupported")),
        finalizeProviderBody: finalize,
        sealProviderRequest: (task, _selection, id, body) => finalize(task, id, body),
        close: () => Effect.void,
      });
    }
    if (
      !("schemaVersion" in execution.value) ||
      !same(selected.selection, execution.value.secretPreparation) ||
      !same(
        { configurationDigest: selected.configurationDigest, policyDigest: selected.policyDigest },
        Store.preparationDigests(execution.value),
      )
    )
      return yield* error("selection-digest-mismatch");
    const frozen = structuredClone(selected);
    if (frozen.availability.state === "qualified-host") {
      if (
        frozen.selection.mode !== "trusted-static-host-v1" ||
        frozen.availability.installation.id !== frozen.selection.installationId ||
        frozen.availability.rules.id !== frozen.selection.rulesId
      )
        return yield* error("qualified-host-mismatch");
      yield* validateQualifiedDeclaration({
        installation: frozen.availability.installation,
        rules: frozen.availability.rules,
      });
    } else if (
      frozen.selection.mode === "managed-container-v1" &&
      frozen.availability.reason !== "managed-preparation-unavailable"
    )
      return yield* error("managed-availability-mismatch");
    const guard = yield* guards.open(job);
    const mutex = yield* Semaphore.make(1);
    const limits = Reviews.effectiveLimits(job);
    let remaining = Math.min(job.input.mode === "automatic" ? 10000 : 30000, limits.preparationMs);
    let vocabularyLimited = false,
      requiresPreparationRefresh = false,
      revisionPending = false;
    let closed = false,
      totalBytes = 0,
      spanCount = 0;
    let generation: string | null = null;
    // Admission is bounded by distinct content, not by how many origins name the same bytes.
    const admitted = new Map<string, number>();
    const scans = new Map<
      string,
      {
        readonly reason: C.PreparationReason | null;
        readonly spans: ReadonlyArray<C.SecretSpan>;
        readonly values: ReadonlyArray<{ readonly value: string; readonly ruleId: string }>;
        readonly process: C.SecretPreparationObservationV1["process"];
      }
    >();
    const vocabulary = new Map<string, string>();
    interface Entry {
      readonly material: SecretMaterial;
      readonly taskId: C.TaskId;
      readonly window: PreparationWindow;
      readonly observation: C.SecretPreparationObservationV1;
      readonly result: C.PreparedMaterial;
      readonly usable: boolean;
    }
    // A prepared result belongs to the task window that admitted it. Two tasks may prepare the
    // same bytes under the same origin, so the material id alone cannot key the map: replacing one
    // task's result must not unseat the other's read view.
    const entryKey = (taskId: C.TaskId, materialId: string) => `${taskId}\u0000${materialId}`;
    const entries = new Map<string, Entry>();
    const propagatedSpans = (bytes: Uint8Array) => {
      let spans: ReadonlyArray<C.SecretSpan> = [];
      for (const [value, ruleId] of vocabulary) {
        spans = Guard.unionSpans([
          ...spans,
          ...Guard.exactSpans(bytes, value, "detected-value", ruleId),
        ]);
        if (spans.length > 4096) break;
      }
      return spans;
    };
    const admission = Effect.fnUntraced(function* (window: PreparationWindow) {
      const current = yield* reviews.get(job.id);
      const task = (yield* reviews.listTasks(job.id)).find((entry) => entry.id === window.taskId);
      const events = yield* reviews.events(job.id);
      const accepted = events.find(
        (event) => event.sequence === 1 && event.type === "review.accepted",
      );
      const dispatches = events.filter(
        (event) => event.type === "task.dispatch" && event.payload.taskId === window.taskId,
      );
      const dispatch = dispatches.length === 1 ? dispatches[0] : undefined;
      const attempt = (yield* reviews.listAttempts(job.id)).find(
        (attempt) => attempt.id === dispatch?.payload.attemptId,
      );
      if (closed || !current || current.state !== "running" || current.cancellationReason !== null)
        return yield* error("admission-job-not-running");
      if (
        !task ||
        task.snapshotId !== job.snapshotId ||
        !accepted ||
        !dispatch ||
        !attempt ||
        attempt.taskId !== task.id ||
        attempt.requestDigest !== hash(canonical(task)) ||
        dispatch.payload.role !== task.role ||
        dispatch.payload.handler !== "dispatch" ||
        dispatch.payload.intentId !== `task:${task.id}`
      )
        return yield* error("admission-dispatch-mismatch");
      if (
        !["planned", "running"].includes(attempt.state) ||
        events.some(
          (event) =>
            ["task.completed", "task.failed", "task.cancelled"].includes(event.type) &&
            event.payload.taskId === task.id,
        )
      )
        return yield* error("admission-task-ended");
      const jobDeadline = Date.parse(accepted.at) + limits.jobMs;
      const taskDeadline = Reviews.taskDeadline(task, dispatch, limits.taskMs);
      if (
        ![
          window.taskDeadline,
          window.jobDeadline,
          window.preparationDeadline,
          jobDeadline,
          taskDeadline,
        ].every((value) => Number.isSafeInteger(value) && value >= 0) ||
        window.jobDeadline > jobDeadline ||
        window.taskDeadline > taskDeadline
      )
        return yield* error("admission-deadline-invalid");
      return {
        task,
        jobDeadline: Math.min(jobDeadline, window.jobDeadline),
        taskDeadline: Math.min(taskDeadline, window.taskDeadline),
      };
    });
    const limitations: C.PreparationLimitation[] = [
      ...(frozen.availability.state === "qualified-host" &&
      isSourceReviewQualifiedDeclaration(frozen.availability)
        ? []
        : ["physical-qualification-unverified" as const]),
      "detection-may-miss-secrets",
      "stdin-fragment-context",
      "all-exact-match-occurrences",
      "propagated-detected-values",
      ...(frozen.selection.mode === "trusted-static-host-v1"
        ? ["trusted-host-unconfined" as const, "network-not-enforced" as const]
        : []),
    ];
    const commit = Effect.fnUntraced(function* (
      material: SecretMaterial,
      window: PreparationWindow,
      rawDigest: string,
      spans: ReadonlyArray<C.SecretSpan>,
      scannerInputDigest: string | null,
      process: C.SecretPreparationObservationV1["process"],
      reason: C.PreparationReason | null,
      usable = false,
      initiatingTaskId = window.taskId,
    ) {
      if (spanCount + spans.length > 4096) return yield* error("span-limit");
      const id = observationId(`preparation-${NodeCrypto.randomUUID()}`);
      const state = reason === null ? ("prepared" as const) : ("withheld" as const);
      const text =
        reason === null
          ? Buffer.from(Guard.maskBytes(material.bytes, spans)).toString("utf8")
          : null;
      const available = frozen.availability.state === "qualified-host" ? frozen.availability : null;
      const observation: C.SecretPreparationObservationV1 = {
        schemaVersion: 1,
        id,
        reviewId: job.id,
        taskId: window.taskId,
        materialId: material.id,
        origin: material.origin,
        rawDigest,
        originalBytes: material.bytes.length,
        scannerInputDigest,
        viewArtifactId: artifactId(`secret-preparation-view-${id}`),
        viewDigest: text === null ? null : hash(text),
        state,
        selection: frozen.selection,
        configurationDigest: frozen.configurationDigest,
        policyDigest: frozen.policyDigest,
        provenance: {
          installationId: available?.installation.id ?? null,
          protocolId: available?.installation.protocolId ?? null,
          toolSourceRef: available?.installation.toolSourceRef ?? null,
          toolVersion: available?.installation.actualVersion ?? null,
          executableDigest: available?.installation.executable.sha256 ?? null,
          rulesId: frozen.selection.rulesId,
          rulesDigest: available?.rules.rules.sha256 ?? null,
          imageDigest: null,
          containment: available ? "trusted-host-unconfined" : "unavailable",
          network: available ? "not-requested-not-enforced" : "unavailable",
          qualificationEvidenceId: available?.installation.qualificationEvidenceId ?? null,
        },
        process,
        spans,
        mapping: scannerInputDigest === null ? "none" : "all_exact_match_occurrences",
        reasons: reason === null ? [] : [reason],
        limitations: [...limitations, ...(reason === null ? [] : ["scope-withheld" as const])],
      };
      const view: C.SecretPreparationViewV1 = {
        schemaVersion: 1,
        reviewId: job.id,
        observationId: id,
        origin: material.origin,
        rawDigest,
        scannerInputDigest,
        viewDigest: observation.viewDigest,
        text,
        state,
        reasons: observation.reasons,
        limitations: observation.limitations,
      };
      const previous = entries.get(entryKey(window.taskId, material.id));
      const result = yield* material.origin.kind === "task-text"
        ? previous && initiatingTaskId !== window.taskId
          ? store.reviseTransient(
              previous.observation.id,
              observation,
              view,
              material.bytes,
              initiatingTaskId,
            )
          : store.commitTransient(observation, view, material.bytes)
        : store.commit(observation, view);
      spanCount += spans.length;
      entries.set(entryKey(window.taskId, material.id), {
        material: { ...material, bytes: material.bytes.slice() },
        window,
        taskId: window.taskId,
        observation,
        result: structuredClone(result),
        usable: reason === null && usable,
      });
      return result;
    });
    const invalidate = Effect.fnUntraced(function* (
      initiatingTaskId: C.TaskId,
      reason: C.PreparationReason = "structure-conflict",
    ) {
      for (const entry of entries.values())
        if (entry.observation.state === "prepared")
          yield* commit(
            entry.material,
            entry.window,
            entry.observation.rawDigest,
            entry.observation.spans,
            entry.observation.scannerInputDigest,
            entry.observation.process,
            reason,
            false,
            initiatingTaskId,
          );
    });
    const latchVocabulary = Effect.fnUntraced(function* (initiatingTaskId: C.TaskId) {
      vocabularyLimited = true;
      yield* guard.close();
      yield* invalidate(initiatingTaskId, "vocabulary-limit");
    });
    const checkVocabulary = Effect.fnUntraced(function* (
      bytes: number,
      initiatingTaskId: C.TaskId,
    ) {
      if (
        [...vocabulary.keys()].reduce((total, value) => total + Buffer.byteLength(value), 0) +
          bytes >
        1024 * 1024
      ) {
        yield* latchVocabulary(initiatingTaskId);
        return yield* error("vocabulary-limit");
      }
    });
    const prepare = (
      supplied: SecretMaterial,
      window: PreparationWindow,
      signal: AbortSignal,
      inputOwned: InputChildSink,
    ) =>
      Effect.gen(function* () {
        if (!(supplied.bytes instanceof Uint8Array) || supplied.bytes.byteLength > 4 * 1024 * 1024)
          return yield* error("material-over-4mib");
        const origin = yield* decode(C.PreparationOriginV1, supplied.origin);
        const captured = { ...window };
        const material = {
          ...supplied,
          origin,
          bytes: supplied.bytes.slice(),
        };
        // Deadlines start once this preparation holds the lock, not while it waits behind other scans.
        let admittedAt = 0;
        return yield* mutex.withPermit(
          Effect.gen(function* () {
            admittedAt = yield* Clock.currentTimeMillis;
            const { task, taskDeadline, jobDeadline } = yield* admission(captured);
            const rawDigest = hash(material.bytes);
            if (
              material.reviewId !== job.id ||
              material.id !== materialIdFor(job.id, material.origin, rawDigest)
            )
              return yield* error("material-identity-mismatch");
            const original = yield* originBytes(
              {
                origin: material.origin,
                rawDigest,
                state: "withheld",
                reasons: ["unsupported-artifact", "unsupported-content"],
              },
              job,
              task,
            );
            if (
              original.bytes !== null &&
              !Buffer.from(original.bytes).equals(Buffer.from(material.bytes))
            )
              return yield* error("material-original-mismatch");
            // Store ceilings cannot admit an extra unit as an observation either; reject before acquiring credentials.
            // Identical bytes under a different origin are one admitted unit, so provenance alone
            // cannot exhaust the ceiling.
            if (
              !admitted.has(rawDigest) &&
              (admitted.size >= 256 || totalBytes + material.bytes.length > 4 * 1024 * 1024)
            )
              return yield* error("admission-limit");
            if (!admitted.has(rawDigest)) {
              admitted.set(rawDigest, material.bytes.length);
              totalBytes += material.bytes.length;
            }
            let reason: C.PreparationReason | null = null;
            const emptyProcess: C.SecretPreparationObservationV1["process"] = {
              exitCode: null,
              termination: "not-started",
              stdoutBytes: 0,
              stderrBytes: 0,
              truncated: false,
            };
            const deadline = Math.min(
              captured.preparationDeadline,
              taskDeadline,
              jobDeadline,
              admittedAt + task.remaining.preparationMs,
            );
            if (signal.aborted) reason = "cancelled";
            else if ((yield* Clock.currentTimeMillis) >= deadline) reason = "time-limit";
            else if (vocabularyLimited) reason = "vocabulary-limit";
            else if (original.unsupported) reason = "unsupported-artifact";
            else if (material.bytes.length > 65536) reason = "unit-limit";
            else if (
              (original.text !== null &&
                Buffer.from(material.bytes).toString("utf8") !== original.text) ||
              !Buffer.from(material.bytes).equals(
                Buffer.from(Buffer.from(material.bytes).toString("utf8")),
              ) ||
              material.bytes.includes(0)
            )
              reason = "invalid-utf8";
            else if (
              Buffer.from(material.bytes)
                .toString("utf8")
                .split(/\r?\n/)
                .some((line) => Buffer.byteLength(line) > 32768)
            )
              reason = "line-limit";
            else if (frozen.availability.state === "unavailable")
              reason = frozen.availability.reason;
            if (reason !== null)
              return yield* commit(material, captured, rawDigest, [], null, emptyProcess, reason);
            const beforeGuard = yield* Clock.currentTimeMillis;
            const guarded = yield* Effect.raceFirst(
              Effect.result(guard.mask(material)).pipe(
                Effect.map((result) => ({ kind: "masked" as const, result })),
              ),
              Effect.raceFirst(
                cancelled(signal).pipe(Effect.as("cancelled" as const)),
                Effect.sleep(Math.max(0, deadline - beforeGuard)).pipe(
                  Effect.as("time-limit" as const),
                ),
              ).pipe(Effect.map((reason) => ({ kind: "stopped" as const, reason }))),
            );
            if (guarded.kind === "stopped")
              return yield* commit(
                material,
                captured,
                rawDigest,
                [],
                null,
                emptyProcess,
                guarded.reason,
              );
            const masked = guarded.result;
            if (masked._tag === "Failure") {
              const cause = masked.failure;
              if (cause.code === "PREPARATION_VOCABULARY_LIMIT") yield* latchVocabulary(task.id);
              return yield* commit(
                material,
                captured,
                rawDigest,
                [],
                null,
                emptyProcess,
                cause.code === "PREPARATION_VOCABULARY_LIMIT"
                  ? "vocabulary-limit"
                  : cause.code === "PREPARATION_SPAN_LIMIT"
                    ? "span-limit"
                    : "credential-guard-unavailable",
              );
            }
            if (
              [...vocabulary.keys()].reduce((total, value) => total + Buffer.byteLength(value), 0) +
                masked.success.vocabularyBytes >
              1024 * 1024
            ) {
              yield* latchVocabulary(task.id);
              return yield* commit(
                material,
                captured,
                rawDigest,
                [],
                null,
                emptyProcess,
                "vocabulary-limit",
              );
            }
            if (generation !== null && generation !== masked.success.generationId) {
              requiresPreparationRefresh = true;
              yield* invalidate(task.id);
            }
            generation = masked.success.generationId;
            requiresPreparationRefresh = false;
            const prior = entries.get(entryKey(task.id, material.id));
            if (
              prior?.taskId === task.id &&
              prior.usable &&
              prior.observation.state === "prepared" &&
              !revisionPending &&
              !vocabularyLimited &&
              Buffer.from(prior.material.bytes).equals(Buffer.from(material.bytes)) &&
              same(prior.material.origin, material.origin) &&
              Buffer.from(Guard.maskBytes(material.bytes, prior.observation.spans)).equals(
                Buffer.from(
                  Guard.maskBytes(
                    material.bytes,
                    Guard.unionSpans([
                      ...prior.observation.spans,
                      ...masked.success.spans,
                      ...propagatedSpans(material.bytes),
                    ]),
                  ),
                ),
              )
            ) {
              yield* admission(prior.window);
              yield* store.get(job.id, prior.result.observationId);
              const current = yield* admission(captured);
              const original = yield* admission(prior.window);
              if (
                signal.aborted ||
                (yield* Clock.currentTimeMillis) >=
                  Math.min(
                    deadline,
                    current.taskDeadline,
                    current.jobDeadline,
                    original.taskDeadline,
                    original.jobDeadline,
                  )
              )
                return yield* error("cached-view-stale");
              return structuredClone(prior.result);
            }
            const availability = frozen.availability;
            if (availability.state !== "qualified-host")
              return yield* error("availability-not-qualified");
            const scannerInputDigest = hash(masked.success.bytes);
            let parsed: {
              readonly reason: C.PreparationReason | null;
              readonly spans: ReadonlyArray<C.SecretSpan>;
              readonly values: ReadonlyArray<{ readonly value: string; readonly ruleId: string }>;
            };
            let process: C.SecretPreparationObservationV1["process"];
            // The scanner is deterministic for one input under this job's fixed rules, and its input is
            // already masked with the current detected-value vocabulary, so a new detection changes the
            // input and forces a fresh scan. Reusing an exact repeat keeps resent provider history from
            // draining the job's scanner budget; each origin still records its own observation.
            const cachedScan = scans.get(scannerInputDigest);
            if (cachedScan) {
              parsed = cachedScan;
              process = cachedScan.process;
            } else {
              // Exhaustion prevents new scanner work, not reuse of a completed scan or view.
              // The guard above still rechecks the current credential/detected-value vocabulary,
              // and every path remains bounded by the preparation, task and job deadlines.
              if (remaining <= 0)
                return yield* commit(
                  material,
                  captured,
                  rawDigest,
                  [],
                  null,
                  emptyProcess,
                  "time-limit",
                );
              const scanStartedAt = yield* Clock.currentTimeMillis;
              const scanned = yield* scanner
                .run(
                  {
                    reviewId: job.id,
                    taskId: task.id,
                    installation: availability.installation,
                    rules: availability.rules,
                    input: masked.success.bytes,
                    deadline: Math.min(deadline, admittedAt + 2000, scanStartedAt + remaining),
                  },
                  signal,
                  inputOwned,
                )
                .pipe(
                  Effect.mapError(() => error("scanner-run-failed")),
                  // The job budget bounds scanner execution, not this engine's own bookkeeping.
                  Effect.ensuring(
                    Effect.gen(function* () {
                      remaining = Math.max(
                        0,
                        remaining - Math.max(0, (yield* Clock.currentTimeMillis) - scanStartedAt),
                      );
                    }),
                  ),
                );
              parsed =
                scanned.reason !== null || scanned.report === null
                  ? {
                      reason: scanned.reason ?? ("invalid-report" as const),
                      spans: [],
                      values: [],
                    }
                  : yield* parseReport(
                      scanned.report,
                      scanned.exitCode,
                      new Set(availability.rules.descriptors.map((rule) => rule.id)),
                      masked.success.bytes,
                    ).pipe(
                      Effect.catch(() =>
                        Effect.succeed({
                          reason: "invalid-report" as const,
                          spans: [],
                          values: [],
                        }),
                      ),
                    );
              process = {
                exitCode: scanned.exitCode,
                termination: scanned.termination,
                stdoutBytes: scanned.stdoutBytes,
                stderrBytes: scanned.stderrBytes,
                truncated: scanned.truncated,
              };
              // Only a completed, parsed scan is reusable; timeouts and failures are retried.
              if (parsed.reason === null) scans.set(scannerInputDigest, { ...parsed, process });
            }
            reason = parsed.reason;
            if (reason === null) {
              const additions = new Map(vocabulary);
              for (const detected of parsed.values) additions.set(detected.value, detected.ruleId);
              if (
                [...additions.keys()].reduce(
                  (total, value) => total + Buffer.byteLength(value),
                  0,
                ) +
                  masked.success.vocabularyBytes >
                1024 * 1024
              ) {
                reason = "vocabulary-limit";
                yield* latchVocabulary(task.id);
              } else {
                if (additions.size !== vocabulary.size) revisionPending = true;
                for (const [value, ruleId] of additions) vocabulary.set(value, ruleId);
              }
            }
            const propagated = propagatedSpans(material.bytes);
            let spans = Guard.unionSpans([...masked.success.spans, ...parsed.spans, ...propagated]);
            if (spans.length + spanCount > 4096) {
              reason = "span-limit";
              spans = masked.success.spans;
            }
            // Newly detected values create fresh immutable revisions; old view IDs can no longer be consumed.
            if (reason === null)
              for (const entry of entries.values())
                if (entry.observation.state === "prepared" && entry.material.id !== material.id) {
                  const changed = Guard.unionSpans([
                    ...entry.observation.spans,
                    ...propagatedSpans(entry.material.bytes),
                  ]);
                  if (!same(changed, entry.observation.spans))
                    yield* commit(
                      entry.material,
                      entry.window,
                      entry.observation.rawDigest,
                      changed,
                      entry.observation.scannerInputDigest,
                      entry.observation.process,
                      null,
                      entry.usable,
                      task.id,
                    );
                }
            if ((yield* Effect.result(admission(captured)))._tag === "Failure")
              reason = "closed-review";
            if (signal.aborted || (yield* Clock.currentTimeMillis) >= deadline)
              reason = signal.aborted ? "cancelled" : "time-limit";
            const result = yield* commit(
              material,
              captured,
              rawDigest,
              spans,
              scannerInputDigest,
              process,
              reason,
            );
            if (result.state === "prepared") {
              // Keep the admission check's own fixed reason so a lost admission says why.
              yield* admission(captured);
              if ((yield* Clock.currentTimeMillis) >= deadline)
                return yield* error("prepared-after-deadline");
              if (signal.aborted) return yield* error("prepared-after-abort");
            }
            if (result.state === "prepared") {
              const current = entries.get(entryKey(task.id, material.id))!;
              entries.set(entryKey(task.id, material.id), { ...current, usable: true });
              revisionPending = false;
            }
            return result;
          }),
        );
      });
    const preScan = (
      materials: ReadonlyArray<SecretMaterial>,
      window: PreparationWindow,
      signal: AbortSignal,
      inputOwned: InputChildSink,
    ) =>
      mutex.withPermit(
        Effect.gen(function* () {
          if (
            materials.length < 2 ||
            frozen.availability.state !== "qualified-host" ||
            signal.aborted ||
            vocabularyLimited ||
            remaining <= 0
          )
            return;
          const checked = yield* admission(window).pipe(Effect.result);
          if (checked._tag === "Failure") return;
          const { task, taskDeadline, jobDeadline } = checked.success;
          const captured = structuredClone(window);
          const admittedAt = yield* Clock.currentTimeMillis;
          const deadline = Math.min(
            captured.preparationDeadline,
            taskDeadline,
            jobDeadline,
            admittedAt + task.remaining.preparationMs,
          );
          if (admittedAt >= deadline) return;

          const candidates: Array<{ readonly digest: string; readonly bytes: Uint8Array }> = [];
          const seenDigests = new Set<string>();
          for (const material of materials) {
            if (signal.aborted || (yield* Clock.currentTimeMillis) >= deadline) return;
            if (
              material.bytes.length === 0 ||
              material.bytes.length > 65536 ||
              material.bytes.includes(0)
            )
              continue;
            const decodedText = Buffer.from(material.bytes).toString("utf8");
            if (!Buffer.from(material.bytes).equals(Buffer.from(decodedText))) continue;
            if (decodedText.split(/\r?\n/).some((line) => Buffer.byteLength(line) > 32768))
              continue;

            const beforeGuard = yield* Clock.currentTimeMillis;
            const guarded = yield* Effect.raceFirst(
              Effect.result(guard.mask(material)).pipe(
                Effect.map((result) => ({ kind: "masked" as const, result })),
              ),
              Effect.raceFirst(
                cancelled(signal).pipe(Effect.as("cancelled" as const)),
                Effect.sleep(Math.max(0, deadline - beforeGuard)).pipe(
                  Effect.as("time-limit" as const),
                ),
              ).pipe(Effect.map((reason) => ({ kind: "stopped" as const, reason }))),
            );
            if (guarded.kind === "stopped") return;
            if (guarded.result._tag === "Failure") continue;
            const masked = guarded.result.success;
            // Let prepare() handle generation changes and task entry invalidation itself.
            if (generation !== null && generation !== masked.generationId) return;
            if (masked.bytes.length === 0 || masked.bytes.length > 65536) continue;
            const digest = hash(masked.bytes);
            if (scans.has(digest) || seenDigests.has(digest)) continue;
            seenDigests.add(digest);
            candidates.push({ digest, bytes: masked.bytes });
          }

          const separator = Buffer.from("\n\n");
          const maxBatchBytes = 49_152;
          const batches: Array<Array<{ readonly digest: string; readonly bytes: Uint8Array }>> = [];
          let current: Array<{ readonly digest: string; readonly bytes: Uint8Array }> = [];
          let currentBytes = 0;
          for (const item of candidates) {
            const extra = item.bytes.length + (current.length > 0 ? separator.length : 0);
            if (current.length > 0 && currentBytes + extra > maxBatchBytes) {
              batches.push(current);
              current = [item];
              currentBytes = item.bytes.length;
            } else {
              current.push(item);
              currentBytes += extra;
            }
          }
          if (current.length > 0) batches.push(current);

          for (const batch of batches) {
            if (batch.length < 2) continue;
            if (remaining <= 0 || signal.aborted) break;
            const availability = frozen.availability;
            if (availability.state !== "qualified-host") return;
            const scanStartedAt = yield* Clock.currentTimeMillis;
            if (scanStartedAt >= deadline) break;

            const joined: Uint8Array[] = [];
            batch.forEach((item, index) => {
              if (index > 0) joined.push(separator);
              joined.push(item.bytes);
            });
            const combined = Buffer.concat(joined);
            const scannedResult = yield* scanner
              .run(
                {
                  reviewId: job.id,
                  taskId: task.id,
                  installation: availability.installation,
                  rules: availability.rules,
                  input: combined,
                  deadline: Math.min(deadline, scanStartedAt + 2000, scanStartedAt + remaining),
                },
                signal,
                inputOwned,
              )
              .pipe(
                Effect.result,
                Effect.ensuring(
                  Effect.gen(function* () {
                    remaining = Math.max(
                      0,
                      remaining - Math.max(0, (yield* Clock.currentTimeMillis) - scanStartedAt),
                    );
                  }),
                ),
              );
            if (scannedResult._tag === "Failure") continue;
            const scanned = scannedResult.success;
            if (scanned.reason !== null || scanned.report === null) continue;
            const parsedResult = yield* parseReport(
              scanned.report,
              scanned.exitCode,
              new Set(availability.rules.descriptors.map((rule) => rule.id)),
              combined,
            ).pipe(Effect.result);
            if (parsedResult._tag === "Failure") continue;
            const parsed = parsedResult.success;
            // Clean-only fast path: any finding or error leaves items uncached so prepare() scans individually.
            if (parsed.reason !== null || parsed.spans.length > 0 || parsed.values.length > 0)
              continue;
            const process: C.SecretPreparationObservationV1["process"] = {
              exitCode: scanned.exitCode,
              termination: scanned.termination,
              stdoutBytes: scanned.stdoutBytes,
              stderrBytes: scanned.stderrBytes,
              truncated: scanned.truncated,
            };
            for (const item of batch) {
              scans.set(item.digest, {
                reason: null,
                spans: [],
                values: [],
                process,
              });
            }
          }
        }),
      );
    const readView = (material: C.PreparedMaterial) =>
      mutex.withPermit(
        Effect.gen(function* () {
          if (
            closed ||
            (material.state === "prepared" &&
              (vocabularyLimited || requiresPreparationRefresh || revisionPending))
          )
            return yield* error("read-view-blocked");
          const entry = [...entries.values()].find(
            (entry) => entry.result.observationId === material.observationId,
          );
          if (
            !entry ||
            !same(entry.result, material) ||
            (material.state === "prepared" && !entry.usable)
          )
            return yield* error("read-view-entry-invalid");
          const bounds = yield* admission(entry.window);
          if ((yield* Clock.currentTimeMillis) >= Math.min(bounds.taskDeadline, bounds.jobDeadline))
            return yield* error("read-view-expired");
          const record = yield* store.get(job.id, material.observationId);
          if (!record.view) return yield* error("read-view-missing");
          yield* originBytes(entry.observation, job, bounds.task);
          const current = yield* admission(entry.window);
          if (
            (yield* Clock.currentTimeMillis) >= Math.min(current.taskDeadline, current.jobDeadline)
          )
            return yield* error("read-view-expired");
          return record.view;
        }),
      );
    const admitTaskNow = Effect.fnUntraced(function* (task: C.RoleTask) {
      const events = yield* reviews.events(job.id);
      const accepted = events.find(
        (event) => event.sequence === 1 && event.type === "review.accepted",
      );
      const dispatches = events.filter(
        (event) => event.type === "task.dispatch" && event.payload.taskId === task.id,
      );
      if (!accepted || dispatches.length !== 1 || task.reviewId !== job.id)
        return yield* error("admission-dispatch-mismatch");
      const window = {
        taskId: task.id,
        jobDeadline: Date.parse(accepted.at) + limits.jobMs,
        taskDeadline: Reviews.taskDeadline(task, dispatches[0]!, limits.taskMs),
        preparationDeadline: Number.MAX_SAFE_INTEGER,
      };
      const bounds = yield* admission(window);
      if ((yield* Clock.currentTimeMillis) >= Math.min(bounds.taskDeadline, bounds.jobDeadline))
        return yield* error("admission-expired");
    });
    const registerSelected = (task: C.RoleTask, id: C.ConnectionId, actual: string) =>
      mutex.withPermit(
        Effect.gen(function* () {
          if (closed || vocabularyLimited || requiresPreparationRefresh || revisionPending)
            return yield* error("register-selected-blocked");
          yield* admitTaskNow(task);
          const selected = yield* Effect.result(guard.registerSelected(task, id, actual));
          if (selected._tag === "Failure") {
            if (selected.failure.code === "PREPARATION_VOCABULARY_LIMIT")
              yield* latchVocabulary(task.id);
            return yield* error("credential-registration-failed");
          }
          yield* checkVocabulary(selected.success.vocabularyBytes, task.id);
          const next = selected.success.generationId;
          if (generation !== null && next !== generation) {
            requiresPreparationRefresh = true;
            generation = next;
            yield* invalidate(task.id);
            return yield* error("generation-changed");
          }
          generation = next;
        }),
      );
    const assertNoDetectedValue = Effect.fnUntraced(function* (
      body: C.JsonObject,
      serializedBody: string,
    ) {
      const texts: string[] = [serializedBody];
      const visit = (value: unknown): void => {
        if (typeof value === "string") texts.push(value);
        else if (Array.isArray(value)) value.forEach(visit);
        else if (value !== null && typeof value === "object")
          for (const [key, child] of Object.entries(value)) {
            texts.push(key);
            visit(child);
          }
      };
      visit(body);
      for (const value of vocabulary.keys()) {
        const escaped = JSON.stringify(value).slice(1, -1);
        if (texts.some((text) => text.includes(value) || text.includes(escaped)))
          return yield* error("detected-value-reflection");
      }
    });
    const finalizeProtected = (
      task: C.RoleTask,
      id: C.ConnectionId,
      body: C.JsonObject,
      actual: string,
    ) =>
      Effect.gen(function* () {
        if (closed || vocabularyLimited || requiresPreparationRefresh || revisionPending)
          return yield* error("finalize-blocked");
        const originals = [...entries.values()].filter((entry) => entry.taskId === task.id);
        for (const entry of originals) {
          if (entry.observation.state === "prepared" && !entry.usable)
            return yield* error("finalize-entry-unusable");
          const bounds = yield* admission(entry.window);
          if ((yield* Clock.currentTimeMillis) >= Math.min(bounds.taskDeadline, bounds.jobDeadline))
            return yield* error("finalize-expired");
          yield* originBytes(entry.observation, job, bounds.task);
        }
        const finalized = yield* Effect.result(guard.finalizeProviderBody(task, id, body, actual));
        if (finalized._tag === "Failure") {
          if (finalized.failure.code === "PREPARATION_VOCABULARY_LIMIT")
            yield* latchVocabulary(task.id);
          return yield* error("provider-body-finalize-failed");
        }
        const result = finalized.success;
        yield* checkVocabulary(result.vocabularyBytes, task.id);
        if (result.generationId !== generation) {
          requiresPreparationRefresh = true;
          generation = result.generationId;
          yield* invalidate(task.id);
          return yield* error("generation-changed");
        }
        yield* assertNoDetectedValue(result.body, result.serializedBody);
        if (closed || vocabularyLimited || requiresPreparationRefresh || revisionPending)
          return yield* error("finalize-blocked");
        let deadline = Number.MAX_SAFE_INTEGER;
        for (const entry of originals) {
          const current = yield* admission(entry.window);
          deadline = Math.min(deadline, current.taskDeadline, current.jobDeadline);
          yield* originBytes(entry.observation, job, current.task);
        }
        yield* admitTaskNow(task);
        if ((yield* Clock.currentTimeMillis) >= deadline) return yield* error("finalize-expired");
        return {
          body: result.body,
          serializedBody: result.serializedBody,
          bodyDigest: result.bodyDigest,
          observationIds: originals.map((entry) => entry.result.observationId),
        };
      });
    const finalizeProviderBody = (
      task: C.RoleTask,
      id: C.ConnectionId,
      body: C.JsonObject,
      actual: string,
    ) =>
      Effect.gen(function* () {
        yield* registerSelected(task, id, actual);
        return yield* mutex.withPermit(finalizeProtected(task, id, body, actual));
      });
    const sealProviderRequest = (
      task: C.RoleTask,
      selection: C.DirectPreparationSelection,
      id: C.ConnectionId,
      body: C.JsonObject,
      actual: string,
    ) =>
      Effect.gen(function* () {
        yield* registerSelected(task, id, actual);
        return yield* mutex.withPermit(
          Effect.gen(function* () {
            const connection = yield* configuration.getConnection(id);
            const original = connection?.value;
            const expected =
              original?.kind === "openai-responses"
                ? "responses"
                : original?.kind === "anthropic-messages"
                  ? "messages"
                  : original?.kind === "chat-completions"
                    ? original.dialect
                    : null;
            if (selection !== expected) return yield* error("provider-selection-mismatch");
            if (
              body.model !== task.route.model ||
              (original?.kind === "chat-completions" &&
                original.dialect === "openrouter-strict-v1" &&
                !same(body.provider, {
                  require_parameters: true,
                  allow_fallbacks: false,
                  ...(original.routing.selection === "only"
                    ? { only: [original.routing.providerSlug] }
                    : {}),
                }))
            )
              return yield* new C.ReviewError({
                code: "MODEL_INPUT_STRUCTURE_CONFLICT",
                message: "The prepared request cannot preserve its required structure.",
                field: null,
                retry: "none",
              });
            yield* assertNoDetectedValue(body, JSON.stringify(body)).pipe(
              Effect.mapError(
                () =>
                  new C.ReviewError({
                    code: "MODEL_INPUT_STRUCTURE_CONFLICT",
                    message: "The prepared request cannot preserve its required structure.",
                    field: null,
                    retry: "none",
                  }),
              ),
            );
            const finalized = yield* finalizeProtected(task, id, body, actual);
            yield* store.recordProviderBody({
              schemaVersion: 1,
              id: artifactId(`secret-preparation-body-${NodeCrypto.randomUUID()}`),
              reviewId: job.id,
              taskId: task.id,
              selection,
              selectedConnectionId: id,
              executionId: execution.value.id,
              configurationDigest: frozen.configurationDigest,
              policyDigest: frozen.policyDigest,
              bodyDigest: finalized.bodyDigest,
              serializedBytes: Buffer.byteLength(finalized.serializedBody),
              observationIds: finalized.observationIds,
            });
            // The information record confers no dispatch authority after an await.
            yield* admitTaskNow(task);
            if (closed || vocabularyLimited || requiresPreparationRefresh || revisionPending)
              return yield* error("seal-blocked");
            const current = yield* finalizeProtected(task, id, finalized.body, actual);
            if (
              current.serializedBody !== finalized.serializedBody ||
              current.bodyDigest !== finalized.bodyDigest
            )
              return yield* error("provider-body-changed");
            return finalized;
          }),
        );
      });
    return SecretPreparation.of({
      mode: "closed-model-text-v1",
      preScan,
      prepare,
      readView,
      summary: () => store.summary(job.id),
      registerSelected,
      assertNoKnownValue: (task, value) =>
        vocabularyLimited
          ? Effect.fail(error("vocabulary-limit"))
          : guard.assertNoKnownValue(task, value),
      sealOutput: (text, admit) =>
        mutex.withPermit(
          Effect.gen(function* () {
            if (closed || vocabularyLimited) return yield* error("seal-output-blocked");
            // Read the map now, after the scanner has returned, not when the scan started.
            const detected = [...vocabulary.keys()];
            const origin: C.PreparationOriginV1 = {
              kind: "requirement",
              requirementIndex: 0,
              field: "text",
            };
            const maskCredentials = (bytes: Uint8Array) =>
              Effect.gen(function* () {
                if (bytes.byteLength === 0) return bytes;
                // The guard refuses more than 65536 bytes. Overlap the windows so a
                // credential that crosses a boundary is still visible to one of them.
                const window = 60_000;
                const overlap = 2048;
                const output = Buffer.from(bytes);
                for (let start = 0; start < bytes.byteLength; start += window - overlap) {
                  const end = Math.min(bytes.byteLength, start + window);
                  const slice = bytes.subarray(start, end);
                  const masked = yield* guard.mask({
                    id: materialIdFor(job.id, origin, hash(slice)),
                    reviewId: job.id,
                    origin,
                    bytes: slice,
                  });
                  const piece = Buffer.from(masked.bytes);
                  for (let index = 0; index < piece.byteLength; index++) {
                    if (piece[index] !== slice[index]) output[start + index] = piece[index]!;
                  }
                }
                return output;
              });
            const maskProse = (value: string) =>
              Effect.gen(function* () {
                const secretsMasked = maskKnownText(value, detected);
                const bytes = yield* maskCredentials(Buffer.from(secretsMasked));
                return Buffer.from(bytes).toString("utf8");
              });
            const refuse = (value: string) =>
              Effect.gen(function* () {
                const masked = yield* maskProse(value);
                // A starred path or rule id would name something else. Drop it.
                return masked === value ? value : null;
              });
            const stdout = yield* maskProse(text.stdout);
            const stderr = yield* maskProse(text.stderr);
            const messages: string[] = [];
            for (const message of text.messages) messages.push(yield* maskProse(message));
            const errors: string[] = [];
            for (const item of text.errors) errors.push(yield* maskProse(item));
            const paths: (string | null)[] = [];
            for (const path of text.paths) paths.push(yield* refuse(path));
            const ruleIds: (string | null)[] = [];
            for (const ruleId of text.ruleIds) ruleIds.push(yield* refuse(ruleId));
            const visible = [
              stdout,
              stderr,
              ...messages,
              ...errors,
              ...paths.filter((path) => path !== null),
              ...ruleIds.filter((ruleId) => ruleId !== null),
            ].join("\n");
            const sealed = {
              stdout,
              stderr,
              messages,
              errors,
              paths,
              ruleIds,
              clean: !containsKnownSecret(visible, detected),
            } satisfies SealedText;
            // Still holding the preparation permit, so this write sees the same secrets.
            return yield* admit(sealed);
          }),
        ),
      finalizeProviderBody,
      sealProviderRequest,
      close: () =>
        mutex.withPermit(
          Effect.gen(function* () {
            closed = true;
            entries.clear();
            admitted.clear();
            scans.clear();
            vocabulary.clear();
            generation = null;
            yield* guard.close();
          }),
        ),
    });
  });
  return SecretPreparationFactory.of({ open });
});
export const layer = Layer.effect(SecretPreparationFactory, make);
