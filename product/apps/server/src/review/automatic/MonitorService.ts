import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Snapshots from "../SnapshotService.ts";
import * as Scheduler from "./ReviewScheduler.ts";
import * as Watcher from "./InputWatcher.ts";
import * as Selector from "./WorkSelector.ts";

export class MonitorRoots extends Context.Service<
  MonitorRoots,
  {
    readonly get: (repositoryId: string) => Effect.Effect<string | null, C.ReviewError>;
  }
>()("t3/review/automatic/MonitorRoots") {}

/** Durable automatic-review configuration and the work it has authorized. */
export class MonitorService extends Context.Service<
  MonitorService,
  {
    readonly create: (
      config: C.MonitorConfig,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<C.MonitorRecord, C.ReviewError>;
    readonly list: (
      principal: C.ReviewPrincipal,
      repositoryId?: string,
    ) => Effect.Effect<ReadonlyArray<C.MonitorRecord>, C.ReviewError>;
    readonly inspect: (
      id: C.MonitorId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<C.MonitorRecord, C.ReviewError>;
    readonly pause: (
      id: C.MonitorId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<C.MonitorRecord, C.ReviewError>;
    readonly resume: (
      id: C.MonitorId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<C.MonitorRecord, C.ReviewError>;
    readonly remove: (
      id: C.MonitorId,
      principal: C.ReviewPrincipal,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly observe: (
      id: C.MonitorId,
      reason: C.MonitorReason,
    ) => Effect.Effect<C.MonitorWorkId | null, C.ReviewError>;
    /** Transport lookup used only to resolve the repository before an authority check. */
    readonly repositoryOf: (id: C.MonitorId) => Effect.Effect<string, C.ReviewError>;
  }
>()("t3/review/automatic/MonitorService") {}

const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const isReviewError = Schema.is(C.ReviewError);
/** SQL failures never cross the service boundary; callers only see the review error contract. */
const mapError = (cause: unknown) =>
  isReviewError(cause) ? cause : error("MONITOR_STORAGE", "Monitor persistence failed.");
const forbidden = () =>
  error("FORBIDDEN", "The principal is not authorized for this monitor operation.");
const emptySelection: C.MonitorSelection = { paths: [], reasons: [], runDiscovery: false };
/** Global constraint: automatic jobs stop at 90 seconds and six model requests. */
export const AUTOMATIC_LIMITS: C.ReviewLimits = {
  jobMs: 90_000,
  taskMs: 90_000,
  checkMs: 60_000,
  preparationMs: 90_000,
  modelRequests: 6,
  interventionsPerCandidate: 8,
};
const monitorId = Schema.decodeUnknownSync(C.MonitorId);
const workId = Schema.decodeUnknownSync(C.MonitorWorkId);
const reasonSchema = Schema.decodeUnknownSync(C.MonitorReason);
const decodeMonitorConfig = Schema.decodeUnknownEffect(C.MonitorConfig, {
  onExcessProperty: "error",
});
const decodePrincipalSchema = Schema.decodeUnknownEffect(C.ReviewPrincipal, {
  onExcessProperty: "error",
});

const authorized = (
  principal: C.ReviewPrincipal,
  repositoryId: string,
  scope: "read" | "create" | "cancel",
) =>
  principal.id.trim().length > 0 &&
  principal.repositories.includes(repositoryId) &&
  principal.scopes.includes(scope);

const admin = (principal: C.ReviewPrincipal, repositoryId: string) =>
  authorized(principal, repositoryId, "create") && authorized(principal, repositoryId, "cancel");

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const snapshots = yield* Snapshots.SnapshotService;
  const scheduler = yield* Scheduler.ReviewScheduler;
  const watcher = yield* Watcher.InputWatcher;
  const selector = yield* Selector.WorkSelector;
  const roots = yield* MonitorRoots;

  const parse = <S extends Schema.Top & { readonly DecodingServices: never }>(
    schema: S,
    body: string,
  ) =>
    Effect.try({
      try: () => JSON.parse(body) as unknown,
      catch: () => error("MONITOR_STATE", "A recorded monitor record is invalid."),
    }).pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(schema)(value).pipe(
          Effect.mapError(() => error("MONITOR_STATE", "A recorded monitor record is invalid.")),
        ),
      ),
    );

  const readMonitor = (id: C.MonitorId): Effect.Effect<C.MonitorRecord | null, C.ReviewError> =>
    Effect.gen(function* () {
      const rows = yield* sql<{ body: string }>`SELECT body FROM review_monitors WHERE id = ${id}`;
      const row = rows[0];
      return row ? yield* parse(C.MonitorRecord, row.body) : null;
    }).pipe(Effect.mapError(mapError));

  const readSnapshot = (id: C.SnapshotId): Effect.Effect<C.SourceSnapshot | null, C.ReviewError> =>
    Effect.gen(function* () {
      const rows = yield* sql<{ body: string }>`SELECT body FROM review_snapshots WHERE id = ${id}`;
      const row = rows[0];
      return row ? yield* parse(C.SourceSnapshot, row.body) : null;
    }).pipe(Effect.mapError(mapError));

  const writeMonitor = (record: C.MonitorRecord) =>
    Effect.gen(function* () {
      const body = JSON.stringify(record);
      yield* sql`UPDATE review_monitors SET state = ${record.state}, body = ${body} WHERE id = ${record.id}`;
    }).pipe(Effect.mapError(mapError));

  const pending = (id: C.MonitorId): Effect.Effect<C.MonitorPendingWork | null, C.ReviewError> =>
    Effect.gen(function* () {
      const rows = yield* sql<{
        body: string;
      }>`SELECT body FROM review_monitor_work WHERE monitor_id = ${id} AND state = 'pending' ORDER BY rowid LIMIT 1`;
      const row = rows[0];
      return row ? yield* parse(C.MonitorPendingWork, row.body) : null;
    }).pipe(Effect.mapError(mapError));

  const writeWork = (work: C.MonitorPendingWork) =>
    Effect.gen(function* () {
      const body = JSON.stringify(work);
      yield* sql`UPDATE review_monitor_work SET state = ${work.state}, review_id = ${work.reviewId}, snapshot_id = ${work.snapshotId}, body = ${body} WHERE id = ${work.id}`;
    }).pipe(Effect.mapError(mapError));

  const principalFor = (record: C.MonitorRecord): C.ReviewPrincipal => ({
    id: `monitor:${record.id}`,
    repositories: [record.repositoryId],
    scopes: ["create", "cancel", "read"],
  });

  const inputFor = (record: C.MonitorRecord): C.CreateReviewInput => ({
    repositoryId: record.repositoryId,
    mode: "automatic",
    input: { kind: "saved", baseRef: record.baseRef },
    profileId: record.profileId,
    profileVersion: record.profileVersion,
    requirements: record.requirements,
    exclusions: record.exclusions,
    limits: AUTOMATIC_LIMITS,
    targetProfileId: null,
  });

  const capture = (id: C.MonitorId) =>
    Effect.gen(function* () {
      const record = yield* readMonitor(id);
      if (!record || record.state !== "enabled") return;
      const work = yield* pending(id);
      if (!work) return;
      const attempt = { ...work, attempts: work.attempts + 1 };
      const captured = yield* snapshots
        .capture(
          record.repositoryId,
          { kind: "saved", baseRef: record.baseRef },
          record.requirements,
          record.exclusions,
        )
        .pipe(Effect.result);
      if (captured._tag === "Failure") {
        // Unstable or missing input never authorizes paid work. The attempt remains visible.
        yield* writeWork({ ...attempt, state: "interrupted" });
        return;
      }
      const previous = record.lastSnapshotId ? yield* readSnapshot(record.lastSnapshotId) : null;
      const selection = selector.select(previous, captured.success.snapshot, work.reason);
      if (
        work.reason === "base" ||
        (previous && previous.baseCommit !== captured.success.snapshot.baseCommit)
      )
        yield* scheduler.cancelMonitor(record.id, "superseded");
      const updated = { ...record, lastSnapshotId: captured.success.snapshot.id };
      yield* writeMonitor(updated);
      const running: C.MonitorPendingWork = {
        ...attempt,
        state: "running",
        snapshotId: captured.success.snapshot.id,
        selection,
      };
      yield* writeWork(running);
      yield* scheduler.enqueue({
        id: running.id,
        monitorId: record.id,
        repositoryId: record.repositoryId,
        mode: "automatic",
        baseRef: record.baseRef,
        input: inputFor(updated),
        principal: principalFor(updated),
        onStarted: (job) => writeWork({ ...running, reviewId: job.id }).pipe(Effect.asVoid),
      });
    });

  const startWatch = (record: C.MonitorRecord) =>
    Effect.gen(function* () {
      const root = yield* roots.get(record.repositoryId);
      yield* watcher.watch(record.id, root, capture(record.id));
    });

  // Recovery is explicit: an interrupted server leaves every monitor paused until a user resumes it,
  // and unfinished pending work becomes interrupted instead of being dispatched again.
  const recover = Effect.gen(function* () {
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_monitors WHERE state = 'enabled'`;
    for (const row of rows) {
      const record = yield* parse(C.MonitorRecord, row.body);
      yield* writeMonitor({ ...record, state: "paused" });
    }
    yield* sql`UPDATE review_monitor_work SET state = 'interrupted' WHERE state IN ('pending','running')`;
  }).pipe(Effect.mapError(mapError));
  yield* recover;

  const create = (raw: C.MonitorConfig, rawPrincipal: C.ReviewPrincipal) =>
    Effect.gen(function* () {
      const config = yield* decodeMonitorConfig(raw).pipe(
        Effect.mapError(() => error("INVALID_INPUT", "The monitor configuration is invalid.")),
      );
      const principal = yield* decodePrincipalSchema(rawPrincipal).pipe(
        Effect.mapError(() => error("INVALID_INPUT", "The principal is invalid.")),
      );
      if (!admin(principal, config.repositoryId)) return yield* forbidden();
      const rows = yield* sql<{
        body: string;
      }>`SELECT body FROM review_monitors WHERE repository_id = ${config.repositoryId} AND state = 'enabled'`;
      for (const row of rows) {
        const existing = yield* parse(C.MonitorRecord, row.body);
        if (existing.profileId === config.profileId)
          return yield* error("MONITOR_EXISTS", "An enabled monitor already covers this profile.");
      }
      const record: C.MonitorRecord = {
        ...config,
        id: monitorId(`monitor-${NodeCrypto.randomUUID()}`),
        state: "enabled",
        lastSnapshotId: null,
      };
      yield* sql`INSERT INTO review_monitors (id, repository_id, state, body) VALUES (${record.id}, ${record.repositoryId}, ${record.state}, ${JSON.stringify(record)})`;
      yield* startWatch(record);
      return record;
    }).pipe(Effect.mapError(mapError));

  const inspect = (raw: C.MonitorId, principal: C.ReviewPrincipal) =>
    Effect.gen(function* () {
      const id = monitorId(raw);
      const record = yield* readMonitor(id);
      if (!record) return yield* error("NOT_FOUND", "The monitor does not exist.");
      if (!authorized(principal, record.repositoryId, "read")) return yield* forbidden();
      return record;
    }).pipe(Effect.mapError(mapError));

  const list = (rawPrincipal: C.ReviewPrincipal, repositoryId?: string) =>
    Effect.gen(function* () {
      const principal = yield* decodePrincipalSchema(rawPrincipal).pipe(
        Effect.mapError(() => error("INVALID_INPUT", "The principal is invalid.")),
      );
      if (repositoryId !== undefined && !authorized(principal, repositoryId, "read"))
        return yield* forbidden();
      const rows =
        repositoryId === undefined
          ? yield* sql<{
              body: string;
            }>`SELECT body FROM review_monitors ORDER BY repository_id, id`
          : yield* sql<{
              body: string;
            }>`SELECT body FROM review_monitors WHERE repository_id = ${repositoryId} ORDER BY id`;
      const records = yield* Effect.forEach(rows, (row) => parse(C.MonitorRecord, row.body));
      return records.filter((record) => authorized(principal, record.repositoryId, "read"));
    }).pipe(Effect.mapError(mapError));

  const pause = (raw: C.MonitorId, principal: C.ReviewPrincipal) =>
    Effect.gen(function* () {
      const id = monitorId(raw);
      const record = yield* readMonitor(id);
      if (!record) return yield* error("NOT_FOUND", "The monitor does not exist.");
      if (!admin(principal, record.repositoryId)) return yield* forbidden();
      const paused: C.MonitorRecord = { ...record, state: "paused" };
      yield* writeMonitor(paused);
      yield* watcher.stop(id);
      yield* scheduler.cancelMonitor(id, "monitor-paused");
      const work = yield* pending(id);
      if (work) yield* writeWork({ ...work, state: "cancelled" });
      return paused;
    }).pipe(Effect.mapError(mapError));

  const resume = (raw: C.MonitorId, principal: C.ReviewPrincipal) =>
    Effect.gen(function* () {
      const id = monitorId(raw);
      const record = yield* readMonitor(id);
      if (!record) return yield* error("NOT_FOUND", "The monitor does not exist.");
      if (!admin(principal, record.repositoryId)) return yield* forbidden();
      const enabled: C.MonitorRecord = { ...record, state: "enabled" };
      yield* writeMonitor(enabled);
      yield* startWatch(enabled);
      // Resume captures current inputs before considering new work.
      yield* observe(id, "base");
      return enabled;
    }).pipe(Effect.mapError(mapError));

  const remove = (raw: C.MonitorId, principal: C.ReviewPrincipal) =>
    Effect.gen(function* () {
      const id = monitorId(raw);
      const record = yield* readMonitor(id);
      if (!record) return yield* error("NOT_FOUND", "The monitor does not exist.");
      if (!admin(principal, record.repositoryId)) return yield* forbidden();
      yield* watcher.stop(id);
      yield* scheduler.cancelMonitor(id, "monitor-removed");
      yield* sql`DELETE FROM review_monitor_work WHERE monitor_id = ${id}`;
      yield* sql`DELETE FROM review_monitors WHERE id = ${id}`;
    }).pipe(Effect.mapError(mapError));

  const observe = (raw: C.MonitorId, rawReason: C.MonitorReason) =>
    Effect.gen(function* () {
      const id = monitorId(raw);
      const reason = reasonSchema(rawReason);
      const record = yield* readMonitor(id);
      if (!record) return yield* error("NOT_FOUND", "The monitor does not exist.");
      if (record.state !== "enabled") return null;
      const coalesced = yield* pending(id);
      if (coalesced) {
        yield* watcher.observe(id, reason);
        return coalesced.id;
      }
      const now = new Date().toISOString();
      const work: C.MonitorPendingWork = {
        id: workId(`work-${NodeCrypto.randomUUID()}`),
        monitorId: id,
        reason,
        state: "pending",
        baseRef: record.baseRef,
        snapshotId: null,
        reviewId: null,
        selection: emptySelection,
        attempts: 0,
        createdAt: now,
      };
      yield* sql`INSERT INTO review_monitor_work (id, monitor_id, reason, state, review_id, snapshot_id, body) VALUES (${work.id}, ${work.monitorId}, ${work.reason}, ${work.state}, ${work.reviewId}, ${work.snapshotId}, ${JSON.stringify(work)})`;
      yield* watcher.observe(id, reason);
      return work.id;
    }).pipe(Effect.mapError(mapError));

  const repositoryOf = (raw: C.MonitorId) =>
    Effect.gen(function* () {
      const record = yield* readMonitor(monitorId(raw));
      if (!record) return yield* error("NOT_FOUND", "The monitor does not exist.");
      return record.repositoryId;
    }).pipe(Effect.mapError(mapError));

  return MonitorService.of({ create, list, inspect, pause, resume, remove, observe, repositoryOf });
});

export const layer = Layer.effect(MonitorService, make);
