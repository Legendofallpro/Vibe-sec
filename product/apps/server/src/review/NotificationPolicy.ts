import type { JsonObject } from "@t3tools/contracts";
import { Schema } from "effect";
import { FindingNotification } from "../../../../packages/contracts/src/review/freshness.ts";

const decode = Schema.decodeUnknownOption(FindingNotification);
const support = (state: FindingNotification["evidenceState"]) => {
  switch (state) {
    case "Supported by source evidence":
      return 1;
    case "Reproduced regression":
    case "Reproduced requirement violation":
    case "Observed loss of test protection":
      return 2;
    default:
      return 0;
  }
};
const severity = { unknown: 0, info: 1, low: 2, medium: 3, high: 4, critical: 5 };
export const select = (
  previous: JsonObject | null,
  current: JsonObject,
): {
  notify: boolean;
  reason: "new" | "worse" | "evidence" | "unchanged";
} => {
  const now = decode(current);
  if (
    now._tag === "None" ||
    now.value.dismissed ||
    now.value.applicability !== "current" ||
    !support(now.value.evidenceState)
  )
    return { notify: false, reason: "unchanged" };
  const before = previous === null ? null : decode(previous);
  if (!before || before._tag === "None") return { notify: true, reason: "new" };
  // Dismissal persists across repeated results; re-enabling alone is not new evidence.
  if (before.value.dismissed) return { notify: false, reason: "unchanged" };
  if (!support(before.value.evidenceState)) return { notify: true, reason: "new" };
  if (severity[now.value.severity] > severity[before.value.severity])
    return { notify: true, reason: "worse" };
  if (
    support(now.value.evidenceState) > support(before.value.evidenceState) ||
    (now.value.evidenceDigest !== null && now.value.evidenceDigest !== before.value.evidenceDigest)
  )
    return { notify: true, reason: "evidence" };
  return { notify: false, reason: "unchanged" };
};
