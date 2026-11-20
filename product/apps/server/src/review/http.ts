import * as C from "@t3tools/contracts";
import { EnvironmentAuthenticatedAuth } from "@t3tools/contracts";
import { Cause, Clock, Effect, Layer, Option, Schema, Stream } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import { HttpApiBuilder } from "effect/unstable/httpapi";
import * as Config from "../config.ts";
import * as Auth from "../auth/EnvironmentAuth.ts";
import * as Engine from "./AutomatedReviewService.ts";
import * as PlainBaselines from "./plainBaseline/PlainBaselineRuns.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as FindingProjectionService from "./FindingProjection.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as TargetSettings from "./security/TargetProfileSettingsService.ts";
import * as CoverageLedgerService from "./security/CoverageLedger.ts";
import { securityCoverageView } from "./security/CoverageView.ts";
import * as Store from "./ReviewStore.ts";
import * as AttemptStore from "./security/deep/DeepSecurityAttemptStore.ts";
import { handoffsFromEvents } from "./security/deep/DeepSecurityHandoff.ts";
import * as DeepQualification from "./security/deep/DeepSecurityQualification.ts";
import * as DeepSettings from "./security/deep/DeepSecuritySettingsService.ts";

const publicField = Schema.is(C.ReviewHttpField);
const publicFailure = Schema.is(Schema.Union([C.ReviewHttpError, C.ReviewHttpForbiddenError]));
const fieldByCode: Readonly<Record<string, C.ReviewHttpField>> = {
  PREPARATION_ACKNOWLEDGMENT: "secretPreparation",
  PREPARATION_UNAVAILABLE: "secretPreparation",
  LIMITS_EXCEEDED: "limits",
  PROFILE_INVALID: "profileId",
  PROFILE_UNAVAILABLE: "profileId",
  CAPTURE_SETTINGS_UNSUPPORTED: "capture",
  CREDENTIAL_UNAVAILABLE: "connection",
  SOURCE_NOT_ACTIVATED: "storage",
  STORAGE_ROOT_MISMATCH: "storage",
};
const messageByCode: Readonly<Record<string, string>> = {
  LIMITS_EXCEEDED: "Requested limits exceed the saved profile. Lower limits and retry.",
  PROFILE_INVALID: "The selected profile or version is unavailable. Select a saved profile.",
  PROFILE_UNAVAILABLE: "The selected profile or route is unavailable. Check the saved profile.",
  CAPTURE_SETTINGS_UNSUPPORTED: "Use the supported source capture settings.",
  SOURCE_NOT_ACTIVATED: "An owner must activate review source storage in Settings.",
  CREDENTIAL_UNAVAILABLE: "An owner must check the selected connection credential in Settings.",
  NATIVE_CONTRACT_INTENT:
    "Load the saved profile version with Load saved profile, then create the review.",
};
export const failure = (cause: C.ReviewError) => {
  const code = /^[A-Za-z0-9._-]{1,128}$/.test(cause.code) ? cause.code : "REVIEW_UNAVAILABLE";
  const forbidden = ["FORBIDDEN", "NOT_FOUND", "SOURCE_DENIED", "ORIGIN_DENIED"].includes(code);
  const field = publicField(cause.field)
    ? cause.field
    : Object.hasOwn(fieldByCode, code)
      ? fieldByCode[code]
      : undefined;
  const fields = {
    code,
    locator: forbidden || field === undefined ? null : { kind: "field" as const, field },
    retry: cause.retry,
    message: forbidden
      ? "This session or request is not authorized for this review operation."
      : Object.hasOwn(messageByCode, code)
        ? messageByCode[code]!
        : `Review operation failed (${code}). Check setup and recorded limits.`,
  };
  return forbidden ? new C.ReviewHttpForbiddenError(fields) : new C.ReviewHttpError(fields);
};
const connectionId = Schema.decodeUnknownSync(C.ConnectionId);
const profileId = Schema.decodeUnknownSync(C.ProfileId);
export const privateResponse = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(
    HttpServerResponse.setHeaders(response, { "cache-control": "no-store", pragma: "no-cache" }),
  ),
);

/** Origin follows cookie transport, including cookie+Authorization and bearer sessions in cookies. */
export const cookieOriginGuard = Effect.gen(function* () {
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

export const authenticatedAuthLayer = Layer.effect(
  EnvironmentAuthenticatedAuth,
  Effect.map(
    EnvironmentAuthenticatedAuth,
    (authenticate) => (operation, options) =>
      privateResponse.pipe(Effect.andThen(authenticate(operation, options))),
  ),
);

export const mutation = <A, R>(operation: Effect.Effect<A, C.ReviewError, R>) =>
  privateResponse.pipe(
    Effect.andThen(cookieOriginGuard),
    Effect.andThen(operation),
    Effect.mapError(failure),
  );
export const read = <A, R>(operation: Effect.Effect<A, C.ReviewError, R>) =>
  privateResponse.pipe(Effect.andThen(operation), Effect.mapError(failure));

export const reviewHttpApiLayer = HttpApiBuilder.group(
  C.EnvironmentHttpApi,
  "reviews",
  Effect.fnUntraced(function* (handlers) {
    const reviews = yield* Engine.AutomatedReviewService;
    const authority = yield* Authority.ReviewAuthority;
    const settings = yield* Settings.ReviewSettingsService;
    const store = yield* Store.ReviewStore;
    const findingProjection = yield* Effect.serviceOption(
      FindingProjectionService.FindingProjection,
    );
    const coverageLedger = yield* Effect.serviceOption(CoverageLedgerService.CoverageLedger);
    const targetSettings = yield* Effect.serviceOption(TargetSettings.TargetProfileSettingsService);
    const withTargets = <A, R>(
      operation: (
        service: TargetSettings.TargetProfileSettingsService["Service"],
      ) => Effect.Effect<A, C.ReviewError, R>,
    ) =>
      Option.isSome(targetSettings)
        ? operation(targetSettings.value)
        : Effect.fail(
            new C.ReviewError({
              code: "TARGET_DENIED",
              message: "Target settings are unavailable.",
              field: null,
              retry: "none",
            }),
          );
    const configuration = yield* Configuration.ReviewConfigurationStore;
    const serverConfig = yield* Config.ServerConfig;
    // Comparison only: the same change, reviewed by the same model without Vibe-sec.
    const plainBaselines = PlainBaselines.make(`${serverConfig.stateDir}/review-plain-baselines`);
    const plainBaselineUnavailable = (message: string) =>
      new C.ReviewError({
        code: "PLAIN_BASELINE_UNAVAILABLE",
        message,
        field: null,
        retry: "none",
      });
    const auth = yield* Auth.EnvironmentAuth;
    const streamError = (code: string) =>
      new C.ReviewError({
        code,
        message: "Review progress is unavailable.",
        field: null,
        retry: "none",
      });
    const progress = Effect.fnUntraced(function* (
      reviewId: C.ReviewId,
      queryCursor: number | undefined,
      headerCursor: string | undefined,
    ) {
      const session = yield* C.EnvironmentAuthenticatedPrincipal;
      // Recheck both the exact application session and repository/read grant on every stored batch.
      const batch = (afterSequence: number) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const active = (yield* auth
            .listSessions()
            .pipe(Effect.mapError(() => streamError("FORBIDDEN")))).find(
            (candidate) => candidate.sessionId === session.sessionId,
          );
          if (
            !active ||
            active.expiresAt.epochMilliseconds <= now ||
            (session.expiresAt && session.expiresAt.epochMilliseconds <= now)
          )
            return yield* streamError("FORBIDDEN");
          const principal = yield* authority.forJob(reviewId, "read");
          const job = yield* reviews.inspect(reviewId, principal);
          const events = yield* Stream.runCollect(
            reviews.events(reviewId, principal, afterSequence),
          );
          return { events, terminal: !["queued", "running", "cancelling"].includes(job.state) };
        }).pipe(Effect.provideService(C.EnvironmentAuthenticatedPrincipal, session));
      const initial = yield* batch(0);
      const fromHeader =
        headerCursor === undefined
          ? undefined
          : /^\d+$/.test(headerCursor)
            ? Number(headerCursor)
            : NaN;
      const cursor = queryCursor ?? fromHeader ?? 0;
      if (
        !Number.isSafeInteger(cursor) ||
        cursor < 0 ||
        cursor > (initial.events.at(-1)?.sequence ?? 0) ||
        (fromHeader !== undefined &&
          (!Number.isSafeInteger(fromHeader) ||
            (queryCursor !== undefined && queryCursor !== fromHeader)))
      )
        return yield* streamError("INVALID_INPUT");
      // Each response follows for at most 55 seconds; reconnects resume from the last accepted recorded ID.
      const deadline = (yield* Clock.monotonicTimeNanos) + 55_000_000_000n;
      return Stream.paginate({ sequence: cursor, initial: true }, ({ sequence, initial: first }) =>
        Effect.gen(function* () {
          if ((yield* Clock.monotonicTimeNanos) >= deadline) return [[], Option.none()] as const;
          if (!first) yield* Effect.sleep("500 millis");
          const current = yield* batch(sequence);
          const nextSequence = current.events.at(-1)?.sequence ?? sequence;
          const done = current.terminal || (yield* Clock.monotonicTimeNanos) >= deadline;
          return [
            current.events.map((event) => ({
              id: String(event.sequence),
              event: "review" as const,
              data: event,
            })),
            done ? Option.none() : Option.some({ sequence: nextSequence, initial: false }),
          ] as const;
        }),
      ).pipe(
        Stream.mapError(failure),
        Stream.catchCause((cause) => {
          const known = Cause.squash(cause);
          return Stream.fail(
            publicFailure(known) ? known : failure(streamError("STREAM_UNAVAILABLE")),
          );
        }),
      );
    });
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
      .handle("secretPreparation", ({ params }) =>
        read(
          authority
            .forJob(params.reviewId, "read")
            .pipe(
              Effect.flatMap((principal) => reviews.secretPreparation(params.reviewId, principal)),
            ),
        ),
      )
      .handle("findings", ({ params }) =>
        read(
          authority
            .forJob(params.reviewId, "read")
            .pipe(Effect.flatMap((principal) => reviews.findings(params.reviewId, principal))),
        ),
      )
      .handle("startPlainBaseline", ({ params }) =>
        mutation(
          Effect.gen(function* () {
            yield* authority.forJob(params.reviewId, "create");
            const job = yield* store.get(params.reviewId);
            if (!job) return yield* plainBaselineUnavailable("The review does not exist.");
            if (job.input.input.kind !== "committed")
              return yield* plainBaselineUnavailable(
                "A plain comparison needs a committed change with base and submitted refs.",
              );
            const repository = yield* configuration.getRepository(job.input.repositoryId);
            if (!repository)
              return yield* plainBaselineUnavailable("The review repository is unavailable.");
            return yield* plainBaselines.start({
              reviewId: job.id,
              repo: repository.value.projectPath,
              baseRef: job.input.input.baseRef,
              headRef: job.input.input.headRef,
              model: job.profile.routes.discovery.model,
            });
          }),
        ),
      )
      .handle("plainBaseline", ({ params }) =>
        read(
          authority
            .forJob(params.reviewId, "read")
            .pipe(Effect.andThen(plainBaselines.get(params.reviewId))),
        ),
      )
      .handle("findingViews", ({ query }) =>
        read(
          Effect.gen(function* () {
            yield* authority.forRepository(query.repositoryId, "read");
            if (Option.isNone(findingProjection))
              return yield* new C.ReviewError({
                code: "FINDING_VIEWS_UNAVAILABLE",
                message: "Recorded finding views are unavailable.",
                field: null,
                retry: "none",
              });
            return yield* findingProjection.value.list(query.repositoryId);
          }),
        ),
      )
      .handle("coverage", ({ params }) =>
        read(
          Effect.gen(function* () {
            const principal = yield* authority.forJob(params.reviewId, "read");
            const job = yield* reviews.inspect(params.reviewId, principal);
            if (Option.isNone(coverageLedger))
              return yield* new C.ReviewError({
                code: "COVERAGE_UNAVAILABLE",
                message: "Security coverage records are unavailable.",
                field: null,
                retry: "none",
              });
            const state = yield* coverageLedger.value.read(params.reviewId);
            return securityCoverageView({
              reviewId: params.reviewId,
              method: job.profile.securityMethod,
              units: state.units,
              closedReason: state.closedReason,
              events: yield* store.events(params.reviewId),
            });
          }),
        ),
      )
      .handle("events", ({ params, query, headers }) =>
        read(progress(params.reviewId, query.afterSequence, headers["last-event-id"])),
      )
      .handle("replay", ({ params, query }) =>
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
                reviews.export(params.reviewId, principal, query.format, query.projection),
              ),
            ),
        ),
      )
      .handle("targetProfiles", ({ query }) =>
        read(withTargets((service) => service.list(query.repositoryId))),
      )
      .handle("saveTargetProfile", ({ payload }) =>
        ownerWrite(withTargets((service) => service.save(payload))),
      )
      .handle("removeTargetProfile", ({ payload }) =>
        ownerWrite(
          withTargets((service) => service.remove(payload.repositoryId, payload.profileId)).pipe(
            Effect.as(ok),
          ),
        ),
      )
      .handle("settings", ({ query }) => read(settings.status(query.projection)))
      .handle("connectionCapabilities", ({ params, query }) =>
        read(settings.capabilities(connectionId(params.id), query.model, query.role)),
      )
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
).pipe(Layer.provide(authenticatedAuthLayer));

/**
 * Deep security settings and per-job results. The setting is owner-only and never returns the
 * token; a job's attempts and leads need the same read grant as the job itself.
 */
export const deepSecurityHttpApiLayer = HttpApiBuilder.group(
  C.EnvironmentHttpApi,
  "deepSecurity",
  Effect.fnUntraced(function* (handlers) {
    const store = yield* Store.ReviewStore;
    const authority = yield* Authority.ReviewAuthority;
    const settings = yield* DeepSettings.DeepSecuritySettingsService;
    const attempts = yield* AttemptStore.DeepSecurityAttemptStore;
    return handlers
      .handle("deepSecurityStatus", () =>
        read(authority.owner().pipe(Effect.andThen(settings.status()))),
      )
      .handle("deepSecuritySave", ({ payload }) =>
        mutation(authority.owner().pipe(Effect.andThen(settings.save(payload)))),
      )
      .handle("deepSecurityJob", ({ params }) =>
        read(
          Effect.gen(function* () {
            yield* authority.forJob(params.reviewId, "read");
            const job = yield* store.get(params.reviewId);
            const events = yield* store.events(params.reviewId);
            const stored = yield* attempts.listForReview(params.reviewId).pipe(
              Effect.mapError(
                () =>
                  new C.ReviewError({
                    code: "DEEP_SECURITY_UNAVAILABLE",
                    message: "Deep security attempt records are unavailable.",
                    field: null,
                    retry: "none",
                  }),
              ),
            );
            const status = yield* settings.status().pipe(Effect.catch(() => Effect.succeed(null)));
            const availability: C.DeepSecurityAvailability =
              status === null || status.credential === "unavailable"
                ? "unavailable"
                : status.enabled
                  ? status.ready
                    ? "ready"
                    : "unavailable"
                  : "disabled";
            return {
              reviewId: params.reviewId,
              availability,
              attempts: stored.map((attempt) => ({
                attemptId: attempt.request.attemptId,
                phase: attempt.status.phase,
                state: C.deepSecurityAttemptState({
                  phase: attempt.status.phase,
                  capacityReleased: attempt.status.capacityReleased,
                  startUncertain: attempt.status.flowRef === null,
                  reviewCancelled: job?.state === "cancelled",
                }),
                capacityReleased: attempt.status.capacityReleased,
                startedAt: attempt.startedAt,
              })),
              handoffs: handoffsFromEvents(events),
              // Read-granted clients get the same server-derived list as the owner settings view.
              unmetRequirements:
                status?.unmetRequirements ?? DeepQualification.qualification.unmetRequirements,
            };
          }),
        ),
      );
  }),
).pipe(Layer.provide(authenticatedAuthLayer));
