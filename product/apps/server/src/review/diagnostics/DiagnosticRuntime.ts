import * as NodeOS from "node:os";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Result from "../worker/VitestResult.ts";
import * as Containers from "../worker/ContainerController.ts";
import type * as Preparation from "../input/SecretPreparation.ts";
import * as Store from "../ReviewStore.ts";
import { leadsForInvestigation } from "./DiagnosticService.ts";
import * as Diagnostics from "./DiagnosticService.ts";
import { readDiagnosticLock, type DiagnosticLock } from "./DiagnosticLock.ts";
import * as Advisory from "./AdvisoryStore.ts";
import type * as D from "../../../../../packages/contracts/src/review/diagnostics.ts";

const decodeArtifactId = Schema.decodeEffect(C.ArtifactId);
const decodeArtifact = (value: string) =>
  decodeArtifactId(value).pipe(
    Effect.mapError(
      () =>
        new C.ReviewError({
          code: "DIAGNOSTIC_ARTIFACT",
          message: "A diagnostic artifact id could not be read.",
          field: null,
          retry: "none",
        }),
    ),
  );
const decodeObservation = Schema.decodeUnknownEffect(C.DiagnosticObservation);
const decodeJsonObject = Schema.decodeUnknownEffect(C.JsonObject);
const decodeJson = (value: unknown) =>
  decodeJsonObject(value).pipe(
    Effect.mapError(
      () =>
        new C.ReviewError({
          code: "DIAGNOSTIC_ARTIFACT",
          message: "A diagnostic observation could not be stored.",
          field: null,
          retry: "none",
        }),
    ),
  );
const lockPath = NodeURL.fileURLToPath(
  new URL("../worker/images/diagnostics.lock.json", import.meta.url),
);
const parentDirectory = (path: string) => {
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? path : path.slice(0, slash);
};
const joinPath = (root: string, ...parts: readonly string[]) =>
  [root.replace(/\/$/, ""), ...parts].join("/");
/** Advisory bytes live outside the repository. A scan never downloads them. */
export const advisoryCacheRoot = joinPath(NodeOS.tmpdir(), "vibe-sec-osv-advisory");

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

const readPins = (override: DiagnosticLock | null | undefined, text: string | null) => {
  if (override !== undefined) return override;
  if (text === null) return null;
  try {
    return readDiagnosticLock(text);
  } catch {
    return null;
  }
};

const imageReference = (text: string | null, tool: D.DiagnosticTool, digest: string) => {
  if (text === null) return digest;
  try {
    const raw = JSON.parse(text) as Record<string, { image?: unknown }>;
    const name = raw[tool]?.image;
    if (typeof name === "string" && name.length > 0) return `${name}@${digest}`;
  } catch {
    // The digest still identifies the image when the lock text cannot be read.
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
          const rules = joinPath(parentDirectory(lockPath), "diagnostics", "rules");
          const lockText = yield* FileSystem.FileSystem.pipe(
            Effect.flatMap((fs) => fs.readFileString(lockPath)),
            Effect.provide(NodeServices.layer),
            Effect.option,
          );
          const mounts = [
            "--mount",
            `type=bind,source=${snapshotRoot},target=/snapshot,readonly`,
            "--mount",
            `type=bind,source=${rules},target=/rules,readonly`,
          ];
          if (request.tool === "osv-scanner") {
            // The pinned image reads the zip at $HOME/.cache/osv-scalibr/npm/all.zip.
            // The cache directory on disk stays osv-scanner/npm/all.zip.
            mounts.push(
              "--mount",
              `type=bind,source=${joinPath(databaseRoot, "osv-scanner")},target=/osv-home/.cache/osv-scalibr,readonly`,
            );
          }
          // Semgrep writes its settings under HOME, and Python needs /tmp.
          // The snapshot, rules, and advisory zip stay read-only.
          const home = request.tool === "osv-scanner" ? "/osv-home" : "/tmp";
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
                  "--tmpfs",
                  "/tmp",
                  "-e",
                  `HOME=${home}`,
                  "--pull",
                  "never",
                  "--cap-drop",
                  "ALL",
                  "--entrypoint",
                  request.argv[0] ?? request.tool,
                  ...mounts,
                  imageReference(
                    Option.isSome(lockText) ? lockText.value : null,
                    request.tool,
                    request.imageDigest,
                  ),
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

const isBenignSemgrepScopeNotice = (error: string) =>
  error ===
    "Semgrep rules cover JavaScript and TypeScript only. Other snapshot files are outside that scope." ||
  /^\[[\d.]+\]\[WARNING\]:.*--x-/i.test(error);

/** Partial and timed-out scans limit the review. A missing pin or database is recorded and does not. */
export const coverageWasLimited = (observation: D.DiagnosticObservation) => {
  if (observation.outcome === "completed" || observation.outcome === "cancelled") return false;
  if (observation.outcome === "timeout") return true;
  if (observation.outcome === "partial") {
    if (
      observation.request.tool === "semgrep-ce" &&
      observation.skippedPaths.length === 0 &&
      observation.errors.length > 0 &&
      observation.errors.every(isBenignSemgrepScopeNotice)
    )
      return false;
    return true;
  }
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
    const lockText =
      input.pins !== undefined
        ? null
        : yield* FileSystem.FileSystem.pipe(
            Effect.flatMap((fs) => fs.readFileString(lockPath)),
            Effect.provide(NodeServices.layer),
            Effect.option,
          );
    const pins = readPins(
      input.pins,
      lockText !== null && Option.isSome(lockText) ? lockText.value : null,
    );
    const advisories =
      input.advisories ??
      (yield* Advisory.AdvisoryCache.pipe(
        Effect.provide(Advisory.filesystemCacheLayer(advisoryCacheRoot)),
      ));
    const containers =
      input.containers ??
      (input.docker && input.capacity
        ? dockerContainers(input.docker, input.capacity, snapshot.root, advisoryCacheRoot)
        : Diagnostics.DiagnosticContainers.of({
            run: (request) => Effect.succeed(unavailableResult(request)),
          }));
    const recordPublished = (observation: D.DiagnosticObservation) =>
      Effect.gen(function* () {
        const advisory = observation.request.advisoryDigest ?? "none";
        const intentId = `diagnostic-run:${observation.request.snapshotId}:${observation.request.tool}:${observation.request.configurationDigest}:${advisory}`;
        const alreadyRetained = (yield* input.store.events(input.job.id)).some(
          (event) => event.type === "diagnostic.retained" && event.payload.intentId === intentId,
        );
        if (alreadyRetained) return;
        const at = DateTime.formatIso(yield* DateTime.now);
        const retainedContent = yield* decodeJson(observation);
        const retainedId = yield* decodeArtifact(
          Store.diagnosticArtifactId("observation", input.job.id, observation.id),
        );
        yield* input.store.putArtifact({
          id: retainedId,
          reviewId: input.job.id,
          snapshotId: input.job.snapshotId,
          kind: "diagnostic-observation",
          content: retainedContent,
          digest: Result.digest(Result.canonicalJson(retainedContent)),
        });
        if (observation.alerts.length > 0) {
          const leads = leadsForInvestigation(observation);
          const content = yield* decodeJson({ observationId: observation.id, leads });
          const id = yield* decodeArtifact(
            Store.diagnosticArtifactId("leads", input.job.id, observation.id),
          );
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
            payload: {
              observationId: observation.id,
              artifactId: id,
              outcome: observation.outcome,
            },
          });
        } else if (coverageWasLimited(observation)) {
          const content = yield* decodeJson({
            observationId: observation.id,
            outcome: observation.outcome,
            errors: observation.errors,
          });
          yield* input.store.putArtifact({
            id: yield* decodeArtifact(
              Store.diagnosticArtifactId("coverage", input.job.id, observation.id),
            ),
            reviewId: input.job.id,
            snapshotId: input.job.snapshotId,
            kind: "diagnostic-coverage",
            content,
            digest: Result.digest(Result.canonicalJson(content)),
          });
        }
        // After the leads or coverage, and still inside the preparation permit.
        yield* input.store.appendNext(input.job.id, {
          type: "diagnostic.retained",
          handler: "information",
          intentId,
          at,
          payload: {
            artifactId: retainedId,
            tool: observation.request.tool,
            snapshotId: observation.request.snapshotId,
            configurationDigest: observation.request.configurationDigest,
            advisoryDigest: observation.request.advisoryDigest,
          },
        });
      });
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
                    const id = yield* decodeArtifact(artifact.id);
                    // Raw scanner bytes are content-addressed and shared by every review of the
                    // snapshot. The observation and leads that cite them stay review-owned.
                    yield* input.store.putArtifact({
                      id,
                      reviewId: null,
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
                    if (!found || (found.reviewId !== null && found.reviewId !== input.job.id))
                      return null;
                    return found.content;
                  }),
              }),
              Layer.succeed(Advisory.AdvisoryCache, advisories),
              Layer.succeed(Diagnostics.DiagnosticContainers, containers),
              Layer.succeed(Diagnostics.DiagnosticPublication, { record: recordPublished }),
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
        const found = yield* input.store.getArtifact(
          yield* decodeArtifact(String(retained.payload.artifactId)),
        );
        const decoded =
          found &&
          found.reviewId === input.job.id &&
          found.snapshotId === input.job.snapshotId &&
          found.kind === "diagnostic-observation"
            ? yield* decodeObservation(found.content).pipe(Effect.option)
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
