import * as C from "@t3tools/contracts";
import { Effect, Option, Schema, Stream } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import { HttpApiBuilder } from "effect/unstable/httpapi";
import * as Config from "../config.ts";
import * as Engine from "./AutomatedReviewService.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Settings from "./ReviewSettingsService.ts";

const failure = (cause: C.ReviewError) => {
  const code = /^[A-Za-z0-9._-]{1,128}$/.test(cause.code) ? cause.code : "REVIEW_UNAVAILABLE";
  const forbidden = ["FORBIDDEN", "NOT_FOUND", "SOURCE_DENIED", "ORIGIN_DENIED"].includes(code);
  const fields = {
    code,
    retry: cause.retry,
    message: forbidden
      ? "This session or request is not authorized for this review operation."
      : `Review operation failed (${code}). Check setup and recorded limits.`,
  };
  return forbidden ? new C.ReviewHttpForbiddenError(fields) : new C.ReviewHttpError(fields);
};
const connectionId = Schema.decodeUnknownSync(C.ConnectionId);
const profileId = Schema.decodeUnknownSync(C.ProfileId);
const privateResponse = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(
    HttpServerResponse.setHeaders(response, { "cache-control": "no-store", pragma: "no-cache" }),
  ),
);

/** Origin follows cookie transport, including cookie+Authorization and bearer sessions in cookies. */
const cookieOriginGuard = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (!request.headers.cookie) return;
  const config = yield* Config.ServerConfig;
  const origin = request.headers.origin;
  const requestUrl =
    request.source instanceof Request
      ? new URL(request.source.url)
      : Option.getOrNull(HttpServerRequest.toURL(request));
  const allowed = new Set([
    requestUrl?.origin,
    ...(config.devUrl
      ? [config.devUrl.origin, "t3code://app", "t3code-dev://app", ...config.devAllowedOrigins]
      : []),
  ]);
  if (!origin || !allowed.has(origin) || origin === "null")
    return yield* new C.ReviewError({
      code: "ORIGIN_DENIED",
      message: "Cookie mutations require an explicit trusted Origin.",
      field: null,
      retry: "none",
    });
  if (origin !== "t3code://app" && origin !== "t3code-dev://app") {
    const valid = yield* Effect.sync(() => {
      try {
        return new URL(origin).origin === origin;
      } catch {
        return false;
      }
    });
    if (!valid)
      return yield* new C.ReviewError({
        code: "ORIGIN_DENIED",
        message: "Cookie mutations require a valid Origin.",
        field: null,
        retry: "none",
      });
  }
});

export const reviewHttpApiLayer = HttpApiBuilder.group(
  C.EnvironmentHttpApi,
  "reviews",
  Effect.fnUntraced(function* (handlers) {
    const reviews = yield* Engine.AutomatedReviewService;
    const authority = yield* Authority.ReviewAuthority;
    const settings = yield* Settings.ReviewSettingsService;
    const mutation = <A, R>(operation: Effect.Effect<A, C.ReviewError, R>) =>
      privateResponse.pipe(
        Effect.andThen(cookieOriginGuard),
        Effect.andThen(operation),
        Effect.mapError(failure),
      );
    const read = <A, R>(operation: Effect.Effect<A, C.ReviewError, R>) =>
      privateResponse.pipe(Effect.andThen(operation), Effect.mapError(failure));
    const ownerWrite = <A, R>(operation: Effect.Effect<A, C.ReviewError, R>) =>
      mutation(authority.owner().pipe(Effect.andThen(operation)));
    const ok = { ok: true as const };
    return handlers
      .handle("create", ({ payload }) =>
        mutation(
          authority
            .forRepository(payload.input.repositoryId, "create")
            .pipe(
              Effect.flatMap((principal) =>
                reviews.create(payload.input, principal, payload.idempotencyKey),
              ),
            ),
        ),
      )
      .handle("list", ({ query }) =>
        read(
          authority
            .readList()
            .pipe(
              Effect.flatMap((principal) =>
                reviews.list(principal, query.cursor ?? null, query.limit ?? 50),
              ),
            ),
        ),
      )
      .handle("prepare", ({ payload }) =>
        mutation(
          authority
            .forRepository(payload.repositoryId, "evidence")
            .pipe(Effect.flatMap((principal) => reviews.prepareRequirements(payload, principal))),
        ),
      )
      .handle("inspect", ({ params }) =>
        read(
          authority
            .forJob(params.reviewId, "read")
            .pipe(Effect.flatMap((principal) => reviews.inspect(params.reviewId, principal))),
        ),
      )
      .handle("findings", ({ params }) =>
        read(
          authority
            .forJob(params.reviewId, "read")
            .pipe(Effect.flatMap((principal) => reviews.findings(params.reviewId, principal))),
        ),
      )
      .handle("events", ({ params, query }) =>
        read(
          authority
            .forJob(params.reviewId, "read")
            .pipe(
              Effect.flatMap((principal) =>
                Stream.runCollect(
                  reviews.events(params.reviewId, principal, query.afterSequence ?? 0),
                ),
              ),
            ),
        ),
      )
      .handle("evidence", ({ params }) =>
        read(
          authority
            .forJob(params.reviewId, "evidence")
            .pipe(
              Effect.flatMap((principal) =>
                reviews.evidence(params.reviewId, params.artifactId, principal),
              ),
            ),
        ),
      )
      .handle("cancel", ({ params, payload }) =>
        mutation(
          authority
            .forJob(params.reviewId, "cancel")
            .pipe(
              Effect.flatMap((principal) =>
                reviews.cancel(params.reviewId, principal, payload.reason),
              ),
            ),
        ),
      )
      .handle("export", ({ params, query }) =>
        read(
          authority
            .forJob(params.reviewId, "read")
            .pipe(
              Effect.flatMap((principal) =>
                reviews.export(params.reviewId, principal, query.format),
              ),
            ),
        ),
      )
      .handle("settings", () => read(settings.status()))
      .handle("saveConnection", ({ payload }) =>
        ownerWrite(settings.saveConnection(payload.connection, payload.secret)),
      )
      .handle("putCredential", ({ params, payload }) =>
        ownerWrite(settings.putCredential(connectionId(params.id), payload.secret)),
      )
      .handle("removeCredential", ({ params }) =>
        ownerWrite(settings.removeCredential(connectionId(params.id)).pipe(Effect.as(ok))),
      )
      .handle("retireConnection", ({ params }) =>
        ownerWrite(settings.retireConnection(connectionId(params.id)).pipe(Effect.as(ok))),
      )
      .handle("saveExecution", ({ payload }) =>
        ownerWrite(settings.saveExecution(payload).pipe(Effect.map((id) => ({ id })))),
      )
      .handle("retireExecution", ({ params }) =>
        ownerWrite(settings.retireExecution(params.id).pipe(Effect.as(ok))),
      )
      .handle("saveProfile", ({ payload }) => ownerWrite(settings.saveProfile(payload)))
      .handle("retireProfile", ({ params }) =>
        ownerWrite(settings.retireProfile(profileId(params.id)).pipe(Effect.as(ok))),
      )
      .handle("registerRepository", ({ payload }) =>
        ownerWrite(settings.registerRepository(payload)),
      )
      .handle("retireRepository", ({ params }) =>
        ownerWrite(settings.retireRepository(params.id).pipe(Effect.as(ok))),
      )
      .handle("saveSource", ({ payload }) =>
        ownerWrite(
          settings
            .saveSource(payload)
            .pipe(Effect.map((source) => ({ ...source, retired: false }))),
        ),
      )
      .handle("retireSource", ({ payload }) =>
        ownerWrite(
          settings.retireSource(payload.repositoryId, payload.sourceId).pipe(Effect.as(ok)),
        ),
      )
      .handle("activateSources", () => ownerWrite(settings.activateSources().pipe(Effect.as(ok))))
      .handle("grantCurrentSession", ({ payload }) =>
        mutation(authority.grantCurrentSession(payload).pipe(Effect.as(ok))),
      )
      .handle("issueToken", ({ payload }) => mutation(authority.issueToken(payload)))
      .handle("revokeToken", ({ payload }) =>
        mutation(authority.revokeToken(payload.sessionId).pipe(Effect.as(ok))),
      );
  }),
);
