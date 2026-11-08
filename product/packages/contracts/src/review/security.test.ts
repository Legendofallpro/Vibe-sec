import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Security from "./security.ts";

const encodeContext = Schema.encodeSync(Security.SecurityContext);
const entry = (id: string, summary = "Ownership boundary") => ({
  id,
  kind: "trust_boundary",
  summary,
  basis: "assumption",
  sourceRefs: [],
});
const context = (entries: unknown[]) => ({
  id: "context",
  snapshotId: "snapshot",
  sourceVersion: "head",
  producerTaskId: "discovery",
  entries,
  omitted: ["already-omitted"],
});

it("context_entry_without_source_is_assumption", () => {
  const decode = Schema.decodeUnknownSync(Security.SecurityContextEntry);
  expect(decode(entry("a")).basis).toBe("assumption");
  for (const basis of ["observation", "interpretation"]) {
    expect(() => decode({ ...entry("a"), basis })).toThrow();
    expect(
      decode({
        ...entry("a"),
        basis,
        sourceRefs: [{ artifactId: "source", path: "route.ts", startLine: 1, endLine: 4 }],
      }).basis,
    ).toBe(basis);
  }
});

it("context_over_limit_is_omitted_not_truncated", () => {
  const decode = Schema.decodeUnknownSync(Security.SecurityContext);
  const entries = Array.from({ length: Security.SECURITY_CONTEXT_MAX_ENTRIES + 2 }, (_, i) =>
    entry(`e${i}`),
  );
  const admitted = decode(context(entries));
  expect(admitted.entries).toEqual(entries.slice(0, Security.SECURITY_CONTEXT_MAX_ENTRIES));
  expect(admitted.omitted).toEqual([
    "already-omitted",
    ...entries.slice(Security.SECURITY_CONTEXT_MAX_ENTRIES).map((e) => e.id),
  ]);
  const huge = entry("huge", "🦊".repeat(Security.SECURITY_CONTEXT_MAX_BYTES));
  const bytes = decode(context([entry("first"), huge, entry("last")]));
  expect(bytes.entries).toEqual([entry("first"), entry("last")]);
  expect(bytes.omitted).toEqual(["already-omitted", "huge"]);
  expect(decode(encodeContext(bytes))).toEqual(bytes);
});

it("hypothesis_without_actor_resource_rule_is_rejected", () => {
  const valid = {
    actor: "non-owner",
    resource: "note",
    violatedRule: "Only owners read notes",
    necessaryConditions: [],
    strongestPreventingControl: null,
    supportedOutcome: "unresolved",
    coverageUnitIds: [],
  };
  const decode = Schema.decodeUnknownSync(Security.SecurityHypothesis);
  expect(decode(valid)).toEqual(valid);
  for (const field of ["actor", "resource", "violatedRule"]) {
    for (const value of [undefined, "", "  "])
      expect(() => decode({ ...valid, [field]: value })).toThrow();
  }
});

it("context_byte_limit_counts_utf8_and_accumulated_entries", () => {
  const decode = Schema.decodeUnknownSync(Security.SecurityContext);
  const entries = [entry("a", "🦊".repeat(5000)), entry("b", "🦊".repeat(5000)), entry("c")];
  const admitted = decode(context(entries));
  expect(admitted.entries).toEqual([entries[0], entries[2]]);
  expect(admitted.omitted).toEqual(["already-omitted", "b"]);
  expect(new TextEncoder().encode(JSON.stringify(admitted.entries)).byteLength).toBeLessThanOrEqual(
    Security.SECURITY_CONTEXT_MAX_BYTES,
  );
});

it("coverage_checks_require_a_producing_task_and_cannot_be_scanner_leads", () => {
  const decode = Schema.decodeUnknownSync(Security.CoverageCheck);
  const check = {
    id: "check",
    kind: "source_assessment",
    summary: "Traced access path",
    sourceRefs: [],
    evidenceRefs: [],
    producerTaskId: "task",
  };
  expect(decode(check)).toEqual(check);
  expect(() => decode({ ...check, producerTaskId: "" })).toThrow();
  expect(() => decode({ ...check, producerTaskId: undefined })).toThrow();
  expect(() => decode({ ...check, kind: "scanner_lead" })).toThrow();
});
