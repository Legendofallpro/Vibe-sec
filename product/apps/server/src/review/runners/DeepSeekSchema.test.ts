import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import * as DeepSeek from "./DeepSeekSchema.ts";
import * as Tools from "./ReviewTools.ts";

const proposal = {
  snapshot: "task",
  source: { path: "check.test.ts", text: "test('case', () => {});" },
  variant: { mode: "none" },
  assertionRequirementIds: [],
  profile: "vitest",
};
const original = Schema.decodeUnknownSync(Tools.CheckProposal, { onExcessProperty: "error" });
it("DeepSeek tagged none maps to original nullable proposal without changing the caller's wire data", () => {
  const saved = structuredClone(proposal);
  expect(original(DeepSeek.mapToolArguments("check_request", proposal))).toEqual({
    ...proposal,
    variant: null,
  });
  expect(proposal).toEqual(saved);
});
it.each([{ artifactId: "variant-one" }, { path: "variant.test.ts", text: "test('v', () => {});" }])(
  "DeepSeek tagged source preserves the original CheckSource $path $artifactId",
  (source) => {
    expect(
      original(
        DeepSeek.mapToolArguments("check_request", {
          ...proposal,
          variant: { mode: "source", source },
        }),
      ).variant,
    ).toEqual(source);
  },
);
it.each([
  null,
  undefined,
  {},
  { mode: "none", source: { artifactId: "extra" } },
  { mode: "none", extra: true },
  { mode: "source" },
  { mode: "source", source: null },
  { mode: "source", source: { path: "x", text: "" } },
  { mode: "source", source: { artifactId: "x", path: "x" } },
  { mode: "future" },
])("DeepSeek rejects invalid tagged variant %j before original invocation", (variant) => {
  expect(() => DeepSeek.mapToolArguments("check_request", { ...proposal, variant })).toThrow(
    expect.objectContaining({ code: "PROTOCOL_INVALID" }),
  );
});
it("DeepSeek only maps variant and retains required fields, closure and original bounds", () => {
  for (const value of [
    { ...proposal, source: { mode: "source", source: proposal.source } },
    { ...proposal, extra: true },
    { ...proposal, assertionRequirementIds: Array.from({ length: 65 }, () => "x") },
    { ...proposal, source: { path: "x", text: "x".repeat(65537) } },
    { ...proposal, profile: "other" },
  ])
    expect(() => DeepSeek.mapToolArguments("check_request", value)).toThrow();
  expect(() => original({ ...proposal, variant: null })).not.toThrow();
  expect(() => original(proposal)).toThrow();
});
it("DeepSeek projects the registered closed tools and records every removed size constraint", () => {
  const read = Tools.inputSchema(Tools.ReadProposal);
  const before = structuredClone(read);
  const projected = DeepSeek.projectTool("snapshot_read", read);
  expect(projected).toEqual({
    mappingVersion: 1,
    removedConstraints: ["#/properties/path/minLength", "#/properties/path/maxLength"],
    wireSchema: {
      type: "object",
      properties: {
        snapshot: { type: "string", enum: ["task", "base"] },
        path: { type: "string" },
      },
      required: ["snapshot", "path"],
      additionalProperties: false,
    },
  });
  expect(read).toEqual(before);
  for (const tool of Tools.toolDefinitions)
    expect(() => DeepSeek.projectTool(tool.name, Tools.inputSchema(tool.schema))).not.toThrow();
  const check = DeepSeek.projectTool(
    "check_request",
    Tools.inputSchema(Tools.CheckProposal),
  ).wireSchema;
  expect((check.properties as C.JsonObject).variant).toMatchObject({
    anyOf: [
      {
        type: "object",
        properties: { mode: { type: "string", enum: ["none"] } },
        required: ["mode"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: { mode: { type: "string", enum: ["source"] }, source: expect.any(Object) },
        required: ["mode", "source"],
        additionalProperties: false,
      },
    ],
  });
});
it("DeepSeek refuses unsupported schema authority instead of silently dropping it", () => {
  const read = Tools.inputSchema(Tools.ReadProposal);
  for (const schema of [
    { ...read, additionalProperties: true },
    { ...read, required: ["snapshot"] },
    { ...read, patternProperties: {} },
    { ...read, oneOf: [] },
    { ...read, properties: { snapshot: { type: "null" }, path: { type: "string" } } },
    {
      ...read,
      properties: { snapshot: { $ref: "https://remote.invalid/schema" }, path: { type: "string" } },
    },
    { ...read, $defs: { loop: { $ref: "#/$defs/loop" } } },
  ])
    expect(() => DeepSeek.projectTool("snapshot_read", schema)).toThrow(
      expect.objectContaining({ code: "SCHEMA_UNSUPPORTED" }),
    );
});
it("DeepSeek preserves finite numeric bounds and acyclic local reference authority", () => {
  const schema = {
    type: "object",
    properties: { line: { $ref: "#/$defs/Line" } },
    required: ["line"],
    additionalProperties: false,
    $defs: { Line: { type: "integer", minimum: 1, maximum: 1000000 } },
  };
  expect(DeepSeek.projectTool("finding_submit", schema)).toEqual({
    wireSchema: schema,
    removedConstraints: [],
    mappingVersion: 1,
  });
  expect(() =>
    DeepSeek.projectTool("finding_submit", {
      ...schema,
      $defs: { Line: { $ref: "#/$defs/Line" } },
    }),
  ).toThrow();
  const cyclic: Record<string, C.JsonObject[string]> = {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  };
  cyclic.properties = { self: cyclic };
  cyclic.required = ["self"];
  expect(() => DeepSeek.projectTool("snapshot_read", cyclic)).toThrow();
});

it("DeepSeek omits only the reviewed optional semantic anchor from strict finding tools", () => {
  const schema = Tools.inputSchema(Tools.FindingProposal);
  const saved = structuredClone(schema);
  const projected = DeepSeek.projectTool("finding_submit", schema).wireSchema;
  expect(projected.properties).not.toHaveProperty("semanticLocation");
  expect(projected.required).not.toContain("semanticLocation");
  expect(schema).toEqual(saved);
  expect(() =>
    DeepSeek.projectTool("finding_submit", {
      ...schema,
      properties: { ...(schema.properties as C.JsonObject), semanticLocation: { type: "boolean" } },
    }),
  ).toThrow();
});

it("DeepSeek projects the adapted security proposal tool and decodes its arguments", () => {
  const tool = Tools.toolDefinitionsFor(true).find((entry) => entry.name === "security_propose")!;
  const projected = DeepSeek.projectTool(tool.name, Tools.inputSchema(tool.schema));
  expect(JSON.stringify(projected.wireSchema)).not.toContain('"null"');
  const hypothesis = {
    actor: "bob",
    resource: "note-1",
    violatedRule: "only the owner reads a note",
    necessaryConditions: [],
    supportedOutcome: "unresolved",
    coverageUnitIds: [],
  };
  const mapped = DeepSeek.mapToolArguments("security_propose", {
    coverageUpdates: [],
    hypotheses: [
      { ...hypothesis, strongestPreventingControl: { mode: "none" } },
      {
        ...hypothesis,
        strongestPreventingControl: { mode: "control", summary: "owner check", sourceRefs: [] },
      },
    ],
  });
  expect(mapped.hypotheses).toEqual([
    { ...hypothesis, strongestPreventingControl: null },
    { ...hypothesis, strongestPreventingControl: { summary: "owner check", sourceRefs: [] } },
  ]);
  expect(() =>
    DeepSeek.mapToolArguments("security_propose", {
      coverageUpdates: [],
      hypotheses: [{ ...hypothesis, actor: " ", strongestPreventingControl: { mode: "none" } }],
    }),
  ).toThrow();
});

it("artifact read preserves its bounded identifier and rejects additional authority", () => {
  const definition = Tools.toolDefinitions.find((tool) => tool.name === "artifact_read")!;
  const schema = DeepSeek.projectTool(definition.name, Tools.inputSchema(definition.schema));
  expect(schema.wireSchema.type).toBe("object");
  expect(DeepSeek.mapToolArguments("artifact_read", { artifactId: "check-result-one" })).toEqual({
    artifactId: "check-result-one",
  });
  expect(() =>
    DeepSeek.mapToolArguments("artifact_read", {
      artifactId: "check-result-one",
      taskId: "another-task",
    }),
  ).toThrow();
});
