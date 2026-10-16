import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Contracts from "../../../../../packages/contracts/src/review/contracts.ts";
import * as Store from "../ReviewStore.ts";
import { runMigrations } from "../../persistence/Migrations.ts";

const limits = {
  jobMs: 90000,
  taskMs: 90000,
  checkMs: 60000,
  preparationMs: 90000,
  modelRequests: 6,
  interventionsPerCandidate: 8,
};
const route = { connectionId: "connection", model: "fixture-model", options: {}, fallback: null };
const fixtures: Record<string, unknown> = {
  snapshot: {
    id: "snapshot-original",
    repositoryId: "repo",
    baseCommit: "base",
    headCommit: "head",
    files: [],
    requirementsDigest: "requirements",
    configDigest: "config",
    root: "/fixture/snapshot",
  },
  job: {
    id: "review-original",
    state: "queued",
    input: {
      repositoryId: "repo",
      mode: "automatic",
      input: { kind: "committed", baseRef: "main", headRef: "feature" },
      profileId: "profile",
      profileVersion: 1,
      requirements: [],
      exclusions: [],
      limits: null,
      targetProfileId: null,
    },
    snapshotId: "snapshot-original",
    baseSnapshotId: "snapshot-original",
    profile: {
      id: "profile",
      version: 1,
      routes: { discovery: route, investigation: route, challenge: route, reporting: route },
      limits,
    },
    cancellationReason: null,
  },
};
export interface ReviewRig {
  readonly store: Store.ReviewStore["Service"];
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient | Store.ReviewStore>,
  ) => Promise<A>;
  readonly fixture: (name: string) => Contracts.JsonObject;
  readonly check: (name: string) => Promise<Contracts.JsonObject>;
  readonly job: () => Contracts.ReviewJob;
  readonly snapshot: () => Contracts.SourceSnapshot;
  readonly accept: (
    job: Contracts.ReviewJob,
    principalId: string,
    key: string,
    digest: string,
  ) => Promise<Contracts.ReviewJob>;
  readonly findReceipt: (principalId: string, key: string) => Promise<Store.ReviewReceipt | null>;
  readonly append: (event: Contracts.ReviewEvent) => Promise<boolean>;
  readonly get: (id: Contracts.ReviewId) => Promise<Contracts.ReviewJob | null>;
  readonly recoverInterrupted: () => Promise<void>;
  readonly events: (id: Contracts.ReviewId) => Promise<ReadonlyArray<Contracts.ReviewEvent>>;
  readonly observations: (
    id: Contracts.ReviewId,
  ) => Promise<ReadonlyArray<Contracts.CheckObservation>>;
  readonly advance: (ms: number) => void;
  readonly now: () => number;
  readonly deferredRunner: (id: string) => {
    readonly result: Promise<Contracts.RunnerResult>;
    readonly resolve: (result: Contracts.RunnerResult) => void;
  };
  readonly dispose: () => Promise<void>;
}
export interface ReviewRigOptions {
  readonly filename?: string;
  readonly fixtures?: Readonly<Record<string, Contracts.JsonObject>>;
  readonly scenarios?: Readonly<Record<string, (rig: ReviewRig) => Promise<Contracts.JsonObject>>>;
}
export const makeReviewRig = async (options: ReviewRigOptions = {}): Promise<ReviewRig> => {
  const runtime = ManagedRuntime.make(
    Store.layer.pipe(
      Layer.provideMerge(NodeSqliteClient.layer({ filename: options.filename ?? ":memory:" })),
    ),
  );
  await runtime.runPromise(runMigrations());
  const store = await runtime.runPromise(Store.ReviewStore);
  let now = 0;
  const registry = structuredClone({ ...fixtures, ...options.fixtures });
  const scenarioRegistry = { ...scenarios, ...options.scenarios };
  const deferred = new Map<
    string,
    { result: Promise<Contracts.RunnerResult>; resolve: (result: Contracts.RunnerResult) => void }
  >();
  const rig: ReviewRig = {
    store,
    run: (effect) => runtime.runPromise(effect),
    fixture: (name) => {
      if (!(name in registry)) throw new Error(`Unknown fixture: ${name}`);
      return Schema.decodeUnknownSync(Contracts.JsonObject)(structuredClone(registry[name]));
    },
    check: async (name) => {
      const scenario = scenarioRegistry[name];
      if (!scenario) throw new Error(`Unknown scenario: ${name}`);
      return Schema.decodeUnknownSync(Contracts.JsonObject)(await scenario(rig));
    },
    job: () => Schema.decodeUnknownSync(Contracts.ReviewJob)(registry.job),
    snapshot: () => Schema.decodeUnknownSync(Contracts.SourceSnapshot)(registry.snapshot),
    accept: (...args) => runtime.runPromise(store.accept(...args)),
    findReceipt: (...args) => runtime.runPromise(store.findReceipt(...args)),
    append: (event) => runtime.runPromise(store.append(event)),
    get: (id) => runtime.runPromise(store.get(id)),
    recoverInterrupted: () => runtime.runPromise(store.recoverInterrupted()),
    events: (id) => runtime.runPromise(store.events(id)),
    observations: (id) => runtime.runPromise(store.listObservations(id)),
    advance: (ms) => {
      if (!Number.isFinite(ms) || ms < 0) throw new Error("Invalid clock advance");
      now += ms;
    },
    now: () => now,
    deferredRunner: (id) => {
      const existing = deferred.get(id);
      if (existing) return existing;
      const entry = Promise.withResolvers<Contracts.RunnerResult>();
      deferred.set(id, { result: entry.promise, resolve: entry.resolve });
      return deferred.get(id)!;
    },
    dispose: () => runtime.dispose(),
  };
  return rig;
};
const scenarios: Record<string, (rig: ReviewRig) => Promise<Contracts.JsonObject>> = {
  idempotent_acceptance_preserves_original_resolution: async (rig) => {
    const original = rig.job();
    await rig.run(rig.store.putSnapshot(rig.snapshot()));
    const first = await rig.accept(original, "fixture-principal", "fixture-key", "fixture-digest");
    const later = Schema.decodeUnknownSync(Contracts.ReviewJob)({
      ...original,
      id: "later-review",
      snapshotId: "later-snapshot",
    });
    const replay = await rig.accept(later, "fixture-principal", "fixture-key", "fixture-digest");
    const rows = await rig.run(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql<{ count: number }>`SELECT COUNT(*) AS count FROM review_jobs`,
      ),
    );
    return {
      jobCount: rows[0]!.count,
      snapshotId: replay.snapshotId,
      originalSnapshotId: first.snapshotId,
    };
  },
  changed_payload_conflicts: async (rig) => {
    await rig.run(rig.store.putSnapshot(rig.snapshot()));
    await rig.accept(rig.job(), "fixture-principal", "fixture-key", "original");
    const conflict = await rig.run(
      Effect.flip(rig.store.accept(rig.job(), "fixture-principal", "fixture-key", "changed")),
    );
    return { checked: conflict.code === "conflict", code: conflict.code };
  },
  duplicate_event_is_not_redispatched: async (rig) => {
    await rig.run(rig.store.putSnapshot(rig.snapshot()));
    const job = await rig.accept(rig.job(), "fixture-principal", "fixture-key", "digest");
    const event = Schema.decodeUnknownSync(Contracts.ReviewEvent)({
      reviewId: job.id,
      sequence: 2,
      type: "task.requested",
      payload: {},
      at: "2026-10-10T00:00:00Z",
    });
    const inserted = await rig.append(event);
    const duplicate = await rig.append(event);
    const events = await rig.events(job.id);
    const dispatches = await rig.run(rig.store.listDispatches(job.id));
    return {
      checked: inserted && !duplicate && events.length === 2 && dispatches.length === 2,
      eventCount: events.length,
      dispatchCount: dispatches.length,
    };
  },
  interruption_preserves_uncertain_attempt: async (rig) => {
    await rig.run(rig.store.putSnapshot(rig.snapshot()));
    const job = await rig.accept(rig.job(), "fixture-principal", "fixture-key", "digest");
    const task = Schema.decodeUnknownSync(Contracts.RoleTask)({
      id: "fixture-task",
      reviewId: job.id,
      role: "discovery",
      snapshotId: job.snapshotId,
      route: job.profile.routes.discovery,
      remaining: job.profile.limits,
      contextArtifactIds: [],
    });
    await rig.run(rig.store.putTask(task));
    await rig.run(
      rig.store.putAttempt({
        id: "fixture-attempt",
        taskId: task.id,
        state: "running",
        requestDigest: "fixture-request",
        remoteStop: "unknown",
      }),
    );
    await rig.recoverInterrupted();
    const attempts = await rig.run(rig.store.listAttempts(job.id));
    const claimed = await rig.run(rig.store.claimDispatch(job.id, 1));
    return { checked: attempts[0]?.state === "uncertain" && !claimed, attempts, claimed };
  },
  source_lock_identifies_original_upstream_base: async () => {
    const root = new URL("../../../../../", import.meta.url);
    const lock = Schema.decodeUnknownSync(Contracts.SourceLock)(
      JSON.parse(readFileSync(new URL("source-lock.json", root), "utf8")),
    );
    const bytes = readFileSync(new URL("upstream-base-manifest.json", root));
    const manifest = JSON.parse(bytes.toString()) as { files: Record<string, string> };
    const computedManifestSha256 = createHash("sha256").update(bytes).digest("hex");
    return {
      checked:
        lock.upstream.baseManifestSha256 === computedManifestSha256 &&
        computedManifestSha256 ===
          "28bc058228f6c0d79625dd3c3138a92204d09a2de42d1c79d1dcfa35bd5afc57",
      lock,
      computedManifestSha256,
      manifestPaths: Object.keys(manifest.files),
    };
  },
};
