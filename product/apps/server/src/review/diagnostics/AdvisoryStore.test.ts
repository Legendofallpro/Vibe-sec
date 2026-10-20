import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Fiber, Layer } from "effect";
import * as Advisory from "./AdvisoryStore.ts";

const hash = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

it.effect("new_advisory_digest_emits_input_event", () => {
  let payload: Uint8Array | null = Buffer.from("advisory-database-v1");
  let downloads = 0;
  return Effect.gen(function* () {
    const store = yield* Advisory.AdvisoryStore;
    const first = yield* store.refresh(Advisory.OSV_NPM_SOURCE);
    const firstDigest = hash(Buffer.from("advisory-database-v1"));
    expect(first.error).toBeNull();
    expect(first.digest).toBe(firstDigest);
    expect(first.refreshedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(first.event).toEqual({
      sourceId: Advisory.OSV_NPM_SOURCE,
      previousDigest: null,
      digest: firstDigest,
      refreshedAt: first.refreshedAt,
    });
    expect(downloads).toBe(1);

    const repeat = yield* store.refresh(Advisory.OSV_NPM_SOURCE);
    expect(repeat.digest).toBe(firstDigest);
    expect(repeat.error).toBeNull();
    expect(repeat.event).toBeNull();

    payload = Buffer.from("advisory-database-v2");
    const changed = yield* store.refresh(Advisory.OSV_NPM_SOURCE);
    const nextDigest = hash(payload);
    expect(changed.digest).toBe(nextDigest);
    expect(changed.event).toEqual({
      sourceId: Advisory.OSV_NPM_SOURCE,
      previousDigest: firstDigest,
      digest: nextDigest,
      refreshedAt: changed.refreshedAt,
    });

    payload = null;
    const failed = yield* store.refresh(Advisory.OSV_NPM_SOURCE);
    expect(failed.digest).toBe(nextDigest);
    expect(failed.error).toMatch(/download/i);
    expect(failed.event).toBeNull();

    const unknown = yield* store.refresh("not-a-source");
    expect(unknown.digest).toBe(nextDigest);
    expect(unknown.event).toBeNull();
    expect(unknown.error).toMatch(/source/i);
    expect(downloads).toBe(4);
  }).pipe(
    Effect.provide(
      Advisory.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Advisory.memoryCacheLayer,
            Layer.succeed(Advisory.AdvisoryDownload, {
              fetch: (sourceId) =>
                Effect.gen(function* () {
                  if (sourceId !== Advisory.OSV_NPM_SOURCE) {
                    return yield* new C.ReviewError({
                      code: "ADVISORY_SOURCE",
                      message: "Unexpected advisory source.",
                      field: null,
                      retry: "none",
                    });
                  }
                  downloads += 1;
                  if (!payload) {
                    return yield* new C.ReviewError({
                      code: "ADVISORY_DOWNLOAD",
                      message: "Advisory download failed.",
                      field: null,
                      retry: "none",
                    });
                  }
                  return payload;
                }),
            }),
          ),
        ),
      ),
    ),
  );
});

const disposableRoot = () => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "vibe-sec-advisory-"));

it.effect("corrupt_advisory_bytes_are_not_a_usable_digest", () =>
  Effect.promise(() => disposableRoot()).pipe(
    Effect.flatMap((root) =>
      Effect.gen(function* () {
        const zip = NodePath.join(root, "osv-scanner", "npm", "all.zip");
        yield* Effect.promise(() => NodeFSP.mkdir(NodePath.dirname(zip), { recursive: true }));
        yield* Effect.promise(() => NodeFSP.writeFile(zip, Buffer.from("actual-bytes")));
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            NodePath.join(root, "osv-npm.json"),
            JSON.stringify({
              digest: "a".repeat(64),
              refreshedAt: "2026-10-20T00:00:00.000Z",
            }),
          ),
        );
        const read = yield* (yield* Advisory.AdvisoryCache).read(Advisory.OSV_NPM_SOURCE);
        expect(read.digest).toBeNull();
      }).pipe(
        Effect.provide(Advisory.filesystemCacheLayer(root)),
        Effect.ensuring(Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }))),
      ),
    ),
  ),
);

it.effect("failed_refresh_keeps_the_previous_advisory_generation", () =>
  Effect.promise(() => disposableRoot()).pipe(
    Effect.flatMap((root) => {
      let payload: Uint8Array | null = Buffer.from("generation-one");
      return Effect.gen(function* () {
        const store = yield* Advisory.AdvisoryStore;
        const first = yield* store.refresh(Advisory.OSV_NPM_SOURCE);
        const firstDigest = hash(Buffer.from("generation-one"));
        expect(first.digest).toBe(firstDigest);
        expect(first.event?.digest).toBe(firstDigest);
        payload = null;
        const failed = yield* store.refresh(Advisory.OSV_NPM_SOURCE);
        expect(failed.digest).toBe(firstDigest);
        expect(failed.event).toBeNull();
        expect(failed.error).toMatch(/download/i);
        const zip = NodePath.join(root, "osv-scanner", "npm", "all.zip");
        const bytes = yield* Effect.promise(() => NodeFSP.readFile(zip));
        expect(hash(bytes)).toBe(firstDigest);
      }).pipe(
        Effect.provide(
          Advisory.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Advisory.filesystemCacheLayer(root),
                Layer.succeed(Advisory.AdvisoryDownload, {
                  fetch: () =>
                    payload
                      ? Effect.succeed(payload)
                      : Effect.fail(
                          new C.ReviewError({
                            code: "ADVISORY_DOWNLOAD",
                            message: "Advisory download failed.",
                            field: null,
                            retry: "none",
                          }),
                        ),
                }),
              ),
            ),
          ),
        ),
        Effect.ensuring(Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }))),
      );
    }),
  ),
);

it.effect("advisory_read_during_refresh_sees_the_previous_generation", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const cacheLayer = Advisory.memoryCacheLayer;
    return yield* Effect.gen(function* () {
      const cache = yield* Advisory.AdvisoryCache;
      const store = yield* Advisory.AdvisoryStore;
      const refreshing = yield* Effect.forkChild(store.refresh(Advisory.OSV_NPM_SOURCE));
      yield* Deferred.await(started);
      const during = yield* cache.read(Advisory.OSV_NPM_SOURCE);
      expect(during.digest).toBeNull();
      yield* Deferred.succeed(release, undefined);
      const finished = yield* Fiber.join(refreshing);
      expect(finished.event).not.toBeNull();
      expect((yield* cache.read(Advisory.OSV_NPM_SOURCE)).digest).toBe(
        hash(Buffer.from("generation-next")),
      );
    }).pipe(
      Effect.provide(
        Layer.merge(
          cacheLayer,
          Advisory.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                cacheLayer,
                Layer.succeed(Advisory.AdvisoryDownload, {
                  fetch: () =>
                    Effect.gen(function* () {
                      yield* Deferred.succeed(started, undefined);
                      yield* Deferred.await(release);
                      return Buffer.from("generation-next");
                    }),
                }),
              ),
            ),
          ),
        ),
      ),
    );
  }),
);
