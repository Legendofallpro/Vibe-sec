import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import * as Messages from "./MessagesSchema.ts";
import * as Tools from "./ReviewTools.ts";

const decodeArtifact = Schema.decodeUnknownSync(C.RoleArtifact);
const decodeFinding = Schema.decodeUnknownSync(Tools.FindingProposal, {
  onExcessProperty: "error",
});

it("projects documented bounds with exact locations while retaining engine authority", () => {
  const schema = Tools.inputSchema(Tools.FindingProposal);
  const projected = Messages.project([schema])[0]!;
  expect(projected.removedConstraints).toContain("#/properties/line/minimum");
  expect(projected.removedConstraints).toContain("#/properties/claim/maxLength");
  expect(projected.removedConstraints).toContain("#/properties/sourceArtifactIds/maxItems");
  expect(projected.schema.additionalProperties).toBe(false);
  expect(projected.schema.required).toEqual(schema.required);
  const properties = projected.schema.properties as C.JsonObject;
  expect(properties.type).toEqual((schema.properties as C.JsonObject).type);
  expect((properties.sourceArtifactIds as C.JsonObject).minItems).toBe(1);
  expect(properties.line).toEqual({ type: "integer" });
  expect(() =>
    decodeFinding({
      type: "production_defect",
      claim: "",
      conditions: "x",
      expected: "x",
      path: "app.ts",
      line: 0,
      requirementIds: [],
      sourceArtifactIds: [],
    }),
  ).toThrow();
  expect((schema.properties as C.JsonObject).line).toEqual({
    type: "integer",
    minimum: 1,
    maximum: 1000000,
  });
});

it("selects the original assigned role with unchanged optional and union semantics", () => {
  for (const role of ["discovery", "investigation", "challenge", "reporting"] as const) {
    const original = Messages.roleSchema(role);
    expect(original.type).toBe("object");
    expect((original.properties as C.JsonObject).role).toEqual({ type: "string", enum: [role] });
    const projected = Messages.project([
      ...Tools.toolDefinitions.map((tool) => Tools.inputSchema(tool.schema)),
      original,
    ]);
    expect(projected).toHaveLength(Tools.toolDefinitions.length + 1);
    expect(projected[Tools.toolDefinitions.length]!.schema.required).toEqual(original.required);
    expect(
      (projected[Tools.toolDefinitions.length]!.schema.properties as C.JsonObject).role,
    ).toEqual({ type: "string", enum: [role] });
    if (role === "challenge") {
      expect(original.required).not.toContain("semanticAssessment");
      expect(
        (
          (projected[Tools.toolDefinitions.length]!.schema.properties as C.JsonObject)
            .semanticAssessment as C.JsonObject
        ).anyOf,
      ).toHaveLength(2);
    }
  }
});

it("preserves safe references and rejects unsafe grammar, cycles and combined complexity before transport", () => {
  const reference = {
    type: "object",
    properties: { id: { $ref: "#/$defs/Id" } },
    required: ["id"],
    additionalProperties: false,
    $defs: { Id: { type: "string", minLength: 1 } },
  };
  const result = Messages.project([reference])[0]!;
  expect((result.schema.properties as C.JsonObject).id).toEqual({ $ref: "#/$defs/Id" });
  expect(result.removedConstraints).toEqual(["#/$defs/Id/minLength"]);
  for (const invalid of [
    { type: "string", unknownKeyword: true },
    { type: "string", pattern: "(?=unsafe)" },
    { $ref: "https://private.invalid/schema" },
    { $ref: "#/$defs/Missing" },
    { $ref: "#/$defs/Loop", $defs: { Loop: { $ref: "#/$defs/Loop" } } },
    { type: "object", properties: {}, additionalProperties: true },
    { oneOf: [{ type: "string" }, { type: "null" }] },
  ])
    expect(() => Messages.project([invalid])).toThrow();
  const optional = {
    type: "object",
    properties: Object.fromEntries(
      Array.from({ length: 13 }, (_, i) => [`field${i}`, { type: "string" }]),
    ),
    required: [],
    additionalProperties: false,
  };
  expect(() => Messages.project([optional, optional])).toThrow();
  const unions = {
    type: "object",
    properties: Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [
        `field${i}`,
        { anyOf: [{ type: "string" }, { type: "null" }] },
      ]),
    ),
    required: Array.from({ length: 9 }, (_, i) => `field${i}`),
    additionalProperties: false,
  };
  expect(() => Messages.project([unions, unions])).toThrow();
  expect(() => Messages.project(Array.from({ length: 22 }, () => ({ type: "string" })))).toThrow();
});

it("records every permitted numeric, string and array bound removal without rewriting identities", () => {
  const schema = {
    type: "object",
    properties: {
      id: { type: "string", minLength: 1, maxLength: 64 },
      count: {
        type: "number",
        minimum: 1,
        maximum: 9,
        exclusiveMinimum: 0,
        exclusiveMaximum: 10,
        multipleOf: 1,
      },
      evidenceIds: { type: "array", minItems: 2, maxItems: 64, items: { type: "string" } },
    },
    required: ["id", "count", "evidenceIds"],
    additionalProperties: false,
  };
  const projected = Messages.project([schema])[0]!;
  expect(projected.removedConstraints).toEqual([
    "#/properties/id/minLength",
    "#/properties/id/maxLength",
    "#/properties/count/minimum",
    "#/properties/count/maximum",
    "#/properties/count/exclusiveMinimum",
    "#/properties/count/exclusiveMaximum",
    "#/properties/count/multipleOf",
    "#/properties/evidenceIds/minItems",
    "#/properties/evidenceIds/maxItems",
  ]);
  expect(projected.schema).toEqual({
    type: "object",
    properties: {
      id: { type: "string" },
      count: { type: "number" },
      evidenceIds: { type: "array", items: { type: "string" } },
    },
    required: ["id", "count", "evidenceIds"],
    additionalProperties: false,
  });
});

it("projects scanner triage as a distinct object while retaining ordinary investigation", () => {
  const ordinary = Messages.roleSchema("investigation");
  const triage = Messages.roleSchema("investigation", true);
  expect(ordinary.required).toContain("findingId");
  expect(ordinary.required).not.toContain("candidateIds");
  expect(triage.required).toEqual(["role", "mode", "candidateIds"]);
  expect(triage.type).toBe("object");
  expect(triage.anyOf).toBeUndefined();
  const projected = Messages.project([triage])[0]!;
  expect(projected.schema.required).toEqual(triage.required);
  const value = { role: "investigation", mode: "scanner-triage", candidateIds: [] };
  expect(decodeArtifact(value)).toEqual(value);
});
