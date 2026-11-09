/**
 * Replays an OpenCode 2 transcript at the HTTP boundary: the real
 * `@opencode/client` and the adapter's event reader run against an
 * `HttpClient` that answers from the transcript, so request encoding and
 * response decoding are both exercised.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderInstanceId,
  ProviderReplayEntry,
  ProviderSessionId,
  ThreadId,
  type ProviderReplayTranscript,
} from "@t3tools/contracts";
import * as C from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Review from "../ProviderReview.ts";
import { McpRegistrySettle } from "./OpenCode2Review.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/unstable/http/HttpClient";
import * as HttpClientError from "effect/unstable/http/HttpClientError";
import * as HttpClientResponse from "effect/unstable/http/HttpClientResponse";
import * as UrlParams from "effect/unstable/http/UrlParams";

import * as ServerConfig from "../../config.ts";
import * as OpenCode2Client from "../../provider/opencode2/OpenCode2Client.ts";
import * as OpenCode2Server from "../../provider/opencode2/OpenCode2Server.ts";
import * as IdAllocator from "../IdAllocator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import type { ProviderReplayGate } from "../testkit/ProviderReplayGate.testkit.ts";
import {
  makeReplayServerConfig,
  type OrchestratorV2ProviderReplayHarness,
} from "../testkit/ProviderReplayHarness.ts";
import { OPENCODE_PROVIDER } from "./OpenCodeAdapterV2.ts";
import {
  OpenCodeReplayController,
  OpenCodeReplayTranscriptDecodeError,
} from "./OpenCodeAdapterV2.testkit.ts";
import * as OpenCode2AdapterV2 from "./OpenCode2AdapterV2.ts";

export const OPENCODE2_HTTP_PROTOCOL = "opencode2-http.sse" as const;
const BASE_URL = "http://opencode2.replay";
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const OpenCode2ReplayTranscript = Schema.Struct({
  provider: Schema.Literal(OPENCODE_PROVIDER),
  protocol: Schema.Literal(OPENCODE2_HTTP_PROTOCOL),
  version: Schema.String,
  scenario: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  entries: Schema.Array(ProviderReplayEntry),
});
type OpenCode2ReplayTranscript = typeof OpenCode2ReplayTranscript.Type;
const decodeOpenCode2ReplayTranscript = Schema.decodeUnknownEffect(OpenCode2ReplayTranscript);

/** Names a request the way the recordings do: the client operation and its JSON input. */
const operationOf = (
  method: string,
  path: string,
  query: Record<string, unknown>,
  body: unknown,
) => {
  const session = /^\/api\/session\/([^/]+)(\/.*)?$/.exec(path);
  if (method === "GET" && path === "/api/event") return { type: "event.subscribe" };
  if (method === "GET" && path === "/api/model") return { type: "model.list", input: query };
  if (method === "GET" && path === "/api/agent") return { type: "agent.list", input: query };
  if (method === "POST" && path === "/api/session") return { type: "session.create", input: body };
  if (method === "GET" && path === "/api/session/active") return { type: "session.active" };
  if (method === "GET" && path === "/api/command") return { type: "command.list", input: query };
  const mcp = /^\/api\/experimental\/mcp\/([^/]+)$/.exec(path);
  if (mcp !== null && method === "PUT") {
    return { type: "mcp.add", input: { server: mcp[1], ...query, ...(body as object) } };
  }
  if (mcp !== null && method === "DELETE") {
    return { type: "mcp.remove", input: { server: mcp[1], ...query } };
  }
  const entry = /^\/api\/experimental\/session\/([^/]+)\/instructions\/entries\/([^/]+)$/.exec(
    path,
  );
  if (entry !== null && method === "PUT") {
    return {
      type: "session.instructions.entry.put",
      input: { sessionID: entry[1], key: entry[2], ...(body as object) },
    };
  }
  if (method === "GET" && path === "/api/skill") return { type: "skill.list", input: query };
  if (session !== null) {
    const [, sessionID, rest = ""] = session;
    // The client sends absent optional fields as `null`; recordings omit them.
    const fields = Object.entries((body ?? {}) as Record<string, unknown>).filter(
      ([, value]) => value !== null,
    );
    const input = { sessionID, ...query, ...Object.fromEntries(fields) };
    if (method === "GET" && rest === "") return { type: "session.get", input };
    if (method === "DELETE" && rest === "") return { type: "session.remove", input };
    if (method === "PATCH" && rest === "") return { type: "session.update", input };
    if (method === "POST" && rest === "/prompt") return { type: "session.prompt", input };
    if (method === "POST" && rest === "/command") return { type: "session.command", input };
    if (method === "POST" && rest === "/compact") return { type: "session.compact", input };
    if (method === "POST" && rest === "/interrupt") return { type: "session.interrupt", input };
    if (method === "POST" && rest === "/model") return { type: "session.switchModel", input };
    if (method === "POST" && rest === "/agent") return { type: "session.switchAgent", input };
    if (method === "POST" && rest === "/move") return { type: "session.move", input };
    if (method === "POST" && rest === "/synthetic") return { type: "session.synthetic", input };
    if (method === "POST" && rest === "/fork") return { type: "session.fork", input };
    if (method === "POST" && rest === "/revert/stage") {
      return { type: "session.revert.stage", input };
    }
    if (method === "POST" && rest === "/revert/commit") {
      return { type: "session.revert.commit", input };
    }
    if (method === "DELETE" && rest === "/revert") return { type: "session.revert.clear", input };
    const inbox = /^\/inbox\/([^/]+)$/.exec(rest);
    if (method === "DELETE" && inbox !== null) {
      // T3's steer ids carry `:`, which the path encodes.
      const inboxID = decodeURIComponent(inbox[1] ?? "");
      return { type: "session.inbox.cancel", input: { ...input, inboxID } };
    }
    if (method === "GET" && rest === "/message") return { type: "message.list", input };
    if (method === "GET" && rest === "/permission") return { type: "permission.list", input };
    if (method === "GET" && rest === "/form") return { type: "session.form.list", input };
    const form = /^\/form\/([^/]+)(\/reply)?$/.exec(rest);
    if (form !== null) {
      const formInput = { ...input, formID: form[1] };
      if (method === "POST" && form[2] !== undefined) {
        return { type: "session.form.reply", input: formInput };
      }
      if (method === "DELETE") return { type: "session.form.cancel", input: formInput };
    }
    const permission = /^\/permission\/([^/]+)\/reply$/.exec(rest);
    if (method === "POST" && permission !== null) {
      return { type: "permission.reply", input: { ...input, requestID: permission[1] } };
    }
  }
  return { type: `${method} ${path}`, input: { ...query, body } };
};

/**
 * An `HttpClient` that answers every request from the transcript. A successful
 * `runtime_exit` ends the event stream: the server has stopped. When entries
 * follow it, the server was restarted and the next `event.subscribe` opens its
 * new stream; a transcript that ends there stays down, so every later request
 * fails to connect as it would against a stopped server.
 */
const replayHttpClient = (
  controller: OpenCodeReplayController,
  replayGate: ProviderReplayGate | undefined,
) =>
  HttpClient.make((request, url) =>
    Effect.tryPromise({
      try: async () => {
        if (controller.exited && controller.finished) {
          throw new Error("The replayed OpenCode server has exited.");
        }
        const raw =
          request.body._tag === "Uint8Array"
            ? new TextDecoder().decode(request.body.body)
            : undefined;
        const query = UrlParams.toRecord(UrlParams.fromInput(url.searchParams));
        const operation = operationOf(
          request.method,
          url.pathname,
          query,
          raw === undefined ? undefined : decodeJson(raw),
        );
        // The event stream and requests are separate connections: a request
        // is matched only once what was recorded before it was delivered.
        if (operation.type !== "event.subscribe") await controller.untilInboundDelivered();
        await controller.expectOutbound(operation);
        if (operation.type === "event.subscribe") {
          controller.exited = false;
          const encoder = new TextEncoder();
          const events = controller.events(undefined, replayGate?.beforeEmit);
          const frames = events[Symbol.asyncIterator]();
          const body = new ReadableStream<Uint8Array>({
            async pull(stream) {
              const next = await frames.next();
              if (next.done === true) stream.close();
              else stream.enqueue(encoder.encode(`data: ${encodeJson(next.value)}\n\n`));
            },
          });
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        }
        // Recorded responses are the raw HTTP bodies; `null` is an empty 204.
        // `{ status, body }` replays an error status and `"<hang>"` never answers.
        const body = await controller.response(operation.type);
        if (body === "<hang>") return new Promise<Response>(() => {});
        if (typeof body === "object" && body !== null && "status" in body && "body" in body) {
          return new Response(encodeJson(body.body), {
            status: Number(body.status),
            headers: { "content-type": "application/json" },
          });
        }
        return body === null
          ? new Response(null, { status: 204 })
          : new Response(encodeJson(body), { headers: { "content-type": "application/json" } });
      },
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        }),
    }).pipe(Effect.map((response) => HttpClientResponse.fromWeb(request, response))),
  );

/**
 * An OpenCode 2 server that answers from `transcript`, checking at scope close
 * that the transcript ran out.
 */
export const replayServer = (
  transcript: ProviderReplayTranscript,
  options?: {
    readonly external?: boolean;
    readonly replayGate?: ProviderReplayGate;
    /** Counts the connections currently lent out, as the server owner's borrowers. */
    readonly borrowers?: { current: number };
  },
) =>
  Effect.gen(function* () {
    const controller = new OpenCodeReplayController(transcript);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        options?.replayGate?.releaseAll();
        controller.assertComplete();
      }),
    );
    const opencode = yield* OpenCode2Client.make.pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        replayHttpClient(controller, options?.replayGate),
      ),
    );
    const connection = {
      ...(yield* opencode.connect({ baseUrl: BASE_URL, password: "replay" })),
      url: BASE_URL,
      version: transcript.version,
      external: options?.external ?? false,
    };
    const borrowers = options?.borrowers;
    return OpenCode2Server.OpenCode2Server.of({
      withConnection: (use) =>
        borrowers === undefined
          ? use(connection)
          : Effect.acquireUseRelease(
              Effect.sync(() => {
                borrowers.current += 1;
              }),
              () => use(connection),
              () =>
                Effect.sync(() => {
                  borrowers.current -= 1;
                }),
            ),
    });
  });

/** The 2.x adapter over a replayed server. */
const makeReplayAdapter = (
  transcript: ProviderReplayTranscript,
  options?: {
    readonly external?: boolean;
    readonly replayGate?: ProviderReplayGate;
    /** Counts the connections currently lent out, as the server owner's borrowers. */
    readonly borrowers?: { current: number };
  },
) =>
  Effect.gen(function* () {
    const server = yield* replayServer(transcript, options);
    return yield* OpenCode2AdapterV2.make(ProviderInstanceId.make("opencode")).pipe(
      Effect.provideService(OpenCode2Server.OpenCode2Server, server),
    );
  });

const replayServerConfig = (scenario: string) =>
  Layer.effect(ServerConfig.ServerConfig, makeReplayServerConfig(scenario).pipe(Effect.orDie)).pipe(
    Layer.provide(NodeServices.layer),
  );

function makeRegistryLayer(
  transcript: OpenCode2ReplayTranscript,
  options?: { readonly replayGate?: ProviderReplayGate },
) {
  return Layer.unwrap(
    makeReplayAdapter(transcript, { external: true, ...options }).pipe(
      Effect.map((adapter) => ProviderAdapterRegistry.makeLayer([adapter])),
    ),
  ).pipe(Layer.provide(Layer.mergeAll(replayServerConfig(transcript.scenario), IdAllocator.layer)));
}

/**
 * An open 2.x session runtime whose server answers from `entries`, for
 * adapter-level tests of failures a real server cannot produce on demand.
 */
export const openCode2ReplayRuntime = (
  entries: ReadonlyArray<ProviderReplayEntry>,
  options?: { readonly external?: boolean; readonly borrowers?: { current: number } },
) =>
  Effect.gen(function* () {
    const adapter = yield* makeReplayAdapter(
      {
        provider: OPENCODE_PROVIDER,
        protocol: OPENCODE2_HTTP_PROTOCOL,
        version: "2.0.18",
        scenario: "opencode2_adapter",
        entries,
      },
      options,
    );
    return yield* adapter.openSession({
      threadId: ThreadId.make("thread:opencode2-adapter"),
      providerSessionId: ProviderSessionId.make("provider-session:opencode2-adapter"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("opencode"),
        model: "opencode/big-pickle",
      },
      // Opened where the adapter tests' threads run, as T3 opens a session for its first thread.
      runtimePolicy: {
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: "/work/opencode2",
      },
    });
  }).pipe(
    Effect.provide(Layer.mergeAll(replayServerConfig("opencode2_adapter"), IdAllocator.layer)),
  );

export const OpenCode2OrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  OpenCode2ReplayTranscript,
  OpenCodeReplayTranscriptDecodeError
> = {
  driver: OPENCODE_PROVIDER,
  decodeTranscript: (transcript: ProviderReplayTranscript) =>
    decodeOpenCode2ReplayTranscript(transcript).pipe(
      Effect.mapError(
        (cause) =>
          new OpenCodeReplayTranscriptDecodeError({
            driver: transcript.provider,
            protocol: transcript.protocol,
            scenario: transcript.scenario,
            cause,
          }),
      ),
    ),
  makeProviderAdapterRegistryLayer: makeRegistryLayer,
};

const encodeReviewJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeReviewBody = Schema.decodeEffect(Schema.fromJsonString(C.JsonObject));
const decodeReviewLocation = Schema.decodeUnknownEffect(
  Schema.Struct({ directory: Schema.String }),
);

export const openCode2ReviewInput: Review.ProviderReviewOpenInput = {
  owner: {
    kind: "review",
    reviewId: C.ReviewId.make("review"),
    taskId: C.TaskId.make("task"),
    attemptId: "attempt",
  },
  providerSessionId: ProviderSessionId.make("review-session"),
  modelSelection: {
    instanceId: ProviderInstanceId.make("opencode"),
    model: "opencode-go/model",
    options: [],
  },
  bindingIdentity: "a".repeat(64),
  profileId: "opencode-2-review-v1",
  location: "/fixture/engine-owned",
  tools: {
    endpoint: "http://127.0.0.1:49999/mcp",
    authorizationHeader: "Bearer task-private",
    inventoryDigest: "b".repeat(64),
  },
};
export const openCode2ReviewFixture = Effect.fnUntraced(function* (
  options: {
    mismatch?:
      | "model"
      | "variant"
      | "location"
      | "id"
      | "rules"
      | "missing-rules"
      | "instructions"
      | "mcp";
    failAt?: string;
    /** The first N tool-server listings report `pending`, as OpenCode 2.2 does mid-handshake. */
    pendingMcpLists?: number;
    external?: boolean;
    version?: string;
    omitVariant?: boolean;
    active?: boolean;
    inbox?: boolean;
    blockedAt?: string;
    instanceId?: C.ProviderInstanceId;
    onMcpRegistration?: (body: C.JsonObject) => Effect.Effect<void>;
    onPrompt?: (prompt: { sessionId: string; text: string }) => Effect.Effect<void>;
  } = {},
) {
  const version = options.version ?? "2.0.18";
  const wire = yield* Queue.unbounded<Uint8Array | Deferred.Deferred<void>, Cause.Done>();
  const wires = new Set([wire]);
  let firstStream = true;
  // A real shared server broadcasts to separate event connections. The fence observes
  // each synthetic transport reader; the real decoder and adapter still decide closure.
  const framesFor = (queue: typeof wire) =>
    Stream.fromPull(
      Effect.succeed(
        Effect.gen(function* () {
          while (true) {
            const frame = yield* Queue.take(queue);
            if (frame instanceof Uint8Array) {
              const chunk: [Uint8Array] = [frame];
              return chunk;
            }
            yield* Deferred.succeed(frame, undefined);
          }
        }),
      ),
    ).pipe(
      Stream.ensuring(
        Effect.sync(() => wires.delete(queue)).pipe(Effect.andThen(Queue.end(queue))),
      ),
    );
  yield* Effect.addFinalizer(() => Effect.forEach(wires, Queue.end, { discard: true }));
  const blocked = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const requests: Array<{ method: string; path: string; query: string; body: C.JsonObject }> = [];
  let sessionId = "ses_pending";
  let location = openCode2ReviewInput.location;
  let mcpName = "";
  let mcpLists = 0;
  let selectedModel: unknown = { providerID: "opencode-go", id: "model", variant: "default" };
  let permissions: unknown = [];
  let instructionValue: unknown = "";
  let borrowers = 0;
  let seq = 0;
  let promptId = "msg_pending";
  type SessionState = { location: string; selectedModel: unknown; permissions: unknown };
  const chatSessions = new Map<string, SessionState>();
  const nativeInfo = (
    id = sessionId,
    state: SessionState = { location, selectedModel, permissions },
  ) => ({
    id: options.mismatch === "id" ? "ses_foreign" : id,
    projectID: "global",
    model:
      options.mismatch === "model"
        ? { providerID: "opencode-go", id: "foreign", variant: "default" }
        : options.mismatch === "variant"
          ? { providerID: "opencode-go", id: "model", variant: "other" }
          : options.omitVariant
            ? { providerID: "opencode-go", id: "model" }
            : state.selectedModel,
    permissions:
      options.mismatch === "missing-rules"
        ? undefined
        : options.mismatch === "rules"
          ? [{ action: "*", resource: "*", effect: "allow" }]
          : state.permissions,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    outcome: "succeeded",
    time: { created: 1, updated: 2, idle: 2 },
    location: { directory: options.mismatch === "location" ? "/foreign" : state.location },
  });
  const emit = (type: string, data: C.JsonObject) =>
    Effect.forEach(
      wires,
      (queue) =>
        Queue.offer(
          queue,
          Buffer.from(
            `data: ${encodeReviewJson({ id: `evt_review_${++seq}`, created: 1, type, data, durable: { aggregateID: typeof data.sessionID === "string" ? data.sessionID : sessionId, seq, version: type === "session.tool.success" || type === "session.tool.failed" ? 2 : 1 } })}\n\n`,
          ),
        ),
      { discard: true },
    );
  const http = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const body =
        request.body._tag === "Uint8Array"
          ? yield* decodeReviewBody(new TextDecoder().decode(request.body.body))
          : {};
      const path = decodeURIComponent(url.pathname);
      requests.push({ method: request.method, path, query: url.search, body });
      if (options.blockedAt !== undefined && path.endsWith(options.blockedAt)) {
        yield* Deferred.succeed(blocked, undefined);
        yield* Deferred.await(release);
      }
      if (
        options.failAt !== undefined &&
        (path === options.failAt ||
          path.endsWith(options.failAt) ||
          (options.failAt === "mcp-add" &&
            path.startsWith("/api/experimental/mcp/") &&
            request.method === "PUT"))
      )
        return HttpClientResponse.fromWeb(
          request,
          new Response(
            encodeReviewJson({ _tag: "UnknownError", message: "private runtime detail" }),
            { status: 500, headers: { "content-type": "application/json" } },
          ),
        );
      if (path === "/api/event") {
        const queue = firstStream
          ? wire
          : yield* Queue.unbounded<Uint8Array | Deferred.Deferred<void>, Cause.Done>();
        firstStream = false;
        wires.add(queue);
        return HttpClientResponse.fromWeb(
          request,
          new Response(
            Stream.toReadableStream(framesFor(queue), { strategy: { highWaterMark: 0 } }),
            { headers: { "content-type": "text/event-stream" } },
          ),
        );
      }
      let response: unknown = null;
      if (path === "/api/info")
        response = { version, pid: 1, urls: [], paths: { tmp: "/fixture" } };
      else if (path === "/api/model") response = { data: [] };
      else if (
        path === "/api/session" &&
        request.method === "POST" &&
        typeof body.id !== "string"
      ) {
        const id = `ses_chat_${chatSessions.size + 1}`;
        const state = {
          location: (yield* decodeReviewLocation(body.location)).directory,
          selectedModel: body.model,
          permissions: body.permissions,
        };
        chatSessions.set(id, state);
        response = { data: nativeInfo(id, state) };
      } else if (path === "/api/session" && request.method === "POST") {
        sessionId = typeof body.id === "string" ? body.id : "ses_review";
        const requestedLocation = yield* decodeReviewLocation(body.location);
        location = requestedLocation.directory;
        selectedModel = body.model;
        permissions = body.permissions;
        response = { data: nativeInfo() };
      } else if (path.startsWith("/api/experimental/mcp/") && request.method === "PUT") {
        mcpName = path.split("/").at(-1)!;
        // The owned server is connected before the session exists, so registration names the location.
        location = new URLSearchParams(url.search).get("location[directory]") ?? location;
        if (options.onMcpRegistration) yield* options.onMcpRegistration(body);
      } else if (path === "/api/mcp")
        response = {
          location: { directory: location },
          data: [
            {
              name: mcpName,
              status: {
                status:
                  mcpLists++ < (options.pendingMcpLists ?? 0)
                    ? "pending"
                    : options.mismatch === "mcp"
                      ? "disabled"
                      : "connected",
              },
            },
            { name: "sibling", status: { status: "connected" } },
          ],
        };
      else if (path.endsWith("/instructions/entries/t3-review") && request.method === "PUT")
        instructionValue = body.value;
      else if (path.endsWith("/instructions/entries"))
        response = {
          data: [
            {
              key: "t3-review",
              value:
                options.mismatch === "instructions" ? "foreign instructions" : instructionValue,
            },
          ],
        };
      else if (path === "/api/session/active")
        response = {
          data: options.active
            ? { [sessionId]: { type: "running" }, ses_sibling: { type: "running" } }
            : { ses_sibling: { type: "running" } },
        };
      else if (path.endsWith("/inbox"))
        response = {
          data: options.inbox
            ? [
                {
                  id: promptId,
                  sessionID: sessionId,
                  type: "user",
                  delivery: "steer",
                  payload: { text: "pending" },
                  time: { created: 1 },
                },
              ]
            : [],
        };
      else if (path.endsWith("/permission") || path.endsWith("/form")) response = { data: [] };
      else if (path.endsWith("/interrupt")) response = { interrupted: true };
      else if (path.endsWith("/prompt")) {
        promptId = typeof body.id === "string" ? body.id : "msg_review";
        if (options.onPrompt && typeof body.text === "string")
          yield* options.onPrompt({ sessionId, text: body.text });
        response = {
          data: {
            id: promptId,
            sessionID: sessionId,
            time: { created: 1 },
            type: "user",
            delivery: "steer",
            payload: { text: body.text },
          },
        };
      } else if (request.method === "GET" && chatSessions.has(path.split("/").at(-1)!)) {
        const id = path.split("/").at(-1)!;
        response = { data: nativeInfo(id, chatSessions.get(id)!) };
      } else if (request.method === "PUT" && path.endsWith("/permissions")) response = null;
      else if (path === `/api/session/${sessionId}` && request.method === "GET")
        response = { data: nativeInfo() };
      else if (
        !(path.startsWith("/api/experimental/mcp/") && request.method === "DELETE") &&
        !(path === `/api/session/${sessionId}` && request.method === "DELETE")
      )
        return yield* Effect.die(`Unexpected review fixture operation ${request.method} ${path}`);
      return HttpClientResponse.fromWeb(
        request,
        response === null
          ? new Response(null, { status: 204 })
          : new Response(encodeReviewJson(response), {
              headers: { "content-type": "application/json" },
            }),
      );
    }).pipe(Effect.orDie),
  );
  const api = yield* OpenCode2Client.make.pipe(Effect.provideService(HttpClient.HttpClient, http));
  const connection = {
    ...(yield* api.connect({ baseUrl: "http://review.fixture", password: "fixture" })),
    url: "http://review.fixture",
    version,
    external: options.external ?? false,
  };
  const server = OpenCode2Server.OpenCode2Server.of({
    withConnection: (use) =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          borrowers++;
        }),
        () => use(connection),
        () =>
          Effect.sync(() => {
            borrowers--;
          }),
      ),
  });
  const adapter = yield* OpenCode2AdapterV2.make(
    options.instanceId ?? ProviderInstanceId.make("opencode"),
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        Layer.succeed(OpenCode2Server.OpenCode2Server, server),
        Layer.effect(ServerConfig.ServerConfig, makeReplayServerConfig("review-binding")).pipe(
          Layer.provide(
            Layer.mergeAll(
              Path.layer,
              FileSystem.layerNoop({
                makeTempDirectory: () => Effect.succeed("/fixture"),
                makeDirectory: () => Effect.void,
              }),
            ),
          ),
        ),
      ),
    ),
  );
  const sessionScope = yield* Scope.make();
  yield* Effect.addFinalizer((exit) => Scope.close(sessionScope, exit));
  // The fake server registers tools synchronously, so no registry settle is needed.
  // The fake server registers tools synchronously, so every caller skips the registry settle.
  const settled: typeof adapter = {
    ...adapter,
    review: adapter.review && {
      ...adapter.review,
      open: (input) =>
        adapter.review!.open(input).pipe(Effect.provideService(McpRegistrySettle, 0)),
    },
  };
  const opened = (input: Review.ProviderReviewOpenInput) =>
    settled.review!.open(input).pipe(Effect.provideService(Scope.Scope, sessionScope));
  const open = opened(openCode2ReviewInput);
  return {
    adapter: settled,
    /** The adapter with its production registry settle, for tests of that wait itself. */
    unsettledAdapter: adapter,
    http,
    open,
    openWith: opened,
    requests,
    emit,
    drainEvents: Effect.suspend(() =>
      Effect.forEach(
        [...wires],
        (queue) =>
          Effect.gen(function* () {
            const delivered = yield* Deferred.make<void>();
            yield* Queue.offer(queue, delivered);
            yield* Deferred.await(delivered);
          }),
        { discard: true },
      ),
    ),
    eventReaders: () => wires.size,
    sessionId: () => sessionId,
    mcpName: () => mcpName,
    borrowers: () => borrowers,
    sessionScope,
    server,
    blocked,
    release,
    setActive: (active: boolean) => {
      options.active = active;
    },
    setMismatch: (mismatch: NonNullable<typeof options.mismatch>) => {
      options.mismatch = mismatch;
    },
    setBlockedAt: (path: string) => {
      options.blockedAt = path;
    },
  };
});
