import * as NodeUtil from "node:util";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import * as Runner from "./ReviewRunner.ts";
import * as Tools from "./ReviewToolDefinitions.ts";

const allTools = Tools.toolDefinitionsFor(true);
type ReviewToolName = (typeof allTools)[number]["name"];
const unsupported = () =>
  Runner.error("SCHEMA_UNSUPPORTED", "The DeepSeek tool schema is unsupported.");
const invalid = () =>
  Runner.error("PROTOCOL_INVALID", "The provider returned invalid tool arguments.");
const object = (value: unknown): C.JsonObject => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw unsupported();
  return value as C.JsonObject;
};
const escapePointer = (value: string) => value.replaceAll("~", "~0").replaceAll("/", "~1");
const wireCheck = Schema.Struct({
  ...Tools.CheckProposal.fields,
  variant: Schema.Union([
    Schema.Struct({ mode: Schema.Literal("none") }),
    Schema.Struct({ mode: Schema.Literal("source"), source: Tools.CheckSource }),
  ]),
});
const decodeWireCheck = Schema.decodeUnknownSync(wireCheck, { onExcessProperty: "error" });
// The strict dialect has no null type, so the nullable preventing control travels tagged.
const wireSecurity = Schema.Struct({
  ...C.SecurityProposal.fields,
  hypotheses: Schema.Array(
    Schema.Struct({
      ...C.SecurityHypothesis.fields,
      strongestPreventingControl: Schema.Union([
        Schema.Struct({ mode: Schema.Literal("none") }),
        Schema.Struct({
          mode: Schema.Literal("control"),
          summary: Schema.String,
          sourceRefs: Schema.Array(C.SourceRef),
        }),
      ]),
    }),
  ),
});
const decodeWireSecurity = Schema.decodeUnknownSync(wireSecurity, { onExcessProperty: "error" });
/**
 * The strict dialect has no optional keys. Optional security proposal fields (cross-run reuse
 * hints) are left out of the wire schema; the engine treats their absence conservatively.
 */
const dropOptional = (value: unknown): C.JsonObject => {
  const node = object(value);
  const result: Record<string, C.JsonObject[string]> = { ...node };
  if (node.type === "object" && node.properties !== undefined) {
    const required = new Set(Array.isArray(node.required) ? node.required : []);
    result.properties = Object.fromEntries(
      Object.entries(object(node.properties))
        .filter(([key]) => required.has(key))
        .map(([key, child]) => [key, dropOptional(child)]),
    );
  }
  if (node.items !== undefined) result.items = dropOptional(node.items);
  if (Array.isArray(node.anyOf)) result.anyOf = node.anyOf.map(dropOptional);
  return result;
};
const decodeSecurity = Schema.decodeUnknownSync(C.SecurityProposal, { onExcessProperty: "error" });
const toolDecoders = new Map(
  allTools.map((tool) => [
    tool.name,
    Schema.decodeUnknownSync(tool.schema, { onExcessProperty: "error" }),
  ]),
);
const sizeKeywords = new Set(["minLength", "maxLength", "minItems", "maxItems"]);
const keywords = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "anyOf",
  "enum",
  "$defs",
  "$ref",
  "description",
  "title",
  "minimum",
  "maximum",
  "multipleOf",
  ...sizeKeywords,
]);

/** Finite strict-tool subset only. Removed wire sizes remain enforced by the original decoders. */
export const projectTool = (
  toolName: ReviewToolName,
  schema: C.JsonObject,
): {
  readonly wireSchema: C.JsonObject;
  readonly removedConstraints: ReadonlyArray<string>;
  readonly mappingVersion: 1;
} => {
  if (!allTools.some((tool) => tool.name === toolName)) throw unsupported();
  const root = { ...schema };
  if (root.type !== "object" || root.anyOf !== undefined || root.$ref !== undefined)
    throw unsupported();
  if (toolName === "check_request") {
    const original = object(Tools.inputSchema(Tools.CheckProposal).properties);
    const properties = object(root.properties);
    // This is the only declared semantic translation. A future variant shape needs a new version.
    if (!NodeUtil.isDeepStrictEqual(properties.variant, original.variant)) throw unsupported();
    root.properties = {
      ...properties,
      variant: object(Tools.inputSchema(wireCheck).properties).variant!,
    };
  }
  if (toolName === "security_propose")
    root.properties = object(dropOptional(Tools.inputSchema(wireSecurity)).properties);
  if (toolName === "finding_submit") {
    const properties = object(root.properties);
    if (properties.semanticLocation !== undefined) {
      const original = object(Tools.inputSchema(Tools.FindingProposal).properties);
      if (
        !NodeUtil.isDeepStrictEqual(properties.semanticLocation, original.semanticLocation) ||
        !Array.isArray(root.required) ||
        root.required.includes("semanticLocation")
      )
        throw unsupported();
      // This dialect cannot express an optional nullable anchor. Absence keeps matching conservative;
      // discovery artifacts can still record anchors through their original Candidate decoder.
      const { semanticLocation: _anchor, ...rest } = properties;
      root.properties = rest;
    }
  }
  const definitions = root.$defs === undefined ? {} : object(root.$defs);
  const removedConstraints: string[] = [];
  const visiting = new Set<object>();
  let nodes = 0;
  const visit = (
    value: unknown,
    path: string,
    refs: ReadonlySet<string>,
    depth: number,
  ): C.JsonObject => {
    const node = object(value);
    if (visiting.has(node) || depth > 16 || ++nodes > 1024) throw unsupported();
    visiting.add(node);
    const result: Record<string, C.JsonObject[string]> = {};
    for (const [name, entry] of Object.entries(node)) {
      if (!keywords.has(name)) throw unsupported();
      if (name === "properties" || name === "$defs") {
        if (name === "$defs" && path !== "#") throw unsupported();
        result[name] = Object.fromEntries(
          Object.entries(object(entry)).map(([key, child]) => [
            key,
            visit(child, `${path}/${name}/${escapePointer(key)}`, refs, depth + 1),
          ]),
        );
      } else if (name === "items") result[name] = visit(entry, `${path}/items`, refs, depth + 1);
      else if (name === "anyOf") {
        if (!Array.isArray(entry) || entry.length < 2 || entry.length > 8) throw unsupported();
        result[name] = entry.map((child, index) =>
          visit(child, `${path}/anyOf/${index}`, refs, depth + 1),
        );
      } else if (name === "$ref") {
        if (typeof entry !== "string" || !/^#\/\$defs\/[^/]+$/.test(entry) || refs.has(entry))
          throw unsupported();
        const key = entry.slice(8).replaceAll("~1", "/").replaceAll("~0", "~");
        if (escapePointer(key) !== entry.slice(8) || !Object.hasOwn(definitions, key))
          throw unsupported();
        visit(
          definitions[key],
          `#/$defs/${escapePointer(key)}`,
          new Set([...refs, entry]),
          depth + 1,
        );
        result[name] = entry;
      } else if (name === "required") {
        if (
          !Array.isArray(entry) ||
          entry.some((key) => typeof key !== "string") ||
          new Set(entry).size !== entry.length
        )
          throw unsupported();
        result[name] = [...entry];
      } else if (name === "additionalProperties") {
        if (entry !== false) throw unsupported();
        result[name] = false;
      } else if (name === "type") {
        if (
          typeof entry !== "string" ||
          !["object", "array", "string", "integer", "number", "boolean"].includes(entry)
        )
          throw unsupported();
        result[name] = entry;
      } else if (name === "enum") {
        if (
          !Array.isArray(entry) ||
          !entry.length ||
          entry.some(
            (item) =>
              item === null ||
              !["string", "number", "boolean"].includes(typeof item) ||
              (typeof item === "number" && !Number.isFinite(item)),
          )
        )
          throw unsupported();
        result[name] = [...entry];
      } else if (sizeKeywords.has(name)) {
        if (
          typeof entry !== "number" ||
          !Number.isSafeInteger(entry) ||
          entry < 0 ||
          (name.endsWith("Length") ? node.type !== "string" : node.type !== "array")
        )
          throw unsupported();
        if (!removedConstraints.includes(`${path}/${name}`))
          removedConstraints.push(`${path}/${name}`);
      } else if (["minimum", "maximum", "multipleOf"].includes(name)) {
        if (
          !["number", "integer"].includes(String(node.type)) ||
          typeof entry !== "number" ||
          !Number.isFinite(entry) ||
          (name === "multipleOf" && entry <= 0)
        )
          throw unsupported();
        result[name] = entry;
      } else {
        if (typeof entry !== "string") throw unsupported();
        result[name] = entry;
      }
    }
    if (node.type === "object") {
      const properties = object(node.properties);
      if (
        node.additionalProperties !== false ||
        !Array.isArray(node.required) ||
        node.required.length !== Object.keys(properties).length ||
        node.required.some((key) => typeof key !== "string" || !Object.hasOwn(properties, key))
      )
        throw unsupported();
    } else if (
      node.properties !== undefined ||
      node.required !== undefined ||
      node.additionalProperties !== undefined
    )
      throw unsupported();
    if ((node.type === "array") !== (node.items !== undefined)) throw unsupported();
    if (
      node.$ref !== undefined &&
      Object.keys(node).some((key) => !["$ref", "$defs", "description", "title"].includes(key))
    )
      throw unsupported();
    if (
      node.anyOf !== undefined &&
      Object.keys(node).some((key) => !["anyOf", "$defs", "description", "title"].includes(key))
    )
      throw unsupported();
    if (node.type === undefined && node.anyOf === undefined && node.$ref === undefined)
      throw unsupported();
    visiting.delete(node);
    return result;
  };
  return { wireSchema: visit(root, "#", new Set(), 0), removedConstraints, mappingVersion: 1 };
};

/** Decode the selected tagged wire form before mapping only variant; never rewrite replay history. */
export const mapToolArguments = (toolName: ReviewToolName, wireArgs: unknown): C.JsonObject => {
  try {
    if (toolName === "check_request") {
      const value = decodeWireCheck(wireArgs);
      return Runner.json({
        ...value,
        variant: value.variant.mode === "none" ? null : value.variant.source,
      });
    }
    if (toolName === "security_propose") {
      const value = decodeWireSecurity(wireArgs);
      // Re-decode through the original contract so trimmed and non-empty rules still hold.
      return Runner.json(
        decodeSecurity({
          ...value,
          hypotheses: value.hypotheses.map(({ strongestPreventingControl: control, ...rest }) => ({
            ...rest,
            strongestPreventingControl:
              control.mode === "none"
                ? null
                : { summary: control.summary, sourceRefs: control.sourceRefs },
          })),
        }),
      );
    }
    const decode = toolDecoders.get(toolName);
    if (!decode) throw invalid();
    return Runner.json(decode(wireArgs));
  } catch {
    throw invalid();
  }
};
