import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Clock, Context, Effect, Layer, Schedule, Schema, Semaphore } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Store from "../ReviewStore.ts";
import * as Source from "../SourceAccess.ts";
import * as Containers from "../worker/ContainerController.ts";
import * as Preparation from "../worker/DependencyPreparation.ts";
import * as Result from "../worker/VitestResult.ts";

export const targetError = () =>
  new C.ReviewError({
    code: "TARGET_DENIED",
    message: "The registered target is unavailable or outside scope.",
    field: null,
    retry: "none",
  });
export const targetDigest = (value: string | Uint8Array) =>
  `sha256:${NodeCrypto.createHash("sha256").update(value).digest("hex")}`;
/** Trusted backend configuration only: no transport or model may supply commands or credentials. */
export class TargetRegistry extends Context.Service<
  TargetRegistry,
  {
    readonly get: (profileId: string) => Effect.Effect<
      {
        readonly profile: C.TargetProfile;
        readonly port: number;
        readonly seedDigest: string;
        readonly repositoryId: string;
      },
      C.ReviewError
    >;
    readonly command: (id: string) => Effect.Effect<ReadonlyArray<string>, C.ReviewError>;
    readonly account: (
      ref: string,
    ) => Effect.Effect<
      { readonly actorId: string; readonly headers: Readonly<Record<string, string>> },
      C.ReviewError
    >;
  }
>()("t3/review/security/TargetService/TargetRegistry") {}
export interface TargetAuthority {
  readonly instance: C.TargetInstance;
  readonly profile: C.TargetProfile;
  readonly handle: string;
  readonly environment: C.JsonObject | null;
  readonly deadline: number;
  readonly activeReproductionAccepted: boolean;
  readonly reviewState: "complete" | "partial";
}
export class TargetService extends Context.Service<
  TargetService,
  {
    readonly start: (
      snapshotId: C.SnapshotId,
      profileId: string,
    ) => Effect.Effect<C.TargetInstance, C.ReviewError>;
    readonly reset: (targetId: C.TargetId) => Effect.Effect<C.TargetInstance, C.ReviewError>;
    readonly stop: (targetId: C.TargetId) => Effect.Effect<void, C.ReviewError>;
    readonly get: (targetId: C.TargetId) => Effect.Effect<TargetAuthority, C.ReviewError>;
    readonly withTarget: <A, E, R>(
      targetId: C.TargetId,
      effect: (target: TargetAuthority) => Effect.Effect<A, E, R>,
      signal: AbortSignal,
    ) => Effect.Effect<A, E | C.ReviewError, R>;
  }
>()("t3/review/security/TargetService") {}
const decodeProfile = Schema.decodeUnknownEffect(C.TargetProfile, { onExcessProperty: "error" });
const decodeSource = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({ path: Schema.String, text: Schema.String }),
    Schema.Struct({ path: Schema.String, encoding: Schema.Literal("base64"), data: Schema.String }),
  ]),
);
const encodeInstance = Schema.encodeSync(Schema.fromJsonString(C.TargetInstance));
const encodeProfile = Schema.encodeSync(Schema.fromJsonString(C.TargetProfile));
const make = Effect.gen(function* () {
  const serviceScope = yield* Effect.scope;
  const sql = yield* SqlClient.SqlClient;
  const persist = (instance: C.TargetInstance) =>
    sql`INSERT INTO review_target_instances (id,snapshot_id,body) VALUES (${instance.id},${instance.snapshotId},${encodeInstance(instance)}) ON CONFLICT(id) DO UPDATE SET body=excluded.body`.pipe(
      Effect.mapError(targetError),
    );
  const store = yield* Store.ReviewStore;
  const source = yield* Source.SourceAccess;
  const registry = yield* TargetRegistry;
  const containers = yield* Containers.ContainerController;
  const runtime = yield* Containers.HttpTargetController;
  const prep = yield* Preparation.DependencyPreparation;
  const capacity = yield* Containers.ExecutionCapacity;
  const locks = new Map<C.TargetId, Semaphore.Semaphore>();
  const locked = <A, E, R>(id: C.TargetId, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend<A, E | C.ReviewError, R>(() => {
      const lock = locks.get(id);
      return lock ? lock.withPermit(effect) : Effect.fail(targetError());
    });
  const targets = new Map<
    C.TargetId,
    {
      instance: C.TargetInstance;
      profile: C.TargetProfile;
      handle: string;
      workspace: string;
      lease: string;
      reset: ReadonlyArray<string>;
      environment: C.JsonObject | null;
      deadline: number;
    }
  >();
  const get = Effect.fn("TargetService.get")(function* (id: C.TargetId) {
    const target = targets.get(id);
    if (!target) return yield* targetError();
    const accepted =
      target.instance.resetStatus === "ok" &&
      target.instance.buildStatus === "match" &&
      (yield* Clock.currentTimeMillis) < target.deadline;
    return {
      instance: { ...target.instance },
      profile: target.profile,
      handle: target.handle,
      environment: target.environment,
      deadline: target.deadline,
      activeReproductionAccepted: accepted,
      reviewState: accepted ? ("complete" as const) : ("partial" as const),
    };
  });
  const reset = Effect.fn("TargetService.reset")(function* (id: C.TargetId) {
    const target = targets.get(id);
    if (!target) return yield* targetError();
    target.instance = { ...target.instance, resetStatus: "unknown" };
    yield* persist(target.instance);
    yield* sql`INSERT INTO review_target_resets (target_id,body) VALUES (${id},${encodeInstance(target.instance)})`.pipe(
      Effect.mapError(targetError),
    );
    const result = yield* Effect.result(runtime.reset(target.handle, target.reset));
    target.instance = {
      ...target.instance,
      resetStatus:
        result._tag === "Success" && result.success === target.instance.seedDigest
          ? "ok"
          : "failed",
    };
    yield* persist(target.instance);
    yield* sql`INSERT INTO review_target_resets (target_id,body) VALUES (${id},${encodeInstance(target.instance)})`.pipe(
      Effect.mapError(targetError),
    );
    return { ...target.instance };
  });
  const start = Effect.fn("TargetService.start")(function* (
    snapshotId: C.SnapshotId,
    profileId: string,
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + 900000;
    const registration = yield* registry.get(profileId);
    const profile = structuredClone(
      yield* decodeProfile(registration.profile).pipe(Effect.mapError(targetError)),
    );
    if (profile.id !== profileId || !/^sha256:[a-f0-9]{64}$/.test(registration.seedDigest))
      return yield* targetError();
    yield* sql`INSERT INTO review_target_profiles (id,body) VALUES (${profile.id},${encodeProfile(profile)}) ON CONFLICT(id) DO UPDATE SET body=excluded.body`.pipe(
      Effect.mapError(targetError),
    );
    const snapshot = yield* store.getSnapshot(snapshotId);
    if (!snapshot || snapshot.repositoryId !== registration.repositoryId)
      return yield* targetError();
    const startCommand = yield* registry.command(profile.startCommandId);
    const resetCommand = yield* registry.command(profile.resetCommandId);
    for (const command of [startCommand, resetCommand])
      if (command[0] !== "node" || command.length > 32 || command.some((arg) => arg.includes("\0")))
        return yield* targetError();
    const files: Containers.WorkerFile[] = [];
    let size = 0;
    if (new Set(snapshot.files.map((file) => file.path)).size !== snapshot.files.length)
      return yield* targetError();
    for (const entry of snapshot.files) {
      if (
        (entry.mode & 0o170000) !== (entry.kind === "file" ? 0o100000 : 0o120000) ||
        entry.path
          .split("/")
          .some((part) =>
            /^(?:\.|\.\.|\.git|\.env.*|\.npmrc|\.aws|\.codex|\.claude|\.agents|node_modules)$/i.test(
              part,
            ),
          ) ||
        /[\\\0:]/.test(entry.path) ||
        entry.path.startsWith("/")
      )
        return yield* targetError();
      const artifact = yield* source.read(snapshotId, entry.path);
      const content = yield* decodeSource(artifact.content).pipe(Effect.mapError(targetError));
      const bytes =
        "text" in content ? Buffer.from(content.text) : Buffer.from(content.data, "base64");
      size += bytes.length;
      if (
        artifact.snapshotId !== snapshotId ||
        artifact.kind !== "source" ||
        artifact.reviewId !== null ||
        content.path !== entry.path ||
        targetDigest(bytes) !== `sha256:${entry.digest}` ||
        size > 64 * 1024 * 1024
      )
        return yield* targetError();
      files.push({ ...entry, bytes });
    }
    const plan = yield* prep.plan(snapshot.repositoryId, files);
    let transferred = false;
    let lease: string | undefined;
    let handle: string | undefined;
    let uncertain = false;
    const workspace = yield* Effect.acquireRelease(
      containers.provision(files, plan, {
        reviewId: C.ReviewId.make(`target-${NodeCrypto.randomUUID()}`),
        files: [],
        sourcePath: "",
        deadline: (yield* Clock.currentTimeMillis) + 300000,
      }),
      (workspace) =>
        Effect.gen(function* () {
          if (transferred || uncertain) return;
          if (handle) yield* runtime.stop(handle);
          yield* containers.discard(workspace.id);
          if (lease) yield* capacity.releaseContainer(lease);
        }).pipe(Effect.orDie),
    );
    const built = yield* Effect.result(prep.prepare(workspace, 300000, yield* Effect.abortSignal));
    if (built._tag === "Failure") {
      return yield* built.failure;
    }
    const buildDigest = targetDigest(Result.canonicalJson(snapshot.files));
    const valid =
      built.success.termination === "exited" &&
      built.success.exitCode === 0 &&
      !!built.success.result &&
      !built.success.result.truncated &&
      Result.completionLimit(
        built.success,
        buildDigest.slice(7),
        targetDigest(Result.canonicalJson([])).slice(7),
      ) === null;
    // Hold both slots atomically. A second target cannot deadlock holding one slot each.
    yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        lease = yield* restore(capacity.acquireContainer(2));
      }),
    );
    const launched = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const result = yield* Effect.result(
          runtime.start(workspace.id, startCommand, registration.port, lease!),
        );
        if (result._tag === "Success") handle = result.success.handle;
        else uncertain = result.failure.retry === "uncertain";
        return result;
      }),
    );
    if (launched._tag === "Failure") {
      uncertain = launched.failure.retry === "uncertain";
      return yield* launched.failure;
    }
    const id = C.TargetId.make(`target-${NodeCrypto.randomUUID()}`);
    const instance: C.TargetInstance = {
      id,
      snapshotId,
      buildDigest,
      configDigest: targetDigest(
        Result.canonicalJson({
          profile,
          port: registration.port,
          snapshotConfig: snapshot.configDigest,
          startCommand,
          resetCommand,
          plan,
          environment: built.success.environment,
        }),
      ),
      seedDigest: registration.seedDigest,
      endpoint: launched.success.endpoint,
      resetStatus: "unknown",
      buildStatus: valid ? "match" : "mismatch",
    };
    locks.set(id, Semaphore.makeUnsafe(1));
    targets.set(id, {
      instance,
      profile,
      handle: launched.success.handle,
      workspace: workspace.id,
      lease: lease!,
      reset: resetCommand,
      environment: built.success.environment,
      deadline,
    });
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* Effect.forkIn(
          Effect.sleep(Math.max(0, deadline - (yield* Clock.currentTimeMillis))).pipe(
            Effect.andThen(
              Effect.suspend(() => (targets.has(id) ? locked(id, stop(id)) : Effect.void)),
            ),
            Effect.orDie,
          ),
          serviceScope,
        );
        transferred = true;
      }),
    );
    yield* persist(instance);
    yield* reset(id);
    const readiness = Effect.gen(function* () {
      const response = yield* runtime.request(
        launched.success.handle,
        { url: new URL(profile.readinessPath, instance.endpoint).href, method: "GET", headers: {} },
        yield* Effect.abortSignal,
      );
      if (response.status !== 200) return yield* targetError();
    }).pipe(
      Effect.retry({ times: 9, schedule: Schedule.spaced("100 millis") }),
      Effect.timeout(60000),
    );
    const ready = yield* Effect.result(readiness);
    if (ready._tag === "Failure")
      targets.get(id)!.instance = { ...targets.get(id)!.instance, buildStatus: "unknown" };
    yield* persist(targets.get(id)!.instance);
    return { ...targets.get(id)!.instance };
  }, Effect.scoped);
  const stop = Effect.fn("TargetService.stop")(function* (id: C.TargetId) {
    const target = targets.get(id);
    if (!target) return yield* targetError();
    target.instance = { ...target.instance, resetStatus: "unknown" };
    yield* persist(target.instance);
    yield* runtime.stop(target.handle);
    yield* containers.discard(target.workspace);
    yield* capacity.releaseContainer(target.lease);
    targets.delete(id);
    locks.delete(id);
  });
  yield* Effect.addFinalizer(() =>
    Effect.forEach([...targets.keys()], (id) => locked(id, stop(id)).pipe(Effect.orDie), {
      discard: true,
    }),
  );
  return TargetService.of({
    get,
    start: (snapshotId, profileId) =>
      start(snapshotId, profileId).pipe(
        Effect.timeout(900000),
        Effect.mapError((cause) => (cause._tag === "TimeoutError" ? targetError() : cause)),
      ),
    reset: (id) => locked(id, reset(id)),
    stop: (id) => locked(id, stop(id)),
    withTarget: (id, effect, signal) =>
      locked(
        id,
        Effect.gen(function* () {
          if (!signal.aborted) yield* reset(id);
          return yield* Effect.flatMap(get(id), effect);
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              const target = targets.get(id);
              if (target) {
                target.instance = { ...target.instance, resetStatus: "unknown" };
                yield* persist(target.instance).pipe(Effect.orDie);
              }
            }),
          ),
        ),
      ),
  });
});
export const layer = Layer.effect(TargetService, make);
