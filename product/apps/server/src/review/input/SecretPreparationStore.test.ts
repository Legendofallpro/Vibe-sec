import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as C from "@t3tools/contracts";
import * as Sqlite from "@t3tools/shared/nodeSqliteClient";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../persistence/Migrations.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Preparation from "./SecretPreparationStore.ts";

const decodeConfigurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const decodeTaskId = Schema.decodeUnknownSync(C.TaskId);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeObservationId = Schema.decodeUnknownSync(C.ObservationId);
const decodeReviewId = Schema.decodeUnknownSync(C.ReviewId);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeOrigin = Schema.decodeUnknownSync(C.PreparationOriginV1);
const decodeBody = Schema.decodeUnknownSync(C.ProviderBodyViewV1);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
// Independent fixture encoding: expected JSON bytes are sorted here, never by production helpers.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")))
      : item,
  );
const raw = "alpha 秘密\r\nomega";
const filtered = "alpha ******\r\nomega";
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
const observation = Schema.decodeUnknownSync(C.SecretPreparationObservationV1)({
  schemaVersion: 1,
  id: "observation",
  reviewId: job.id,
  taskId: task.id,
  materialId: `preparation-material-${hash(canonical({ reviewId: job.id, origin: { kind: "requirement", requirementIndex: 0, field: "text" }, rawDigest: hash(raw) }))}`,
  origin: { kind: "requirement", requirementIndex: 0, field: "text" },
  rawDigest: hash(raw),
  originalBytes: Buffer.byteLength(raw),
  scannerInputDigest: hash(raw),
  viewArtifactId: "secret-preparation-view-observation",
  viewDigest: hash(filtered),
  state: "prepared",
  selection: execution.secretPreparation,
  configurationDigest: hash(canonical(execution)),
  policyDigest: hash(canonical(execution.secretPreparation)),
  provenance: {
    installationId: "synthetic-installation",
    protocolId: "synthetic-stdin-v1",
    toolSourceRef: "synthetic-fixture",
    toolVersion: "fixture-1",
    executableDigest: "b".repeat(64),
    rulesId: "synthetic-rules",
    rulesDigest: "c".repeat(64),
    imageDigest: null,
    containment: "trusted-host-unconfined",
    network: "not-requested-not-enforced",
    qualificationEvidenceId: null,
  },
  process: { exitCode: 0, termination: "closed", stdoutBytes: 1, stderrBytes: 0, truncated: false },
  spans: [{ startByte: 6, endByte: 12, reason: "scanner-match", ruleId: "fixture-rule" }],
  mapping: "all_exact_match_occurrences",
  reasons: [],
  limitations: [
    "trusted-host-unconfined",
    "network-not-enforced",
    "detection-may-miss-secrets",
    "stdin-fragment-context",
    "physical-qualification-unverified",
  ],
});
const view = Schema.decodeUnknownSync(C.SecretPreparationViewV1)({
  schemaVersion: 1,
  reviewId: job.id,
  observationId: observation.id,
  origin: observation.origin,
  rawDigest: observation.rawDigest,
  scannerInputDigest: observation.scannerInputDigest,
  viewDigest: observation.viewDigest,
  text: filtered,
  state: "prepared",
  reasons: [],
  limitations: observation.limitations,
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
it.effect("retained_preparation_failures_name_the_failed_check", () =>
  database(
    Effect.gen(function* () {
      const { preparation } = yield* seed;
      const failure = yield* Effect.flip(
        preparation.get(job.id, decodeObservationId("missing-observation")),
      );
      expect(failure).toMatchObject({
        code: "PREPARATION_INVALID",
        message: "Retained input preparation is unavailable (artifact-read-mismatch).",
        field: null,
        retry: "none",
      });
    }),
  ),
);
const originalRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    jobs: yield* sql`SELECT body FROM review_jobs ORDER BY id`,
    snapshots: yield* sql`SELECT body FROM review_snapshots ORDER BY id`,
    tasks: yield* sql`SELECT body FROM review_tasks ORDER BY id`,
    attempts: yield* sql`SELECT body FROM review_attempts ORDER BY id`,
    receipts: yield* sql`SELECT * FROM review_receipts ORDER BY review_id`,
    sources: yield* sql`SELECT body FROM review_artifacts WHERE id = 'source'`,
  };
});
it.effect("preparation_commit_is_atomic_and_reopens", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.promise(() =>
      NodeFSP.mkdtemp("/private/tmp/secret-preparation-task-1-"),
    );
    const filename = `${directory}/records.sqlite`;
    yield* database(
      Effect.gen(function* () {
        const { preparation, reviews, sql } = yield* seed;
        const originals = yield* originalRows;
        yield* sql`CREATE TRIGGER fail_preparation_event BEFORE INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'secret-preparation.observed' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`;
        expect((yield* Effect.flip(preparation.commit(observation, view))).code).toBe(
          "PREPARATION_STORAGE",
        );
        expect(
          yield* reviews.getArtifact(
            decodeArtifactId("secret-preparation-observation-observation"),
          ),
        ).toBeNull();
        expect(yield* reviews.getArtifact(observation.viewArtifactId!)).toBeNull();
        yield* sql`DROP TRIGGER fail_preparation_event`;
        yield* preparation.commit(observation, view);
        yield* preparation.commit(observation, view);
        const events = (yield* reviews.events(job.id)).filter(
          (event) => event.type === "secret-preparation.observed",
        );
        expect(events).toHaveLength(1);
        expect(events[0]?.payload).toEqual({
          observationId: observation.id,
          observationArtifactId: "secret-preparation-observation-observation",
          viewArtifactId: observation.viewArtifactId,
          handler: "information",
          intentId: "secret-preparation:observation",
        });
        expect(
          (yield* sql<{
            total: number;
          }>`SELECT COUNT(*) AS total FROM review_artifacts WHERE review_id = ${job.id}`)[0]?.total,
        ).toBe(2);
        const storedView = yield* reviews.getArtifact(observation.viewArtifactId!);
        const storedObservation = yield* reviews.getArtifact(
          decodeArtifactId("secret-preparation-observation-observation"),
        );
        expect(view.viewDigest).toBe(hash("alpha ******\r\nomega"));
        expect(storedView?.digest).toBe(hash(canonical(view)));
        expect(storedObservation?.digest).toBe(hash(canonical(observation)));
        expect(storedView?.digest).not.toBe(view.viewDigest);
        expect(yield* originalRows).toEqual(originals);
      }),
      filename,
    );
    yield* database(
      Effect.gen(function* () {
        const preparation = yield* Preparation.SecretPreparationStore;
        expect(yield* preparation.get(job.id, observation.id)).toEqual({ observation, view });
        expect(yield* preparation.list(job.id)).toEqual([observation]);
        expect(yield* preparation.summary(job.id)).toMatchObject({
          state: "prepared",
          preparedUnits: 1,
          withheldUnits: 0,
          observationIds: [observation.id],
          policyDigest: observation.policyDigest,
        });
      }),
      filename,
    );
  }),
);
it.effect("conflicting_revision_and_cross_review_are_rejected", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* seed;
      yield* preparation.commit(observation, view);
      expect(
        (yield* Effect.flip(
          preparation.commit(
            { ...observation, process: { ...observation.process, stdoutBytes: 2 } },
            view,
          ),
        )).code,
      ).toBe("PREPARATION_CONFLICT");
      const revision = {
        ...observation,
        id: decodeObservationId("revision"),
        viewArtifactId: decodeArtifactId("secret-preparation-view-revision"),
      };
      yield* preparation.commit(revision, { ...view, observationId: revision.id });
      expect((yield* preparation.list(job.id)).map((entry) => entry.id)).toEqual([
        observation.id,
        revision.id,
      ]);
      expect((yield* preparation.summary(job.id)).observationIds).toEqual([revision.id]);
      expect(yield* preparation.get(job.id, observation.id)).toEqual({ observation, view });
      const other = { ...job, id: decodeReviewId("other") };
      yield* reviews.accept(other, "principal", "other-key", "other-digest");
      expect((yield* Effect.flip(preparation.get(other.id, observation.id))).code).toBe(
        "PREPARATION_INVALID",
      );
      expect(
        (yield* Effect.flip(
          preparation.commit(
            { ...observation, reviewId: other.id },
            { ...view, reviewId: other.id },
          ),
        )).code,
      ).toBe("PREPARATION_INVALID");
    }),
  ),
);
it.effect("raw_fields_and_invalid_spans_fail_closed", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* seed;
      const original = yield* originalRows;
      for (const invalid of [
        { ...observation, raw: raw },
        { ...observation, spans: [{ ...observation.spans[0]!, startByte: -1 }] },
        { ...observation, spans: [{ ...observation.spans[0]!, startByte: 7 }] },
        { ...observation, spans: [{ ...observation.spans[0]!, endByte: 999 }] },
        { ...observation, spans: [observation.spans[0]!, observation.spans[0]!] },
        { ...observation, materialId: "arbitrary-material" },
        { ...observation, configurationDigest: "d".repeat(64) },
        { ...observation, provenance: { ...observation.provenance, rulesId: "other-rules" } },
      ])
        expect(
          (yield* Effect.flip(
            preparation.commit(invalid as C.SecretPreparationObservationV1, view),
          )).code,
        ).toBe("PREPARATION_INVALID");
      expect(
        (yield* Effect.flip(preparation.commit(observation, { ...view, text: raw }))).code,
      ).toBe("PREPARATION_INVALID");
      expect(yield* preparation.list(job.id)).toEqual([]);
      expect(yield* originalRows).toEqual(original);
      expect(
        (yield* reviews.events(job.id)).filter((event) =>
          event.type.startsWith("secret-preparation"),
        ),
      ).toEqual([]);
    }),
  ),
);
it.effect("legacy_summary_is_a_separate_projection", () =>
  database(
    Effect.gen(function* () {
      const { preparation, configuration, reviews } = yield* seed;
      const legacy = {
        id: "legacy-execution",
        runtime: execution.runtime,
        preparation: execution.preparation,
        scripts: execution.scripts,
      };
      yield* configuration.putExecution(legacy);
      const nextProfile = { ...profile, version: 2 };
      yield* configuration.appendProfile({ profile: nextProfile, executionId: legacy.id }, 1);
      const legacyJob = {
        ...job,
        id: decodeReviewId("legacy"),
        input: { ...job.input, profileVersion: 2 },
        profile: nextProfile,
      };
      yield* reviews.accept(legacyJob, "principal", "legacy-key", "legacy-digest");
      expect(yield* preparation.summary(legacyJob.id)).toEqual({
        schemaVersion: 1,
        reviewId: legacyJob.id,
        state: "legacy-unprepared",
        mode: null,
        executionId: null,
        policyDigest: null,
        observationIds: [],
        preparedUnits: 0,
        withheldUnits: 0,
        limitations: ["legacy-unprepared"],
      });
      expect(yield* preparation.summary(job.id)).toMatchObject({
        state: "blocked",
        preparedUnits: 0,
        withheldUnits: 0,
        observationIds: [],
      });
    }),
  ),
);

it.effect("preparation_body_identity_requires_current_admission_and_is_atomic", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews, sql } = yield* seed;
      yield* preparation.commit(observation, view);
      const record = decodeBody({
        schemaVersion: 1,
        id: "finalized-body",
        reviewId: job.id,
        taskId: task.id,
        selection: "responses",
        selectedConnectionId: connection.id,
        executionId: execution.id,
        configurationDigest: observation.configurationDigest,
        policyDigest: observation.policyDigest,
        bodyDigest: hash("exact synthetic serialized body"),
        serializedBytes: Buffer.byteLength("exact synthetic serialized body"),
        observationIds: [observation.id],
      });
      expect((yield* Effect.flip(preparation.recordProviderBody(record))).code).toBe(
        "PREPARATION_INVALID",
      );
      yield* reviews.updateJob(job.id, { state: "running" });
      yield* reviews.appendNext(job.id, {
        type: "execution.selected",
        handler: "information",
        intentId: "execution-selection",
        at: new Date().toISOString(),
        payload: { identity: execution.id },
      });
      yield* reviews.appendNext(job.id, {
        type: "review.start",
        handler: "dispatch",
        intentId: "review-pipeline",
        at: new Date().toISOString(),
        payload: { operation: "review.pipeline", executionIdentity: execution.id },
      });
      yield* reviews.appendNext(job.id, {
        type: "task.dispatch",
        handler: "dispatch",
        intentId: `task:${task.id}`,
        at: new Date().toISOString(),
        payload: {
          taskId: task.id,
          role: task.role,
          purpose: "initial",
          findingIds: [],
          attemptId: "attempt",
        },
      });
      for (const invalid of [
        { ...record, policyDigest: "d".repeat(64) },
        { ...record, selectedConnectionId: decodeConnectionId("other") },
        { ...record, selection: "messages" as const },
        { ...record, observationIds: [observation.id, observation.id] },
        { ...record, observationIds: [decodeObservationId("absent")] },
      ])
        expect((yield* Effect.flip(preparation.recordProviderBody(invalid))).code).toBe(
          "PREPARATION_INVALID",
        );
      yield* sql`CREATE TRIGGER fail_body_event BEFORE INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'secret-preparation.body-finalized' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`;
      expect((yield* Effect.flip(preparation.recordProviderBody(record))).code).toBe(
        "PREPARATION_STORAGE",
      );
      expect(yield* reviews.getArtifact(record.id)).toBeNull();
      yield* sql`DROP TRIGGER fail_body_event`;
      yield* preparation.recordProviderBody(record);
      yield* preparation.recordProviderBody(record);
      expect((yield* reviews.getArtifact(record.id))?.digest).toBe(hash(canonical(record)));
      expect(
        (yield* reviews.events(job.id)).filter(
          (event) => event.type === "secret-preparation.body-finalized",
        ),
      ).toHaveLength(1);
      expect(
        (yield* reviews.events(job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(0);
      expect(
        (yield* Effect.flip(
          preparation.recordProviderBody({ ...record, bodyDigest: "d".repeat(64) }),
        )).code,
      ).toBe("PREPARATION_CONFLICT");
      const withheldOriginal = withOrigin(
        "withheld-id",
        { kind: "requirement", requirementIndex: 0, field: "id" },
        "req",
      );
      const withheld = {
        ...withheldOriginal.observation,
        state: "withheld" as const,
        viewArtifactId: null,
        viewDigest: null,
        scannerInputDigest: null,
        reasons: ["scanner-unavailable" as const],
        mapping: "none" as const,
        process: {
          exitCode: null,
          termination: "not-started" as const,
          stdoutBytes: 0,
          stderrBytes: 0,
          truncated: false,
        },
        provenance: {
          installationId: null,
          protocolId: null,
          toolSourceRef: null,
          toolVersion: null,
          executableDigest: null,
          rulesId: execution.secretPreparation.rulesId,
          rulesDigest: null,
          imageDigest: null,
          containment: "unavailable" as const,
          network: "unavailable" as const,
          qualificationEvidenceId: null,
        },
      };
      yield* preparation.commit(withheld, null);
      yield* preparation.recordProviderBody({
        ...record,
        id: decodeArtifactId("mixed-body"),
        observationIds: [observation.id, withheld.id],
      });
      yield* preparation.recordProviderBody({
        ...record,
        id: decodeArtifactId("withheld-body"),
        observationIds: [withheld.id],
      });
      const revision = {
        ...observation,
        id: decodeObservationId("latest-prepared"),
        viewArtifactId: decodeArtifactId("secret-preparation-view-latest-prepared"),
      };
      yield* preparation.commit(revision, { ...view, observationId: revision.id });
      expect(
        (yield* Effect.flip(
          preparation.recordProviderBody({ ...record, id: decodeArtifactId("stale-body") }),
        )).code,
      ).toBe("PREPARATION_INVALID");
      const otherJob = { ...job, id: decodeReviewId("foreign-review") };
      yield* reviews.accept(otherJob, "principal", "foreign-key", "foreign-digest");
      const foreign = {
        ...observation,
        id: decodeObservationId("foreign-observation"),
        reviewId: otherJob.id,
        taskId: null,
        viewArtifactId: decodeArtifactId("secret-preparation-view-foreign-observation"),
        materialId: `preparation-material-${hash(canonical({ reviewId: otherJob.id, origin: observation.origin, rawDigest: observation.rawDigest }))}`,
      };
      yield* preparation.commit(foreign, {
        ...view,
        reviewId: otherJob.id,
        observationId: foreign.id,
      });
      expect(
        (yield* Effect.flip(
          preparation.recordProviderBody({
            ...record,
            id: decodeArtifactId("foreign-body"),
            observationIds: [foreign.id],
          }),
        )).code,
      ).toBe("PREPARATION_INVALID");
      yield* reviews.updateJob(job.id, { state: "cancelled", cancellationReason: "fixture-stop" });
      expect(
        (yield* Effect.flip(
          preparation.recordProviderBody({ ...record, id: decodeArtifactId("late-body") }),
        )).code,
      ).toBe("PREPARATION_INVALID");
      expect((yield* Effect.flip(preparation.recordProviderBody(record))).code).toBe(
        "PREPARATION_INVALID",
      );
      expect((yield* reviews.getArtifact(record.id))?.content).toEqual(record);
    }),
  ),
);

const withOrigin = (
  id: string,
  origin: C.PreparationOriginV1,
  text: string,
  spans: ReadonlyArray<C.SecretSpan> = [],
) => {
  const rawDigest = hash(text);
  const next = {
    ...observation,
    id: decodeObservationId(id),
    origin,
    materialId: `preparation-material-${hash(canonical({ reviewId: job.id, origin, rawDigest }))}`,
    rawDigest,
    originalBytes: Buffer.byteLength(text),
    scannerInputDigest: rawDigest,
    spans,
    viewArtifactId: decodeArtifactId(`secret-preparation-view-${id}`),
    viewDigest: rawDigest,
  };
  return {
    observation: next,
    view: {
      ...view,
      observationId: next.id,
      origin,
      rawDigest,
      scannerInputDigest: rawDigest,
      viewDigest: rawDigest,
      text,
    },
  };
};
it.effect("preparation_origins_bind_original_grants_and_guard_first_bytes", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* seed;
      const sourceOrigin = decodeOrigin({
        kind: "source",
        snapshotId: job.snapshotId,
        artifactId: "source",
        fileDigest: hash(raw),
        field: "text",
      });
      const source = withOrigin("source-observation", sourceOrigin, raw);
      yield* preparation.commit(source.observation, source.view);
      const manifest = withOrigin(
        "manifest-observation",
        decodeOrigin({
          kind: "source",
          snapshotId: job.snapshotId,
          artifactId: null,
          fileDigest: hash(raw),
          field: "path",
        }),
        "file.ts",
      );
      yield* preparation.commit(manifest.observation, manifest.view);
      expect(JSON.stringify(yield* preparation.get(job.id, source.observation.id))).not.toContain(
        "file.ts",
      );
      const known = {
        ...observation,
        id: decodeObservationId("guard-first"),
        viewArtifactId: decodeArtifactId("secret-preparation-view-guard-first"),
        scannerInputDigest: hash("***** 秘密\r\nomega"),
        spans: [
          { startByte: 0, endByte: 5, reason: "known-credential" as const, ruleId: null },
          ...observation.spans,
        ],
        viewDigest: hash("***** ******\r\nomega"),
      };
      yield* preparation.commit(known, {
        ...view,
        observationId: known.id,
        scannerInputDigest: known.scannerInputDigest,
        viewDigest: known.viewDigest,
        text: "***** ******\r\nomega",
      });
      expect(
        (yield* Effect.flip(
          preparation.commit(
            { ...known, scannerInputDigest: observation.rawDigest },
            {
              ...view,
              observationId: known.id,
              scannerInputDigest: observation.rawDigest,
              viewDigest: known.viewDigest,
              text: "***** ******\r\nomega",
            },
          ),
        )).code,
      ).toBe("PREPARATION_INVALID");
      for (const origin of [
        { ...sourceOrigin, fileDigest: "d".repeat(64) },
        {
          kind: "source",
          snapshotId: job.snapshotId,
          artifactId: null,
          fileDigest: hash(raw),
          field: "text",
        },
        { kind: "requirement", requirementIndex: 1, field: "text" },
        { kind: "task-text", taskId: task.id, field: "instructions" },
        { kind: "artifact", artifactId: "source", field: "data" },
        { kind: "artifact", artifactId: "source", field: "__proto__.text" },
      ]) {
        const invalid = withOrigin("invalid-origin", decodeOrigin(origin), raw);
        expect(
          (yield* Effect.flip(preparation.commit(invalid.observation, invalid.view))).code,
        ).toBe("PREPARATION_INVALID");
      }
      const ungranted = decodeArtifactId("ungranted");
      yield* reviews.putArtifact({
        id: ungranted,
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "check-source",
        content: { path: "test.test.ts", text: raw },
        digest: hash(JSON.stringify({ path: "test.test.ts", text: raw })),
      });
      const denied = withOrigin(
        "ungranted-observation",
        { kind: "artifact", artifactId: ungranted, field: "text" },
        raw,
      );
      expect((yield* Effect.flip(preparation.commit(denied.observation, denied.view))).code).toBe(
        "PREPARATION_INVALID",
      );
    }),
  ),
);
it.effect("preparation_withheld_units_never_become_prepared_requirement_evidence", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* seed;
      const withheld = {
        ...observation,
        viewArtifactId: null,
        viewDigest: null,
        scannerInputDigest: null,
        state: "withheld" as const,
        spans: [],
        mapping: "none" as const,
        reasons: ["scanner-unavailable" as const],
        process: {
          exitCode: null,
          termination: "not-started" as const,
          stdoutBytes: 0,
          stderrBytes: 0,
          truncated: false,
        },
        provenance: {
          installationId: null,
          protocolId: null,
          toolSourceRef: null,
          toolVersion: null,
          executableDigest: null,
          rulesId: execution.secretPreparation.rulesId,
          rulesDigest: null,
          imageDigest: null,
          containment: "unavailable" as const,
          network: "unavailable" as const,
          qualificationEvidenceId: null,
        },
      };
      yield* preparation.commit(withheld, null);
      expect(yield* preparation.get(job.id, withheld.id)).toEqual({
        observation: withheld,
        view: null,
      });
      expect(yield* preparation.summary(job.id)).toMatchObject({
        state: "blocked",
        preparedUnits: 0,
        withheldUnits: 1,
      });
      const unknown = decodeArtifactId("unsupported-artifact");
      const content = { arbitrary: { field: raw } };
      yield* reviews.putArtifact({
        id: unknown,
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "unsupported-kind",
        content,
        digest: hash(canonical(content)),
      });
      const origin = { kind: "artifact" as const, artifactId: unknown, field: "content" };
      const rawDigest = hash(canonical(content));
      const unsupported = {
        ...withheld,
        id: decodeObservationId("unsupported"),
        taskId: null,
        origin,
        rawDigest,
        originalBytes: Buffer.byteLength(canonical(content)),
        materialId: `preparation-material-${hash(canonical({ reviewId: job.id, origin, rawDigest }))}`,
        reasons: ["unsupported-artifact" as const],
        limitations: ["unsupported-material-withheld" as const],
      };
      yield* preparation.commit(unsupported, null);
      const invalid = {
        ...unsupported,
        id: decodeObservationId("unsupported-prepared"),
        state: "prepared" as const,
      };
      expect((yield* Effect.flip(preparation.commit(invalid, null))).code).toBe(
        "PREPARATION_INVALID",
      );
      const sibling = withOrigin(
        "sibling",
        { kind: "requirement", requirementIndex: 0, field: "id" },
        "req",
      );
      yield* preparation.commit(sibling.observation, sibling.view);
      expect(yield* preparation.summary(job.id)).toMatchObject({
        state: "partial",
        preparedUnits: 1,
        withheldUnits: 2,
      });
    }),
  ),
);

it.effect("preparation_output_limit_preserves_truthful_overflow_history", () =>
  database(
    Effect.gen(function* () {
      const { preparation } = yield* seed;
      const overflow = {
        ...observation,
        state: "withheld" as const,
        viewArtifactId: null,
        viewDigest: null,
        spans: [],
        reasons: ["output-limit" as const],
        mapping: "none" as const,
        process: {
          ...observation.process,
          stdoutBytes: 262145,
          stderrBytes: 65537,
          truncated: true,
          termination: "terminated" as const,
          exitCode: null,
        },
      };
      expect(
        (yield* Effect.flip(
          preparation.commit(
            { ...overflow, process: { ...overflow.process, truncated: false } },
            null,
          ),
        )).code,
      ).toBe("PREPARATION_INVALID");
      expect(
        (yield* Effect.flip(preparation.commit({ ...overflow, reasons: ["time-limit"] }, null)))
          .code,
      ).toBe("PREPARATION_INVALID");
      expect(
        (yield* Effect.flip(
          preparation.commit(
            { ...observation, process: { ...observation.process, stdoutBytes: 262145 } },
            view,
          ),
        )).code,
      ).toBe("PREPARATION_INVALID");
      yield* preparation.commit(overflow, null);
      expect((yield* preparation.get(job.id, observation.id)).observation.process).toEqual(
        overflow.process,
      );
      expect(yield* preparation.summary(job.id)).toMatchObject({
        state: "blocked",
        preparedUnits: 0,
        withheldUnits: 1,
      });
    }),
  ),
);

it.effect("preparation_new_source_requires_its_exact_task_grant", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* seed;
      const id = decodeArtifactId("new-read-source");
      yield* reviews.putArtifact({
        id,
        reviewId: null,
        snapshotId: job.snapshotId,
        kind: "source",
        content: { path: "file.ts", text: raw },
        digest: hash(JSON.stringify({ path: "file.ts", text: raw })),
      });
      const input = withOrigin(
        "read-source-observation",
        {
          kind: "source",
          snapshotId: job.snapshotId,
          artifactId: id,
          fileDigest: hash(raw),
          field: "text",
        },
        raw,
      );
      expect((yield* Effect.flip(preparation.commit(input.observation, input.view))).code).toBe(
        "PREPARATION_INVALID",
      );
      yield* reviews.appendNext(job.id, {
        type: "task.source-granted",
        handler: "information",
        intentId: "source:foreign:new-read-source",
        at: new Date().toISOString(),
        payload: { taskId: "foreign-task", artifactId: id },
      });
      expect((yield* Effect.flip(preparation.commit(input.observation, input.view))).code).toBe(
        "PREPARATION_INVALID",
      );
      yield* reviews.appendNext(job.id, {
        type: "task.source-granted",
        handler: "information",
        intentId: `source:${task.id}:${id}`,
        at: new Date().toISOString(),
        payload: { taskId: task.id, artifactId: id },
      });
      yield* preparation.commit(input.observation, input.view);
      expect(yield* preparation.get(job.id, input.observation.id)).toEqual(input);
      const leaf = withOrigin(
        "artifact-leaf",
        { kind: "artifact", artifactId: id, field: "text" },
        raw,
      );
      yield* preparation.commit(leaf.observation, leaf.view);
    }),
  ),
);
it.effect("preparation_history_limit_fails_without_truncating_ids", () =>
  database(
    Effect.gen(function* () {
      const { preparation, sql } = yield* seed;
      yield* sql`WITH RECURSIVE indexes(n) AS (SELECT 2 UNION ALL SELECT n + 1 FROM indexes WHERE n < 4098) INSERT INTO review_events (review_id, sequence, body) SELECT ${job.id}, n, json_object('reviewId', ${job.id}, 'sequence', n, 'type', 'secret-preparation.observed', 'payload', json_object('observationId', 'fixture-' || n), 'at', '2026-10-19T00:00:00.000Z') FROM indexes`;
      expect((yield* Effect.flip(preparation.list(job.id))).code).toBe("PREPARATION_INVALID");
      expect((yield* Effect.flip(preparation.summary(job.id))).code).toBe("PREPARATION_INVALID");
    }),
  ),
);

it.effect.each(["missing-selection", "mismatched-selection", "missing-start", "mismatched-start"])(
  "preparation_body_refuses_%s_frozen_execution_events",
  (kind) =>
    database(
      Effect.gen(function* () {
        const { preparation, reviews } = yield* seed;
        yield* preparation.commit(observation, view);
        yield* reviews.updateJob(job.id, { state: "running" });
        if (kind !== "missing-selection")
          yield* reviews.appendNext(job.id, {
            type: "execution.selected",
            handler: "information",
            intentId: "execution-selection",
            at: new Date().toISOString(),
            payload: {
              identity: kind === "mismatched-selection" ? "another-execution" : execution.id,
            },
          });
        if (kind !== "missing-start")
          yield* reviews.appendNext(job.id, {
            type: "review.start",
            handler: "dispatch",
            intentId: "review-pipeline",
            at: new Date().toISOString(),
            payload: {
              operation: "review.pipeline",
              executionIdentity: kind === "mismatched-start" ? "another-execution" : execution.id,
            },
          });
        yield* reviews.appendNext(job.id, {
          type: "task.dispatch",
          handler: "dispatch",
          intentId: `task:${task.id}`,
          at: new Date().toISOString(),
          payload: {
            taskId: task.id,
            role: task.role,
            purpose: "initial",
            findingIds: [],
            attemptId: "attempt",
          },
        });
        const record = decodeBody({
          schemaVersion: 1,
          id: "invalid-body",
          reviewId: job.id,
          taskId: task.id,
          selection: "responses",
          selectedConnectionId: connection.id,
          executionId: execution.id,
          configurationDigest: observation.configurationDigest,
          policyDigest: observation.policyDigest,
          bodyDigest: hash("synthetic body"),
          serializedBytes: 14,
          observationIds: [observation.id],
        });
        expect((yield* Effect.flip(preparation.recordProviderBody(record))).code).toBe(
          "PREPARATION_INVALID",
        );
        expect(yield* reviews.getArtifact(record.id)).toBeNull();
        expect(
          (yield* reviews.events(job.id)).filter(
            (event) =>
              event.type === "secret-preparation.body-finalized" ||
              event.type === "model.request-reserved",
          ),
        ).toEqual([]);
      }),
    ),
);

const admitBodyTask = Effect.fnUntraced(function* (
  reviews: Reviews.ReviewStore["Service"],
  consuming: C.RoleTask,
) {
  yield* reviews.updateJob(job.id, { state: "running" });
  yield* reviews.appendNext(job.id, {
    type: "execution.selected",
    handler: "information",
    intentId: "execution-selection",
    at: new Date().toISOString(),
    payload: { identity: execution.id },
  });
  yield* reviews.appendNext(job.id, {
    type: "review.start",
    handler: "dispatch",
    intentId: "review-pipeline",
    at: new Date().toISOString(),
    payload: { operation: "review.pipeline", executionIdentity: execution.id },
  });
  const attemptId = `consuming-attempt-${consuming.id}`;
  yield* reviews.putAttempt({
    id: attemptId,
    taskId: consuming.id,
    state: "planned",
    requestDigest: hash(canonical(consuming)),
    remoteStop: "unknown",
  });
  yield* reviews.appendNext(job.id, {
    type: "task.dispatch",
    handler: "dispatch",
    intentId: `task:${consuming.id}`,
    at: new Date().toISOString(),
    payload: { taskId: consuming.id, role: consuming.role, attemptId },
  });
});
const bodyFor = (
  id: string,
  consuming: C.RoleTask,
  observationIds: ReadonlyArray<C.ObservationId>,
) =>
  decodeBody({
    schemaVersion: 1,
    id,
    reviewId: job.id,
    taskId: consuming.id,
    selection: "responses",
    selectedConnectionId: connection.id,
    executionId: execution.id,
    configurationDigest: observation.configurationDigest,
    policyDigest: observation.policyDigest,
    bodyDigest: hash("synthetic body"),
    serializedBytes: 14,
    observationIds,
  });
const noBodyFact = Effect.fnUntraced(function* (
  reviews: Reviews.ReviewStore["Service"],
  id: C.ArtifactId,
) {
  expect(yield* reviews.getArtifact(id)).toBeNull();
  expect(
    (yield* reviews.events(job.id)).filter(
      (event) =>
        (event.type === "secret-preparation.body-finalized" &&
          event.payload.bodyArtifactId === id) ||
        event.type === "model.request-reserved",
    ),
  ).toEqual([]);
});
it.effect.each(["source", "artifact-source", "context-artifact", "own-check"])(
  "nullable_preparation_material_requires_consuming_task_grant_%s",
  (kind) =>
    database(
      Effect.gen(function* () {
        const { preparation, reviews } = yield* seed;
        const sourceKind = kind === "source" || kind === "artifact-source";
        const id = decodeArtifactId(`nullable-${kind}`);
        const content = { path: sourceKind ? "file.ts" : "case.test.ts", text: raw };
        yield* reviews.putArtifact({
          id,
          reviewId: sourceKind ? null : job.id,
          snapshotId: job.snapshotId,
          kind: sourceKind ? "source" : "check-source",
          content,
          digest: hash(JSON.stringify(content)),
        });
        const origin: C.PreparationOriginV1 =
          kind === "source"
            ? {
                kind: "source",
                snapshotId: job.snapshotId,
                artifactId: id,
                fileDigest: hash(raw),
                field: "text",
              }
            : { kind: "artifact", artifactId: id, field: "text" };
        const original = withOrigin(`nullable-observation-${kind}`, origin, raw);
        const nullable = { ...original.observation, taskId: null };
        yield* preparation.commit(nullable, original.view);
        const before = yield* preparation.get(job.id, nullable.id);
        const record = bodyFor(`nullable-body-${kind}`, task, [nullable.id]);
        yield* admitBodyTask(reviews, task);
        const denied = yield* Effect.result(preparation.recordProviderBody(record));
        expect(denied._tag).toBe("Failure");
        if (denied._tag === "Failure") expect(denied.failure.code).toBe("PREPARATION_INVALID");
        yield* noBodyFact(reviews, record.id);
        yield* reviews.appendNext(job.id, {
          type: "task.source-granted",
          handler: "information",
          intentId: `foreign-grant:${id}`,
          at: new Date().toISOString(),
          payload: { taskId: "foreign-task", artifactId: id },
        });
        expect((yield* Effect.flip(preparation.recordProviderBody(record))).code).toBe(
          "PREPARATION_INVALID",
        );
        yield* noBodyFact(reviews, record.id);
        if (sourceKind) {
          yield* reviews.appendNext(job.id, {
            type: "task.source-granted",
            handler: "information",
            intentId: `source:${task.id}:${id}`,
            at: new Date().toISOString(),
            payload: { taskId: task.id, artifactId: id },
          });
          yield* preparation.recordProviderBody(record);
          expect((yield* reviews.getArtifact(record.id))?.content).toEqual(record);
        } else if (kind === "context-artifact") {
          const contextTask = {
            ...task,
            id: decodeTaskId("context-consumer"),
            contextArtifactIds: [id],
          };
          yield* reviews.putTask(contextTask);
          const attemptId = "context-attempt";
          yield* reviews.putAttempt({
            id: attemptId,
            taskId: contextTask.id,
            state: "planned",
            requestDigest: hash(canonical(contextTask)),
            remoteStop: "unknown",
          });
          yield* reviews.appendNext(job.id, {
            type: "task.dispatch",
            handler: "dispatch",
            intentId: `task:${contextTask.id}`,
            at: new Date().toISOString(),
            payload: { taskId: contextTask.id, role: contextTask.role, attemptId },
          });
          const allowed = bodyFor("context-body", contextTask, [nullable.id]);
          yield* preparation.recordProviderBody(allowed);
          expect((yield* reviews.getArtifact(allowed.id))?.content).toEqual(allowed);
        } else {
          const otherTask = { ...task, id: decodeTaskId("other-check-task") };
          yield* reviews.putTask(otherTask);
          const check = (producer: C.RoleTask, checkId: string) => ({
            id: decodeObservationId(`check-${checkId}`),
            request: {
              taskId: producer.id,
              snapshotId: job.snapshotId,
              checkId,
              sourceArtifactId: id,
              variantArtifactId: null,
              assertionRequirementIds: [],
              profile: "vitest" as const,
              targetId: null,
            },
            outcome: "interrupted" as const,
            exitCode: null,
            resultArtifactId: null,
            environmentDigest: "d".repeat(64),
            truncated: false,
          });
          yield* reviews.putObservation(job.id, check(otherTask, "foreign"));
          expect((yield* Effect.flip(preparation.recordProviderBody(record))).code).toBe(
            "PREPARATION_INVALID",
          );
          yield* noBodyFact(reviews, record.id);
          yield* reviews.putObservation(job.id, check(task, "own"));
          yield* preparation.recordProviderBody(record);
          expect((yield* reviews.getArtifact(record.id))?.content).toEqual(record);
        }
        expect(yield* preparation.get(job.id, nullable.id)).toEqual(before);
        expect((yield* preparation.get(job.id, nullable.id)).observation.taskId).toBeNull();
        expect(
          (yield* reviews.events(job.id)).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toEqual([]);
      }),
    ),
);

it.effect("equivalent_concurrent_observation_does_not_supersede_a_sibling_view", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* seed;
      yield* admitBodyTask(reviews, task);
      yield* preparation.commit(observation, view);
      const siblingTask = { ...task, id: decodeTaskId("sibling-task") };
      yield* reviews.putTask(siblingTask);
      yield* reviews.putAttempt({
        id: "sibling-attempt",
        taskId: siblingTask.id,
        state: "planned",
        requestDigest: hash(canonical(siblingTask)),
        remoteStop: "unknown",
      });
      yield* reviews.appendNext(job.id, {
        type: "task.dispatch",
        handler: "dispatch",
        intentId: `task:${siblingTask.id}`,
        at: new Date().toISOString(),
        payload: { taskId: siblingTask.id, role: siblingTask.role, attemptId: "sibling-attempt" },
      });
      const sibling = {
        ...observation,
        id: decodeObservationId("sibling-observation"),
        taskId: siblingTask.id,
        viewArtifactId: decodeArtifactId("secret-preparation-view-sibling-observation"),
      };
      yield* preparation.commit(sibling, { ...view, observationId: sibling.id });
      const record = bodyFor("shared-material-body", task, [observation.id]);
      // The sibling prepared the same masked bytes, so the original view is still exact.
      yield* preparation.recordProviderBody(record);
      expect((yield* reviews.getArtifact(record.id))?.content).toEqual(record);
      const masked = "***** ******\r\nomega";
      const changed = {
        ...sibling,
        id: decodeObservationId("sibling-observation-changed"),
        viewArtifactId: decodeArtifactId("secret-preparation-view-sibling-observation-changed"),
        spans: [
          { startByte: 0, endByte: 5, reason: "scanner-match" as const, ruleId: "fixture-rule" },
          ...observation.spans,
        ],
        viewDigest: hash(masked),
      };
      yield* preparation.commit(changed, {
        ...view,
        observationId: changed.id,
        viewDigest: changed.viewDigest,
        text: masked,
      });
      // A sibling that exposes a different masked view does supersede the original.
      expect(
        (yield* Effect.flip(
          preparation.recordProviderBody({ ...record, id: decodeArtifactId("stale-shared-body") }),
        )).code,
      ).toBe("PREPARATION_INVALID");
    }),
  ),
);
it.effect("nullable_preparation_global_material_preserves_original_task_ownership", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* seed;
      const consuming = { ...task, id: decodeTaskId("global-consumer"), contextArtifactIds: [] };
      yield* reviews.putTask(consuming);
      yield* admitBodyTask(reviews, consuming);
      const requirement = { ...observation, taskId: null };
      yield* preparation.commit(requirement, view);
      const manifest = withOrigin(
        "global-manifest",
        {
          kind: "source",
          snapshotId: job.snapshotId,
          artifactId: null,
          fileDigest: hash(raw),
          field: "path",
        },
        "file.ts",
      );
      const globalManifest = { ...manifest.observation, taskId: null };
      yield* preparation.commit(globalManifest, manifest.view);
      const globalRecord = bodyFor("global-material-body", consuming, [
        requirement.id,
        globalManifest.id,
      ]);
      yield* preparation.recordProviderBody(globalRecord);
      expect((yield* reviews.getArtifact(globalRecord.id))?.content).toEqual(globalRecord);
      expect(yield* preparation.get(job.id, requirement.id)).toEqual({
        observation: requirement,
        view,
      });
      expect(yield* preparation.get(job.id, globalManifest.id)).toEqual({
        observation: globalManifest,
        view: manifest.view,
      });
      const bound = {
        ...observation,
        id: decodeObservationId("bound-to-original-task"),
        viewArtifactId: decodeArtifactId("secret-preparation-view-bound-to-original-task"),
      };
      yield* preparation.commit(bound, { ...view, observationId: bound.id });
      const mismatched = bodyFor("mismatched-task-body", consuming, [bound.id]);
      expect((yield* Effect.flip(preparation.recordProviderBody(mismatched))).code).toBe(
        "PREPARATION_INVALID",
      );
      yield* noBodyFact(reviews, mismatched.id);
      expect((yield* preparation.get(job.id, bound.id)).observation.taskId).toBe(task.id);
    }),
  ),
);

it.effect("prepared_protocol_exit_10_is_accepted", () =>
  database(
    Effect.gen(function* () {
      const { preparation } = yield* seed;
      const result = yield* Effect.result(
        preparation.commit(
          { ...observation, process: { ...observation.process, exitCode: 10 } },
          view,
        ),
      );
      expect(result._tag).toBe("Success");
    }),
  ),
);
it.effect("prepared_protocol_exit_1_is_refused", () =>
  database(
    Effect.gen(function* () {
      const { preparation } = yield* seed;
      const result = yield* Effect.result(
        preparation.commit(
          { ...observation, process: { ...observation.process, exitCode: 1 } },
          view,
        ),
      );
      expect(result._tag).toBe("Failure");
      const withheld = {
        ...observation,
        state: "withheld" as const,
        viewDigest: null,
        reasons: ["invalid-report" as const],
        process: { ...observation.process, exitCode: 1 },
      };
      const retained = yield* preparation.commit(withheld, {
        ...view,
        state: "withheld",
        viewDigest: null,
        text: null,
        reasons: ["invalid-report"],
      });
      expect(retained.state).toBe("withheld");
      expect(
        (yield* preparation.get(job.id, retained.observationId)).observation.process.exitCode,
      ).toBe(1);
    }),
  ),
);

const transientRecord = () => {
  const origin = decodeOrigin({ kind: "task-text", taskId: task.id, field: "search.query" });
  const record = {
    ...observation,
    origin,
    materialId: decodeConfigurationId(
      `preparation-material-${hash(canonical({ reviewId: job.id, origin, rawDigest: hash(raw) }))}`,
    ),
  };
  return { record, filteredView: { ...view, origin } };
};
it.effect("preparation_provider_namespace_exact_capture_controls", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* activateTransient;
      const { record, filteredView } = transientRecord();
      let index = 0;
      const recordFor = (field: string) => {
        const origin = decodeOrigin({ kind: "task-text", taskId: task.id, field });
        const id = decodeObservationId(`task4-provider-${index++}`);
        const next = {
          ...record,
          id,
          origin,
          materialId: decodeConfigurationId(
            `preparation-material-${hash(canonical({ reviewId: job.id, origin, rawDigest: record.rawDigest }))}`,
          ),
          viewArtifactId: decodeArtifactId(`secret-preparation-view-${id}`),
        };
        return { record: next, view: { ...filteredView, observationId: id, origin } };
      };
      for (const field of [
        "provider.responses.body.0.unit.0.text",
        "provider.messages.body.23.unit.255.structure",
        "provider.openai-strict.body.1.unit.10.text",
        "provider.deepseek-nonthinking-json-v1.body.9.unit.100.structure",
        "provider.openrouter-strict-v1.body.20.unit.250.text",
      ]) {
        const value = recordFor(field);
        expect(
          (yield* Effect.result(
            preparation.commitTransient(value.record, value.view, Buffer.from(raw + "x")),
          ))._tag,
        ).toBe("Failure");
        const captured = yield* preparation.commitTransient(
          value.record,
          value.view,
          Buffer.from(raw),
        );
        expect((yield* preparation.get(job.id, captured.observationId)).view).toEqual(value.view);
      }
      for (const field of [
        "provider.other.body.0.unit.0.text",
        "provider.responses.body.24.unit.0.text",
        "provider.responses.body.00.unit.0.text",
        "provider.responses.body.0.unit.256.text",
        "provider.responses.body.0.unit.01.text",
        "provider.responses.body.0.unit.0.raw",
        "provider.responses.body.-1.unit.0.text",
        "provider.responses.body.0.unit.call-id.text",
      ]) {
        const value = recordFor(field);
        expect(
          (yield* Effect.result(
            preparation.commitTransient(value.record, value.view, Buffer.from(raw)),
          ))._tag,
        ).toBe("Failure");
      }
      yield* reviews.updateJob(job.id, { state: "partial" });
      const late = recordFor("provider.responses.body.1.unit.0.text");
      expect(
        (yield* Effect.result(
          preparation.commitTransient(late.record, late.view, Buffer.from(raw)),
        ))._tag,
      ).toBe("Failure");
    }),
  ),
);
const activateTransient = Effect.gen(function* () {
  const seeded = yield* seed;
  yield* seeded.reviews.updateJob(job.id, { state: "running" });
  yield* seeded.reviews.appendNext(job.id, {
    type: "task.dispatch",
    handler: "dispatch",
    intentId: `task:${task.id}`,
    at: new Date(0).toISOString(),
    payload: { taskId: task.id, role: task.role, attemptId: "attempt", deadline: 60000 },
  });
  return seeded;
});
it.effect("preparation_transient_exact_insert_validation_and_historical_non_replay", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.promise(() =>
      NodeFSP.mkdtemp("/private/tmp/secret-preparation-task-3-transient-"),
    );
    const filename = `${directory}/records.sqlite`;
    const { record, filteredView } = transientRecord();
    yield* database(
      Effect.gen(function* () {
        const { preparation, reviews, sql } = yield* activateTransient;
        const original = yield* originalRows;
        expect((yield* Effect.flip(preparation.commit(record, filteredView))).code).toBe(
          "PREPARATION_INVALID",
        );
        for (const bytes of [Buffer.from(raw + "x"), Buffer.from([0xff]), Buffer.from("wrong")])
          expect(
            (yield* Effect.flip(preparation.commitTransient(record, filteredView, bytes))).code,
          ).toBe("PREPARATION_INVALID");
        for (const changed of [
          { ...record, spans: [{ ...record.spans[0]!, startByte: 7 }] },
          {
            ...record,
            origin: decodeOrigin({ kind: "task-text", taskId: "foreign", field: "search.query" }),
          },
          {
            ...record,
            origin: decodeOrigin({
              kind: "task-text",
              taskId: task.id,
              field: "provider.arbitrary",
            }),
          },
        ])
          expect(
            (yield* Effect.flip(
              preparation.commitTransient(
                changed,
                { ...filteredView, origin: changed.origin },
                Buffer.from(raw),
              ),
            )).code,
          ).toBe("PREPARATION_INVALID");
        expect(
          (yield* Effect.flip(
            preparation.commitTransient(record, { ...filteredView, text: raw }, Buffer.from(raw)),
          )).code,
        ).toBe("PREPARATION_INVALID");
        yield* sql`CREATE TRIGGER fail_transient_event BEFORE INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'secret-preparation.observed' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`;
        expect(
          (yield* Effect.flip(preparation.commitTransient(record, filteredView, Buffer.from(raw))))
            .code,
        ).toBe("PREPARATION_STORAGE");
        expect(yield* reviews.getArtifact(record.viewArtifactId!)).toBeNull();
        yield* sql`DROP TRIGGER fail_transient_event`;
        yield* preparation.commitTransient(record, filteredView, Buffer.from(raw));
        expect(yield* originalRows).toEqual(original);
        yield* reviews.updateJob(job.id, { state: "partial" });
      }),
      filename,
    );
    yield* database(
      Effect.gen(function* () {
        const preparation = yield* Preparation.SecretPreparationStore;
        expect(yield* preparation.get(job.id, record.id)).toEqual({
          observation: record,
          view: filteredView,
        });
        expect(yield* preparation.list(job.id)).toEqual([record]);
      }),
      filename,
    );
  }),
);

it.effect("preparation_summary_counts_masked_structure_as_withheld_scope_after_reopen", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.promise(() =>
      NodeFSP.mkdtemp("/private/tmp/secret-preparation-task-3-scope-"),
    );
    const filename = `${directory}/records.sqlite`;
    const build = (
      origin: C.PreparationOriginV1,
      text: string,
      filtered: string,
      id: string,
      spans: ReadonlyArray<C.SecretSpan>,
    ) => {
      const rawDigest = hash(text);
      const entry = {
        ...observation,
        id: decodeObservationId(id),
        origin,
        materialId: decodeConfigurationId(
          `preparation-material-${hash(canonical({ reviewId: job.id, origin, rawDigest }))}`,
        ),
        rawDigest,
        originalBytes: Buffer.byteLength(text),
        scannerInputDigest: rawDigest,
        viewArtifactId: decodeArtifactId(`secret-preparation-view-${id}`),
        viewDigest: hash(filtered),
        spans,
      };
      return {
        entry,
        projection: {
          ...view,
          observationId: entry.id,
          origin,
          rawDigest,
          scannerInputDigest: rawDigest,
          viewDigest: hash(filtered),
          text: filtered,
        },
      };
    };
    const path = decodeOrigin({
      kind: "source",
      snapshotId: job.snapshotId,
      artifactId: null,
      fileDigest: hash(raw),
      field: "path",
    });
    const positive = build(path, "file.ts", "file.ts", "structure-positive", []);
    const maskedPath = build(path, "file.ts", "****.ts", "structure-path", [
      { startByte: 0, endByte: 4, reason: "scanner-match", ruleId: "fixture-rule" },
    ]);
    const maskedId = build(
      decodeOrigin({ kind: "requirement", requirementIndex: 0, field: "id" }),
      "req",
      "***",
      "structure-requirement",
      [{ startByte: 0, endByte: 3, reason: "scanner-match", ruleId: "fixture-rule" }],
    );
    yield* database(
      Effect.gen(function* () {
        const { preparation } = yield* seed;
        yield* preparation.commit(observation, view);
        expect((yield* preparation.summary(job.id)).state).toBe("prepared");
        yield* preparation.commit(positive.entry, positive.projection);
        expect((yield* preparation.summary(job.id)).preparedUnits).toBe(2);
        yield* preparation.commit(maskedPath.entry, maskedPath.projection);
        yield* preparation.commit(maskedId.entry, maskedId.projection);
        const summary = yield* preparation.summary(job.id);
        expect(summary).toMatchObject({ state: "partial", preparedUnits: 1, withheldUnits: 2 });
        expect(summary.limitations).toContain("scope-withheld");
        expect((yield* preparation.get(job.id, maskedPath.entry.id)).observation.state).toBe(
          "prepared",
        );
      }),
      filename,
    );
    yield* database(
      Effect.gen(function* () {
        const preparation = yield* Preparation.SecretPreparationStore;
        expect(yield* preparation.summary(job.id)).toMatchObject({
          state: "partial",
          preparedUnits: 1,
          withheldUnits: 2,
        });
      }),
      filename,
    );
  }),
);

it.effect("task3_fix1_transient_derivative_requires_latest_capture_and_current_initiator", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews } = yield* activateTransient;
      const { record, filteredView } = transientRecord();
      yield* preparation.commitTransient(record, filteredView, Buffer.from(raw));
      yield* reviews.putAttempt({
        id: "attempt",
        taskId: task.id,
        state: "completed",
        requestDigest: hash(canonical(task)),
        remoteStop: "confirmed",
      });
      yield* reviews.appendNext(job.id, {
        type: "task.completed",
        handler: "information",
        at: new Date(0).toISOString(),
        payload: { taskId: task.id, role: task.role },
      });
      const next = { ...task, id: decodeTaskId("next-task"), role: "investigation" as const };
      yield* reviews.putTask(next);
      yield* reviews.putAttempt({
        id: "next-attempt",
        taskId: next.id,
        state: "running",
        requestDigest: hash(canonical(next)),
        remoteStop: "unknown",
      });
      yield* reviews.appendNext(job.id, {
        type: "task.dispatch",
        handler: "dispatch",
        intentId: `task:${next.id}`,
        at: new Date(0).toISOString(),
        payload: { taskId: next.id, role: next.role, attemptId: "next-attempt", deadline: 60000 },
      });
      const id = decodeObservationId("derivative");
      const revised = {
        ...record,
        id,
        viewArtifactId: decodeArtifactId(`secret-preparation-view-${id}`),
      };
      const revisedView = { ...filteredView, observationId: id };
      expect(
        (yield* preparation
          .commitTransient(revised, revisedView, Buffer.from(raw))
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      for (const initiator of [task.id, decodeTaskId("foreign")])
        expect(
          (yield* preparation
            .reviseTransient(record.id, revised, revisedView, Buffer.from(raw), initiator)
            .pipe(Effect.result))._tag,
        ).toBe("Failure");
      const nonconservative = { ...revised, spans: [], viewDigest: hash(raw) };
      expect(
        (yield* preparation
          .reviseTransient(
            record.id,
            nonconservative,
            { ...revisedView, text: raw, viewDigest: hash(raw) },
            Buffer.from(raw),
            next.id,
          )
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect(
        (yield* preparation
          .reviseTransient(
            record.id,
            { ...revised, rawDigest: hash("foreign") },
            revisedView,
            Buffer.from(raw),
            next.id,
          )
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect(
        (yield* preparation
          .reviseTransient(record.id, revised, revisedView, Buffer.from(raw + "x"), next.id)
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      yield* preparation.reviseTransient(
        record.id,
        revised,
        revisedView,
        Buffer.from(raw),
        next.id,
      );
      const nextId = decodeObservationId("derivative-next");
      const later = {
        ...revised,
        id: nextId,
        viewArtifactId: decodeArtifactId(`secret-preparation-view-${nextId}`),
      };
      const laterView = { ...revisedView, observationId: nextId };
      expect(
        (yield* preparation
          .reviseTransient(record.id, later, laterView, Buffer.from(raw), next.id)
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      const withheld = {
        ...later,
        state: "withheld" as const,
        viewDigest: null,
        reasons: ["structure-conflict" as const],
        limitations: [...later.limitations, "scope-withheld" as const],
      };
      yield* preparation.reviseTransient(
        revised.id,
        withheld,
        {
          ...laterView,
          state: "withheld",
          viewDigest: null,
          text: null,
          reasons: withheld.reasons,
          limitations: withheld.limitations,
        },
        Buffer.from(raw),
        next.id,
      );
      const revivedId = decodeObservationId("revived");
      expect(
        (yield* preparation
          .reviseTransient(
            withheld.id,
            {
              ...revised,
              id: revivedId,
              viewArtifactId: decodeArtifactId(`secret-preparation-view-${revivedId}`),
            },
            { ...revisedView, observationId: revivedId },
            Buffer.from(raw),
            next.id,
          )
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect((yield* preparation.get(job.id, record.id)).view).toEqual(filteredView);
    }),
  ),
);

it.effect.each([1, 400, 4096])(
  "preparation_append_shares_common_reads_but_revalidates_%i_retained_receipts",
  (historySize) =>
    database(
      Effect.gen(function* () {
        const { preparation, reviews, configuration, sql } = yield* activateTransient;
        // Populate immutable history directly so fixture setup does not perform quadratic appends.
        yield* sql.withTransaction(
          Effect.gen(function* () {
            for (let index = 0; index < historySize; index++) {
              const id = decodeObservationId(`history-${index}`);
              const retained = {
                ...observation,
                id,
                viewArtifactId: decodeArtifactId(`secret-preparation-view-${id}`),
              };
              const retainedView = { ...view, observationId: id };
              const records = [
                {
                  id: decodeArtifactId(`secret-preparation-observation-${id}`),
                  kind: "secret-preparation-observation",
                  content: retained,
                },
                {
                  id: retained.viewArtifactId,
                  kind: "secret-preparation-view",
                  content: retainedView,
                },
              ];
              for (const record of records)
                yield* reviews.putArtifact({
                  ...record,
                  reviewId: job.id,
                  snapshotId: job.snapshotId,
                  digest: hash(canonical(record.content)),
                });
              yield* reviews.appendNext(job.id, {
                type: "secret-preparation.observed",
                handler: "information",
                intentId: `secret-preparation:${id}`,
                at: "1970-01-01T00:00:00.000Z",
                payload: {
                  observationId: id,
                  observationArtifactId: records[0]!.id,
                  viewArtifactId: retained.viewArtifactId,
                },
              });
            }
          }),
        );
        const profileRead = vi.spyOn(configuration, "getProfile");
        const executionRead = vi.spyOn(configuration, "getExecution");
        const taskRead = vi.spyOn(reviews, "listTasks");
        const artifactRead = vi.spyOn(reviews, "getArtifact");
        try {
          const { record, filteredView } = transientRecord();
          const appended = yield* Effect.result(
            preparation.commitTransient(record, filteredView, Buffer.from(raw)),
          );
          if (historySize === 4096) {
            expect(appended._tag).toBe("Failure");
            if (appended._tag === "Failure")
              expect(appended.failure.message).toBe(
                "Retained input preparation is unavailable (store-limit).",
              );
          } else expect(appended._tag).toBe("Success");
          expect(profileRead).toHaveBeenCalledTimes(1);
          expect(executionRead).toHaveBeenCalledTimes(1);
          expect(taskRead).toHaveBeenCalledTimes(1);
          expect(artifactRead.mock.calls.length).toBeGreaterThanOrEqual(historySize * 2);
          expect(yield* preparation.list(job.id)).toHaveLength(
            historySize === 4096 ? 4096 : historySize + 1,
          );
          // A later operation must reload common state and inspect even the oldest retained view.
          const oldViewId = "secret-preparation-view-history-0";
          yield* sql`UPDATE review_artifacts SET body = json_set(body, '$.content.text', 'tampered') WHERE id = ${oldViewId}`;
          const nextId = decodeObservationId("after-tamper");
          const failed = yield* Effect.flip(
            preparation.commit(
              {
                ...observation,
                id: nextId,
                viewArtifactId: decodeArtifactId(`secret-preparation-view-${nextId}`),
              },
              { ...view, observationId: nextId },
            ),
          );
          expect(failed.message).toBe(
            "Retained input preparation is unavailable (artifact-read-mismatch).",
          );
          expect(
            yield* reviews.getArtifact(
              decodeArtifactId(`secret-preparation-observation-${nextId}`),
            ),
          ).toBeNull();
        } finally {
          profileRead.mockRestore();
          executionRead.mockRestore();
          taskRead.mockRestore();
          artifactRead.mockRestore();
        }
      }),
    ),
);
