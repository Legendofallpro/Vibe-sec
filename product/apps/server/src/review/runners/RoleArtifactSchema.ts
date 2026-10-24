import * as C from "@t3tools/contracts";
import { Predicate } from "effect";
import * as Runner from "./ReviewRunner.ts";
import * as Tools from "./ReviewToolDefinitions.ts";

const unsupported = () =>
  Runner.error("SCHEMA_UNSUPPORTED", "The assigned review schema is unsupported.");
const object = (value: unknown): C.JsonObject => {
  if (!Predicate.isObject(value) || Array.isArray(value)) throw unsupported();
  return value as C.JsonObject;
};

/** Project exactly one branch of the original union, including its generated definitions. */
export const roleSchema = (role: C.ReviewRole, scannerTriage = false): C.JsonObject => {
  const document = Tools.inputSchema(C.RoleArtifact);
  if (!Array.isArray(document.anyOf)) throw unsupported();
  const selected = document.anyOf.find((entry) => {
    const branch = object(entry);
    const properties = object(branch.properties);
    const discriminant = object(properties.role);
    return (
      Array.isArray(discriminant.enum) &&
      discriminant.enum.length === 1 &&
      discriminant.enum[0] === role &&
      (role !== "investigation" || "candidateIds" in properties === scannerTriage)
    );
  });
  if (!selected) throw unsupported();
  return {
    ...object(selected),
    ...(document.$defs === undefined ? {} : { $defs: document.$defs }),
  };
};
