import * as NodeCrypto from "node:crypto";
import { DeepSecurityLead } from "@t3tools/contracts";
import type * as C from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { STREAM_LIMIT } from "../../worker/VitestResult.ts";
import { containsSecret, maskSecrets, secretBearingPath } from "./DeepSecurityMasking.ts";
import {
  isDeepSecurityServiceIdentityDigest,
  isDeepSecurityTargetIdentity,
} from "./DeepSecurityServiceIdentity.ts";

/**
 * Only these two states are reachable from the deep security worker. A reproduced state needs a
 * managed replay, so nothing in this module can produce one.
 */
export type DeepSecurityActiveState = Extract<C.EvidenceState, "Not reproduced" | "Inconclusive">;

export interface CollectedItem {
  readonly kind: C.DeepSecurityObservationKind;
  readonly text: string;
  readonly truncated: boolean;
  /** True when a secret or credential shape was masked out of the text. */
  readonly masked?: boolean;
}

/** One upstream row as read from the pinned API, before any of it is retained. */
export interface DeepSecurityUpstreamRow {
  readonly rowKind: C.DeepSecurityUpstreamRowKind;
  /** Null only for a bounded read that was cut before the row could be decoded. */
  readonly rowId: number | null;
  readonly flowId: number;
  readonly kind: C.DeepSecurityObservationKind;
  /** Identifier fields that must not carry a secret, such as a termlog stream type. */
  readonly identifiers: ReadonlyArray<string>;
  readonly text: string;
  /** True when the transport cut the page, so the text is not a complete row. */
  readonly truncated?: boolean;
  /** Set when the row itself could not be decoded as a valid bounded row. */
  readonly invalid?: "malformed" | "oversized";
}

export interface DeepSecuritySealInput {
  readonly attempt: Pick<
    C.DeepSecurityRequest,
    "attemptId" | "reviewId" | "snapshotId" | "targetId"
  >;
  /** The review that claims the attempt. A mismatch rejects every row. */
  readonly ownerReviewId: C.ReviewId;
  readonly flowId: number;
  readonly serviceIdentity: string;
  readonly targetIdentity: string;
  readonly learnedSecrets: ReadonlyArray<string>;
  /** Defaults to the review's 1 MiB per-stream artifact bound. */
  readonly byteLimit?: number;
  readonly rows: ReadonlyArray<DeepSecurityUpstreamRow>;
}

export type DeepSecuritySealRejection =
  | "unowned-attempt"
  | "foreign-service-identity"
  | "foreign-target-identity";

export interface DeepSecuritySealedRows {
  readonly items: ReadonlyArray<CollectedItem>;
  readonly observations: ReadonlyArray<C.DeepSecurityObservation>;
  readonly omissions: ReadonlyArray<C.DeepSecurityObservationOmission>;
  /** Set when the whole attempt does not belong to this review or service profile. */
  readonly rejected: DeepSecuritySealRejection | null;
}

/** Facts Vibe-sec established about the run itself, never taken from the worker's output. */
export interface RunContext {
  readonly terminal: boolean;
  readonly targetMatches: boolean;
  readonly reset: "ok" | "failed" | "unknown";
  readonly build: "match" | "mismatch" | "unknown";
  readonly actorIds: ReadonlyArray<string>;
}

export interface MappedOutput {
  readonly activeState: DeepSecurityActiveState;
  readonly leads: ReadonlyArray<C.DeepSecurityLead>;
  readonly limitations: ReadonlyArray<C.DeepSecurityLimitation>;
}

const MAX_LEADS = 16;
/** A handoff carries at most 64 observation ids, so sealing never retains more than that. */
const MAX_OBSERVATIONS = 64;
const CLAIM_LIMIT = 1024;
const request = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)/;
const claimWords = /\b(confirmed|verified|reproduced|vulnerab|exploit|idor|bypass|leak)/i;
// The lead schema is the final gate on shape: bad paths and oversized claims are dropped.
const isLead = Schema.is(DeepSecurityLead);
const actorCue = /\b(?:as|actor|user)\s*[:=]?\s*([A-Za-z0-9_-]{1,64})\b/gi;

export const sha256Digest = (text: string) =>
  `sha256:${NodeCrypto.createHash("sha256").update(text).digest("hex")}`;

/** Names an actor only when the line says "as <actor>" and the actor was registered. */
const actorIn = (line: string, actorIds: ReadonlyArray<string>) => {
  for (const cue of line.matchAll(actorCue)) {
    const actor = actorIds.find((candidate) => candidate === cue[1]);
    if (actor !== undefined) return actor;
  }
  return null;
};

const leadsFrom = (items: ReadonlyArray<CollectedItem>, actorIds: ReadonlyArray<string>) => {
  const seen = new Set<string>();
  const leads: Array<C.DeepSecurityLead> = [];
  let unstructured = false;
  for (const { text } of items) {
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (line.length === 0) continue;
      const match = request.exec(line);
      if (!match) {
        unstructured ||= claimWords.test(line);
        continue;
      }
      const lead: unknown = {
        kind: "deep-security-lead",
        claim: line.slice(0, CLAIM_LIMIT),
        endpoint: match[2]!.replace(/[.,;:)]+$/, ""),
        method: match[1],
        actor: actorIn(line, actorIds),
        excerptDigest: sha256Digest(line),
        status: "unverified",
      };
      if (!isLead(lead)) continue;
      const key = `${lead.method} ${lead.endpoint} ${lead.actor}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (leads.length < MAX_LEADS) leads.push(lead);
    }
  }
  return { leads, unstructured };
};

/**
 * Report prose, tool success text and traces are leads only. A quiet run is "Not reproduced"
 * with its limits, and anything that cannot be tied to the target stays "Inconclusive".
 */
export const mapDeepSecurityOutput = (input: {
  readonly items: ReadonlyArray<CollectedItem>;
  readonly context: RunContext;
}): MappedOutput => {
  const { items, context } = input;
  const { leads, unstructured } = leadsFrom(items, context.actorIds);
  const limitations = new Set<C.DeepSecurityLimitation>();
  if (items.length > 0) limitations.add("AGENT_AUTHORED");
  if (items.some((item) => item.truncated)) limitations.add("TRUNCATED");
  if (unstructured && leads.length === 0) limitations.add("UNSTRUCTURED_CLAIM");
  if (!context.targetMatches) limitations.add("TARGET_MISMATCH");
  if (context.reset === "failed") limitations.add("RESET_FAILED");
  if (context.reset === "unknown") limitations.add("RESET_UNKNOWN");
  if (context.build === "mismatch") limitations.add("BUILD_MISMATCH");
  if (context.build === "unknown") limitations.add("BUILD_UNKNOWN");
  if (!context.terminal) limitations.add("NOT_TERMINAL");
  if (leads.length > 0) limitations.add("REPLAY_REQUIRED");
  limitations.add("USAGE_UNKNOWN");
  if (leads.length === 0 && !unstructured) limitations.add("QUIET_RUN_NOT_CLEAN");
  const inconclusive =
    leads.length > 0 ||
    unstructured ||
    [...limitations].some((limitation) =>
      [
        "TRUNCATED",
        "TARGET_MISMATCH",
        "RESET_FAILED",
        "RESET_UNKNOWN",
        "BUILD_MISMATCH",
        "BUILD_UNKNOWN",
        "NOT_TERMINAL",
      ].includes(limitation),
    );
  return {
    activeState: inconclusive ? "Inconclusive" : "Not reproduced",
    leads,
    limitations: [...limitations],
  };
};

const truncateUtf8 = (text: string, limit: number): string => {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= limit) return text;
  let end = Math.max(0, limit);
  // Never split a multi-byte sequence: back up to the start of the cut character.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
};

/**
 * Seals collected upstream rows before retention: membership and identifiers are checked first,
 * then learned secrets and credential shapes are masked, then the per-stream artifact bound is
 * applied. A row that cannot be retained is recorded as an omission rather than rewritten. Sealed
 * text is context for investigation; nothing here can raise an evidence state.
 */
export const sealCollectedRows = (input: DeepSecuritySealInput): DeepSecuritySealedRows => {
  if (input.attempt.reviewId !== input.ownerReviewId) {
    return { items: [], observations: [], omissions: [], rejected: "unowned-attempt" };
  }
  if (!isDeepSecurityServiceIdentityDigest(input.serviceIdentity)) {
    return { items: [], observations: [], omissions: [], rejected: "foreign-service-identity" };
  }
  if (!isDeepSecurityTargetIdentity(input.targetIdentity)) {
    return { items: [], observations: [], omissions: [], rejected: "foreign-target-identity" };
  }
  const byteLimit = input.byteLimit ?? STREAM_LIMIT;
  const remaining = new Map<C.DeepSecurityUpstreamRowKind, number>([
    ["task", byteLimit],
    ["termlog", byteLimit],
  ]);
  const items: Array<CollectedItem> = [];
  const observations: Array<C.DeepSecurityObservation> = [];
  const omissions: Array<C.DeepSecurityObservationOmission> = [];
  const omit = (row: DeepSecurityUpstreamRow, reason: C.DeepSecurityObservationOmissionReason) => {
    omissions.push({
      attemptId: input.attempt.attemptId,
      flowId: input.flowId,
      rowKind: row.rowKind,
      rowId: row.rowId,
      reason,
    });
  };
  for (const row of input.rows) {
    if (row.flowId !== input.flowId) {
      omit(row, "foreign-flow");
      continue;
    }
    if (row.invalid !== undefined) {
      omit(row, row.invalid);
      continue;
    }
    if (row.identifiers.some((value) => containsSecret(value, input.learnedSecrets))) {
      omit(row, "secret-bearing-identifier");
      continue;
    }
    if (secretBearingPath(row.text, input.learnedSecrets)) {
      omit(row, "secret-bearing-path");
      continue;
    }
    if (row.text.length === 0) {
      omit(row, "empty");
      continue;
    }
    const available = remaining.get(row.rowKind) ?? 0;
    if (available <= 0 || observations.length >= MAX_OBSERVATIONS) {
      omit(row, "stream-limit");
      continue;
    }
    const sealed = maskSecrets(row.text, input.learnedSecrets);
    const truncated = row.truncated === true || Buffer.byteLength(sealed.text) > available;
    const text = truncateUtf8(sealed.text, available);
    remaining.set(row.rowKind, Math.max(0, available - Buffer.byteLength(text)));
    const limitations: Array<C.DeepSecurityLimitation> = ["AGENT_AUTHORED"];
    if (truncated) limitations.push("TRUNCATED");
    if (sealed.masked) limitations.push("SECRET_MASKED");
    const id = `${input.attempt.attemptId}-${row.rowKind}-${row.rowId ?? "stream"}-${observations.length}`;
    items.push({ kind: row.kind, text, truncated, masked: sealed.masked });
    observations.push({
      id: id as C.ObservationId,
      attemptId: input.attempt.attemptId,
      snapshotId: input.attempt.snapshotId,
      targetId: input.attempt.targetId,
      flowId: input.flowId,
      rowKind: row.rowKind,
      rowId: row.rowId,
      captureOrigin: "pentagi-api",
      serviceIdentity: input.serviceIdentity,
      targetIdentity: input.targetIdentity,
      origin: "external",
      kind: row.kind,
      contentDigest: sha256Digest(text),
      bytes: Buffer.byteLength(text),
      truncated,
      sealed: true,
      text,
      limitations,
    });
  }
  return { items, observations, omissions, rejected: null };
};
