import type * as C from "@t3tools/contracts";

const groups: ReadonlyArray<{
  readonly disposition: C.CoverageDisposition;
  readonly label: string;
}> = [
  { disposition: "pending", label: "Pending" },
  { disposition: "in_progress", label: "In progress" },
  { disposition: "blocked", label: "Blocked" },
  { disposition: "unfinished", label: "Unfinished" },
  { disposition: "investigated", label: "Investigated" },
  { disposition: "not_applicable", label: "Not applicable" },
];

/**
 * Presents recorded ledger facts. `investigated` never becomes a safety claim here, and the
 * wording comes from the server so GUI and export cannot drift.
 */
export function SecurityCoverage({ coverage }: { coverage: C.SecurityCoverageView }) {
  return (
    <section aria-label="Security coverage">
      <h3>Security coverage</h3>
      <p>{coverage.methodStatement}</p>
      <p>{coverage.investigatedStatement}</p>
      <p>
        Unexamined attack classes:{" "}
        {coverage.unexaminedAttackClasses.map((name) => name.replaceAll("_", " ")).join(", ") ||
          "none recorded"}
        .
      </p>
      {coverage.units.length > 0 && coverage.closedReason && (
        <p>Recorded closure reason: {coverage.closedReason}.</p>
      )}
      {coverage.units.length === 0 && (
        <p>No security coverage units recorded; coverage was not established.</p>
      )}
      {groups.map(({ disposition, label }) => {
        const units = coverage.units.filter((unit) => unit.disposition === disposition);
        if (units.length === 0) return null;
        return (
          <div key={disposition}>
            <h4>
              {label} ({units.length})
            </h4>
            <ul>
              {units.map((unit) => (
                <li key={unit.id}>
                  <p>
                    {unit.surface} · {unit.boundary} · {unit.attackClass} · subsystem{" "}
                    {unit.subsystem}
                  </p>
                  {unit.blockers.length > 0 && <p>Blockers: {unit.blockers.join("; ")}</p>}
                  {unit.remainingWork.length > 0 && (
                    <p>Remaining work: {unit.remainingWork.join("; ")}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
