import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import * as Key from "./ReviewCapabilityKey.ts";

/** Retained live-shaped rows are producer claims; this read never executes or creates one. */
export const project = (
  key: C.CapabilityKey,
  declared: ReturnType<typeof Key.declaration>,
  records: ReadonlyArray<C.CapabilityRecord>,
): C.PublicCapabilityInspection => {
  const ordered = [...records].sort((a, b) =>
    a.recordedAt < b.recordedAt
      ? -1
      : a.recordedAt > b.recordedAt
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
  const live = ordered.findLast((record) => record.source === "live");
  const complete =
    live?.outcome === "passed" &&
    live.evidenceArtifactIds.length > 0 &&
    declared.advertised.every((name) => live.observed.includes(name));
  const status =
    live?.outcome === "passed"
      ? complete
        ? "validated"
        : "unverified"
      : live?.outcome === "failed"
        ? "failed"
        : live?.outcome === "unsupported"
          ? "unsupported"
          : "unverified";
  return {
    keyDigest: Key.keyDigest(key),
    status,
    advertised: C.CapabilityName.literals.filter(
      (name) =>
        declared.advertised.includes(name) ||
        ordered.some((record) => record.advertised.includes(name)),
    ),
    observed:
      live && (complete || status === "failed" || status === "unsupported") ? live.observed : [],
    checkedAt: complete && live ? live.recordedAt : null,
    recordIds: ordered.map((record) => record.id),
    limitations: C.CapabilityLimitation.literals.filter(
      (name) =>
        declared.limitations.includes(name) ||
        ordered.some((record) => record.limitations.includes(name)) ||
        (name === "capability-evidence-incomplete" && live?.outcome === "passed" && !complete),
    ),
    records: ordered.map(({ id, source, outcome, recordedAt }) => ({
      id,
      source,
      outcome,
      recordedAt,
    })),
  };
};
