import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { DateTime, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Secrets from "../auth/ServerSecretStore.ts";
import * as Sessions from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Reviews from "./ReviewStore.ts";
import * as Authority from "./ReviewAuthority.ts";

const services = Layer.mergeAll(Configuration.layer, Reviews.layer).pipe(
  Layer.provideMerge(
    Auth.layer.pipe(
      Layer.provideMerge(Secrets.layer),
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provideMerge(ServerEnvironment.identityLayer),
      Layer.provide(ServerConfig.layerTest("/fixture", { prefix: "task6a-auth-" })),
    ),
  ),
);
const seed = Effect.gen(function* () {
  const store = yield* Configuration.ReviewConfigurationStore;
  for (const id of ["repo-one", "repo-two"])
    yield* store.putRepository(
      Schema.decodeUnknownSync(Configuration.RepositoryRegistrationConfiguration)({
        id,
        projectId: "project",
        version: 1,
        projectPath: "/fixture/project",
        root: "/fixture/project",
        untrackedPaths: [],
        capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 3 },
      }),
    );
  return store;
});
const owner = Effect.gen(function* () {
  const auth = yield* Auth.EnvironmentAuth;
  const sessions = yield* Sessions.SessionStore;
  const issued = yield* auth.issueSession({ subject: "same-owner", scopes: ["access:write"] });
  const verified = yield* sessions.verify(issued.token);
  return {
    sessionId: verified.sessionId,
    subject: verified.subject,
    method: verified.method,
    scopes: new Set(verified.scopes),
    ...(verified.expiresAt ? { expiresAt: verified.expiresAt } : {}),
  };
});

it.layer(Authority.layer.pipe(Layer.provideMerge(services), Layer.provide(NodeServices.layer)))(
  "review authority",
  (it) => {
    it.effect(
      "requires access write for owner operations and explicit grants even for owners",
      () =>
        Effect.gen(function* () {
          yield* seed;
          const authority = yield* Authority.ReviewAuthority;
          const principal = yield* owner;
          const ordinary = {
            ...principal,
            scopes: new Set<C.AuthEnvironmentScope>(["review:write"]),
          };
          expect(
            (yield* Effect.flip(
              authority
                .grantCurrentSession([{ repositoryId: "repo-one", operations: ["read"] }])
                .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, ordinary)),
            )).code,
          ).toBe("FORBIDDEN");
          expect(
            (yield* Effect.flip(
              authority
                .forRepository("repo-one", "read")
                .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal)),
            )).code,
          ).toBe("FORBIDDEN");
        }),
    );
    it.effect("same subject sessions never inherit grants", () =>
      Effect.gen(function* () {
        const store = yield* seed;
        const authority = yield* Authority.ReviewAuthority;
        const first = yield* owner;
        const second = yield* owner;
        yield* authority
          .grantCurrentSession([{ repositoryId: "repo-one", operations: ["create"] }])
          .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, first));
        expect(
          (yield* authority
            .forRepository("repo-one", "create")
            .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, first))).id,
        ).toBe(first.sessionId);
        expect(
          (yield* Effect.flip(
            authority
              .forRepository("repo-one", "create")
              .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, second)),
          )).code,
        ).toBe("FORBIDDEN");
        expect(yield* store.grants(second.sessionId)).toEqual([]);
      }),
    );
    it.effect(
      "mixed repository grants cannot become a cross product and evidence also requires read",
      () =>
        Effect.gen(function* () {
          yield* seed;
          const authority = yield* Authority.ReviewAuthority;
          const principal = yield* owner;
          const asPrincipal = <A, E>(
            effect: Effect.Effect<A, E, C.EnvironmentAuthenticatedPrincipal>,
          ) => effect.pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal));
          yield* asPrincipal(
            authority.grantCurrentSession([
              { repositoryId: "repo-one", operations: ["create", "evidence"] },
              { repositoryId: "repo-two", operations: ["read"] },
            ]),
          );
          expect(yield* asPrincipal(authority.readList())).toEqual({
            id: principal.sessionId,
            repositories: ["repo-two"],
            scopes: ["read"],
          });
          for (const [repository, operation] of [
            ["repo-one", "read"],
            ["repo-two", "create"],
            ["repo-one", "evidence"],
          ] as const)
            expect(
              (yield* Effect.flip(asPrincipal(authority.forRepository(repository, operation))))
                .code,
            ).toBe("FORBIDDEN");
        }),
    );
    it.effect("per job operations resolve the persisted repository and export uses read", () =>
      Effect.gen(function* () {
        yield* seed;
        const authority = yield* Authority.ReviewAuthority;
        const store = yield* Reviews.ReviewStore;
        const principal = yield* owner;
        const route = { connectionId: "direct", model: "owner-model", options: {}, fallback: null };
        const job = Schema.decodeUnknownSync(C.ReviewJob)({
          id: "authority-job",
          state: "queued",
          input: {
            repositoryId: "repo-two",
            mode: "automatic",
            input: { kind: "committed", baseRef: "base", headRef: "head" },
            profileId: "profile",
            profileVersion: 1,
            requirements: [],
            exclusions: [],
            limits: null,
            targetProfileId: null,
          },
          snapshotId: "authority-snapshot",
          baseSnapshotId: "authority-snapshot",
          profile: {
            id: "profile",
            version: 1,
            routes: { discovery: route, investigation: route, challenge: route, reporting: route },
            limits: {
              jobMs: 90000,
              taskMs: 90000,
              checkMs: 60000,
              preparationMs: 90000,
              modelRequests: 6,
              interventionsPerCandidate: 8,
            },
          },
          cancellationReason: null,
        });
        yield* store.putSnapshot(
          Schema.decodeUnknownSync(C.SourceSnapshot)({
            id: "authority-snapshot",
            repositoryId: "repo-two",
            root: "/fixture/snapshot",
            baseCommit: "base",
            headCommit: "head",
            files: [],
            requirementsDigest: "digest",
            configDigest: "digest",
          }),
        );
        yield* store.accept(job, principal.sessionId, "authority-key", "digest");
        yield* authority
          .grantCurrentSession([
            { repositoryId: "repo-one", operations: ["cancel"] },
            { repositoryId: "repo-two", operations: ["read", "evidence"] },
          ])
          .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal));
        expect(
          (yield* authority
            .forJob(job.id, "read")
            .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal)))
            .repositories,
        ).toEqual(["repo-two"]);
        expect(
          (yield* authority
            .forJob(job.id, "evidence")
            .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal))).scopes,
        ).toEqual(["read", "evidence"]);
        expect(
          (yield* Effect.flip(
            authority
              .forJob(job.id, "cancel")
              .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal)),
          )).code,
        ).toBe("FORBIDDEN");
      }),
    );
    it.effect("legacy jobs retain exact read evidence and cancel authority after retirement", () =>
      Effect.gen(function* () {
        const configuration = yield* seed;
        const authority = yield* Authority.ReviewAuthority;
        const reviews = yield* Reviews.ReviewStore;
        const sql = yield* SqlClient.SqlClient;
        const principal = yield* owner;
        const otherSession = yield* owner;
        const repositoryId = "legacy-repository";
        const body = JSON.stringify({
          id: repositoryId,
          projectId: "project",
          version: 1,
          projectPath: "/fixture/private/legacy-alias",
          root: "/fixture/private/legacy-root",
          untrackedPaths: [],
          capture: { settlingMs: 750, maximumCoalescingMs: 5000, retries: 1 },
        });
        yield* sql`INSERT INTO review_configuration_repositories (id, project_id, body) VALUES (${repositoryId}, ${"project"}, ${body})`;
        // These exact grants existed before the schema change; this is retained history, not issuance.
        for (const operation of ["read", "evidence", "cancel"])
          yield* sql`INSERT INTO review_configuration_grants (session_id, repository_id, operation) VALUES (${principal.sessionId}, ${repositoryId}, ${operation})`;
        const route = { connectionId: "direct", model: "owner-model", options: {}, fallback: null };
        const snapshot = Schema.decodeUnknownSync(C.SourceSnapshot)({
          id: "legacy-snapshot",
          repositoryId,
          root: "/fixture/private/retained-snapshot",
          baseCommit: "base",
          headCommit: "head",
          files: [],
          requirementsDigest: "legacy-requirements-digest",
          configDigest: "original-legacy-capture-digest",
        });
        const job = Schema.decodeUnknownSync(C.ReviewJob)({
          id: "legacy-job",
          state: "queued",
          input: {
            repositoryId,
            mode: "automatic",
            input: { kind: "committed", baseRef: "base", headRef: "head" },
            profileId: "profile",
            profileVersion: 1,
            requirements: [],
            exclusions: [],
            limits: null,
            targetProfileId: null,
          },
          snapshotId: snapshot.id,
          baseSnapshotId: snapshot.id,
          profile: {
            id: "profile",
            version: 1,
            routes: { discovery: route, investigation: route, challenge: route, reporting: route },
            limits: {
              jobMs: 90000,
              taskMs: 90000,
              checkMs: 60000,
              preparationMs: 90000,
              modelRequests: 6,
              interventionsPerCandidate: 8,
            },
          },
          cancellationReason: null,
        });
        yield* reviews.putSnapshot(snapshot);
        yield* reviews.accept(job, principal.sessionId, "legacy-idempotency", "legacy-digest");
        for (const retired of [false, true]) {
          if (retired) yield* configuration.retireRepository(repositoryId);
          for (const operation of ["read", "evidence", "cancel"] as const) {
            const authorized = yield* authority
              .forJob(job.id, operation)
              .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal));
            expect(authorized.id).toBe(principal.sessionId);
            expect(authorized.repositories).toEqual([repositoryId]);
            expect(authorized.scopes).toEqual(
              operation === "evidence" ? ["read", "evidence"] : [operation],
            );
            expect(
              (yield* Effect.flip(
                authority
                  .forJob(job.id, operation)
                  .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, otherSession)),
              )).code,
            ).toBe("FORBIDDEN");
          }
        }
        expect((yield* configuration.getRepository(repositoryId))?.value.capture.retries).toBe(1);
        expect(yield* reviews.get(job.id)).toEqual(job);
        expect(yield* reviews.getSnapshot(snapshot.id)).toEqual(snapshot);
        expect(
          (yield* sql<{
            body: string;
          }>`SELECT body FROM review_configuration_repositories WHERE id = ${repositoryId}`)[0]
            ?.body,
        ).toBe(body);
      }),
    );
    it.effect(
      "issues an empty environment scope token and stores only exact returned session grants",
      () =>
        Effect.gen(function* () {
          const store = yield* seed;
          const authority = yield* Authority.ReviewAuthority;
          const principal = yield* owner;
          const sessions = yield* Sessions.SessionStore;
          const issued = yield* authority
            .issueToken({
              label: "CI reader",
              ttlMs: 60000,
              grants: [{ repositoryId: "repo-two", operations: ["read"] }],
            })
            .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal));
          const verified = yield* sessions.verify(issued.token);
          expect(verified.sessionId).toBe(issued.sessionId);
          expect(verified.subject).toBe("review-api");
          expect(verified.scopes).toEqual([]);
          expect(yield* store.grants(issued.sessionId)).toEqual([
            { repositoryId: "repo-two", operations: ["read"] },
          ]);
          expect(yield* store.grants(principal.sessionId)).toEqual([]);
          expect(Date.parse(issued.expiresAt)).toBe(DateTime.toEpochMillis(verified.expiresAt!));
        }),
    );
    it.effect(
      "rolls back a new auth session when grant persistence fails and returns no token",
      () =>
        Effect.gen(function* () {
          const store = yield* seed;
          const principal = yield* owner;
          const auth = yield* Auth.EnvironmentAuth;
          const sessions = yield* Sessions.SessionStore;
          const reviews = yield* Reviews.ReviewStore;
          let issued: Auth.IssuedBearerSession | undefined;
          const authDouble = {
            ...auth,
            issueSession: (input: Parameters<typeof auth.issueSession>[0]) =>
              auth.issueSession(input).pipe(
                Effect.tap((value) =>
                  Effect.sync(() => {
                    issued = value;
                  }),
                ),
              ),
          };
          const failed = yield* Effect.flip(
            Effect.gen(function* () {
              const authority = yield* Authority.ReviewAuthority;
              return yield* authority.issueToken({
                label: "Failure test",
                ttlMs: 60000,
                grants: [{ repositoryId: "repo-one", operations: ["read"] }],
              });
            }).pipe(
              Effect.provide(Layer.fresh(Authority.layer)),
              Effect.provideService(Auth.EnvironmentAuth, authDouble),
              Effect.provideService(Configuration.ReviewConfigurationStore, {
                ...store,
                replaceGrants: () =>
                  Effect.fail(
                    new C.ReviewError({
                      code: "DISK_FULL",
                      message: "No space",
                      field: null,
                      retry: "none",
                    }),
                  ),
              }),
              Effect.provideService(Reviews.ReviewStore, reviews),
              Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
            ),
          );
          expect(failed.code).toBe("TOKEN_ISSUE_FAILED");
          expect(issued).toBeDefined();
          expect((yield* Effect.result(sessions.verify(issued!.token)))._tag).toBe("Failure");
          expect(JSON.stringify(failed)).not.toContain(issued!.token);
        }),
    );
    it.effect("revokes grants before auth and auth failure cannot restore them", () =>
      Effect.gen(function* () {
        const store = yield* seed;
        const principal = yield* owner;
        const auth = yield* Auth.EnvironmentAuth;
        const reviews = yield* Reviews.ReviewStore;
        const target = yield* auth.issueSession({ subject: "review-api", scopes: [] });
        yield* store.replaceGrants(target.sessionId, [
          { repositoryId: "repo-one", operations: ["read"] },
        ]);
        const authDouble = {
          ...auth,
          revokeSession: (sessionId: C.AuthSessionId) =>
            Effect.gen(function* () {
              expect(yield* store.grants(sessionId).pipe(Effect.orDie)).toEqual([]);
              return yield* new Auth.ServerAuthSessionRevocationError({
                cause: "synthetic revocation failure",
              });
            }),
        };
        const failed = yield* Effect.flip(
          Effect.gen(function* () {
            const authority = yield* Authority.ReviewAuthority;
            yield* authority.revokeToken(target.sessionId);
          }).pipe(
            Effect.provide(Layer.fresh(Authority.layer)),
            Effect.provideService(Auth.EnvironmentAuth, authDouble),
            Effect.provideService(Configuration.ReviewConfigurationStore, store),
            Effect.provideService(Reviews.ReviewStore, reviews),
            Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal),
          ),
        );
        expect(failed.code).toBe("TOKEN_REVOKE_FAILED");
        expect(yield* store.grants(target.sessionId)).toEqual([]);
      }),
    );
    it.effect("rejects unknown repositories and wildcard grants before issuance", () =>
      Effect.gen(function* () {
        yield* seed;
        const authority = yield* Authority.ReviewAuthority;
        const principal = yield* owner;
        const auth = yield* Auth.EnvironmentAuth;
        const before = (yield* auth.listSessions()).length;
        for (const repositoryId of ["unknown", "*"])
          expect(
            (yield* Effect.result(
              authority
                .issueToken({
                  label: "Bad grant",
                  ttlMs: 60000,
                  grants: [{ repositoryId, operations: ["read"] }],
                })
                .pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, principal)),
            ))._tag,
          ).toBe("Failure");
        expect((yield* auth.listSessions()).length).toBe(before);
      }),
    );
  },
);
