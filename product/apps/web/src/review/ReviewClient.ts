import type * as C from "@t3tools/contracts";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { environmentEndpointUrl } from "@t3tools/client-runtime/environment";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { makeEnvironmentHttpApiGroupClient } from "@t3tools/client-runtime/rpc";
import {
  executeAuthenticatedEnvironmentHttpRequest,
  RemoteEnvironmentAuthorization,
  type EnvironmentHttpAuthHeaders,
} from "@t3tools/client-runtime/state/environmentHttpAuth";
import { Effect } from "effect";
import type { HttpClient, HttpMethod } from "effect/unstable/http";
import { AtomRegistry } from "effect/unstable/reactivity";

type Api = Effect.Success<ReturnType<typeof makeEnvironmentHttpApiGroupClient<"reviews">>>;
const authorizationServices = Effect.all({
  signer: Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
  remoteAuthorization: Effect.serviceOption(RemoteEnvironmentAuthorization),
});
export type ReviewEffectRunner = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
) => Promise<A>;
const runConnected: ReviewEffectRunner = async (effect) => {
  const [{ connectionAtomRuntime }, { appAtomRegistry }] = await Promise.all([
    import("../connection/runtime"),
    import("../rpc/atomRegistry"),
  ]);
  const context = await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime),
  );
  return Effect.runPromise(effect.pipe(Effect.provide(context)));
};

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
  ) {
    const prepared = await Promise.resolve()
      .then(() =>
        this.options.prepared
          ? this.options.prepared()
          : import("../state/session").then(({ readPreparedConnection }) =>
              readPreparedConnection(this.environmentId),
            ),
      )
      .catch(() => null);
    if (!prepared || prepared.environmentId !== this.environmentId)
      throw new Error("Reconnect the selected environment to use Reviews.");
    try {
      return await (this.options.run ?? runConnected)(operation(prepared));
    } catch {
      throw new Error(
        "The selected environment could not complete the review request. Check session access, setup and recorded limits; retry keeps the original Create request.",
      );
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
  create(input: C.CreateReviewInput, idempotencyKey: string) {
    return this.request("POST", "/api/reviews", (client, headers) =>
      client.create({ headers, payload: { input, idempotencyKey } }),
    );
  }
  inspect(reviewId: C.ReviewId) {
    return this.request("GET", `/api/reviews/${encodeURIComponent(reviewId)}`, (client, headers) =>
      client.inspect({ headers, params: { reviewId } }),
    );
  }
  list(cursor: string | null = null, limit = 50) {
    return this.request("GET", "/api/reviews", (client, headers) =>
      client.list({ headers, query: { ...(cursor === null ? {} : { cursor }), limit } }),
    );
  }
  findings(reviewId: C.ReviewId) {
    return this.request(
      "GET",
      `/api/reviews/${encodeURIComponent(reviewId)}/findings`,
      (client, headers) => client.findings({ headers, params: { reviewId } }),
    );
  }
  replay(reviewId: C.ReviewId, afterSequence: number) {
    return this.request(
      "GET",
      `/api/reviews/${encodeURIComponent(reviewId)}/events`,
      (client, headers) =>
        client.events({ headers, params: { reviewId }, query: { afterSequence } }),
    );
  }
  evidence(reviewId: C.ReviewId, artifactId: C.ArtifactId) {
    return this.request(
      "GET",
      `/api/reviews/${encodeURIComponent(reviewId)}/evidence/${encodeURIComponent(artifactId)}`,
      (client, headers) => client.evidence({ headers, params: { reviewId, artifactId } }),
    );
  }
  cancel(reviewId: C.ReviewId, reason: string) {
    return this.request(
      "POST",
      `/api/reviews/${encodeURIComponent(reviewId)}/cancel`,
      (client, headers) => client.cancel({ headers, params: { reviewId }, payload: { reason } }),
    );
  }
  export(reviewId: C.ReviewId, format: "json" | "markdown") {
    return this.request(
      "GET",
      `/api/reviews/${encodeURIComponent(reviewId)}/export`,
      (client, headers) => client.export({ headers, params: { reviewId }, query: { format } }),
    );
  }
  prepareRequirements(payload: C.ReviewPreparationInput) {
    return this.request("POST", "/api/reviews/requirements/prepare", (client, headers) =>
      client.prepare({ headers, payload }),
    );
  }
  settings() {
    return this.request("GET", "/api/reviews/settings/status", (client, headers) =>
      client.settings({ headers }),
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

  /** Finite backend replay plus bounded refresh. A reconnect resumes after the last delivered event. */
  subscribe(
    reviewId: C.ReviewId,
    afterSequence: number,
    onEvents: (events: ReadonlyArray<C.ReviewEvent>) => void,
    onError: (error: Error) => void,
  ) {
    let sequence = afterSequence;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const replay = async () => {
      try {
        const recorded = await this.replay(reviewId, sequence);
        if (stopped) return;
        const ordered = recorded
          .filter((event) => event.reviewId === reviewId && event.sequence > sequence)
          .sort((a, b) => a.sequence - b.sequence);
        const unique = ordered.filter(
          (event, index) => index === 0 || ordered[index - 1]!.sequence !== event.sequence,
        );
        if (unique.some((event, index) => event.sequence !== sequence + index + 1))
          throw new Error("The recorded event sequence has a gap. Reconnect to recover it.");
        if (unique.length) {
          onEvents(unique);
          sequence = unique[unique.length - 1]!.sequence;
        }
      } catch (error) {
        if (!stopped)
          onError(error instanceof Error ? error : new Error("Review progress is unavailable."));
      }
      if (!stopped)
        timer = setTimeout(() => {
          void replay();
        }, 2000);
    };
    void replay();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }
}
