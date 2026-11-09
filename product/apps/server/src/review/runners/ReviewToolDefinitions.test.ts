import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Definitions from "./ReviewToolDefinitions.ts";

const decodeFinding = Schema.decodeUnknownSync(Definitions.FindingProposal, {
  onExcessProperty: "error",
});
it("finding submission retains a semantic anchor without using a line as identity", () => {
  const proposal = {
    type: "production_defect",
    claim: "Claim",
    conditions: "Empty input",
    expected: "Reject",
    path: "src.ts",
    line: 1,
    requirementIds: [],
    sourceArtifactIds: ["source-1"],
    semanticLocation: "parse/input-validation",
  };
  expect(decodeFinding(proposal).semanticLocation).toBe("parse/input-validation");
  expect(decodeFinding({ ...proposal, line: 90 }).semanticLocation).toBe("parse/input-validation");
  const { semanticLocation: _anchor, ...legacy } = proposal;
  expect(decodeFinding(legacy)).toEqual(legacy);
  expect(() => decodeFinding({ ...proposal, semanticLocation: "" })).toThrow();
});
