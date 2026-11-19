import * as NodeUtil from "node:util";
import * as C from "@t3tools/contracts";
import { Predicate } from "effect";
import * as Runner from "./ReviewRunner.ts";
import * as Definitions from "./ReviewToolDefinitions.ts";
import { roleSchema } from "./RoleArtifactSchema.ts";

export { roleSchema } from "./RoleArtifactSchema.ts";

const unsupported = () =>
  Runner.error(
    "SCHEMA_UNSUPPORTED",
    "The review schema is unsupported by the strict Chat adapter.",
  );
const object = (value: unknown): C.JsonObject => {
  if (!Predicate.isObject(value) || Array.isArray(value)) throw unsupported();
  return value as C.JsonObject;
};
const pointer = (value: string) => value.replaceAll("~", "~0").replaceAll("/", "~1");
const keywords = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "anyOf",
  "enum",
  "const",
  "$defs",
  "$ref",
  "description",
  "title",
  "minimum",
  "maximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
]);
const types = new Set(["object", "array", "string", "integer", "number", "boolean", "null"]);
const bounds = new Set([
  "minimum",
  "maximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
]);

/** Only the reviewed source optional shapes. Generated nullable JSON is not source semantics. */
const optionalShapes = () => {
  const discovery = object(roleSchema("discovery").properties);
  const candidates = object(object(discovery.candidates).items);
  const anchor = object(candidates.properties).semanticLocation;
  const investigation = object(roleSchema("investigation").properties);
  const challenge = object(roleSchema("challenge").properties);
  const semantic = object(challenge.semanticAssessment);
  if (!Array.isArray(semantic.anyOf)) throw unsupported();
  const assessment = semantic.anyOf.find((node) => object(node).type === "object");
  const controls = object(object(assessment).properties).controls;
  const objections = object(challenge.objections);
  const objection = object(object(objections.items).properties);
  return new Map<string, C.JsonObject[string]>([
    ["discovery:/candidates/*/semanticLocation", anchor!],
    ["undefined:/semanticLocation", anchor!],
    ["investigation:/impactAssessment", investigation.impactAssessment!],
    ["challenge:/semanticAssessment", challenge.semanticAssessment!],
    ["challenge:/semanticAssessment/controls", controls!],
    ["challenge:/narrowedClaim", challenge.narrowedClaim!],
    ["challenge:/objections/*/classification", objection.classification!],
  ]);
};

// Only the exact code-owned security proposal may omit optional cross-run reuse hints.
// Absence keeps engine interpretation conservative; required fields retain their original grammar.
const omitSecurityOptionals = (value: unknown): C.JsonObject => {
  const node = object(value);
  const result: Record<string, C.JsonObject[string]> = { ...node };
  if (node.type === "object" && node.properties !== undefined) {
    const required = new Set(Array.isArray(node.required) ? node.required : []);
    result.properties = Object.fromEntries(
      Object.entries(object(node.properties))
        .filter(([key]) => required.has(key))
        .map(([key, child]) => [key, omitSecurityOptionals(child)]),
    );
  }
  if (node.items !== undefined) result.items = omitSecurityOptionals(node.items);
  if (Array.isArray(node.anyOf)) result.anyOf = node.anyOf.map(omitSecurityOptionals);
  return result;
};

/** Strict wire schema only; original Effect decoding and registered evidence checks remain authoritative.
 * Bounds are preserved for this dialect (fine-tuned model subsets are not declared supported).
 * Documented per-schema limits: 5000 properties, 10 nesting levels, 120000 name/enum/const chars,
 * 1000 enum values, and 15000 chars for string enums over 250 values.
 * https://developers.openai.com/api/docs/guides/structured-outputs
 */
export const project = (schemas: ReadonlyArray<C.JsonObject>) => {
  const known = optionalShapes();
  const security = Definitions.inputSchema(C.SecurityProposal);
  return schemas.map((supplied) => {
    const root = NodeUtil.isDeepStrictEqual(supplied, security)
      ? omitSecurityOptionals(supplied)
      : supplied;
    const definitions = root.$defs === undefined ? {} : object(root.$defs);
    const rootProperties = root.type === "object" ? object(root.properties) : {};
    const roleValue =
      rootProperties.role === undefined ? undefined : object(rootProperties.role).enum;
    const role = Array.isArray(roleValue) && roleValue.length === 1 ? roleValue[0] : undefined;
    const omissionPaths: string[] = [];
    let propertiesCount = 0;
    let stringSize = 0;
    let enumCount = 0;
    const visiting = new Set<object>();
    const inspect = (
      value: unknown,
      path: string,
      dataPath: string,
      refs: ReadonlySet<string>,
      depth: number,
      count: boolean,
    ): C.JsonObject => {
      const node = object(value);
      // Bound application grammar recursion independently of provider container nesting.
      if (visiting.has(node) || visiting.size >= 128) throw unsupported();
      visiting.add(node);
      const objectDepth = depth + (node.type === "object" || node.type === "array" ? 1 : 0);
      if (objectDepth > 10) throw unsupported();
      const result: Record<string, C.JsonObject[string]> = {};
      for (const [name, entry] of Object.entries(node)) {
        if (!keywords.has(name)) throw unsupported();
        if (name === "$ref") {
          if (typeof entry !== "string" || !/^#\/\$defs\/[^/]+$/.test(entry) || refs.has(entry))
            throw unsupported();
          const key = entry.slice(8).replaceAll("~1", "/").replaceAll("~0", "~");
          if (pointer(key) !== entry.slice(8) || !Object.hasOwn(definitions, key))
            throw unsupported();
          inspect(
            definitions[key],
            `#/$defs/${pointer(key)}`,
            dataPath,
            new Set([...refs, entry]),
            objectDepth,
            false,
          );
          result[name] = entry;
        } else if (name === "properties" || name === "$defs") {
          const entries = object(entry);
          if (count) {
            stringSize += Object.keys(entries).join("").length;
            if (name === "properties") propertiesCount += Object.keys(entries).length;
          }
          result[name] = Object.fromEntries(
            Object.entries(entries).map(([key, child]) => [
              key,
              inspect(
                child,
                `${path}/${name}/${pointer(key)}`,
                name === "properties" ? `${dataPath}/${pointer(key)}` : "@definition",
                refs,
                name === "$defs" ? 0 : objectDepth,
                count,
              ),
            ]),
          );
        } else if (name === "items") {
          result[name] = inspect(entry, `${path}/items`, `${dataPath}/*`, refs, objectDepth, count);
        } else if (name === "anyOf") {
          if (!Array.isArray(entry) || entry.length < 2) throw unsupported();
          result[name] = entry.map((child, index) =>
            inspect(child, `${path}/anyOf/${index}`, dataPath, refs, objectDepth, count),
          );
        } else if (name === "type") {
          if (typeof entry !== "string" || !types.has(entry)) throw unsupported();
          result[name] = entry;
        } else if (name === "required") {
          if (
            !Array.isArray(entry) ||
            entry.some((key) => typeof key !== "string") ||
            new Set(entry).size !== entry.length
          )
            throw unsupported();
          result[name] = entry;
        } else if (name === "additionalProperties") {
          if (entry !== false) throw unsupported();
          result[name] = entry;
        } else if (name === "enum") {
          if (
            !Array.isArray(entry) ||
            !entry.length ||
            entry.some(
              (item) => item !== null && !["string", "number", "boolean"].includes(typeof item),
            )
          )
            throw unsupported();
          const size = entry.filter((item) => typeof item === "string").join("").length;
          if (entry.length > 250 && size > 15000) throw unsupported();
          if (count) {
            enumCount += entry.length;
            stringSize += size;
          }
          result[name] = entry;
        } else if (name === "const") {
          if (entry !== null && !["string", "number", "boolean"].includes(typeof entry))
            throw unsupported();
          if (count && typeof entry === "string") stringSize += entry.length;
          result[name] = entry;
        } else if (bounds.has(name)) {
          if (
            typeof entry !== "number" ||
            !Number.isFinite(entry) ||
            ((name.endsWith("Length") || name.endsWith("Items")) &&
              (!Number.isSafeInteger(entry) || entry < 0)) ||
            (name === "multipleOf" && entry <= 0)
          )
            throw unsupported();
          result[name] = entry;
        } else {
          if (typeof entry !== "string") throw unsupported();
          result[name] = entry;
        }
      }
      if (propertiesCount > 5000 || stringSize > 120000 || enumCount > 1000) throw unsupported();
      if (
        node.$ref !== undefined &&
        Object.keys(node).some((key) => !["$ref", "$defs", "description", "title"].includes(key))
      )
        throw unsupported();
      if (node.type === "object") {
        const fields = object(node.properties);
        if (
          node.additionalProperties !== false ||
          !Array.isArray(node.required) ||
          node.required.some((key) => typeof key !== "string" || !Object.hasOwn(fields, key))
        )
          throw unsupported();
        for (const key of Object.keys(fields)) {
          if (node.required.includes(key)) continue;
          const location = `${dataPath}/${pointer(key)}`;
          const expected = known.get(`${String(role)}:${location}`);
          if (expected === undefined || !NodeUtil.isDeepStrictEqual(fields[key], expected))
            throw unsupported();
          if (location === "/semanticAssessment/controls" && !omissionPaths.includes(location))
            omissionPaths.push(location);
        }
        result.required = Object.keys(fields);
      } else if (
        node.properties !== undefined ||
        node.required !== undefined ||
        node.additionalProperties !== undefined
      )
        throw unsupported();
      if ((node.type === "array") !== (node.items !== undefined)) throw unsupported();
      if (node.type === undefined && node.anyOf === undefined && node.$ref === undefined)
        throw unsupported();
      visiting.delete(node);
      return result;
    };
    if (root.type !== "object" || root.anyOf !== undefined || root.$ref !== undefined)
      throw unsupported();
    return {
      schema: inspect(root, "#", "", new Set(), 0, true),
      omissionPaths,
      removedConstraints: [] as readonly string[],
      mappingVersion: 1 as const,
    };
  });
};

/** Version 1 translates this exact reviewed wire omission marker only; never tool arguments. */
export const mapArtifact = (value: C.JsonObject, role: C.ReviewRole): C.JsonObject => {
  if (role !== "challenge" || value.role !== "challenge") return value;
  const assessment = value.semanticAssessment;
  if (!Predicate.isObject(assessment) || Array.isArray(assessment) || assessment.controls !== null)
    return value;
  const { controls: _omission, ...rest } = assessment as C.JsonObject;
  return { ...value, semanticAssessment: rest };
};
