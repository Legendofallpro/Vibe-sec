import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as C from "@t3tools/contracts";
import { Context, Effect, Layer } from "effect";

export class Keyring extends Context.Service<
  Keyring,
  {
    readonly platform: string;
    readonly entry: (
      service: string,
      account: string,
    ) => {
      readonly setPassword: (secret: string, signal?: AbortSignal) => Promise<void>;
      readonly getPassword: (signal?: AbortSignal) => Promise<string | undefined>;
      readonly deleteCredential: (signal?: AbortSignal) => Promise<boolean>;
    };
  }
>()("t3/review/Keyring") {}
export class CredentialStore extends Context.Service<
  CredentialStore,
  {
    readonly put: (
      connectionId: C.ConnectionId,
      secret: string,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly resolveExact: (
      connectionId: C.ConnectionId,
    ) => Effect.Effect<
      | { readonly state: "present"; readonly value: string }
      | { readonly state: "absent" }
      | { readonly state: "unavailable" }
    >;
    readonly resolve: (connectionId: C.ConnectionId) => Effect.Effect<string, C.ReviewError>;
    readonly remove: (connectionId: C.ConnectionId) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/CredentialStore") {}
const unavailable = () =>
  new C.ReviewError({
    code: "CREDENTIAL_UNAVAILABLE",
    message: "The macOS credential store is unavailable or the connection has no credential.",
    field: null,
    retry: "none",
  });
const make = Effect.gen(function* () {
  const keyring = yield* Keyring;
  const entry = (id: C.ConnectionId) =>
    Effect.try({
      try: () => {
        if (keyring.platform !== "darwin" || !id.trim() || id.length > 512) throw unavailable();
        return keyring.entry("codes.t3.review.direct-api", id);
      },
      catch: unavailable,
    });
  const put = Effect.fn("CredentialStore.put")(function* (id: C.ConnectionId, secret: string) {
    if (!secret.trim() || secret.length > 16384 || /[\r\n\0]/.test(secret))
      return yield* unavailable();
    const target = yield* entry(id);
    yield* Effect.tryPromise({
      try: (signal) => target.setPassword(secret, signal),
      catch: unavailable,
    });
  });
  const resolve = Effect.fn("CredentialStore.resolve")(function* (id: C.ConnectionId) {
    const target = yield* entry(id);
    const secret = yield* Effect.tryPromise({
      try: (signal) => target.getPassword(signal),
      catch: unavailable,
    });
    if (!secret || !secret.trim() || /[\r\n\0]/.test(secret)) return yield* unavailable();
    return secret;
  });
  const resolveExact = Effect.fn("CredentialStore.resolveExact")(function* (id: C.ConnectionId) {
    return yield* Effect.gen(function* () {
      const target = yield* entry(id);
      const value = yield* Effect.tryPromise({
        try: (signal) => target.getPassword(signal),
        catch: unavailable,
      });
      if (value === undefined) return { state: "absent" as const };
      if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > 16384 ||
        /[\r\n\0]/.test(value) ||
        Buffer.from(value).toString("utf8") !== value
      )
        return { state: "unavailable" as const };
      return { state: "present" as const, value };
    }).pipe(Effect.catch(() => Effect.succeed({ state: "unavailable" as const })));
  });
  const remove = Effect.fn("CredentialStore.remove")(function* (id: C.ConnectionId) {
    const target = yield* entry(id);
    yield* Effect.tryPromise({
      try: (signal) => target.deleteCredential(signal),
      catch: unavailable,
    });
  });
  return CredentialStore.of({ put, resolve, resolveExact, remove });
});
export const layer = Layer.effect(CredentialStore, make);
export const nodeKeyringLayer = Layer.effect(
  Keyring,
  Effect.gen(function* () {
    const platform = yield* HostProcessPlatform;
    if (platform !== "darwin") return yield* unavailable();
    const module = yield* Effect.tryPromise({
      try: () => import("@napi-rs/keyring"),
      catch: unavailable,
    });
    return Keyring.of({
      platform,
      entry: (service, account) => new module.AsyncEntry(service, account),
    });
  }),
);
