import { expect, it, vi } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Fiber, Schema, Stream } from "effect";
import * as Runner from "./ReviewRunner.ts";
import { artifact, bytes, chunk, encode, fixture } from "../testkit/ChatRunnerRig.ts";

type MutableObject = Record<string, C.JsonObject[string]>;

const terminal = (finish = "stop", id = "router_final") => ({
  ...chunk({}, finish, id, "vendor/reported-model"),
  provider: "Provider/region-1",
  choices: [{ index: 0, delta: {}, finish_reason: finish, native_finish_reason: "end_turn" }],
});
const round = (text = JSON.stringify(artifact)): unknown[] => [
  chunk({ content: text }, null, "router_final", "vendor/reported-model"),
  terminal(),
  { ...terminal(), usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } },
  "[DONE]",
];
const toolRound = () => [
  chunk(
    {
      tool_calls: [
        {
          index: 0,
          id: "call_one",
          type: "function",
          function: { name: "snapshot_read", arguments: '{"snapshot":"task","path":"app.ts"}' },
        },
      ],
    },
    null,
    "router_tool",
    "vendor/reported-model",
  ),
  terminal("tool_calls", "router_tool"),
  { ...terminal("tool_calls", "router_tool"), usage: { prompt_tokens: 2 } },
  "[DONE]",
];

it.effect.each([
  { selection: "router-selected" } as const,
  { selection: "only", providerSlug: "Provider/region-1" } as const,
])(
  "OpenRouter saved resolver preserves $selection routing and completes tools with one accounting terminal",
  (routing) => {
    const rig = fixture({
      dialect: "openrouter-strict-v1",
      routing,
      rounds: [toolRound(), round()],
    });
    return rig.use(({ resolver, task, run, store }) =>
      Effect.gen(function* () {
        expect(yield* resolver.resolveConnection(task.route.connectionId)).toMatchObject({
          dialect: "openrouter-strict-v1",
          routing,
        });
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Success");
        if (result._tag !== "Success") return;
        expect(result.success).toMatchObject({
          status: "completed",
          artifact,
          actualModel: "vendor/reported-model",
          usage: {
            controllableRequests: 2,
            requestedRouting: routing,
            providerMessages: [
              {
                completionId: "router_tool",
                reportedProvider: "Provider/region-1",
                reportedModel: "vendor/reported-model",
                nativeFinishReason: "end_turn",
                usage: { prompt_tokens: 2 },
              },
              { completionId: "router_final", usage: { total_tokens: 18 } },
            ],
          },
        });
        expect(rig.toolCalls()).toBe(1);
        expect(
          (yield* store.events(task.reviewId)).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toHaveLength(2);
      }),
    );
  },
);

it.effect("OpenRouter sends exactly the selected strict declaration and wire tool history", () => {
  const rig = fixture({
    dialect: "openrouter-strict-v1",
    routing: { selection: "only", providerSlug: "Provider/region-1" },
    rounds: [toolRound(), round()],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* run()).status).toBe("completed");
      const body = rig.requests[0]!.body;
      expect(Object.keys(body).sort()).toEqual(
        [
          "model",
          "stream",
          "stream_options",
          "max_completion_tokens",
          "parallel_tool_calls",
          "tool_choice",
          "tools",
          "response_format",
          "provider",
          "messages",
        ].sort(),
      );
      expect(body).toMatchObject({
        model: "vendor/owner-model",
        stream: true,
        stream_options: { include_usage: true },
        max_completion_tokens: 4096,
        parallel_tool_calls: false,
        tool_choice: "auto",
        provider: { require_parameters: true, allow_fallbacks: false, only: ["Provider/region-1"] },
        response_format: {
          type: "json_schema",
          json_schema: { name: "review_discovery", strict: true },
        },
      });
      expect(body.tools).toHaveLength(5);
      for (const tool of body.tools as MutableObject[])
        expect(tool.function).toMatchObject({
          strict: true,
          parameters: { type: "object", additionalProperties: false },
        });
      const messages = rig.requests[1]!.body.messages as MutableObject[];
      expect(messages[2]).toMatchObject({
        role: "assistant",
        tool_calls: [
          {
            id: "call_one",
            function: { name: "snapshot_read", arguments: '{"snapshot":"task","path":"app.ts"}' },
          },
        ],
      });
      expect(messages[3]).toMatchObject({ role: "tool", tool_call_id: "call_one" });
    }),
  );
});

it.effect.each([
  "owner-model",
  "openrouter/auto",
  "OpenRouter/auto",
  "vendor/model@preset",
  "@preset",
  "vendor/model:free",
  "https://vendor/model",
  "vendor/model/extra",
  "vendor//model",
  "vendor/ä",
])("OpenRouter model %s fails before credential, reservation and POST", (model) => {
  const rig = fixture({ dialect: "openrouter-strict-v1", model });
  return rig.use(({ run, store, task }) =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run())).code).toBe("MODEL_UNSUPPORTED");
      expect(rig.credentialCalls()).toBe(0);
      expect(rig.requests).toHaveLength(0);
      expect(
        (yield* store.events(task.reviewId)).filter((e) => e.type === "model.request-reserved"),
      ).toHaveLength(0);
    }),
  );
});

it.effect(
  "OpenRouter router-selected does not copy its selected model or provider into observations",
  () => {
    const events = round();
    for (const event of events)
      if (typeof event === "object" && event !== null) {
        const object = event as MutableObject;
        delete object.model;
        delete object.provider;
        for (const choice of object.choices as MutableObject[]) delete choice.native_finish_reason;
      }
    const rig = fixture({ dialect: "openrouter-strict-v1", rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* run();
        expect(result.actualModel).toBe("unknown");
        expect(result.usage).toMatchObject({
          requestedRouting: { selection: "router-selected" },
          providerMessages: [
            {
              reportedModel: "unknown",
              reportedProvider: "unknown",
              nativeFinishReason: "unknown",
            },
          ],
        });
        expect(rig.requests[0]!.body.provider).toEqual({
          require_parameters: true,
          allow_fallbacks: false,
        });
      }),
    );
  },
);

const unsafeLabels = [
  "synthetic-chat-key",
  "https://openrouter.ai/api/v1/chat/completions",
  "a:b",
  "/root/private",
  "a//b",
  "a/../b",
  "a/./b",
  "a\\b",
  "a\nvalue",
  " space",
  "space ",
  "a".repeat(257),
];
it.effect.each(unsafeLabels)(
  "OpenRouter unsafe reported label %j becomes unknown independently of requested route",
  (label) => {
    const events = round();
    for (const event of events)
      if (typeof event === "object" && event !== null) {
        const object = event as MutableObject;
        object.model = label;
        object.provider = label;
        for (const choice of object.choices as MutableObject[]) choice.native_finish_reason = label;
      }
    const rig = fixture({
      dialect: "openrouter-strict-v1",
      routing: { selection: "only", providerSlug: "Provider/region-1" },
      rounds: [events],
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* run();
        expect(result.actualModel).toBe("unknown");
        expect(result.usage).toMatchObject({
          requestedRouting: { selection: "only", providerSlug: "Provider/region-1" },
          providerMessages: [
            {
              reportedModel: "unknown",
              reportedProvider: "unknown",
              nativeFinishReason: "unknown",
            },
          ],
        });
        expect(JSON.stringify(result)).not.toContain(label);
      }),
    );
  },
);

it.effect.each(["model", "provider", "native_finish_reason"])(
  "OpenRouter compares raw unsafe %s before masking",
  (field) => {
    const events = toolRound();
    const first = events[1] as MutableObject;
    const second = events[2] as MutableObject;
    if (field === "native_finish_reason") {
      (first.choices as MutableObject[])[0]!.native_finish_reason = "unsafe:first";
      (second.choices as MutableObject[])[0]!.native_finish_reason = "unsafe:second";
    } else {
      first[field] = "unsafe:first";
      second[field] = "unsafe:second";
    }
    const rig = fixture({ dialect: "openrouter-strict-v1", rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.result(run()))._tag).toBe("Failure");
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);

const invalidAccounting: ReadonlyArray<{ name: string; amend: (events: unknown[]) => void }> = [
  { name: "duplicate accounting", amend: (e) => e.splice(3, 0, e[2]) },
  {
    name: "late semantic frame",
    amend: (e) =>
      e.splice(3, 0, chunk({ content: "late" }, null, "router_tool", "vendor/reported-model")),
  },
  {
    name: "changed normalized reason",
    amend: (e) => {
      const v = e[2] as MutableObject;
      (v.choices as MutableObject[])[0]!.finish_reason = "stop";
    },
  },
  {
    name: "changed native reason",
    amend: (e) => {
      const v = e[2] as MutableObject;
      (v.choices as MutableObject[])[0]!.native_finish_reason = "other";
    },
  },
  {
    name: "changed completion",
    amend: (e) => {
      (e[2] as MutableObject).id = "other";
    },
  },
  {
    name: "changed provider",
    amend: (e) => {
      (e[2] as MutableObject).provider = "Other";
    },
  },
  {
    name: "extra choice",
    amend: (e) => {
      const v = e[2] as MutableObject;
      (v.choices as MutableObject[]).push((v.choices as MutableObject[])[0]!);
    },
  },
  {
    name: "content",
    amend: (e) => {
      const v = e[2] as MutableObject;
      (v.choices as MutableObject[])[0]!.delta = { content: "late" };
    },
  },
  {
    name: "refusal",
    amend: (e) => {
      const v = e[2] as MutableObject;
      (v.choices as MutableObject[])[0]!.delta = { refusal: "" };
    },
  },
  {
    name: "tool",
    amend: (e) => {
      const v = e[2] as MutableObject;
      (v.choices as MutableObject[])[0]!.delta = { tool_calls: [] };
    },
  },
  {
    name: "empty usage",
    amend: (e) => {
      (e[2] as MutableObject).usage = {};
    },
  },
  {
    name: "cost only usage",
    amend: (e) => {
      (e[2] as MutableObject).usage = { cost: 1 };
    },
  },
  {
    name: "null usage",
    amend: (e) => {
      (e[2] as MutableObject).usage = null;
    },
  },
  {
    name: "invalid known counter",
    amend: (e) => {
      (e[2] as MutableObject).usage = { prompt_tokens: 2, completion_tokens: -1 };
    },
  },
  {
    name: "unsafe integer",
    amend: (e) => {
      (e[2] as MutableObject).usage = { total_tokens: Number.MAX_SAFE_INTEGER + 1 };
    },
  },
  {
    name: "null counter",
    amend: (e) => {
      (e[2] as MutableObject).usage = { prompt_tokens: 2, total_tokens: null };
    },
  },
  {
    name: "invalid details",
    amend: (e) => {
      (e[2] as MutableObject).usage = {
        prompt_tokens: 2,
        prompt_tokens_details: { cached_tokens: "2" },
      };
    },
  },
  {
    name: "zero-choice accounting",
    amend: (e) => {
      (e[2] as MutableObject).choices = [];
    },
  },
  {
    name: "data after DONE",
    amend: (e) => {
      e.push(e[2]);
    },
  },
];
it.effect.each(invalidAccounting)(
  "OpenRouter rejects $name before any terminal tool effect",
  ({ amend }) => {
    const events = toolRound();
    amend(events);
    const rig = fixture({ dialect: "openrouter-strict-v1", rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.result(run()))._tag).toBe("Failure");
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);

it.effect(
  "OpenRouter accepts conclusive no-usage completion and only approved accounting details",
  () =>
    Effect.gen(function* () {
      const absent = fixture({
        dialect: "openrouter-strict-v1",
        rounds: [
          [
            chunk(
              { content: JSON.stringify(artifact) },
              null,
              "router_final",
              "vendor/reported-model",
            ),
            terminal(),
            "[DONE]",
          ],
        ],
      });
      yield* absent.use(({ run }) =>
        Effect.gen(function* () {
          expect((yield* run()).usage?.providerMessages).toMatchObject([{ usage: {} }]);
        }),
      );
      const events = round();
      (events[2] as MutableObject).usage = {
        prompt_tokens_details: { cached_tokens: 0, private: "omit" },
        completion_tokens_details: { reasoning_tokens: 2 },
        cost: 1,
        private: "omit",
      };
      const rig = fixture({ dialect: "openrouter-strict-v1", rounds: [events] });
      yield* rig.use(({ run }) =>
        Effect.gen(function* () {
          const result = yield* run();
          expect(result.usage?.providerMessages).toMatchObject([
            {
              usage: {
                prompt_tokens_details: { cached_tokens: 0 },
                completion_tokens_details: { reasoning_tokens: 2 },
              },
            },
          ]);
          expect(JSON.stringify(result.usage)).not.toMatch(/private|cost/);
        }),
      );
    }),
);

const finding = Schema.decodeUnknownSync(C.Candidate)({
  id: "focused-finding",
  type: "production_defect",
  claim: "Returns null.",
  conditions: "Empty input.",
  expected: "Return an array.",
  path: "app.ts",
  line: 1,
  requirementIds: [],
  sourceArtifactIds: [],
});
const roleArtifacts: ReadonlyArray<C.RoleArtifact> = [
  artifact as C.RoleArtifact,
  {
    role: "investigation",
    findingId: finding.id,
    requirementIds: [],
    sourceArtifactIds: [C.ArtifactId.make("source-fixture")],
    checkRequests: [],
    assumptions: [],
    conflicts: [],
  },
  { role: "challenge", findingId: finding.id, objections: [] },
  { role: "reporting", narrative: "Source review only.", findingIds: [], observationIds: [] },
];
it.effect.each(roleArtifacts)(
  "OpenRouter original $role schema and retired producing route remain authoritative",
  (output) => {
    const rig = fixture({
      dialect: "openrouter-strict-v1",
      role: output.role,
      ...(["investigation", "challenge"].includes(output.role) ? { finding } : {}),
      routing: { selection: "only", providerSlug: "Original/region" },
      rounds: [toolRound(), round(JSON.stringify(output))],
    });
    return rig.use(({ run, config, resolver, task }) =>
      Effect.gen(function* () {
        yield* config.retireConnection(task.route.connectionId);
        expect(yield* resolver.resolveConnection(task.route.connectionId)).toMatchObject({
          identity: "chat-revision-one",
          routing: { selection: "only", providerSlug: "Original/region" },
        });
        const result = yield* run();
        expect(result.artifact).toEqual(output);
        expect(rig.requests[1]!.body.response_format).toMatchObject({
          json_schema: { name: `review_${output.role}`, strict: true },
        });
      }),
    );
  },
);

it.effect.each([
  { role: "discovery", candidates: [], reviewedPaths: ["unknown.ts"], unreviewedPaths: [] },
  {
    role: "investigation",
    findingId: "unregistered",
    requirementIds: [],
    sourceArtifactIds: [],
    checkRequests: [],
    assumptions: [],
    conflicts: [],
  },
  { role: "challenge", findingId: "unregistered", objections: [] },
  {
    role: "reporting",
    narrative: "Fake evidence",
    findingIds: [],
    observationIds: ["unregistered"],
  },
] as const)("OpenRouter final $role cannot bypass original evidence registration", (output) => {
  const rig = fixture({
    dialect: "openrouter-strict-v1",
    role: output.role,
    ...(["investigation", "challenge"].includes(output.role) ? { finding } : {}),
    rounds: [round(JSON.stringify(output))],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_INVALID_OUTPUT");
    }),
  );
});

it.effect.each(["missing DONE", "invalid UTF8", "truncated frame", "transport failure"])(
  "OpenRouter %s prevents terminal tool effects",
  (kind) => {
    const events = toolRound();
    const rig = fixture({
      dialect: "openrouter-strict-v1",
      stream: () =>
        Effect.succeed(
          kind === "missing DONE"
            ? bytes(events.slice(0, -1))
            : kind === "invalid UTF8"
              ? Stream.make(new Uint8Array([0xc3, 0x28]))
              : kind === "truncated frame"
                ? Stream.make(encode(events).subarray(0, -1))
                : bytes(events).pipe(
                    Stream.concat(
                      Stream.fail(Runner.error("NETWORK", "Synthetic transport failure")),
                    ),
                  ),
        ),
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag === "Failure" || result.success.status === "uncertain").toBe(true);
        expect(rig.toolCalls()).toBe(0);
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);

it.effect.each([
  [{ error: { message: "raw-private-error-canary" } }],
  [
    {
      ...terminal(),
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: "error",
          error: { message: "raw-private-error-canary" },
        },
      ],
    },
  ],
  [{ ...terminal(), choices: [{ index: 0, delta: {}, finish_reason: "error" }] }],
])("OpenRouter HTTP200 error remains uncertain without raw error retention", (events) => {
  const rig = fixture({ dialect: "openrouter-strict-v1", rounds: [[...events, "[DONE]"]] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const result = yield* run();
      expect(result.status).toBe("uncertain");
      expect(result.remoteStop).toBe("unknown");
      expect(JSON.stringify(result)).not.toContain("raw-private-error-canary");
      expect(rig.toolCalls()).toBe(0);
      expect(rig.requests).toHaveLength(1);
    }),
  );
});

it.effect.each([
  { name: "reasoning", delta: { reasoning: "unsupported" } },
  { name: "server tool", delta: { server_tool_calls: [] } },
  { name: "refusal", delta: { refusal: "" } },
  { name: "partial JSON", delta: { content: "{" } },
  { name: "empty", delta: { content: "" } },
])("OpenRouter $name never becomes a completed review", ({ delta }) => {
  const rig = fixture({
    dialect: "openrouter-strict-v1",
    rounds: [[chunk(delta, null, "router_final", "vendor/reported-model"), terminal(), "[DONE]"]],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.result(run()))._tag).toBe("Failure");
      expect(rig.requests).toHaveLength(1);
    }),
  );
});

it.effect.each(["length", "content_filter", "unsupported"])(
  "OpenRouter finish %s cannot complete",
  (finish) => {
    const rig = fixture({
      dialect: "openrouter-strict-v1",
      rounds: [
        [
          chunk(
            { content: JSON.stringify(artifact) },
            finish,
            "router_final",
            "vendor/reported-model",
          ),
          "[DONE]",
        ],
      ],
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_RESPONSE_NOT_COMPLETED");
      }),
    );
  },
);

it.effect("OpenRouter consumes comments and the full EOF before a registered tool effect", () =>
  Effect.gen(function* () {
    const held = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const rig = fixture({
      dialect: "openrouter-strict-v1",
      stream: (turn) =>
        Effect.succeed(
          turn === 1
            ? Stream.make(Buffer.from(": router heartbeat\n\n")).pipe(
                Stream.concat(bytes(toolRound())),
                Stream.concat(
                  Stream.fromEffect(
                    Deferred.succeed(held, undefined).pipe(
                      Effect.andThen(Deferred.await(resume)),
                      Effect.as(new Uint8Array()),
                    ),
                  ),
                ),
              )
            : bytes(round()),
        ),
    });
    yield* rig.use(({ run }) =>
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(run());
        yield* Deferred.await(held);
        expect(rig.toolCalls()).toBe(0);
        yield* Deferred.succeed(resume, undefined);
        expect((yield* Fiber.join(running)).status).toBe("completed");
        expect(rig.toolCalls()).toBe(1);
      }),
    );
  }).pipe(Effect.scoped),
);

it.effect("OpenRouter aggregate exhaustion includes prior mixed and fallback reservations", () => {
  const rig = fixture({ dialect: "openrouter-strict-v1", rounds: [toolRound()] });
  return rig.use(({ run, store, task }) =>
    Effect.gen(function* () {
      for (let i = 0; i < 5; i++)
        yield* store.reserveRequest(task, i % 2 ? "responses-request" : "messages-request");
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_REQUEST_LIMIT");
      expect(rig.requests).toHaveLength(1);
      expect(rig.toolCalls()).toBe(1);
      expect(
        (yield* store.events(task.reviewId)).filter((e) => e.type === "model.request-reserved"),
      ).toHaveLength(6);
    }),
  );
});

it.effect("OpenRouter denied reserve and cancellation around reservation prevent POST", () =>
  Effect.gen(function* () {
    const denied = fixture({ dialect: "openrouter-strict-v1" });
    yield* denied.use(({ run, store, task }) =>
      Effect.gen(function* () {
        for (let i = 0; i < 6; i++) yield* store.reserveRequest(task, "native-dispatch");
        expect((yield* Effect.flip(run())).code).toBe("REQUEST_LIMIT");
        expect(denied.requests).toHaveLength(0);
      }),
    );
    const before = fixture({ dialect: "openrouter-strict-v1", abort: true });
    yield* before.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("CANCELLED");
        expect(before.requests).toHaveLength(0);
      }),
    );
    const after = fixture({
      dialect: "openrouter-strict-v1",
      afterReserve: (controller) => controller.abort(),
    });
    yield* after.use(({ run, store, task }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("CANCELLED");
        expect(after.requests).toHaveLength(0);
        expect(
          (yield* store.events(task.reviewId)).filter((e) => e.type === "model.request-reserved"),
        ).toHaveLength(1);
      }),
    );
  }),
);

it.effect.each(["stream", "tool"])(
  "OpenRouter cancellation during %s waits for owned disposal",
  (phase) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const disposed = yield* Deferred.make<void>();
      const held = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.ensuring(Deferred.succeed(disposed, undefined)),
      );
      const rig = fixture({
        dialect: "openrouter-strict-v1",
        rounds: [toolRound()],
        ...(phase === "stream"
          ? { stream: () => Effect.succeed(Stream.fromEffect(held)) }
          : { tool: () => held.pipe(Effect.scoped) }),
      });
      yield* rig.use(({ run }) =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(run());
          yield* Deferred.await(entered);
          rig.controller.abort();
          expect((yield* Fiber.join(running)).status).toBe("cancelled");
          yield* Deferred.await(disposed);
          expect(rig.signal()?.aborted).toBe(true);
          expect(rig.requests).toHaveLength(1);
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect("OpenRouter task deadline interrupts a held stream and awaits cleanup", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    const held = Deferred.succeed(entered, undefined).pipe(
      Effect.andThen(Effect.never),
      Effect.ensuring(Deferred.succeed(cleaned, undefined)),
    );
    const rig = fixture({
      dialect: "openrouter-strict-v1",
      taskMs: 10000,
      stream: () => Effect.succeed(Stream.fromEffect(held)),
    });
    yield* rig.use(({ run }) =>
      Effect.gen(function* () {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const running = yield* Effect.forkChild(run());
          yield* Deferred.await(entered);
          vi.advanceTimersByTime(10000);
          expect((yield* Fiber.join(running)).status).toBe("cancelled");
          yield* Deferred.await(cleaned);
          expect(rig.signal()?.aborted).toBe(true);
          expect(rig.requests).toHaveLength(1);
        } finally {
          vi.useRealTimers();
        }
      }),
    );
  }).pipe(Effect.scoped),
);

it.effect("OpenRouter provider and tool output limits prevent followup effects", () =>
  Effect.gen(function* () {
    const provider = fixture({
      dialect: "openrouter-strict-v1",
      stream: () => Effect.succeed(Stream.make(new Uint8Array(1024 * 1024 + 1))),
    });
    yield* provider.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(provider.toolCalls()).toBe(0);
      }),
    );
    const tool = fixture({
      dialect: "openrouter-strict-v1",
      rounds: [toolRound()],
      tool: () => Effect.succeed({ content: "x".repeat(1024 * 1024) }),
    });
    yield* tool.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(tool.requests).toHaveLength(1);
        expect(tool.toolCalls()).toBe(1);
      }),
    );
    const history = fixture({
      dialect: "openrouter-strict-v1",
      tool: () => Effect.succeed({ content: "x".repeat(900000) }),
      stream: (turn) => {
        const events = JSON.parse(
          JSON.stringify(toolRound())
            .replaceAll("router_tool", `router_tool_${turn}`)
            .replaceAll("call_one", `call_${turn}`),
        ) as unknown[];
        return Effect.succeed(bytes(events));
      },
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

it.effect(
  "OpenRouter original strict nullable mapping does not widen tool argument authority",
  () => {
    const events = toolRound();
    const first = events[0] as MutableObject;
    const delta = (first.choices as MutableObject[])[0]!.delta as MutableObject;
    const call = (delta.tool_calls as MutableObject[])[0]!;
    (call.function as MutableObject).arguments = '{"snapshot":"task","path":"app.ts","extra":null}';
    const rig = fixture({ dialect: "openrouter-strict-v1", rounds: [events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_TOOL_DENIED");
        expect(rig.toolCalls()).toBe(0);
      }),
    );
  },
);

it.effect("OpenRouter final controls null maps through original strict Chat schema", () => {
  const assessment = {
    interpretation: "unresolved",
    claim: finding.claim,
    conditions: finding.conditions,
    expected: finding.expected,
    explanation: "Source interpretation only",
    requirementIds: [],
    sourceArtifactIds: [],
    checks: [],
  };
  const output = {
    role: "challenge",
    findingId: finding.id,
    objections: [],
    semanticAssessment: { ...assessment, controls: null },
  };
  const rig = fixture({
    dialect: "openrouter-strict-v1",
    role: "challenge",
    finding,
    rounds: [round(JSON.stringify(output))],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const result = yield* run();
      expect(result.artifact).toEqual({ ...output, semanticAssessment: assessment });
    }),
  );
});

it.effect(
  "OpenRouter nullable reported metadata stays unknown and final response resets earlier actual model",
  () => {
    const events = round();
    for (const value of events) {
      if (typeof value !== "object" || value === null) continue;
      const event = value as MutableObject;
      delete event.model;
      event.provider = null;
      for (const choice of event.choices as MutableObject[]) choice.native_finish_reason = null;
    }
    const rig = fixture({ dialect: "openrouter-strict-v1", rounds: [toolRound(), events] });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* run();
        expect(result.actualModel).toBe("unknown");
        expect(result.usage?.providerMessages).toMatchObject([
          { reportedModel: "vendor/reported-model" },
          { reportedModel: "unknown", reportedProvider: "unknown", nativeFinishReason: "unknown" },
        ]);
      }),
    );
  },
);
