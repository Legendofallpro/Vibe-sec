import * as NodeCrypto from "node:crypto";
import { DeepSecurityLead } from "@t3tools/contracts";
import type * as C from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/**
 * Only these two states are reachable from the deep security worker. A reproduced state needs a
 * managed replay, so nothing in this module can produce one.
 */
export type DeepSecurityActiveState = Extract<C.EvidenceState, "Not reproduced" | "Inconclusive">;

export interface CollectedItem {
  readonly kind: typeof C.DeepSecurityObservationKind.Type;
  readonly text: string;
  readonly truncated: boolean;
  /** True when a secret or credential shape was masked out of the text. */
  readonly masked?: boolean;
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

/** Seals collected output as digest-addressed context. It never changes a finding. */
export const sealObservations = (input: {
  readonly attemptId: string;
  readonly snapshotId: string;
  readonly targetId: string;
  readonly items: ReadonlyArray<CollectedItem>;
}): ReadonlyArray<C.DeepSecurityObservation> =>
  input.items.map((item, index) => ({
    id: `${input.attemptId}-${item.kind}-${index}` as C.ObservationId,
    attemptId: input.attemptId as C.DeepSecurityAttemptId,
    snapshotId: input.snapshotId as C.SnapshotId,
    targetId: input.targetId as C.TargetId,
    origin: "external",
    kind: item.kind,
    contentDigest: sha256Digest(item.text),
    bytes: Buffer.byteLength(item.text),
    truncated: item.truncated,
    sealed: true,
    limitations: [
      "AGENT_AUTHORED",
      ...(item.truncated ? (["TRUNCATED"] as const) : []),
      ...(item.masked ? (["SECRET_MASKED"] as const) : []),
    ],
  }));
