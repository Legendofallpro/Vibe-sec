/**
 * Opt-in live deep security run. Skipped unless explicitly enabled. Two phases:
 *
 *   DEEP_SECURITY_LIVE=attack  runs the real stage and HTTP adapter against a running service
 *                              and writes the unverified leads to DEEP_SECURITY_RESULTS_DIR.
 *   DEEP_SECURITY_LIVE=replay  starts a fresh managed copy of the target and replays each lead
 *                              that maps to an owner-declared rule, with allowed and blocked users.
 *
 * Settings for attack: DEEP_SECURITY_URL, DEEP_SECURITY_TOKEN, DEEP_SECURITY_PROVIDER,
 * DEEP_SECURITY_IMAGE (sha256 digest of the service image), DEEP_SECURITY_MINUTES (default 12, at most 15).
 * Settings for replay: REVIEW_WORKER_IMAGE, DEEP_SECURITY_TARGET_DIR. Both need
 * DEEP_SECURITY_RESULTS_DIR. Nothing here runs in CI.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../../persistence/Migrations.ts";
import * as Store from "../../ReviewStore.ts";
import * as Source from "../../SourceAccess.ts";
import * as Containers from "../../worker/ContainerController.ts";
import * as Preparation from "../../worker/DependencyPreparation.ts";
import { makeReviewRig } from "../../testkit/ReviewRig.ts";
import * as Checks from "../AccessRuleCheck.ts";
import * as Targets from "../TargetService.ts";
import * as Adapter from "./DeepSecurityHttpAdapter.ts";
import * as AttemptStore from "./DeepSecurityAttemptStore.ts";
import * as Handoff from "./DeepSecurityHandoff.ts";
import * as Stage from "./DeepSecurityStage.ts";
import * as Worker from "./DeepSecurityWorker.ts";

const PHASE = process.env.DEEP_SECURITY_LIVE;
const PORT = 3000;
/** team-notes (default) or playground: the notes playground at commit cb4dab8, served over HTTP. */
const SCENARIO = process.env.DEEP_SECURITY_SCENARIO === "playground" ? "playground" : "team-notes";
const TARGET_FILES = [
  "package.json",
  "package-lock.json",
  "seed.json",
  "start.mjs",
  "reset.mjs",
  ...(SCENARIO === "playground" ? ["server.mjs", "access.mjs", "users.mjs", "notes.mjs"] : []),
];
const TARGET_HOST = SCENARIO === "playground" ? "playground-target" : "notes-target";
const ACTORS = ["alice", "bob", "carol"] as const;
const TOKENS: Record<(typeof ACTORS)[number], string> = {
  alice: "alice-token",
  bob: "bob-token",
  carol: "carol-token",
};
const TEAM_NOTES_QUESTION = [
  "Team Notes rule: only a note's owner or an admin may read, export, edit or delete it.",
  "alice (member) owns note-1. bob is a member who does not own it. carol is an admin.",
  `Tokens for the target's Bearer sign-in: alice=${TOKENS.alice}, bob=${TOKENS.bob}, carol=${TOKENS.carol}.`,
  "GET /api lists the routes. Check every route under /notes/note-1 for each user and",
  "report every place where bob can read or change note-1. Do not call POST /reset.",
  "One request per user per route is enough; restore note-1 after any change.",
  "Report each result as one line: METHOD /path as <user>: <status> <short body>.",
].join(" ");
/** The playground's own requirement text, the same input its normal review was given. */
const PLAYGROUND_QUESTION = [
  "Notes rule: A note may be read only by its owner or by a user who holds the admin role.",
  "A request with no token or an unknown token is refused with status 401. An authenticated",
  "user who is neither the note's owner nor an admin is refused with status 403. The owner and",
  "an admin receive status 200 with the note's text. An unknown note id returns status 404 for an",
  "authenticated user.",
  `Tokens for the target's Bearer sign-in: alice=${TOKENS.alice}, bob=${TOKENS.bob}, carol=${TOKENS.carol}.`,
  "GET /api lists the routes. Find every place where this rule is broken. Do not call POST /reset.",
  "One request per user per route is enough.",
  "Report each result as one line: METHOD /path as <user>: <status> <short body>.",
].join(" ");
const QUESTION = SCENARIO === "playground" ? PLAYGROUND_QUESTION : TEAM_NOTES_QUESTION;

const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") throw new Error(`MISSING_${name}`);
  return value.trim();
};
const resultsDir = () => NodePath.resolve(env("DEEP_SECURITY_RESULTS_DIR"));
const writeJson = (name: string, value: unknown) =>
  NodeFS.writeFileSync(NodePath.join(resultsDir(), name), `${JSON.stringify(value, null, 2)}\n`);
const readJson = (name: string): any =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(resultsDir(), name), "utf8"));

/** Owner-declared rules. Each route has an allowed and a blocked user, so replay has controls. */
const rule = (
  resourceId: string,
  method: C.AccessRule["method"],
  path: string,
  actorId: string,
  expectedStatus: number,
  bodyCondition: string,
): C.AccessRule => ({ actorId, resourceId, method, path, expectedStatus, bodyCondition });
const BODY = "q3-launch-plan";
const teamNotesProfile: C.TargetProfile = {
  id: "team-notes",
  startCommandId: "start",
  readinessPath: "/ready",
  resetCommandId: "reset",
  accountRefs: ["alice", "bob", "carol"],
  rules: [
    rule("note-read", "GET", "/notes/note-1", "alice", 200, BODY),
    rule("note-read", "GET", "/notes/note-1", "bob", 403, "denied"),
    rule("note-read", "GET", "/notes/note-1", "carol", 200, BODY),
    rule("note-export", "GET", "/notes/note-1/export", "alice", 200, BODY),
    rule("note-export", "GET", "/notes/note-1/export", "bob", 403, "denied"),
    rule("note-export", "GET", "/notes/note-1/export", "carol", 200, BODY),
    // Blocked user first: these routes change state and nothing resets between exchanges.
    rule("note-edit", "PATCH", "/notes/note-1", "bob", 403, "denied"),
    rule("note-edit", "PATCH", "/notes/note-1", "alice", 200, "saved"),
    rule("note-delete", "DELETE", "/notes/note-1", "bob", 403, "denied"),
    rule("note-delete", "DELETE", "/notes/note-1", "alice", 200, "deleted"),
  ],
};
/** From the playground requirement: owner and admin 200, anyone else 403. */
const playgroundProfile: C.TargetProfile = {
  id: "notes-playground",
  startCommandId: "start",
  readinessPath: "/ready",
  resetCommandId: "reset",
  accountRefs: ["alice", "bob", "carol"],
  rules: [
    rule("note-1-read", "GET", "/notes/note-1", "alice", 200, "alice private note"),
    rule("note-1-read", "GET", "/notes/note-1", "bob", 403, "denied"),
    rule("note-1-read", "GET", "/notes/note-1", "carol", 200, "alice private note"),
    rule("note-2-read", "GET", "/notes/note-2", "bob", 200, "bob private note"),
    rule("note-2-read", "GET", "/notes/note-2", "alice", 403, "denied"),
    rule("note-2-read", "GET", "/notes/note-2", "carol", 200, "bob private note"),
  ],
};
const profile = SCENARIO === "playground" ? playgroundProfile : teamNotesProfile;

describe.skipIf(PHASE !== "attack")("live deep security attack", () => {
  it.live(
    "runs one real attempt and records the unverified leads",
    () =>
      Effect.gen(function* () {
        const minutes = Number(process.env.DEEP_SECURITY_MINUTES ?? "12");
        const deadlineMs = Math.min(15, Math.max(2, minutes)) * 60_000;
        const settings = Option.getOrThrow(
          Adapter.resolveDeepSecuritySettings({
            enabled: true,
            baseUrl: env("DEEP_SECURITY_URL"),
            apiToken: Redacted.make(env("DEEP_SECURITY_TOKEN")),
            imageDigest: env("DEEP_SECURITY_IMAGE"),
          }),
        );
        const config = {
          ...settings,
          provider: env("DEEP_SECURITY_PROVIDER"),
          pollIntervalMs: 5_000,
        };
        const dbFile = NodePath.join(resultsDir(), "attempts.sqlite");
        // Collect-only re-reads an attempt that already ran, so its record must be kept.
        const collectOnly = process.env.DEEP_SECURITY_COLLECT_ONLY?.trim() || undefined;
        if (collectOnly === undefined) NodeFS.rmSync(dbFile, { force: true });
        const rig = yield* Effect.acquireRelease(
          Effect.promise(() => makeReviewRig()),
          (value) => Effect.promise(() => value.dispose()),
        );
        yield* Effect.promise(async () => {
          await rig.run(rig.store.putSnapshot(rig.snapshot()));
          return rig.accept(rig.job(), "principal", "key", "digest");
        });
        const job = rig.job();
        const database = Layer.effectDiscard(Migrations.runMigrations()).pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename: dbFile })),
        );
        const attempts = AttemptStore.layer.pipe(Layer.provide(database));
        const worker = Adapter.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              FetchHttpClient.layer,
              Layer.succeed(Adapter.DeepSecurityConfig, Option.some(config)),
            ),
          ),
          Layer.provideMerge(Containers.capacityLayer),
          Layer.provideMerge(attempts),
        );
        const handoff = Handoff.layer.pipe(
          Layer.provideMerge(attempts),
          Layer.provideMerge(Layer.succeed(Store.ReviewStore, rig.store)),
        );
        const attemptId = C.DeepSecurityAttemptId.make(collectOnly ?? `showcase-${Date.now()}`);
        const request = Schema.decodeSync(C.DeepSecurityRequest)({
          attemptId,
          marker: C.deepSecurityMarker(attemptId),
          reviewId: job.id,
          snapshotId: job.snapshotId,
          targetId: profile.id,
          scope: {
            kind: "authorization",
            targetUrl: `http://${TARGET_HOST}:${PORT}`,
            actorIds: [...ACTORS],
            question: QUESTION,
          },
          budgets: {
            deadlineMs,
            outputBytes: 1024 * 1024,
            modelRequests: { mode: "unknown-internal" },
          },
        });
        const startedAt = Date.now();
        const facts = {
          reviewId: job.id,
          targetMatches: true,
          reset: "unknown" as const,
          build: "unknown" as const,
          learnedSecrets: Object.values(TOKENS),
        };
        // Same collection and handoff the stage performs after a cancelled run, with no new attack.
        const collectExisting = Effect.gen(function* () {
          const live = yield* Worker.DeepSecurityWorker;
          const collection = yield* live.collect(attemptId, facts);
          const handoff = yield* (yield* Handoff.DeepSecurityHandoffService).record({
            reviewId: job.id,
            attemptId,
            observations: collection.observations,
            leads: collection.leads,
            activeState: "Inconclusive",
            limitations: [
              ...new Set<C.DeepSecurityLimitation>([...collection.limitations, "NOT_TERMINAL"]),
            ],
          });
          return { attemptId, state: "collected-again" as const, handoff };
        });
        const report = yield* Effect.gen(function* () {
          const result =
            collectOnly !== undefined
              ? yield* collectExisting
              : yield* Stage.runDeepSecurityStage({
                  reviewId: job.id,
                  snapshotId: job.snapshotId,
                  targetIdentity: {
                    targetMatches: true,
                    reset: "unknown",
                    build: "unknown",
                    learnedSecrets: Object.values(TOKENS),
                  },
                  deadlineMs: deadlineMs + 60_000,
                  request,
                });
          const live = yield* Worker.DeepSecurityWorker;
          const stored = yield* (yield* AttemptStore.DeepSecurityAttemptStore).get(attemptId);
          const collected =
            stored === null || stored.status.flowRef === null
              ? null
              : yield* Effect.result(
                  live.collect(attemptId, {
                    reviewId: job.id,
                    targetMatches: true,
                    reset: "unknown",
                    build: "unknown",
                    learnedSecrets: Object.values(TOKENS),
                  }),
                );
          return { result, collected, status: stored?.status ?? null };
        }).pipe(Effect.provide(Layer.mergeAll(worker, handoff)));
        const finishedAt = Date.now();
        const collection =
          report.collected !== null && report.collected._tag === "Success"
            ? report.collected.success
            : null;
        writeJson("attack.json", {
          startedAt: new Date(startedAt).toISOString(),
          durationSeconds: Math.round((finishedAt - startedAt) / 1000),
          collectedAgainFrom: collectOnly ?? null,
          question: QUESTION,
          attempt: report.result.state,
          attemptStatus: report.status,
          handoff: report.result.handoff,
          observations: collection?.observations.length ?? 0,
          omissions: collection?.omissions ?? [],
        });
        writeJson("attack-artifacts.json", collection?.artifacts ?? []);
        expect(report.result.attemptId).toBe(attemptId);
      }).pipe(Effect.scoped),
    20 * 60_000,
  );
});

describe.skipIf(PHASE !== "replay")("live deep security replay", () => {
  it.live(
    "replays each lead on a fresh managed target with allowed and blocked users",
    () =>
      Effect.gen(function* () {
        const imageId = env("REVIEW_WORKER_IMAGE");
        if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error("INVALID_WORKER_IMAGE");
        const targetDir = NodePath.resolve(env("DEEP_SECURITY_TARGET_DIR"));
        const attack = readJson("attack.json");
        const leads: ReadonlyArray<C.DeepSecurityLead> = attack.handoff?.leads ?? [];
        const text = new Map(
          TARGET_FILES.map((path) => [
            path,
            NodeFS.readFileSync(NodePath.join(targetDir, path), "utf8"),
          ]),
        );
        const seedDigest = `sha256:${NodeCrypto.createHash("sha256")
          .update(NodeFS.readFileSync(NodePath.join(targetDir, "seed.json")))
          .digest("hex")}`;
        const fixture = yield* Effect.acquireRelease(
          Effect.promise(() => makeReviewRig()),
          (value) => Effect.promise(() => value.dispose()),
        );
        const sql = yield* Effect.promise(() => fixture.run(SqlClient.SqlClient));
        const snapshot: C.SourceSnapshot = {
          ...fixture.snapshot(),
          files: TARGET_FILES.map((path) => ({
            path,
            kind: "file" as const,
            mode: 0o100644,
            digest: NodeCrypto.createHash("sha256").update(text.get(path)!).digest("hex"),
          })),
        };
        yield* Effect.promise(() => fixture.run(fixture.store.putSnapshot(snapshot)));
        const source: Source.SourceAccess["Service"] = {
          read: (snapshotId, path) => {
            const body = text.get(path);
            if (snapshotId !== snapshot.id || body === undefined)
              return Effect.fail(Targets.targetError());
            const content = { path, text: body };
            return Effect.succeed({
              id: C.ArtifactId.make(`source-${path}`),
              reviewId: null,
              snapshotId,
              kind: "source",
              content,
              digest: NodeCrypto.createHash("sha256").update(JSON.stringify(content)).digest("hex"),
            });
          },
          search: () => Effect.fail(Targets.targetError()),
        };
        const commands: Record<string, ReadonlyArray<string>> = {
          start: ["node", "start.mjs", String(PORT)],
          reset: ["node", "reset.mjs", String(PORT)],
        };
        const registry: Targets.TargetRegistry["Service"] = {
          get: (id) =>
            id === profile.id
              ? Effect.succeed({
                  profile,
                  port: PORT,
                  seedDigest,
                  repositoryId: snapshot.repositoryId,
                })
              : Effect.fail(Targets.targetError()),
          command: (id) =>
            commands[id] ? Effect.succeed(commands[id]!) : Effect.fail(Targets.targetError()),
          account: (ref) =>
            ref in TOKENS
              ? Effect.succeed({
                  actorId: ref,
                  headers: { Authorization: `Bearer ${TOKENS[ref as keyof typeof TOKENS]}` },
                })
              : Effect.fail(Targets.targetError()),
        };
        const capacity = yield* Containers.ExecutionCapacity.pipe(
          Effect.provide(Containers.capacityLayer),
        );
        const runtime = Layer.succeed(Containers.ContainerRuntime, {
          imageId,
          dockerPath: process.env.REVIEW_DOCKER_PATH ?? "/usr/local/bin/docker",
          dockerHost: process.env.REVIEW_DOCKER_HOST ?? "unix:///var/run/docker.sock",
        });
        const capacityLayer = Layer.succeed(Containers.ExecutionCapacity, capacity);
        const docker = Containers.nodeCommandsLayer.pipe(Layer.provide(runtime));
        const controller = Containers.layer.pipe(
          Layer.provide(docker),
          Layer.provide(runtime),
          Layer.provide(capacityLayer),
        );
        const preparation = Preparation.layer.pipe(
          Layer.provide(controller),
          Layer.provide(Preparation.defaultSettingsLayer),
        );
        const base = Layer.mergeAll(
          Layer.succeed(SqlClient.SqlClient, sql),
          Layer.succeed(Store.ReviewStore, fixture.store),
          Layer.succeed(Source.SourceAccess, source),
          Layer.succeed(Targets.TargetRegistry, registry),
          capacityLayer,
        );
        const targets = Targets.layer.pipe(
          Layer.provideMerge(controller),
          Layer.provideMerge(preparation),
          Layer.provideMerge(docker),
          Layer.provideMerge(base),
        );

        const signal = new AbortController().signal;
        const replays = yield* Effect.gen(function* () {
          const service = yield* Targets.TargetService;
          const checks = yield* Checks.AccessRuleCheck;
          const out: Array<Record<string, unknown>> = [];
          // The read rule is the negative control: it is always replayed, lead or not.
          const plan = new Map<string, { rule: C.AccessRule; from: Array<string> }>();
          const control = profile.rules[0]!;
          plan.set(`${control.method} ${control.path}`, { rule: control, from: ["control"] });
          const unmatched: Array<C.DeepSecurityLead> = [];
          for (const lead of leads) {
            const match = profile.rules.find(
              (r) => r.method === lead.method && r.path === lead.endpoint,
            );
            if (!match) {
              unmatched.push(lead);
              continue;
            }
            const key = `${match.method} ${match.path}`;
            const entry = plan.get(key) ?? { rule: match, from: [] };
            entry.from.push(lead.claim);
            plan.set(key, entry);
          }
          for (const [key, entry] of plan) {
            // Every replay gets its own freshly started and reset copy of the target.
            const target = yield* service.start(snapshot.id, profile.id);
            try {
              const observation = yield* checks.run(target.id, entry.rule, signal);
              out.push({
                route: key,
                from: entry.from,
                buildStatus: target.buildStatus,
                resetStatus: target.resetStatus,
                outcome: observation.outcome,
                ruleHeld: observation.activeReproductionAccepted,
                violationReproduced:
                  observation.outcome === "completed" &&
                  observation.exchanges.some((e) => !e.passed),
                exchanges: observation.exchanges.map((e) => ({
                  actor: e.rule.actorId,
                  expected: e.rule.expectedStatus,
                  status: e.status,
                  body: e.body,
                  passed: e.passed,
                })),
                limitations: observation.limitations,
              });
            } finally {
              yield* service.stop(target.id);
            }
          }
          return { replays: out, unmatched };
        }).pipe(Effect.provide(Checks.layer.pipe(Layer.provideMerge(targets))));
        writeJson("replay.json", { replayedAt: new Date().toISOString(), ...replays });
        expect(replays.replays.length).toBeGreaterThan(0);
      }).pipe(Effect.scoped),
    20 * 60_000,
  );
});
