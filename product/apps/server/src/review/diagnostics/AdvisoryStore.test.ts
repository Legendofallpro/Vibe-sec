import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Layer } from "effect";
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
