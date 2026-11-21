import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Source from "../SourceAccess.ts";
import * as Runner from "../runners/ReviewRunner.ts";
import * as Evidence from "../ManagedEvidence.ts";
import * as Result from "../worker/VitestResult.ts";
import { readTaskFocus } from "../TaskFocus.ts";
import * as Preparation from "./SecretPreparation.ts";
import * as ProviderBody from "./ProviderBody.ts";
import type { InputChildSink } from "./ScannerProcess.ts";
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodePublicSnapshot = Schema.decodeUnknownEffect(C.PublicSourceSnapshot);
const path = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024));
const denied = () =>
  Runner.error("TOOL_DENIED", "The tool proposal is not authorized for this review task.");
const object = (value: unknown): value is C.JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
export interface InputTaskWindow {
  readonly taskId: C.TaskId;
  readonly window: Preparation.PreparationWindow;
  readonly signal: AbortSignal;
  readonly inputOwned: InputChildSink;
}
export class ModelInput extends Context.Service<
  ModelInput,
  {
    readonly mode: "legacy-unprepared" | "closed-model-text-v1";
    readonly retain: <A>(
      task: C.RoleTask,
      operation: Effect.Effect<A, C.ReviewError>,
    ) => Effect.Effect<A, C.ReviewError>;
    readonly registerSelected: (
      task: C.RoleTask,
      id: C.ConnectionId,
      actual: string,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly context: (task: C.RoleTask) => Effect.Effect<C.JsonObject, C.ReviewError>;
    /** Bundled security guidance granted to this task, joined for instruction text. Optional so
     * existing test and legacy input ports keep their exact contract; production supplies it. */
    readonly securityGuidance?: (task: C.RoleTask) => Effect.Effect<string, C.ReviewError>;
    readonly source: (
      task: C.RoleTask,
      id: C.SnapshotId,
      path: string,
    ) => Effect.Effect<C.JsonObject, C.ReviewError>;
    readonly search: (
      task: C.RoleTask,
      id: C.SnapshotId,
      query: string,
    ) => Effect.Effect<C.JsonObject, C.ReviewError>;
    readonly projectArtifact: (
      task: C.RoleTask,
      id: C.ArtifactId,
    ) => Effect.Effect<C.JsonObject, C.ReviewError>;
    readonly projectResult: (
      task: C.RoleTask,
      kind: "candidate" | "check-request" | "security-proposal",
      value: C.JsonObject,
    ) => Effect.Effect<C.JsonObject, C.ReviewError>;
    readonly assertSafeOutput: (
      task: C.RoleTask,
      kind: "candidate" | "check-request" | "role-artifact" | "security-proposal",
      value: C.JsonObject,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly requireRequirements: (
      task: C.RoleTask,
      ids: ReadonlyArray<string>,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly finalizeProviderBody: (
      task: C.RoleTask,
      selection:
        | "responses"
        | "messages"
        | "openai-strict"
        | "deepseek-nonthinking-json-v1"
        | "openrouter-strict-v1",
      id: C.ConnectionId,
      body: C.JsonObject,
      actual: string,
    ) => Effect.Effect<Preparation.FinalizedProviderBody, C.ReviewError>;
    readonly preflight: (task: C.RoleTask) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/input/ModelInput") {}
/** This projection contains only registered review data, never raw job/profile or host paths. */
export interface TaskContext {
  readonly role: C.ReviewRole;
  readonly focus: ReadonlyArray<C.FindingId> | null;
  readonly outputInstructions: string;
  readonly snapshot: C.PublicSourceSnapshot;
  readonly baseSnapshot: C.PublicSourceSnapshot;
  readonly requirements: ReadonlyArray<C.RequirementRef>;
  readonly candidates: ReadonlyArray<C.Candidate>;
  readonly observations: ReadonlyArray<C.CheckObservation>;
  readonly artifacts: ReadonlyArray<{
    readonly artifactId: C.ArtifactId;
    readonly snapshotId: C.SnapshotId;
    readonly kind: string;
    readonly content: C.JsonObject;
  }>;
}
const securityGuidanceContent = C.SecurityGuidanceContent;
const securityProposalResult = Schema.Struct({
  coverageUnitIds: Schema.Array(C.CoverageUnitId).check(Schema.isMaxLength(64)),
});
const sourceContent = Schema.Union([
  Schema.Struct({ path, text: Schema.String }),
  Schema.Struct({ path, encoding: Schema.Literal("base64"), data: Schema.String }),
  Schema.Struct({
    query: Schema.String,
    matches: Schema.Array(Schema.Struct({ path, line: Schema.Int, text: Schema.String })),
  }),
]);

// One call-local collection, never a review/global raw registry. Duplicate exact units share one capture.
class ProjectionReferences extends Context.Service<
  ProjectionReferences,
  Map<
    string,
    {
      readonly reference: C.PreparedMaterial;
      readonly text: string | null;
      readonly provenance: C.JsonObject;
    }
  >
>()("t3/review/input/ProjectionReferences") {}

export const layer = (task: C.RoleTask, inputWindow: InputTaskWindow) => {
  const bound = structuredClone(task);
  const captured = { ...inputWindow, window: { ...inputWindow.window } };
  return Layer.effect(
    ModelInput,
    Effect.gen(function* () {
      const store = yield* Store.ReviewStore;
      const clock = yield* Clock.Clock;
      const source = yield* Source.SourceAccess;
      const preparation = yield* Preparation.SecretPreparation;
      const closed = preparation.mode === "closed-model-text-v1";
      // Metadata only: never retain returned raw objects or text. Ambiguous identical bytes
      // cannot upgrade an old history item's authority to a later reference revision.
      const receipts = new Map<string, ReadonlyArray<C.PreparedMaterial>>();
      const receiptObservations = new Set<string>();
      let bodyOrdinal = 0;
      // Fixed detail codes only (never model or source text), so recorded limits say which bound
      // or receipt rule stopped the task.
      const unavailable = (detail: string) =>
        Runner.error("PREPARATION_UNAVAILABLE", `Input preparation is unavailable (${detail}).`);
      const check = Effect.fnUntraced(function* (task: C.RoleTask) {
        if (
          task.id !== captured.taskId ||
          Result.canonicalJson(task) !== Result.canonicalJson(bound) ||
          captured.signal.aborted ||
          (yield* Clock.currentTimeMillis) >=
            Math.min(captured.window.taskDeadline, captured.window.jobDeadline)
        )
          return yield* denied();
        const job = yield* Runner.authorize(store, task);
        if (closed) {
          const events = yield* store.events(job.id);
          const dispatch = events.find(
            (event) => event.type === "task.dispatch" && event.payload.taskId === task.id,
          );
          const attempt = (yield* store.listAttempts(job.id)).find(
            (entry) => entry.id === dispatch?.payload.attemptId,
          );
          if (
            !dispatch ||
            !attempt ||
            attempt.taskId !== task.id ||
            !["planned", "running"].includes(attempt.state) ||
            events.some(
              (event) =>
                ["task.completed", "task.failed", "task.cancelled"].includes(event.type) &&
                event.payload.taskId === task.id,
            )
          )
            return yield* denied();
        }
        if (
          captured.signal.aborted ||
          (yield* Clock.currentTimeMillis) >=
            Math.min(captured.window.taskDeadline, captured.window.jobDeadline)
        )
          return yield* denied();
        return job;
      });
      const checked = <A>(
        task: C.RoleTask,
        operation: Effect.Effect<A, C.ReviewError, ProjectionReferences>,
        producer?: ProviderBody.Producer,
      ) =>
        Effect.gen(function* () {
          const references = new Map<
            string,
            { reference: C.PreparedMaterial; text: string | null; provenance: C.JsonObject }
          >();
          yield* check(task);
          const value = yield* operation.pipe(
            Effect.provideService(ProjectionReferences, references),
          );
          // No scanner runs during these reads. A later discovery invalidating any used field
          // refuses the whole projection, including its detached strings and provenance.
          for (const { reference } of references.values()) yield* preparation.readView(reference);
          yield* check(task);
          if (closed && producer) {
            const key = `${producer}:${hash(JSON.stringify(value))}`;
            const refs = [
              ...new Map(
                [...references.values()].map((entry) => [
                  entry.reference.observationId,
                  entry.reference,
                ]),
              ).values(),
            ];
            const previous = receipts.get(key);
            if (previous) {
              if (Result.canonicalJson(previous) !== Result.canonicalJson(refs))
                return yield* unavailable("receipt-changed");
            } else {
              // Each provider request resends the conversation, so the same prepared materials recur
              // across receipts; the total bound counts distinct observations, not repeats.
              const added = refs.filter((ref) => !receiptObservations.has(ref.observationId));
              if (refs.length > 256) return yield* unavailable("receipt-unit-limit");
              if (receipts.size >= 256) return yield* unavailable("receipt-count-limit");
              if (receiptObservations.size + added.length > 4096)
                return yield* unavailable("receipt-reference-limit");
              receipts.set(key, structuredClone(refs));
              for (const ref of added) receiptObservations.add(ref.observationId);
            }
          }
          return value;
        });
      const prepare = Effect.fnUntraced(function* (origin: C.PreparationOriginV1, text: string) {
        yield* check(bound);
        const material = yield* Preparation.materialFromString(bound.reviewId, origin, text);
        const references = yield* Effect.serviceOption(ProjectionReferences);
        const cache = references._tag === "Some" ? references.value : null;
        const existing = cache?.get(material.id);
        if (existing) {
          yield* preparation.readView(existing.reference);
          return existing;
        }
        const result = yield* preparation.prepare(
          material,
          captured.window,
          captured.signal,
          captured.inputOwned,
        );
        yield* check(bound);
        const view = yield* preparation.readView(result);
        yield* check(bound);
        const prepared = {
          reference: result,
          text: view.text,
          provenance: Runner.json({
            observationId: result.observationId,
            viewArtifactId: result.viewArtifactId,
            rawDigest: result.rawDigest,
            viewDigest: result.viewDigest,
            state: result.state,
          }),
        };
        cache?.set(material.id, prepared);
        return prepared;
      });
      const preScanBatch = Effect.fnUntraced(function* (
        items: ReadonlyArray<{ readonly origin: C.PreparationOriginV1; readonly text: string }>,
      ) {
        if (!closed || !preparation.preScan || items.length < 2) return;
        yield* check(bound);
        const references = yield* Effect.serviceOption(ProjectionReferences);
        const cache = references._tag === "Some" ? references.value : null;
        const materials: Preparation.SecretMaterial[] = [];
        for (const item of items) {
          const built = yield* Preparation.materialFromString(
            bound.reviewId,
            item.origin,
            item.text,
          ).pipe(Effect.result);
          if (built._tag === "Failure") continue;
          if (cache?.has(built.success.id)) continue;
          materials.push(built.success);
        }
        if (materials.length < 2) return;
        yield* preparation.preScan(
          materials,
          captured.window,
          captured.signal,
          captured.inputOwned,
        );
      });
      const shouldSkipCheckResultKey = (field: string, key: string): boolean => {
        if (key === "handle") return true;
        // Verification consumes the complete execution artifact before projection. Models
        // need normalized test cases and bounded logs, not duplicate reporter JSON,
        // three copies of the runtime, or the coordinator's command and digest receipts.
        if (
          field === "" &&
          [
            "reviewId",
            "taskId",
            "snapshotId",
            "snapshotDigest",
            "environment",
            "environmentDigest",
            "preparationPlan",
            "startedAt",
            "finishedAt",
          ].includes(key)
        )
          return true;
        if (
          /^(?:source|variant|production\[\d+\])$/.test(field) &&
          ["digest", "contentDigest", "replacedDigest"].includes(key)
        )
          return true;
        if (
          (field === "preparation" || field === "check") &&
          ["command", "environment"].includes(key)
        )
          return true;
        if ((field === "preparation.result" || field === "check.result") && key === "text")
          return true;
        if (
          (field === "preparation.integrity" || field === "check.integrity") &&
          !["completed", "sourceVerified", "reporterComplete", "limit", "setupError"].includes(key)
        )
          return true;
        return false;
      };
      const grant = Effect.fnUntraced(function* (artifact: Store.StoredArtifact) {
        yield* check(bound);
        yield* store.appendNext(bound.reviewId, {
          type: "task.source-granted",
          handler: "information",
          intentId: `source:${bound.id}:${artifact.id}`,
          at: new Date().toISOString(),
          payload: { taskId: bound.id, artifactId: artifact.id },
        });
        yield* check(bound);
      });
      const taskContext = Effect.fnUntraced(function* (task: C.RoleTask, job: C.ReviewJob) {
        const snapshot = yield* store.getSnapshot(task.snapshotId);
        const baseSnapshot = yield* store.getSnapshot(job.baseSnapshotId);
        if (!snapshot || !baseSnapshot) return yield* denied();
        const focus = yield* readTaskFocus(store, task);
        const observations: C.CheckObservation[] = [];
        for (const observation of yield* store.listObservations(task.reviewId)) {
          const tasks = yield* store.listTasks(job.id);
          const producer = tasks.find((entry) => entry.id === observation.request.taskId);
          if (!producer) return yield* denied();
          const producerFocus = yield* readTaskFocus(store, producer);
          const relevant =
            !focus ||
            (task.role === "discovery" && producer.id === task.id) ||
            producerFocus?.findingIds.some((id) => focus.findingIds.includes(id));
          const granted =
            producer.id === task.id ||
            (observation.resultArtifactId !== null &&
              task.contextArtifactIds.includes(observation.resultArtifactId));
          if (relevant && granted) {
            yield* Evidence.verifyObservation(store, job, observation, task);
            observations.push(observation);
          }
        }
        const artifacts: Array<TaskContext["artifacts"][number]> = [];
        const ownResults = observations.flatMap((observation) =>
          observation.request.taskId === task.id
            ? [
                decodeArtifactId(`check-request-${observation.request.checkId}`),
                observation.request.sourceArtifactId,
                ...(observation.request.variantArtifactId
                  ? [observation.request.variantArtifactId]
                  : []),
                ...(observation.resultArtifactId ? [observation.resultArtifactId] : []),
              ]
            : [],
        );
        for (const id of new Set([...task.contextArtifactIds, ...ownResults])) {
          const artifact = yield* store.getArtifact(id);
          if (
            !artifact ||
            ![task.snapshotId, job.baseSnapshotId].includes(artifact.snapshotId) ||
            (artifact.reviewId !== task.reviewId &&
              !(artifact.reviewId === null && artifact.kind === "source"))
          )
            return yield* denied();
          let content: C.JsonObject;
          // Unknown artifact kinds fail closed rather than exposing arbitrary backend payloads.
          switch (artifact.kind) {
            case "source":
              if (focus) yield* Evidence.verifySourceArtifact(store, job, artifact.id);
              content = Runner.json(yield* Runner.decode(sourceContent, artifact.content));
              break;
            case "check-source":
            case "check-variant":
              content = Runner.json(
                yield* Runner.decode(
                  Schema.Struct({ path, text: Schema.String.check(Schema.isMaxLength(65536)) }),
                  artifact.content,
                ),
              );
              break;
            case "check-request":
              content = Runner.json(yield* Runner.decode(C.CheckRequest, artifact.content));
              break;
            case "role-artifact":
              if (artifact.digest !== Result.digest(Result.canonicalJson(artifact.content)))
                return yield* denied();
              content = Runner.json(yield* Runner.decode(C.RoleArtifact, artifact.content));
              break;
            case "security-context":
            case "coverage-view": {
              if (artifact.digest !== Result.digest(Result.canonicalJson(artifact.content)))
                return yield* denied();
              if (Buffer.byteLength(Result.canonicalJson(artifact.content)) > 65536)
                return yield* denied();
              if (artifact.kind === "security-context") {
                const context = yield* Runner.decode(C.SecurityContext, artifact.content);
                if (context.id !== artifact.id || context.snapshotId !== artifact.snapshotId)
                  return yield* denied();
                content = Runner.json(context);
              } else {
                content = Runner.json(
                  yield* Runner.decode(
                    Schema.Struct({ units: Schema.Array(C.CoverageUnit) }),
                    artifact.content,
                  ),
                );
              }
              break;
            }
            case "security-guidance":
            case "security-hypothesis": {
              if (artifact.digest !== Result.digest(Result.canonicalJson(artifact.content)))
                return yield* denied();
              if (Buffer.byteLength(Result.canonicalJson(artifact.content)) > 65536)
                return yield* denied();
              content = Runner.json(
                yield* Runner.decode(
                  artifact.kind === "security-guidance"
                    ? securityGuidanceContent
                    : C.SecurityHypothesis,
                  artifact.content,
                ),
              );
              break;
            }
            case "diagnostic-leads": {
              // Leads are granted context, not findings. Unknown extra fields are rejected.
              if (artifact.digest !== Result.digest(Result.canonicalJson(artifact.content)))
                return yield* denied();
              const leads = yield* Runner.decode(
                Schema.Struct({
                  observationId: C.ObservationId,
                  leads: Schema.Array(C.DiagnosticLead),
                }),
                artifact.content,
              );
              content = Runner.json(leads);
              break;
            }
            case "check-result": {
              const observation = observations.find(
                (item) => item.resultArtifactId === artifact.id,
              );
              if (!observation) return yield* denied();
              const verified = yield* Evidence.verifyObservation(store, job, observation, task);
              content = Evidence.project(verified, [snapshot.root, baseSnapshot.root]);
              break;
            }
            default:
              return yield* denied();
          }
          artifacts.push({
            artifactId: artifact.id,
            snapshotId: artifact.snapshotId,
            kind: artifact.kind,
            content,
          });
        }
        const scannerTriage = task.role === "investigation" && focus?.findingIds.length === 0;
        if (scannerTriage) yield* store.validateScannerTriage(task, []);
        // PublicSourceSnapshot deliberately strips the internal canonical storage root.
        const context: TaskContext = {
          role: task.role,
          focus: focus?.findingIds ?? null,
          outputInstructions:
            (focus
              ? ""
              : "This legacy task has no recorded backend focus. Source reads/search and exact-provenance diagnostics remain available; new checks and paid dispatch are unavailable. ") +
            (scannerTriage
              ? 'This is scanner triage with immutable empty finding focus. Investigate the retained leads using source reads/search and finding.submit. Complete with {"role":"investigation","mode":"scanner-triage","candidateIds":[]} when no candidate is substantiated (candidateIds=[]). Otherwise list only candidate IDs returned by finding.submit for this task. This completion grants no finding focus or evidence authority. Focused investigation and challenge run in separate later tasks. Do not request checks or claim impact/evidence states in triage.'
              : "Investigation and challenge may request bounded focused checks under the shared candidate intervention limit. Investigation may give a bounded impactAssessment independently of evidence strength. Challenge may give a semanticAssessment bound to the focused claim, conditions, expected behavior, granted sources and exact named check cases. Current-only reproduction requires distinct positive and negative named controls with expected behavior and granted expectation sources. Positive means a known conforming input; negative means a known violating input or test-only synthetic result whose detection assertion passes. Controls may pass in the same suite as a failing claim case. Assertion text is a source locator; inputs, setup, control meaning and explanation are fallible interpretation. Never choose an evidence state or invent observations."),
          snapshot: yield* decodePublicSnapshot(snapshot).pipe(Effect.mapError(denied)),
          baseSnapshot: yield* decodePublicSnapshot(baseSnapshot).pipe(Effect.mapError(denied)),
          requirements: job.input.requirements,
          candidates: (yield* store.listCandidates(task.reviewId)).filter(
            (candidate) =>
              !focus || task.role === "discovery" || focus.findingIds.includes(candidate.id),
          ),
          observations,
          artifacts,
        };
        return Runner.json(context);
      });

      const transient = (field: string, text: string) =>
        prepare({ kind: "task-text", taskId: bound.id, field }, text);
      const projectCandidate = Effect.fnUntraced(function* (
        candidate: C.Candidate,
        prefix: string,
      ) {
        const fields: Record<string, C.JsonObject[string]> = { ...candidate };
        const provenance: Record<string, C.JsonObject[string]> = {};
        for (const field of ["claim", "conditions", "expected", "path"] as const) {
          const view = yield* transient(`${prefix}.${field}`, candidate[field]);
          fields[field] = view.text;
          provenance[field] = view.provenance;
        }
        const requirementIds: string[] = [];
        for (let index = 0; index < candidate.requirementIds.length; index++) {
          const raw = candidate.requirementIds[index]!;
          const view = yield* transient(`${prefix}.requirementIds.${index}`, raw);
          if (view.text === raw) requirementIds.push(raw);
        }
        fields.requirementIds = requirementIds;
        return Runner.json({ ...fields, preparation: provenance });
      });
      let substantiveArtifact = false;
      const projectClosed = Effect.fnUntraced(function* (
        artifact: Store.StoredArtifact,
        value: unknown,
      ) {
        // The caller has decoded a closed producer schema. Keys never come from arbitrary JSON.
        const job = artifact.kind === "check-result" ? yield* check(bound) : null;
        const snapshot = job ? yield* store.getSnapshot(artifact.snapshotId) : null;
        const base = job ? yield* store.getSnapshot(job.baseSnapshotId) : null;
        const roots = [snapshot?.root, base?.root].filter(
          (root): root is string => typeof root === "string" && root.length > 0,
        );
        const batchItems: Array<{ readonly origin: C.PreparationOriginV1; readonly text: string }> =
          [];
        const collect = (item: unknown, field: string): void => {
          if (typeof item === "string") {
            batchItems.push({
              origin: { kind: "artifact", artifactId: artifact.id, field },
              text: item,
            });
            return;
          }
          if (Array.isArray(item)) {
            item.forEach((child, index) => collect(child, `${field}[${index}]`));
            return;
          }
          if (item !== null && typeof item === "object") {
            const entries = Object.entries(item);
            if (artifact.kind === "check-result" && field === "")
              entries.sort(
                ([left], [right]) => Number(right === "tests") - Number(left === "tests"),
              );
            for (const [key, child] of entries) {
              if (artifact.kind === "check-result" && shouldSkipCheckResultKey(field, key))
                continue;
              collect(child, field ? `${field}.${key}` : key);
            }
          }
        };
        collect(value, "");
        yield* preScanBatch(batchItems);
        const walk = (item: unknown, field: string): Effect.Effect<unknown, C.ReviewError> =>
          Effect.gen(function* () {
            if (typeof item === "string") {
              const view = yield* prepare(
                { kind: "artifact", artifactId: artifact.id, field },
                item,
              );
              if (
                view.text?.trim() &&
                /(?:^|\.)(?:text|narrative|claim|conditions|expected|explanation|assertion|inputs|setup|impact)(?:$|\[)/.test(
                  field,
                )
              )
                substantiveArtifact = true;
              return view.text === null
                ? null
                : roots.reduce((text, root) => text.replaceAll(root, "[snapshot]"), view.text);
            }
            if (Array.isArray(item))
              return yield* Effect.forEach(item, (child, index) =>
                walk(child, `${field}[${index}]`),
              );
            if (item !== null && typeof item === "object") {
              const output: Record<string, unknown> = {};
              const entries = Object.entries(item);
              // A named reported case is necessary for semantic evidence binding. Prepare it
              // before optional execution diagnostics can consume the remaining scanner budget.
              if (artifact.kind === "check-result" && field === "")
                entries.sort(
                  ([left], [right]) => Number(right === "tests") - Number(left === "tests"),
                );
              for (const [key, child] of entries) {
                if (artifact.kind === "check-result" && shouldSkipCheckResultKey(field, key))
                  continue;
                output[key] = yield* walk(child, field ? `${field}.${key}` : key);
              }
              return output;
            }
            return item;
          });
        return Runner.json(yield* walk(value, ""));
      });
      const artifactView = Effect.fnUntraced(function* (id: C.ArtifactId) {
        const job = yield* check(bound);
        // Reuse all original context/grant/focus validation, including own check observations.
        const raw = yield* taskContext(bound, job);
        const entries = raw.artifacts;
        if (!Array.isArray(entries)) return yield* denied();
        const allowed = entries.find((entry) => object(entry) && entry.artifactId === id);
        const artifact = yield* store.getArtifact(id);
        if (!artifact) return yield* denied();
        if (!allowed) {
          // Snapshot reads issue task-local source grants without growing the initial context.
          const sourceGranted =
            artifact.kind === "source" &&
            (yield* store.events(job.id)).some(
              (event) =>
                event.type === "task.source-granted" &&
                event.payload.handler === "information" &&
                event.payload.taskId === bound.id &&
                event.payload.artifactId === id,
            );
          if (!sourceGranted) return yield* denied();
        }
        return yield* projectStored(artifact);
      });
      const projectStored = Effect.fnUntraced(function* (
        artifact: Store.StoredArtifact,
      ): Effect.fn.Return<C.JsonObject, C.ReviewError> {
        const job = yield* check(bound);
        let value: unknown;
        switch (artifact.kind) {
          case "source": {
            yield* Evidence.verifySourceArtifact(store, job, artifact.id);
            const decoded = yield* Runner.decode(sourceContent, artifact.content);
            if ("encoding" in decoded) {
              const material = yield* Preparation.materialFromString(
                job.id,
                { kind: "artifact", artifactId: artifact.id, field: "content" },
                Result.canonicalJson(artifact.content),
              );
              const result = yield* preparation.prepare(
                material,
                captured.window,
                captured.signal,
                captured.inputOwned,
              );
              yield* check(bound);
              return Runner.json({
                artifactId: artifact.id,
                snapshotId: artifact.snapshotId,
                kind: artifact.kind,
                rawDigest: artifact.digest,
                content: {
                  status: "unsupported-content",
                  encoding: "base64",
                  length: Buffer.from(decoded.data, "base64").byteLength,
                  observationId: result.observationId,
                },
              });
            }
            if ("text" in decoded) {
              const snapshot = yield* store.getSnapshot(artifact.snapshotId);
              const file = snapshot?.files.find((file) => file.path === decoded.path);
              if (!file) return yield* denied();
              const origin = {
                kind: "source" as const,
                snapshotId: artifact.snapshotId,
                artifactId: artifact.id,
                fileDigest: file.digest,
              };
              yield* preScanBatch([
                { origin: { ...origin, field: "path" }, text: decoded.path },
                { origin: { ...origin, field: "text" }, text: decoded.text },
              ]);
              const path = yield* prepare({ ...origin, field: "path" }, decoded.path);
              if (path.text !== decoded.path)
                return Runner.json({
                  artifactId: artifact.id,
                  snapshotId: artifact.snapshotId,
                  kind: artifact.kind,
                  rawDigest: artifact.digest,
                  content: { status: "withheld", preparation: path.provenance },
                });
              const text = yield* prepare({ ...origin, field: "text" }, decoded.text);
              return Runner.json({
                artifactId: artifact.id,
                snapshotId: artifact.snapshotId,
                kind: artifact.kind,
                rawDigest: artifact.digest,
                content: {
                  path: path.text,
                  text: text.text,
                  preparation: { path: path.provenance, text: text.provenance },
                },
              });
            }
            // Search display lines are derived exclusively from whole-file prepared text by search().
            return yield* searchView(artifact, decoded.query, decoded.matches);
          }
          case "check-source":
          case "check-variant":
            value = yield* Runner.decode(
              Schema.Struct({ path, text: Schema.String }),
              artifact.content,
            );
            break;
          case "check-request":
            value = yield* Runner.decode(C.CheckRequest, artifact.content);
            break;
          case "role-artifact":
            value = yield* Runner.decode(C.RoleArtifact, artifact.content);
            break;
          case "security-context":
            value = yield* Runner.decode(C.SecurityContext, artifact.content);
            break;
          case "coverage-view":
            value = yield* Runner.decode(
              Schema.Struct({ units: Schema.Array(C.CoverageUnit) }),
              artifact.content,
            );
            break;
          case "security-guidance":
            value = yield* Runner.decode(securityGuidanceContent, artifact.content);
            break;
          case "security-hypothesis":
            value = yield* Runner.decode(C.SecurityHypothesis, artifact.content);
            break;
          case "diagnostic-leads":
            // The closed projection masks every string. Leads stay leads.
            value = yield* Runner.decode(
              Schema.Struct({
                observationId: C.ObservationId,
                leads: Schema.Array(C.DiagnosticLead),
              }),
              artifact.content,
            );
            break;
          case "check-result": {
            const observation = (yield* store.listObservations(job.id)).find(
              (entry) => entry.resultArtifactId === artifact.id,
            );
            if (!observation) return yield* denied();
            value = (yield* Evidence.verifyObservation(store, job, observation, bound)).result;
            break;
          }
          default:
            return yield* denied();
        }
        const content = yield* projectClosed(artifact, value);
        return Runner.json({
          artifactId: artifact.id,
          snapshotId: artifact.snapshotId,
          kind: artifact.kind,
          rawDigest: artifact.digest,
          viewDigest: hash(Result.canonicalJson(content)),
          content,
        });
      });
      const readView = Effect.fnUntraced(function* (
        snapshotId: C.SnapshotId,
        path: string,
      ): Effect.fn.Return<C.JsonObject, C.ReviewError> {
        const job = yield* check(bound);
        if (![bound.snapshotId, job.baseSnapshotId].includes(snapshotId) || !Runner.safePath(path))
          return yield* denied();
        const snapshot = yield* store.getSnapshot(snapshotId);
        if (!snapshot?.files.some((file) => file.path === path)) return yield* denied();
        const artifact = yield* source.read(snapshotId, path);
        yield* check(bound);
        yield* grant(artifact);
        if (!closed)
          return Runner.json({
            artifactId: artifact.id,
            snapshotId: artifact.snapshotId,
            content: artifact.content,
          });
        return yield* projectStored(artifact);
      });
      const searchView = Effect.fnUntraced(function* (
        artifact: Store.StoredArtifact,
        query: string,
        matches: ReadonlyArray<{
          readonly path: string;
          readonly line: number;
          readonly text: string;
        }>,
      ): Effect.fn.Return<C.JsonObject, C.ReviewError> {
        const queryView = yield* transient("search.query", query);
        const files = new Map<string, C.JsonObject>();
        for (const match of matches)
          if (!files.has(match.path))
            files.set(match.path, yield* readView(artifact.snapshotId, match.path));
        const filtered: C.JsonObject[] = [];
        for (const match of matches) {
          const file = files.get(match.path);
          const content = file?.content;
          if (
            object(content) &&
            typeof content.text === "string" &&
            typeof content.path === "string"
          )
            filtered.push({
              path: content.path,
              line: match.line,
              text: content.text.split(/\r?\n/)[match.line - 1] ?? "",
              sourceArtifactId: file!.artifactId!,
            });
        }
        return Runner.json({
          artifactId: artifact.id,
          snapshotId: artifact.snapshotId,
          rawDigest: artifact.digest,
          content: { query: queryView.text, matches: filtered, preparation: queryView.provenance },
        });
      });
      const context = Effect.fnUntraced(function* () {
        const job = yield* check(bound);
        const raw = yield* taskContext(bound, job);
        if (!closed) return raw;
        const candidates = (yield* store.listCandidates(bound.reviewId)).filter(
          (candidate) =>
            !Array.isArray(raw.focus) ||
            bound.role === "discovery" ||
            raw.focus.includes(candidate.id),
        );
        const batchItems: Array<{ readonly origin: C.PreparationOriginV1; readonly text: string }> =
          [];
        for (let index = 0; index < job.input.requirements.length; index++) {
          const requirement = job.input.requirements[index]!;
          for (const field of ["id", "source", "revision", "text"] as const)
            batchItems.push({
              origin: { kind: "requirement", requirementIndex: index, field },
              text: requirement[field],
            });
        }
        for (const snapshotId of [bound.snapshotId, job.baseSnapshotId]) {
          const snapshot = yield* store.getSnapshot(snapshotId);
          for (const file of snapshot?.files ?? [])
            batchItems.push({
              origin: {
                kind: "source",
                snapshotId,
                artifactId: null,
                fileDigest: file.digest,
                field: "path",
              },
              text: file.path,
            });
        }
        candidates.forEach((candidate, index) => {
          const prefix = `candidate.${index}`;
          for (const field of ["claim", "conditions", "expected", "path"] as const)
            batchItems.push({
              origin: { kind: "task-text", taskId: bound.id, field: `${prefix}.${field}` },
              text: candidate[field],
            });
          candidate.requirementIds.forEach((requirementId, reqIndex) => {
            batchItems.push({
              origin: {
                kind: "task-text",
                taskId: bound.id,
                field: `${prefix}.requirementIds.${reqIndex}`,
              },
              text: requirementId,
            });
          });
        });
        yield* preScanBatch(batchItems);
        const requirements: C.JsonObject[] = [];
        for (let index = 0; index < job.input.requirements.length; index++) {
          const requirement = job.input.requirements[index]!;
          const views = new Map<string, { text: string | null; provenance: C.JsonObject }>();
          for (const field of ["id", "source", "revision", "text"] as const)
            views.set(
              field,
              yield* prepare(
                { kind: "requirement", requirementIndex: index, field },
                requirement[field],
              ),
            );
          if (views.get("id")!.text !== requirement.id) {
            requirements.push({ status: "withheld", preparation: views.get("id")!.provenance });
            continue;
          }
          requirements.push({
            id: requirement.id,
            source: views.get("source")!.text,
            revision: views.get("revision")!.text,
            text: views.get("text")!.text,
            rawDigest: requirement.digest,
            preparation: Object.fromEntries(
              [...views].map(([field, view]) => [field, view.provenance]),
            ),
          });
        }
        const snapshotView = Effect.fnUntraced(function* (id: C.SnapshotId) {
          const snapshot = yield* store.getSnapshot(id);
          if (!snapshot) return yield* denied();
          const files: C.JsonObject[] = [];
          const withheld: C.JsonObject[] = [];
          for (const file of snapshot.files) {
            const view = yield* prepare(
              {
                kind: "source",
                snapshotId: id,
                artifactId: null,
                fileDigest: file.digest,
                field: "path",
              },
              file.path,
            );
            // This receipt covers the pathname, not the file bytes identified by file.digest.
            const pathPreparation = { ...view.provenance, field: "path" };
            if (view.text === file.path) files.push({ ...file, preparation: pathPreparation });
            else withheld.push({ status: "withheld", preparation: pathPreparation });
          }
          return { id: snapshot.id, files, withheld };
        });
        const preparedCandidates = yield* Effect.forEach(candidates, (candidate, index) =>
          projectCandidate(candidate, `candidate.${index}`),
        );
        const artifacts: C.JsonObject[] = [];
        if (Array.isArray(raw.artifacts))
          for (const entry of raw.artifacts)
            if (object(entry) && typeof entry.artifactId === "string") {
              if (entry.kind === "check-result") {
                // taskContext has already verified the observation and its granted provenance.
                // Keep each result behind its own bounded artifact receipt: eagerly combining
                // every normalized test/log here exhausts the context receipt in later roles.
                const retained = yield* store.getArtifact(decodeArtifactId(entry.artifactId));
                if (!retained) return yield* denied();
                artifacts.push(
                  Runner.json({
                    artifactId: retained.id,
                    snapshotId: retained.snapshotId,
                    kind: retained.kind,
                    rawDigest: retained.digest,
                    content: {
                      status: "retained",
                      instruction:
                        "Read this result with artifact_read({artifactId}) before interpreting named cases or execution details. Use the exact reported file and case name.",
                    },
                  }),
                );
              } else artifacts.push(yield* artifactView(decodeArtifactId(entry.artifactId)));
            }
        return Runner.json({
          ...raw,
          snapshot: yield* snapshotView(bound.snapshotId),
          baseSnapshot: yield* snapshotView(job.baseSnapshotId),
          requirements,
          candidates: preparedCandidates,
          observations: Array.isArray(raw.observations)
            ? raw.observations
                .filter(object)
                .map((entry) => ({ id: entry.id, resultArtifactId: entry.resultArtifactId }))
            : [],
          artifacts,
        });
      });
      const securityGuidance = Effect.fnUntraced(function* () {
        const job = yield* check(bound);
        const sections: string[] = [];
        for (const id of bound.contextArtifactIds) {
          if (!String(id).startsWith("security-guidance-")) continue;
          const artifact = yield* store.getArtifact(id);
          if (
            !artifact ||
            artifact.reviewId !== bound.reviewId ||
            artifact.snapshotId !== bound.snapshotId ||
            artifact.kind !== "security-guidance" ||
            artifact.digest !== Result.digest(Result.canonicalJson(artifact.content))
          )
            return yield* denied();
          const guidance = yield* Runner.decode(securityGuidanceContent, artifact.content);
          for (const entry of guidance.entries) sections.push(`## ${entry.id}\n\n${entry.text}`);
        }
        if (job.profile.securityMethod !== "adapted" && sections.length > 0) return yield* denied();
        return sections.join("\n\n");
      });
      const requireRequirements = Effect.fnUntraced(function* (ids: ReadonlyArray<string>) {
        const job = yield* check(bound);
        for (const id of ids) {
          const index = job.input.requirements.findIndex((ref) => ref.id === id);
          if (index < 0) return yield* denied();
          if (closed) {
            const ref = job.input.requirements[index]!;
            for (const field of ["id", "text"] as const) {
              const view = yield* prepare(
                { kind: "requirement", requirementIndex: index, field },
                ref[field],
              );
              if (view.text === null || (field === "id" && view.text !== id))
                return yield* Runner.error(
                  "SECRET_PREPARATION_BLOCKED",
                  "The required prepared requirement is unavailable.",
                );
            }
          }
        }
      });
      return ModelInput.of({
        mode: preparation.mode,
        retain: (task, operation) =>
          !closed
            ? operation
            : Effect.gen(function* () {
                yield* check(task);
                return yield* store.withInputRetention(operation, () => {
                  if (
                    captured.signal.aborted ||
                    Result.canonicalJson(task) !== Result.canonicalJson(bound) ||
                    clock.currentTimeMillisUnsafe() >=
                      Math.min(captured.window.taskDeadline, captured.window.jobDeadline)
                  )
                    throw Runner.error(
                      "INPUT_STOP_UNAVAILABLE",
                      "The task input no longer admits retained output.",
                    );
                });
              }),
        registerSelected: (task, id, actual) =>
          checked(task, preparation.registerSelected(task, id, actual)),
        context: (task) => checked(task, context(), "context"),
        securityGuidance: (task) => checked(task, securityGuidance(), "context"),
        source: (task, id, path) => checked(task, readView(id, path), "read"),
        search: (task, id, query) =>
          checked(
            task,
            Effect.gen(function* () {
              const job = yield* check(task);
              if (![task.snapshotId, job.baseSnapshotId].includes(id)) return yield* denied();
              const artifact = yield* source.search(id, query);
              yield* check(task);
              yield* grant(artifact);
              const projected = closed
                ? yield* projectStored(artifact)
                : {
                    artifactId: artifact.id,
                    snapshotId: artifact.snapshotId,
                    content: artifact.content,
                  };
              const response = Runner.json({ ...projected, taskContext: yield* context() });
              if (Buffer.byteLength(JSON.stringify(response)) > 1024 * 1024)
                return yield* Runner.error(
                  "OUTPUT_LIMIT",
                  "The registered task context exceeds its output limit.",
                );
              return response;
            }),
            "search",
          ),
        projectArtifact: (task, id) =>
          checked(
            task,
            closed
              ? artifactView(id)
              : Effect.gen(function* () {
                  const job = yield* check(task);
                  const context = yield* taskContext(task, job);
                  if (!Array.isArray(context.artifacts)) return yield* denied();
                  const entry = context.artifacts.find(
                    (entry) => object(entry) && entry.artifactId === id,
                  );
                  if (!object(entry)) return yield* denied();
                  return entry;
                }),
            "artifact",
          ),
        projectResult: (task, kind, value) =>
          checked(
            task,
            closed
              ? Effect.gen(function* () {
                  if (kind === "candidate")
                    return yield* projectCandidate(
                      yield* Runner.decode(C.Candidate, value),
                      "result.candidate",
                    );
                  if (kind === "security-proposal") {
                    if (
                      !(yield* securityGuidance()).trim() ||
                      !["discovery", "investigation", "challenge"].includes(bound.role)
                    )
                      return yield* denied();
                    const result = yield* Runner.decode(securityProposalResult, value);
                    yield* preparation.assertNoKnownValue(task, Runner.json(result));
                    for (let index = 0; index < result.coverageUnitIds.length; index++) {
                      const id = result.coverageUnitIds[index]!;
                      const view = yield* transient(
                        `result.security-proposal.coverageUnitIds.${index}`,
                        id,
                      );
                      if (view.text !== id) return yield* ProviderBody.conflict();
                    }
                    return Runner.json(result);
                  }
                  const request = yield* Runner.decode(C.CheckRequest, value);
                  const projected: Record<string, C.JsonObject[string]> = { ...request };
                  for (const field of ["profile", "targetId"] as const)
                    if (request[field] !== null)
                      projected[field] = (yield* transient(
                        `result.check-request.${field}`,
                        request[field]!,
                      )).text;
                  const ids: string[] = [];
                  for (let index = 0; index < request.assertionRequirementIds.length; index++) {
                    const id = request.assertionRequirementIds[index]!;
                    if (
                      (yield* transient(
                        `result.check-request.assertionRequirementIds.${index}`,
                        id,
                      )).text === id
                    )
                      ids.push(id);
                  }
                  projected.assertionRequirementIds = ids;
                  return projected;
                })
              : Effect.succeed(value),
            kind,
          ),
        assertSafeOutput: (task, _kind, value) =>
          checked(
            task,
            closed
              ? preparation
                  .assertNoKnownValue(task, value)
                  .pipe(
                    Effect.mapError(() =>
                      Runner.error(
                        "PRIVATE_VALUE_REFLECTION",
                        "The output contains protected review material.",
                      ),
                    ),
                  )
              : Effect.void,
          ),
        requireRequirements: (task, ids) => checked(task, requireRequirements(ids)),
        finalizeProviderBody: (task, selection, id, body, actual) =>
          checked(
            task,
            Effect.gen(function* () {
              if (!closed)
                return yield* preparation.sealProviderRequest(task, selection, id, body, actual);
              yield* preparation.registerSelected(task, id, actual);
              if (bodyOrdinal >= 24) return yield* unavailable("body-limit");
              const ordinal = bodyOrdinal++;
              let unit = 0;
              const references = yield* ProjectionReferences;
              const focus = yield* readTaskFocus(store, bound);
              const scannerTriage =
                bound.role === "investigation" && focus?.findingIds.length === 0;
              if (scannerTriage) yield* store.validateScannerTriage(bound, []);
              const projected = yield* ProviderBody.project(task, selection, body, {
                security: (yield* securityGuidance()).trim().length > 0,
                scannerTriage,
                receipt: (producer, value) =>
                  Effect.gen(function* () {
                    const refs = receipts.get(`${producer}:${hash(JSON.stringify(value))}`);
                    if (!refs) return yield* unavailable("receipt-missing");
                    for (const reference of refs) {
                      yield* preparation.readView(reference);
                      references.set(`receipt:${reference.observationId}`, {
                        reference,
                        text: null,
                        provenance: {},
                      });
                    }
                  }),
                unit: (text, kind) =>
                  Effect.gen(function* () {
                    if (unit >= 256) return yield* unavailable("unit-limit");
                    const view = yield* transient(
                      `provider.${selection}.body.${ordinal}.unit.${unit++}.${kind}`,
                      text,
                    );
                    if (kind === "structure" && view.text !== text)
                      return yield* ProviderBody.conflict();
                    if (view.text === null) return yield* unavailable("view-withheld");
                    return view.text;
                  }),
              });
              // The send record may only refer to current views after every revising scan.
              for (const { reference } of references.values())
                yield* preparation.readView(reference);
              yield* check(task);
              yield* preparation
                .assertNoKnownValue(task, projected)
                .pipe(
                  Effect.mapError((cause) =>
                    cause.code === "KNOWN_SECRET_OUTPUT" ? ProviderBody.conflict() : cause,
                  ),
                );
              return yield* preparation.sealProviderRequest(task, selection, id, projected, actual);
            }),
          ),
        preflight: (task) =>
          checked(
            task,
            Effect.gen(function* () {
              if (!closed) return;
              substantiveArtifact = false;
              const initial = yield* context();
              const requirements = initial.requirements;
              if (
                Array.isArray(requirements) &&
                requirements.some(
                  (entry) =>
                    object(entry) &&
                    typeof entry.id === "string" &&
                    typeof entry.text === "string" &&
                    entry.text.trim(),
                )
              )
                return;
              const job = yield* check(task);
              for (const id of [task.snapshotId, job.baseSnapshotId]) {
                const snapshot = yield* store.getSnapshot(id);
                for (const file of snapshot?.files ?? []) {
                  const path = yield* prepare(
                    {
                      kind: "source",
                      snapshotId: id,
                      artifactId: null,
                      fileDigest: file.digest,
                      field: "path",
                    },
                    file.path,
                  );
                  if (path.text !== file.path) continue;
                  const view = yield* readView(id, file.path);
                  const content = view.content;
                  if (object(content) && typeof content.text === "string" && content.text.trim())
                    return;
                }
              }
              if (substantiveArtifact) return;
              // Lazy result manifests alone are not useful prepared source. For check-only
              // tasks, admit one substantive result through the same guarded projection as reads.
              if (Array.isArray(initial.artifacts))
                for (const entry of initial.artifacts)
                  if (
                    object(entry) &&
                    entry.kind === "check-result" &&
                    typeof entry.artifactId === "string"
                  ) {
                    yield* artifactView(decodeArtifactId(entry.artifactId));
                    if (substantiveArtifact) return;
                  }
              return yield* Runner.error(
                "SECRET_PREPARATION_BLOCKED",
                "Useful prepared task context is unavailable.",
              );
            }),
          ),
      });
    }),
  );
};
