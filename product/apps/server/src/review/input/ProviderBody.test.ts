import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Schema, Stream } from "effect";
import * as Definitions from "../runners/ReviewToolDefinitions.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as MessagesSchema from "../runners/MessagesSchema.ts";
import * as ChatSchema from "../runners/ChatSchema.ts";
import * as DeepSeekSchema from "../runners/DeepSeekSchema.ts";
import * as Tools from "../runners/ReviewTools.ts";
import * as Store from "../ReviewStore.ts";
import * as Rig from "../testkit/PreparationRig.ts";
import * as Input from "./ModelInput.ts";
import * as Scanner from "./ScannerProcess.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const decodeCheckRequest = Schema.decodeUnknownSync(C.CheckRequest);
const decodeConnection = Schema.decodeUnknownSync(
  Schema.Union([
    Configuration.ResponsesConnectionConfiguration,
    Configuration.MessagesConnectionConfiguration,
    Configuration.ChatConnectionConfiguration,
    Configuration.DeepSeekConnectionConfiguration,
    Configuration.OpenRouterConnectionConfiguration,
  ]),
);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(C.JsonObject));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(C.JsonObject));
const responseBody = (
  task: C.RoleTask,
  context: C.JsonObject,
  history: ReadonlyArray<C.JsonObject> = [],
): C.JsonObject => ({
  model: task.route.model,
  store: false,
  stream: true,
  include: ["reasoning.encrypted_content"],
  parallel_tool_calls: false,
  instructions: "Review only the assigned source.",
  tools: Definitions.toolDefinitions.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    strict: true,
    parameters: Definitions.inputSchema(tool.schema),
  })),
  input: [{ role: "user", content: JSON.stringify(context) }, ...history],
});
const selected = (input: Input.ModelInput["Service"], task: C.RoleTask) =>
  input.registerSelected(task, task.route.connectionId, "task4-selected-key");
const call = (
  name = "snapshot_read",
  args: C.JsonObject = { snapshot: "task", path: "app.ts" },
): C.JsonObject => ({
  type: "function_call",
  id: "item",
  call_id: "call",
  name,
  arguments: JSON.stringify(args),
  status: "completed",
});

const dialects = [
  "responses",
  "messages",
  "openai-strict",
  "deepseek-nonthinking-json-v1",
  "openrouter-strict-v1",
] as const;
type Dialect = (typeof dialects)[number];
const directConnection = (selection: Dialect) =>
  decodeConnection({
    id: `prepared-${selection}`,
    identity: `prepared-${selection}-v1`,
    label: "Synthetic wire schema regression",
    ...(selection === "responses"
      ? { kind: "openai-responses", endpoint: "https://example.invalid/v1/responses" }
      : selection === "messages"
        ? { kind: "anthropic-messages", endpoint: "https://example.invalid/v1/messages" }
        : {
            kind: "chat-completions",
            dialect: selection,
            endpoint:
              selection === "openrouter-strict-v1"
                ? "https://openrouter.ai/api/v1/chat/completions"
                : selection === "deepseek-nonthinking-json-v1"
                  ? "https://api.deepseek.com/beta/chat/completions"
                  : "https://example.invalid/v1/chat/completions",
            ...(selection === "openrouter-strict-v1"
              ? { routing: { selection: "only", providerSlug: "fixture-provider" } }
              : {}),
          }),
  });
const directBody = (
  task: C.RoleTask,
  context: C.JsonObject,
  selection: Dialect,
  options: {
    readonly security?: boolean;
    readonly scannerTriage?: boolean;
    readonly history?: ReadonlyArray<C.JsonObject>;
    readonly outputSchema?: C.JsonObject;
  } = {},
): C.JsonObject => {
  const tools = Definitions.toolDefinitionsFor(options.security ?? false);
  const schemas = tools.map((tool) => Definitions.inputSchema(tool.schema));
  const projections =
    selection === "responses"
      ? schemas
      : selection === "messages"
        ? MessagesSchema.project([
            ...schemas,
            MessagesSchema.roleSchema(task.role, options.scannerTriage),
          ]).map((entry) => entry.schema)
        : selection === "deepseek-nonthinking-json-v1"
          ? tools.map(
              (tool) =>
                DeepSeekSchema.projectTool(tool.name, Definitions.inputSchema(tool.schema))
                  .wireSchema,
            )
          : ChatSchema.project([
              ...schemas,
              ChatSchema.roleSchema(task.role, options.scannerTriage),
            ]).map((entry) => entry.schema);
  const outputSchema = options.outputSchema ?? projections.at(-1)!;
  const common = {
    model: task.route.model,
    stream: true,
    tools: tools.map((tool, index): C.JsonObject =>
      selection === "responses"
        ? {
            type: "function",
            name: tool.name,
            description: tool.description,
            strict: true,
            parameters: projections[index]!,
          }
        : selection === "messages"
          ? {
              name: tool.name,
              description: tool.description,
              strict: true,
              input_schema: projections[index]!,
            }
          : {
              type: "function",
              function: {
                name: tool.name,
                description: tool.description,
                strict: true,
                parameters: projections[index]!,
              },
            },
    ),
  };
  const initial: C.JsonObject = { role: "user", content: encodeJson(context) };
  if (selection === "responses")
    return {
      ...common,
      store: false,
      include: ["reasoning.encrypted_content"],
      parallel_tool_calls: false,
      instructions: "Review only the assigned source.",
      input: [initial, ...(options.history ?? [])],
    };
  if (selection === "messages")
    return {
      ...common,
      max_tokens: 4096,
      system: "Review only the assigned source.",
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      output_config: { format: { type: "json_schema", schema: outputSchema } },
      messages: [initial, ...(options.history ?? [])],
    };
  return {
    ...common,
    stream_options: { include_usage: true },
    tool_choice: "auto",
    ...(selection === "deepseek-nonthinking-json-v1"
      ? {
          thinking: { type: "disabled" },
          max_tokens: 4096,
          response_format: { type: "json_object" },
        }
      : {
          parallel_tool_calls: false,
          max_completion_tokens: 4096,
          response_format: {
            type: "json_schema",
            json_schema: { name: `review_${task.role}`, strict: true, schema: outputSchema },
          },
          ...(selection === "openai-strict"
            ? { n: 1, store: false }
            : {
                provider: {
                  require_parameters: true,
                  allow_fallbacks: false,
                  only: ["fixture-provider"],
                },
              }),
        }),
    messages: [
      { role: "system", content: "Review only the assigned source." },
      initial,
      ...(options.history ?? []),
    ],
  };
};
const securityHistory = (
  selection: Dialect,
  proposal: C.JsonObject,
  result: C.JsonObject,
): ReadonlyArray<C.JsonObject> => {
  if (selection === "responses")
    return [
      call("security_propose", proposal),
      { type: "function_call_output", call_id: "call", output: encodeJson(result) },
    ];
  if (selection === "messages")
    return [
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "call", name: "security_propose", input: proposal }],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "call", content: encodeJson(result) }],
      },
    ];
  return [
    {
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: "call",
          type: "function",
          function: { name: "security_propose", arguments: encodeJson(proposal) },
        },
      ],
    },
    { role: "tool", tool_call_id: "call", content: encodeJson(result) },
  ];
};

it.effect.each([
  {
    name: "encrypted reasoning",
    item: { type: "reasoning", id: "reason", summary: [], encrypted_content: "opaque" },
  },
  {
    name: "unknown reasoning",
    item: { type: "reasoning", id: "reason", summary: [], extra: "opaque" },
  },
  {
    name: "unknown summary",
    item: { type: "reasoning", id: "reason", summary: [{ type: "encrypted", text: "opaque" }] },
  },
  {
    name: "annotation",
    item: {
      type: "message",
      id: "message",
      role: "assistant",
      status: "completed",
      content: [
        {
          type: "output_text",
          text: "ordinary",
          annotations: [{ type: "url_citation", url: "opaque" }],
        },
      ],
    },
  },
  {
    name: "typed image",
    item: {
      type: "message",
      id: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "input_image", image_url: "data:image/png;base64,opaque" }],
    },
  },
  {
    name: "typed tool attachment",
    item: call("snapshot_read", {
      snapshot: "task",
      path: "app.ts",
      encoding: "base64",
      data: "opaque",
    }),
  },
])("prepared_closed_history_refuses_$name", ({ item }) => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input, store }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const context = yield* input.context(task);
      const result = yield* Effect.result(
        input.finalizeProviderBody(
          task,
          "responses",
          task.route.connectionId,
          responseBody(task, context, [item]),
          "task4-selected-key",
        ),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") expect(result.failure.code).toBe("MODEL_INPUT_UNSUPPORTED");
      expect(
        (yield* store.events(task.reviewId)).some(
          (event) => event.type === "secret-preparation.body-finalized",
        ),
      ).toBe(false);
    }),
  );
});

it.effect.each(["fixture-model", "snapshot_read", "parameters"])(
  "prepared_fixed_structure_conflict_%s",
  (key) => {
    const rig = Rig.directFixture({ fallbackKey: key });
    return rig.use(({ task, input, store }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        const result = yield* Effect.result(
          input.finalizeProviderBody(
            task,
            "responses",
            task.route.connectionId,
            responseBody(task, context),
            "task4-selected-key",
          ),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("MODEL_INPUT_STRUCTURE_CONFLICT");
        expect(
          (yield* store.events(task.reviewId)).some(
            (event) => event.type === "secret-preparation.body-finalized",
          ),
        ).toBe(false);
      }),
    );
  },
);

it.effect("prepared_result_receipt_requires_exact_successfully_published_bytes", () => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const context = yield* input.context(task);
      const source = yield* input.source(task, task.snapshotId, "app.ts");
      for (const content of [
        { ...source, rawDigest: "forged" },
        {
          artifactId: source.artifactId,
          snapshotId: source.snapshotId,
          content: { text: "arbitrary raw" },
        },
      ]) {
        const result = yield* Effect.result(
          input.finalizeProviderBody(
            task,
            "responses",
            task.route.connectionId,
            responseBody(task, context, [
              call(),
              { type: "function_call_output", call_id: "call", output: JSON.stringify(content) },
            ]),
            "task4-selected-key",
          ),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") expect(result.failure.code).toBe("PREPARATION_UNAVAILABLE");
      }
    }),
  );
});

it.effect("prepared_all_original_refs_are_checked_after_later_provider_discovery", () => {
  const needle = "pending-discovery";
  const io: Scanner.ScannerProcessIO["Service"] = {
    acquire: (invocation) =>
      Effect.sync(() => {
        const found = Buffer.from(invocation.input).toString("utf8") === `discover ${needle}`;
        return {
          writeInput: () => Effect.void,
          closeInput: () => Effect.void,
          stdout: Stream.make(
            Buffer.from(
              found
                ? JSON.stringify([{ RuleID: "fixture-rule", Match: needle, Secret: needle }])
                : "[]",
            ),
          ),
          stderr: Stream.empty,
          terminate: () => Effect.void,
          kill: () => Effect.void,
          closed: Effect.succeed({ exitCode: found ? 10 : 0 }),
        };
      }),
  };
  const rig = Rig.directFixture({ requirement: needle, scannerIO: io });
  return rig.use(({ task, input, store }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const old = yield* input.context(task);
      const message = {
        type: "message",
        id: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: `discover ${needle}`, annotations: [] }],
      };
      const stale = yield* Effect.result(
        input.finalizeProviderBody(
          task,
          "responses",
          task.route.connectionId,
          responseBody(task, old, [message]),
          "task4-selected-key",
        ),
      );
      expect(stale._tag).toBe("Failure");
      if (stale._tag === "Failure") expect(stale.failure.code).toBe("PREPARATION_UNAVAILABLE");
      expect(
        (yield* store.events(task.reviewId)).some(
          (event) => event.type === "secret-preparation.body-finalized",
        ),
      ).toBe(false);
      const fresh = yield* input.context(task);
      const finalized = yield* input.finalizeProviderBody(
        task,
        "responses",
        task.route.connectionId,
        responseBody(task, fresh),
        "task4-selected-key",
      );
      expect(finalized.serializedBody).not.toContain(needle);
    }),
  );
});

const checkResult = (task: C.RoleTask, index = 0) =>
  decodeCheckRequest({
    taskId: task.id,
    snapshotId: task.snapshotId,
    checkId: `check-${index}`,
    sourceArtifactId: "source",
    variantArtifactId: null,
    assertionRequirementIds: [],
    profile: "vitest",
    targetId: null,
  });
it.effect("prepared_no_provenance_check_result_receipt_cannot_be_rebound", () => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input, keys }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const value = checkResult(task);
      const original = yield* input.projectResult(task, "check-request", value);
      expect(original.preparation).toBeUndefined();
      keys.set(task.route.connectionId, "task4-revised-key");
      expect(
        (yield* Effect.result(
          input.registerSelected(task, task.route.connectionId, "task4-revised-key"),
        ))._tag,
      ).toBe("Failure");
      const ambiguous = yield* Effect.result(input.projectResult(task, "check-request", value));
      expect(ambiguous._tag).toBe("Failure");
      if (ambiguous._tag === "Failure")
        expect(ambiguous.failure.code).toBe("PREPARATION_UNAVAILABLE");
    }),
  );
});

it.effect("prepared_successful_receipt_metadata_has_finite_task_cap", () => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      for (let i = 0; i < 256; i++)
        yield* input.projectResult(task, "check-request", checkResult(task, i));
      const result = yield* Effect.result(
        input.projectResult(task, "check-request", checkResult(task, 256)),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") expect(result.failure.code).toBe("PREPARATION_UNAVAILABLE");
    }),
  );
});

it.effect.each(["transaction", "cancel-after-record"] as const)(
  "prepared_body_record_is_required_and_rechecks_admission: %s",
  (mode) => {
    const rig = Rig.directFixture();
    return rig.use(({ task, input, store }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        const sql = yield* SqlClient.SqlClient;
        if (mode === "transaction")
          yield* sql`CREATE TRIGGER secret_preparation_task_4_body_failure BEFORE INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'secret-preparation.body-finalized' BEGIN SELECT RAISE(ABORT, 'synthetic body record refusal'); END`;
        else
          yield* sql`CREATE TRIGGER secret_preparation_task_4_body_cancel AFTER INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'secret-preparation.body-finalized' BEGIN UPDATE review_jobs SET body = json_set(body, '$.state', 'cancelled', '$.cancellationReason', 'synthetic input stop') WHERE id = NEW.review_id; END`;
        const result = yield* Effect.result(
          input.finalizeProviderBody(
            task,
            "responses",
            task.route.connectionId,
            responseBody(task, context),
            "task4-selected-key",
          ),
        );
        expect(result._tag).toBe("Failure");
        const records = (yield* store.events(task.reviewId)).filter(
          (event) => event.type === "secret-preparation.body-finalized",
        );
        expect(records).toHaveLength(mode === "transaction" ? 0 : 1);
      }),
    );
  },
);

it.effect.each(["units", "bytes"] as const)(
  "prepared_provider_captures_share_job_caps: %s",
  (limit) => {
    const rig = Rig.directFixture();
    return rig.use(({ task, input, store, preparationStore }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        // Caps count distinct content, so each round carries new history rather than a resend.
        const bodyFor = (round: number) =>
          responseBody(task, context, [
            {
              type: "message",
              id: "bounded-history",
              role: "assistant",
              status: "completed",
              content: Array.from({ length: limit === "units" ? 80 : 70 }, (_, index) => ({
                type: "output_text",
                text:
                  limit === "units"
                    ? `ordinary provider text ${round}-${index}`
                    : `${round}-${index}:` + "x".repeat(31000) + "\n" + "y".repeat(31000),
                annotations: [],
              })),
            },
          ]);
        let successes = 0;
        let failure: C.ReviewError | undefined;
        for (let round = 0; round < 24; round++) {
          const result = yield* Effect.result(
            input.finalizeProviderBody(
              task,
              "responses",
              task.route.connectionId,
              bodyFor(round),
              "task4-selected-key",
            ),
          );
          if (result._tag === "Failure") {
            failure = result.failure;
            break;
          }
          successes++;
        }
        expect(failure?.code).toBe("PREPARATION_UNAVAILABLE");
        if (limit === "units") expect(successes).toBeGreaterThan(0);
        const observations = yield* preparationStore.list(task.reviewId);
        const originals = new Map(
          // The caps count distinct content; several origins may name the same bytes.
          observations.map((item) => [item.rawDigest, item.originalBytes]),
        );
        expect(originals.size).toBeLessThanOrEqual(256);
        expect(
          [...originals.values()].reduce((total, bytes) => total + bytes, 0),
        ).toBeLessThanOrEqual(4 * 1024 * 1024);
        expect(
          (yield* store.events(task.reviewId)).filter(
            (event) => event.type === "secret-preparation.body-finalized",
          ),
        ).toHaveLength(successes);
      }),
    );
  },
);

it.effect("artifact_read_history_requires_its_own_published_artifact_receipt", () => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const context = yield* input.context(task);
      const source = yield* input.source(task, task.snapshotId, "app.ts");
      const artifact = yield* input.projectArtifact(
        task,
        C.ArtifactId.make(String(source.artifactId)),
      );
      const body = (output: C.JsonObject) =>
        responseBody(task, context, [
          call("artifact_read", { artifactId: source.artifactId! }),
          { type: "function_call_output", call_id: "call", output: JSON.stringify(output) },
        ]);
      yield* input.finalizeProviderBody(
        task,
        "responses",
        task.route.connectionId,
        body(artifact),
        "task4-selected-key",
      );
      const forged = yield* Effect.flip(
        input.finalizeProviderBody(
          task,
          "responses",
          task.route.connectionId,
          body({ ...artifact, rawDigest: "forged" }),
          "task4-selected-key",
        ),
      );
      expect(forged.code).toBe("PREPARATION_UNAVAILABLE");
    }),
  );
});

it.effect.each(["messages", "openai-strict", "openrouter-strict-v1"] as const)(
  "prepared_%s_seals_the_current_tool_inventory_and_requires_the_role_output_schema",
  (selection) =>
    Rig.directFixture({ connection: directConnection(selection) }).use(({ task, input, store }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        const wireBody = directBody(task, context, selection);
        const sealed = yield* input.finalizeProviderBody(
          task,
          selection,
          task.route.connectionId,
          wireBody,
          "task4-selected-key",
        );
        expect(sealed.body).toEqual(wireBody);
        expect(decodeJson(sealed.serializedBody)).toEqual(wireBody);
        const records = (yield* store.events(task.reviewId)).filter(
          (event) => event.type === "secret-preparation.body-finalized",
        );
        expect(records).toHaveLength(1);
        const bodyRecord = yield* store.getArtifact(
          C.ArtifactId.make(String(records[0]!.payload.bodyArtifactId)),
        );
        expect(bodyRecord?.content.selection).toBe(selection);
        expect(bodyRecord?.content.bodyDigest).toBe(sealed.bodyDigest);
        expect(bodyRecord?.content.observationIds).not.toEqual([]);
        const artifactTool = Definitions.toolDefinitions.find(
          (tool) => tool.name === "artifact_read",
        )!;
        const artifactSchema = (
          selection === "messages"
            ? MessagesSchema.project([Definitions.inputSchema(artifactTool.schema)])
            : ChatSchema.project([Definitions.inputSchema(artifactTool.schema)])
        )[0]!.schema;
        const rejected = yield* Effect.flip(
          input.finalizeProviderBody(
            task,
            selection,
            task.route.connectionId,
            directBody(task, context, selection, { outputSchema: artifactSchema }),
            "task4-selected-key",
          ),
        );
        expect(rejected.code).toBe("MODEL_INPUT_UNSUPPORTED");
        expect(
          (yield* store.events(task.reviewId)).filter(
            (event) => event.type === "secret-preparation.body-finalized",
          ),
        ).toHaveLength(1);
      }),
    ),
);

const guidance = [
  {
    id: "authorization",
    text: "Inspect the strongest authorization control and record the limits.",
  },
];
const proposal: C.JsonObject = {
  coverageUpdates: [],
  hypotheses: [
    {
      actor: "bob",
      resource: "private note",
      violatedRule: "Only its owner reads a private note.",
      necessaryConditions: [],
      strongestPreventingControl: null,
      supportedOutcome: "unresolved",
      coverageUnitIds: [],
    },
    {
      actor: "alice",
      resource: "private note",
      violatedRule: "Only its owner reads a private note.",
      necessaryConditions: [],
      strongestPreventingControl: {
        summary: "The owner equality check is the strongest control.",
        sourceRefs: [],
      },
      supportedOutcome: "unresolved",
      coverageUnitIds: [],
    },
  ],
};
const wireProposal: C.JsonObject = {
  ...proposal,
  hypotheses: [
    {
      actor: "bob",
      resource: "private note",
      violatedRule: "Only its owner reads a private note.",
      necessaryConditions: [],
      strongestPreventingControl: { mode: "none" },
      supportedOutcome: "unresolved",
      coverageUnitIds: [],
    },
    {
      actor: "alice",
      resource: "private note",
      violatedRule: "Only its owner reads a private note.",
      necessaryConditions: [],
      strongestPreventingControl: {
        mode: "control",
        summary: "The owner equality check is the strongest control.",
        sourceRefs: [],
      },
      supportedOutcome: "unresolved",
      coverageUnitIds: [],
    },
  ],
};

it.effect.each(dialects)("prepared_adapted_%s_seals_only_backend_proposal_receipts", (selection) =>
  Rig.directFixture({
    connection: directConnection(selection),
    securityMethod: "adapted",
    securityGuidance: guidance,
  }).use(({ task, input, store }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const context = yield* input.context(task);
      const firstBody = directBody(task, context, selection, { security: true });
      const first = yield* input.finalizeProviderBody(
        task,
        selection,
        task.route.connectionId,
        firstBody,
        "task4-selected-key",
      );
      expect(first.body).toEqual(firstBody);
      let applied = 0;
      const tools = yield* Tools.ReviewTools.pipe(
        Effect.provide(
          Tools.layerWithSecurityProposal({
            apply: (accepted) =>
              Effect.sync(() => {
                expect(accepted).toEqual(proposal);
                applied++;
                return { coverageUnitIds: [C.CoverageUnitId.make("recorded-coverage-unit")] };
              }),
          }),
        ),
        Effect.provideService(Input.ModelInput, input),
        Effect.provideService(Tools.CheckDispatch, { dispatch: () => Effect.void }),
        Effect.provideService(Store.ReviewStore, store),
      );
      const result = yield* tools.invoke("security.propose", proposal, task);
      expect(result).toEqual({ coverageUnitIds: ["recorded-coverage-unit"] });
      expect(applied).toBe(1);
      const args = selection === "deepseek-nonthinking-json-v1" ? wireProposal : proposal;
      const historyBody = directBody(task, context, selection, {
        security: true,
        history: securityHistory(selection, args, result),
      });
      const replay = yield* input.finalizeProviderBody(
        task,
        selection,
        task.route.connectionId,
        historyBody,
        "task4-selected-key",
      );
      expect(replay.body).toEqual(historyBody);
      expect(decodeJson(replay.serializedBody)).toEqual(historyBody);
      expect(applied).toBe(1);
      const forged = yield* Effect.flip(
        input.finalizeProviderBody(
          task,
          selection,
          task.route.connectionId,
          directBody(task, context, selection, {
            security: true,
            history: securityHistory(selection, args, {
              coverageUnitIds: ["forged-coverage-unit"],
            }),
          }),
          "task4-selected-key",
        ),
      );
      expect(forged.code).toBe("PREPARATION_UNAVAILABLE");
      const reflected = yield* Effect.flip(
        tools.invoke(
          "security.propose",
          {
            ...proposal,
            hypotheses: [
              {
                actor: "task4-selected-key",
                resource: "private note",
                violatedRule: "Only its owner reads a private note.",
                necessaryConditions: [],
                strongestPreventingControl: null,
                supportedOutcome: "unresolved",
                coverageUnitIds: [],
              },
            ],
          },
          task,
        ),
      );
      expect(reflected.code).toBe("PRIVATE_VALUE_REFLECTION");
      expect(applied).toBe(1);
      expect(
        (yield* store.events(task.reviewId)).filter(
          (event) => event.type === "secret-preparation.body-finalized",
        ),
      ).toHaveLength(2);
    }),
  ),
);

it.effect.each(dialects)(
  "prepared_%s_cannot_gain_security_authority_from_its_wire_inventory",
  (selection) =>
    Effect.gen(function* () {
      for (const securityMethod of ["current", "adapted"] as const) {
        yield* Rig.directFixture({ connection: directConnection(selection), securityMethod }).use(
          ({ task, input, store }) =>
            Effect.gen(function* () {
              yield* selected(input, task);
              const context = yield* input.context(task);
              const extraTool = yield* Effect.flip(
                input.finalizeProviderBody(
                  task,
                  selection,
                  task.route.connectionId,
                  directBody(task, context, selection, { security: true }),
                  "task4-selected-key",
                ),
              );
              expect(extraTool.code).toBe("MODEL_INPUT_UNSUPPORTED");
              const hiddenCall = yield* Effect.flip(
                input.finalizeProviderBody(
                  task,
                  selection,
                  task.route.connectionId,
                  directBody(task, context, selection, {
                    history: securityHistory(
                      selection,
                      selection === "deepseek-nonthinking-json-v1" ? wireProposal : proposal,
                      { coverageUnitIds: [] },
                    ),
                  }),
                  "task4-selected-key",
                ),
              );
              expect(hiddenCall.code).toBe("MODEL_INPUT_UNSUPPORTED");
              let applied = false;
              const tools = yield* Tools.ReviewTools.pipe(
                Effect.provide(
                  Tools.layerWithSecurityProposal({
                    apply: () =>
                      Effect.sync(() => {
                        applied = true;
                        return { coverageUnitIds: [] };
                      }),
                  }),
                ),
                Effect.provideService(Input.ModelInput, input),
                Effect.provideService(Tools.CheckDispatch, { dispatch: () => Effect.void }),
                Effect.provideService(Store.ReviewStore, store),
              );
              expect(
                (yield* Effect.flip(tools.invoke("security.propose", proposal, task))).code,
              ).toBe("TOOL_DENIED");
              expect(applied).toBe(false);
              expect(
                (yield* store.events(task.reviewId)).some(
                  (event) => event.type === "secret-preparation.body-finalized",
                ),
              ).toBe(false);
            }),
        );
      }
    }),
);

it.effect("prepared_security_guidance_cannot_authorize_a_current_profile", () =>
  Rig.directFixture({ securityMethod: "current", securityGuidance: guidance }).use(
    ({ task, input }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        expect(
          (yield* Effect.flip(
            input.finalizeProviderBody(
              task,
              "responses",
              task.route.connectionId,
              directBody(task, context, "responses", { security: true }),
              "task4-selected-key",
            ),
          )).code,
        ).toBe("TOOL_DENIED");
      }),
  ),
);

it.effect("prepared_security_proposal_acknowledgement_cannot_bypass_the_known_value_guard", () =>
  Rig.directFixture({ securityMethod: "adapted", securityGuidance: guidance }).use(
    ({ task, input, store }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const tools = yield* Tools.ReviewTools.pipe(
          Effect.provide(
            Tools.layerWithSecurityProposal({
              apply: () =>
                Effect.succeed({ coverageUnitIds: [C.CoverageUnitId.make("task4-selected-key")] }),
            }),
          ),
          Effect.provideService(Input.ModelInput, input),
          Effect.provideService(Tools.CheckDispatch, { dispatch: () => Effect.void }),
          Effect.provideService(Store.ReviewStore, store),
        );
        expect((yield* Effect.flip(tools.invoke("security.propose", proposal, task))).code).toBe(
          "PRIVATE_VALUE_REFLECTION",
        );
        const context = yield* input.context(task);
        const forged = yield* Effect.flip(
          input.finalizeProviderBody(
            task,
            "responses",
            task.route.connectionId,
            directBody(task, context, "responses", {
              security: true,
              history: securityHistory("responses", proposal, {
                coverageUnitIds: ["task4-selected-key"],
              }),
            }),
            "task4-selected-key",
          ),
        );
        expect(forged.code).toBe("PREPARATION_UNAVAILABLE");
      }),
  ),
);

it.effect.each(["messages", "openai-strict", "openrouter-strict-v1"] as const)(
  "prepared_%s_triage_schema_follows_registered_focus_not_the_body",
  (selection) =>
    Rig.directFixture({
      connection: directConnection(selection),
      scannerTriage: true,
      securityMethod: "adapted",
      securityGuidance: guidance,
    }).use(({ task, input }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        const wireBody = directBody(task, context, selection, {
          security: true,
          scannerTriage: true,
        });
        const sealed = yield* input.finalizeProviderBody(
          task,
          selection,
          task.route.connectionId,
          wireBody,
          "task4-selected-key",
        );
        expect(sealed.body).toEqual(wireBody);
        const incorrect = yield* Effect.flip(
          input.finalizeProviderBody(
            task,
            selection,
            task.route.connectionId,
            directBody(task, context, selection, { security: true, scannerTriage: false }),
            "task4-selected-key",
          ),
        );
        expect(incorrect.code).toBe("MODEL_INPUT_UNSUPPORTED");
      }),
    ),
);
