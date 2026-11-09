import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Schema } from "effect";
import * as Messages from "./MessagesSchema.ts";
import * as Tools from "./ReviewToolDefinitions.ts";

it("security_proposal_is_adapter_compatible_and_current_tools_are_unchanged", () => {
  expect(Tools.toolDefinitionsFor(false).map((tool) => tool.name)).toEqual(
    Tools.toolDefinitions.map((tool) => tool.name),
  );
  expect(Tools.toolDefinitionsFor(true).map((tool) => tool.name)).toContain("security_propose");

  for (const role of ["discovery", "investigation", "challenge", "reporting"] as const) {
    const schemas = [
      ...Tools.toolDefinitionsFor(true).map((tool) => Tools.inputSchema(tool.schema)),
      Messages.roleSchema(role, false),
    ];
    expect(() => Messages.project(schemas), role).not.toThrow();
  }

  const decode = Schema.decodeUnknownSync(C.SecurityProposal, { onExcessProperty: "error" });
  const hypothesis = {
    actor: "non-owner",
    resource: "note",
    violatedRule: "Only owners read notes",
    necessaryConditions: [],
    strongestPreventingControl: null,
    supportedOutcome: "unresolved" as const,
    coverageUnitIds: [],
  };
  expect(decode({ coverageUpdates: [], hypotheses: [hypothesis] })).toEqual({
    coverageUpdates: [],
    hypotheses: [hypothesis],
  });
  const { actor: _actor, ...withoutActor } = hypothesis;
  expect(() => decode({ coverageUpdates: [], hypotheses: [withoutActor] })).toThrow();
});
