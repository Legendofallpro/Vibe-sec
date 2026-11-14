import { expect, it, vi } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Fiber, Schema, Stream } from "effect";
import * as Tools from "./ReviewTools.ts";
import * as Runner from "./ReviewRunner.ts";
import {
  artifact,
  chunk as strictChunk,
  bytes,
  encode,
  fixture,
} from "../testkit/ChatRunnerRig.ts";

const chunk = (
  delta: C.JsonObject = {},
  finish: string | null = null,
  id = "deepseek_one",
  model = "reported-model",
) => strictChunk(delta, finish, id, model);
const terminal = (finish = "stop", id = "deepseek_one") =>
  chunk({ role: null, content: null, reasoning_content: null }, finish, id);
const round = (text = JSON.stringify(artifact), id = "deepseek_one"): unknown[] => [
  chunk({ role: "assistant", content: text }, null, id),
  terminal("stop", id),
  "[DONE]",
];
const toolRound = (): unknown[] => [
  chunk(
    {
      role: "assistant",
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
    "deepseek_tool",
  ),
  terminal("tool_calls", "deepseek_tool"),
  "[DONE]",
];
it.effect(
  "DeepSeek saved resolver completes the original source tool and role artifact over two reserved requests",
  () => {
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      rounds: [toolRound(), round()],
    });
    return rig.use(({ run, store, task }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Success");
        if (result._tag !== "Success") return;
        expect(result.success).toMatchObject({
          artifact,
          actualConnectionId: "chat",
          actualModel: "reported-model",
          usage: { controllableRequests: 2 },
        });
        expect(rig.toolCalls()).toBe(1);
        expect(
          (yield* store.events(task.reviewId)).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toHaveLength(2);
        expect(rig.requests[0]!.endpoint).toBe("https://api.deepseek.com/beta/chat/completions");
      }),
    );
  },
);

it.effect("DeepSeek sends only declared JSON fields and preserves split wire tool history", () => {
  const events = toolRound();
  events[0] = chunk(
    {
      role: "assistant",
      reasoning_content: "",
      content: "Source 🦊 ",
      tool_calls: [
        {
          index: 0,
          id: "call_one",
          type: "function",
          function: { name: "snapshot_read", arguments: '{"snapshot":"ta' },
        },
      ],
    },
    null,
    "deepseek_tool",
  );
  events.splice(
    1,
    0,
    chunk(
      {
        reasoning_content: null,
        content: "is inert",
        tool_calls: [{ index: 0, function: { arguments: 'sk","path":"app.ts"}' } }],
      },
      null,
      "deepseek_tool",
    ),
  );
  const rig = fixture({ dialect: "deepseek-nonthinking-json-v1", rounds: [events, round()] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* run()).status).toBe("completed");
      expect(Object.keys(rig.requests[0]!.body).sort()).toEqual(
        [
          "max_tokens",
          "messages",
          "model",
          "response_format",
          "stream",
          "stream_options",
          "thinking",
          "tool_choice",
          "tools",
        ].sort(),
      );
      expect(rig.requests[0]!.body).toMatchObject({
        model: "owner-model",
        thinking: { type: "disabled" },
        max_tokens: 4096,
        stream: true,
        stream_options: { include_usage: true },
        tool_choice: "auto",
        response_format: { type: "json_object" },
      });
      const tools = rig.requests[0]!.body.tools as C.JsonObject[];
      expect(tools).toHaveLength(5);
      for (const tool of tools)
        expect(tool.function).toMatchObject({
          strict: true,
          parameters: { type: "object", additionalProperties: false },
        });
      const messages = rig.requests[1]!.body.messages as C.JsonObject[];
      expect(messages[0]!.content).toContain("Output JSON matching this assigned-role schema");
      expect(messages[0]!.content).toContain("untrusted data");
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
      expect(JSON.stringify(messages)).not.toContain("reasoning_content");
    }),
  );
});

const decodeArtifact = Schema.decodeUnknownSync(C.RoleArtifact, { onExcessProperty: "error" });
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
  "DeepSeek keeps original $role output and original retired connection resolution",
  (output) => {
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      role: output.role,
      ...(output.role === "investigation" || output.role === "challenge" ? { finding } : {}),
      rounds: [toolRound(), round(JSON.stringify(output))],
    });
    return rig.use(({ run, config, resolver, task }) =>
      Effect.gen(function* () {
        yield* config.retireConnection(task.route.connectionId);
        expect(yield* resolver.resolveConnection(task.route.connectionId)).toMatchObject({
          id: "chat",
          identity: "chat-revision-one",
          dialect: "deepseek-nonthinking-json-v1",
          endpoint: "https://api.deepseek.com/beta/chat/completions",
        });
        expect((yield* run()).artifact).toEqual(output);
        const system = String((rig.requests[0]!.body.messages as C.JsonObject[])[0]!.content);
        expect(system).toContain(`"enum":["${output.role}"]`);
        const example = JSON.parse(system.split("registered evidence): ")[1]!.slice(0, -1));
        expect(() => decodeArtifact(example)).not.toThrow();
      }),
    );
  },
);

const invalidStreams: ReadonlyArray<{ name: string; events: unknown[] }> = [
  {
    name: "nonempty reasoning",
    events: [chunk({ reasoning_content: "private thought" }), terminal(), "[DONE]"],
  },
  {
    name: "whitespace reasoning",
    events: [chunk({ reasoning_content: " " }), terminal(), "[DONE]"],
  },
  {
    name: "null role before terminal",
    events: [chunk({ role: null, content: JSON.stringify(artifact) }), terminal(), "[DONE]"],
  },
  {
    name: "semantic content on terminal",
    events: [chunk({ content: JSON.stringify(artifact) }, "stop"), "[DONE]"],
  },
  {
    name: "zero-choice usage",
    events: [
      chunk({ content: JSON.stringify(artifact) }),
      { ...terminal(), choices: [], usage: { total_tokens: 1 } },
      "[DONE]",
    ],
  },
  {
    name: "duplicate terminal",
    events: [chunk({ content: JSON.stringify(artifact) }), terminal(), terminal(), "[DONE]"],
  },
  {
    name: "late semantic delta",
    events: [
      chunk({ content: JSON.stringify(artifact) }),
      terminal(),
      chunk({ content: " " }),
      "[DONE]",
    ],
  },
  {
    name: "extra choices",
    events: [
      {
        ...chunk({ content: JSON.stringify(artifact) }),
        choices: [
          { index: 0, delta: {}, finish_reason: null },
          { index: 1, delta: {}, finish_reason: null },
        ],
      },
      terminal(),
      "[DONE]",
    ],
  },
  {
    name: "index1",
    events: [
      { ...chunk(), choices: [{ index: 1, delta: {}, finish_reason: null }] },
      terminal(),
      "[DONE]",
    ],
  },
  {
    name: "changed id",
    events: [chunk({ content: JSON.stringify(artifact) }), terminal("stop", "different"), "[DONE]"],
  },
  {
    name: "changed model",
    events: [
      chunk({ content: JSON.stringify(artifact) }),
      { ...terminal("stop", "deepseek_one"), model: "different" },
      "[DONE]",
    ],
  },
  { name: "unknown delta", events: [chunk({ future: true }), terminal(), "[DONE]"] },
  { name: "post DONE", events: [...round(), chunk()] },
  {
    name: "early usage",
    events: [
      { ...chunk({ content: JSON.stringify(artifact) }), usage: { total_tokens: 1 } },
      terminal(),
      "[DONE]",
    ],
  },
  {
    name: "two proposed tools",
    events: [
      chunk({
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
            function: { name: "snapshot_search", arguments: "{}" },
          },
        ],
      }),
      terminal("tool_calls"),
      "[DONE]",
    ],
  },
];
it.effect.each(invalidStreams)("DeepSeek rejects $name without any tool effect", ({ events }) => {
  const rig = fixture({ dialect: "deepseek-nonthinking-json-v1", rounds: [events] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const result = yield* Effect.result(run());
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure")
        expect(result.failure.code).toBe("DISPATCHED_PROTOCOL_INVALID");
      expect(rig.toolCalls()).toBe(0);
      expect(rig.requests).toHaveLength(1);
    }),
  );
});
it.effect.each([undefined, null, ""])(
  "DeepSeek accepts only empty nonthinking reasoning %j",
  (reasoning) => {
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      rounds: [
        [
          chunk(
            {
              content: JSON.stringify(artifact),
              ...(reasoning === undefined ? {} : { reasoning_content: reasoning }),
            },
            null,
            "deepseek_one",
          ),
          terminal(),
          "[DONE]",
        ],
      ],
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* run()).status).toBe("completed");
      }),
    );
  },
);
it.effect.each(["length", "content_filter", "insufficient_system_resource", "aborted"])(
  "DeepSeek %s finish cannot complete",
  (finish) => {
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      rounds: [
        [
          chunk({ content: JSON.stringify(artifact) }, null, "deepseek_one"),
          terminal(finish),
          "[DONE]",
        ],
      ],
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_RESPONSE_NOT_COMPLETED");
        expect(rig.requests).toHaveLength(1);
      }),
    );
  },
);
it.effect.each([
  "",
  " ",
  "null",
  "{}",
  '{"role":',
  JSON.stringify({ ...artifact, invented: true }),
])("DeepSeek invalid final JSON %j never becomes a clean review", (content) => {
  const rig = fixture({ dialect: "deepseek-nonthinking-json-v1", rounds: [round(content)] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.result(run()))._tag).toBe("Failure");
      expect(rig.requests).toHaveLength(1);
    }),
  );
});
it.effect.each([null, ""])("DeepSeek refusal marker %j cannot grant completion", (refusal) => {
  const events = round();
  events[0] = chunk(
    { content: JSON.stringify(artifact), refusal: refusal ?? "refused" },
    null,
    "deepseek_one",
  );
  const rig = fixture({ dialect: "deepseek-nonthinking-json-v1", rounds: [events] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_RESPONSE_REFUSED");
    }),
  );
});

it.effect(
  "DeepSeek preflights future unsupported schemas before credentials, reservation or POST",
  () => {
    const original = Tools.inputSchema;
    const replacement = vi
      .spyOn(Tools, "inputSchema")
      .mockImplementation((schema) =>
        schema === Tools.ReadProposal
          ? { ...original(schema), patternProperties: {} }
          : original(schema),
      );
    const rig = fixture({ dialect: "deepseek-nonthinking-json-v1" });
    return rig.use(({ run, store, task }) =>
      Effect.gen(function* () {
        try {
          expect((yield* Effect.flip(run())).code).toBe("SCHEMA_UNSUPPORTED");
          expect(rig.credentialCalls()).toBe(0);
          expect(rig.credentialAcquisitions()).toBe(0);
          expect(rig.requests).toHaveLength(0);
          expect(
            (yield* store.events(task.reviewId)).filter(
              (event) => event.type === "model.request-reserved",
            ),
          ).toHaveLength(0);
        } finally {
          replacement.mockRestore();
        }
      }),
    );
  },
);
it.effect(
  "DeepSeek tagged tool mapping decodes original arguments and keeps wire replay intact",
  () => {
    const wire = {
      snapshot: "task",
      source: { path: "check.test.ts", text: "test('x', () => {});" },
      variant: { mode: "none" },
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
              function: { name: "check_request", arguments: JSON.stringify(wire) },
            },
          ],
        },
        null,
        "deepseek_tool",
      ),
      terminal("tool_calls", "deepseek_tool"),
      "[DONE]",
    ];
    const args: C.JsonObject[] = [];
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      rounds: [events, round()],
      tool: (_name, input) =>
        Effect.sync(() => {
          args.push(input);
          return { accepted: true };
        }),
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* run()).status).toBe("completed");
        expect(args).toEqual([{ ...wire, variant: null }]);
        const history = rig.requests[1]!.body.messages as C.JsonObject[];
        expect(history[2]).toMatchObject({
          tool_calls: [{ function: { arguments: JSON.stringify(wire) } }],
        });
      }),
    );
  },
);
it.effect.each([null, {}, { mode: "none", source: { artifactId: "x" } }, { mode: "source" }])(
  "DeepSeek invalid variant %j has zero tool effects",
  (variant) => {
    const events = [
      chunk({
        tool_calls: [
          {
            index: 0,
            id: "check_one",
            type: "function",
            function: {
              name: "check_request",
              arguments: JSON.stringify({
                snapshot: "task",
                source: { path: "x", text: "x" },
                variant,
                assertionRequirementIds: [],
                profile: "vitest",
              }),
            },
          },
        ],
      }),
      terminal("tool_calls"),
      "[DONE]",
    ];
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      rounds: [events],
      tool: () => Effect.succeed({}),
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_PROTOCOL_INVALID");
        expect(rig.toolCalls()).toBe(0);
      }),
    );
  },
);
it.effect("DeepSeek preserves original challenge controls-null rejection", () => {
  const assessment = {
    interpretation: "unresolved",
    claim: finding.claim,
    conditions: finding.conditions,
    expected: finding.expected,
    requirementIds: [],
    sourceArtifactIds: [],
    checks: [],
    controls: null,
    explanation: "Incomplete evidence.",
  };
  const rig = fixture({
    dialect: "deepseek-nonthinking-json-v1",
    role: "challenge",
    finding,
    rounds: [
      round(
        JSON.stringify({
          role: "challenge",
          findingId: finding.id,
          objections: [],
          semanticAssessment: assessment,
        }),
      ),
    ],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.result(run()))._tag).toBe("Failure");
    }),
  );
});
it.effect("DeepSeek retains only approved terminal token and cache counters", () => {
  const events = round();
  events[1] = {
    ...terminal(),
    usage: {
      prompt_tokens: 9,
      completion_tokens: 3,
      total_tokens: 12,
      prompt_cache_hit_tokens: 4,
      prompt_cache_miss_tokens: 5,
      private: "synthetic-chat-key",
      prompt_tokens_details: { cached_tokens: 4, private: "secret" },
      completion_tokens_details: { reasoning_tokens: 2 },
      malformed: -1,
    },
    system_fingerprint: "/private/ignored",
    service_tier: "ignored",
  };
  const rig = fixture({ dialect: "deepseek-nonthinking-json-v1", rounds: [events] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      const result = yield* run();
      expect(result.usage?.providerMessages).toEqual([
        {
          completionId: "deepseek_one",
          usage: {
            prompt_tokens: 9,
            completion_tokens: 3,
            total_tokens: 12,
            prompt_cache_hit_tokens: 4,
            prompt_cache_miss_tokens: 5,
            prompt_tokens_details: { cached_tokens: 4 },
          },
        },
      ]);
      expect(JSON.stringify(result)).not.toMatch(
        /synthetic-chat-key|secret|private|ignored|reasoning_tokens/,
      );
    }),
  );
});
it.effect("DeepSeek absent reported model and usage stay unknown", () => {
  const events = round().map((entry) => {
    if (typeof entry !== "object" || entry === null) return entry;
    const { model: _model, ...rest } = entry as C.JsonObject;
    return rest;
  });
  const rig = fixture({ dialect: "deepseek-nonthinking-json-v1", rounds: [events] });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect(yield* run()).toMatchObject({
        actualModel: "unknown",
        usage: { providerMessages: [{ completionId: "deepseek_one", usage: {} }] },
      });
    }),
  );
});
it.effect.each(["synthetic-chat-key", "https://api.deepseek.com/beta/chat/completions"])(
  "DeepSeek reflected private value %s fails before invocation",
  (value) => {
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      rounds: [
        [
          chunk({
            tool_calls: [
              {
                index: 0,
                id: "one",
                type: "function",
                function: {
                  name: "snapshot_search",
                  arguments: JSON.stringify({ snapshot: "task", query: value }).replaceAll(
                    "s",
                    "\\u0073",
                  ),
                },
              },
            ],
          }),
          terminal("tool_calls"),
          "[DONE]",
        ],
      ],
    });
    return rig.use(({ run }) =>
      Effect.gen(function* () {
        const result = yield* Effect.result(run());
        expect(result._tag).toBe("Failure");
        expect(JSON.stringify(result)).not.toContain(value);
        expect(rig.toolCalls()).toBe(0);
      }),
    );
  },
);
it.effect.each(["missing DONE", "invalid UTF8", "truncated frame", "transport failure"])(
  "DeepSeek %s never invokes a terminal tool",
  (name) => {
    let stream: Stream.Stream<Uint8Array, C.ReviewError>;
    if (name === "invalid UTF8")
      stream = Stream.fromIterable([encode(toolRound()), new Uint8Array([0xff])]);
    else if (name === "truncated frame")
      stream = Stream.fromIterable([encode(toolRound()), Buffer.from("data: {")]);
    else if (name === "transport failure")
      stream = bytes(toolRound()).pipe(
        Stream.concat(Stream.fail(Runner.error("RAW", "private detail"))),
      );
    else stream = bytes(toolRound().slice(0, -1));
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      stream: () => Effect.succeed(stream),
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
it.effect("DeepSeek waits for complete transport before a registered tool effect", () =>
  Effect.gen(function* () {
    const held = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      stream: (turn) =>
        Effect.succeed(
          turn === 1
            ? bytes(toolRound()).pipe(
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
it.effect("DeepSeek durable totals include prior fallback requests and deny followup POST", () => {
  const rig = fixture({ dialect: "deepseek-nonthinking-json-v1", rounds: [toolRound()] });
  return rig.use(({ run, store, task }) =>
    Effect.gen(function* () {
      for (let i = 0; i < 5; i++)
        yield* store.reserveRequest(task, i % 2 ? "responses-request" : "messages-request");
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_REQUEST_LIMIT");
      expect(rig.requests).toHaveLength(1);
      expect(rig.toolCalls()).toBe(1);
      expect(
        (yield* store.events(task.reviewId)).filter(
          (event) => event.type === "model.request-reserved",
        ),
      ).toHaveLength(6);
    }),
  );
});
it.effect("DeepSeek denied reserve, pre-abort and abort after reserve prevent POST", () =>
  Effect.gen(function* () {
    const denied = fixture({ dialect: "deepseek-nonthinking-json-v1" });
    yield* denied.use(({ run, store, task }) =>
      Effect.gen(function* () {
        for (let i = 0; i < 6; i++) yield* store.reserveRequest(task, "native-dispatch");
        expect((yield* Effect.flip(run())).code).toBe("REQUEST_LIMIT");
        expect(denied.requests).toHaveLength(0);
      }),
    );
    const before = fixture({ dialect: "deepseek-nonthinking-json-v1", abort: true });
    yield* before.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("CANCELLED");
        expect(before.requests).toHaveLength(0);
      }),
    );
    const after = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      afterReserve: (controller) => controller.abort(),
    });
    yield* after.use(({ run, store, task }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("CANCELLED");
        expect(after.requests).toHaveLength(0);
        expect(
          (yield* store.events(task.reviewId)).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toHaveLength(1);
      }),
    );
  }),
);
it.effect.each(["stream", "tool"])(
  "DeepSeek cancellation during %s awaits disposal and prevents followup",
  (phase) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const disposed = yield* Deferred.make<void>();
      const held = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.ensuring(Deferred.succeed(disposed, undefined)),
      );
      const rig = fixture({
        dialect: "deepseek-nonthinking-json-v1",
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
          const result = yield* Fiber.join(running);
          yield* Deferred.await(disposed);
          expect(result.status).toBe("cancelled");
          expect(result.remoteStop).toBe("unknown");
          expect(rig.signal()?.aborted).toBe(true);
          expect(rig.requests).toHaveLength(1);
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect("DeepSeek deadline interrupts an owned stream and awaits its finalizer", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    const held = Deferred.succeed(entered, undefined).pipe(
      Effect.andThen(Effect.never),
      Effect.ensuring(Deferred.succeed(cleaned, undefined)),
    );
    const rig = fixture({
      dialect: "deepseek-nonthinking-json-v1",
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
it.effect.each([
  { role: "reporting", narrative: "Unknown finding.", findingIds: ["unknown"], observationIds: [] },
  {
    role: "reporting",
    narrative: "Unknown observation.",
    findingIds: [],
    observationIds: ["unknown"],
  },
  { role: "discovery", candidates: [], reviewedPaths: ["unknown.ts"], unreviewedPaths: [] },
])("DeepSeek original evidence validator rejects unregistered $role references", (output) => {
  const rig = fixture({
    dialect: "deepseek-nonthinking-json-v1",
    role: output.role as C.ReviewRole,
    rounds: [round(JSON.stringify(output))],
  });
  return rig.use(({ run }) =>
    Effect.gen(function* () {
      expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_INVALID_OUTPUT");
    }),
  );
});
it.effect("DeepSeek task output, tool output and history caps prevent additional effects", () =>
  Effect.gen(function* () {
    const output = fixture({
      dialect: "deepseek-nonthinking-json-v1",
      stream: () => Effect.succeed(Stream.succeed(new Uint8Array(1024 * 1024 + 1))),
    });
    yield* output.use(({ run }) =>
      Effect.gen(function* () {
        expect((yield* Effect.flip(run())).code).toBe("DISPATCHED_OUTPUT_LIMIT");
        expect(output.toolCalls()).toBe(0);
      }),
    );
    const tool = fixture({
      dialect: "deepseek-nonthinking-json-v1",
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
      dialect: "deepseek-nonthinking-json-v1",
      stream: (turn) =>
        Effect.succeed(
          bytes([
            chunk(
              {
                tool_calls: [
                  {
                    index: 0,
                    id: `call_${turn}`,
                    type: "function",
                    function: {
                      name: "snapshot_read",
                      arguments: '{"snapshot":"task","path":"app.ts"}',
                    },
                  },
                ],
              },
              null,
              `turn_${turn}`,
            ),
            terminal("tool_calls", `turn_${turn}`),
            "[DONE]",
          ]),
        ),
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
