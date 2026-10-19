import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import * as C from "@t3tools/contracts";
import * as Credentials from "./CredentialStore.ts";

const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);

const id = decodeConnectionId("direct-connection");
describe("review credentials", () => {
  it.effect("credential_store_failure_has_no_plaintext_fallback", () =>
    Effect.gen(function* () {
      const canary = "credential-canary-secret";
      const effects: string[] = [];
      const port = Layer.succeed(Credentials.Keyring, {
        platform: "darwin",
        entry: (service, account) => {
          effects.push(`${service}:${account}`);
          return {
            setPassword: async () => {
              throw new Error(canary);
            },
            getPassword: async () => undefined,
            deleteCredential: async () => false,
          };
        },
      });
      const result = yield* Effect.gen(function* () {
        const credentials = yield* Credentials.CredentialStore;
        const failure = yield* Effect.flip(credentials.put(id, canary));
        const missing = yield* Effect.flip(credentials.resolve(id));
        return { failure, missing };
      }).pipe(Effect.provide(Credentials.layer.pipe(Layer.provide(port))));
      expect(result.failure.code).toBe("CREDENTIAL_UNAVAILABLE");
      expect(result.missing.code).toBe("CREDENTIAL_UNAVAILABLE");
      expect(JSON.stringify([result, effects])).not.toContain(canary);
    }),
  );
  it.effect("namespaces independent connections and removes secrets", () =>
    Effect.gen(function* () {
      const entries = new Map<string, string>();
      const port = Layer.succeed(Credentials.Keyring, {
        platform: "darwin",
        entry: (service, account) => ({
          setPassword: async (value) => {
            entries.set(`${service}:${account}`, value);
          },
          getPassword: async () => entries.get(`${service}:${account}`),
          deleteCredential: async () => entries.delete(`${service}:${account}`),
        }),
      });
      yield* Effect.gen(function* () {
        const credentials = yield* Credentials.CredentialStore;
        yield* credentials.put(id, "first");
        const other = decodeConnectionId("other");
        yield* credentials.put(other, "second");
        expect(yield* credentials.resolve(id)).toBe("first");
        yield* credentials.remove(id);
        expect((yield* Effect.flip(credentials.resolve(id))).code).toBe("CREDENTIAL_UNAVAILABLE");
        expect(yield* credentials.resolve(other)).toBe("second");
        expect([...entries.keys()][0]).toBe("codes.t3.review.direct-api:other");
      }).pipe(Effect.provide(Credentials.layer.pipe(Layer.provide(port))));
    }),
  );
  it.effect("unsupported platforms never open a credential entry", () =>
    Effect.gen(function* () {
      let opened = false;
      const result = yield* Effect.flip(
        Effect.gen(function* () {
          const credentials = yield* Credentials.CredentialStore;
          yield* credentials.put(id, "secret");
        }).pipe(
          Effect.provide(
            Credentials.layer.pipe(
              Layer.provide(
                Layer.succeed(Credentials.Keyring, {
                  platform: "linux",
                  entry: () => {
                    opened = true;
                    throw new Error("unreachable");
                  },
                }),
              ),
            ),
          ),
        ),
      );
      expect(result.code).toBe("CREDENTIAL_UNAVAILABLE");
      expect(opened).toBe(false);
    }),
  );
});

it.effect("resolve_exact_distinguishes_absence_from_failure", () =>
  Effect.gen(function* () {
    for (const scenario of [
      "present",
      "absent",
      "throw",
      "entry-failure",
      "malformed",
      "platform",
    ] as const) {
      const port = Layer.succeed(Credentials.Keyring, {
        platform: scenario === "platform" ? "linux" : "darwin",
        entry: () => {
          if (scenario === "entry-failure") throw new Error("private-canary");
          return {
            setPassword: async () => {},
            deleteCredential: async () => false,
            getPassword: async () => {
              if (scenario === "throw") throw new Error("private-canary");
              if (scenario === "absent") return undefined;
              return scenario === "malformed" ? "bad\0credential" : "synthetic-key";
            },
          };
        },
      });
      yield* Effect.gen(function* () {
        const store = yield* Credentials.CredentialStore;
        const result = yield* store.resolveExact(id);
        expect(result).toEqual(
          scenario === "present"
            ? { state: "present", value: "synthetic-key" }
            : scenario === "absent"
              ? { state: "absent" }
              : { state: "unavailable" },
        );
        if (scenario !== "present")
          expect((yield* Effect.flip(store.resolve(id))).code).toBe("CREDENTIAL_UNAVAILABLE");
      }).pipe(Effect.provide(Credentials.layer.pipe(Layer.provide(port))));
    }
  }),
);
