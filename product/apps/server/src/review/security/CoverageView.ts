import * as C from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const decodeCoverageView = Schema.decodeUnknownSync(C.SecurityCoverageView);

export interface SecurityCoverageFacts {
  readonly reviewId: C.ReviewId;
  readonly method: typeof C.SecurityMethod.Type;
  readonly units: ReadonlyArray<C.CoverageUnit>;
  readonly closedReason: C.SecurityCoverageClosedReason | null;
  readonly events: ReadonlyArray<C.ReviewEvent>;
}

/** Plan-time unavailable classes are recorded on `security.planned`; fixed companions stay listed. */
const plannedUnavailableProfiles = (events: ReadonlyArray<C.ReviewEvent>) =>
  events
    .filter((event) => event.type === "security.planned")
    .flatMap((event) => {
      const profiles = event.payload.unavailableProfiles;
      return Array.isArray(profiles)
        ? profiles.filter(
            (profile): profile is string =>
              typeof profile === "string" && profile.trim().length > 0,
          )
        : [];
    });

/**
 * Builds the one coverage view shared by the export and the authenticated read route.
 * It copies recorded ledger facts only; it never derives an evidence or safety label.
 */
export const securityCoverageView = (facts: SecurityCoverageFacts): C.SecurityCoverageView =>
  decodeCoverageView({
    schemaVersion: 1,
    reviewId: facts.reviewId,
    method: facts.method,
    methodStatement:
      facts.method === "adapted"
        ? C.adaptedSecurityMethodStatement
        : "This review did not use the adapted security method; security coverage units are not recorded.",
    investigatedStatement: C.investigatedSecurityCoverageStatement,
    unexaminedAttackClasses: [
      ...new Set([
        ...C.UnexaminedSecurityAttackClasses,
        ...plannedUnavailableProfiles(facts.events),
      ]),
    ],
    closedReason: facts.closedReason,
    units: facts.units.map((unit) => ({
      id: unit.id,
      surface: unit.surface,
      boundary: unit.boundary,
      subsystem: unit.subsystem,
      attackClass: unit.attackClass,
      disposition: unit.disposition,
      blockers: unit.blockers,
      remainingWork: unit.remainingWork,
    })),
  });
