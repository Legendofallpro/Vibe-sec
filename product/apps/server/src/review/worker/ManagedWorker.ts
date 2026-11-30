import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, Exit, Layer, Option, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Source from "../SourceAccess.ts";
import * as Mutants from "../specialist/Mutants.ts";
import * as Containers from "./ContainerController.ts";
import * as Preparation from "./DependencyPreparation.ts";
import * as Result from "./VitestResult.ts";

export class ManagedWorker extends Context.Service<
  ManagedWorker,
  {
    readonly run: (
      request: C.CheckRequest,
      remaining: C.ReviewLimits,
      signal: AbortSignal,
    ) => Effect.Effect<C.CheckObservation, C.ReviewError>;
  }
>()("t3/review/ManagedWorker") {}
const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const denied = () =>
  error("WORKER_DENIED", "The managed check is not registered for this review task.");
const hash = (value: Uint8Array | string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");
const strict = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  raw: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(raw).pipe(
    Effect.mapError(denied),
  );
const checkContent = Schema.Struct({
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024)),
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65536)),
});
const sourceContent = Schema.Union([
  Schema.Struct({ path: Schema.String, text: Schema.String }),
  Schema.Struct({ path: Schema.String, encoding: Schema.Literal("base64"), data: Schema.String }),
]);
const safePath = (path: string) =>
  path.length > 0 &&
  !/[\\\0:*?\[\]{}]/.test(path) &&
  path
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const reservedPath = (path: string) =>
  path
    .split("/")
    .some((part) =>
      /^(?:node_modules|\.git|\.codex|\.claude|\.agents|\.aws|\.npmrc|\.yarnrc(?:\.yml)?|\.pnpmfile\.cjs|\.pnp\..*|\.env(?:\..*)?|\.review(?:[-.].*)?)$/i.test(
        part,
      ),
    );
const testPath = (path: string) =>
  safePath(path) && !reservedPath(path) && /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(path);
const canonicalRequest = (request: C.CheckRequest) => ({
  taskId: request.taskId,
  snapshotId: request.snapshotId,
  checkId: request.checkId,
  sourceArtifactId: request.sourceArtifactId,
  variantArtifactId: request.variantArtifactId,
  assertionRequirementIds: request.assertionRequirementIds,
  profile: request.profile,
  targetId: request.targetId,
  // Legacy registrations and model checks omit the field; keep their canonical digest unchanged.
  ...(request.productionVariantArtifactId
    ? { productionVariantArtifactId: request.productionVariantArtifactId }
    : {}),
});
const sameRequest = (first: C.CheckRequest, second: C.CheckRequest) =>
  JSON.stringify(canonicalRequest(first)) === JSON.stringify(canonicalRequest(second));
const phaseTruncated = (phase: Result.PhaseArtifact | null) =>
  Boolean(phase && (phase.stdout.truncated || phase.stderr.truncated || phase.result?.truncated));
const terminated = (phase: Result.PhaseArtifact): C.CheckObservation["outcome"] =>
  phase.termination === "exited" ? "completed" : phase.termination;

const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const source = yield* Source.SourceAccess;
  const containers = yield* Containers.ContainerController;
  const preparation = yield* Preparation.DependencyPreparation;
  const capacity = yield* Containers.ExecutionCapacity;
  const registration = Effect.fnUntraced(function* (raw: C.CheckRequest) {
    const request = yield* strict(C.CheckRequest, raw);
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        request.checkId,
      ) ||
      request.profile !== "vitest" ||
      request.targetId !== null
    )
      return yield* denied();
    const registered = yield* store.getArtifact(
      Schema.decodeUnknownSync(C.ArtifactId)(`check-request-${request.checkId}`),
    );
    if (
      !registered ||
      registered.kind !== "check-request" ||
      registered.reviewId === null ||
      registered.snapshotId !== request.snapshotId
    )
      return yield* denied();
    const boundRequest = yield* strict(C.CheckRequest, registered.content);
    if (
      !sameRequest(boundRequest, request) ||
      hash(JSON.stringify(canonicalRequest(boundRequest))) !== registered.digest
    )
      return yield* denied();
    const tasks = yield* store.listTasks(registered.reviewId);
    const task = tasks.find((item) => item.id === request.taskId);
    const job = yield* store.get(registered.reviewId);
    if (
      !task ||
      !job ||
      task.reviewId !== registered.reviewId ||
      task.snapshotId !== job.snapshotId ||
      ![task.snapshotId, job.baseSnapshotId].includes(request.snapshotId) ||
      !request.assertionRequirementIds.every((id) =>
        job.input.requirements.some((requirement) => requirement.id === id),
      )
    )
      return yield* denied();
    const snapshot = yield* store.getSnapshot(request.snapshotId);
    if (!snapshot || snapshot.repositoryId !== job.input.repositoryId) return yield* denied();
    const overlay = Effect.fnUntraced(function* (
      id: C.ArtifactId,
      kind: "check-source" | "check-variant",
    ) {
      const artifact = yield* store.getArtifact(id);
      if (
        !artifact ||
        artifact.reviewId !== job.id ||
        artifact.snapshotId !== snapshot.id ||
        artifact.kind !== kind
      )
        return yield* denied();
      // The reviewed backend issuer checks task grants before registering either inline or reused text.
      // Only the exact immutable producer request supplies execution authority here.
      const content = yield* strict(checkContent, artifact.content);
      const serialized = JSON.stringify({ path: content.path, text: content.text });
      const reversed = JSON.stringify({ text: content.text, path: content.path });
      if (
        !testPath(content.path) ||
        content.text.includes("\0") ||
        Buffer.byteLength(content.text) > 65536 ||
        ![hash(serialized), hash(reversed)].includes(artifact.digest)
      )
        return yield* denied();
      const replaced = snapshot.files.find((file) => file.path === content.path);
      if (replaced && (replaced.kind !== "file" || !testPath(replaced.path)))
        return yield* denied();
      return {
        file: {
          path: content.path,
          bytes: Buffer.from(content.text),
          kind: "file" as const,
          mode: 0o444,
        },
        metadata: {
          artifactId: id,
          path: content.path,
          digest: artifact.digest,
          contentDigest: hash(content.text),
          replacedDigest: replaced?.digest ?? null,
        },
      };
    });
    // A production variant replays registered bytes from the review's earlier snapshot, or an
    // engine-derived single-site mutation of those bytes. It is never model text, so the artifact
    // names production paths and mutations while the worker derives and verifies the bytes.
    const productionOverlay = Effect.fnUntraced(function* (id: C.ArtifactId) {
      const artifact = yield* store.getArtifact(id);
      if (
        !artifact ||
        artifact.reviewId !== job.id ||
        artifact.snapshotId !== snapshot.id ||
        artifact.kind !== "production-variant"
      )
        return yield* denied();
      const content = yield* strict(C.ProductionVariant, artifact.content);
      if (
        artifact.digest !== Result.digest(Result.canonicalJson(content)) ||
        content.sourceSnapshotId !== job.baseSnapshotId ||
        new Set(content.paths).size !== content.paths.length
      )
        return yield* denied();
      const base = yield* store.getSnapshot(job.baseSnapshotId);
      if (!base || base.repositoryId !== job.input.repositoryId) return yield* denied();
      const submitted = new Map(snapshot.files.map((file) => [file.path, file]));
      const mutations = new Map<string, C.ProductionMutation>();
      for (const mutation of content.mutations ?? []) {
        if (
          mutations.has(mutation.path) ||
          !content.paths.includes(mutation.path) ||
          !Mutants.isMutablePath(mutation.path)
        )
          return yield* denied();
        mutations.set(mutation.path, mutation);
      }
      const files: Containers.WorkerFile[] = [];
      const metadata: Array<{
        artifactId: C.ArtifactId;
        path: string;
        digest: string;
        contentDigest: string;
        replacedDigest: string | null;
      }> = [];
      for (const path of content.paths) {
        const entry = base.files.find((file) => file.path === path);
        if (
          !safePath(path) ||
          reservedPath(path) ||
          testPath(path) ||
          !entry ||
          entry.kind !== "file"
        )
          return yield* denied();
        const replaced = submitted.get(path);
        if (replaced && replaced.kind !== "file") return yield* denied();
        const recorded = yield* source.read(base.id, path);
        if (
          recorded.reviewId !== null ||
          recorded.snapshotId !== base.id ||
          recorded.kind !== "source"
        )
          return yield* denied();
        const decoded = yield* strict(sourceContent, recorded.content);
        if (decoded.path !== path) return yield* denied();
        const bytes =
          "text" in decoded ? Buffer.from(decoded.text) : Buffer.from(decoded.data, "base64");
        if (hash(bytes) !== entry.digest) return yield* denied();
        const mutation = mutations.get(path) ?? null;
        if (mutation !== null) {
          if (!("text" in decoded)) return yield* denied();
          const mutated = Mutants.apply(decoded.text, mutation.operator, mutation.line);
          if (mutated === null) return yield* denied();
          const mutatedBytes = Buffer.from(mutated);
          if (hash(mutatedBytes) !== mutation.fileDigest) return yield* denied();
          files.push({ path, bytes: mutatedBytes, kind: "file", mode: 0o444 });
          metadata.push({
            artifactId: id,
            path,
            digest: artifact.digest,
            contentDigest: mutation.fileDigest,
            replacedDigest: replaced?.digest ?? null,
          });
          continue;
        }
        files.push({ path, bytes, kind: "file", mode: 0o444 });
        metadata.push({
          artifactId: id,
          path,
          digest: artifact.digest,
          contentDigest: entry.digest,
          replacedDigest: replaced?.digest ?? null,
        });
      }
      return { id, files, metadata };
    });
    const checkSource = yield* overlay(request.sourceArtifactId, "check-source");
    const variant =
      request.variantArtifactId === null || request.variantArtifactId === undefined
        ? null
        : yield* overlay(request.variantArtifactId, "check-variant");
    if (variant?.file.path === checkSource.file.path) return yield* denied();
    const production =
      request.productionVariantArtifactId === null ||
      request.productionVariantArtifactId === undefined
        ? null
        : yield* productionOverlay(request.productionVariantArtifactId);
    return { request, job, task, snapshot, checkSource, variant, production };
  });
  const materialize = Effect.fnUntraced(function* (
    snapshot: C.SourceSnapshot,
    overlays: ReadonlyArray<Containers.WorkerFile>,
    signal: AbortSignal,
    deadline: number,
  ) {
    if (snapshot.files.length > 10000)
      return yield* error(
        "EXECUTION_LIMIT",
        "The snapshot has too many entries for this execution profile.",
      );
    const names = new Map<string, C.SnapshotFile>();
    for (const file of snapshot.files) {
      if (
        !safePath(file.path) ||
        reservedPath(file.path) ||
        names.has(file.path) ||
        !/^[a-f0-9]{64}$/.test(file.digest) ||
        (file.mode & 0o170000) !== (file.kind === "file" ? 0o100000 : 0o120000)
      )
        return yield* error(
          "EXECUTION_LIMIT",
          "The snapshot contains an unsupported path, type or manifest entry.",
        );
      names.set(file.path, file);
    }
    for (const file of [...snapshot.files, ...overlays])
      for (let i = 1; i < file.path.split("/").length; i++)
        if (names.has(file.path.split("/").slice(0, i).join("/"))) return yield* denied();
    const files: Containers.WorkerFile[] = [];
    let bytes = 0;
    for (const entry of snapshot.files) {
      if (signal.aborted)
        return yield* error(
          "WORKER_CANCELLED",
          "The managed check was cancelled while copying source.",
        );
      if (Date.now() >= deadline)
        return yield* error(
          "WORKER_TIMEOUT",
          "The managed check reached its source-copy deadline.",
        );
      const artifact = yield* source.read(snapshot.id, entry.path);
      if (
        artifact.reviewId !== null ||
        artifact.snapshotId !== snapshot.id ||
        artifact.kind !== "source"
      )
        return yield* denied();
      const content = yield* strict(sourceContent, artifact.content);
      if (content.path !== entry.path) return yield* denied();
      const data =
        "text" in content ? Buffer.from(content.text) : Buffer.from(content.data, "base64");
      if (hash(data) !== entry.digest) return yield* denied();
      bytes += data.length;
      if (bytes > 64 * 1024 * 1024)
        return yield* error("EXECUTION_LIMIT", "The snapshot exceeds the disposable copy limit.");
      files.push({ path: entry.path, bytes: data, kind: entry.kind, mode: entry.mode });
    }
    return files;
  });
  const execute = Effect.fn("ManagedWorker.execute")(function* (
    bound: Effect.Success<ReturnType<typeof registration>>,
    remaining: C.ReviewLimits,
    signal: AbortSignal,
    started: number,
  ) {
    const startedAt = new Date(started).toISOString();
    const { request, job, snapshot, checkSource, variant, production } = bound;
    const snapshotDigest = hash(Result.canonicalJson(snapshot.files));
    const productionMetadata = production?.metadata ?? null;
    const overlays = [
      checkSource.file,
      ...(variant ? [variant.file] : []),
      ...(production?.files ?? []),
    ];
    const overlaysDigest = Result.overlayDigest(
      checkSource.metadata,
      variant?.metadata ?? null,
      productionMetadata,
    );

    const progress: {
      preparation: Result.PhaseArtifact | null;
      check: Result.PhaseArtifact | null;
      plan: Preparation.PreparationPlan | null;
    } = { preparation: null, check: null, plan: null };
    let tests = Result.emptyDetails();
    let outcome: C.CheckObservation["outcome"] = "setup_failed";
    const limits: string[] = [];
    const budget = Math.min(
      remaining.jobMs,
      bound.task.remaining.jobMs,
      job.profile.limits.jobMs,
      job.input.mode === "automatic" ? 90000 : 1200000,
    );
    const timeLeft = () => Math.max(0, budget - (Date.now() - started));
    if (signal.aborted) outcome = "cancelled";
    else if (timeLeft() === 0) outcome = "timeout";
    else {
      const attempt = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const files = yield* restore(materialize(snapshot, overlays, signal, started + budget));
          const plan = yield* restore(preparation.plan(snapshot.repositoryId, files));
          progress.plan = plan;
          if (timeLeft() === 0) {
            outcome = "timeout";
            return;
          }
          const workspace = yield* restore(
            containers.provision(files, plan, {
              reviewId: job.id,
              files: overlays,
              sourcePath: checkSource.file.path,
              signal,
              deadline: started + budget,
            }),
          );
          const execution = yield* Effect.exit(
            restore(
              Effect.gen(function* () {
                progress.preparation = yield* preparation.prepare(
                  workspace,
                  Math.max(
                    1,
                    Math.min(
                      300000,
                      remaining.preparationMs,
                      bound.task.remaining.preparationMs,
                      timeLeft(),
                    ),
                  ),
                  signal,
                );
                if (progress.preparation.termination !== "exited") {
                  outcome = terminated(progress.preparation);
                  return;
                }
                const preparationIntegrity = Result.completionLimit(
                  progress.preparation,
                  snapshotDigest,
                  overlaysDigest,
                );
                if (preparationIntegrity) {
                  limits.push(preparationIntegrity);
                  if (progress.preparation.integrity?.setupError)
                    tests = { ...tests, setupErrors: [progress.preparation.integrity.setupError] };
                  return;
                }
                if (!progress.preparation.result || progress.preparation.result.truncated) {
                  limits.push("Dependency preparation did not produce complete verified source.");
                  return;
                }
                const preparedRaw = yield* Effect.try({
                  try: () => JSON.parse(progress.preparation!.result!.text) as unknown,
                  catch: () =>
                    error("WORKER_RESULT", "Dependency preparation returned invalid metadata."),
                });
                const prepared = yield* Schema.decodeUnknownEffect(Result.PreparationDetails, {
                  onExcessProperty: "error",
                })(preparedRaw).pipe(
                  Effect.mapError(() =>
                    error("WORKER_RESULT", "Dependency preparation returned invalid metadata."),
                  ),
                );
                if (prepared.limit) limits.push(prepared.limit);
                if (prepared.setupError) tests = { ...tests, setupErrors: [prepared.setupError] };
                if (
                  progress.preparation.exitCode !== 0 ||
                  !prepared.verified ||
                  prepared.limit ||
                  prepared.setupError
                ) {
                  if (!prepared.limit && !prepared.setupError)
                    limits.push("Captured source was not verified after preparation.");
                  return;
                }
                if (timeLeft() === 0) {
                  outcome = "timeout";
                  return;
                }
                progress.check = yield* Effect.uninterruptibleMask((restoreCheck) =>
                  Effect.gen(function* () {
                    const handle = yield* containers.start({
                      ...workspace.checkProfile,
                      timeoutMs: Math.max(
                        1,
                        Math.min(
                          60000,
                          remaining.checkMs,
                          bound.task.remaining.checkMs,
                          timeLeft(),
                        ),
                      ),
                    });
                    const completed = yield* Effect.exit(
                      restoreCheck(containers.wait(handle, signal)),
                    );
                    yield* containers.stop(handle);
                    if (Exit.isFailure(completed)) return yield* Effect.failCause(completed.cause);
                    return { ...completed.value, stopped: true };
                  }),
                );
                outcome = terminated(progress.check);
                if (progress.check.termination !== "exited") return;
                const checkIntegrity = Result.completionLimit(
                  progress.check,
                  snapshotDigest,
                  overlaysDigest,
                );
                if (checkIntegrity) {
                  outcome = "setup_failed";
                  limits.push(checkIntegrity);
                  if (progress.check.integrity?.setupError)
                    tests = { ...tests, setupErrors: [progress.check.integrity.setupError] };
                  return;
                }
                if (!progress.check.result || progress.check.result.truncated) {
                  outcome = "setup_failed";
                  limits.push("The required Vitest result is missing or truncated.");
                  return;
                }
                tests = yield* Effect.try({
                  try: () => Result.decodeDetails(JSON.parse(progress.check!.result!.text)),
                  catch: () =>
                    error("WORKER_RESULT", "The Vitest result is invalid or incomplete."),
                });
                if (
                  tests.setupErrors.length !== 0 ||
                  tests.runtimeErrors.length !== 0 ||
                  ![0, 1].includes(progress.check.exitCode ?? -1) ||
                  (progress.check.exitCode === 0 && tests.failed !== 0) ||
                  (progress.check.exitCode === 1 && tests.failed === 0)
                )
                  outcome = "setup_failed";
                if (tests.runtimeErrors.length !== 0)
                  limits.push("Runtime exceptions prevented complete assertion evidence.");
                if (tests.emptySelection) limits.push("No executed Vitest test case was reported.");
                if (!progress.check.environment)
                  limits.push("The actual producing tool environment was not recorded.");
              }),
            ),
          );
          yield* containers.discard(workspace.id);
          if (Exit.isFailure(execution)) return yield* Effect.failCause(execution.cause);
        }),
      );
      yield* attempt.pipe(
        Effect.catch((cause) => {
          if (cause.code === "WORKER_CANCELLED" || cause.code === "WORKER_TIMEOUT")
            return Effect.sync(() => {
              outcome = cause.code === "WORKER_CANCELLED" ? "cancelled" : "timeout";
            });
          if (["WORKER_DENIED", "SOURCE_DENIED"].includes(cause.code)) return Effect.fail(cause);
          if (cause.retry === "uncertain") return Effect.fail(cause);
          return Effect.sync(() => {
            limits.push(cause.message);
            outcome = "setup_failed";
          });
        }),
      );
    }
    if (phaseTruncated(progress.preparation) || phaseTruncated(progress.check))
      limits.push("Captured output was truncated; execution evidence is incomplete.");
    const environment = progress.check?.environment ?? progress.preparation?.environment ?? null;
    const environmentDigest = Result.environmentDigest(environment);
    const result = yield* Effect.try({
      try: () =>
        Result.decodeArtifact({
          version: 2,
          reviewId: job.id,
          taskId: request.taskId,
          snapshotId: request.snapshotId,
          request,
          snapshotDigest,
          source: checkSource.metadata,
          variant: variant?.metadata ?? null,
          production: productionMetadata,
          environment,
          environmentDigest,
          preparationPlan: progress.plan,
          preparation: progress.preparation,
          check: progress.check,
          outcome,
          evidence:
            outcome === "completed" &&
            tests.executed > 0 &&
            tests.setupErrors.length === 0 &&
            tests.runtimeErrors.length === 0 &&
            limits.length === 0
              ? "executed"
              : "inconclusive",
          tests,
          limits,
          startedAt,
          finishedAt: new Date().toISOString(),
        }),
      catch: () => error("WORKER_RESULT", "The managed execution result failed validation."),
    });
    const artifactId = Schema.decodeUnknownSync(C.ArtifactId)(`check-result-${request.checkId}`);
    const content = Schema.decodeUnknownSync(C.JsonObject)(result);
    yield* store.putArtifact({
      id: artifactId,
      reviewId: job.id,
      snapshotId: snapshot.id,
      kind: "check-result",
      content,
      digest: Result.artifactDigest(result),
    });
    const observation = yield* strict(C.CheckObservation, {
      id: `observation-${request.checkId}`,
      request,
      outcome,
      exitCode: progress.check?.exitCode ?? progress.preparation?.exitCode ?? null,
      resultArtifactId: artifactId,
      environmentDigest,
      truncated: phaseTruncated(progress.preparation) || phaseTruncated(progress.check),
    });
    yield* store.putObservation(job.id, observation);
    return observation;
  });
  const run = Effect.fn("ManagedWorker.run")(function* (
    request: C.CheckRequest,
    rawLimits: C.ReviewLimits,
    signal: AbortSignal,
  ) {
    const started = Date.now();
    const remaining = yield* strict(C.ReviewLimits, rawLimits);
    const bound = yield* registration(request);
    return yield* capacity.withJob(
      bound.job.id,
      Effect.gen(function* () {
        const existing = (yield* store.listObservations(bound.job.id)).find(
          (observation) => observation.request.checkId === request.checkId,
        );
        if (existing) {
          if (!sameRequest(existing.request, bound.request)) return yield* denied();
        }
        const resultId = Schema.decodeUnknownSync(C.ArtifactId)(`check-result-${request.checkId}`);
        const saved = yield* store.getArtifact(resultId);
        if (saved) {
          if (
            saved.kind !== "check-result" ||
            saved.reviewId !== bound.job.id ||
            saved.snapshotId !== bound.snapshot.id
          )
            return yield* denied();
          const result = yield* Effect.try({
            try: () => Result.decodeArtifact(saved.content),
            catch: () => error("WORKER_RESULT", "The saved managed result is invalid."),
          });
          if (
            saved.digest !== Result.artifactDigest(result) ||
            !sameRequest(result.request, bound.request) ||
            result.reviewId !== bound.job.id ||
            result.snapshotDigest !== hash(Result.canonicalJson(bound.snapshot.files)) ||
            Result.canonicalJson(result.source) !==
              Result.canonicalJson(bound.checkSource.metadata) ||
            Result.canonicalJson(result.variant) !==
              Result.canonicalJson(bound.variant?.metadata ?? null) ||
            Result.canonicalJson(result.production ?? null) !==
              Result.canonicalJson(bound.production?.metadata ?? null)
          )
            return yield* denied();
          // A crash after the immutable result write must not execute the same check again.
          const recovered = yield* strict(C.CheckObservation, {
            id: `observation-${request.checkId}`,
            request: bound.request,
            outcome: result.outcome,
            exitCode: result.check?.exitCode ?? result.preparation?.exitCode ?? null,
            resultArtifactId: resultId,
            environmentDigest: result.environmentDigest,
            truncated: phaseTruncated(result.preparation) || phaseTruncated(result.check),
          });
          if (existing) {
            if (Result.canonicalJson(existing) !== Result.canonicalJson(recovered))
              return yield* denied();
            return existing;
          }
          yield* store.putObservation(bound.job.id, recovered);
          return recovered;
        }
        if (existing)
          return yield* error(
            "WORKER_RESULT",
            "The saved observation has no valid protected result; replay is denied.",
          );
        const attemptId = `check-execution-${request.checkId}`;
        if ((yield* store.listAttempts(bound.job.id)).some((attempt) => attempt.id === attemptId))
          return yield* new C.ReviewError({
            code: "WORKER_RECONCILIATION",
            message: "An existing managed attempt requires reconciliation before replay.",
            field: null,
            retry: "uncertain",
          });
        const attempt: Store.StoredAttempt = {
          id: attemptId,
          taskId: request.taskId,
          state: "running",
          requestDigest: hash(Result.canonicalJson(bound.request)),
          remoteStop: "unknown",
        };
        yield* store.putAttempt(attempt);
        const completed = yield* Effect.exit(execute(bound, remaining, signal, started));
        if (Exit.isFailure(completed)) {
          // Typed failures can report known local cleanup; interruption/defects remain uncertain.
          const failure = Exit.findErrorOption(completed);
          const knownStop =
            Option.isSome(failure) &&
            failure.value.retry !== "uncertain" &&
            !Exit.hasDies(completed) &&
            !Exit.hasInterrupts(completed);
          yield* store.putAttempt({
            ...attempt,
            state: knownStop ? "failed" : "uncertain",
            remoteStop: knownStop ? "confirmed" : "unknown",
          });
          return yield* Effect.failCause(completed.cause);
        }
        yield* store.putAttempt({
          ...attempt,
          state: completed.value.outcome === "cancelled" ? "cancelled" : "completed",
          remoteStop: "confirmed",
        });
        return completed.value;
      }),
    );
  });
  return ManagedWorker.of({ run });
});
export const layer = Layer.effect(ManagedWorker, make);
