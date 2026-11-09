import type * as C from "@t3tools/contracts";

const kindCopy: Record<C.ProtectionKind, { readonly label: string; readonly statement: string }> = {
  current_defect: {
    label: "Current defect",
    statement:
      "A recorded test-only intervention exposed the same defect in the submitted production code.",
  },
  protection_only: {
    label: "Protection-only loss",
    statement:
      "The submitted production code is correct under the recorded scenario, but the changed checks no longer detect the independently established violating production variant.",
  },
  inconclusive: {
    label: "Inconclusive",
    statement:
      "No bounded intervention established a current defect or an observed loss of test protection. This is not evidence that protection was retained.",
  },
};

/**
 * Presents the specialist's recorded comparison. The kind is a bounded observation, not a
 * global minimality proof, and the evidence state of the finding stays the engine's decision.
 */
export function ProtectionEvidence({ protection }: { protection: C.ProtectionAssessment }) {
  const copy = kindCopy[protection.kind];
  return (
    <section aria-label="Protection evidence">
      <h6>{copy.label}</h6>
      <p>{copy.statement}</p>
      <p>Scenario: {protection.scenario}</p>
      <p>
        Requirements:{" "}
        {protection.requirementIds.length === 0
          ? "none recorded"
          : protection.requirementIds.join(", ")}
      </p>
      <p>Linked observations</p>
      {protection.observationIds.length === 0 ? (
        <p>No observations were recorded.</p>
      ) : (
        <ul>
          {protection.observationIds.map((id) => (
            <li key={id}>{id}</li>
          ))}
        </ul>
      )}
      <p>Intervention artifacts</p>
      {protection.interventionArtifactIds.length === 0 ? (
        <p>No intervention artifacts were recorded.</p>
      ) : (
        <ul>
          {protection.interventionArtifactIds.map((id) => (
            <li key={id}>{id}</li>
          ))}
        </ul>
      )}
      <p>Limitations</p>
      <ul>
        {protection.limitations.map((limitation) => (
          <li key={limitation}>{limitation}</li>
        ))}
      </ul>
      <p aria-label="Protection limitation">
        One bounded observed comparison is not a global minimality proof.
      </p>
    </section>
  );
}
