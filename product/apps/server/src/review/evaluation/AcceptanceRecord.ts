/** A1–A21 are the only acceptance checks in the review validation plan. */
export const ACCEPTANCE_CHECK_IDS = [
  "A1",
  "A2",
  "A3",
  "A4",
  "A5",
  "A6",
  "A7",
  "A8",
  "A9",
  "A10",
  "A11",
  "A12",
  "A13",
  "A14",
  "A15",
  "A16",
  "A17",
  "A18",
  "A19",
  "A20",
  "A21",
] as const;
export type CheckId = (typeof ACCEPTANCE_CHECK_IDS)[number];
export const isCheckId = (id: string): id is CheckId =>
  (ACCEPTANCE_CHECK_IDS as ReadonlyArray<string>).includes(id);

export const ACCEPTANCE_STATUSES = ["passed", "failed", "unavailable", "inconclusive"] as const;
export type AcceptanceStatus = (typeof ACCEPTANCE_STATUSES)[number];
export const isAcceptanceStatus = (status: string): status is AcceptanceStatus =>
  (ACCEPTANCE_STATUSES as ReadonlyArray<string>).includes(status);

/**
 * Checks that must pass before a support claim may be described as validated. The claims stay
 * separate: functional behavior, provider connections, security boundaries and evidence quality
 * answer different questions, and a release needs all of them.
 */
export const SUPPORT_REQUIREMENTS = {
  functional: ["A1", "A2", "A9", "A14", "A15", "A16"],
  provider: ["A3", "A4", "A5", "A6"],
  boundary: ["A7", "A8", "A19"],
  quality: ["A10", "A11", "A12", "A13", "A17", "A18", "A20", "A21"],
  release: ACCEPTANCE_CHECK_IDS,
} as const satisfies Record<string, ReadonlyArray<CheckId>>;
export type SupportClaimName = keyof typeof SUPPORT_REQUIREMENTS;

export interface AcceptanceRecordEntry {
  readonly checkId: CheckId;
  readonly status: AcceptanceStatus;
  readonly runIds: ReadonlyArray<string>;
  readonly limitation: string | null;
}

/** The specialist benefit gate is separate from A1–A21 and needs held-out repositories. */
export interface SpecialistGateRecord {
  readonly status: AcceptanceStatus;
  readonly runIds: ReadonlyArray<string>;
  readonly repositoryIds: ReadonlyArray<string>;
  readonly limitation: string | null;
}

/**
 * Append-only storage supplied by the caller. This slice keeps no database or migration; a
 * caller may back it with memory, JSON or a future table without changing the service.
 */
export interface AcceptanceStore {
  readonly appendRecord: (entry: AcceptanceRecordEntry) => void;
  readonly readRecords: () => ReadonlyArray<AcceptanceRecordEntry>;
  readonly appendSpecialistGate: (entry: SpecialistGateRecord) => void;
  readonly readSpecialistGates: () => ReadonlyArray<SpecialistGateRecord>;
}

export const createMemoryAcceptanceStore = (): AcceptanceStore => {
  const records: Array<AcceptanceRecordEntry> = [];
  const gates: Array<SpecialistGateRecord> = [];
  return {
    appendRecord: (entry) => {
      records.push(entry);
    },
    readRecords: () => [...records],
    appendSpecialistGate: (entry) => {
      gates.push(entry);
    },
    readSpecialistGates: () => [...gates],
  };
};

export type SupportBlockerReason = "missing" | "not_passed" | "no_run_id";

export interface SupportBlocker {
  readonly checkId: CheckId;
  readonly status: AcceptanceStatus;
  readonly reason: SupportBlockerReason;
}

export interface SupportClaimSummary {
  readonly required: ReadonlyArray<CheckId>;
  /** True only when every required check passed with at least one recorded run id. */
  readonly validatedSupport: boolean;
  readonly blockers: ReadonlyArray<SupportBlocker>;
}

export interface CheckCoverage {
  readonly checkId: CheckId;
  /** A check without a record is unavailable; it is never inferred as passed. */
  readonly status: AcceptanceStatus;
  readonly runIds: ReadonlyArray<string>;
  readonly limitation: string | null;
  readonly recorded: boolean;
}

export interface SpecialistGateSummary {
  readonly status: AcceptanceStatus | "missing";
  readonly runIds: ReadonlyArray<string>;
  readonly repositoryIds: ReadonlyArray<string>;
  readonly limitation: string | null;
  readonly recorded: boolean;
  /** A gate passes only with two runs across two distinct held-out repositories. */
  readonly validated: boolean;
}

export interface UniquenessSummary {
  readonly validatedSupport: boolean;
  /** The only claim a recorded specialist gate can support; null when it cannot. */
  readonly claim: "specialist_benefit" | null;
  readonly reason: string | null;
}

export interface SupportClaims extends Record<SupportClaimName, SupportClaimSummary> {
  readonly uniqueness: UniquenessSummary;
}

export interface AcceptanceSummary {
  readonly coverage: ReadonlyArray<CheckCoverage>;
  readonly counts: Readonly<Record<AcceptanceStatus, number>>;
  readonly allChecksRecorded: boolean;
  readonly allChecksPassed: boolean;
  readonly claims: SupportClaims;
  readonly specialistGate: SpecialistGateSummary;
}

const assertCheckId = (checkId: string): CheckId => {
  if (!isCheckId(checkId))
    throw new Error(`Unknown acceptance check id: ${checkId}. Expected A1 through A21.`);
  return checkId;
};

const assertStatus = (status: string): AcceptanceStatus => {
  if (!isAcceptanceStatus(status)) throw new Error(`Unknown acceptance status: ${status}.`);
  return status;
};

const latestRecord = (
  records: ReadonlyArray<AcceptanceRecordEntry>,
): ReadonlyMap<CheckId, AcceptanceRecordEntry> => {
  const latest = new Map<CheckId, AcceptanceRecordEntry>();
  for (const record of records) latest.set(record.checkId, record);
  return latest;
};

/**
 * Records A1–A21 acceptance checks and summarizes what the recorded evidence supports.
 * Later records supersede earlier ones for the same check; the store keeps every entry.
 */
export class AcceptanceRecord {
  readonly #store: AcceptanceStore;

  constructor(store: AcceptanceStore) {
    this.#store = store;
  }

  record(
    rawCheckId: string,
    status: AcceptanceStatus,
    runIds: ReadonlyArray<string>,
    limitation: string | null,
  ): AcceptanceRecordEntry {
    const entry: AcceptanceRecordEntry = {
      checkId: assertCheckId(rawCheckId),
      status: assertStatus(status),
      runIds: [...runIds],
      limitation,
    };
    this.#store.appendRecord(entry);
    return entry;
  }

  recordSpecialistGate(
    status: AcceptanceStatus,
    runIds: ReadonlyArray<string>,
    repositoryIds: ReadonlyArray<string>,
    limitation: string | null,
  ): SpecialistGateRecord {
    const entry: SpecialistGateRecord = {
      status: assertStatus(status),
      runIds: [...runIds],
      repositoryIds: [...repositoryIds],
      limitation,
    };
    this.#store.appendSpecialistGate(entry);
    return entry;
  }

  /** Every record for a check in append order, oldest first. */
  history(checkId: string): ReadonlyArray<AcceptanceRecordEntry> {
    const id = assertCheckId(checkId);
    return this.#store.readRecords().filter((record) => record.checkId === id);
  }

  summarize(): AcceptanceSummary {
    const latest = latestRecord(this.#store.readRecords());
    const coverage = ACCEPTANCE_CHECK_IDS.map((checkId): CheckCoverage => {
      const record = latest.get(checkId);
      return record === undefined
        ? { checkId, status: "unavailable", runIds: [], limitation: null, recorded: false }
        : {
            checkId,
            status: record.status,
            runIds: [...record.runIds],
            limitation: record.limitation,
            recorded: true,
          };
    });

    const byCheck = new Map(coverage.map((check) => [check.checkId, check] as const));
    const claim = (required: ReadonlyArray<CheckId>): SupportClaimSummary => {
      const blockers: Array<SupportBlocker> = [];
      for (const checkId of required) {
        const check = byCheck.get(checkId);
        // Coverage always contains every check, so a missing entry means a programming error.
        if (check === undefined) throw new Error(`Acceptance coverage is missing ${checkId}.`);
        if (!check.recorded) {
          blockers.push({ checkId, status: check.status, reason: "missing" });
        } else if (check.status !== "passed") {
          blockers.push({ checkId, status: check.status, reason: "not_passed" });
        } else if (check.runIds.length === 0) {
          blockers.push({ checkId, status: check.status, reason: "no_run_id" });
        }
      }
      return { required: [...required], validatedSupport: blockers.length === 0, blockers };
    };

    const specialistGate = this.#specialistGate();
    return {
      coverage,
      counts: {
        passed: coverage.filter((check) => check.status === "passed").length,
        failed: coverage.filter((check) => check.status === "failed").length,
        unavailable: coverage.filter((check) => check.status === "unavailable").length,
        inconclusive: coverage.filter((check) => check.status === "inconclusive").length,
      },
      allChecksRecorded: coverage.every((check) => check.recorded),
      allChecksPassed: coverage.every(
        (check) => check.status === "passed" && check.runIds.length > 0,
      ),
      claims: {
        functional: claim(SUPPORT_REQUIREMENTS.functional),
        provider: claim(SUPPORT_REQUIREMENTS.provider),
        boundary: claim(SUPPORT_REQUIREMENTS.boundary),
        quality: claim(SUPPORT_REQUIREMENTS.quality),
        release: claim(SUPPORT_REQUIREMENTS.release),
        uniqueness: uniqueness(specialistGate),
      },
      specialistGate,
    };
  }

  #specialistGate(): SpecialistGateSummary {
    let latest: SpecialistGateRecord | undefined;
    for (const gate of this.#store.readSpecialistGates()) latest = gate;
    if (latest === undefined)
      return {
        status: "missing",
        runIds: [],
        repositoryIds: [],
        limitation: null,
        recorded: false,
        validated: false,
      };
    return {
      status: latest.status,
      runIds: [...latest.runIds],
      repositoryIds: [...latest.repositoryIds],
      limitation: latest.limitation,
      recorded: true,
      validated:
        latest.status === "passed" &&
        latest.runIds.length >= 2 &&
        new Set(latest.repositoryIds).size >= 2,
    };
  }
}

const uniqueness = (gate: SpecialistGateSummary): UniquenessSummary => {
  if (gate.validated) return { validatedSupport: true, claim: "specialist_benefit", reason: null };
  const reason =
    gate.status === "missing"
      ? "specialist gate has no record"
      : gate.status !== "passed"
        ? `specialist gate is ${gate.status}`
        : gate.runIds.length < 2
          ? "specialist gate needs two recorded runs"
          : "specialist gate needs two held-out repositories";
  return { validatedSupport: false, claim: null, reason };
};
