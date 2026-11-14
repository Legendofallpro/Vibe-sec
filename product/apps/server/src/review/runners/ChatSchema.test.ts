import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import * as Chat from "./ChatSchema.ts";
import * as Tools from "./ReviewTools.ts";

const decode = Schema.decodeUnknownSync(C.RoleArtifact, { onExcessProperty: "error" });
const decodeSemantic = Schema.decodeUnknownSync(C.SemanticAssessment);
const investigation = {
  role: "investigation",
  findingId: "finding-one",
  requirementIds: [],
  sourceArtifactIds: [],
  checkRequests: [],
  assumptions: [],
  conflicts: [],
};
const challenge = { role: "challenge", findingId: "finding-one", objections: [] };
const assessment = {
  interpretation: "unresolved",
  claim: "Claim",
  conditions: "Conditions",
  expected: "Expected",
  explanation: "Unknown",
  requirementIds: [],
  sourceArtifactIds: [],
  checks: [],
};
const control = {
  observationId: "observation-one",
  resultArtifactId: "result-one",
  file: "app.ts",
  name: "control",
  assertion: "assert",
  inputs: "input",
  setup: "setup",
  expected: "expected",
  expectationSourceArtifactIds: ["source-one"],
};

it("pins original optional absence, values and explicit null without generated-schema assumptions", () => {
  expect(decode(investigation)).not.toHaveProperty("impactAssessment");
  expect(decode({ ...investigation, impactAssessment: null })).toHaveProperty(
    "impactAssessment",
    null,
  );
  expect(
    decode({ ...investigation, impactAssessment: { impact: "Impact", severity: "high" } }),
  ).toHaveProperty("impactAssessment", { impact: "Impact", severity: "high" });
  expect(decode(challenge)).not.toHaveProperty("semanticAssessment");
  expect(decode({ ...challenge, semanticAssessment: null })).toHaveProperty(
    "semanticAssessment",
    null,
  );
  expect(decode({ ...challenge, semanticAssessment: assessment })).toHaveProperty(
    "semanticAssessment",
    assessment,
  );
  expect(decodeSemantic(assessment)).not.toHaveProperty("controls");
  expect(
    decodeSemantic({ ...assessment, controls: { positive: control, negative: control } }),
  ).toHaveProperty("controls");
  expect(() => decodeSemantic({ ...assessment, controls: null })).toThrow();
  expect(() =>
    decode({ ...challenge, semanticAssessment: { ...assessment, controls: null } }),
  ).toThrow();
});

it("Chat strict projection requires existing optional fields and preserves supported bounds", () => {
  const original = Chat.roleSchema("investigation");
  const projected = Chat.project([original])[0]!;
  expect(projected.schema.required).toContain("impactAssessment");
  expect(projected.schema.additionalProperties).toBe(false);
  expect(projected.removedConstraints).toEqual([]);
  expect(
    (Chat.project([Tools.inputSchema(Tools.FindingProposal)])[0]!.schema.properties as C.JsonObject)
      .line,
  ).toEqual({ type: "integer", minimum: 1, maximum: 1000000 });
});

it("Chat preflight rejects unknown optional semantics instead of making them required", () => {
  expect(() =>
    Chat.project([
      {
        type: "object",
        properties: { unknown: { type: "string" } },
        required: [],
        additionalProperties: false,
      },
    ]),
  ).toThrow();
});

it("maps only version1 challenge controls omission and leaves explicit source nulls and unknown fields intact", () => {
  const projected = Chat.project([Chat.roleSchema("challenge")])[0]!;
  expect(projected.mappingVersion).toBe(1);
  expect(projected.omissionPaths).toEqual(["/semanticAssessment/controls"]);
  const wire = {
    ...challenge,
    semanticAssessment: { ...assessment, controls: null, unknown: null },
  };
  expect(Chat.mapArtifact(wire, "challenge")).toEqual({
    ...challenge,
    semanticAssessment: { ...assessment, unknown: null },
  });
  expect(wire.semanticAssessment.controls).toBeNull();
  expect(() => decode(Chat.mapArtifact(wire, "challenge"))).toThrow();
  expect(
    decode(
      Chat.mapArtifact(
        { ...challenge, semanticAssessment: { ...assessment, controls: null } },
        "challenge",
      ),
    ),
  ).toEqual({ ...challenge, semanticAssessment: assessment });
  expect(Chat.mapArtifact({ ...challenge, semanticAssessment: null }, "challenge")).toEqual({
    ...challenge,
    semanticAssessment: null,
  });
  expect(
    Chat.mapArtifact({ ...investigation, impactAssessment: null }, "investigation"),
  ).toHaveProperty("impactAssessment", null);
  const requiredNull = {
    role: "discovery",
    candidates: null,
    reviewedPaths: [],
    unreviewedPaths: [],
    controls: null,
  };
  expect(Chat.mapArtifact(requiredNull, "discovery")).toEqual(requiredNull);
  expect(() => decode(Chat.mapArtifact(requiredNull, "discovery"))).toThrow();
});

it("preflights every role and registered tool, preserves safe local refs and refuses unsupported grammar", () => {
  for (const role of ["discovery", "investigation", "challenge", "reporting"] as const) {
    const projected = Chat.project([
      ...Tools.toolDefinitions.map((tool) => Tools.inputSchema(tool.schema)),
      Chat.roleSchema(role),
    ]);
    expect(projected).toHaveLength(Tools.toolDefinitions.length + 1);
    expect(projected[Tools.toolDefinitions.length]!.schema.type).toBe("object");
    expect(
      (projected[Tools.toolDefinitions.length]!.schema.properties as C.JsonObject).role,
    ).toEqual({
      type: "string",
      enum: [role],
    });
    expect(projected.every((item) => item.removedConstraints.length === 0)).toBe(true);
  }
  const ref = {
    type: "object",
    properties: { id: { $ref: "#/$defs/Id" } },
    required: ["id"],
    additionalProperties: false,
    $defs: { Id: { type: "string", minLength: 1 } },
  };
  expect(Chat.project([ref])[0]!.schema).toEqual(ref);
  for (const invalid of [
    { ...ref, additionalProperties: true },
    { ...ref, unknown: true },
    { ...ref, properties: { id: { $ref: "https://private.invalid/schema" } } },
    { ...ref, properties: { id: { $ref: "#/$defs/Missing" } } },
    { ...ref, $defs: { Id: { $ref: "#/$defs/Id" } } },
    {
      type: "object",
      properties: { id: { type: "string", pattern: "(?=unsafe)" } },
      required: ["id"],
      additionalProperties: false,
    },
    { anyOf: [ref, ref] },
  ])
    expect(() => Chat.project([invalid])).toThrow();
});

it("Chat rejects grammar beyond documented nesting and schema size limits", () => {
  let nested: C.JsonObject = { type: "string" };
  for (let i = 0; i < 10; i++) nested = { type: "array", items: nested };
  const root = {
    type: "object",
    properties: { nested },
    required: ["nested"],
    additionalProperties: false,
  };
  expect(() => Chat.project([root])).toThrow();
  const excessive = Object.fromEntries(
    Array.from({ length: 5001 }, (_, i) => [`p${i}`, { type: "string" }]),
  );
  expect(() =>
    Chat.project([
      {
        type: "object",
        properties: excessive,
        required: Object.keys(excessive),
        additionalProperties: false,
      },
    ]),
  ).toThrow();
  for (const values of [
    Array.from({ length: 1001 }, (_, i) => String(i)),
    Array.from({ length: 251 }, (_, i) => `${i}${"x".repeat(60)}`),
  ]) {
    expect(() =>
      Chat.project([
        {
          type: "object",
          properties: { choice: { type: "string", enum: values } },
          required: ["choice"],
          additionalProperties: false,
        },
      ]),
    ).toThrow();
  }
  const long = "x".repeat(120001);
  expect(() =>
    Chat.project([
      {
        type: "object",
        properties: { [long]: { type: "string" } },
        required: [long],
        additionalProperties: false,
      },
    ]),
  ).toThrow();
});

it("Chat bounds grammar recursion independently of object nesting", () => {
  let union: C.JsonObject = { type: "string" };
  for (let i = 0; i < 129; i++) union = { anyOf: [union, { type: "null" }] };
  expect(() =>
    Chat.project([
      {
        type: "object",
        properties: { value: union },
        required: ["value"],
        additionalProperties: false,
      },
    ]),
  ).toThrow();
});

it("projects scanner triage as a distinct object while retaining ordinary investigation", () => {
  const ordinary = Chat.roleSchema("investigation");
  const triage = Chat.roleSchema("investigation", true);
  expect(ordinary.required).toContain("findingId");
  expect(ordinary.required).not.toContain("candidateIds");
  expect(triage.required).toEqual(["role", "mode", "candidateIds"]);
  expect(triage.type).toBe("object");
  expect(triage.anyOf).toBeUndefined();
  const projected = Chat.project([triage])[0]!;
  expect(projected.schema.required).toEqual(triage.required);
  const value = { role: "investigation", mode: "scanner-triage", candidateIds: [] };
  expect(decode(value)).toEqual(value);
});

it("strict discovery and finding tools support recorded semantic locations", () => {
  const discovery = Chat.project([Chat.roleSchema("discovery")])[0]!;
  const candidates = (discovery.schema.properties as C.JsonObject).candidates as C.JsonObject;
  const item = candidates.items as C.JsonObject;
  expect(item.required).toContain("semanticLocation");
  expect((item.properties as C.JsonObject).semanticLocation).toEqual({
    anyOf: [{ type: "string", minLength: 1 }, { type: "null" }],
  });
  const tool = Chat.project([Tools.inputSchema(Tools.FindingProposal)])[0]!;
  expect(tool.schema.required).toContain("semanticLocation");
  const candidate = {
    id: "candidate-1",
    type: "production_defect",
    claim: "Claim",
    conditions: "Conditions",
    expected: "Expectation",
    path: "src.ts",
    line: 1,
    requirementIds: [],
    sourceArtifactIds: [],
    semanticLocation: null,
  };
  const value = {
    role: "discovery",
    candidates: [candidate],
    reviewedPaths: [],
    unreviewedPaths: [],
  };
  expect(decode(value)).toEqual(value);
});

it("Chat security proposals omit only optional reuse hints from the exact owned grammar", () => {
  const owned = Tools.inputSchema(C.SecurityProposal);
  const saved = structuredClone(owned);
  const projected = Chat.project([owned])[0]!.schema;
  expect(owned).toEqual(saved);
  const branches = (projected.properties as C.JsonObject).coverageUpdates as C.JsonObject;
  const alternatives = (branches.items as C.JsonObject).anyOf as C.JsonObject[];
  const add = alternatives.find((entry) => (entry.properties as C.JsonObject).unit)!;
  const update = alternatives.find((entry) => (entry.properties as C.JsonObject).unitId)!;
  const unit = (add.properties as C.JsonObject).unit as C.JsonObject;
  for (const key of ["key", "inputs", "claims"]) expect(unit.properties).not.toHaveProperty(key);
  for (const key of ["inputs", "claims"]) expect(update.properties).not.toHaveProperty(key);
  expect(unit.required).toContain("surface");
  expect(update.required).toContain("requestedDisposition");
  const decodeProposal = Schema.decodeUnknownSync(C.SecurityProposal, {
    onExcessProperty: "error",
  });
  expect(decodeProposal({ coverageUpdates: [], hypotheses: [] })).toEqual({
    coverageUpdates: [],
    hypotheses: [],
  });
  expect(() =>
    decodeProposal({ coverageUpdates: [], hypotheses: [], producerTaskId: "forged" }),
  ).toThrow();
  expect(() =>
    Chat.project([
      {
        ...owned,
        properties: { ...(owned.properties as C.JsonObject), producerTaskId: { type: "string" } },
      },
    ]),
  ).toThrow();
  expect(() =>
    Chat.project([
      {
        ...owned,
        properties: {
          ...(owned.properties as C.JsonObject),
          optionalUserField: { type: "string" },
        },
      },
    ]),
  ).toThrow();
  const changedRequired = {
    ...owned,
    required: (owned.required as string[]).filter((key) => key !== "hypotheses"),
  };
  expect(() => Chat.project([changedRequired])).toThrow();
});
