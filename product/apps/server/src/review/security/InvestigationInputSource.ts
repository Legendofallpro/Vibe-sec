import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import * as Store from "../ReviewStore.ts";
import * as Source from "../SourceAccess.ts";
import * as CoverageReuse from "./CoverageReuse.ts";
import { investigationUnitKey } from "./CoverageReuse.ts";
import type { ObservedSurface } from "./SecurityInvestigation.ts";
import { InvestigationInputs } from "./SecurityInvestigation.ts";

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/i;
const ROUTE =
  /\b(?:app|router|server|route|routes)\s*\.\s*(get|post|put|patch|delete|all)\s*\(\s*(["'`])(\/[^"'`]*)\2/g;
const ENTRY_LINE_SPAN = 32;
const MAX_FILES = 200;
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 64;
const MAX_LEADS = 32;
const UNAVAILABLE = [
  "injection",
  "xss",
  "ssrf",
  "resource_exhaustion",
  "native_memory",
  "cloud",
] as const;

const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeSourceRef = Schema.decodeUnknownSync(C.SourceRef);
const decodeLeads = Schema.decodeUnknownEffect(
  Schema.Struct({ leads: Schema.Array(C.DiagnosticLead) }),
);

const invalid = () =>
  new C.ReviewError({
    code: "SECURITY_INPUT_INVALID",
    message: "Security planning inputs could not be derived from the recorded snapshot.",
    field: null,
    retry: "none",
  });
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const value = (input: unknown, key: string) => {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  return (input as Record<string, unknown>)[key];
};
const bounded = (input: string, length: number) =>
  input.length > length ? input.slice(0, length) : input;

interface LoadedFile {
  readonly artifact: Store.StoredArtifact;
  readonly lines: ReadonlyArray<string>;
}
interface Boundary {
  readonly boundary: string;
  readonly boundaryKind: string;
  readonly subsystem: string;
  readonly attackClass: C.AttackClass;
}

/** Classify only from the observed URL shape. Repository prose never selects a class. */
const boundaryFor = (path: string): Boundary => {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  const parameter = segments.find(
    (segment) => segment.startsWith(":") || (segment.startsWith("{") && segment.endsWith("}")),
  );
  const subsystem = bounded(
    (segments.find((segment) => !segment.startsWith(":") && !segment.startsWith("{")) ?? "http")
      .replace(/[^A-Za-z0-9_.-]/g, "")
      .toLowerCase() || "http",
    64,
  );
  if (/tenant|organisation|organization|workspace|account/i.test(path))
    return {
      boundary: "tenant",
      boundaryKind: "tenant",
      subsystem,
      attackClass: "tenant_isolation",
    };
  if (parameter !== undefined)
    return {
      boundary: "owner",
      boundaryKind: "object",
      subsystem,
      attackClass: "object_ownership",
    };
  if (/login|logout|signin|signup|session|token|password|authenticat/i.test(path))
    return {
      boundary: "authentication",
      boundaryKind: "request",
      subsystem,
      attackClass: "authentication",
    };
  return {
    boundary: "authorization",
    boundaryKind: "request",
    subsystem,
    attackClass: "authorization",
  };
};

const make = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const source = yield* Source.SourceAccess;
  const reuse = yield* Effect.serviceOption(CoverageReuse.CoverageReuse);

  const load = Effect.fn("InvestigationInputSource.load")(function* (
    snapshotId: C.SnapshotId,
    scope: ReadonlyArray<string>,
    reviewId: C.ReviewId,
  ) {
    const snapshot = yield* store.getSnapshot(snapshotId);
    if (!snapshot) return yield* invalid();
    const job = yield* store.get(reviewId);
    if (!job || job.snapshotId !== snapshotId) return yield* invalid();
    const allowed = new Set(scope);
    const candidates = [...snapshot.files]
      .map((file) => file.path)
      .filter((path) => allowed.has(path) && SOURCE_FILE.test(path))
      .sort()
      .slice(0, MAX_FILES);

    const files = new Map<string, LoadedFile>();
    const usedArtifacts = new Set<C.ArtifactId>();
    let bytes = 0;
    for (const path of candidates) {
      if (bytes >= MAX_SOURCE_BYTES) break;
      const read = yield* Effect.result(source.read(snapshotId, path));
      if (read._tag === "Failure") continue;
      const text = value(read.success.content, "text");
      if (typeof text !== "string") continue;
      bytes += Buffer.byteLength(text);
      files.set(path, { artifact: read.success, lines: text.split("\n") });
      usedArtifacts.add(read.success.id);
    }

    const boundedRef = (
      file: LoadedFile,
      path: string,
      startLine: number,
      span: number,
    ): C.SourceRef => {
      const start = Math.min(Math.max(1, startLine), Math.max(1, file.lines.length));
      const end = Math.min(Math.max(start, start + span), Math.max(start, file.lines.length));
      return decodeSourceRef({
        artifactId: file.artifact.id,
        path,
        startLine: start,
        endLine: end,
      });
    };

    const entries = new Map<string, C.SecurityContextEntry>();
    const surfaces = new Map<string, ObservedSurface>();
    const addEntry = (entry: C.SecurityContextEntry) => {
      if (entries.size >= MAX_ENTRIES || entries.has(entry.id)) return;
      entries.set(entry.id, entry);
    };

    for (const [path, file] of files) {
      for (const [index, line] of file.lines.entries()) {
        for (const match of line.matchAll(ROUTE)) {
          const method = match[1]!.toUpperCase();
          const routePath = bounded(match[3]!, 512);
          if (!routePath.startsWith("/")) continue;
          const surface = `${method} ${routePath}`;
          const boundary = boundaryFor(routePath);
          const ref = boundedRef(
            file,
            path,
            index + 1,
            Math.min(ENTRY_LINE_SPAN, file.lines.length),
          );
          const id = `route-${hash(`${path}:${index + 1}:${surface}`)}`;
          addEntry({
            id,
            kind: "entry_point",
            summary: surface,
            basis: "observation",
            sourceRefs: [ref],
          });
          const key = investigationUnitKey({
            surface,
            boundary: boundary.boundary,
            subsystem: boundary.subsystem,
            attackClass: boundary.attackClass,
          });
          if (!surfaces.has(key))
            surfaces.set(key, {
              surface,
              boundary: boundary.boundary,
              boundaryKind: boundary.boundaryKind,
              subsystem: boundary.subsystem,
              attackClass: boundary.attackClass,
              sourceRefs: [ref],
            });
        }
      }
    }

    const lead = (path: string, line: number, label: string) => {
      const file = files.get(path);
      if (!file || !allowed.has(path)) return;
      const ref = boundedRef(file, path, line, 0);
      addEntry({
        id: `${label}-${hash(`${path}:${line}`)}`,
        kind: "protected_resource",
        summary: `Recorded ${label === "static" ? "static finding" : "scanner lead"} in ${bounded(path, 512)}`,
        basis: "observation",
        sourceRefs: [ref],
      });
    };

    // Static findings already persisted for this review are leads, never classifications.
    const recorded = yield* store.listCandidates(job.id);
    for (const candidate of recorded.slice(0, MAX_LEADS))
      lead(candidate.path, candidate.line, "static");

    // Scanner leads are recorded as retained artifacts on the job before planning runs.
    const leads: C.DiagnosticLead[] = [];
    for (const event of (yield* store.events(job.id)).filter(
      (entry) => entry.type === "diagnostic.leads",
    )) {
      const id = event.payload.artifactId;
      if (typeof id !== "string") continue;
      const artifact = yield* store.getArtifact(decodeArtifactId(id));
      if (!artifact || artifact.kind !== "diagnostic-leads") continue;
      const decoded = yield* Effect.result(decodeLeads(artifact.content));
      if (decoded._tag === "Failure") continue;
      leads.push(...decoded.success.leads.slice(0, MAX_LEADS));
    }
    for (const entry of leads.slice(0, MAX_LEADS)) {
      const alert = entry.alert;
      lead(alert.path, alert.startLine ?? alert.endLine ?? 1, "scanner");
    }

    // Declared requirements are owner input; the model already receives them separately.
    for (const requirement of job.input.requirements.slice(0, MAX_ENTRIES))
      addEntry({
        id: `requirement-${hash(requirement.id)}`,
        kind: "protected_resource",
        summary: bounded(`${requirement.id}: ${requirement.text}`, 512),
        basis: "assumption",
        sourceRefs: [],
      });

    // Retained investigation notes are re-admitted through the same bounded SecurityContext
    // admission CoverageReuse applies. Only source-free entries are safe to merge unchanged.
    if (Option.isSome(reuse)) {
      const previous = yield* store.findPreviousCompletedReview(snapshot.repositoryId, job.id);
      if (previous) {
        const retained = yield* reuse.value
          .retained(previous.id, snapshotId)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<C.SecurityContextEntry>));
        for (const entry of retained) if (entry.sourceRefs.length === 0) addEntry({ ...entry });
      }
    }

    const task: C.RoleTask = {
      id: C.TaskId.make(`${job.id}-security-plan`),
      reviewId: job.id,
      role: "discovery",
      snapshotId,
      route: job.profile.routes.discovery,
      remaining: job.profile.limits,
      contextArtifactIds: [...usedArtifacts].sort(),
    };
    yield* store.putTask(task);
    const context: C.SecurityContext = {
      id: C.ArtifactId.make(`security-context-${task.id}`),
      snapshotId,
      sourceVersion: snapshot.headCommit ?? snapshot.id,
      producerTaskId: task.id,
      entries: [...entries.values()],
      omitted: [],
    };
    return {
      task,
      context,
      surfaces: [...surfaces.values()],
      unavailableProfiles: [...UNAVAILABLE],
    };
  });

  return InvestigationInputs.of({
    load: (snapshotId, scope, reviewId) =>
      load(snapshotId, scope, reviewId).pipe(Effect.mapError(() => invalid())),
  });
});

export const layer = Layer.effect(InvestigationInputs, make);
