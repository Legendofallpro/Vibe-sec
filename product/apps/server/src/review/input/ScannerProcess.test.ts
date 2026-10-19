import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as Sqlite from "@t3tools/shared/nodeSqliteClient";
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../persistence/Migrations.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Preparation from "./SecretPreparationStore.ts";

const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeReviewId = Schema.decodeUnknownSync(C.ReviewId);
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
// Independent fixture encoding: expected JSON bytes are sorted here, never by production helpers.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")))
      : item,
  );
const raw = "alpha 秘密\r\nomega";
const execution = Schema.decodeUnknownSync(Configuration.ReviewExecutionConfigurationV2)({
  id: "prepared-execution",
  runtime: null,
  preparation: { registry: "", commands: [] },
  scripts: false,
  schemaVersion: 2,
  secretPreparation: {
    mode: "trusted-static-host-v1",
    installationId: "synthetic-installation",
    rulesId: "synthetic-rules",
    modelInputPolicy: "closed-model-text-v1",
    trustAcknowledgement: {
      contractId: "trusted-host-secret-preparation-v1",
      contractDigest: "a".repeat(64),
    },
  },
});
const connection = Schema.decodeUnknownSync(Configuration.ResponsesConnectionConfiguration)({
  id: "connection",
  identity: "connection",
  label: "Fixture",
  kind: "openai-responses",
  endpoint: "https://example.invalid/responses",
});
const route = { connectionId: connection.id, model: "fixture-model", options: {}, fallback: null };
const profile = Schema.decodeUnknownSync(C.SavedReviewProfile)({
  id: "profile",
  version: 1,
  routes: { discovery: route, investigation: route, challenge: route, reporting: route },
  limits: {
    jobMs: 90000,
    taskMs: 60000,
    checkMs: 60000,
    preparationMs: 60000,
    modelRequests: 6,
    interventionsPerCandidate: 8,
  },
});
const job = Schema.decodeUnknownSync(C.ReviewJob)({
  id: "review",
  state: "queued",
  input: {
    repositoryId: "repo",
    mode: "automatic",
    input: { kind: "saved", baseRef: "base" },
    profileId: profile.id,
    profileVersion: 1,
    requirements: [{ id: "req", source: "owner", revision: "1", text: raw, digest: hash(raw) }],
    exclusions: [],
    limits: null,
    targetProfileId: null,
  },
  snapshotId: "snapshot",
  baseSnapshotId: "snapshot",
  profile,
  cancellationReason: null,
});
const task = Schema.decodeUnknownSync(C.RoleTask)({
  id: "task",
  reviewId: job.id,
  snapshotId: job.snapshotId,
  role: "discovery",
  route,
  remaining: profile.limits,
  contextArtifactIds: ["source"],
});
const database = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | Preparation.SecretPreparationStore
    | Configuration.ReviewConfigurationStore
    | Reviews.ReviewStore
    | SqlClient.SqlClient
  >,
  filename = ":memory:",
) =>
  Effect.gen(function* () {
    yield* Migrations.runMigrations();
    return yield* effect;
  }).pipe(
    Effect.provide(
      Preparation.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(Configuration.layer, Reviews.layer)),
        Layer.provideMerge(Sqlite.layer({ filename })),
      ),
    ),
  );
const seed = Effect.gen(function* () {
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const reviews = yield* Reviews.ReviewStore;
  yield* configuration.putConnection(connection);
  yield* configuration.putExecution(execution);
  yield* configuration.appendProfile({ profile, executionId: execution.id }, 0);
  yield* reviews.putSnapshot(
    decodeSnapshot({
      id: job.snapshotId,
      repositoryId: "repo",
      root: "/fixture",
      baseCommit: "base",
      headCommit: null,
      files: [{ path: "file.ts", digest: hash(raw), mode: 420, kind: "file" }],
      requirementsDigest: "requirements",
      configDigest: "configuration",
    }),
  );
  yield* reviews.putArtifact({
    id: decodeArtifactId("source"),
    reviewId: null,
    snapshotId: job.snapshotId,
    kind: "source",
    content: { path: "file.ts", text: raw },
    digest: hash(JSON.stringify({ path: "file.ts", text: raw })),
  });
  yield* reviews.accept(job, "principal", "key", "original-receipt-digest");
  const events = yield* reviews.events(job.id);
  const sql = yield* SqlClient.SqlClient;
  for (const event of events)
    yield* sql`UPDATE review_events SET body = ${JSON.stringify({ ...event, at: new Date(0).toISOString() })} WHERE review_id = ${job.id} AND sequence = ${event.sequence}`;
  yield* reviews.updateJob(job.id, { state: "running" });
  yield* reviews.appendNext(job.id, {
    type: "task.dispatch",
    handler: "dispatch",
    intentId: `task:${task.id}`,
    at: new Date(0).toISOString(),
    payload: { taskId: task.id, role: task.role, attemptId: "attempt", deadline: 60000 },
  });
  yield* reviews.putTask(task);
  yield* reviews.putAttempt({
    id: "attempt",
    taskId: task.id,
    state: "planned",
    requestDigest: hash(canonical(task)),
    remoteStop: "unknown",
  });
  return {
    preparation: yield* Preparation.SecretPreparationStore,
    reviews,
    configuration,
    sql: yield* SqlClient.SqlClient,
  };
});
import * as Containers from "../worker/ContainerController.ts";
import * as Process from "./ScannerProcess.ts";
import type { FrozenPreparationConfiguration } from "./PreparationConfiguration.ts";

const qualified: FrozenPreparationConfiguration = {
  kind: "closed-model-text-v1",
  selection: execution.secretPreparation,
  ...Preparation.preparationDigests(execution),
  availability: {
    state: "qualified-host",
    installation: {
      id: Schema.decodeUnknownSync(C.ReviewConfigurationId)("synthetic-installation"),
      executable: {
        path: "/synthetic/scanner",
        sha256: "b".repeat(64),
        device: "1",
        inode: "2",
        sizeBytes: 1,
      },
      actualVersion: "synthetic-1",
      platform: "synthetic",
      architecture: "synthetic",
      protocolId: "gitleaks-stdin-unredacted-v1",
      toolSourceRef: "synthetic-only",
      qualificationEvidenceId: Schema.decodeUnknownSync(C.ReviewConfigurationId)(
        "synthetic-qualification",
      ),
    },
    rules: {
      id: Schema.decodeUnknownSync(C.ReviewConfigurationId)("synthetic-rules"),
      rules: {
        path: "/synthetic/rules",
        sha256: hash(
          'title = "Review standalone secret rules"\n\n[[rules]]\nid = "fixture-rule"\nregex = "secret=(.+)"\nsecretGroup = 1\nkeywords = ["secret"]\n',
        ),
        device: "1",
        inode: "3",
        sizeBytes: 132,
      },
      emptyIgnore: {
        path: "/synthetic/ignore",
        sha256: hash(""),
        device: "1",
        inode: "4",
        sizeBytes: 0,
      },
      descriptors: [
        { id: "fixture-rule", contentRegex: "secret=(.+)", secretGroup: 1, keywords: ["secret"] },
      ],
      declaredClasses: ["synthetic-only"],
      omissions: ["physical-qualification-unverified"],
      qualificationEvidenceId: Schema.decodeUnknownSync(C.ReviewConfigurationId)(
        "synthetic-qualification",
      ),
    },
  },
};
const invocation: Process.ScannerInvocation = {
  reviewId: job.id,
  taskId: task.id,
  installation:
    qualified.availability.state === "qualified-host"
      ? qualified.availability.installation
      : (() => {
          throw new Error("fixture");
        })(),
  rules:
    qualified.availability.state === "qualified-host"
      ? qualified.availability.rules
      : (() => {
          throw new Error("fixture");
        })(),
  input: Buffer.from("safe"),
  deadline: 10000,
};
const processProgram = <A, E>(
  effect: Effect.Effect<A, E, Process.ScannerProcess | Containers.ExecutionCapacity>,
  io: Process.ScannerProcessIO["Service"],
) =>
  Effect.gen(function* () {
    const reviews = yield* Reviews.ReviewStore;
    return yield* effect.pipe(
      Effect.provide(
        Process.layer.pipe(
          Layer.provideMerge(Containers.capacityLayer),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Process.ScannerProcessIO, io),
              Layer.succeed(Reviews.ReviewStore, reviews),
            ),
          ),
        ),
      ),
    );
  });
const sink: Process.InputChildSink = { retainUntil: () => Effect.void };
const child = (
  stdout: Uint8Array,
  stderr: Uint8Array = new Uint8Array(),
  exitCode: number | null = 0,
): Process.ScannerChild => ({
  writeInput: () => Effect.void,
  closeInput: () => Effect.void,
  stdout: Stream.make(stdout),
  stderr: Stream.make(stderr),
  closed: Effect.succeed({ exitCode }),
  terminate: () => Effect.void,
  kill: () => Effect.void,
});
it.effect("pipe_bounds_capture_exact_observed_counts", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      for (const [stdout, stderr] of [
        [262144, 0],
        [262145, 0],
        [0, 65536],
        [0, 65537],
      ] as const) {
        yield* processProgram(
          Effect.gen(function* () {
            const result = yield* (yield* Process.ScannerProcess).run(
              invocation,
              new AbortController().signal,
              sink,
            );
            expect(result.stdoutBytes).toBe(stdout);
            expect(result.stderrBytes).toBe(stderr);
            const overflow = stdout > 262144 || stderr > 65536;
            expect(result.truncated).toBe(overflow);
            expect(result.reason).toBe(overflow ? "output-limit" : null);
            expect(result.report?.length ?? 0).toBe(overflow ? 0 : stdout);
          }),
          { acquire: () => Effect.succeed(child(new Uint8Array(stdout), new Uint8Array(stderr))) },
        );
      }
    }),
  ),
);
it.effect("limits_and_owned_termination_do_not_leak_raw_output", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      const started = yield* Deferred.make<void>(),
        terminated = yield* Deferred.make<void>(),
        killed = yield* Deferred.make<void>(),
        allowClose = yield* Deferred.make<void>(),
        acknowledged = yield* Deferred.make<void>();
      const control = new AbortController();
      const retained: Effect.Effect<void>[] = [];
      yield* processProgram(
        Effect.gen(function* () {
          const process = yield* Process.ScannerProcess;
          const running = yield* Effect.forkChild(
            process.run(invocation, control.signal, {
              retainUntil: (_task, stopped) =>
                Effect.sync(() => {
                  retained.push(stopped);
                }),
            }),
          );
          yield* Deferred.await(started);
          yield* Effect.forkChild(
            retained[0]!.pipe(Effect.andThen(Deferred.succeed(acknowledged, undefined))),
          );
          control.abort();
          yield* Deferred.await(terminated);
          expect(yield* Deferred.isDone(acknowledged)).toBe(false);
          yield* TestClock.adjust(1000);
          yield* Deferred.await(killed);
          expect(yield* Deferred.isDone(acknowledged)).toBe(false);
          yield* Deferred.succeed(allowClose, undefined);
          const result = yield* Fiber.join(running);
          expect(result).toMatchObject({
            report: null,
            termination: "killed",
            reason: "cancelled",
          });
          expect(JSON.stringify(result)).not.toContain("raw-private-canary");
          yield* Deferred.await(acknowledged);
        }),
        {
          acquire: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.as({
                ...child(Buffer.from("raw-private-canary")),
                closed: Deferred.await(allowClose).pipe(Effect.as({ exitCode: null })),
                terminate: () => Deferred.succeed(terminated, undefined).pipe(Effect.asVoid),
                kill: () => Deferred.succeed(killed, undefined).pipe(Effect.asVoid),
              }),
            ),
        },
      );
    }),
  ),
);
it.effect("two_second_deadline_is_captured_before_capacity_queue", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      let acquired = 0;
      const held = yield* Deferred.make<void>(),
        release = yield* Deferred.make<void>(),
        registered = yield* Deferred.make<void>();
      yield* processProgram(
        Effect.gen(function* () {
          const capacity = yield* Containers.ExecutionCapacity,
            process = yield* Process.ScannerProcess;
          const owner = yield* Effect.forkChild(
            capacity.withJob(
              job.id,
              Deferred.succeed(held, undefined).pipe(Effect.andThen(Deferred.await(release))),
            ),
          );
          yield* Deferred.await(held);
          const running = yield* Effect.forkChild(
            process.run(invocation, new AbortController().signal, {
              retainUntil: () => Deferred.succeed(registered, undefined).pipe(Effect.asVoid),
            }),
          );
          yield* Deferred.await(registered);
          yield* TestClock.adjust(2001);
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(owner);
          expect((yield* Fiber.join(running)).reason).toBe("time-limit");
          expect(acquired).toBe(0);
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              acquired++;
              return child(Buffer.from("[]"));
            }),
        },
      );
    }),
  ),
);
it.effect("foreign_review_task_is_refused_before_allocation", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      let acquired = 0;
      yield* processProgram(
        Effect.gen(function* () {
          const process = yield* Process.ScannerProcess;
          const result = yield* Effect.result(
            process.run(
              { ...invocation, reviewId: decodeReviewId("foreign") },
              new AbortController().signal,
              sink,
            ),
          );
          expect(result._tag).toBe("Failure");
          expect(acquired).toBe(0);
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              acquired++;
              return child(Buffer.from("[]"));
            }),
        },
      );
    }),
  ),
);
it.effect("with_job_releases_before_worker_reacquires", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      yield* processProgram(
        Effect.gen(function* () {
          const process = yield* Process.ScannerProcess,
            capacity = yield* Containers.ExecutionCapacity;
          yield* process.run(invocation, new AbortController().signal, sink);
          expect(yield* capacity.withJob(job.id, Effect.succeed("worker-reentered"))).toBe(
            "worker-reentered",
          );
        }),
        { acquire: () => Effect.succeed(child(Buffer.from("[]"))) },
      );
    }),
  ),
);
it.effect("acquisition_failure_retains_capacity_and_milestone_until_owned_cleanup_closes", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      const cleanupStarted = yield* Deferred.make<void>(),
        allowClose = yield* Deferred.make<void>(),
        workerEntered = yield* Deferred.make<void>(),
        registered = yield* Deferred.make<void>();
      const retained: Effect.Effect<void>[] = [];
      yield* processProgram(
        Effect.gen(function* () {
          const process = yield* Process.ScannerProcess,
            capacity = yield* Containers.ExecutionCapacity;
          const running = yield* Effect.forkChild(
            Effect.result(
              process.run(invocation, new AbortController().signal, {
                retainUntil: (_task, stopped) =>
                  Effect.sync(() => {
                    retained.push(stopped);
                  }),
              }),
            ),
          );
          yield* Deferred.await(cleanupStarted);
          const worker = yield* Effect.forkChild(
            Deferred.succeed(registered, undefined).pipe(
              Effect.andThen(capacity.withJob(job.id, Deferred.succeed(workerEntered, undefined))),
            ),
          );
          yield* Deferred.await(registered);
          expect(yield* Deferred.isDone(workerEntered)).toBe(false);
          yield* Deferred.succeed(allowClose, undefined);
          const result = yield* Fiber.join(running);
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure")
            expect(JSON.stringify(result)).not.toContain("private-acquisition-canary");
          yield* Effect.all(retained);
          yield* Fiber.join(worker);
          expect(yield* Deferred.isDone(workerEntered)).toBe(true);
        }),
        {
          acquire: () =>
            Effect.acquireRelease(Effect.succeed(undefined), () =>
              Deferred.succeed(cleanupStarted, undefined).pipe(
                Effect.andThen(Deferred.await(allowClose)),
              ),
            ).pipe(
              Effect.andThen(
                Effect.fail(
                  new C.ReviewError({
                    code: "PRIVATE",
                    message: "private-acquisition-canary",
                    field: null,
                    retry: "none",
                  }),
                ),
              ),
            ),
        },
      );
    }),
  ),
);
it.effect("acquisition_time_cannot_reset_the_captured_cutoff", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      let writes = 0;
      const acquiring = yield* Deferred.make<void>(),
        allowAcquire = yield* Deferred.make<void>();
      yield* processProgram(
        Effect.gen(function* () {
          const process = yield* Process.ScannerProcess;
          const running = yield* Effect.forkChild(
            process.run(invocation, new AbortController().signal, sink),
          );
          yield* Deferred.await(acquiring);
          yield* TestClock.adjust(2001);
          yield* Deferred.succeed(allowAcquire, undefined);
          const result = yield* Fiber.join(running);
          expect(result.reason).toBe("time-limit");
          expect(writes).toBe(0);
        }),
        {
          acquire: () =>
            Deferred.succeed(acquiring, undefined).pipe(
              Effect.andThen(Deferred.await(allowAcquire)),
              Effect.as({
                ...child(Buffer.from("[]")),
                writeInput: () =>
                  Effect.sync(() => {
                    writes++;
                  }),
              }),
            ),
        },
      );
    }),
  ),
);
