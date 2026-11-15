import { expect, it, vi } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Fiber, Schema, Stream } from "effect";
import * as ChatSchema from "./ChatSchema.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Tools from "./ReviewTools.ts";

import {
  artifact,
  chunk,
  finalUsage,
  round,
  toolRound,
  encode,
  bytes,
  connection,
  job,
  fixture,
} from "../testkit/ChatRunnerRig.ts";

it.effect(
  "Chat resolver completes a split argument tool roundtrip with registered tools and durable reservations",
  () => {
    const rig = fixture({
      rounds: [toolRound(), round(JSON.stringify(artifact), "stop", "chat_two")],
    });
    return rig.use(({ store, run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Success");
        if (result._tag !== "Success") return;
        expect(result.success).toMatchObject({
          status: "completed",
          artifact,
          actualConnectionId: "chat",
          actualModel: "reported-model",
          remoteStop: "confirmed",
          usage: { controllableRequests: 2, connectionIdentity: "chat-revision-one" },
        });
        expect(rig.requests).toHaveLength(2);
        expect(rig.toolCalls()).toBe(1);
        expect(rig.nativeCalls()).toBe(0);
        const history = rig.requests[1]!.body.messages as C.JsonObject[];
        expect(history[2]).toEqual({
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_one",
              type: "function",
              function: { name: "snapshot_read", arguments: '{"snapshot":"task","path":"app.ts"}' },
            },
          ],
        });
        expect(history[3]).toMatchObject({ role: "tool", tool_call_id: "call_one" });
        expect(JSON.parse(String(history[3]!.content))).toMatchObject({
          artifactId: "source-fixture",
          content: { path: "app.ts", text: "Source 🦊 is inert" },
        });
        const events = yield* store.events(job.id);
        expect(
          events
            .filter((event) => event.type === "model.request-reserved")
            .map((event) => event.payload.kind),
        ).toEqual(["chat-completions-request", "chat-completions-request"]);
        expect(JSON.stringify(result)).not.toContain("synthetic-chat-key");
      }),
    );
  },
);

const decodeWireContext = Schema.decodeUnknownEffect(Schema.fromJsonString(C.JsonObject));
const privateValues = ["synthetic-chat-key", connection.endpoint];
const searchRound = (query: string, escaped = false): unknown[] => {
  const args = JSON.stringify({ snapshot: "task", query });
  const encoded = escaped ? args.replaceAll("s", "\\u0073") : args;
  const cut = Math.floor(encoded.length / 2);
  return [
    chunk({
      tool_calls: [
        {
          index: 0,
          id: "search_one",
          type: "function",
          function: { name: "snapshot_search", arguments: encoded.slice(0, cut) },
        },
      ],
    }),
    chunk(
      { tool_calls: [{ index: 0, function: { arguments: encoded.slice(cut) } }] },
      "tool_calls",
    ),
    "[DONE]",
  ];
};
it.effect.each(privateValues)(
  "Chat rejects selected private literal in accumulated valid search args: %s",
  (value) => {
    const rig = fixture({
      rounds: [searchRound(value, true), round(JSON.stringify(artifact), "stop", "chat_two")],
    });
    return rig.use(({ run, store }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("DISPATCHED_PRIVATE_VALUE_REFLECTION");
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
        expect(JSON.stringify([result, yield* store.events(job.id)])).not.toContain(value);
      }),
    );
  },
);
it.effect.each(privateValues)(
  "Chat rejects selected private literal in valid final artifact: %s",
  (value) => {
    const text = JSON.stringify({
      role: "reporting",
      narrative: value,
      findingIds: [],
      observationIds: [],
    }).replaceAll("s", "\\u0073");
    const rig = fixture({ role: "reporting", rounds: [round(text)] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("DISPATCHED_PRIVATE_VALUE_REFLECTION");
        expect(JSON.stringify(result)).not.toContain(value);
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);
it.effect(
  "Chat rejects selected private literal in initial context before reservation and POST",
  () => {
    const rig = fixture({ requirement: "synthetic-chat-key" });
    return rig.use(({ run, store }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("PRIVATE_VALUE_REFLECTION");
        expect(rig.requests).toHaveLength(0);
        expect(
          (yield* store.events(job.id)).filter((event) => event.type === "model.request-reserved"),
        ).toHaveLength(0);
      }),
    );
  },
);
it.effect(
  "Chat rejects selected private literal in tool result before followup history dispatch",
  () => {
    const rig = fixture({
      rounds: [toolRound(), round(JSON.stringify(artifact), "stop", "chat_two")],
      tool: () => Effect.succeed({ content: "synthetic-chat-key" }),
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PRIVATE_VALUE_REFLECTION");
        expect(rig.toolCalls()).toBe(1);
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);

const badStreams: ReadonlyArray<{
  name: string;
  events: unknown[];
  code?: string;
  uncertain?: boolean;
}> = [
  { name: "tool finish without DONE", events: toolRound().slice(0, 2), uncertain: true },
  {
    name: "DONE without finish",
    events: [chunk({ content: JSON.stringify(artifact) }), "[DONE]"],
    uncertain: true,
  },
  { name: "finish without DONE", events: round().slice(0, -1), uncertain: true },
  { name: "empty EOF", events: [], uncertain: true },
  {
    name: "provider error",
    events: [{ error: { message: "synthetic-chat-key" } }],
    uncertain: true,
  },
  { name: "duplicate DONE", events: [...toolRound(), "[DONE]"] },
  {
    name: "duplicate finish",
    events: [...toolRound().slice(0, 2), chunk({}, "tool_calls"), "[DONE]"],
  },
  { name: "payload after DONE", events: [...toolRound(), chunk({ content: "late" })] },
  {
    name: "content after finish",
    events: [...toolRound().slice(0, 2), chunk({ content: "late" }), "[DONE]"],
  },
  { name: "tool after finish", events: [...toolRound().slice(0, 2), toolRound()[0], "[DONE]"] },
  {
    name: "model changed",
    events: [toolRound()[0], { ...chunk({}, "tool_calls"), model: "changed-model" }, "[DONE]"],
  },
  {
    name: "completion id changed",
    events: [toolRound()[0], { ...chunk({}, "tool_calls"), id: "chat_changed" }, "[DONE]"],
  },
  { name: "wrong object", events: [{ ...chunk({}), object: "chat.completion" }, "[DONE]"] },
  {
    name: "choice index one",
    events: [{ ...chunk({}), choices: [{ index: 1, delta: {}, finish_reason: "stop" }] }, "[DONE]"],
  },
  {
    name: "second choice",
    events: [
      {
        ...chunk({}),
        choices: [
          { index: 0, delta: {}, finish_reason: null },
          { index: 1, delta: {}, finish_reason: "stop" },
        ],
      },
      "[DONE]",
    ],
  },
  { name: "early usage envelope", events: [finalUsage(), ...toolRound()] },
  { name: "duplicate usage envelope", events: [...round().slice(0, -1), finalUsage(), "[DONE]"] },
  { name: "empty choices without usage", events: [{ ...finalUsage(), usage: null }, "[DONE]"] },
  { name: "nonassistant role", events: [chunk({ role: "user" }), "[DONE]"] },
  { name: "audio delta", events: [chunk({ audio: {} }), "[DONE]"] },
  {
    name: "deprecated function call",
    events: [chunk({ function_call: { name: "shell", arguments: "{}" } }), "[DONE]"],
  },
  {
    name: "unknown semantic delta",
    events: [chunk({ worker_observation: { status: "pass" } }), "[DONE]"],
  },
  {
    name: "tool index one",
    events: [
      chunk(
        {
          tool_calls: [
            {
              index: 1,
              id: "one",
              type: "function",
              function: { name: "snapshot_read", arguments: "{}" },
            },
          ],
        },
        "tool_calls",
      ),
      "[DONE]",
    ],
  },
  {
    name: "missing initial identity",
    events: [
      chunk({ tool_calls: [{ index: 0, function: { arguments: "{}" } }] }, "tool_calls"),
      "[DONE]",
    ],
  },
  {
    name: "conflicting tool id",
    events: [
      toolRound()[0],
      chunk(
        { tool_calls: [{ index: 0, id: "different", function: { arguments: "}" } }] },
        "tool_calls",
      ),
      "[DONE]",
    ],
  },
  {
    name: "conflicting tool name",
    events: [
      toolRound()[0],
      chunk(
        { tool_calls: [{ index: 0, function: { name: "snapshot_search", arguments: "}" } }] },
        "tool_calls",
      ),
      "[DONE]",
    ],
  },
  {
    name: "conflicting tool type",
    events: [
      toolRound()[0],
      chunk(
        { tool_calls: [{ index: 0, type: "server", function: { arguments: "}" } }] },
        "tool_calls",
      ),
      "[DONE]",
    ],
  },
  {
    name: "second tool",
    events: [
      chunk(
        {
          tool_calls: [
            {
              index: 0,
              id: "one",
              type: "function",
              function: { name: "snapshot_read", arguments: "{}" },
            },
            {
              index: 1,
              id: "two",
              type: "function",
              function: { name: "snapshot_read", arguments: "{}" },
            },
          ],
        },
        "tool_calls",
      ),
      "[DONE]",
    ],
  },
  {
    name: "unregistered tool",
    events: [
      chunk(
        {
          tool_calls: [
            { index: 0, id: "one", type: "function", function: { name: "shell", arguments: "{}" } },
          ],
        },
        "tool_calls",
      ),
      "[DONE]",
    ],
  },
  {
    name: "malformed arguments",
    events: [
      chunk(
        {
          tool_calls: [
            {
              index: 0,
              id: "one",
              type: "function",
              function: { name: "snapshot_read", arguments: "{" },
            },
          ],
        },
        "tool_calls",
      ),
      "[DONE]",
    ],
    code: "DISPATCHED_INVALID_OUTPUT",
  },
  {
    name: "excess tool authority",
    events: [
      chunk(
        {
          tool_calls: [
            {
              index: 0,
              id: "one",
              type: "function",
              function: {
                name: "snapshot_read",
                arguments: '{"snapshot":"task","path":"app.ts","workerObservation":"passed"}',
              },
            },
          ],
        },
        "tool_calls",
      ),
      "[DONE]",
    ],
    code: "DISPATCHED_TOOL_DENIED",
  },
  {
    name: "required tool null",
    events: [
      chunk(
        {
          tool_calls: [
            {
              index: 0,
              id: "one",
              type: "function",
              function: { name: "snapshot_read", arguments: '{"snapshot":"task","path":null}' },
            },
          ],
        },
        "tool_calls",
      ),
      "[DONE]",
    ],
    code: "DISPATCHED_TOOL_DENIED",
  },
];
it.effect.each(badStreams)(
  "Chat rejects $name before any tool effects",
  ({ events, code, uncertain }) => {
    const rig = fixture({ rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        if (uncertain) {
          expect(result._tag).toBe("Success");
          if (result._tag === "Success")
            expect(result.success).toMatchObject({
              status: "uncertain",
              artifact: null,
              remoteStop: "unknown",
            });
        } else {
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure")
            expect(result.failure.code).toBe(code ?? "DISPATCHED_PROTOCOL_INVALID");
        }
        expect(rig.requests).toHaveLength(1);
        expect(rig.toolCalls()).toBe(0);
        expect(JSON.stringify(result)).not.toContain("synthetic-chat-key");
      }),
    );
  },
);
it.effect.each(["length", "content_filter", "unsupported"])(
  "Chat terminal %s is a dispatched incomplete response",
  (finish) => {
    const rig = fixture({ rounds: [round(JSON.stringify(artifact), finish)] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_RESPONSE_NOT_COMPLETED");
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);
it.effect("Chat refusal, empty output and partial JSON cannot complete cleanly", () =>
  Effect.gen(function* () {
    for (const events of [[chunk({ refusal: "no" }, "stop"), "[DONE]"], round(""), round("{")]) {
      const rig = fixture({ rounds: [events] });
      yield* rig.use(({ run }) =>
        Effect.gen(function* () {
          expect((yield* Effect.result(run()))._tag).toBe("Failure");
          expect(rig.toolCalls()).toBe(0);
          expect(rig.requests).toHaveLength(1);
        }),
      );
    }
  }),
);
it.effect("Chat does not invoke a terminal tool until the entire transport is consumed", () =>
  Effect.gen(function* () {
    const consumed = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const rig = fixture({
      stream: (turn) =>
        Effect.succeed(
          turn === 1
            ? Stream.concat(
                bytes(toolRound()),
                Stream.fromEffect(
                  Deferred.succeed(consumed, undefined).pipe(
                    Effect.andThen(Deferred.await(release)),
                    Effect.as(new Uint8Array()),
                  ),
                ),
              )
            : bytes(round(JSON.stringify(artifact), "stop", "chat_two")),
        ),
    });
    yield* rig.use(({ run }) =>
      Effect.gen(function* () {
        const fiber = yield* run().pipe(Effect.forkChild);
        yield* Deferred.await(consumed);
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
        yield* Deferred.succeed(release, undefined);
        expect((yield* Fiber.join(fiber)).status).toBe("completed");
        expect(rig.toolCalls()).toBe(1);
      }),
    );
  }).pipe(Effect.scoped),
);
it.effect("Chat durable exhaustion across a followup denies POST and leaves exact totals", () => {
  const rig = fixture({ rounds: [toolRound()] });
  return rig.use(({ run, store, task }) =>
    Effect.gen(function* () {
      for (let i = 0; i < 5; i++)
        yield* store.reserveRequest(task, i % 2 ? "messages-request" : "responses-request");
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_REQUEST_LIMIT");
      expect(rig.requests).toHaveLength(1);
      expect(rig.toolCalls()).toBe(1);
      expect(
        (yield* store.events(job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(6);
    }),
  );
});
it.effect("Chat denied reservation and abort after reservation prevent POST", () =>
  Effect.gen(function* () {
    const denied = fixture();
    yield* denied.use(({ run, store, task }) =>
      Effect.gen(function* () {
        for (let i = 0; i < 6; i++) yield* store.reserveRequest(task, "native-dispatch");
        expect((yield* Effect.flip(run())).code).toBe("REQUEST_LIMIT");
        expect(denied.requests).toHaveLength(0);
      }),
    );
    const aborted = fixture({ afterReserve: (controller) => controller.abort() });
    yield* aborted.use(({ run, store }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("CANCELLED");
        expect(aborted.requests).toHaveLength(0);
        expect(
          (yield* store.events(job.id)).filter((event) => event.type === "model.request-reserved"),
        ).toHaveLength(1);
      }),
    );
  }),
);
it.effect.each([
  { phase: "stream", deadline: false },
  { phase: "tool", deadline: false },
  { phase: "stream", deadline: true },
])(
  "Chat $phase cancellation deadline=$deadline awaits cleanup and prevents followup",
  ({ phase, deadline }) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const cleaned = yield* Deferred.make<void>();
      const pending = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.ensuring(Deferred.succeed(cleaned, undefined)),
      );
      const rig = fixture({
        taskMs: 10000,
        stream: () =>
          Effect.succeed(phase === "stream" ? Stream.fromEffect(pending) : bytes(toolRound())),
        tool: () => pending,
      });
      yield* rig.use(({ run }) =>
        Effect.gen(function* () {
          if (deadline) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          try {
            const fiber = yield* run().pipe(Effect.forkChild);
            yield* Deferred.await(entered);
            if (deadline) vi.advanceTimersByTime(10000);
            else rig.controller.abort();
            const result = yield* Fiber.join(fiber);
            yield* Deferred.await(cleaned);
            expect(result).toMatchObject({
              status: "cancelled",
              artifact: null,
              remoteStop: "unknown",
              usage: { controllableRequests: 1 },
            });
            expect(rig.requests).toHaveLength(1);
            expect(rig.signal()?.aborted).toBe(true);
          } finally {
            if (deadline) vi.useRealTimers();
          }
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "Chat endpoint and schema preflight refuse before credential service acquisition or reservation",
  () =>
    Effect.gen(function* () {
      for (const endpoint of [
        "http://api.invalid/chat/completions",
        "https://user:pass@api.invalid/chat/completions",
        "https://api.invalid/responses",
        "https://api.invalid/chat/completions?q=private",
        "https://api.invalid/chat/completions#fragment",
      ]) {
        const rig = fixture({ endpoint });
        yield* rig.use(({ run, store }) =>
          Effect.gen(function* () {
            expect((yield* Effect.flip(run())).code).toBe("CONNECTION_UNAVAILABLE");
            expect(rig.credentialAcquisitions()).toBe(0);
            expect(rig.credentialCalls()).toBe(0);
            expect(rig.requests).toHaveLength(0);
            expect(
              (yield* store.events(job.id)).filter(
                (event) => event.type === "model.request-reserved",
              ),
            ).toHaveLength(0);
          }),
        );
      }
      const projection = vi.spyOn(ChatSchema, "roleSchema").mockReturnValue({
        type: "object",
        properties: {},
        required: [],
        additionalProperties: true,
      });
      try {
        const rig = fixture();
        yield* rig.use(({ run, store }) =>
          Effect.gen(function* () {
            expect((yield* Effect.flip(run())).code).toBe("SCHEMA_UNSUPPORTED");
            expect(rig.credentialAcquisitions()).toBe(0);
            expect(rig.credentialCalls()).toBe(0);
            expect(rig.requests).toHaveLength(0);
            expect(
              (yield* store.events(job.id)).filter(
                (event) => event.type === "model.request-reserved",
              ),
            ).toHaveLength(0);
          }),
        );
      } finally {
        projection.mockRestore();
      }
    }),
);
it.effect(
  "Chat missing credential, cancellation before dispatch and reserved options refuse without POST",
  () =>
    Effect.gen(function* () {
      for (const options of [
        { key: null },
        { abort: true },
        { routeOptions: { temperature: 1 } },
        { routeOptions: { max_tokens: 10 } },
      ]) {
        const rig = fixture(options);
        yield* rig.use(({ run, store }) =>
          Effect.gen(function* () {
            expect((yield* Effect.result(run()))._tag).toBe("Failure");
            expect(rig.requests).toHaveLength(0);
            expect(
              (yield* store.events(job.id)).filter(
                (event) => event.type === "model.request-reserved",
              ),
            ).toHaveLength(0);
          }),
        );
      }
    }),
);

const identified = (events: ReadonlyArray<unknown>, id: string) =>
  events.map((event) => (typeof event === "object" && event !== null ? { ...event, id } : event));
it.effect("Chat emits only the engine-owned strict request and replaces usage snapshots", () => {
  const events = round();
  events[0] = {
    ...(events[0] as C.JsonObject),
    usage: { prompt_tokens: 99, completion_tokens: 2, total_tokens: 101 },
  };
  const rig = fixture({ rounds: [events] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const result = yield* run();
      const body = rig.requests[0]!.body;
      expect(Object.keys(body).sort()).toEqual([
        "max_completion_tokens",
        "messages",
        "model",
        "n",
        "parallel_tool_calls",
        "response_format",
        "store",
        "stream",
        "stream_options",
        "tool_choice",
        "tools",
      ]);
      expect(body).toMatchObject({
        model: "owner-model",
        n: 1,
        stream: true,
        stream_options: { include_usage: true },
        parallel_tool_calls: false,
        tool_choice: "auto",
        max_completion_tokens: 4096,
        store: false,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: "review_discovery",
            strict: true,
            schema: {
              type: "object",
              additionalProperties: false,
              required: ["role", "candidates", "reviewedPaths", "unreviewedPaths"],
            },
          },
        },
      });
      const definitions = body.tools as C.JsonObject[];
      expect(definitions.map((tool) => (tool.function as C.JsonObject).name)).toEqual([
        "snapshot_read",
        "snapshot_search",
        "check_request",
        "finding_submit",
        "artifact_read",
      ]);
      expect(
        definitions.every(
          (tool) => tool.type === "function" && (tool.function as C.JsonObject).strict === true,
        ),
      ).toBe(true);
      expect((body.messages as C.JsonObject[])[0]!.role).toBe("system");
      const wireContext = String((body.messages as C.JsonObject[])[1]!.content);
      const context = yield* decodeWireContext(wireContext);
      expect(Object.keys(context).sort()).toEqual([
        "artifacts",
        "baseSnapshot",
        "candidates",
        "focus",
        "observations",
        "outputInstructions",
        "requirements",
        "role",
        "snapshot",
      ]);
      expect(context).toMatchObject({
        role: "discovery",
        focus: [],
        requirements: [],
        candidates: [],
        observations: [],
        artifacts: [],
        snapshot: { repositoryId: "repo", files: [{ path: "app.ts" }] },
        baseSnapshot: { repositoryId: "repo", files: [{ path: "app.ts" }] },
      });
      expect(context.outputInstructions).not.toContain("scanner-triage");
      expect(wireContext).not.toContain("/fixture/snapshot");
      // The backend storage root never reaches a provider.
      expect(context.snapshot).not.toHaveProperty("root");
      expect(context.baseSnapshot).not.toHaveProperty("root");
      expect(result.usage).toMatchObject({
        providerMessages: [
          {
            completionId: "chat_one",
            usage: {
              prompt_tokens: 11,
              completion_tokens: 7,
              total_tokens: 18,
              prompt_tokens_details: { cached_tokens: 3 },
              completion_tokens_details: { reasoning_tokens: 2 },
            },
          },
        ],
      });
      expect(JSON.stringify([body, result])).not.toMatch(/synthetic-chat-key|"private"/);
    }),
  );
});
it.effect("Chat absent model and absent or null usage remain unknown", () =>
  Effect.gen(function* () {
    for (const usage of [undefined, null]) {
      const events = [chunk({ content: JSON.stringify(artifact) }, "stop"), "[DONE]"].map(
        (event) => {
          if (typeof event === "string") return event;
          const { model: _model, ...rest } = event;
          return { ...rest, ...(usage === null ? { usage } : {}) };
        },
      );
      const rig = fixture({ rounds: [events] });
      yield* rig.use(({ run }) =>
        Effect.gen(function* () {
          expect(yield* run()).toMatchObject({
            status: "completed",
            actualModel: "unknown",
            usage: { providerMessages: [{ completionId: "chat_one", usage: {} }] },
          });
        }),
      );
    }
  }),
);
const unsafeLabels = [
  "https://api.example.invalid/v1/chat/completions",
  "/private/model-path",
  "relative/private/path",
  "..",
  "host:model",
  "C:\\private\\model",
  "synthetic-chat-key",
  "control\u0001value",
  "x".repeat(257),
];
it.effect.each(unsafeLabels)(
  "Chat unsafe reported model %j remains unknown and unretained",
  (model) => {
    const events = round().map((event) =>
      typeof event === "object" && event !== null ? { ...event, model } : event,
    );
    const rig = fixture({ rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* run();
        expect(result.actualModel).toBe("unknown");
        expect(JSON.stringify(result)).not.toContain(model);
      }),
    );
  },
);
it.effect.each(unsafeLabels)(
  "Chat unsafe completion id %j rejects before metadata or tools",
  (id) => {
    const rig = fixture({ rounds: [identified(toolRound(), id)] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Failure");
        expect(rig.toolCalls()).toBe(0);
        expect(JSON.stringify(result)).not.toContain(id);
      }),
    );
  },
);
it.effect(
  "Chat malformed UTF8, trailing bytes and post-terminal stream errors cannot grant a tool",
  () =>
    Effect.gen(function* () {
      for (const stream of [
        Stream.succeed(new Uint8Array([255])),
        Stream.succeed(Buffer.concat([encode(toolRound()), Buffer.from("trailing")])),
        Stream.concat(bytes(toolRound()), Stream.fail(Runner.error("RAW", "synthetic-chat-key"))),
      ]) {
        const rig = fixture({ stream: () => Effect.succeed(stream) });
        yield* rig.use(({ run }) =>
          Effect.gen(function* () {
            const result = yield* Effect.result(run());
            expect(result._tag === "Failure" || result.success.status === "uncertain").toBe(true);
            expect(rig.toolCalls()).toBe(0);
            expect(rig.requests).toHaveLength(1);
            expect(JSON.stringify(result)).not.toContain("synthetic-chat-key");
          }),
        );
      }
    }),
);
it.effect("Chat HTTP rejection never drops fields or replays a model request", () => {
  const rig = fixture({
    stream: () =>
      Effect.fail(Runner.error("RAW", "Unsupported max_completion_tokens synthetic-chat-key")),
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect(yield* run()).toMatchObject({
        status: "uncertain",
        artifact: null,
        remoteStop: "unknown",
      });
      expect(rig.requests).toHaveLength(1);
      expect(rig.requests[0]!.body.max_completion_tokens).toBe(4096);
      expect(rig.toolCalls()).toBe(0);
    }),
  );
});
it.effect("Chat tool IDs cannot be reused across HTTP turns", () => {
  const rig = fixture({ rounds: [toolRound(), identified(toolRound(), "chat_two")] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
      expect(rig.toolCalls()).toBe(1);
      expect(rig.requests).toHaveLength(2);
    }),
  );
});
it.effect("Chat provider, tool and serialized history limits remain task-wide", () =>
  Effect.gen(function* () {
    const oversized = fixture({
      stream: () => Effect.succeed(Stream.succeed(new Uint8Array(1024 * 1024 + 1))),
    });
    yield* oversized.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(oversized.toolCalls()).toBe(0);
      }),
    );
    const cumulative = fixture({
      stream: (turn) =>
        Effect.succeed(
          Stream.succeed(
            encode(
              identified(toolRound(`call_${turn}`), `chat_${turn}`).map((event, index) =>
                index === 0
                  ? { ...(event as C.JsonObject), system_fingerprint: "x".repeat(550000) }
                  : event,
              ),
            ),
          ),
        ),
    });
    yield* cumulative.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(cumulative.requests).toHaveLength(2);
        expect(cumulative.toolCalls()).toBe(1);
      }),
    );
    const tool = fixture({
      rounds: [toolRound()],
      tool: () => Effect.succeed({ text: "x".repeat(1024 * 1024) }),
    });
    yield* tool.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(tool.requests).toHaveLength(1);
      }),
    );
    const history = fixture({
      stream: (turn) =>
        Effect.succeed(bytes(identified(toolRound(`call_${turn}`), `chat_${turn}`))),
      tool: () => Effect.succeed({ text: "x".repeat(900000) }),
    });
    yield* history.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(history.requests).toHaveLength(5);
        expect(history.toolCalls()).toBe(5);
      }),
    );
  }),
);

const focusedFinding = Schema.decodeUnknownSync(C.Candidate)({
  id: "focused-finding",
  type: "production_defect",
  claim: "registered claim",
  conditions: "registered conditions",
  expected: "registered expected",
  path: "app.ts",
  line: 1,
  requirementIds: [],
  sourceArtifactIds: [],
});
const semantic = {
  interpretation: "unresolved",
  claim: focusedFinding.claim,
  conditions: focusedFinding.conditions,
  expected: focusedFinding.expected,
  explanation: "Source interpretation only",
  requirementIds: [],
  sourceArtifactIds: [],
  checks: [],
  controls: null,
};
it.effect(
  "Chat controls omission preserves original semantics and downstream task-grant authority",
  () =>
    Effect.gen(function* () {
      const good = {
        role: "challenge",
        findingId: focusedFinding.id,
        semanticAssessment: semantic,
        objections: [],
      };
      for (const sources of [[], ["source-fixture"]]) {
        const rig = fixture({
          role: "challenge",
          finding: focusedFinding,
          rounds: [
            round(
              JSON.stringify({
                ...good,
                semanticAssessment: { ...semantic, sourceArtifactIds: sources },
              }),
            ),
          ],
        });
        yield* rig.use(({ run, store, task }) =>
          Effect.gen(function* () {
            const result = yield* run();
            expect(result.status).toBe("completed");
            if (result.artifact?.role !== "challenge")
              throw new Error("Expected challenge artifact");
            expect(result.artifact.semanticAssessment).not.toHaveProperty("controls");
            const validated = yield* Effect.result(
              Tools.validateFocusedArtifact(store, task, result.artifact),
            );
            expect(validated._tag).toBe(sources.length ? "Failure" : "Success");
            if (validated._tag === "Failure") expect(validated.failure.code).toBe("INVALID_OUTPUT");
          }),
        );
      }
    }),
);
it.effect(
  "Chat valid wire cannot reference an unknown finding or observation through original artifact validation",
  () =>
    Effect.gen(function* () {
      for (const value of [
        {
          role: "reporting",
          narrative: "Valid schema",
          findingIds: ["unknown-finding"],
          observationIds: [],
        },
        {
          role: "reporting",
          narrative: "Valid schema",
          findingIds: [],
          observationIds: ["unknown-observation"],
        },
        { role: "discovery", candidates: [], reviewedPaths: ["unknown.ts"], unreviewedPaths: [] },
      ]) {
        const rig = fixture({
          role: value.role as C.ReviewRole,
          rounds: [round(JSON.stringify(value))],
        });
        yield* rig.use(({ run }) =>
          Effect.gen(function* () {
            expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_INVALID_OUTPUT");
            expect(rig.requests).toHaveLength(1);
          }),
        );
      }
    }),
);
it.effect(
  "Chat followups share the focused intervention budget with Messages and Responses",
  () => {
    const rig = fixture({
      role: "challenge",
      finding: focusedFinding,
      interventions: 2,
      rounds: [toolRound(), identified(toolRound("call_two"), "chat_two")],
    });
    return rig.use(({ run, store, task }) =>
      Effect.gen(function* () {
        yield* store.reserveRequest(task, "messages-request");
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_INTERVENTION_LIMIT");
        expect(rig.requests).toHaveLength(1);
        expect(rig.toolCalls()).toBe(1);
        expect(
          (yield* store.events(job.id))
            .filter((event) => event.type === "model.request-reserved")
            .map((event) => event.payload.kind),
        ).toEqual(["messages-request", "chat-completions-request"]);
      }),
    );
  },
);

it.effect(
  "Chat final turn with unsafe or absent model resets the prior safe model to unknown",
  () =>
    Effect.gen(function* () {
      for (const model of [undefined, "relative/private/model"]) {
        const second = round(JSON.stringify(artifact), "stop", "chat_two").map((event) => {
          if (typeof event !== "object" || event === null) return event;
          const { model: _prior, ...rest } = event as C.JsonObject;
          return { ...rest, ...(model === undefined ? {} : { model }) };
        });
        const rig = fixture({ rounds: [toolRound(), second] });
        yield* rig.use(({ run }) =>
          Effect.gen(function* () {
            expect((yield* run()).actualModel).toBe("unknown");
            expect(rig.requests).toHaveLength(2);
          }),
        );
      }
    }),
);

it.effect.each(privateValues)(
  "Chat rejects selected private literal split across inert text before a tool: %s",
  (value) => {
    const events = toolRound();
    const first = events[0] as C.JsonObject;
    const second = events[1] as C.JsonObject;
    const firstChoice = (first.choices as C.JsonObject[])[0]!;
    const secondChoice = (second.choices as C.JsonObject[])[0]!;
    events[0] = {
      ...first,
      choices: [
        {
          ...firstChoice,
          delta: { ...(firstChoice.delta as C.JsonObject), content: value.slice(0, 5) },
        },
      ],
    };
    events[1] = {
      ...second,
      choices: [
        {
          ...secondChoice,
          delta: { ...(secondChoice.delta as C.JsonObject), content: value.slice(5) },
        },
      ],
    };
    const rig = fixture({ rounds: [events] });
    return rig.use(({ run, store }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("DISPATCHED_PRIVATE_VALUE_REFLECTION");
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
        expect(JSON.stringify([result, yield* store.events(job.id)])).not.toContain(value);
      }),
    );
  },
);
it.effect("Chat does not normalize a required nullable tool field", () => {
  const args = {
    snapshot: "task",
    source: { path: "check.test.ts", text: "test('x', () => expect(1).toBe(1))" },
    variant: null,
    assertionRequirementIds: [],
    profile: "vitest",
  };
  const events = [
    chunk(
      {
        tool_calls: [
          {
            index: 0,
            id: "check_one",
            type: "function",
            function: { name: "check_request", arguments: JSON.stringify(args) },
          },
        ],
      },
      "tool_calls",
    ),
    "[DONE]",
  ];
  const rig = fixture({
    rounds: [events, round(JSON.stringify(artifact), "stop", "chat_two")],
    tool: (name, decoded) =>
      Effect.sync(() => {
        expect(name).toBe("check.request");
        expect(decoded).toEqual(args);
        return { checkId: "synthetic-only" };
      }),
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* run()).status).toBe("completed");
      expect(rig.toolCalls()).toBe(1);
    }),
  );
});

it.effect("Chat empty refusal marker cannot grant a completed artifact", () => {
  const rig = fixture({
    rounds: [[chunk({ content: JSON.stringify(artifact), refusal: "" }, "stop"), "[DONE]"]],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const result = yield* Effect.result(run());
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure")
        expect(result.failure.code).toBe("DISPATCHED_RESPONSE_REFUSED");
      expect(rig.toolCalls()).toBe(0);
    }),
  );
});
it.effect("Chat retains only approved cache and reasoning usage details", () => {
  const events = round();
  events[2] = {
    ...finalUsage(),
    usage: {
      prompt_tokens: 9,
      completion_tokens: 4,
      total_tokens: 13,
      prompt_tokens_details: { cached_tokens: 2, audio_tokens: 1 },
      completion_tokens_details: {
        reasoning_tokens: 3,
        audio_tokens: 1,
        accepted_prediction_tokens: 4,
        rejected_prediction_tokens: 5,
      },
    },
  };
  const rig = fixture({ rounds: [events] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* run()).usage).toEqual({
        controllableRequests: 1,
        connectionIdentity: "chat-revision-one",
        providerMessages: [
          {
            completionId: "chat_one",
            usage: {
              prompt_tokens: 9,
              completion_tokens: 4,
              total_tokens: 13,
              prompt_tokens_details: { cached_tokens: 2 },
              completion_tokens_details: { reasoning_tokens: 3 },
            },
          },
        ],
      });
    }),
  );
});

it.effect(
  "Chat invalid token counters stay unknown instead of becoming zeros or invented totals",
  () => {
    const events = round();
    events[2] = {
      ...finalUsage(),
      usage: {
        prompt_tokens: -1,
        completion_tokens: Number.MAX_SAFE_INTEGER + 1,
        total_tokens: 1.5,
        prompt_tokens_details: { cached_tokens: -2 },
        completion_tokens_details: { reasoning_tokens: "3" },
      },
    };
    const rig = fixture({ rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* run()).usage).toMatchObject({
          providerMessages: [{ completionId: "chat_one", usage: {} }],
        });
      }),
    );
  },
);

it.effect(
  "Chat retains split UTF8 ordinary commentary with one complete tool in exact followup history",
  () => {
    const events = toolRound();
    const first = events[0] as C.JsonObject;
    const second = events[1] as C.JsonObject;
    const firstChoice = (first.choices as C.JsonObject[])[0]!;
    const secondChoice = (second.choices as C.JsonObject[])[0]!;
    events[0] = {
      ...first,
      choices: [
        {
          ...firstChoice,
          delta: { ...(firstChoice.delta as C.JsonObject), content: "Source 🦊 " },
        },
      ],
    };
    events[1] = {
      ...second,
      choices: [
        {
          ...secondChoice,
          delta: { ...(secondChoice.delta as C.JsonObject), content: "is inert" },
        },
      ],
    };
    const rig = fixture({ rounds: [events, round(JSON.stringify(artifact), "stop", "chat_two")] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Success");
        if (result._tag !== "Success") return;
        expect(result.success.status).toBe("completed");
        const messages = rig.requests[1]!.body.messages as C.JsonObject[];
        expect(messages[2]).toEqual({
          role: "assistant",
          content: "Source 🦊 is inert",
          tool_calls: [
            {
              id: "call_one",
              type: "function",
              function: { name: "snapshot_read", arguments: '{"snapshot":"task","path":"app.ts"}' },
            },
          ],
        });
        expect(messages[3]).toMatchObject({ role: "tool", tool_call_id: "call_one" });
        expect(rig.toolCalls()).toBe(1);
        expect(rig.requests).toHaveLength(2);
      }),
    );
  },
);

it.effect.each(["openai-strict", "deepseek-nonthinking-json-v1"] as const)(
  "%s still rejects OpenRouter's repeated one-choice accounting terminal before tool effects",
  (dialect) => {
    const events = toolRound();
    const terminal = chunk({}, "tool_calls");
    events.splice(2, 1, terminal, { ...terminal, usage: { total_tokens: 1 } });
    const rig = fixture({ dialect, rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);

const challengeSemantic = {
  interpretation: semantic.interpretation,
  claim: semantic.claim,
  conditions: semantic.conditions,
  expected: semantic.expected,
  explanation: semantic.explanation,
  requirementIds: semantic.requirementIds,
  sourceArtifactIds: semantic.sourceArtifactIds,
  checks: semantic.checks,
};
const recordedMistakes = [
  {
    role: "discovery" as const,
    reason: "Each discovery candidate must exactly match a candidate registered for this review.",
    rule: "Call finding.submit for each genuinely distinct newly discovered candidate",
    invalid: {
      role: "discovery" as const,
      candidates: [{ ...focusedFinding, id: "unregistered-finding" }],
      reviewedPaths: ["app.ts"],
      unreviewedPaths: [],
    },
    repaired: {
      role: "discovery" as const,
      candidates: [],
      reviewedPaths: ["app.ts"],
      unreviewedPaths: [],
    },
  },
  {
    role: "investigation" as const,
    reason: "The output findingId must equal the focused finding id recorded for this task.",
    rule: `the final findingId must be exactly ${JSON.stringify(focusedFinding.id)}`,
    invalid: {
      role: "investigation" as const,
      findingId: "other-finding",
      requirementIds: [],
      sourceArtifactIds: [],
      checkRequests: [],
      assumptions: [],
      conflicts: [],
    },
    repaired: {
      role: "investigation" as const,
      findingId: focusedFinding.id,
      requirementIds: [],
      sourceArtifactIds: [],
      checkRequests: [],
      assumptions: [],
      conflicts: [],
    },
  },
  {
    role: "challenge" as const,
    reason:
      "The semanticAssessment must restate the focused candidate's claim, conditions, and expected text exactly.",
    rule: "If semanticAssessment is present, its claim, conditions, and expected must exactly restate",
    invalid: {
      role: "challenge" as const,
      findingId: focusedFinding.id,
      semanticAssessment: { ...challengeSemantic, claim: "a different claim" },
      objections: [],
    },
    repaired: {
      role: "challenge" as const,
      findingId: focusedFinding.id,
      semanticAssessment: challengeSemantic,
      objections: [],
    },
  },
];
it.effect(
  "discovery can retain a candidate registered by an earlier attempt without submitting it again",
  () => {
    const rig = fixture({
      repairReason: "The model did not return complete valid JSON.",
      rounds: [
        round(
          JSON.stringify({
            role: "discovery",
            candidates: [focusedFinding],
            reviewedPaths: ["app.ts"],
            unreviewedPaths: [],
          }),
        ),
      ],
    });
    return rig.use(({ store, run }) =>
      Effect.gen(function* () {
        yield* store.putCandidate(job.id, focusedFinding);
        const result = yield* run();
        expect(result.status).toBe("completed");
        expect(result.artifact).toMatchObject({ candidates: [focusedFinding] });
        expect(yield* store.listCandidates(job.id)).toEqual([focusedFinding]);
        expect(rig.toolCalls()).toBe(0);
        const system = (rig.requests[0]!.body.messages as C.JsonObject[])[0]!.content;
        expect(String(system)).toContain("candidates retained from an earlier attempt");
        expect(String(system)).toContain(
          "do not submit them again or paraphrase them as new candidates",
        );
      }),
    );
  },
);
it.effect.each(recordedMistakes)(
  "$role instructions state the validated rule and carry the fixed repair reason",
  ({ role, reason, rule, repaired }) => {
    const rig = fixture({
      role,
      ...(role === "discovery" ? {} : { finding: focusedFinding }),
      repairReason: reason,
      rounds: [round(JSON.stringify(repaired))],
    });
    return rig.use(({ run, task }) =>
      Effect.gen(function* () {
        const result = yield* run();
        expect(result.status).toBe("completed");
        const system = (rig.requests[0]!.body.messages as C.JsonObject[])[0]!.content;
        expect(String(system)).toContain(rule);
        expect(String(system)).toContain(reason);
        expect(String(system)).not.toContain("Submit candidates and checks through the tools");
        if (role !== "discovery") {
          expect(String(system)).toContain(JSON.stringify(focusedFinding.id));
          expect(String(system)).toContain("The focused candidate is already registered");
          expect(String(system)).toContain(
            "Do not call finding.submit to register it again or paraphrase it as a new candidate",
          );
          expect(String(system)).toContain(
            "Use finding.submit only for a genuinely distinct newly discovered claim",
          );
          expect(rig.toolCalls()).toBe(0);
        }
        if (role === "challenge") {
          expect(String(system)).toContain(
            "read its artifact with artifact.read before naming a check",
          );
          expect(String(system)).toContain(
            "Copy file and name exactly from one entry in tests.tests[]",
          );
          expect(String(system)).toContain("never infer, shorten or rewrite it");
          expect(String(system)).toContain(
            "including retained checks from failed or repaired attempts",
          );
          expect(String(system)).toContain("Keep contrary and unavailable results explicit");
        }
        expect(task.focusedFindingIds).toEqual(role === "discovery" ? [] : [focusedFinding.id]);
      }),
    );
  },
);
it.effect.each(recordedMistakes)(
  "focused validation still rejects the recorded $role mistake unchanged",
  ({ role, reason, invalid }) => {
    const rig = fixture({
      role,
      ...(role === "discovery" ? {} : { finding: focusedFinding }),
    });
    return rig.use(({ store, task }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(Tools.validateFocusedArtifact(store, task, invalid));
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.code).toBe("INVALID_OUTPUT");
          expect(result.failure.message).toBe(reason);
        }
      }),
    );
  },
);
const roleArtifactSchemaMistakes = [
  {
    name: "a missing required key",
    role: "challenge" as const,
    finding: focusedFinding,
    invalid: { role: "challenge", objections: [] },
    expected:
      "The role output does not match the required RoleArtifact schema: missing required key at findingId",
  },
  {
    name: "a wrong type",
    role: "challenge" as const,
    finding: focusedFinding,
    invalid: { role: "challenge", findingId: 42, objections: [] },
    expected:
      "The role output does not match the required RoleArtifact schema: wrong type at findingId",
  },
  {
    name: "an undeclared key",
    role: "discovery" as const,
    finding: undefined,
    invalid: {
      role: "discovery",
      candidates: [
        {
          id: focusedFinding.id,
          type: "production_defect",
          claim: "registered claim",
          conditions: "registered conditions",
          expected: "registered expected",
          path: "app.ts",
          line: 1,
          requirementIds: [],
          sourceArtifactIds: [],
          severity: "high",
        },
      ],
      reviewedPaths: [],
      unreviewedPaths: [],
    },
    expected:
      "The role output does not match the required RoleArtifact schema: an undeclared key under candidates[0]",
  },
  {
    name: "an invalid literal",
    role: "challenge" as const,
    finding: focusedFinding,
    invalid: {
      role: "challenge",
      findingId: focusedFinding.id,
      objections: [],
      semanticAssessment: { interpretation: "not-a-declared-literal" },
    },
    expected:
      "The role output does not match the required RoleArtifact schema: a value outside the allowed values or forms at semanticAssessment.interpretation (omit an optional field instead of sending null)",
  },
  {
    name: "a length or limit violation",
    role: "investigation" as const,
    finding: focusedFinding,
    invalid: {
      role: "investigation",
      findingId: focusedFinding.id,
      requirementIds: [],
      sourceArtifactIds: [],
      checkRequests: [],
      assumptions: [],
      conflicts: [],
      impactAssessment: { impact: "", severity: "high" },
    },
    expected:
      "The role output does not match the required RoleArtifact schema: a length or limit violation at impactAssessment.impact",
  },
];
it.effect.each(roleArtifactSchemaMistakes)(
  "role artifact schema repair reason reports $name",
  ({ role, finding, invalid, expected }) => {
    const rig = fixture({ role, ...(finding === undefined ? {} : { finding }) });
    return rig.use(({ store, task }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(Tools.validateFocusedArtifact(store, task, invalid));
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.code).toBe("INVALID_OUTPUT");
          expect(result.failure.message).toBe(expected);
        }
      }),
    );
  },
);
it.effect(
  "role artifact schema repair reason never echoes model values or undeclared key names",
  () => {
    const rig = fixture({ role: "challenge", finding: focusedFinding });
    const modelValue = "model-supplied-string-value";
    const undeclaredKey = "undeclaredModelKeyName";
    return rig.use(({ store, task }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(
          Tools.validateFocusedArtifact(store, task, {
            role: "challenge",
            findingId: modelValue,
            objections: [],
            [undeclaredKey]: modelValue,
          }),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.message).toBe(
            "The role output does not match the required RoleArtifact schema: an undeclared key at the top level",
          );
          expect(result.failure.message).not.toContain(modelValue);
          expect(result.failure.message).not.toContain(undeclaredKey);
        }
      }),
    );
  },
);
