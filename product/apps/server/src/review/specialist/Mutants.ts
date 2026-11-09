import * as C from "@t3tools/contracts";
import * as Result from "../worker/VitestResult.ts";

/** A bounded search never emits more than eight single-site production mutants. */
export const MAX_MUTANTS = 8;

export const MUTATION_OPERATORS = ["remove_guard", "negate_condition", "flip_comparison"] as const;
export type MutationOperator = (typeof MUTATION_OPERATORS)[number];

export interface Mutant {
  readonly path: string;
  readonly operator: MutationOperator;
  readonly line: number;
  /** Digest of the complete mutated file text. */
  readonly digest: string;
  readonly text: string;
}

const codePath = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const testPath = /\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/;
const guard = /^\s*if\s*\([^;]*\)\s*return\b[^;]*;\s*$/;

/** Only JavaScript/TypeScript production files are considered for engine-derived mutants. */
export const isMutablePath = (path: string) => codePath.test(path) && !testPath.test(path);

const scan = (line: string, visit: (index: number) => number | null): number | null => {
  let quote: string | null = null;
  for (let index = 0; index < line.length; index++) {
    const character = line[index]!;
    if (quote !== null) {
      if (character === "\\") index++;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === "/" && line[index + 1] === "/") return null;
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    const found = visit(index);
    if (found !== null) return found;
  }
  return null;
};

const ifOpen = (line: string): number | null =>
  scan(line, (index) => {
    if (line.startsWith("if", index) && !/[A-Za-z0-9_$]/.test(line[index - 1] ?? "")) {
      const after = line.slice(index + 2);
      const paren = after.search(/^\s*\(/);
      if (paren !== 0) return null;
      return index + 2 + after.indexOf("(");
    }
    return null;
  });

const matchingParen = (line: string, open: number): number => {
  let depth = 0;
  let quote: string | null = null;
  for (let index = open; index < line.length; index++) {
    const character = line[index]!;
    if (quote !== null) {
      if (character === "\\") index++;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") quote = character;
    else if (character === "(") depth++;
    else if (character === ")" && --depth === 0) return index;
  }
  return -1;
};

const negateCondition = (line: string): string | null => {
  const open = ifOpen(line);
  if (open === null) return null;
  const close = matchingParen(line, open);
  if (close < 0) return null;
  const condition = line.slice(open + 1, close);
  if (condition.trim().length === 0) return null;
  return `${line.slice(0, open + 1)}!(${condition})${line.slice(close)}`;
};

const flipComparison = (line: string): string | null =>
  (() => {
    const found = scan(line, (index) => {
      if (line.startsWith("!==", index)) return index;
      if (line.startsWith("===", index)) return index;
      return null;
    });
    if (found === null) return null;
    return line.startsWith("!==", found)
      ? `${line.slice(0, found)}===${line.slice(found + 3)}`
      : `${line.slice(0, found)}!==${line.slice(found + 3)}`;
  })();

const applyLine = (
  lines: ReadonlyArray<string>,
  index: number,
  operator: MutationOperator,
): string | null => {
  const line = lines[index];
  if (line === undefined) return null;
  if (operator === "remove_guard") {
    if (!guard.test(line)) return null;
    return [...lines.slice(0, index), ...lines.slice(index + 1)].join("\n");
  }
  const changed = operator === "negate_condition" ? negateCondition(line) : flipComparison(line);
  if (changed === null || changed === line) return null;
  return [...lines.slice(0, index), changed, ...lines.slice(index + 1)].join("\n");
};

/** Re-derive one named mutant from recorded text; the worker independently verifies the digest. */
export const apply = (
  text: string,
  operator: C.ProductionMutationOperator,
  line: number,
): string | null => {
  if (!Number.isInteger(line) || line < 1) return null;
  return applyLine(text.split("\n"), line - 1, operator);
};

/**
 * Deterministic single-site mutants of one recorded production file. Lines are visited in order
 * and operators in a fixed order, so identical recorded text always yields identical mutants.
 */
export const generate = (file: {
  readonly path: string;
  readonly text: string;
}): ReadonlyArray<Mutant> => {
  if (!isMutablePath(file.path) || file.text.includes("\0")) return [];
  if (Buffer.byteLength(file.text) > 65536) return [];
  const lines = file.text.split("\n");
  const mutants: Mutant[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < lines.length && mutants.length < MAX_MUTANTS; index++)
    for (const operator of MUTATION_OPERATORS) {
      const text = applyLine(lines, index, operator);
      if (text === null || text === file.text) continue;
      const digest = Result.digest(text);
      if (seen.has(digest)) continue;
      seen.add(digest);
      mutants.push({ path: file.path, operator, line: index + 1, digest, text });
      if (mutants.length === MAX_MUTANTS) break;
    }
  return mutants;
};
