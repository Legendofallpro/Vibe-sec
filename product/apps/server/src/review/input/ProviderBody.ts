import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Definitions from "../runners/ReviewToolDefinitions.ts";
import * as ChatSchema from "../runners/ChatSchema.ts";
import * as DeepSeekSchema from "../runners/DeepSeekSchema.ts";
import * as MessagesSchema from "../runners/MessagesSchema.ts";

export type Producer =
  | "context"
  | "read"
  | "search"
  | "candidate"
  | "check-request"
  | "artifact"
  | "security-proposal";
export type UnitKind = "text" | "structure";
const object = (value: unknown): value is C.JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const unsupported = () =>
  new C.ReviewError({
    code: "MODEL_INPUT_UNSUPPORTED",
    message: "The provider history contains unsupported material.",
    field: null,
    retry: "none",
  });
export const conflict = () =>
  new C.ReviewError({
    code: "MODEL_INPUT_STRUCTURE_CONFLICT",
    message: "The prepared request cannot preserve its required structure.",
    field: null,
    retry: "none",
  });
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(unsupported),
  );
const parse = (value: string) =>
  Effect.try({ try: () => JSON.parse(value) as unknown, catch: unsupported });
const json = Schema.decodeUnknownSync(C.JsonObject);
const string = Schema.String;
const empty = Schema.Array(C.JsonObject).check(Schema.isMaxLength(0));
const initial = Schema.Struct({ role: Schema.Literal("user"), content: string });
const functionCall = Schema.Struct({
  type: Schema.Literal("function_call"),
  id: string,
  call_id: string,
  name: string,
  arguments: string,
  status: Schema.optionalKey(Schema.Literal("completed")),
});
const responseMessage = Schema.Struct({
  type: Schema.Literal("message"),
  id: string,
  role: Schema.Literal("assistant"),
  status: Schema.Literal("completed"),
  content: Schema.Array(
    Schema.Struct({
      type: Schema.Literal("output_text"),
      text: string,
      annotations: Schema.optionalKey(empty),
    }),
  ),
});
const reasoning = Schema.Struct({
  type: Schema.Literal("reasoning"),
  id: string,
  summary: Schema.Array(Schema.Struct({ type: Schema.Literal("summary_text"), text: string })),
  status: Schema.optionalKey(Schema.Literal("completed")),
});
const output = Schema.Struct({
  type: Schema.Literal("function_call_output"),
  call_id: string,
  output: string,
});
const toolUse = Schema.Struct({
  type: Schema.Literal("tool_use"),
  id: string,
  name: string,
  input: C.JsonObject,
});
const assistant = Schema.Struct({
  role: Schema.Literal("assistant"),
  content: Schema.Array(
    Schema.Union([Schema.Struct({ type: Schema.Literal("text"), text: string }), toolUse]),
  ),
});
const toolResult = Schema.Struct({
  role: Schema.Literal("user"),
  content: Schema.Array(
    Schema.Struct({ type: Schema.Literal("tool_result"), tool_use_id: string, content: string }),
  ),
});
const chatCall = Schema.Struct({
  id: string,
  type: Schema.Literal("function"),
  function: Schema.Struct({ name: string, arguments: string }),
});
const chatAssistant = Schema.Struct({
  role: Schema.Literal("assistant"),
  content: Schema.NullOr(string),
  tool_calls: Schema.optionalKey(Schema.Array(chatCall)),
});
const chatResult = Schema.Struct({
  role: Schema.Literal("tool"),
  tool_call_id: string,
  content: string,
});

// Only receipt-backed closed producers reach this classifier. Everything else is structural.
// Paths, IDs, digests, statuses, selectors and all object keys must remain exact.
const prose = (path: ReadonlyArray<string | number>): boolean => {
  const p = path.map((part) => (typeof part === "number" ? "[]" : part)).join(".");
  return (
    /^(?:requirements\.\[\]\.(?:source|revision|text)|candidates\.\[\]\.(?:claim|conditions|expected))$/.test(
      p,
    ) ||
    /^(?:claim|conditions|expected)$/.test(p) ||
    /^(?:content\.)?(?:text|query)$/.test(p) ||
    /^(?:content\.)?matches\.\[\]\.text$/.test(p) ||
    /^content\.(?:narrative|assumptions\.\[\]|conflicts\.\[\]|impactAssessment\.impact|semanticAssessment\.(?:claim|conditions|expected|explanation)|semanticAssessment\.(?:checks\.\[\]|controls\.(?:positive|negative))\.(?:name|assertion|inputs|setup|expected)|objections\.\[\]\.claim)$/.test(
      p,
    ) ||
    /^content\.(?:claim|conditions|expected)$/.test(p) ||
    /^content\.(?:preparation|check)\.(?:stdout|stderr|result)\.text$/.test(p) ||
    /^content\.tests\.(?:(?:setupErrors|runtimeErrors)\.\[\]|tests\.\[\]\.(?:name|failureMessages\.\[\]))$/.test(
      p,
    ) ||
    /^content\.(?:preparation|check)\.integrity\.(?:limit|setupError)$/.test(p) ||
    /^content\.limits\.\[\]$/.test(p)
  );
};

/** Stateless closed protocol projection; the caller owns capture, receipts and current refs. */
export const project = (
  task: C.RoleTask,
  selection: C.DirectPreparationSelection,
  supplied: C.JsonObject,
  ports: {
    /** Backend-admitted task policy, never inferred from the supplied wire inventory or schema. */
    readonly security: boolean;
    readonly scannerTriage: boolean;
    readonly unit: (text: string, kind: UnitKind) => Effect.Effect<string, C.ReviewError>;
    readonly receipt: (
      producer: Producer,
      value: C.JsonObject,
    ) => Effect.Effect<void, C.ReviewError>;
  },
): Effect.Effect<C.JsonObject, C.ReviewError> =>
  Effect.gen(function* () {
    const toolDefinitions = Definitions.toolDefinitionsFor(ports.security);
    const structure = (value: string) => ports.unit(value, "structure");
    const text = (value: string) => ports.unit(value, "text");
    const receipt = (
      producer: Producer,
      value: unknown,
    ): Effect.Effect<C.JsonObject, C.ReviewError> =>
      Effect.gen(function* () {
        if (!object(value)) return yield* unsupported();
        yield* ports.receipt(producer, value);
        const walk = (
          value: C.JsonObject[string],
          path: ReadonlyArray<string | number>,
        ): Effect.Effect<C.JsonObject[string], C.ReviewError> =>
          Effect.gen(function* () {
            if (typeof value === "string")
              return yield* ports.unit(value, prose(path) ? "text" : "structure");
            if (Array.isArray(value))
              return yield* Effect.forEach(value, (child, i) => walk(child, [...path, i]));
            if (object(value)) {
              const result: Record<string, C.JsonObject[string]> = {};
              for (const [key, child] of Object.entries(value)) {
                // Closed producer keys never become new dynamic field names.
                if (key === "taskContext") result[key] = yield* walk(child, []);
                else if (key === "artifacts" && Array.isArray(child))
                  result[key] = yield* Effect.forEach(child, (item) => walk(item, []));
                else result[key] = yield* walk(child, [...path, key]);
              }
              return result;
            }
            return value;
          });
        return json(yield* walk(value, []));
      });
    const named = (name: string) => {
      const definition = toolDefinitions.find((tool) => tool.name === name);
      return definition ? Effect.succeed(definition) : Effect.fail(unsupported());
    };
    const args = (name: string, value: unknown) =>
      Effect.gen(function* () {
        const definition = yield* named(name);
        const original =
          selection === "deepseek-nonthinking-json-v1"
            ? yield* Effect.try({
                try: () => DeepSeekSchema.mapToolArguments(definition.name, value),
                catch: unsupported,
              })
            : value;
        const decoded = json(yield* decode(definition.schema, original));
        const walk = (
          value: C.JsonObject[string],
          path: ReadonlyArray<string | number>,
        ): Effect.Effect<C.JsonObject[string], C.ReviewError> =>
          Effect.gen(function* () {
            if (typeof value === "string") {
              const p = path.join(".");
              const prose =
                (name === "snapshot_search" && p === "query") ||
                (name === "finding_submit" && ["claim", "conditions", "expected"].includes(p)) ||
                (name === "check_request" && ["source.text", "variant.text"].includes(p));
              return yield* ports.unit(value, prose ? "text" : "structure");
            }
            if (Array.isArray(value))
              return yield* Effect.forEach(value, (child, i) => walk(child, [...path, i]));
            if (object(value)) {
              const result: Record<string, C.JsonObject[string]> = {};
              for (const [key, child] of Object.entries(value))
                result[key] = yield* walk(child, [...path, key]);
              return result;
            }
            return value;
          });
        const projected = json(yield* walk(decoded, []));
        if (selection === "deepseek-nonthinking-json-v1" && name === "check_request") {
          const mode = projected.variant === null ? "none" : "source";
          yield* structure(mode);
          return json({
            ...projected,
            variant: projected.variant === null ? { mode } : { mode, source: projected.variant },
          });
        }
        if (selection === "deepseek-nonthinking-json-v1" && name === "security_propose") {
          const proposal = yield* decode(C.SecurityProposal, projected);
          return json({
            ...proposal,
            hypotheses: yield* Effect.forEach(proposal.hypotheses, (hypothesis) =>
              Effect.gen(function* () {
                const control = hypothesis.strongestPreventingControl;
                const mode = control === null ? "none" : "control";
                yield* structure(mode);
                return {
                  ...hypothesis,
                  strongestPreventingControl: control === null ? { mode } : { mode, ...control },
                };
              }),
            ),
          });
        }
        return projected;
      });
    const calls = new Map<string, string>();
    const remember = (id: string, name: string) =>
      Effect.gen(function* () {
        if (!id || calls.has(id)) return yield* unsupported();
        yield* named(name);
        calls.set(id, name);
      });
    const result = (id: string, encoded: string) =>
      Effect.gen(function* () {
        const name = calls.get(id);
        if (!name) return yield* unsupported();
        const producer =
          name === "snapshot_read"
            ? "read"
            : name === "snapshot_search"
              ? "search"
              : name === "finding_submit"
                ? "candidate"
                : name === "artifact_read"
                  ? "artifact"
                  : name === "security_propose"
                    ? "security-proposal"
                    : "check-request";
        return JSON.stringify(yield* receipt(producer, yield* parse(encoded)));
      });
    const fields =
      selection === "responses"
        ? [
            "model",
            "store",
            "stream",
            "include",
            "parallel_tool_calls",
            "instructions",
            "tools",
            "input",
          ]
        : selection === "messages"
          ? [
              "model",
              "stream",
              "max_tokens",
              "system",
              "tools",
              "tool_choice",
              "output_config",
              "messages",
            ]
          : selection === "deepseek-nonthinking-json-v1"
            ? [
                "model",
                "stream",
                "stream_options",
                "tool_choice",
                "thinking",
                "max_tokens",
                "tools",
                "response_format",
                "messages",
              ]
            : selection === "openrouter-strict-v1"
              ? [
                  "model",
                  "stream",
                  "stream_options",
                  "tool_choice",
                  "parallel_tool_calls",
                  "max_completion_tokens",
                  "provider",
                  "tools",
                  "response_format",
                  "messages",
                ]
              : [
                  "model",
                  "stream",
                  "stream_options",
                  "tool_choice",
                  "n",
                  "parallel_tool_calls",
                  "max_completion_tokens",
                  "store",
                  "tools",
                  "response_format",
                  "messages",
                ];
    if (
      Object.keys(supplied).length !== fields.length ||
      fields.some((field) => !(field in supplied)) ||
      supplied.model !== task.route.model ||
      supplied.stream !== true
    )
      return yield* unsupported();
    const body: Record<string, C.JsonObject[string]> = structuredClone(supplied);
    body.model = yield* structure(task.route.model);
    const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const projected = yield* Effect.try({
      try: () =>
        selection === "responses"
          ? toolDefinitions.map((tool) => Definitions.inputSchema(tool.schema))
          : selection === "messages"
            ? MessagesSchema.project([
                ...toolDefinitions.map((tool) => Definitions.inputSchema(tool.schema)),
                MessagesSchema.roleSchema(task.role, ports.scannerTriage),
              ]).map((item) => item.schema)
            : selection === "deepseek-nonthinking-json-v1"
              ? toolDefinitions.map(
                  (tool) =>
                    DeepSeekSchema.projectTool(tool.name, Definitions.inputSchema(tool.schema))
                      .wireSchema,
                )
              : ChatSchema.project([
                  ...toolDefinitions.map((tool) => Definitions.inputSchema(tool.schema)),
                  ChatSchema.roleSchema(task.role, ports.scannerTriage),
                ]).map((item) => item.schema),
      catch: unsupported,
    });
    const expectedTools = toolDefinitions.map((tool, i) =>
      selection === "responses"
        ? {
            type: "function",
            name: tool.name,
            description: tool.description,
            strict: true,
            parameters: projected[i],
          }
        : selection === "messages"
          ? {
              name: tool.name,
              description: tool.description,
              strict: true,
              input_schema: projected[i],
            }
          : {
              type: "function",
              function: {
                name: tool.name,
                description: tool.description,
                strict: true,
                parameters: projected[i],
              },
            },
    );
    if (!equal(body.tools, expectedTools)) return yield* unsupported();
    if (selection === "responses") {
      if (
        body.store !== false ||
        body.parallel_tool_calls !== false ||
        !equal(body.include, ["reasoning.encrypted_content"]) ||
        typeof body.instructions !== "string" ||
        !Array.isArray(body.input) ||
        !body.input.length
      )
        return yield* unsupported();
      body.instructions = yield* structure(body.instructions);
      const history: C.JsonObject[] = [];
      const first = yield* decode(initial, body.input[0]);
      history.push({
        ...first,
        content: JSON.stringify(yield* receipt("context", yield* parse(first.content))),
      });
      for (const item of body.input.slice(1)) {
        if (!object(item)) return yield* unsupported();
        if (item.type === "function_call") {
          const call = yield* decode(functionCall, item);
          yield* remember(call.call_id, call.name);
          history.push({
            ...call,
            id: yield* structure(call.id),
            call_id: yield* structure(call.call_id),
            name: yield* structure(call.name),
            arguments: JSON.stringify(yield* args(call.name, yield* parse(call.arguments))),
          });
        } else if (item.type === "function_call_output") {
          const value = yield* decode(output, item);
          history.push({
            ...value,
            call_id: yield* structure(value.call_id),
            output: yield* result(value.call_id, value.output),
          });
        } else if (item.type === "message") {
          const value = yield* decode(responseMessage, item);
          history.push(
            json({
              ...value,
              id: yield* structure(value.id),
              content: yield* Effect.forEach(value.content, (part) =>
                Effect.map(text(part.text), (text) => ({ ...part, text })),
              ),
            }),
          );
        } else if (item.type === "reasoning") {
          const value = yield* decode(reasoning, item);
          history.push(
            json({
              ...value,
              id: yield* structure(value.id),
              summary: yield* Effect.forEach(value.summary, (part) =>
                Effect.map(text(part.text), (text) => ({ ...part, text })),
              ),
            }),
          );
        } else return yield* unsupported();
      }
      body.input = history;
    } else {
      if (!Array.isArray(body.messages) || !body.messages.length) return yield* unsupported();
      const history: C.JsonObject[] = [];
      let offset = 0;
      if (selection === "messages") {
        if (
          body.max_tokens !== 4096 ||
          typeof body.system !== "string" ||
          !equal(body.tool_choice, { type: "auto", disable_parallel_tool_use: true }) ||
          !equal(body.output_config, {
            format: { type: "json_schema", schema: projected[toolDefinitions.length] },
          })
        )
          return yield* unsupported();
        body.system = yield* structure(body.system);
      } else {
        if (!equal(body.stream_options, { include_usage: true }) || body.tool_choice !== "auto")
          return yield* unsupported();
        if (selection === "deepseek-nonthinking-json-v1") {
          if (
            !equal(body.thinking, { type: "disabled" }) ||
            body.max_tokens !== 4096 ||
            !equal(body.response_format, { type: "json_object" })
          )
            return yield* unsupported();
        } else {
          if (
            body.parallel_tool_calls !== false ||
            body.max_completion_tokens !== 4096 ||
            !equal(body.response_format, {
              type: "json_schema",
              json_schema: {
                name: `review_${task.role}`,
                strict: true,
                schema: projected[toolDefinitions.length],
              },
            })
          )
            return yield* unsupported();
          if (selection === "openai-strict" && (body.n !== 1 || body.store !== false))
            return yield* unsupported();
          if (selection === "openrouter-strict-v1") {
            const provider = yield* decode(
              Schema.Struct({
                require_parameters: Schema.Literal(true),
                allow_fallbacks: Schema.Literal(false),
                only: Schema.optionalKey(Schema.Tuple([string])),
              }),
              body.provider,
            );
            if (provider.only) yield* structure(provider.only[0]);
          }
        }
        const system = yield* decode(
          Schema.Struct({ role: Schema.Literal("system"), content: string }),
          body.messages[0],
        );
        history.push({ ...system, content: yield* structure(system.content) });
        offset++;
      }
      const first = yield* decode(initial, body.messages[offset]);
      history.push({
        ...first,
        content: JSON.stringify(yield* receipt("context", yield* parse(first.content))),
      });
      for (const item of body.messages.slice(offset + 1)) {
        if (!object(item)) return yield* unsupported();
        if (selection === "messages") {
          if (item.role === "assistant") {
            const value = yield* decode(assistant, item);
            const content: C.JsonObject[] = [];
            for (const part of value.content) {
              if (part.type === "text") content.push({ ...part, text: yield* text(part.text) });
              else {
                yield* remember(part.id, part.name);
                content.push({
                  ...part,
                  id: yield* structure(part.id),
                  name: yield* structure(part.name),
                  input: yield* args(part.name, part.input),
                });
              }
            }
            history.push({ role: "assistant", content });
          } else {
            const value = yield* decode(toolResult, item);
            history.push({
              ...value,
              content: yield* Effect.forEach(value.content, (part) =>
                Effect.gen(function* () {
                  return {
                    ...part,
                    tool_use_id: yield* structure(part.tool_use_id),
                    content: yield* result(part.tool_use_id, part.content),
                  };
                }),
              ),
            });
          }
        } else if (item.role === "assistant") {
          const value = yield* decode(chatAssistant, item);
          const tool_calls = value.tool_calls
            ? yield* Effect.forEach(value.tool_calls, (call) =>
                Effect.gen(function* () {
                  yield* remember(call.id, call.function.name);
                  return {
                    ...call,
                    id: yield* structure(call.id),
                    function: {
                      name: yield* structure(call.function.name),
                      arguments: JSON.stringify(
                        yield* args(call.function.name, yield* parse(call.function.arguments)),
                      ),
                    },
                  };
                }),
              )
            : undefined;
          history.push(
            json({
              ...value,
              content: value.content === null ? null : yield* text(value.content),
              ...(tool_calls ? { tool_calls } : {}),
            }),
          );
        } else {
          const value = yield* decode(chatResult, item);
          history.push({
            ...value,
            tool_call_id: yield* structure(value.tool_call_id),
            content: yield* result(value.tool_call_id, value.content),
          });
        }
      }
      body.messages = history;
    }
    return json(body);
  });
