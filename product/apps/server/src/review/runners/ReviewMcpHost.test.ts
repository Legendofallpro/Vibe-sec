import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Fiber, Schema, Stream } from "effect";
import * as Input from "../input/ModelInput.ts";
import * as PreparationRig from "../testkit/PreparationRig.ts";
import * as Store from "../ReviewStore.ts";
import * as Tools from "./ReviewTools.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Host from "./ReviewMcpHost.ts";

const decodeInventory = Schema.decodeUnknownEffect(
  Schema.Struct({
    result: Schema.Struct({
      tools: Schema.Array(Schema.Struct({ name: Schema.String, inputSchema: C.JsonObject })),
    }),
  }),
);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const endpoint = "http://127.0.0.1:41998/mcp";
const token = "private-review-token-0123456789abcdef";
const initialize = {
  jsonrpc: "2.0",
  id: "init",
  method: "initialize",
  params: { protocolVersion: "2025-06-18" },
};
const call = (
  id: string | number,
  name = "snapshot_read",
  args: C.JsonObject = { snapshot: "task", path: "app.ts" },
) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const finding = {
  type: "production_defect",
  claim: "Source-backed claim",
  conditions: "A branch executes",
  expected: "The branch returns",
  path: "app.ts",
  line: 1,
  requirementIds: [],
  sourceArtifactIds: ["task4-source"],
};

/** Only HTTP transport is synthetic. The host and prepared engine tools remain real. */
type PreparedRig = {
  readonly task: C.RoleTask;
  readonly store: Store.ReviewStore["Service"];
  readonly input: Input.ModelInput["Service"];
};
const fixture = (
  rig: PreparedRig,
  options: {
    blockedClose?: boolean;
    blockedTool?: boolean;
    cancellableTool?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    let handler: Host.ReviewMcpRequestHandler | undefined;
    let closeCalls = 0;
    const listenerFailed = yield* Deferred.make<void, C.ReviewError>();
    const listenerCloseEntered = yield* Deferred.make<void>();
    const releaseListener = yield* Deferred.make<void>();
    const toolEntered = yield* Deferred.make<void>();
    const releaseTool = yield* Deferred.make<void>();
    const toolFinalized = yield* Deferred.make<void>();
    const controller = yield* Effect.sync(() => new AbortController());
    const transport: Host.ReviewMcpTransport["Service"] = {
      listen: (onRequest) =>
        Effect.sync(() => {
          handler = onRequest;
          return {
            endpoint,
            token,
            privateValues: ["/private/owned-review"],
            allocatedValues: ["/private/owned-review"],
            failure: Deferred.await(listenerFailed),
            close: Effect.gen(function* () {
              closeCalls++;
              yield* Deferred.succeed(listenerCloseEntered, undefined);
              if (options.blockedClose) yield* Deferred.await(releaseListener);
            }),
          };
        }),
    };
    const realTools = yield* Tools.ReviewTools.pipe(
      Effect.provide(Tools.layer),
      Effect.provideService(Store.ReviewStore, rig.store),
      Effect.provideService(Input.ModelInput, rig.input),
      Effect.provideService(Tools.CheckDispatch, { dispatch: () => Effect.void }),
    );
    const invocations: string[] = [];
    const tools: Runner.ReviewToolPorts = {
      invoke: (name, args, task) =>
        Effect.gen(function* () {
          invocations.push(name);
          if (options.blockedTool) {
            yield* Deferred.succeed(toolEntered, undefined);
            // Model work can be uninterruptible; the host must await its actual finalizer.
            yield* options.cancellableTool
              ? Deferred.await(releaseTool)
              : Effect.uninterruptible(Deferred.await(releaseTool));
          }
          return yield* realTools.invoke(name, args, task);
        }).pipe(Effect.ensuring(Deferred.succeed(toolFinalized, undefined))),
    };
    const service = yield* Host.ReviewMcpHost.pipe(
      Effect.provide(Host.layer),
      Effect.provideService(Host.ReviewMcpTransport, transport),
    );
    const owner = {
      kind: "review" as const,
      reviewId: rig.task.reviewId,
      taskId: rig.task.id,
      attemptId: "task4-attempt",
    };
    const lease = yield* service.open({ owner, task: rig.task, tools, signal: controller.signal });
    const request = (body: unknown, changes: Partial<Host.ReviewMcpRequest> = {}) =>
      handler!({
        method: "POST",
        path: "/mcp",
        origin: undefined,
        authorization: `Bearer ${token}`,
        body: Stream.make(Buffer.from(typeof body === "string" ? body : encodeJson(body))),
        ...changes,
      });
    return {
      ...rig,
      owner,
      service,
      tools,
      lease,
      request,
      controller,
      listenerFailed,
      listenerCloseEntered,
      releaseListener,
      toolEntered,
      releaseTool,
      toolFinalized,
      invocations,
      closeCalls: () => closeCalls,
    };
  });

/** The scoped fixture has to remain alive while assertions use its owned listener. */
const use = <A, E, R>(
  work: (rig: Effect.Success<ReturnType<typeof fixture>>) => Effect.Effect<A, E, R>,
  options: Parameters<typeof fixture>[1] = {},
) =>
  Effect.scoped(
    PreparationRig.directFixture({ sourceText: "ordinary source text" }).use((rig) =>
      Effect.flatMap(fixture(rig, options), work),
    ),
  );
const activate = (rig: Effect.Success<ReturnType<typeof fixture>>) =>
  Effect.gen(function* () {
    expect((yield* rig.request(initialize)).status).toBe(200);
    yield* rig.lease.admit;
  });

describe("shared review MCP authority", () => {
  it.effect("negotiates the native initialize offer without admitting review tools", () =>
    use((rig) =>
      Effect.gen(function* () {
        const reply = yield* rig.request({
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: { roots: {} },
            clientInfo: { name: "synthetic-client", version: "synthetic-version" },
          },
        });
        expect(reply.status).toBe(200);
        expect(reply.body).toMatchObject({
          jsonrpc: "2.0",
          id: 0,
          result: { protocolVersion: "2025-06-18" },
        });
        expect(rig.lease.initialized()).toBe(true);
        expect(
          (yield* rig.request({ jsonrpc: "2.0", method: "notifications/initialized" })).status,
        ).toBe(202);
        const listed = yield* rig.request({ jsonrpc: "2.0", id: "list", method: "tools/list" });
        expect(listed.status).toBe(200);
        expect((yield* decodeInventory(listed.body)).result.tools.map((tool) => tool.name)).toEqual(
          ["snapshot_read", "snapshot_search", "check_request", "finding_submit", "artifact_read"],
        );
        expect((yield* rig.request(call(1))).status).toBe(403);
        expect(rig.invocations).toEqual([]);
      }),
    ),
  );

  it.effect.each(["2024-11-05", "2025-03-26", "2025-06-18"])(
    "echoes supported initialize protocol %s",
    (protocolVersion) =>
      use((rig) =>
        Effect.gen(function* () {
          const reply = yield* rig.request({ ...initialize, params: { protocolVersion } });
          expect(reply.status).toBe(200);
          expect(reply.body).toMatchObject({ result: { protocolVersion } });
          expect(rig.lease.initialized()).toBe(true);
          expect((yield* rig.request(call(1))).status).toBe(403);
          expect(rig.invocations).toEqual([]);
        }),
      ),
  );

  it.effect.each(["2024-10-07", "2026-01-01"])(
    "selects its latest implemented version for unsupported protocol %s",
    (protocolVersion) =>
      use((rig) =>
        Effect.gen(function* () {
          const reply = yield* rig.request({ ...initialize, params: { protocolVersion } });
          expect(reply.status).toBe(200);
          expect(reply.body).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
          expect(rig.lease.initialized()).toBe(true);
        }),
      ),
  );

  it.effect.each([
    { params: {} },
    { params: { protocolVersion: null } },
    { params: { protocolVersion: false } },
    { params: { protocolVersion: 20251125 } },
    { params: { protocolVersion: {} } },
    { params: { protocolVersion: [] } },
    { params: { protocolVersion: "" } },
    { params: { protocolVersion: "2025-11-25\n" } },
    { params: { protocolVersion: "v2025-11-25" } },
    { params: { protocolVersion: "2025-13-01" } },
    { params: { protocolVersion: "2025-02-30" } },
  ])(
    "rejects invalid initialize version %j without initializing or admitting tools",
    ({ params }) =>
      use((rig) =>
        Effect.gen(function* () {
          expect((yield* rig.request({ ...initialize, params })).status).toBe(400);
          expect(rig.lease.initialized()).toBe(false);
          expect(
            (yield* rig.request({ jsonrpc: "2.0", id: "list", method: "tools/list" })).status,
          ).toBe(403);
          expect((yield* rig.request(call(1))).status).toBe(403);
          expect(rig.invocations).toEqual([]);
        }),
      ),
  );

  it.effect("lists exactly the review schemas while source admission starts closed", () =>
    use((rig) =>
      Effect.gen(function* () {
        expect((yield* rig.request(initialize)).status).toBe(200);
        const listed = yield* rig.request({ jsonrpc: "2.0", id: "list", method: "tools/list" });
        expect(listed.status).toBe(200);
        const tools = (yield* decodeInventory(listed.body)).result.tools;
        expect(tools.map((tool) => tool.name)).toEqual([
          "snapshot_read",
          "snapshot_search",
          "check_request",
          "finding_submit",
          "artifact_read",
        ]);
        expect(tools.map((tool) => ({ name: tool.name, schema: tool.inputSchema }))).toMatchObject([
          {
            name: "snapshot_read",
            schema: { type: "object", additionalProperties: false, required: ["snapshot", "path"] },
          },
          {
            name: "snapshot_search",
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["snapshot", "query"],
            },
          },
          {
            name: "check_request",
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["snapshot", "source", "variant", "assertionRequirementIds", "profile"],
            },
          },
          {
            name: "finding_submit",
            schema: {
              type: "object",
              additionalProperties: false,
              required: [
                "type",
                "claim",
                "conditions",
                "expected",
                "path",
                "line",
                "requirementIds",
                "sourceArtifactIds",
              ],
            },
          },
          {
            name: "artifact_read",
            schema: { type: "object", additionalProperties: false, required: ["artifactId"] },
          },
        ]);
        expect((yield* rig.request(call(1))).status).toBe(403);
        expect(rig.invocations).toEqual([]);
        expect(rig.lease.tools).toMatchObject({ endpoint, authorizationHeader: `Bearer ${token}` });
        expect(rig.lease.tools.inventoryDigest).toMatch(/^[a-f0-9]{64}$/);
      }),
    ),
  );

  it.effect(
    "uses real prepared source and candidate authority and replays a request only once",
    () =>
      use((rig) =>
        Effect.gen(function* () {
          yield* activate(rig);
          const read = yield* rig.request(call(1));
          expect(read.status).toBe(200);
          expect(encodeJson(read.body)).toContain("ordinary source text");
          const submitted = yield* rig.request(call(2, "finding_submit", finding));
          expect(submitted.status).toBe(200);
          expect(yield* rig.store.listCandidates(rig.task.reviewId)).toHaveLength(1);
          expect(yield* rig.request(call(2, "finding_submit", finding))).toEqual(submitted);
          expect(
            (yield* rig.request(call(2, "finding_submit", { ...finding, claim: "Changed claim" })))
              .status,
          ).toBe(409);
          expect(rig.invocations).toEqual(["snapshot.read", "finding.submit"]);
          expect(
            (yield* rig.request(
              call(3, "finding_submit", { ...finding, sourceArtifactIds: ["foreign-source"] }),
            )).status,
          ).toBe(400);
          expect(yield* rig.store.listCandidates(rig.task.reviewId)).toHaveLength(1);
        }),
      ),
  );

  it.effect("denies foreign credentials, foreign task fields and stale task authority", () =>
    use((rig) =>
      Effect.gen(function* () {
        yield* activate(rig);
        expect(
          (yield* rig.request(call(1), { authorization: "Bearer foreign-token" })).status,
        ).toBe(403);
        expect(
          (yield* rig.request(
            call(2, "snapshot_read", { snapshot: "task", path: "app.ts", taskId: "foreign-task" }),
          )).status,
        ).toBe(400);
        expect(rig.invocations).toEqual([]);
        yield* rig.store.updateJob(rig.task.reviewId, { cancellationReason: "owner cancelled" });
        expect((yield* rig.request(call(3))).status).toBe(400);
        expect(rig.invocations).toEqual(["snapshot.read"]);
      }),
    ),
  );

  it.effect("rejects a foreign owner before allocating a listener", () =>
    use((rig) =>
      Effect.gen(function* () {
        const denied = yield* Effect.flip(
          rig.service.open({
            owner: { ...rig.owner, taskId: C.TaskId.make("foreign-task") },
            task: rig.task,
            tools: rig.tools,
            signal: rig.controller.signal,
          }),
        );
        expect(denied.code).toBe("TASK_DENIED");
        expect(rig.closeCalls()).toBe(0);
      }),
    ),
  );

  it.effect("changed authority permanently seals the original lease", () =>
    use((rig) =>
      Effect.gen(function* () {
        yield* activate(rig);
        Object.assign(rig.owner, { attemptId: "foreign-attempt" });
        expect((yield* rig.request(call(1))).status).toBe(403);
        Object.assign(rig.owner, { attemptId: "task4-attempt" });
        expect((yield* rig.request(call(2))).status).toBe(403);
        expect((yield* Effect.flip(rig.lease.admit)).code).toBe("TASK_DENIED");
        expect(rig.invocations).toEqual([]);
      }),
    ),
  );

  it.effect("authority changed during a delayed body permanently closes admission", () =>
    use((rig) =>
      Effect.gen(function* () {
        yield* activate(rig);
        const bodyEntered = yield* Deferred.make<void>();
        const bodyRelease = yield* Deferred.make<Uint8Array>();
        return yield* Effect.gen(function* () {
          const pending = yield* Effect.forkChild(
            rig.request(
              {},
              {
                body: Stream.fromEffect(
                  Deferred.succeed(bodyEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(bodyRelease)),
                  ),
                ),
              },
            ),
          );
          yield* Deferred.await(bodyEntered);
          Object.assign(rig.owner, { attemptId: "foreign-attempt" });
          yield* Deferred.succeed(bodyRelease, Buffer.from(encodeJson(call(1))));
          expect((yield* Fiber.join(pending)).status).toBe(403);
          Object.assign(rig.owner, { attemptId: "task4-attempt" });
          const late = yield* rig.request(call(2));
          const readmit = yield* Effect.result(rig.lease.admit);
          expect(late.status).toBe(403);
          expect(readmit._tag).toBe("Failure");
          expect(rig.invocations).toEqual([]);
        }).pipe(Effect.ensuring(Deferred.succeed(bodyRelease, Buffer.from(encodeJson(call(1))))));
      }),
    ),
  );

  it.effect("bounds bytes, correlation ids and retained duplicate requests", () =>
    use((rig) =>
      Effect.gen(function* () {
        yield* activate(rig);
        expect((yield* rig.request("x".repeat(256 * 1024 + 1))).status).toBe(413);
        expect((yield* rig.request(call("x".repeat(257)))).status).toBe(400);
        for (let id = 0; id < 128; id++) expect((yield* rig.request(call(id))).status).toBe(200);
        expect((yield* rig.request(call(128))).status).toBe(429);
        expect(rig.invocations).toHaveLength(128);
      }),
    ),
  );

  it.effect("never reflects the private endpoint, credential or owned path", () =>
    use((rig) =>
      Effect.gen(function* () {
        yield* activate(rig);
        for (const [id, literal] of [
          [1, endpoint],
          [2, token],
          [3, "/private/owned-review"],
        ] as const) {
          const reply = yield* rig.request(
            call(id, "snapshot_search", { snapshot: "task", query: literal }),
          );
          expect(reply.status).toBe(400);
          expect(encodeJson(reply)).not.toContain(literal);
        }
        expect(rig.invocations).toEqual([]);
      }),
    ),
  );

  it.effect("seals late requests and cannot readmit a closed lease", () =>
    use((rig) =>
      Effect.gen(function* () {
        yield* activate(rig);
        yield* rig.lease.seal;
        expect((yield* rig.request(call(1))).status).toBe(403);
        expect((yield* Effect.flip(rig.lease.admit)).code).toBe("TASK_DENIED");
        yield* rig.lease.close;
        yield* rig.lease.drained;
        yield* rig.lease.closed;
        expect(rig.closeCalls()).toBe(1);
        expect(rig.invocations).toEqual([]);
      }),
    ),
  );

  it.effect("cancellation waits for admitted tool finalization and separate listener closure", () =>
    use(
      (rig) =>
        Effect.gen(function* () {
          yield* activate(rig);
          const request = yield* Effect.forkChild(rig.request(call(1)));
          yield* Deferred.await(rig.toolEntered);
          rig.controller.abort();
          yield* Deferred.await(rig.listenerCloseEntered);
          expect((yield* rig.request(call(2))).status).toBe(403);
          const drainObserved = yield* Deferred.make<void>();
          const closeObserved = yield* Deferred.make<void>();
          const drained = yield* Effect.forkChild(
            rig.lease.drained.pipe(Effect.andThen(Deferred.succeed(drainObserved, undefined))),
          );
          const closed = yield* Effect.forkChild(
            rig.lease.closed.pipe(Effect.andThen(Deferred.succeed(closeObserved, undefined))),
          );
          expect(yield* Deferred.isDone(drainObserved)).toBe(false);
          expect(yield* Deferred.isDone(closeObserved)).toBe(false);
          yield* Deferred.succeed(rig.releaseTool, undefined);
          yield* Fiber.join(drained);
          yield* Deferred.await(rig.toolFinalized);
          expect((yield* Fiber.join(request)).status).toBe(400);
          expect(yield* Deferred.isDone(closeObserved)).toBe(false);
          yield* Deferred.succeed(rig.releaseListener, undefined);
          yield* Fiber.join(closed);
          yield* rig.lease.close;
          expect(rig.closeCalls()).toBe(1);
        }).pipe(
          Effect.ensuring(Deferred.succeed(rig.releaseTool, undefined)),
          Effect.ensuring(Deferred.succeed(rig.releaseListener, undefined)),
        ),
      { blockedClose: true, blockedTool: true },
    ),
  );

  it.effect("cancelling an HTTP request interrupts its admitted engine work", () =>
    use(
      (rig) =>
        Effect.gen(function* () {
          yield* activate(rig);
          const request = yield* Effect.forkChild(rig.request(call(1)));
          yield* Deferred.await(rig.toolEntered);
          yield* Fiber.interrupt(request);
          const finalized = yield* Deferred.isDone(rig.toolFinalized);
          // Release even on RED so the scoped host can drain without stranding a synthetic blocker.
          yield* Deferred.succeed(rig.releaseTool, undefined);
          expect(finalized).toBe(true);
          expect((yield* rig.request(call(2))).status).toBe(403);
          expect((yield* Effect.flip(rig.lease.admit)).code).toBe("TASK_DENIED");
        }).pipe(Effect.ensuring(Deferred.succeed(rig.releaseTool, undefined))),
      { blockedTool: true, cancellableTool: true },
    ),
  );

  it.effect("an interrupted close caller leaves one owned cleanup running", () =>
    use(
      (rig) =>
        Effect.gen(function* () {
          yield* activate(rig);
          const closing = yield* Effect.forkChild(rig.lease.close);
          yield* Deferred.await(rig.listenerCloseEntered);
          yield* Fiber.interrupt(closing);
          expect((yield* rig.request(call(1))).status).toBe(403);
          yield* Deferred.succeed(rig.releaseListener, undefined);
          yield* rig.lease.closed;
          yield* rig.lease.drained;
          yield* rig.lease.close;
          expect(rig.closeCalls()).toBe(1);
        }).pipe(Effect.ensuring(Deferred.succeed(rig.releaseListener, undefined))),
      { blockedClose: true },
    ),
  );

  it.effect("listener failure cannot acknowledge drain while tool work remains owned", () =>
    use(
      (rig) =>
        Effect.gen(function* () {
          yield* activate(rig);
          const request = yield* Effect.forkChild(rig.request(call(1)));
          yield* Deferred.await(rig.toolEntered);
          const drainObserved = yield* Deferred.make<void>();
          const draining = yield* Effect.forkChild(
            rig.lease.drained.pipe(Effect.andThen(Deferred.succeed(drainObserved, undefined))),
          );
          yield* Deferred.fail(
            rig.listenerFailed,
            Runner.error("NATIVE_TRANSPORT", "Synthetic listener failed."),
          );
          yield* rig.lease.closed;
          const drainedBeforeRelease = yield* Deferred.isDone(drainObserved);
          const toolFinalizedBeforeRelease = yield* Deferred.isDone(rig.toolFinalized);
          const lateReply = yield* rig.request(call(2));
          // Always release the synthetic work before asserting, including a failing implementation.
          yield* Deferred.succeed(rig.releaseTool, undefined);
          yield* Fiber.join(draining);
          yield* Fiber.await(request);
          expect(drainedBeforeRelease).toBe(false);
          expect(toolFinalizedBeforeRelease).toBe(false);
          expect(lateReply.status).toBe(403);
          expect(yield* Deferred.isDone(rig.toolFinalized)).toBe(true);
        }).pipe(Effect.ensuring(Deferred.succeed(rig.releaseTool, undefined))),
      { blockedTool: true },
    ),
  );

  it.effect("cancellation drains a pending request body before acknowledging completion", () =>
    use((rig) =>
      Effect.gen(function* () {
        yield* activate(rig);
        const bodyEntered = yield* Deferred.make<void>();
        const bodyFinalized = yield* Deferred.make<void>();
        const bodyRelease = yield* Deferred.make<Uint8Array>();
        const request = yield* Effect.forkChild(
          rig.request(
            {},
            {
              body: Stream.fromEffect(
                Deferred.succeed(bodyEntered, undefined).pipe(
                  Effect.andThen(Deferred.await(bodyRelease)),
                ),
              ).pipe(Stream.ensuring(Deferred.succeed(bodyFinalized, undefined))),
            },
          ),
        );
        yield* Deferred.await(bodyEntered);
        rig.controller.abort();
        yield* rig.lease.drained;
        const finalizedBeforeRelease = yield* Deferred.isDone(bodyFinalized);
        yield* Deferred.succeed(bodyRelease, Buffer.from("{}"));
        expect((yield* Fiber.join(request)).status).toBe(400);
        expect(finalizedBeforeRelease).toBe(true);
        expect((yield* rig.request(call(1))).status).toBe(403);
        expect(rig.invocations).toEqual([]);
      }),
    ),
  );

  it.effect("listener failure seals admission and drains owned tools", () =>
    use((rig) =>
      Effect.gen(function* () {
        yield* activate(rig);
        yield* Deferred.fail(
          rig.listenerFailed,
          Runner.error("NATIVE_TRANSPORT", "Synthetic listener failed."),
        );
        yield* rig.lease.closed;
        yield* rig.lease.drained;
        expect((yield* rig.request(call(1))).status).toBe(403);
        expect((yield* Effect.flip(rig.lease.failure)).code).toBe("NATIVE_TRANSPORT");
        expect(rig.invocations).toEqual([]);
      }),
    ),
  );
});
