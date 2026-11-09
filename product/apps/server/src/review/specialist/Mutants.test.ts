import { expect, it } from "@effect/vitest";
import * as Result from "../worker/VitestResult.ts";
import * as Mutants from "./Mutants.ts";

const production = `export const readNote = ({ note, user }) => {
  if (note.owner !== user) return { status: 403 };
  if (!note) return { status: 404 };
  return { status: 200, body: note.text };
};
`;

it("mutants_are_deterministic_and_bounded", () => {
  const first = Mutants.generate({ path: "src/app.ts", text: production });
  const second = Mutants.generate({ path: "src/app.ts", text: production });
  expect(first).toEqual(second);
  expect(first.length).toBeGreaterThan(0);
  expect(first.length).toBeLessThanOrEqual(8);
  expect(new Set(first.map((mutant) => mutant.digest)).size).toBe(first.length);
  for (const mutant of first) {
    expect(mutant.digest).toBe(Result.digest(mutant.text));
    expect(Mutants.apply(production, mutant.operator, mutant.line)).toBe(mutant.text);
  }
});

it("guard_removal_mutant_is_generated", () => {
  const mutants = Mutants.generate({ path: "src/app.ts", text: production });
  const removal = mutants.find((mutant) => mutant.operator === "remove_guard");
  expect(removal).toBeDefined();
  expect(removal?.line).toBe(2);
  expect(removal?.text).not.toContain("if (note.owner !== user) return { status: 403 };");
  expect(removal?.text).toContain("return { status: 200, body: note.text };");
});

it("no_mutants_for_unparseable_or_non_code_file", () => {
  expect(Mutants.generate({ path: "README.md", text: production })).toEqual([]);
  expect(Mutants.generate({ path: "src/app.ts", text: "\0not source" })).toEqual([]);
  expect(Mutants.generate({ path: "src/app.ts", text: "const answer = 42;\n" })).toEqual([]);
});
