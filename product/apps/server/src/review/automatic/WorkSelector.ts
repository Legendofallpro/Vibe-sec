import * as C from "@t3tools/contracts";
import { Context, Layer } from "effect";

const MAX_PATHS = 256;
const fileIdentity = (file: C.SnapshotFile) => `${file.digest}:${file.mode}:${file.kind}`;

/**
 * Compare snapshots, not raw event counts. A save with identical contents selects nothing,
 * while a removed path or a changed requirement/base remains a reason to investigate.
 */
export const select = (
  previous: C.SourceSnapshot | null,
  current: C.SourceSnapshot,
  reason: C.MonitorReason,
): C.MonitorSelection => {
  const paths = new Set<string>();
  const reasons = new Set<string>([reason]);
  if (previous === null) {
    for (const file of current.files) paths.add(file.path);
    reasons.add("initial-capture");
  } else {
    const before = new Map(previous.files.map((file) => [file.path, file]));
    const after = new Map(current.files.map((file) => [file.path, file]));
    for (const file of current.files) {
      const old = before.get(file.path);
      if (!old || fileIdentity(old) !== fileIdentity(file)) {
        paths.add(file.path);
        reasons.add("source-changed");
      }
    }
    for (const file of previous.files)
      if (!after.has(file.path)) {
        paths.add(file.path);
        reasons.add("removed-source");
      }
    if (previous.requirementsDigest !== current.requirementsDigest)
      reasons.add("requirements-changed");
    if (previous.configDigest !== current.configDigest) reasons.add("configuration-changed");
    if (previous.baseCommit !== current.baseCommit) reasons.add("base-changed");
  }
  if (paths.size === 0) reasons.add("no-meaningful-change");
  const bounded = [...paths].sort();
  if (bounded.length > MAX_PATHS) {
    bounded.length = MAX_PATHS;
    reasons.add("selection-truncated");
  }
  return {
    paths: bounded,
    reasons: [...reasons].sort(),
    // A file event alone is not authority for a full review; it needs an actual path change.
    runDiscovery: previous === null || reason !== "files" || bounded.length > 0,
  };
};

export class WorkSelector extends Context.Service<
  WorkSelector,
  {
    readonly select: (
      previous: C.SourceSnapshot | null,
      current: C.SourceSnapshot,
      reason: C.MonitorReason,
    ) => C.MonitorSelection;
  }
>()("t3/review/automatic/WorkSelector") {}

export const layer = Layer.succeed(WorkSelector, WorkSelector.of({ select }));
