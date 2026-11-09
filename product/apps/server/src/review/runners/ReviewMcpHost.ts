import * as NodeCrypto from "node:crypto";
// This extracted loopback server needs captured close/closeAllConnections, not an HTTP client.
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodeHttp from "node:http";
import * as C from "@t3tools/contracts";
import {
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import type * as ProviderReview from "../../orchestration-v2/ProviderReview.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Spec from "./NativeLaunchSpec.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Tools from "./ReviewToolDefinitions.ts";

export interface ReviewMcpRequest {
  readonly method: string;
  readonly path: string;
  readonly origin: string | undefined;
  readonly authorization: string | undefined;
  readonly body: Stream.Stream<Uint8Array, C.ReviewError>;
}
export interface ReviewMcpReply {
  readonly status: number;
  readonly body?: C.JsonObject;
}
export type ReviewMcpRequestHandler = (
  request: ReviewMcpRequest,
) => Effect.Effect<ReviewMcpReply, C.ReviewError>;
/** A private transport dependency for the one fixed loopback surface, never a public route API. */
export class ReviewMcpTransport extends Context.Service<
  ReviewMcpTransport,
  {
    readonly listen: (handler: ReviewMcpRequestHandler) => Effect.Effect<
      {
        readonly endpoint: string;
        readonly token: string;
        readonly privateValues: ReadonlyArray<string>;
        readonly allocatedValues: ReadonlyArray<string>;
        readonly close: Effect.Effect<void, C.ReviewError>;
        readonly failure: Effect.Effect<void, C.ReviewError>;
      },
      C.ReviewError
    >;
  }
>()("t3/review/runners/ReviewMcpHost/ReviewMcpTransport") {}
export interface ReviewMcpLease {
  readonly tools: ProviderReview.ProviderReviewOpenInput["tools"];
  /** Only the server calls this after its ready facts have been durably accepted. */
  readonly admit: Effect.Effect<void, C.ReviewError>;
  readonly seal: Effect.Effect<void>;
  readonly initialized: () => boolean;
  /** Starts owned cleanup once; callers do not own the cleanup coordinator's lifetime. */
  readonly close: Effect.Effect<void, C.ReviewError>;
  readonly drained: Effect.Effect<void>;
  readonly closed: Effect.Effect<void, C.ReviewError>;
  readonly failure: Effect.Effect<never, C.ReviewError>;
}
export class ReviewMcpHost extends Context.Service<
  ReviewMcpHost,
  {
    readonly open: (input: {
      readonly owner: ProviderReview.ReviewOwner;
      readonly task: C.RoleTask;
      readonly tools: Runner.ReviewToolPorts;
      readonly signal: AbortSignal;
    }) => Effect.Effect<ReviewMcpLease, C.ReviewError, Scope.Scope>;
  }
>()("t3/review/runners/ReviewMcpHost") {}
const denied = (): ReviewMcpReply => ({
  status: 400,
  body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Review request denied." } },
});
const transportFailure = () =>
  Runner.error(
    "NATIVE_TRANSPORT",
    "The review tool listener failed; remote completion is unknown.",
    "uncertain",
  );
const authorityDenied = () =>
  Runner.error("TASK_DENIED", "The review tool authority is unavailable.");
const ownerSchema = Schema.Struct({
  kind: Schema.Literal("review"),
  reviewId: C.ReviewId,
  taskId: C.TaskId,
  attemptId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$/)),
});
const encodeJson = Schema.encodeSync(Schema.fromJsonString(C.JsonObject));
const placeholder: C.JsonObject = {
  content: [{ type: "text", text: "Review tool did not complete; do not retry this request." }],
  isError: true,
};

const make = Effect.gen(function* () {
  const transport = yield* ReviewMcpTransport;
  const open: ReviewMcpHost["Service"]["open"] = (input) =>
    Effect.gen(function* () {
      const task = yield* Runner.decode(C.RoleTask, input.task);
      const owner = yield* Runner.decode(ownerSchema, input.owner);
      if (owner.taskId !== task.id || owner.reviewId !== task.reviewId || input.signal.aborted)
        return yield* authorityDenied();
      // The adapted marker is the engine-granted guidance artifact; repository text cannot add it.
      const definitions = Tools.toolDefinitionsFor(
        task.contextArtifactIds.some((id) => String(id).startsWith("security-guidance-")),
      );
      const inventory = definitions.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: Tools.inputSchema(tool.schema),
      }));
      const inventoryDigest = NodeCrypto.createHash("sha256")
        .update(Result.canonicalJson(inventory))
        .digest("hex");
      const identity = Result.canonicalJson({ owner, task });
      const sameAuthority = () => {
        try {
          return identity === Result.canonicalJson({ owner: input.owner, task: input.task });
        } catch {
          return false;
        }
      };
      const requestScope = yield* Scope.make();
      const watchScope = yield* Scope.make();
      const toolLock = yield* Semaphore.make(1);
      const closeRequested = yield* Deferred.make<void>();
      const drained = yield* Deferred.make<void>();
      const closed = yield* Deferred.make<void, C.ReviewError>();
      const failed = yield* Deferred.make<never, C.ReviewError>();
      const replies = new Map<string | number, { fingerprint: string; reply: C.JsonObject }>();
      let admitted = false;
      let sealed = false;
      let initialized = false;
      let listener: Effect.Success<ReturnType<typeof transport.listen>> | undefined;
      const seal = Effect.sync(() => {
        admitted = false;
        sealed = true;
      });
      const requestClose = seal.pipe(
        Effect.andThen(Deferred.succeed(closeRequested, undefined)),
        Effect.asVoid,
      );
      // Every observed mismatch is terminal, including checks after body/semaphore waits.
      const authorityIsCurrent = Effect.suspend(() =>
        sameAuthority() ? Effect.succeed(true) : requestClose.pipe(Effect.as(false)),
      );
      const fail = (failure: C.ReviewError) =>
        seal.pipe(
          Effect.andThen(Deferred.fail(failed, failure)),
          Effect.andThen(Deferred.succeed(closeRequested, undefined)),
          Effect.asVoid,
        );
      const rejectReflection = (value: unknown, allocatedOnly = false) =>
        Effect.forEach(
          [
            listener?.endpoint ?? "",
            listener?.token ?? "",
            ...(allocatedOnly
              ? (listener?.allocatedValues ?? [])
              : (listener?.privateValues ?? [])),
          ].filter((literal) => literal.length > 0),
          (literal) => Runner.assertNoPrivateValue(value, literal, ""),
          { discard: true },
        );
      const runOwnedTool = Effect.fnUntraced(function* (
        work: Effect.Effect<C.JsonObject, C.ReviewError>,
      ) {
        const fiber = yield* Effect.forkIn(Effect.result(work), requestScope);
        const exit = yield* Fiber.await(fiber).pipe(
          Effect.onInterrupt(() => Fiber.interrupt(fiber)),
        );
        if (Exit.isFailure(exit))
          return yield* Runner.error("CANCELLED", "The review tool was cancelled.");
        if (exit.value._tag === "Failure") return yield* exit.value.failure;
        return exit.value.success;
      });
      const readBounded = (body: ReviewMcpRequest["body"]) =>
        Effect.gen(function* () {
          const chunks: Uint8Array[] = [];
          let bytes = 0;
          const read = yield* Effect.result(
            Stream.runForEach(body, (chunk) => {
              bytes += chunk.byteLength;
              if (bytes > Spec.nativeLimits.requestBytes)
                return Effect.fail(
                  Runner.error("REQUEST_LIMIT", "The request exceeded its limit."),
                );
              chunks.push(chunk);
              return Effect.void;
            }),
          );
          if (read._tag === "Failure")
            return read.failure.code === "REQUEST_LIMIT" ? null : yield* read.failure;
          return Buffer.concat(chunks, bytes);
        });
      const handle = (request: ReviewMcpRequest) =>
        Effect.gen(function* () {
          if (sealed || !listener || !Spec.isAuthorizedMcpRequest(request, listener.token))
            return { status: 403 };
          if (!(yield* authorityIsCurrent)) return { status: 403 };
          const bytes = yield* readBounded(request.body);
          if (!(yield* authorityIsCurrent)) return { status: 403 };
          if (bytes === null) return { status: 413 };
          const message = yield* Effect.try({
            try: () => Spec.parseMcpRequest(bytes),
            catch: transportFailure,
          });
          if (message.method === "notifications/initialized" && message.id === undefined)
            return { status: 202 };
          if (message.id === undefined) return { status: 400 };
          const id = message.id;
          if (!Spec.isSafeMcpId(id)) return denied();
          yield* rejectReflection(id);
          const result = (value: C.JsonObject): ReviewMcpReply => ({
            status: 200,
            body: { jsonrpc: "2.0", id, result: value },
          });
          if (message.method === "initialize") {
            const version = message.params?.protocolVersion;
            if (typeof version !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(version))
              return { status: 400 };
            const date = DateTime.make(version);
            if (date._tag === "None" || DateTime.formatIsoDate(date.value) !== version)
              return { status: 400 };
            // Unsupported offers negotiate an implemented protocol instead of newer semantics.
            const protocolVersion =
              Spec.mcpProtocolVersions.find((supported) => supported === version) ?? "2025-06-18";
            initialized = true;
            return result({
              protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "review", version: "1" },
            });
          }
          if (!initialized) return { status: 403 };
          if (message.method === "ping") return result({});
          if (message.method === "tools/list") return result({ tools: inventory });
          if (message.method !== "tools/call") return { status: 403 };
          const parameters = yield* Effect.try({
            try: () => Spec.parseMcpCall(message.params),
            catch: transportFailure,
          });
          const definition = definitions.find((tool) => tool.name === parameters.name);
          if (!definition) return { status: 403 };
          return yield* toolLock.withPermit(
            Effect.gen(function* () {
              if (sealed || !admitted) return { status: 403 };
              if (!(yield* authorityIsCurrent)) return { status: 403 };
              const fingerprint = Result.canonicalJson(parameters);
              const saved = replies.get(id);
              if (saved)
                return saved.fingerprint === fingerprint ? result(saved.reply) : { status: 409 };
              if (replies.size >= Spec.nativeLimits.requestIds) return { status: 429 };
              replies.set(id, { fingerprint, reply: placeholder });
              yield* rejectReflection(parameters.arguments);
              const args = yield* Runner.decode(definition.schema, parameters.arguments);
              const output = yield* runOwnedTool(
                input.tools.invoke(definition.engineName, Runner.json(args), task),
              ).pipe(
                Effect.tapError((failure) =>
                  failure.code === "OUTPUT_LIMIT" ? fail(failure) : Effect.void,
                ),
              );
              // Repository evidence may mention a host path; freshly allocated authority never can.
              yield* rejectReflection(output, true);
              const text = encodeJson(output);
              if (Buffer.byteLength(text) > Spec.nativeLimits.toolOutputBytes) {
                yield* fail(Runner.error("OUTPUT_LIMIT", "Native tool output exceeded its limit."));
                return denied();
              }
              const value: C.JsonObject = { content: [{ type: "text", text }], isError: false };
              replies.set(id, { fingerprint, reply: value });
              return result(value);
            }),
          );
        });
      const onRequest: ReviewMcpRequestHandler = (request) =>
        Effect.gen(function* () {
          if (sealed) return { status: 403 };
          if (!(yield* authorityIsCurrent)) return { status: 403 };
          // Own body reads, semaphore waiters and engine work together. Closing waits for finalizers.
          const fiber = yield* Effect.forkIn(handle(request), requestScope);
          const exit = yield* Fiber.await(fiber).pipe(
            Effect.onInterrupt(() =>
              requestClose.pipe(
                Effect.andThen(Fiber.interrupt(fiber)),
                Effect.andThen(Deferred.await(drained)),
              ),
            ),
          );
          if (!(yield* authorityIsCurrent)) return { status: 403 };
          return Exit.isSuccess(exit) ? exit.value : denied();
        }).pipe(Effect.catchCause(() => Effect.succeed(denied())));
      yield* Effect.addFinalizer(() => Scope.close(requestScope, Exit.succeed(undefined)));
      listener = yield* Effect.acquireRelease(
        transport.listen(onRequest).pipe(
          Effect.flatMap((current) =>
            Effect.cached(current.close).pipe(
              Effect.map((close) => ({
                endpoint: current.endpoint,
                token: current.token,
                get privateValues() {
                  return current.privateValues;
                },
                get allocatedValues() {
                  return current.allocatedValues;
                },
                failure: current.failure,
                close,
              })),
            ),
          ),
        ),
        (current) => Effect.ignoreCause(current.close),
      );
      const current = listener;
      const coordinator = yield* Effect.forkDetach(
        Deferred.await(closeRequested).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const results = yield* Effect.all(
                [
                  Effect.result(
                    Scope.close(requestScope, Exit.succeed(undefined)).pipe(
                      Effect.andThen(Deferred.succeed(drained, undefined)),
                    ),
                  ),
                  Effect.result(
                    current.close.pipe(
                      Effect.matchCauseEffect({
                        onSuccess: () => Deferred.succeed(closed, undefined).pipe(Effect.asVoid),
                        onFailure: () =>
                          Deferred.fail(closed, transportFailure()).pipe(
                            Effect.andThen(Effect.fail(transportFailure())),
                          ),
                      }),
                    ),
                  ),
                ],
                { concurrency: "unbounded" },
              );
              if (results.some((result) => result._tag === "Failure"))
                return yield* transportFailure();
            }),
          ),
          Effect.ensuring(Scope.close(watchScope, Exit.succeed(undefined))),
        ),
      );
      const close = requestClose.pipe(Effect.andThen(Fiber.join(coordinator)));
      yield* Effect.addFinalizer(() => Effect.ignoreCause(close));
      const aborted = Effect.callback<void>((resume) => {
        const abort = () => resume(Effect.void);
        if (input.signal.aborted) abort();
        else input.signal.addEventListener("abort", abort, { once: true });
        return Effect.sync(() => input.signal.removeEventListener("abort", abort));
      });
      yield* Effect.forkIn(aborted.pipe(Effect.andThen(requestClose)), watchScope);
      yield* Effect.forkIn(
        current.failure.pipe(
          Effect.andThen(fail(transportFailure())),
          Effect.catch(() => fail(transportFailure())),
        ),
        watchScope,
      );
      return {
        tools: {
          endpoint: current.endpoint,
          authorizationHeader: `Bearer ${current.token}`,
          inventoryDigest,
        },
        admit: Effect.gen(function* () {
          if (sealed || input.signal.aborted) {
            yield* requestClose;
            return yield* authorityDenied();
          }
          if (!(yield* authorityIsCurrent)) return yield* authorityDenied();
          admitted = true;
        }),
        seal,
        initialized: () => initialized,
        close,
        drained: Deferred.await(drained).pipe(Effect.asVoid),
        closed: Deferred.await(closed).pipe(Effect.asVoid),
        failure: Deferred.await(failed),
      };
    });
  return ReviewMcpHost.of({ open });
});
export const layer = Layer.effect(ReviewMcpHost, make);

/** The extracted OS listener: one task-owned POST /mcp endpoint, no provider or process lifecycle. */
export const nodeTransportLayer = Layer.succeed(ReviewMcpTransport, {
  listen: (handler) =>
    Effect.tryPromise({
      try: async () => {
        const token = NodeCrypto.randomBytes(32).toString("hex");
        const failure = Promise.withResolvers<void>();
        // A failure is consumed through Effect after acquisition, including errors during startup.
        void failure.promise.catch(() => undefined);
        const server = NodeHttp.createServer((request, response) => {
          const controller = new AbortController();
          const abort = () => controller.abort();
          request.once("aborted", abort);
          response.once("close", abort);
          const send = (reply: ReviewMcpReply) => {
            if (response.destroyed || response.writableEnded) return;
            if (reply.status === 413) {
              response.shouldKeepAlive = false;
              request.resume();
            }
            response.writeHead(reply.status, { "Content-Type": "application/json" });
            response.end(reply.body ? encodeJson(reply.body) : undefined);
          };
          Effect.runPromise(
            handler({
              method: request.method ?? "",
              path: request.url ?? "",
              origin: request.headers.origin,
              authorization: request.headers.authorization,
              body: Stream.fromAsyncIterable(
                request.iterator({ destroyOnReturn: false }),
                transportFailure,
              ).pipe(Stream.map((chunk) => Buffer.from(chunk))),
            }),
            { signal: controller.signal },
          )
            .then(send, () => send(denied()))
            .finally(() => {
              request.removeListener("aborted", abort);
              response.removeListener("close", abort);
            });
        });
        const onError = () => failure.reject(transportFailure());
        server.on("error", onError);
        try {
          await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              server.removeListener("error", reject);
              resolve();
            });
          });
          const address = server.address();
          if (!address || typeof address === "string") throw transportFailure();
          let closing: Promise<void> | undefined;
          return {
            endpoint: `http://127.0.0.1:${address.port}/mcp`,
            token,
            privateValues: [],
            allocatedValues: [],
            failure: Effect.tryPromise({ try: () => failure.promise, catch: transportFailure }),
            close: Effect.promise(
              () =>
                (closing ??= new Promise<void>((resolve) => {
                  server.close(() => resolve());
                  server.closeAllConnections();
                })),
            ),
          };
        } catch (cause) {
          server.close();
          server.closeAllConnections();
          throw cause;
        }
      },
      catch: transportFailure,
    }),
});
