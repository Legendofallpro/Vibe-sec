import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import * as DateTime from "effect/DateTime";
import * as Result from "../worker/VitestResult.ts";
import * as Containers from "../worker/ContainerController.ts";
import type * as Preparation from "../input/SecretPreparation.ts";
import * as Store from "../ReviewStore.ts";
import { leadsForInvestigation } from "./DiagnosticService.ts";
import * as Diagnostics from "./DiagnosticService.ts";
import { readDiagnosticLock, type DiagnosticLock } from "./DiagnosticLock.ts";
import * as Advisory from "./AdvisoryStore.ts";
import type * as D from "../../../../../packages/contracts/src/review/diagnostics.ts";

const decodeArtifact = Schema.decodeUnknownSync(C.ArtifactId);
const asJson = Schema.decodeUnknownSync(C.JsonObject);
const lockPath = NodeURL.fileURLToPath(
  new URL("../worker/images/diagnostics.lock.json", import.meta.url),
);
/** Advisory bytes live outside the repository. A scan never downloads them. */
const advisoryRoot = NodePath.join(NodeOS.tmpdir(), "vibe-sec-osv-advisory");

const unavailableResult = (request: Diagnostics.ContainerRequest): Diagnostics.ContainerResult => ({
  tool: request.tool,
  exitCode: null,
  termination: "exited",
  stdout: "",
  stderr: "The diagnostic container is unavailable.",
  truncated: false,
  toolVersion: "unavailable",
  imageDigest: request.imageDigest,
});

const readPins = (override: DiagnosticLock | null | undefined): DiagnosticLock | null => {
  if (override !== undefined) return override;
  try {
    return readDiagnosticLock(lockPath);
  } catch {
    return null;
  }
};

const imageReference = (tool: D.DiagnosticTool, digest: string) => {
  try {
    const raw = JSON.parse(NodeFS.readFileSync(lockPath, "utf8")) as Record<
      string,
      { image?: unknown }
    >;
    const name = raw[tool]?.image;
    if (typeof name === "string" && name.length > 0) return `${name}@${digest}`;
  } catch {
    // The digest still identifies the image when the lock cannot be read here.
  }
  return digest;
};

/**
 * One diagnostic container on the capacity lease the worker already holds.
 * The snapshot, rules and advisory database are read-only. The network is off.
 * Only the container this call names is removed.
 */
export const dockerContainers = (
  docker: Containers.DockerCommands["Service"],
  capacity: Containers.ExecutionCapacity["Service"],
  snapshotRoot: string,
  databaseRoot: string,
): Diagnostics.DiagnosticContainers["Service"] =>
  Diagnostics.DiagnosticContainers.of({
    run: (request) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const lease = yield* restore(capacity.acquireContainer());
          const name = `review-diagnostic-${request.tool}-${lease.slice(0, 8)}`;
          const release = Effect.uninterruptible(
            docker
              .run(["rm", "-f", name], undefined, 5000)
              .pipe(
                Effect.ignore,
                Effect.andThen(capacity.releaseContainer(lease).pipe(Effect.ignore)),
              ),
          );
          const rules = NodePath.join(NodePath.dirname(lockPath), "diagnostics", "rules");
          const mounts = [
            "--mount",
            `type=bind,source=${snapshotRoot},target=/snapshot,readonly`,
            "--mount",
            `type=bind,source=${rules},target=/rules,readonly`,
          ];
          if (request.tool === "osv-scanner") {
            mounts.push("--mount", `type=bind,source=${databaseRoot},target=/advisory,readonly`);
          }
          const outcome = yield* Effect.ensuring(
            restore(
              docker.run(
                [
                  "run",
                  "--name",
                  name,
                  "--network",
                  "none",
                  "--read-only",
                  "--pull",
                  "never",
                  "--cap-drop",
                  "ALL",
                  "--entrypoint",
                  request.argv[0] ?? request.tool,
                  ...mounts,
                  imageReference(request.tool, request.imageDigest),
                  ...request.argv.slice(1),
                ],
                undefined,
                request.timeoutMs,
                request.signal,
              ),
            ).pipe(Effect.result),
            release,
          );
          if (outcome._tag === "Failure") return unavailableResult(request);
          return {
            tool: request.tool,
            exitCode: outcome.success.exitCode,
            termination: outcome.success.termination,
            stdout: Buffer.from(outcome.success.stdout.data).toString("utf8"),
            stderr: Buffer.from(outcome.success.stderr.data).toString("utf8"),
            truncated: outcome.success.stdout.truncated || outcome.success.stderr.truncated,
            toolVersion: request.toolVersion,
            imageDigest: request.imageDigest,
          };
        }),
      ).pipe(Effect.orElseSucceed(() => unavailableResult(request))),
  });

/** A missing tool or database is recorded on the observation. It does not by itself limit the review. */
export const coverageWasLimited = (observation: D.DiagnosticObservation) => {
  if (observation.outcome === "completed" || observation.outcome === "cancelled") return false;
  if (observation.outcome === "timeout") return true;
  return observation.errors.some((error) =>
    /withheld|could not be read|could not be mapped|known secret|could not be stored|JSON report|exited with code|no package sources/i.test(
      error,
    ),
  );
};

const limitsFor = (job: C.ReviewJob, supplied?: C.ReviewLimits): C.ReviewLimits =>
  supplied ?? job.profile.limits;

/**
 * Run both pinned scanners for one accepted review and store sealed leads.
 * The caller supplies the open preparation session and the worker's capacity.
 */
export const runReviewDiagnostics = (input: {
  readonly job: C.ReviewJob;
  readonly session: Preparation.SecretPreparation["Service"];
  readonly signal: AbortSignal;
  readonly store: Store.ReviewStore["Service"];
  readonly containers?: Diagnostics.DiagnosticContainers["Service"];
  readonly advisories?: Advisory.AdvisoryCache["Service"];
  readonly pins?: DiagnosticLock | null;
  readonly capacity?: Containers.ExecutionCapacity["Service"];
  readonly docker?: Containers.DockerCommands["Service"];
  /** Remaining review budget. The pipeline passes the original deadline, not a fresh one. */
  readonly limits?: C.ReviewLimits;
}) =>
  Effect.gen(function* () {
    if (input.session.mode !== "closed-model-text-v1") return [];
    const snapshot = yield* input.store.getSnapshot(input.job.snapshotId);
    if (!snapshot) return [];
    let pins = readPins(input.pins);
    const advisories =
      input.advisories ??
      (yield* Advisory.AdvisoryCache.pipe(
        Effect.provide(Advisory.filesystemCacheLayer(advisoryRoot)),
      ));
    const containers =
      input.containers ??
      (input.docker && input.capacity
        ? dockerContainers(input.docker, input.capacity, snapshot.root, advisoryRoot)
        : Diagnostics.DiagnosticContainers.of({
            run: (request) => Effect.succeed(unavailableResult(request)),
          }));
    const diagnostics = yield* Diagnostics.DiagnosticService.pipe(
      Effect.provide(
        Diagnostics.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Diagnostics.DiagnosticOutputSeal, {
                seal: (_snapshotId, text, admit) => input.session.sealOutput(text, admit),
              }),
              Layer.succeed(Diagnostics.SnapshotFiles, {
                list: (id) =>
                  Effect.gen(function* () {
                    if (id !== input.job.snapshotId) {
                      return yield* new C.ReviewError({
                        code: "SOURCE_DENIED",
                        message: "Diagnostics can only list the accepted snapshot.",
                        field: null,
                        retry: "none",
                      });
                    }
                    return snapshot.files.map((file) => ({ path: file.path }));
                  }),
              }),
              Layer.succeed(Diagnostics.DiagnosticPins, {
                get: (tool) => Effect.succeed(pins ? pins[tool] : null),
              }),
              Layer.succeed(Diagnostics.DiagnosticArtifacts, {
                put: (artifact) =>
                  Effect.gen(function* () {
                    const id = decodeArtifact(artifact.id);
                    yield* input.store.putArtifact({
                      id,
                      reviewId: input.job.id,
                      snapshotId: input.job.snapshotId,
                      kind: "diagnostic-raw",
                      content: artifact.content,
                      digest: Result.digest(Result.canonicalJson(artifact.content)),
                    });
                    return id;
                  }),
                read: (id) =>
                  Effect.gen(function* () {
                    const found = yield* input.store.getArtifact(id);
                    if (!found || found.reviewId !== input.job.id) return null;
                    return found.content;
                  }),
              }),
              Layer.succeed(Advisory.AdvisoryCache, advisories),
              Layer.succeed(Diagnostics.DiagnosticContainers, containers),
            ),
          ),
        ),
      ),
    );
    const events = yield* input.store.events(input.job.id);
    const observations = [];
    for (const tool of ["semgrep-ce", "osv-scanner"] as const) {
      const pin = pins?.[tool];
      const advisory =
        tool === "osv-scanner" ? (yield* advisories.read(Advisory.OSV_NPM_SOURCE)).digest : null;
      const configurationDigest = pin?.configurationDigest ?? "0".repeat(64);
      const intentId = `diagnostic-run:${input.job.snapshotId}:${tool}:${configurationDigest}:${advisory ?? "none"}`;
      if (input.signal.aborted) {
        observations.push(
          yield* diagnostics.run(
            {
              snapshotId: input.job.snapshotId,
              tool,
              configurationDigest,
              advisoryDigest: advisory,
            },
            limitsFor(input.job, input.limits),
            input.signal,
          ),
        );
        continue;
      }
      const retained = events.find(
        (event) => event.type === "diagnostic.retained" && event.payload.intentId === intentId,
      );
      if (retained && typeof retained.payload.artifactId === "string") {
        const found = yield* input.store.getArtifact(decodeArtifact(retained.payload.artifactId));
        const decoded =
          found &&
          found.reviewId === input.job.id &&
          found.snapshotId === input.job.snapshotId &&
          found.kind === "diagnostic-observation"
            ? yield* Schema.decodeUnknownEffect(C.DiagnosticObservation)(found.content).pipe(
                Effect.option,
              )
            : Option.none();
        if (
          Option.isSome(decoded) &&
          decoded.value.request.snapshotId === input.job.snapshotId &&
          decoded.value.request.tool === tool &&
          decoded.value.request.configurationDigest === configurationDigest &&
          decoded.value.request.advisoryDigest === advisory
        ) {
          observations.push(decoded.value);
          continue;
        }
      }
      const observation = yield* diagnostics.run(
        {
          snapshotId: input.job.snapshotId,
          tool,
          configurationDigest,
          advisoryDigest: advisory,
        },
        limitsFor(input.job, input.limits),
        input.signal,
      );
      observations.push(observation);
      const at = DateTime.formatIso(yield* DateTime.now);
      const retainedContent = asJson(observation);
      const retainedId = decodeArtifact(`diagnostic-observation-${observation.id}`);
      yield* input.store.putArtifact({
        id: retainedId,
        reviewId: input.job.id,
        snapshotId: input.job.snapshotId,
        kind: "diagnostic-observation",
        content: retainedContent,
        digest: Result.digest(Result.canonicalJson(retainedContent)),
      });
      yield* input.store.appendNext(input.job.id, {
        type: "diagnostic.retained",
        handler: "information",
        intentId,
        at,
        payload: {
          artifactId: retainedId,
          tool,
          snapshotId: input.job.snapshotId,
          configurationDigest,
          advisoryDigest: advisory,
        },
      });
      if (observation.alerts.length === 0 && !coverageWasLimited(observation)) continue;
      if (observation.alerts.length > 0) {
        const leads = leadsForInvestigation(observation);
        const content = asJson({ observationId: observation.id, leads });
        const id = decodeArtifact(`diagnostic-leads-${observation.id}`);
        yield* input.store.putArtifact({
          id,
          reviewId: input.job.id,
          snapshotId: input.job.snapshotId,
          kind: "diagnostic-leads",
          content,
          digest: Result.digest(Result.canonicalJson(content)),
        });
        yield* input.store.appendNext(input.job.id, {
          type: "diagnostic.leads",
          handler: "information",
          intentId: `diagnostic:${observation.id}`,
          at,
          payload: { observationId: observation.id, artifactId: id, outcome: observation.outcome },
        });
      } else {
        const content = asJson({
          observationId: observation.id,
          outcome: observation.outcome,
          errors: observation.errors,
        });
        yield* input.store.putArtifact({
          id: decodeArtifact(`diagnostic-coverage-${observation.id}`),
          reviewId: input.job.id,
          snapshotId: input.job.snapshotId,
          kind: "diagnostic-coverage",
          content,
          digest: Result.digest(Result.canonicalJson(content)),
        });
      }
    }
    return observations;
  });

/** Same scan as `runReviewDiagnostics`, plus whether the review itself should stay partial. */
export const diagnoseReview = (input: Parameters<typeof runReviewDiagnostics>[0]) =>
  runReviewDiagnostics(input).pipe(
    Effect.map((observations) => ({
      observations,
      partial: observations.some(coverageWasLimited),
    })),
  );
