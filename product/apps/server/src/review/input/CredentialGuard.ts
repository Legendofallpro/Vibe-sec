import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Result from "../worker/VitestResult.ts";
import type { FinalizedProviderBody, SecretMaterial } from "./SecretPreparation.ts";

export interface GuardGeneration {
  readonly generationId: string;
  readonly vocabularyBytes: number;
}
export type GuardFinalizedBody = FinalizedProviderBody & GuardGeneration;
export interface CredentialGuardSession {
  readonly mask: (material: SecretMaterial) => Effect.Effect<
    {
      readonly bytes: Uint8Array;
      readonly spans: ReadonlyArray<C.SecretSpan>;
      readonly generationId: string;
      readonly vocabularyBytes: number;
    },
    C.ReviewError
  >;
  readonly registerSelected: (
    task: C.RoleTask,
    selectedConnectionId: C.ConnectionId,
    actualCredential: string,
  ) => Effect.Effect<GuardGeneration, C.ReviewError>;
  readonly assertNoKnownValue: (
    task: C.RoleTask,
    value: C.JsonObject,
  ) => Effect.Effect<void, C.ReviewError>;
  readonly finalizeProviderBody: (
    task: C.RoleTask,
    selectedConnectionId: C.ConnectionId,
    body: C.JsonObject,
    actualCredential: string,
  ) => Effect.Effect<GuardFinalizedBody, C.ReviewError>;
  readonly close: () => Effect.Effect<void>;
}
export class CredentialGuard extends Context.Service<
  CredentialGuard,
  {
    readonly open: (job: C.ReviewJob) => Effect.Effect<CredentialGuardSession, C.ReviewError>;
  }
>()("t3/review/input/CredentialGuard") {}
const error = () =>
  new C.ReviewError({
    code: "CREDENTIAL_GUARD_UNAVAILABLE",
    message: "The private credential guard is unavailable.",
    field: null,
    retry: "none",
  });
const vocabularyError = () =>
  new C.ReviewError({
    code: "PREPARATION_VOCABULARY_LIMIT",
    message: "The private credential guard is unavailable.",
    field: null,
    retry: "none",
  });
const spanError = () =>
  new C.ReviewError({
    code: "PREPARATION_SPAN_LIMIT",
    message: "The private credential guard is unavailable.",
    field: null,
    retry: "none",
  });
const decodeObject = Schema.decodeUnknownEffect(C.JsonObject);
const knownError = () =>
  new C.ReviewError({
    code: "KNOWN_SECRET_OUTPUT",
    message: "The value contains protected credential material.",
    field: null,
    retry: "none",
  });
const same = (a: unknown, b: unknown) => Result.canonicalJson(a) === Result.canonicalJson(b);
export const credentialSpellings = (value: string): ReadonlyArray<string> => {
  const standard = Buffer.from(value).toString("base64");
  const url = Buffer.from(value).toString("base64url");
  return [
    ...new Set([
      value,
      JSON.stringify(value).slice(1, -1),
      standard,
      standard.replace(/=+$/, ""),
      url,
      url.replace(/=+$/, ""),
    ]),
  ];
};
/** Every exact UTF8 occurrence counts, including overlaps. Coordinates from reports are never used. */
export const exactSpans = (
  bytes: Uint8Array,
  value: string,
  reason: C.SecretSpan["reason"],
  ruleId: string | null,
): ReadonlyArray<C.SecretSpan> => {
  const source = Buffer.from(bytes);
  const needle = Buffer.from(value);
  const spans: C.SecretSpan[] = [];
  if (needle.length === 0) return spans;
  let offset = source.indexOf(needle);
  while (offset >= 0) {
    const last = spans.at(-1);
    if (last && offset <= last.endByte)
      spans[spans.length - 1] = {
        ...last,
        endByte: Math.max(last.endByte, offset + needle.length),
      };
    else spans.push({ startByte: offset, endByte: offset + needle.length, reason, ruleId });
    offset = source.indexOf(needle, offset + 1);
  }
  return spans;
};
export const unionSpans = (spans: ReadonlyArray<C.SecretSpan>): ReadonlyArray<C.SecretSpan> => {
  const events = new Map<number, { start: C.SecretSpan[]; end: C.SecretSpan[] }>();
  for (const span of spans) {
    for (const point of [span.startByte, span.endByte])
      if (!events.has(point)) events.set(point, { start: [], end: [] });
    events.get(span.startByte)!.start.push(span);
    events.get(span.endByte)!.end.push(span);
  }
  const boundaries = [...events.keys()].sort((a, b) => a - b),
    active = new Set<C.SecretSpan>();
  const output: C.SecretSpan[] = [];
  const priority = { "known-credential": 0, "scanner-match": 1, "detected-value": 2 };
  for (let i = 0; i < boundaries.length - 1; i++) {
    const startByte = boundaries[i]!,
      endByte = boundaries[i + 1]!,
      event = events.get(startByte)!;
    for (const span of event.end) active.delete(span);
    for (const span of event.start) active.add(span);
    let owner: C.SecretSpan | undefined;
    for (const span of active)
      if (
        !owner ||
        priority[span.reason] < priority[owner.reason] ||
        (priority[span.reason] === priority[owner.reason] &&
          (span.ruleId ?? "") < (owner.ruleId ?? ""))
      )
        owner = span;
    if (!owner) continue;
    const last = output.at(-1);
    if (
      last &&
      last.endByte === startByte &&
      last.reason === owner.reason &&
      last.ruleId === owner.ruleId
    )
      output[output.length - 1] = { ...last, endByte };
    else output.push({ ...owner, startByte, endByte });
  }
  return output;
};
export const maskBytes = (original: Uint8Array, spans: ReadonlyArray<C.SecretSpan>): Uint8Array => {
  const bytes = Buffer.from(original);
  for (const span of spans)
    for (let i = span.startByte; i < span.endByte; i++)
      if (bytes[i] !== 10 && bytes[i] !== 13) bytes[i] = 42;
  return bytes;
};
export const freezeBody = (body: C.JsonObject): C.JsonObject => {
  const visit = (value: unknown): void => {
    if (value !== null && typeof value === "object") {
      Object.freeze(value);
      for (const child of Object.values(value)) visit(child);
    }
  };
  const copy = structuredClone(body);
  visit(copy);
  return copy;
};
const make = Effect.gen(function* () {
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const reviews = yield* Reviews.ReviewStore;
  const access = yield* Settings.CredentialAccess;
  const open = Effect.fn("CredentialGuard.open")(function* (input: C.ReviewJob) {
    const job = yield* reviews.get(input.id);
    const profile = yield* configuration.getProfile(
      input.input.profileId,
      input.input.profileVersion,
    );
    if (
      !job ||
      !profile ||
      !same(job.profile, input.profile) ||
      !same(job.input, input.input) ||
      !same(profile.value.profile, input.profile) ||
      job.snapshotId !== input.snapshotId ||
      job.baseSnapshotId !== input.baseSnapshotId
    )
      return yield* error();
    const frozen = new Map<C.ConnectionId, Configuration.ConnectionConfiguration>();
    for (const route of Object.values(job.profile.routes)) {
      const primary = yield* configuration.getConnection(route.connectionId);
      const fallback = route.fallback
        ? yield* configuration.getConnection(route.fallback.connectionId)
        : null;
      if (
        !primary ||
        (route.fallback && !fallback) ||
        !Configuration.routeContractsMatch(route, primary.value, fallback?.value ?? null)
      )
        return yield* error();
      for (const saved of [primary, fallback])
        if (saved && saved.value.kind !== "claude-native")
          frozen.set(saved.value.id, structuredClone(saved.value));
    }
    const mutex = yield* Semaphore.make(1);
    let closed = false;
    let generationId = NodeCrypto.randomUUID();
    let values = new Map<C.ConnectionId, string>();
    let vocabulary: ReadonlyArray<string> = [];
    const validateTask = Effect.fnUntraced(function* (task: C.RoleTask, selected?: C.ConnectionId) {
      if (closed || task.reviewId !== job.id || task.snapshotId !== job.snapshotId)
        return yield* error();
      const original = (yield* reviews.listTasks(job.id)).find((entry) => entry.id === task.id);
      const route = job.profile.routes[task.role];
      if (
        !original ||
        !same(original, task) ||
        (!same(task.route, route) &&
          !same(task.route, route.fallback ? { ...route.fallback, fallback: null } : null)) ||
        (selected !== undefined &&
          ![task.route.connectionId, task.route.fallback?.connectionId].includes(selected)) ||
        (selected !== undefined && !frozen.has(selected))
      )
        return yield* error();
    });
    const refresh = Effect.fnUntraced(function* () {
      if (closed) return yield* error();
      const next = new Map<C.ConnectionId, string>();
      if (frozen.size > 0) {
        const credentials = [...frozen.values()].some((entry) => entry.kind !== "t3-provider")
          ? yield* access.get().pipe(Effect.mapError(error))
          : undefined;
        for (const [id, original] of frozen) {
          const saved = yield* configuration.getConnection(id);
          if (!saved || !same(saved.value, original)) return yield* error();
          // T3 owns native authentication. Its frozen binding is selection evidence, never a key.
          if (original.kind === "t3-provider") {
            if (saved.retired) return yield* error();
            continue;
          }
          if (!credentials) return yield* error();
          const result = yield* credentials.resolveExact(id);
          if (result.state === "unavailable") return yield* error();
          if (result.state === "present") next.set(id, result.value);
        }
      }
      // A job can still hold an earlier selected value in unsent provider/tool history.
      // Retain only values established through these original scoped references, within one cap.
      const spellings = [
        ...new Set([...vocabulary, ...[...next.values()].flatMap(credentialSpellings)]),
      ];
      if (spellings.reduce((total, value) => total + Buffer.byteLength(value), 0) > 1024 * 1024)
        return yield* vocabularyError();
      if (!same([...values], [...next])) generationId = NodeCrypto.randomUUID();
      values = next;
      vocabulary = spellings;
    });
    const assertValue = (value: C.JsonObject) =>
      Effect.gen(function* () {
        const decoded = yield* decodeObject(value).pipe(Effect.mapError(knownError));
        const strings: string[] = [JSON.stringify(decoded)];
        const visit = (item: unknown): void => {
          if (typeof item === "string") strings.push(item);
          else if (Array.isArray(item)) item.forEach(visit);
          else if (item !== null && typeof item === "object")
            for (const [key, child] of Object.entries(item)) {
              strings.push(key);
              visit(child);
            }
        };
        visit(decoded);
        if (strings.some((text) => vocabulary.some((spelling) => text.includes(spelling))))
          return yield* knownError();
      });
    const registerSelected = Effect.fnUntraced(function* (
      task: C.RoleTask,
      selected: C.ConnectionId,
      actual: string,
    ) {
      yield* validateTask(task, selected);
      const previous = values;
      yield* refresh();
      const connection = frozen.get(selected);
      const matches =
        connection?.kind === "t3-provider"
          ? connection.bindingIdentity === actual
          : values.get(selected) === actual;
      if (!matches) {
        values = previous;
        // The failed caller value grants nothing; successfully resolved scoped spellings
        // and their changed generation remain a conservative job-private floor.
        return yield* error();
      }
      return {
        generationId,
        vocabularyBytes: vocabulary.reduce((total, value) => total + Buffer.byteLength(value), 0),
      };
    });
    return {
      mask: (material: SecretMaterial) =>
        mutex.withPermit(
          Effect.gen(function* () {
            if (material.reviewId !== job.id || material.bytes.byteLength > 65536)
              return yield* error();
            yield* refresh();
            let merged: ReadonlyArray<C.SecretSpan> = [];
            for (const value of vocabulary) {
              merged = unionSpans([
                ...merged,
                ...exactSpans(material.bytes, value, "known-credential", null),
              ]);
              if (merged.length > 4096) return yield* spanError();
            }
            return {
              bytes: maskBytes(material.bytes, merged),
              spans: merged,
              generationId,
              vocabularyBytes: vocabulary.reduce(
                (total, value) => total + Buffer.byteLength(value),
                0,
              ),
            };
          }),
        ),
      registerSelected: (task, selected, actual) =>
        mutex.withPermit(registerSelected(task, selected, actual)),
      assertNoKnownValue: (task, value) =>
        mutex.withPermit(validateTask(task).pipe(Effect.andThen(assertValue(value)))),
      finalizeProviderBody: (task, selected, body, actual) =>
        mutex.withPermit(
          Effect.gen(function* () {
            if (frozen.get(selected)?.kind === "t3-provider") return yield* error();
            const snapshot = yield* registerSelected(task, selected, actual);
            yield* assertValue(body);
            const frozenBody = freezeBody(body),
              serializedBody = JSON.stringify(frozenBody);
            if (Buffer.byteLength(serializedBody) > 1024 * 1024) return yield* error();
            return {
              body: frozenBody,
              serializedBody,
              bodyDigest: NodeCrypto.createHash("sha256").update(serializedBody).digest("hex"),
              observationIds: [],
              ...snapshot,
            };
          }),
        ),
      close: () =>
        mutex.withPermit(
          Effect.sync(() => {
            closed = true;
            values.clear();
            frozen.clear();
            vocabulary = [];
            generationId = NodeCrypto.randomUUID();
          }),
        ),
    } satisfies CredentialGuardSession;
  });
  return CredentialGuard.of({ open });
});
export const layer = Layer.effect(CredentialGuard, make);
