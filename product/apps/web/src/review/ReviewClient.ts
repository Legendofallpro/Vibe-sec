import * as C from "@t3tools/contracts";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { environmentEndpointUrl } from "@t3tools/client-runtime/environment";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { makeEnvironmentHttpApiGroupClient } from "@t3tools/client-runtime/rpc";
import {
  executeAuthenticatedEnvironmentHttpRequest,
  RemoteEnvironmentAuthorization,
  type EnvironmentHttpAuthHeaders,
} from "@t3tools/client-runtime/state/environmentHttpAuth";
import { Data, Effect, Schema, Stream } from "effect";
import type { HttpClient, HttpMethod } from "effect/unstable/http";
import { AtomRegistry } from "effect/unstable/reactivity";

type Api = Effect.Success<ReturnType<typeof makeEnvironmentHttpApiGroupClient<"reviews">>>;
type MonitorApi = Effect.Success<ReturnType<typeof makeEnvironmentHttpApiGroupClient<"monitors">>>;
type DeepSecurityApi = Effect.Success<
  ReturnType<typeof makeEnvironmentHttpApiGroupClient<"deepSecurity">>
>;
class ReviewPreparationStatusUnavailable extends Data.TaggedError(
  "ReviewPreparationStatusUnavailable",
)<{ readonly message: string }> {}
const authorizationServices = Effect.all({
  signer: Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
  remoteAuthorization: Effect.serviceOption(RemoteEnvironmentAuthorization),
});
export type ReviewEffectRunner = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  options?: { readonly signal?: AbortSignal },
) => Promise<A>;
const isPublicError = Schema.is(Schema.Union([C.ReviewHttpError, C.ReviewHttpForbiddenError]));
const requestError = (cause: unknown) => {
  let current = cause;
  // The shared authorization boundary wraps declared endpoint errors in its transport cause.
  for (let depth = 0; depth < 4; depth++) {
    if (isPublicError(current))
      return Object.assign(new Error(current.message), {
        code: current.code,
        retry: current.retry,
        locator: current.locator,
      });
    if (typeof current !== "object" || current === null || !("cause" in current)) break;
    current = current.cause;
  }
  return new Error(
    "The selected environment could not complete the review request. Check session access, setup and recorded limits; retry keeps the original Create request.",
  );
};
const runConnected: ReviewEffectRunner = async (effect, options) => {
  options?.signal?.throwIfAborted();
  const [{ connectionAtomRuntime }, { appAtomRegistry }] = await Promise.all([
    import("../connection/runtime"),
    import("../rpc/atomRegistry"),
  ]);
  const context = await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime),
    options,
  );
  options?.signal?.throwIfAborted();
  return Effect.runPromise(effect.pipe(Effect.provide(context)), options);
};

const decodeReport = Schema.decodeUnknownSync(C.JsonObject);
const isReportObject = Schema.is(C.JsonObject);

/** Read the server's public report projection without deriving availability or evidence decisions. */
export function readProviderReviewAttempts(report: C.ReviewExport): ReadonlyArray<C.JsonObject> {
  if (report.format !== "json") return [];
  try {
    const decoded = decodeReport(JSON.parse(report.content));
    const body = isReportObject(decoded.report) ? decoded.report : decoded;
    return Array.isArray(body.providerAttempts) ? body.providerAttempts.filter(isReportObject) : [];
  } catch {
    return [];
  }
}

/** Uses the selected existing connection. It stores neither application tokens nor provider keys. */
export class ReviewClient {
  constructor(
    readonly environmentId: C.EnvironmentId,
    private readonly options: {
      readonly prepared?: () => PreparedConnection | null | Promise<PreparedConnection | null>;
      readonly run?: ReviewEffectRunner;
    } = {},
  ) {}
  private async send<A, E>(
    operation: (prepared: PreparedConnection) => Effect.Effect<A, E, HttpClient.HttpClient>,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const prepared = await Promise.resolve()
      .then(() =>
        this.options.prepared
          ? this.options.prepared()
          : import("../state/session").then(({ awaitPreparedConnection }) =>
              awaitPreparedConnection(this.environmentId),
            ),
      )
      .catch(() => null);
    signal?.throwIfAborted();
    if (!prepared || prepared.environmentId !== this.environmentId)
      throw new Error("Reconnect the selected environment to use Reviews.");
    try {
      return await (this.options.run ?? runConnected)(
        operation(prepared),
        signal ? { signal } : {},
      );
    } catch (cause) {
      throw requestError(cause);
    }
  }
  private request<A, E>(
    method: HttpMethod.HttpMethod,
    path: string,
    operation: (client: Api, headers: EnvironmentHttpAuthHeaders) => Effect.Effect<A, E>,
  ) {
    return this.send((prepared) =>
      Effect.gen(function* () {
        const services = yield* authorizationServices;
        return yield* executeAuthenticatedEnvironmentHttpRequest({
          prepared,
          ...services,
          method,
          group: "reviews",
          timeoutMs: 60000,
          url: (base) => environmentEndpointUrl(base, path),
          request: ({ client, headers }) => operation(client, headers),
        });
      }),
    );
  }
  private monitorRequest<A, E>(
    method: HttpMethod.HttpMethod,
    path: string,
    operation: (client: MonitorApi, headers: EnvironmentHttpAuthHeaders) => Effect.Effect<A, E>,
  ) {
    return this.send((prepared) =>
      Effect.gen(function* () {
        const services = yield* authorizationServices;
        return yield* executeAuthenticatedEnvironmentHttpRequest({
          prepared,
          ...services,
          method,
          group: "monitors",
          timeoutMs: 60000,
          url: (base) => environmentEndpointUrl(base, path),
          request: ({ client, headers }) => operation(client, headers),
        });
      }),
    );
  }
  private deepSecurityRequest<A, E>(
    method: HttpMethod.HttpMethod,
    path: string,
    operation: (
      client: DeepSecurityApi,
      headers: EnvironmentHttpAuthHeaders,
    ) => Effect.Effect<A, E>,
  ) {
    return this.send((prepared) =>
      Effect.gen(function* () {
        const services = yield* authorizationServices;
        return yield* executeAuthenticatedEnvironmentHttpRequest({
          prepared,
          ...services,
          method,
          group: "deepSecurity",
          timeoutMs: 60000,
          url: (base) => environmentEndpointUrl(base, path),
          request: ({ client, headers }) => operation(client, headers),
        });
      }),
    );
  }
  create(input: C.CreateReviewInput, idempotencyKey: string) {
    return this.request("POST", "/api/v1/reviews", (client, headers) =>
      client.create({ headers, payload: { input, idempotencyKey } }),
    );
  }
  inspect(reviewId: C.ReviewId) {
    return this.request(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}`,
      (client, headers) => client.inspect({ headers, params: { reviewId } }),
    );
  }
  list(cursor: string | null = null, limit = 50) {
    return this.request("GET", "/api/v1/reviews", (client, headers) =>
      client.list({ headers, query: { ...(cursor === null ? {} : { cursor }), limit } }),
    );
  }
  secretPreparation(reviewId: C.ReviewId) {
    return this.request(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/secret-preparation`,
      (client, headers) => client.secretPreparation({ headers, params: { reviewId } }),
    );
  }
  findings(reviewId: C.ReviewId) {
    return this.request(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/findings`,
      (client, headers) => client.findings({ headers, params: { reviewId } }),
    );
  }
  plainBaseline(reviewId: C.ReviewId) {
    return this.request(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/plain-baseline`,
      (client, headers) => client.plainBaseline({ headers, params: { reviewId } }),
    );
  }
  startPlainBaseline(reviewId: C.ReviewId) {
    return this.request(
      "POST",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/plain-baseline`,
      (client, headers) => client.startPlainBaseline({ headers, params: { reviewId } }),
    );
  }
  findingViews(repositoryId: string) {
    return this.request("GET", "/api/v1/review-findings", (client, headers) =>
      client.findingViews({ headers, query: { repositoryId } }),
    );
  }
  listMonitors(repositoryId?: string) {
    return this.monitorRequest("GET", "/api/v1/review-monitors", (client, headers) =>
      client.listMonitors({
        headers,
        query: repositoryId === undefined ? {} : { repositoryId },
      }),
    );
  }
  createMonitor(config: C.MonitorConfig) {
    return this.monitorRequest("POST", "/api/v1/review-monitors", (client, headers) =>
      client.createMonitor({ headers, payload: config }),
    );
  }
  pauseMonitor(monitorId: C.MonitorId) {
    return this.monitorRequest(
      "POST",
      `/api/v1/review-monitors/${encodeURIComponent(monitorId)}/pause`,
      (client, headers) => client.pauseMonitor({ headers, params: { monitorId } }),
    );
  }
  resumeMonitor(monitorId: C.MonitorId) {
    return this.monitorRequest(
      "POST",
      `/api/v1/review-monitors/${encodeURIComponent(monitorId)}/resume`,
      (client, headers) => client.resumeMonitor({ headers, params: { monitorId } }),
    );
  }
  removeMonitor(monitorId: C.MonitorId) {
    return this.monitorRequest(
      "DELETE",
      `/api/v1/review-monitors/${encodeURIComponent(monitorId)}`,
      (client, headers) => client.removeMonitor({ headers, params: { monitorId } }),
    );
  }
  coverage(reviewId: C.ReviewId) {
    return this.request(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/coverage`,
      (client, headers) => client.coverage({ headers, params: { reviewId } }),
    );
  }
  deepSecurity(reviewId: C.ReviewId) {
    return this.deepSecurityRequest(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/deep-security`,
      (client, headers) => client.deepSecurityJob({ headers, params: { reviewId } }),
    );
  }
  deepSecuritySettings() {
    return this.deepSecurityRequest(
      "GET",
      "/api/reviews/settings/deep-security",
      (client, headers) => client.deepSecurityStatus({ headers }),
    );
  }
  deepSecuritySave(edit: C.DeepSecuritySettingsEdit) {
    return this.deepSecurityRequest(
      "POST",
      "/api/reviews/settings/deep-security",
      (client, headers) => client.deepSecuritySave({ headers, payload: edit }),
    );
  }
  replay(reviewId: C.ReviewId, afterSequence: number) {
    return this.request(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/events/replay`,
      (client, headers) =>
        client.replay({ headers, params: { reviewId }, query: { afterSequence } }),
    );
  }
  evidence(reviewId: C.ReviewId, artifactId: C.ArtifactId) {
    return this.request(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/evidence/${encodeURIComponent(artifactId)}`,
      (client, headers) => client.evidence({ headers, params: { reviewId, artifactId } }),
    );
  }
  cancel(reviewId: C.ReviewId, reason: string) {
    return this.request(
      "POST",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/cancel`,
      (client, headers) => client.cancel({ headers, params: { reviewId }, payload: { reason } }),
    );
  }
  export(
    reviewId: C.ReviewId,
    format: "json" | "markdown",
    projection: "original" | "prepared-view-v1" = "original",
  ) {
    return this.request(
      "GET",
      `/api/v1/reviews/${encodeURIComponent(reviewId)}/export`,
      (client, headers) =>
        client.export({ headers, params: { reviewId }, query: { format, projection } }),
    );
  }
  prepareRequirements(payload: C.ReviewPreparationInput) {
    return this.request("POST", "/api/v1/reviews/requirements/prepare", (client, headers) =>
      client.prepare({ headers, payload }),
    );
  }
  settings() {
    return this.request("GET", "/api/reviews/settings/status", (client, headers) =>
      client.settings({ headers, query: { projection: "secret-preparation-v1" } }).pipe(
        Effect.filterOrFail(
          (status): status is C.PublicReviewSettingsV2 =>
            "schemaVersion" in status && status.schemaVersion === 2,
          () =>
            new ReviewPreparationStatusUnavailable({
              message: "The selected environment does not support explicit preparation status.",
            }),
        ),
      ),
    );
  }
  capabilities(id: C.ConnectionId, model: string, role: C.ReviewRole) {
    return this.request(
      "GET",
      `/api/reviews/settings/connections/${encodeURIComponent(id)}/capabilities`,
      (client, headers) =>
        client.connectionCapabilities({ headers, params: { id }, query: { model, role } }),
    );
  }
  saveConnection(connection: C.ReviewConnectionCommand, secret?: string) {
    return this.request("POST", "/api/reviews/settings/connections", (client, headers) =>
      client.saveConnection({
        headers,
        payload: { connection, ...(secret === undefined ? {} : { secret }) },
      }),
    );
  }
  putCredential(id: string, secret: string) {
    return this.request(
      "POST",
      `/api/reviews/settings/connections/${encodeURIComponent(id)}/credential`,
      (client, headers) => client.putCredential({ headers, params: { id }, payload: { secret } }),
    );
  }
  removeCredential(id: string) {
    return this.request(
      "POST",
      `/api/reviews/settings/connections/${encodeURIComponent(id)}/remove-credential`,
      (client, headers) => client.removeCredential({ headers, params: { id } }),
    );
  }
  retireConnection(id: string) {
    return this.request(
      "POST",
      `/api/reviews/settings/connections/${encodeURIComponent(id)}/retire`,
      (client, headers) => client.retireConnection({ headers, params: { id } }),
    );
  }
  saveExecution(payload: C.ReviewExecutionCommand) {
    return this.request("POST", "/api/reviews/settings/execution", (client, headers) =>
      client.saveExecution({ headers, payload }),
    );
  }
  retireExecution(id: string) {
    return this.request(
      "POST",
      `/api/reviews/settings/execution/${encodeURIComponent(id)}/retire`,
      (client, headers) => client.retireExecution({ headers, params: { id } }),
    );
  }
  saveProfile(payload: C.ReviewProfileEdit) {
    return this.request("POST", "/api/reviews/settings/profiles", (client, headers) =>
      client.saveProfile({ headers, payload }),
    );
  }
  retireProfile(id: string) {
    return this.request(
      "POST",
      `/api/reviews/settings/profiles/${encodeURIComponent(id)}/retire`,
      (client, headers) => client.retireProfile({ headers, params: { id } }),
    );
  }
  registerRepository(payload: C.ReviewRepositoryRegistration) {
    return this.request("POST", "/api/reviews/settings/repositories", (client, headers) =>
      client.registerRepository({ headers, payload }),
    );
  }
  retireRepository(id: string) {
    return this.request(
      "POST",
      `/api/reviews/settings/repositories/${encodeURIComponent(id)}/retire`,
      (client, headers) => client.retireRepository({ headers, params: { id } }),
    );
  }
  targetProfiles(repositoryId: string) {
    return this.request("GET", "/api/reviews/settings/targets", (client, headers) =>
      client.targetProfiles({ headers, query: { repositoryId } }),
    );
  }
  saveTargetProfile(payload: C.TargetProfileRegistration) {
    return this.request("POST", "/api/reviews/settings/targets", (client, headers) =>
      client.saveTargetProfile({ headers, payload }),
    );
  }
  removeTargetProfile(repositoryId: string, profileId: string) {
    return this.request("POST", "/api/reviews/settings/targets/remove", (client, headers) =>
      client.removeTargetProfile({ headers, payload: { repositoryId, profileId } }),
    );
  }
  saveSource(payload: C.ReviewSourceEdit) {
    return this.request("POST", "/api/reviews/settings/sources", (client, headers) =>
      client.saveSource({ headers, payload }),
    );
  }
  retireSource(repositoryId: string, sourceId: string) {
    return this.request("POST", "/api/reviews/settings/sources/retire", (client, headers) =>
      client.retireSource({ headers, payload: { repositoryId, sourceId } }),
    );
  }
  activateSources() {
    return this.request("POST", "/api/reviews/settings/sources/activate", (client, headers) =>
      client.activateSources({ headers }),
    );
  }
  grantCurrentSession(payload: ReadonlyArray<C.ReviewGrant>) {
    return this.request("POST", "/api/reviews/grants", (client, headers) =>
      client.grantCurrentSession({ headers, payload }),
    );
  }
  issueToken(payload: C.ReviewTokenInput) {
    return this.request("POST", "/api/reviews/tokens", (client, headers) =>
      client.issueToken({ headers, payload }),
    );
  }
  revokeToken(sessionId: C.AuthSessionId) {
    return this.request("POST", "/api/reviews/tokens/revoke", (client, headers) =>
      client.revokeToken({ headers, payload: { sessionId } }),
    );
  }

  projects() {
    return this.send((prepared) =>
      Effect.gen(function* () {
        const services = yield* authorizationServices;
        return yield* executeAuthenticatedEnvironmentHttpRequest({
          prepared,
          ...services,
          method: "GET",
          group: "projects",
          timeoutMs: 60000,
          url: (base) => environmentEndpointUrl(base, "/api/projects"),
          request: ({ client, headers }) => client.snapshot({ headers }),
        });
      }),
    ).then(({ projects }) =>
      projects
        .filter((project) => project.deletedAt === null)
        .map(({ id, title }) => ({ id, title })),
    );
  }

  /** The selected connection consumes typed SSE and resumes after the last accepted recorded ID. */
  subscribe(
    reviewId: C.ReviewId,
    afterSequence: number,
    onEvents: (events: ReadonlyArray<C.ReviewEvent>) => void,
    onError: (error: Error) => void,
  ) {
    let sequence = afterSequence;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const connect = async () => {
      try {
        await this.send(
          (prepared) =>
            Effect.gen(function* () {
              const services = yield* authorizationServices;
              const recorded = yield* executeAuthenticatedEnvironmentHttpRequest({
                prepared,
                ...services,
                method: "GET",
                group: "reviews",
                timeoutMs: 60000,
                url: (base) =>
                  environmentEndpointUrl(
                    base,
                    `/api/v1/reviews/${encodeURIComponent(reviewId)}/events`,
                  ),
                request: ({ client, headers }) =>
                  client.events({
                    headers: { ...headers, "last-event-id": String(sequence) },
                    params: { reviewId },
                    query: { afterSequence: sequence },
                  }),
              });
              yield* Stream.runForEachArray(recorded, (messages) =>
                Effect.sync(() => {
                  if (controller.signal.aborted) return;
                  let nextSequence = sequence;
                  const fresh: C.ReviewEvent[] = [];
                  for (const message of messages) {
                    const event = message.data;
                    if (event.reviewId !== reviewId || message.id !== String(event.sequence))
                      throw new Error(
                        "The recorded event identity is invalid. Reconnect to recover it.",
                      );
                    if (event.sequence <= nextSequence) continue;
                    if (event.sequence !== nextSequence + 1)
                      throw new Error(
                        "The recorded event sequence has a gap. Reconnect to recover it.",
                      );
                    fresh.push(event);
                    nextSequence = event.sequence;
                  }
                  if (fresh.length) {
                    onEvents(fresh);
                    sequence = nextSequence;
                  }
                }),
              );
            }),
          controller.signal,
        );
      } catch (cause) {
        if (!controller.signal.aborted)
          onError(cause instanceof Error ? cause : requestError(cause));
      }
      if (!controller.signal.aborted)
        timer = setTimeout(() => {
          void connect();
        }, 1000);
    };
    void connect();
    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }
}
