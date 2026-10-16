import * as C from "@t3tools/contracts";
import { Context, DateTime, Duration, Effect, Layer, Schema } from "effect";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Reviews from "./ReviewStore.ts";

/** Authority is read from the verified request environment on every operation. */
export class ReviewAuthority extends Context.Service<
  ReviewAuthority,
  {
    readonly owner: () => Effect.Effect<
      C.EnvironmentAuthenticatedPrincipal["Service"],
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly forRepository: (
      repositoryId: string,
      operation: C.ReviewOperation,
    ) => Effect.Effect<C.ReviewPrincipal, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly forJob: (
      id: C.ReviewId,
      operation: C.ReviewOperation,
    ) => Effect.Effect<C.ReviewPrincipal, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly readList: () => Effect.Effect<
      C.ReviewPrincipal,
      C.ReviewError,
      C.EnvironmentAuthenticatedPrincipal
    >;
    readonly grantCurrentSession: (
      grants: ReadonlyArray<C.ReviewGrant>,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly issueToken: (
      input: C.ReviewTokenInput,
    ) => Effect.Effect<C.IssuedReviewToken, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
    readonly revokeToken: (
      sessionId: C.AuthSessionId,
    ) => Effect.Effect<void, C.ReviewError, C.EnvironmentAuthenticatedPrincipal>;
  }
>()("t3/review/ReviewAuthority") {}
const error = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });
const forbidden = () =>
  error("FORBIDDEN", "This session is not authorized for the repository and operation.");
const strict = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(() => error("CONFIGURATION_INVALID", "The review authority input is invalid.")),
  );
const make = Effect.gen(function* () {
  const store = yield* Configuration.ReviewConfigurationStore;
  const reviews = yield* Reviews.ReviewStore;
  const auth = yield* Auth.EnvironmentAuth;
  const owner = Effect.fn("ReviewAuthority.owner")(function* () {
    const principal = yield* C.EnvironmentAuthenticatedPrincipal;
    if (!principal.scopes.has("access:write")) return yield* forbidden();
    return principal;
  });
  const validateGrants = Effect.fnUntraced(function* (input: ReadonlyArray<C.ReviewGrant>) {
    const grants = yield* strict(C.ReviewGrants, input);
    for (const grant of grants) {
      const repository = yield* store.getRepository(grant.repositoryId);
      if (!repository || repository.retired)
        return yield* error(
          "CONFIGURATION_UNAVAILABLE",
          "The selected repository registration is unavailable or retired.",
        );
    }
    return grants;
  });
  const forRepository = Effect.fn("ReviewAuthority.forRepository")(function* (
    repositoryId: string,
    operation: C.ReviewOperation,
  ) {
    yield* strict(C.ReviewConfigurationId, repositoryId);
    yield* strict(C.ReviewOperation, operation);
    const principal = yield* C.EnvironmentAuthenticatedPrincipal;
    const repository = yield* store.getRepository(repositoryId);
    const grant = (yield* store.grants(principal.sessionId)).find(
      (item) => item.repositoryId === repositoryId,
    );
    if (
      !repository ||
      (operation === "create" && repository.retired) ||
      !grant?.operations.includes(operation) ||
      (operation === "evidence" && !grant.operations.includes("read"))
    )
      return yield* forbidden();
    return {
      id: principal.sessionId,
      repositories: [repositoryId],
      scopes: operation === "evidence" ? (["read", "evidence"] as const) : [operation],
    };
  });
  const forJob = Effect.fn("ReviewAuthority.forJob")(function* (
    id: C.ReviewId,
    operation: C.ReviewOperation,
  ) {
    const job = yield* reviews.get(yield* strict(C.ReviewId, id));
    if (!job) return yield* forbidden();
    return yield* forRepository(job.input.repositoryId, operation);
  });
  const readList = Effect.fn("ReviewAuthority.readList")(function* () {
    const principal = yield* C.EnvironmentAuthenticatedPrincipal;
    const grants = yield* store.grants(principal.sessionId);
    return {
      id: principal.sessionId,
      repositories: grants
        .filter((grant) => grant.operations.includes("read"))
        .map((grant) => grant.repositoryId),
      scopes: ["read"] as const,
    };
  });
  const grantCurrentSession = Effect.fn("ReviewAuthority.grantCurrentSession")(function* (
    input: ReadonlyArray<C.ReviewGrant>,
  ) {
    const principal = yield* owner();
    const grants = yield* validateGrants(input);
    yield* store.replaceGrants(principal.sessionId, grants);
  });
  const issueToken = Effect.fn("ReviewAuthority.issueToken")(function* (input: C.ReviewTokenInput) {
    yield* owner();
    const decoded = yield* strict(C.ReviewTokenInput, input);
    const grants = yield* validateGrants(decoded.grants);
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        // Omitted scopes grant administrative access. A review token has no environment capabilities.
        const issued = yield* auth
          .issueSession({
            subject: "review-api",
            scopes: [],
            label: decoded.label,
            ttl: Duration.millis(decoded.ttlMs),
          })
          .pipe(
            Effect.mapError(() =>
              error("TOKEN_ISSUE_FAILED", "The review token could not be issued."),
            ),
          );
        const saved = yield* Effect.result(store.replaceGrants(issued.sessionId, grants));
        if (saved._tag === "Failure") {
          yield* auth
            .revokeSession(issued.sessionId)
            .pipe(
              Effect.mapError(() =>
                error(
                  "TOKEN_CLEANUP_FAILED",
                  "Token issuance failed and its ungranted auth session could not be revoked.",
                ),
              ),
            );
          return yield* error(
            "TOKEN_ISSUE_FAILED",
            "The review token grants could not be saved. The new session was revoked.",
          );
        }
        return {
          sessionId: issued.sessionId,
          token: issued.token,
          expiresAt: DateTime.formatIso(issued.expiresAt),
        };
      }),
    );
  });
  const revokeToken = Effect.fn("ReviewAuthority.revokeToken")(function* (input: C.AuthSessionId) {
    yield* owner();
    const sessionId = yield* strict(C.AuthSessionId, input);
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* store.revokeGrants(sessionId);
        yield* auth
          .revokeSession(sessionId)
          .pipe(
            Effect.mapError(() =>
              error(
                "TOKEN_REVOKE_FAILED",
                "Review grants were revoked, but the auth session could not be revoked.",
              ),
            ),
          );
      }),
    );
  });
  return ReviewAuthority.of({
    owner,
    forRepository,
    forJob,
    readList,
    grantCurrentSession,
    issueToken,
    revokeToken,
  });
});
export const layer = Layer.effect(ReviewAuthority, make);
