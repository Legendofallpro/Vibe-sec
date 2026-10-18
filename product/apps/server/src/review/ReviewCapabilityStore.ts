import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import { ReviewError } from "../../../../packages/contracts/src/review/contracts.ts";
import { Context, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Key from "./ReviewCapabilityKey.ts";
import * as Result from "./worker/VitestResult.ts";

const error = (code = "CAPABILITY_STORAGE") =>
  new ReviewError({
    code,
    message: "Retained capability evidence is unavailable.",
    field: null,
    retry: "none",
  });
export class ReviewCapabilityStore extends Context.Service<
  ReviewCapabilityStore,
  {
    readonly appendEvidence: (record: C.CapabilityRecord) => Effect.Effect<void, ReviewError>;
    readonly listForKey: (
      keyDigest: string,
    ) => Effect.Effect<ReadonlyArray<C.CapabilityRecord>, ReviewError>;
  }
>()("t3/review/ReviewCapabilityStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const decode = Schema.decodeUnknownEffect(C.CapabilityRecord);
  const mapError = (cause: unknown) => (cause instanceof ReviewError ? cause : error());
  const agreement = Effect.fnUntraced(function* (record: C.CapabilityRecord) {
    const saved = yield* configuration.getConnection(record.key.connectionId);
    if (
      !saved ||
      Result.canonicalJson(yield* Key.deriveKey(saved.value, record.key.model, record.key.role)) !==
        Result.canonicalJson(record.key)
    )
      return yield* error("CAPABILITY_INVALID");
    const declared = Key.declaration(saved.value).advertised;
    if (
      !record.advertised.every((name) => declared.includes(name)) ||
      !record.observed.every((name) => record.advertised.includes(name))
    )
      return yield* error("CAPABILITY_INVALID");
  });
  const appendEvidence = Effect.fn("ReviewCapabilityStore.appendEvidence")(function* (
    input: C.CapabilityRecord,
  ) {
    const record = yield* decode(input).pipe(Effect.mapError(() => error("CAPABILITY_INVALID")));
    if (record.source === "live") return yield* error("CAPABILITY_LIVE_UNAVAILABLE");
    yield* agreement(record);
    const body = Result.canonicalJson(record);
    const digest = Key.keyDigest(record.key);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const existing = yield* sql<{
          body: string;
          key_digest: string;
        }>`SELECT body, key_digest FROM review_connection_capabilities WHERE id = ${record.id}`;
        if (existing[0]) {
          if (existing[0].body !== body || existing[0].key_digest !== digest)
            return yield* error("CAPABILITY_CONFLICT");
          return;
        }
        yield* sql`INSERT INTO review_connection_capabilities (id, key_digest, body) VALUES (${record.id}, ${digest}, ${body})`;
      }),
    );
  }, Effect.mapError(mapError));
  const listForKey = Effect.fn("ReviewCapabilityStore.listForKey")(function* (digest: string) {
    if (!/^[a-f0-9]{64}$/.test(digest)) return yield* error("CAPABILITY_INVALID");
    const rows = yield* sql<{
      id: string;
      key_digest: string;
      body: string;
    }>`SELECT id, key_digest, body FROM review_connection_capabilities WHERE key_digest = ${digest} ORDER BY id LIMIT 513`;
    if (rows.length > 512) return yield* error("CAPABILITY_LIMIT");
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        if (Buffer.byteLength(row.body) > 65536) return yield* error();
        const raw = yield* Effect.try({
          try: () => JSON.parse(row.body) as unknown,
          catch: () => error(),
        });
        const record = yield* decode(raw).pipe(Effect.mapError(() => error()));
        if (row.id !== record.id || row.key_digest !== Key.keyDigest(record.key))
          return yield* error();
        yield* agreement(record).pipe(Effect.mapError(() => error()));
        return record;
      }),
    );
  }, Effect.mapError(mapError));
  return ReviewCapabilityStore.of({ appendEvidence, listForKey });
});
export const layer = Layer.effect(ReviewCapabilityStore, make);
