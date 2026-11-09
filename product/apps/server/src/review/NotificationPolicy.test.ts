import { expect, it } from "@effect/vitest";
import { select } from "./NotificationPolicy.ts";
const current = {
  applicability: "current",
  dismissed: false,
  severity: "high",
  evidenceState: "Supported by source evidence",
  evidenceDigest: "source-content",
} as const;
it("repeated_finding_does_not_notify", () => {
  expect(
    select(current, { ...current, line: 80, title: "New wording", observationIds: ["new-id"] }),
  ).toEqual({ notify: false, reason: "unchanged" });
});
it("only material supported changes notify", () => {
  expect(select(null, current)).toEqual({ notify: true, reason: "new" });
  expect(select(current, { ...current, severity: "critical" })).toEqual({
    notify: true,
    reason: "worse",
  });
  expect(select(current, { ...current, evidenceState: "Reproduced regression" })).toEqual({
    notify: true,
    reason: "evidence",
  });
  expect(select(current, { ...current, evidenceDigest: "different-content" })).toEqual({
    notify: true,
    reason: "evidence",
  });
  for (const change of [
    { applicability: "historical" },
    { applicability: "unknown" },
    { dismissed: true },
    { evidenceState: "Contradicted" },
    { evidenceState: "Inconclusive" },
  ])
    expect(select(null, { ...current, ...change })).toEqual({ notify: false, reason: "unchanged" });
});
it("a previously unsupported finding is new when supported", () => {
  expect(select({ ...current, evidenceState: "Inconclusive" }, current)).toEqual({
    notify: true,
    reason: "new",
  });
});

it("dismissal suppresses repeated results independently of the prior verdict", () => {
  for (const evidenceState of ["Inconclusive", "Contradicted", "Supported by source evidence"]) {
    expect(
      select(
        { ...current, dismissed: true, evidenceState },
        {
          ...current,
          severity: "critical",
          evidenceDigest: "new-support",
        },
      ),
    ).toEqual({ notify: false, reason: "unchanged" });
  }
});
