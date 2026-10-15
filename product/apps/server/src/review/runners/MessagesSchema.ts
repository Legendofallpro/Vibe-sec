import * as C from "@t3tools/contracts";
import { Predicate } from "effect";
import * as Runner from "./ReviewRunner.ts";
import * as Tools from "./ReviewTools.ts";

const unsupported = () =>
  Runner.error("SCHEMA_UNSUPPORTED", "The review schema is unsupported by the Messages adapter.");
const object = (value: unknown): C.JsonObject => {
  if (!Predicate.isObject(value) || Array.isArray(value)) throw unsupported();
  return value as C.JsonObject;
};
const pointer = (value: string) => value.replaceAll("~", "~0").replaceAll("/", "~1");
const bounds = new Set([
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "maxItems",
]);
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
  "minItems",
  ...bounds,
]);
const types = new Set(["object", "array", "string", "integer", "number", "boolean", "null"]);

/** Only documented validation bounds are weakened; original local decoding remains mandatory.
 * Limits apply across the four strict tools and assigned output schema in one request.
 * https://platform.claude.com/docs/en/build-with-claude/structured-outputs
 */
export const project = (schemas: ReadonlyArray<C.JsonObject>) => {
  if (schemas.length > 21) throw unsupported();
  let optional = 0;
  let unions = 0;
  return schemas.map((root) => {
    const removedConstraints: string[] = [];
    const definitions = root.$defs === undefined ? {} : object(root.$defs);
    const visiting = new Set<object>();
    const inspect = (
      value: unknown,
      path: string,
      references: ReadonlySet<string>,
      count: boolean,
      depth: number,
    ): C.JsonObject => {
      const node = object(value);
      if (depth > 128 || visiting.has(node)) throw unsupported();
      visiting.add(node);
      const result: Record<string, C.JsonObject[string]> = {};
      for (const [name, entry] of Object.entries(node)) {
        if (!keywords.has(name)) throw unsupported();
        if (bounds.has(name) || (name === "minItems" && entry !== 0 && entry !== 1)) {
          if (typeof entry !== "number" || !Number.isFinite(entry)) throw unsupported();
          if (!removedConstraints.includes(`${path}/${name}`))
            removedConstraints.push(`${path}/${name}`);
          continue;
        }
        if (name === "$ref") {
          if (
            typeof entry !== "string" ||
            !/^#\/\$defs\/[^/]+$/.test(entry) ||
            references.has(entry)
          )
            throw unsupported();
          const key = entry.slice(8).replaceAll("~1", "/").replaceAll("~0", "~");
          if (pointer(key) !== entry.slice(8) || !Object.hasOwn(definitions, key))
            throw unsupported();
          inspect(
            definitions[key],
            `#/$defs/${pointer(key)}`,
            new Set([...references, entry]),
            count,
            depth + 1,
          );
          result[name] = entry;
        } else if (name === "properties" || name === "$defs") {
          const entries = object(entry);
          result[name] = Object.fromEntries(
            Object.entries(entries).map(([key, child]) => [
              key,
              inspect(
                child,
                `${path}/${name}/${pointer(key)}`,
                references,
                count && name !== "$defs",
                depth + 1,
              ),
            ]),
          );
        } else if (name === "items") {
          result[name] = inspect(entry, `${path}/items`, references, count, depth + 1);
        } else if (name === "anyOf") {
          if (!Array.isArray(entry) || entry.length < 2) throw unsupported();
          if (count && ++unions > 16) throw unsupported();
          result[name] = entry.map((child, index) =>
            inspect(child, `${path}/anyOf/${index}`, references, count, depth + 1),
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
              (item) =>
                item !== null &&
                typeof item !== "string" &&
                typeof item !== "number" &&
                typeof item !== "boolean",
            )
          )
            throw unsupported();
          result[name] = entry;
        } else if (name === "const") {
          if (
            entry !== null &&
            typeof entry !== "string" &&
            typeof entry !== "number" &&
            typeof entry !== "boolean"
          )
            throw unsupported();
          result[name] = entry;
        } else if (name === "description" || name === "title") {
          if (typeof entry !== "string") throw unsupported();
          result[name] = entry;
        } else result[name] = entry;
      }
      if (
        node.$ref !== undefined &&
        Object.keys(node).some((key) => !["$ref", "$defs", "description", "title"].includes(key))
      )
        throw unsupported();
      if (node.type === "object") {
        const properties = object(node.properties);
        if (
          node.additionalProperties !== false ||
          !Array.isArray(node.required) ||
          node.required.some((key) => typeof key !== "string" || !Object.hasOwn(properties, key))
        )
          throw unsupported();
        if (count) optional += Object.keys(properties).length - node.required.length;
        if (optional > 24) throw unsupported();
      } else if (
        node.properties !== undefined ||
        node.required !== undefined ||
        node.additionalProperties !== undefined
      )
        throw unsupported();
      if (node.type === "array" && node.items === undefined) throw unsupported();
      if (node.type !== "array" && node.items !== undefined) throw unsupported();
      if (node.type === undefined && node.anyOf === undefined && node.$ref === undefined)
        throw unsupported();
      visiting.delete(node);
      return result;
    };
    return { schema: inspect(root, "#", new Set(), true, 0), removedConstraints };
  });
};

/** Project exactly one branch of the original union, including its generated definitions. */
export const roleSchema = (role: C.ReviewRole): C.JsonObject => {
  const document = Tools.inputSchema(C.RoleArtifact);
  if (!Array.isArray(document.anyOf)) throw unsupported();
  const selected = document.anyOf.find((entry) => {
    const branch = object(entry);
    const properties = object(branch.properties);
    const discriminant = object(properties.role);
    return (
      Array.isArray(discriminant.enum) &&
      discriminant.enum.length === 1 &&
      discriminant.enum[0] === role
    );
  });
  if (!selected) throw unsupported();
  return {
    ...object(selected),
    ...(document.$defs === undefined ? {} : { $defs: document.$defs }),
  };
};
