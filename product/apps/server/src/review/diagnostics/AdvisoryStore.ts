import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema } from "effect";
import * as DateTime from "effect/DateTime";
import type * as D from "../../../../../packages/contracts/src/review/diagnostics.ts";

export const OSV_NPM_SOURCE = "osv-npm";
/** Official OSV npm database. Refresh downloads this. Scans never do. */
export const OSV_NPM_DATABASE_URL =
  "https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip";

export class AdvisoryCache extends Context.Service<
  AdvisoryCache,
  {
    readonly read: (
      sourceId: string,
    ) => Effect.Effect<
      { readonly digest: string | null; readonly refreshedAt: string | null },
      C.ReviewError
    >;
    readonly commit: (
      sourceId: string,
      bytes: Uint8Array,
      refreshedAt: string,
    ) => Effect.Effect<
      {
        readonly digest: string;
        readonly previousDigest: string | null;
        readonly refreshedAt: string;
      },
      C.ReviewError
    >;
  }
>()("t3/review/diagnostics/AdvisoryStore/AdvisoryCache") {}

export class AdvisoryDownload extends Context.Service<
  AdvisoryDownload,
  {
    readonly fetch: (sourceId: string) => Effect.Effect<Uint8Array, C.ReviewError>;
  }
>()("t3/review/diagnostics/AdvisoryStore/AdvisoryDownload") {}

export class AdvisoryStore extends Context.Service<
  AdvisoryStore,
  {
    readonly refresh: (sourceId: string) => Effect.Effect<D.AdvisoryRefreshResult, C.ReviewError>;
  }
>()("t3/review/diagnostics/AdvisoryStore") {}

const isReviewError = Schema.is(C.ReviewError);
const unavailable = (message: string) =>
  new C.ReviewError({ code: "ADVISORY_UNAVAILABLE", message, field: null, retry: "none" });
const hash = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

/**
 * Download the npm advisory database and remember its digest.
 * A failed download keeps the previous cache, reports `error`, and emits no event.
 * An event is returned only when the digest actually changes.
 */
const make = Effect.gen(function* () {
  const cache = yield* AdvisoryCache;
  const download = yield* AdvisoryDownload;
  const refresh = (sourceId: string) =>
    Effect.gen(function* () {
      const current = yield* cache.read(OSV_NPM_SOURCE);
      if (sourceId !== OSV_NPM_SOURCE)
        return {
          digest: current.digest,
          refreshedAt: current.refreshedAt,
          error: "Unsupported advisory source.",
          event: null,
        };
      const fetched = yield* Effect.result(download.fetch(sourceId));
      if (fetched._tag === "Failure") {
        const message = isReviewError(fetched.failure)
          ? fetched.failure.message
          : "Advisory download failed.";
        return {
          digest: current.digest,
          refreshedAt: current.refreshedAt,
          error: message,
          event: null,
        };
      }
      const refreshedAt = DateTime.formatIso(yield* DateTime.now);
      const committed = yield* cache.commit(sourceId, fetched.success, refreshedAt);
      const event =
        committed.digest === committed.previousDigest
          ? null
          : {
              sourceId,
              previousDigest: committed.previousDigest,
              digest: committed.digest,
              refreshedAt: committed.refreshedAt,
            };
      return {
        digest: committed.digest,
        refreshedAt: committed.refreshedAt,
        error: null,
        event,
      };
    });
  return AdvisoryStore.of({ refresh });
});
export const layer = Layer.effect(AdvisoryStore, make);

interface CachedDatabase {
  readonly digest: string;
  readonly refreshedAt: string;
  readonly bytes: Uint8Array;
}
export const memoryCacheLayer = Layer.effect(
  AdvisoryCache,
  Effect.sync(() => {
    const records = new Map<string, CachedDatabase>();
    return AdvisoryCache.of({
      read: (sourceId) =>
        Effect.sync(() => {
          const found = records.get(sourceId);
          return {
            digest: found?.digest ?? null,
            refreshedAt: found?.refreshedAt ?? null,
          };
        }),
      commit: (sourceId, bytes, refreshedAt) =>
        Effect.sync(() => {
          const previousDigest = records.get(sourceId)?.digest ?? null;
          const digest = hash(bytes);
          records.set(sourceId, { digest, refreshedAt, bytes });
          return { digest, previousDigest, refreshedAt };
        }),
    });
  }),
);

const metaPath = (root: string) => NodePath.join(root, "osv-npm.json");
const zipPath = (root: string) => NodePath.join(root, "osv-scanner", "npm", "all.zip");
/** Layout OSV-Scanner reads when `--local-db-path` points at `root`. */
export const filesystemCacheLayer = (root: string) =>
  Layer.effect(
    AdvisoryCache,
    Effect.sync(() =>
      AdvisoryCache.of({
        read: (sourceId) =>
          Effect.tryPromise({
            try: async () => {
              if (sourceId !== OSV_NPM_SOURCE) return { digest: null, refreshedAt: null };
              const raw = await NodeFSP.readFile(metaPath(root), "utf8");
              const parsed = JSON.parse(raw) as { digest?: unknown; refreshedAt?: unknown };
              const recorded = typeof parsed.digest === "string" ? parsed.digest : null;
              const bytes = await NodeFSP.readFile(zipPath(root));
              // The metadata digest is only usable when it matches the zip bytes.
              if (recorded === null || hash(bytes) !== recorded)
                return { digest: null, refreshedAt: null };
              return {
                digest: recorded,
                refreshedAt: typeof parsed.refreshedAt === "string" ? parsed.refreshedAt : null,
              };
            },
            catch: () => unavailable("The advisory database is missing."),
          }).pipe(Effect.orElseSucceed(() => ({ digest: null, refreshedAt: null }))),
        commit: (sourceId, bytes, refreshedAt) =>
          Effect.tryPromise({
            try: async () => {
              if (sourceId !== OSV_NPM_SOURCE) throw unavailable("Unsupported advisory source.");
              const destination = zipPath(root);
              await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
              const previous = await NodeFSP.readFile(metaPath(root), "utf8").then(
                (raw) => {
                  const parsed = JSON.parse(raw) as { digest?: unknown };
                  return typeof parsed.digest === "string" ? parsed.digest : null;
                },
                () => null,
              );
              const digest = hash(bytes);
              const temporary = `${destination}.${digest}.partial`;
              await NodeFSP.writeFile(temporary, bytes);
              await NodeFSP.rename(temporary, destination);
              await NodeFSP.writeFile(
                metaPath(root),
                JSON.stringify({ sourceId, digest, refreshedAt }),
              );
              return { digest, previousDigest: previous, refreshedAt };
            },
            catch: (cause) =>
              isReviewError(cause)
                ? cause
                : unavailable("The advisory database could not be stored."),
          }),
      }),
    ),
  );

const downloadNpmDatabase = async (sourceId: string): Promise<Uint8Array> => {
  if (sourceId !== OSV_NPM_SOURCE) throw new Error("Unsupported advisory source.");
  const response = await fetch(OSV_NPM_DATABASE_URL);
  if (!response.ok) throw new Error(`Advisory download failed: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};
/** Network is allowed here and nowhere in a scan. */
export const npmDatabaseDownloadLayer = Layer.succeed(AdvisoryDownload, {
  fetch: (sourceId) =>
    Effect.tryPromise({
      try: () => downloadNpmDatabase(sourceId),
      catch: (cause) =>
        unavailable(cause instanceof Error ? cause.message : "Advisory download failed."),
    }),
});
