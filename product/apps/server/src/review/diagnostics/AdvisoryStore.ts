import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Option, Schema } from "effect";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http";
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

const MetaFile = Schema.Struct({
  sourceId: Schema.optionalKey(Schema.String),
  digest: Schema.optionalKey(Schema.String),
  refreshedAt: Schema.optionalKey(Schema.String),
});
const decodeMeta = Schema.decodeUnknownEffect(Schema.fromJsonString(MetaFile));
const encodeMeta = Schema.encodeSync(Schema.fromJsonString(MetaFile));

/** On disk the zip is `osv-scanner/npm/all.zip`. The container mounts that directory at `$HOME/.cache/osv-scalibr`. */
export const filesystemCacheLayer = (root: string) =>
  Layer.effect(
    AdvisoryCache,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const meta = path.join(root, "osv-npm.json");
      const zip = path.join(root, "osv-scanner", "npm", "all.zip");
      const recordedDigest = Effect.gen(function* () {
        const parsed = yield* decodeMeta(yield* fs.readFileString(meta)).pipe(Effect.option);
        return Option.isSome(parsed) && typeof parsed.value.digest === "string"
          ? parsed.value.digest
          : null;
      }).pipe(Effect.orElseSucceed(() => null));
      return AdvisoryCache.of({
        read: (sourceId) =>
          Effect.gen(function* () {
            if (sourceId !== OSV_NPM_SOURCE) return { digest: null, refreshedAt: null };
            const parsed = yield* decodeMeta(yield* fs.readFileString(meta));
            const bytes = yield* fs.readFile(zip);
            // The metadata digest is only usable when it matches the zip bytes.
            if (parsed.digest === undefined || hash(bytes) !== parsed.digest)
              return { digest: null, refreshedAt: null };
            return { digest: parsed.digest, refreshedAt: parsed.refreshedAt ?? null };
          }).pipe(Effect.orElseSucceed(() => ({ digest: null, refreshedAt: null }))),
        commit: (sourceId, bytes, refreshedAt) =>
          Effect.gen(function* () {
            if (sourceId !== OSV_NPM_SOURCE) return yield* unavailable("Unsupported advisory source.");
            const previousDigest = yield* recordedDigest;
            const digest = hash(bytes);
            const temporary = `${zip}.${digest}.partial`;
            yield* fs.makeDirectory(path.dirname(zip), { recursive: true });
            yield* fs.writeFile(temporary, bytes);
            yield* fs.rename(temporary, zip);
            yield* fs.writeFileString(
              meta,
              encodeMeta({ sourceId, digest, refreshedAt }),
            );
            return { digest, previousDigest, refreshedAt };
          }).pipe(
            Effect.mapError((cause) =>
              isReviewError(cause) ? cause : unavailable("The advisory database could not be stored."),
            ),
          ),
      });
    }),
  ).pipe(Layer.provide(NodeServices.layer));

/** Network is allowed here and nowhere in a scan. */
export const npmDatabaseDownloadLayer = Layer.effect(
  AdvisoryDownload,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    return AdvisoryDownload.of({
      fetch: (sourceId) =>
        Effect.gen(function* () {
          if (sourceId !== OSV_NPM_SOURCE) return yield* unavailable("Unsupported advisory source.");
          const response = yield* http
            .execute(HttpClientRequest.get(OSV_NPM_DATABASE_URL))
            .pipe(
              Effect.flatMap(HttpClientResponse.filterStatusOk),
              Effect.mapError(() => unavailable("Advisory download failed.")),
            );
          const bytes = yield* response.arrayBuffer.pipe(
            Effect.mapError(() => unavailable("Advisory download failed.")),
          );
          return new Uint8Array(bytes);
        }),
    });
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
