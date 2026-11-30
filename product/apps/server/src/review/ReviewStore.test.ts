import * as Configuration from "./ReviewConfigurationStore.ts";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import * as CapabilityKey from "./ReviewCapabilityKey.ts";
import * as CapabilityProjection from "./ReviewCapabilityProjection.ts";
import * as PreparationStore from "./input/SecretPreparationStore.ts";
import * as Reports from "./ReportRenderer.ts";
import * as C from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "../persistence/Migrations.ts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Engine from "./AutomatedReviewService.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Schema from "effect/Schema";
import * as Contracts from "../../../../packages/contracts/src/review/contracts.ts";
import { ProviderInstanceId } from "../../../../packages/contracts/src/providerInstance.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";
import * as Tools from "./runners/ReviewTools.ts";
import * as Store from "./ReviewStore.ts";
import * as Result from "./worker/VitestResult.ts";

const decodeT3Connection = Schema.decodeUnknownEffect(
  Configuration.T3ProviderConnectionConfiguration,
);
const decodeCompatibilityConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeMixedSnapshot = Schema.decodeUnknownSync(Contracts.SourceSnapshot);
const decodeMixedJob = Schema.decodeUnknownSync(Contracts.ReviewJob);
const decodeMixedCandidate = Schema.decodeUnknownSync(Contracts.Candidate);
const decodeMixedTask = Schema.decodeUnknownSync(Contracts.RoleTask);
const decodeRoleTask = Schema.decodeUnknownSync(Contracts.RoleTask);
const decodeCandidate = Schema.decodeUnknownSync(Contracts.Candidate);
const decodeArtifactId = Schema.decodeUnknownSync(Contracts.ArtifactId);
const decodeCheckRequest = Schema.decodeUnknownSync(Contracts.CheckRequest);
const decodeJsonObject = Schema.decodeUnknownSync(Contracts.JsonObject);
const decodeReviewJob = Schema.decodeUnknownSync(Contracts.ReviewJob);
const decodeReviewEvent = Schema.decodeUnknownSync(Contracts.ReviewEvent);
const decodeContractTaskId = Schema.decodeUnknownSync(Contracts.TaskId);
const decodeSourceSnapshot = Schema.decodeUnknownSync(Contracts.SourceSnapshot);
const decodeCheckObservation = Schema.decodeUnknownSync(Contracts.CheckObservation);
const decodeFindingDecision = Schema.decodeUnknownSync(Contracts.FindingDecision);
const decodeStoreRunnerResult = Schema.decodeUnknownSync(Contracts.RunnerResult);
const decodeNativeRuntimeVersion = Schema.decodeUnknownSync(Contracts.NativeRuntimeVersion);
const registered = async () => {
  const rig = await makeReviewRig();
  await rig.run(rig.store.putSnapshot(rig.snapshot()));
  return rig;
};
describe("durable review acceptance", () => {
  it.effect.each([
    ["automatic", 6],
    ["detailed", 24],
  ] as const)(
    "%s mixed direct and trusted work shares the exact aggregate reservation ceiling",
    ([mode, ceiling]) =>
      Effect.gen(function* () {
        const store = yield* Store.ReviewStore;
        const budget = yield* Runner.RequestBudget;
        const snapshot = decodeMixedSnapshot({
          id: "mixed-snapshot",
          repositoryId: "repo",
          baseCommit: "base",
          headCommit: "head",
          files: [],
          root: "/fixture/mixed",
          requirementsDigest: "requirements",
          configDigest: "configuration",
        });
        yield* store.putSnapshot(snapshot);
        const route = (connectionId: string) => ({
          connectionId,
          model: "model",
          options: {},
          fallback: null,
        });
        const job = decodeMixedJob({
          id: `mixed-${mode}`,
          state: "queued",
          snapshotId: snapshot.id,
          baseSnapshotId: snapshot.id,
          cancellationReason: null,
          input: {
            repositoryId: "repo",
            mode,
            input: { kind: "committed", baseRef: "base", headRef: "head" },
            profileId: "mixed-profile",
            profileVersion: 1,
            requirements: [],
            exclusions: [],
            limits: null,
            targetProfileId: null,
            nativeContractIntent: "native-trusted-host-v1",
          },
          profile: {
            id: "mixed-profile",
            version: 1,
            routes: {
              discovery: { ...route("native"), nativeContract: "native-trusted-host-v1" },
              investigation: route("chat"),
              challenge: route("messages"),
              reporting: route("responses"),
            },
            limits: {
              jobMs: 900000,
              taskMs: 300000,
              checkMs: 60000,
              preparationMs: 300000,
              modelRequests: 24,
              interventionsPerCandidate: 8,
            },
          },
        });
        yield* store.accept(job, "owner", `mixed-${mode}`, "request-digest");
        const candidate = decodeMixedCandidate({
          id: "mixed-candidate",
          type: "production_defect",
          claim: "Null output",
          conditions: "Empty input",
          expected: "Array",
          path: "app.ts",
          line: 1,
          requirementIds: [],
          sourceArtifactIds: [],
        });
        yield* store.putCandidate(job.id, candidate);
        const tasks = yield* Effect.forEach(
          ["discovery", "investigation", "challenge", "reporting"] as const,
          (role) =>
            Effect.gen(function* () {
              const task = decodeMixedTask({
                id: `mixed-${role}`,
                reviewId: job.id,
                role,
                snapshotId: snapshot.id,
                route: job.profile.routes[role],
                remaining: { ...Store.effectiveLimits(job) },
                contextArtifactIds: [],
              });
              yield* store.putTask(task);
              yield* Tools.bindTaskFocus(
                store,
                task,
                role === "investigation" || role === "challenge" ? [candidate.id] : [],
              );
              return task;
            }),
        );
        const ioStarts: string[] = [];
        const start = (
          task: Contracts.RoleTask,
          kind: Parameters<Runner.RequestBudget["Service"]["reserve"]>[1],
        ) =>
          budget.reserve(task, kind).pipe(Effect.andThen(Effect.sync(() => ioStarts.push(kind))));
        yield* start(tasks[0]!, "native-dispatch");
        yield* start(tasks[1]!, "chat-completions-request");
        yield* start(tasks[2]!, "messages-request");
        for (let index = 3; index < ceiling; index++) yield* start(tasks[3]!, "responses-request");
        expect(ioStarts).toHaveLength(ceiling);
        expect((yield* Effect.flip(start(tasks[3]!, "responses-request"))).code).toBe(
          "REQUEST_LIMIT",
        );
        expect(ioStarts).toHaveLength(ceiling);
        const reservations = (yield* store.events(job.id)).filter(
          (event) => event.type === "model.request-reserved",
        );
        expect(reservations).toHaveLength(ceiling);
        expect(reservations.at(-1)?.payload.requestCount).toBe(ceiling);
        expect(
          reservations.filter((event) => event.payload.kind === "native-dispatch"),
        ).toHaveLength(1);
      }).pipe(
        Effect.provide(
          Engine.requestBudgetLayer.pipe(
            Layer.provideMerge(Store.layer),
            Layer.provideMerge(SqlitePersistenceMemory),
          ),
        ),
      ),
  );

  it("legacy_task_without_recorded_focus_cannot_reserve_paid_work", async () => {
    const rig = await registered();
    try {
      const job = await rig.accept(rig.job(), "owner", "legacy-budget", "digest");
      const task = decodeRoleTask({
        id: "legacy-discovery",
        reviewId: job.id,
        role: "discovery",
        snapshotId: job.snapshotId,
        route: job.profile.routes.discovery,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      expect(
        (await rig.run(Effect.result(rig.store.reserveRequest(task, "native-dispatch"))))._tag,
      ).toBe("Failure");
      expect(
        (await rig.events(job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(0);
    } finally {
      await rig.dispose();
    }
  });
  it("investigation_rounds_share_the_focused_candidate_intervention_limit", async () => {
    const rig = await registered();
    try {
      const job = {
        ...rig.job(),
        input: { ...rig.job().input, mode: "detailed" as const },
        profile: {
          ...rig.job().profile,
          limits: { ...rig.job().profile.limits, modelRequests: 24 },
        },
      };
      await rig.accept(job, "owner", "candidate-rounds", "digest");
      const candidate = decodeCandidate({
        id: "round-finding",
        type: "production_defect",
        claim: "A null return",
        conditions: "Empty input",
        expected: "An array",
        path: "app.ts",
        line: 1,
        requirementIds: [],
        sourceArtifactIds: [],
      });
      await rig.run(rig.store.putCandidate(job.id, candidate));
      const tasks = ["first-specialist", "repair-specialist"].map((id) =>
        decodeRoleTask({
          id,
          reviewId: job.id,
          role: "investigation",
          snapshotId: job.snapshotId,
          route: job.profile.routes.investigation,
          remaining: { ...job.profile.limits, interventionsPerCandidate: 2 },
          contextArtifactIds: [],
        }),
      );
      for (const task of tasks) {
        await rig.run(rig.store.putTask(task));
        await rig.run(Tools.bindTaskFocus(rig.store, task, [candidate.id]));
      }
      const results = await Promise.all(
        [tasks[0]!, tasks[0]!, tasks[1]!, tasks[1]!].map((task) =>
          rig.run(Effect.result(rig.store.reserveRequest(task, "responses-request"))),
        ),
      );
      expect(results.filter((result) => result._tag === "Success")).toHaveLength(2);
    } finally {
      await rig.dispose();
    }
  });
  it("automatic_request_accounting_uses_the_mode_ceiling", async () => {
    const rig = await registered();
    try {
      const job = {
        ...rig.job(),
        profile: {
          ...rig.job().profile,
          limits: { ...rig.job().profile.limits, modelRequests: 24 },
        },
      };
      await rig.accept(job, "owner", "mode-cap", "digest");
      const task = decodeRoleTask({
        id: "automatic-task",
        reviewId: job.id,
        role: "discovery",
        snapshotId: job.snapshotId,
        route: job.profile.routes.discovery,
        remaining: { ...job.profile.limits, modelRequests: 6 },
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      await rig.run(Tools.bindTaskFocus(rig.store, task, []));
      const reservations = await Promise.all(
        Array.from({ length: 9 }, () =>
          rig.run(Effect.result(rig.store.reserveRequest(task, "responses-request"))),
        ),
      );
      expect(reservations.filter((reservation) => reservation._tag === "Success")).toHaveLength(6);
    } finally {
      await rig.dispose();
    }
  });
  it("expired_job_cannot_reserve_another_paid_request", async () => {
    const rig = await registered();
    try {
      const job = await rig.accept(rig.job(), "owner", "expired", "digest");
      const task = decodeRoleTask({
        id: "expired-task",
        reviewId: job.id,
        role: "discovery",
        snapshotId: job.snapshotId,
        route: job.profile.routes.discovery,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      await rig.run(Tools.bindTaskFocus(rig.store, task, []));
      await rig.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{
            body: string;
          }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND sequence = 1`;
          const event = JSON.parse(rows[0]!.body);
          event.at = "1999-01-01T00:00:00Z";
          yield* sql`UPDATE review_events SET body = ${JSON.stringify(event)} WHERE review_id = ${job.id} AND sequence = 1`;
        }),
      );
      expect(
        (await rig.run(Effect.result(rig.store.reserveRequest(task, "native-dispatch"))))._tag,
      ).toBe("Failure");
      expect(
        (await rig.events(job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(0);
    } finally {
      await rig.dispose();
    }
  });
  it("candidate_intervention_intent_is_atomic_and_deduplicated", async () => {
    const rig = await registered();
    try {
      const job = await rig.accept(rig.job(), "owner", "interventions", "digest");
      const candidate = decodeCandidate({
        id: "bounded-finding",
        type: "production_defect",
        claim: "A null return",
        conditions: "Empty input",
        expected: "An array",
        path: "app.ts",
        line: 1,
        requirementIds: [],
        sourceArtifactIds: [],
      });
      await rig.run(rig.store.putCandidate(job.id, candidate));
      const task = decodeRoleTask({
        id: "bounded-investigation",
        reviewId: job.id,
        role: "investigation",
        snapshotId: job.snapshotId,
        route: job.profile.routes.investigation,
        remaining: { ...job.profile.limits, interventionsPerCandidate: 3 },
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      await rig.run(Tools.bindTaskFocus(rig.store, task, [candidate.id]));
      const challenge = decodeRoleTask({
        ...task,
        id: "bounded-challenge",
        role: "challenge",
      });
      await rig.run(rig.store.putTask(challenge));
      await rig.run(Tools.bindTaskFocus(rig.store, challenge, [candidate.id]));
      const requests: Contracts.CheckRequest[] = [];
      for (let index = 0; index < 9; index++) {
        const sourceId = decodeArtifactId(`bounded-source-${index}`);
        await rig.run(
          rig.store.putArtifact({
            id: sourceId,
            reviewId: job.id,
            snapshotId: job.snapshotId,
            kind: "check-source",
            content: { path: "check.test.ts", text: "test" },
            digest: "fixture",
          }),
        );
        const request = decodeCheckRequest({
          taskId: index % 2 ? challenge.id : task.id,
          snapshotId: job.snapshotId,
          checkId: `bounded-${index}`,
          sourceArtifactId: sourceId,
          variantArtifactId: null,
          assertionRequirementIds: [],
          profile: "vitest",
          targetId: null,
        });
        await rig.run(
          rig.store.putArtifact({
            id: decodeArtifactId(`check-request-${request.checkId}`),
            reviewId: job.id,
            snapshotId: job.snapshotId,
            kind: "check-request",
            content: decodeJsonObject(request),
            digest: "fixture",
          }),
        );
        requests.push(request);
      }
      const intents = await Promise.all(
        requests.map((request) =>
          rig.run(
            Effect.result(
              rig.store.registerCheckIntent(request.taskId === task.id ? task : challenge, request),
            ),
          ),
        ),
      );
      expect(intents.filter((intent) => intent._tag === "Success")).toHaveLength(3);
      expect(intents[1]!._tag).toBe("Success");
      const original = intents.findIndex((intent) => intent._tag === "Success");
      await rig.run(
        rig.store.registerCheckIntent(
          requests[original]!.taskId === task.id ? task : challenge,
          requests[original]!,
        ),
      );
      expect(
        (await rig.events(job.id)).filter((event) => event.type === "check.requested"),
      ).toHaveLength(3);
    } finally {
      await rig.dispose();
    }
  });
  it.each(["job", "task", "absolute task"])(
    "check_intent_rejects_an_expired_%s_deadline",
    async (deadline) => {
      const rig = await registered();
      try {
        const job = await rig.accept(rig.job(), "owner", `expired-check-${deadline}`, "digest");
        const candidate = decodeCandidate({
          id: "expired-check-finding",
          type: "production_defect",
          claim: "Null",
          conditions: "Empty",
          expected: "Array",
          path: "app.ts",
          line: 1,
          requirementIds: [],
          sourceArtifactIds: [],
        });
        await rig.run(rig.store.putCandidate(job.id, candidate));
        const task = decodeRoleTask({
          id: "expired-check-task",
          reviewId: job.id,
          role: "investigation",
          snapshotId: job.snapshotId,
          route: job.profile.routes.investigation,
          remaining: job.profile.limits,
          contextArtifactIds: [],
        });
        await rig.run(rig.store.putTask(task));
        await rig.run(Tools.bindTaskFocus(rig.store, task, [candidate.id]));
        const sourceId = decodeArtifactId("expired-check-source");
        await rig.run(
          rig.store.putArtifact({
            id: sourceId,
            reviewId: job.id,
            snapshotId: job.snapshotId,
            kind: "check-source",
            content: { path: "check.test.ts", text: "test" },
            digest: "fixture",
          }),
        );
        const request = decodeCheckRequest({
          taskId: task.id,
          snapshotId: job.snapshotId,
          checkId: "expired",
          sourceArtifactId: sourceId,
          variantArtifactId: null,
          assertionRequirementIds: [],
          profile: "vitest",
          targetId: null,
        });
        await rig.run(
          rig.store.putArtifact({
            id: decodeArtifactId("check-request-expired"),
            reviewId: job.id,
            snapshotId: job.snapshotId,
            kind: "check-request",
            content: decodeJsonObject(request),
            digest: "fixture",
          }),
        );
        if (deadline === "task" || deadline === "absolute task")
          await rig.run(
            rig.store.appendNext(job.id, {
              type: "task.dispatch",
              handler: "dispatch",
              at: deadline === "task" ? "1999-01-01T00:00:00Z" : new Date().toISOString(),
              payload: {
                taskId: task.id,
                ...(deadline === "absolute task" ? { deadline: Date.now() - 1 } : {}),
              },
            }),
          );
        else
          await rig.run(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<{
                body: string;
              }>`SELECT body FROM review_events WHERE review_id = ${job.id} AND sequence = 1`;
              const event = JSON.parse(rows[0]!.body);
              event.at = "1999-01-01T00:00:00Z";
              yield* sql`UPDATE review_events SET body = ${JSON.stringify(event)} WHERE review_id = ${job.id} AND sequence = 1`;
            }),
          );
        const result = await rig.run(Effect.result(rig.store.registerCheckIntent(task, request)));
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") expect(result.failure.code).toBe("TIME_LIMIT");
        expect(
          (await rig.events(job.id)).filter((event) => event.type === "check.requested"),
        ).toHaveLength(0);
      } finally {
        await rig.dispose();
      }
    },
  );
  it("atomic_backend_events_and_reservations_keep_concurrent_progress", async () => {
    const rig = await registered();
    try {
      const job = await rig.accept(rig.job(), "principal", "key", "digest");
      const task = decodeRoleTask({
        id: "accounted-task",
        reviewId: job.id,
        role: "discovery",
        snapshotId: job.snapshotId,
        route: job.profile.routes.discovery,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      await rig.run(Tools.bindTaskFocus(rig.store, task, []));
      const progress = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          rig.run(
            rig.store.appendNext(job.id, {
              type: "review.progress",
              payload: { index },
              at: "2026-10-13T00:00:00Z",
              handler: "information",
            }),
          ),
        ),
      );
      expect(new Set(progress.map((event) => event.sequence)).size).toBe(8);
      const reservations = await Promise.all(
        Array.from({ length: 9 }, () =>
          rig.run(Effect.result(rig.store.reserveRequest(task, "responses-request"))),
        ),
      );
      expect(reservations.filter((result) => result._tag === "Success")).toHaveLength(6);
      expect(
        (await rig.events(job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(6);
      const dispatches = await rig.run(rig.store.listDispatches(job.id));
      expect(dispatches.filter((dispatch) => dispatch.state === "pending")).toHaveLength(1);
      expect(dispatches.filter((dispatch) => dispatch.state === "completed")).toHaveLength(14);
    } finally {
      await rig.dispose();
    }
  });
  it("uncertain_attempt_cannot_be_reset_to_running", async () => {
    const rig = await registered();
    try {
      const job = await rig.accept(rig.job(), "principal", "key", "digest");
      const task = decodeRoleTask({
        id: "uncertain-task",
        reviewId: job.id,
        role: "discovery",
        snapshotId: job.snapshotId,
        route: job.profile.routes.discovery,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      const attempt = {
        id: "paid-attempt",
        taskId: task.id,
        state: "uncertain" as const,
        requestDigest: "exact-request",
        remoteStop: "unknown" as const,
      };
      await rig.run(rig.store.putAttempt(attempt));
      expect(
        (await rig.run(Effect.flip(rig.store.putAttempt({ ...attempt, state: "running" })))).code,
      ).toBe("conflict");
      expect(await rig.run(rig.store.listAttempts(job.id))).toEqual([attempt]);
    } finally {
      await rig.dispose();
    }
  });
  it("idempotent_acceptance_preserves_original_resolution", async () => {
    const rig = await registered();
    try {
      const job = rig.job();
      const first = await rig.run(rig.store.accept(job, "principal", "key", "digest"));
      const changed = decodeReviewJob({
        ...job,
        id: "second-review",
        snapshotId: "later-resolution",
      });
      const replay = await rig.run(rig.store.accept(changed, "principal", "key", "digest"));
      expect(replay).toEqual(first);
      expect(replay.snapshotId).toBe("snapshot-original");
      const rows = await rig.run(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`SELECT COUNT(*) AS count FROM review_jobs`,
        ),
      );
      expect(rows[0]?.count).toBe(1);
      expect(await rig.run(rig.store.findReceipt("principal", "key"))).toMatchObject({
        requestDigest: "digest",
        reviewId: "review-original",
      });
      expect(await rig.run(rig.store.findReceipt("other-principal", "key"))).toBeNull();
    } finally {
      await rig.dispose();
    }
  });
  it("changed_payload_conflicts", async () => {
    const rig = await registered();
    try {
      await rig.run(rig.store.accept(rig.job(), "principal", "key", "digest"));
      const result = await rig.run(
        Effect.flip(rig.store.accept(rig.job(), "principal", "key", "changed")),
      );
      expect(result.code).toBe("conflict");
    } finally {
      await rig.dispose();
    }
  });
  it("duplicate_event_is_not_redispatched", async () => {
    const rig = await registered();
    try {
      const job = rig.job();
      await rig.run(rig.store.accept(job, "principal", "key", "digest"));
      const event = decodeReviewEvent({
        reviewId: job.id,
        sequence: 2,
        type: "task.requested",
        payload: { taskId: "task" },
        at: "2026-10-10T00:00:00Z",
      });
      await rig.run(rig.store.append(event));
      await rig.run(rig.store.append(event));
      expect(await rig.events(job.id)).toHaveLength(2);
      expect(await rig.run(rig.store.listDispatches(job.id))).toHaveLength(2);
      const conflict = await rig.run(
        Effect.flip(rig.store.append({ ...event, payload: { taskId: "changed" } })),
      );
      expect(conflict.code).toBe("conflict");
    } finally {
      await rig.dispose();
    }
  });
  it("interruption_preserves_uncertain_attempt", async () => {
    const rig = await registered();
    try {
      const job = rig.job();
      await rig.run(rig.store.accept(job, "principal", "key", "digest"));
      await rig.run(
        rig.store.putTask(
          decodeRoleTask({
            id: "task",
            reviewId: job.id,
            role: "discovery",
            snapshotId: job.snapshotId,
            route: job.profile.routes.discovery,
            remaining: job.profile.limits,
            contextArtifactIds: [],
          }),
        ),
      );
      await rig.run(
        rig.store.putAttempt({
          id: "attempt",
          taskId: decodeContractTaskId("task"),
          state: "running",
          requestDigest: "request",
          remoteStop: "unknown",
        }),
      );
      await rig.run(rig.store.recoverInterrupted());
      expect(await rig.run(rig.store.listAttempts(job.id))).toMatchObject([
        { state: "uncertain", remoteStop: "unknown" },
      ]);
      expect((await rig.run(rig.store.get(job.id)))?.state).toBe("interrupted");
      expect(await rig.run(rig.store.listDispatches(job.id))).toMatchObject([
        { state: "interrupted" },
      ]);
      await rig.run(rig.store.recoverInterrupted());
      expect(await rig.run(rig.store.listAttempts(job.id))).toMatchObject([{ state: "uncertain" }]);
      expect(await rig.run(rig.store.claimDispatch(job.id, 1))).toBe(false);
    } finally {
      await rig.dispose();
    }
  });
  it("source_lock_identifies_original_upstream_base", () => {
    const root = new URL("../../../../", import.meta.url);
    const lock = JSON.parse(NodeFS.readFileSync(new URL("source-lock.json", root), "utf8"));
    const bytes = NodeFS.readFileSync(new URL("upstream-base-manifest.json", root));
    const manifest = JSON.parse(bytes.toString());
    expect(lock.upstream.repository).toBe("https://github.com/pingdotgg/t3code");
    expect(lock.upstream.revision).toBe("fed41fa88bb27cb4325cb208d571393850bc63c2");
    expect(lock.upstream.baseManifestSha256).toBe(
      NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
    );
    expect(Object.keys(manifest.files)).not.toContain("packages/contracts/src/review/contracts.ts");
    expect(Object.keys(manifest.files)).toContain("LICENSE");
    // Pinned from archive bytes, independent of the edited working tree.
    expect(lock.upstream.baseManifestSha256).toBe(
      "28bc058228f6c0d79625dd3c3138a92204d09a2de42d1c79d1dcfa35bd5afc57",
    );
    expect(manifest.files.LICENSE).toBe(
      "935d8f2af0c703f9c39517ee57cc4930b19d02d533be930b63f0e82f93614b43",
    );
    expect(manifest.files["package.json"]).toBe(
      "54300473a4fe1d750514bc43d4b2e1ed7b3d0b2b92eb561f9d5c3a54abe4a30c",
    );
    expect(manifest.files[".claude/skills"]).toBe(
      NodeCrypto.createHash("sha256").update("../.agents/skills").digest("hex"),
    );
    expect(Object.keys(manifest.files)).toHaveLength(24068);
    expect(Object.keys(manifest.files)).not.toContain("upstream-base-manifest.json");
  });
  it("concurrent_acceptance_has_one_winning_resolution", async () => {
    const rig = await registered();
    try {
      const original = rig.job();
      const alternateSnapshot = decodeSourceSnapshot({
        ...rig.snapshot(),
        id: "snapshot-alternate",
      });
      await rig.run(rig.store.putSnapshot(alternateSnapshot));
      const alternate = decodeReviewJob({
        ...original,
        id: "review-alternate",
        snapshotId: alternateSnapshot.id,
        baseSnapshotId: alternateSnapshot.id,
      });
      const jobs = await Promise.all([
        rig.accept(original, "principal", "same", "digest"),
        rig.accept(alternate, "principal", "same", "digest"),
      ]);
      expect(jobs[0]).toEqual(jobs[1]);
      expect((await rig.run(rig.store.listJobs())).jobs).toHaveLength(1);
      expect(await rig.run(rig.store.listDispatches(jobs[0]!.id))).toHaveLength(1);
    } finally {
      await rig.dispose();
    }
  });
  it("receipt_and_events_survive_database_reopen", async () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "review-store-"));
    const filename = NodePath.join(directory, "state.sqlite");
    let rig = await makeReviewRig({ filename });
    try {
      await rig.run(rig.store.putSnapshot(rig.snapshot()));
      await rig.accept(rig.job(), "principal", "key", "digest");
      await rig.dispose();
      rig = await makeReviewRig({ filename });
      const receipt = await rig.findReceipt("principal", "key");
      expect(receipt?.requestDigest).toBe("digest");
      expect(await rig.get(receipt!.reviewId)).toMatchObject({ snapshotId: "snapshot-original" });
      expect(await rig.events(receipt!.reviewId)).toHaveLength(1);
    } finally {
      await rig.dispose();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
  it("invalid_acceptance_rolls_back_all_durable_work", async () => {
    const rig = await registered();
    try {
      const invalid = decodeReviewJob({
        ...rig.job(),
        baseSnapshotId: "unregistered",
      });
      expect(
        (await rig.run(Effect.flip(rig.store.accept(invalid, "principal", "key", "digest")))).code,
      ).toBe("ownership");
      expect(await rig.findReceipt("principal", "key")).toBeNull();
      expect((await rig.run(rig.store.listJobs())).jobs).toHaveLength(0);
      expect(await rig.events(invalid.id)).toHaveLength(0);
      expect(await rig.run(rig.store.listDispatches(invalid.id))).toHaveLength(0);
    } finally {
      await rig.dispose();
    }
  });
  it("source_artifacts_precede_acceptance_and_evidence_enforces_ownership", async () => {
    const rig = await registered();
    try {
      const job = rig.job();
      const sourceId = decodeArtifactId("source");
      await rig.run(
        rig.store.putArtifact({
          id: sourceId,
          reviewId: null,
          snapshotId: job.snapshotId,
          kind: "source",
          content: { text: "fixture source" },
          digest: "digest",
        }),
      );
      expect(await rig.run(rig.store.getArtifact(sourceId))).toMatchObject({ reviewId: null });
      expect(
        (
          await rig.run(
            Effect.flip(
              rig.store.putArtifact({
                id: sourceId,
                reviewId: null,
                snapshotId: job.snapshotId,
                kind: "model",
                content: {},
                digest: "digest",
              }),
            ),
          )
        ).code,
      ).toBe("ownership");
      await rig.accept(job, "principal", "key", "digest");
      const task = decodeRoleTask({
        id: "task",
        reviewId: job.id,
        role: "investigation",
        snapshotId: job.snapshotId,
        route: job.profile.routes.investigation,
        remaining: job.profile.limits,
        contextArtifactIds: [sourceId],
      });
      await rig.run(rig.store.putTask(task));
      const candidate = decodeCandidate({
        id: "finding",
        type: "production_defect",
        claim: "fixture",
        conditions: "fixture",
        expected: "fixture",
        path: "src.ts",
        line: 1,
        requirementIds: [],
        sourceArtifactIds: [sourceId],
      });
      await rig.run(rig.store.putCandidate(job.id, candidate));
      const observation = decodeCheckObservation({
        id: "observation",
        request: {
          taskId: task.id,
          snapshotId: job.snapshotId,
          checkId: "fixture-check",
          sourceArtifactId: sourceId,
          variantArtifactId: null,
          assertionRequirementIds: [],
          profile: "vitest",
          targetId: null,
        },
        outcome: "completed",
        exitCode: 0,
        resultArtifactId: null,
        environmentDigest: "fixture-environment",
        truncated: false,
      });
      const wrongTask = decodeCheckObservation({
        ...observation,
        request: { ...observation.request, taskId: "unknown-task" },
      });
      expect((await rig.run(Effect.flip(rig.store.putObservation(job.id, wrongTask)))).code).toBe(
        "ownership",
      );
      const wrongSnapshot = decodeCheckObservation({
        ...observation,
        request: { ...observation.request, snapshotId: "unregistered-snapshot" },
      });
      expect(
        (await rig.run(Effect.flip(rig.store.putObservation(job.id, wrongSnapshot)))).code,
      ).toBe("ownership");
      await rig.run(rig.store.putObservation(job.id, observation));
      const decision = decodeFindingDecision({
        findingId: candidate.id,
        type: candidate.type,
        severity: "high",
        evidenceState: "Reproduced regression",
        requirementIds: [],
        observationIds: [observation.id],
        limitations: [],
      });
      const invalidDecision = decodeFindingDecision({
        ...decision,
        observationIds: ["missing-observation"],
      });
      expect(
        (await rig.run(Effect.flip(rig.store.putDecision(job.id, invalidDecision)))).code,
      ).toBe("ownership");
      await rig.run(rig.store.putDecision(job.id, decision));
      expect(await rig.observations(job.id)).toEqual([observation]);
      expect(await rig.run(rig.store.listDecisions(job.id))).toEqual([decision]);
      expect(await rig.run(rig.store.listCandidates(job.id))).toEqual([candidate]);
      expect(await rig.run(rig.store.listTasks(job.id))).toEqual([task]);
      expect(
        (await rig.run(Effect.flip(rig.store.putSnapshot({ ...rig.snapshot(), root: "/changed" }))))
          .code,
      ).toBe("conflict");
      expect(await rig.run(rig.store.getSnapshot(job.snapshotId))).toEqual(rig.snapshot());
    } finally {
      await rig.dispose();
    }
  });
  it("updates_only_lifecycle_fields_and_dispatch_claim_is_single_use", async () => {
    const rig = await registered();
    try {
      const job = await rig.accept(rig.job(), "principal", "key", "digest");
      const update = {
        state: "running" as const,
        input: { ...job.input, repositoryId: "attacker" },
        snapshotId: "attacker-snapshot",
      };
      const updated = await rig.run(rig.store.updateJob(job.id, update));
      expect(updated.input).toEqual(job.input);
      expect(updated.snapshotId).toBe(job.snapshotId);
      expect(await rig.run(rig.store.claimDispatch(job.id, 1))).toBe(true);
      expect(await rig.run(rig.store.claimDispatch(job.id, 1))).toBe(false);
      await rig.run(rig.store.completeDispatch(job.id, 1));
      expect(await rig.run(rig.store.listDispatches(job.id))).toMatchObject([
        { state: "completed" },
      ]);
      expect((await rig.run(rig.store.listJobs({ repositoryIds: ["unauthorized"] }))).jobs).toEqual(
        [],
      );
    } finally {
      await rig.dispose();
    }
  });
  it.effect("migration_preserves_legacy_t3_fixture_records", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 56 });
      yield* sql`INSERT INTO auth_pairing_links (id, credential, method, scopes, subject, created_at, expires_at, consumed_at, revoked_at) VALUES ('legacy-link', 'synthetic-token', 'fixture', '["read"]', 'legacy-subject', '2026-01-01', '2026-01-02', NULL, NULL)`;
      const before = yield* sql`SELECT * FROM auth_pairing_links WHERE id = 'legacy-link'`;
      const migrations = yield* runMigrations();
      expect(migrations).toEqual([
        [57, "ReviewFoundation"],
        [58, "ReviewConfiguration"],
        [59, "ReviewConnectionCapabilities"],
        [60, "ReviewAttemptCapabilities"],
        [61, "ReviewDeepSecurityAttempts"],
        [62, "ReviewDeepSecuritySettings"],
        [63, "ReviewTargets"],
        [64, "SecurityCoverage"],
        [65, "ReviewFindingProjection"],
        [66, "SecurityCoverageReuse"],
        [67, "ReviewMonitors"],
        [68, "ReviewDeepSecurityAttemptIdentity"],
      ]);
      expect(yield* sql`SELECT * FROM auth_pairing_links WHERE id = 'legacy-link'`).toEqual(before);
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
      expect(yield* runMigrations()).toEqual([]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
  it("named_scenarios_drive_real_store_and_registry_is_per_instance", async () => {
    const rig = await makeReviewRig({ fixtures: { custom: { label: "fixture" } } });
    try {
      const result = await rig.check("idempotent_acceptance_preserves_original_resolution");
      expect(result.jobCount).toBe(1);
      expect(result.snapshotId).toBe(result.originalSnapshotId);
      const fixture = rig.fixture("custom") as { label: string };
      fixture.label = "changed";
      expect(rig.fixture("custom")).toEqual({ label: "fixture" });
      rig.advance(750);
      expect(rig.now()).toBe(750);
      const runner = rig.deferredRunner("task");
      const resultFixture = decodeStoreRunnerResult({
        status: "completed",
        artifact: null,
        actualConnectionId: "connection",
        actualModel: "fixture",
        usage: null,
        remoteStop: "confirmed",
      });
      runner.resolve(resultFixture);
      expect(await runner.result).toEqual(resultFixture);
      await expect(rig.check("missing")).rejects.toThrow("Unknown scenario");
    } finally {
      await rig.dispose();
    }
  });

  it("all_registered_scenarios_execute_subjects", async () => {
    for (const name of [
      "changed_payload_conflicts",
      "duplicate_event_is_not_redispatched",
      "interruption_preserves_uncertain_attempt",
      "source_lock_identifies_original_upstream_base",
    ]) {
      const rig = await makeReviewRig();
      try {
        expect(await rig.check(name)).toHaveProperty("checked", true);
      } finally {
        await rig.dispose();
      }
    }
  });
  it("fixture_registration_is_fixed_at_rig_construction", async () => {
    const fixtures = { registered: { value: "original" } };
    const scenario = async () => ({ value: "original" });
    const scenarios = { registered: scenario };
    const rig = await makeReviewRig({ fixtures, scenarios });
    try {
      fixtures.registered.value = "changed";
      scenarios.registered = async () => ({ value: "changed" });
      expect(rig.fixture("registered")).toEqual({ value: "original" });
      expect(await rig.check("registered")).toEqual({ value: "original" });
    } finally {
      await rig.dispose();
    }
  });
});

const decodeProfile = Schema.decodeUnknownSync(Contracts.ReviewProfile);
const decodeNativeTask = Schema.decodeUnknownSync(Contracts.RoleTask);
const decodeSafeIdentifier = Schema.decodeUnknownSync(Contracts.NativeSafeIdentifier);
const decodeTaskId = Schema.decodeUnknownSync(Contracts.TaskId);
const decodeProviderInstance = Schema.decodeUnknownSync(ProviderInstanceId);
const decodeNativePrivate = Schema.decodeUnknownSync(Store.NativePrivateFacts);
const decodeNativeRunnerResult = Schema.decodeUnknownSync(C.RunnerResult);
const decodeNativeOutputId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeCompletionNativeFacts = Schema.decodeUnknownSync(C.NativeExecutionFacts);
const trustedConnection = {
  id: "native-trusted",
  identity: "native-trusted",
  label: "Native",
  kind: "claude-native",
  nativeContract: "native-trusted-host-v1",
  inventoryContract: "review-four-operational-v1",
  launchBuilderVersion: "review-native-trusted-host-launch-v1",
  providerInstanceId: "claude-work",
  providerBindingIdentity: "binding-1",
  executable: "/private/canary/claude",
  executableDigest: "b".repeat(64),
  expectedRuntimeVersion: "2.1.295",
  osHome: "/private/canary/home",
  configDir: "/private/canary/config",
};
const nativeRoute = {
  connectionId: trustedConnection.id,
  model: "fixture-model",
  options: {},
  nativeContract: "native-trusted-host-v1",
  fallback: null,
};
/** A registered trusted-route task with a running attempt and exactly one persisted reservation. */
const nativeFixture = async () => {
  const rig = await registered();
  await rig.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO review_configuration_connections (id, body) VALUES (${trustedConnection.id}, ${JSON.stringify(trustedConnection)})`;
    }),
  );
  const base = rig.job();
  const profile = decodeProfile({
    ...base.profile,
    routes: {
      discovery: nativeRoute,
      investigation: nativeRoute,
      challenge: nativeRoute,
      reporting: nativeRoute,
    },
  });
  const job = await rig.accept(
    { ...base, input: { ...base.input, nativeContractIntent: "native-trusted-host-v1" }, profile },
    "owner",
    "native-progress",
    "digest",
  );
  const task = decodeNativeTask({
    id: "native-task",
    reviewId: job.id,
    role: "discovery",
    snapshotId: job.snapshotId,
    route: nativeRoute,
    remaining: job.profile.limits,
    contextArtifactIds: [],
  });
  await rig.run(rig.store.putTask(task));
  await rig.run(Tools.bindTaskFocus(rig.store, task, []));
  const attempt: Store.StoredAttempt = {
    id: `model-attempt-${task.id}`,
    taskId: task.id,
    state: "running",
    requestDigest: Result.digest(Result.canonicalJson(task)),
    remoteStop: "unknown",
  };
  await rig.run(rig.store.putAttempt(attempt));
  const reservation = await rig.run(rig.store.reserveRequest(task, "native-dispatch"));
  const record = (fact: unknown) =>
    rig.run(
      Effect.result(
        rig.store.recordNativeProgress(task.id, attempt.id, fact as Store.NativeProgress),
      ),
    );
  const nativeEvents = async () =>
    (await rig.events(job.id)).filter((event) => event.type === "native.progress");
  const stored = async () => (await rig.run(rig.store.listAttempts(job.id)))[0]!;
  return { rig, job, task, attempt, reservation, record, nativeEvents, stored };
};
const preparedFact = {
  phase: "prepared",
  descriptorId: "descriptor-1",
  compatibilityEvidenceId: "evidence-1",
  measuredExecutableDigest: "b".repeat(64),
  checkedAt: "2026-10-17T10:00:00.000Z",
  private: {
    schemaVersion: 1,
    configuredExecutable: "/private/canary/claude",
    resolvedExecutable: "/private/canary/real/claude",
    device: "16777220",
    inode: "123456",
    sizeBytes: 4096,
    mtimeMs: 1760000000000,
  },
};
const initializedFact = {
  phase: "initialized",
  initialization: "accepted",
  observedRuntimeVersion: "2.1.295",
  actualModel: "reported-model",
  cwdMatched: true,
  inventoryMatched: true,
  mcpSource: "dynamic",
};
const disposedFact = {
  phase: "disposed",
  childExited: true,
  endpointClosed: true,
  toolsSettled: true,
  streamsClosed: true,
  disposalDeadlineExceeded: false,
};
const progressThroughTerminal = async (fixture: Awaited<ReturnType<typeof nativeFixture>>) => {
  const { record, reservation } = fixture;
  for (const fact of [
    preparedFact,
    { phase: "spawn-attempted", reservationSequence: reservation.event.sequence },
    initializedFact,
    { phase: "terminal", terminal: "normal", reportedModelUnsafe: false },
  ])
    expect((await record(fact))._tag).toBe("Success");
};
/** Complete actual monotonic progress, then expose an envelope tied to that exact original attempt. */
const nativeCompletionFixture = async () => {
  const fixture = await nativeFixture();
  const { rig, job, task, attempt, record, stored } = fixture;
  await rig.run(rig.store.updateJob(job.id, { state: "running" }));
  await rig.run(
    rig.store.appendNext(job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      at: new Date().toISOString(),
      payload: { taskId: task.id, attemptId: attempt.id, role: task.role },
    }),
  );
  await progressThroughTerminal(fixture);
  expect((await record(disposedFact))._tag).toBe("Success");
  const original = await stored();
  const output = decodeNativeRunnerResult({
    status: "completed",
    artifact: { role: "discovery", candidates: [], reviewedPaths: [], unreviewedPaths: [] },
    actualConnectionId: task.route.connectionId,
    actualModel: original.native!.actualModel,
    usage: null,
    remoteStop: "unknown",
    native: original.native,
  });
  const outputId = decodeNativeOutputId(`role-output-${task.id}`);
  return { ...fixture, original, output, outputId };
};
describe("atomic native completion", () => {
  it("commits the exact artifact attempt and event with original private facts", async () => {
    const f = await nativeCompletionFixture();
    try {
      expect(await f.rig.run(f.rig.store.completeNativeTask(f.task, f.attempt.id, f.output))).toBe(
        "completed",
      );
      expect(await f.stored()).toEqual({ ...f.original, state: "completed" });
      expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toMatchObject({
        kind: "role-artifact",
        content: f.output.artifact,
      });
      const completed = (await f.rig.events(f.job.id)).filter(
        (event) => event.type === "task.completed",
      );
      expect(completed).toHaveLength(1);
      expect(completed[0]!.payload).toMatchObject({
        artifactId: f.outputId,
        native: f.original.native,
        remoteStop: "unknown",
      });
      expect(JSON.stringify(completed)).not.toContain("/private/canary");
    } finally {
      await f.rig.dispose();
    }
  });
  it.each([
    "task",
    "attempt",
    "native",
    "model",
    "connection",
    "remote stop",
    "binding",
    "settled attempt",
  ] as const)("rejects a changed %s without publishing any partial completion", async (changed) => {
    const f = await nativeCompletionFixture();
    try {
      const task =
        changed === "task" ? { ...f.task, remaining: { ...f.task.remaining, taskMs: 1 } } : f.task;
      const output = {
        ...f.output,
        ...(changed === "native"
          ? { native: { ...f.output.native!, actualModel: decodeSafeIdentifier("forged") } }
          : {}),
        ...(changed === "model" ? { actualModel: "forged" } : {}),
        ...(changed === "connection"
          ? { actualConnectionId: decodeCompatibilityConnectionId("foreign") }
          : {}),
        ...(changed === "remote stop" ? { remoteStop: "confirmed" as const } : {}),
      };
      if (changed === "settled attempt")
        await f.rig.run(f.rig.store.putAttempt({ ...f.attempt, state: "uncertain" }));
      if (changed === "binding") {
        // Simulate corrupt persisted provenance without changing immutable connection history.
        const native = decodeCompletionNativeFacts({
          ...f.original.native!,
          providerBindingIdentity: "different",
        });
        output.native = native;
        await f.rig.run(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`UPDATE review_attempts SET body = ${JSON.stringify({ ...f.original, native })} WHERE id = ${f.attempt.id}`;
          }),
        );
      }
      const before = await f.stored();
      expect(
        (
          await f.rig.run(
            Effect.result(
              f.rig.store.completeNativeTask(
                task,
                changed === "attempt" ? "foreign" : f.attempt.id,
                output,
              ),
            ),
          )
        )._tag,
      ).toBe("Failure");
      expect(await f.stored()).toEqual(before);
      expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
      expect((await f.rig.events(f.job.id)).some((event) => event.type === "task.completed")).toBe(
        false,
      );
    } finally {
      await f.rig.dispose();
    }
  });
  it.each(["cancel", "task deadline", "job deadline"] as const)(
    "%s winning retains a controlled cancelled attempt with no accepted output",
    async (winner) => {
      const f = await nativeCompletionFixture();
      try {
        if (winner === "cancel")
          await f.rig.run(
            f.rig.store.updateJob(f.job.id, {
              state: "cancelling",
              cancellationReason: "owner requested stop",
            }),
          );
        else
          await f.rig.run(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const rows = yield* sql<{
                sequence: number;
                body: string;
              }>`SELECT sequence, body FROM review_events WHERE review_id = ${f.job.id}`;
              const row = rows.find((entry) =>
                winner === "job deadline"
                  ? entry.sequence === 1
                  : JSON.parse(entry.body).type === "task.dispatch",
              )!;
              const original = JSON.parse(row.body);
              yield* sql`UPDATE review_events SET body = ${JSON.stringify({ ...original, at: "1999-01-01T00:00:00.000Z" })} WHERE review_id = ${f.job.id} AND sequence = ${row.sequence}`;
            }),
          );
        expect(
          await f.rig.run(f.rig.store.completeNativeTask(f.task, f.attempt.id, f.output)),
        ).toBe(winner === "cancel" ? "cancelled" : "expired");
        expect(await f.stored()).toEqual({ ...f.original, state: "cancelled" });
        expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
        const events = await f.rig.events(f.job.id);
        expect(events.some((event) => event.type === "task.completed")).toBe(false);
        expect(events.at(-1)!.payload).toMatchObject({
          code: winner === "cancel" ? "CANCELLED" : "TIME_LIMIT",
          remoteStop: "unknown",
        });
        expect(
          await f.rig.run(f.rig.store.listNativeCompatibility([f.task.route.connectionId])),
        ).toMatchObject([{ state: "failed" }]);
      } finally {
        await f.rig.dispose();
      }
    },
  );
  it("rolls back every completion write when the final event cannot persist", async () => {
    const f = await nativeCompletionFixture();
    try {
      await f.rig.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`CREATE TRIGGER deny_native_completion BEFORE INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'task.completed' BEGIN SELECT RAISE(ABORT, 'fixture completion persistence failure'); END`;
        }),
      );
      expect(
        (
          await f.rig.run(
            Effect.result(f.rig.store.completeNativeTask(f.task, f.attempt.id, f.output)),
          )
        )._tag,
      ).toBe("Failure");
      expect(await f.stored()).toEqual(f.original);
      expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
      expect((await f.rig.events(f.job.id)).some((event) => event.type === "task.completed")).toBe(
        false,
      );
    } finally {
      await f.rig.dispose();
    }
  });
});
describe("native progress", () => {
  it("native_progress_records_monotonic_public_facts_and_keeps_filesystem_facts_private", async () => {
    const fixture = await nativeFixture();
    try {
      const { rig, job, reservation, record, nativeEvents, stored } = fixture;
      await progressThroughTerminal(fixture);
      expect((await record(disposedFact))._tag).toBe("Success");
      const attempt = await stored();
      expect(attempt.native).toMatchObject({
        contract: "native-trusted-host-v1",
        taskId: "native-task",
        attemptId: "model-attempt-native-task",
        connectionIdentity: "native-trusted",
        providerInstanceId: "claude-work",
        providerBindingIdentity: "binding-1",
        descriptorId: "descriptor-1",
        compatibilityEvidenceId: "evidence-1",
        expectedExecutableDigest: "b".repeat(64),
        measuredExecutableDigest: "b".repeat(64),
        observedRuntimeVersion: "2.1.295",
        actualModel: "reported-model",
        reservationSequence: reservation.event.sequence,
        spawn: "attempted",
        initialization: "accepted",
        terminal: "normal",
        localStop: "confirmed-owned-resources",
        childExited: true,
        disposalDeadlineExceeded: false,
        descendantStop: "unknown",
      });
      expect(attempt.nativePrivate?.resolvedExecutable).toBe("/private/canary/real/claude");
      const events = await nativeEvents();
      expect(events.map((event) => event.payload.phase)).toEqual([
        "prepared",
        "spawn-attempted",
        "initialized",
        "terminal",
        "disposed",
      ]);
      // Filesystem projections, connection auth locations and executable paths stay in the private body.
      expect(JSON.stringify(await rig.events(job.id))).not.toContain("/private/canary");
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_progress_repeats_identically_but_conflicts_without_changing_history", async () => {
    const fixture = await nativeFixture();
    try {
      const { record, reservation, nativeEvents, stored } = fixture;
      await record(preparedFact);
      await record({ phase: "spawn-attempted", reservationSequence: reservation.event.sequence });
      const before = { events: (await nativeEvents()).length, attempt: await stored() };
      expect(
        (
          await record({
            phase: "spawn-attempted",
            reservationSequence: reservation.event.sequence,
          })
        )._tag,
      ).toBe("Success");
      expect((await nativeEvents()).length).toBe(before.events);
      expect(await stored()).toEqual(before.attempt);
      expect((await record({ ...preparedFact, descriptorId: "descriptor-2" }))._tag).toBe(
        "Failure",
      );
      expect(
        (
          await record({
            ...preparedFact,
            private: { ...preparedFact.private, resolvedExecutable: "/private/canary/other" },
          })
        )._tag,
      ).toBe("Failure");
      expect((await nativeEvents()).length).toBe(before.events);
      expect(await stored()).toEqual(before.attempt);
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_progress_refuses_foreign_unregistered_and_unreserved_facts_without_events", async () => {
    const fixture = await nativeFixture();
    try {
      const { rig, task, attempt, reservation, record, nativeEvents, stored } = fixture;
      const failures = [
        await rig.run(
          Effect.result(
            rig.store.recordNativeProgress(
              task.id,
              "model-attempt-other",
              preparedFact as unknown as Store.NativeProgress,
            ),
          ),
        ),
        await rig.run(
          Effect.result(
            rig.store.recordNativeProgress(
              decodeTaskId("other-task"),
              attempt.id,
              preparedFact as unknown as Store.NativeProgress,
            ),
          ),
        ),
        await record({ ...preparedFact, measuredExecutableDigest: "c".repeat(64) }),
        await record({ ...preparedFact, extra: true }),
        await record({ ...preparedFact, private: { ...preparedFact.private, extra: "field" } }),
        await record({ ...preparedFact, descriptorId: "https://private.invalid/path" }),
        await record({
          ...preparedFact,
          private: { ...preparedFact.private, resolvedExecutable: "/" + "x".repeat(4096) },
        }),
        await record({
          ...preparedFact,
          private: {
            ...preparedFact.private,
            providerUsage: { private: "provider-private-canary" },
          },
        }),
      ];
      expect(failures.map((entry) => entry._tag)).toEqual(Array(8).fill("Failure"));
      await record(preparedFact);
      const mismatches = [
        await record({
          phase: "spawn-attempted",
          reservationSequence: reservation.event.sequence + 1,
        }),
        await record({ phase: "spawn-attempted", reservationSequence: 1 }),
      ];
      expect(mismatches.map((entry) => entry._tag)).toEqual(["Failure", "Failure"]);
      expect((await nativeEvents()).map((event) => event.payload.phase)).toEqual(["prepared"]);
      expect((await stored()).native?.spawn).toBe("not-attempted");
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_progress_cannot_skip_reorder_or_manufacture_observations", async () => {
    const fixture = await nativeFixture();
    try {
      const { record, reservation, nativeEvents } = fixture;
      // Nothing may precede preparation, including a failure that claims a normal terminal result.
      expect((await record(initializedFact))._tag).toBe("Failure");
      expect(
        (await record({ phase: "terminal", terminal: "normal", reportedModelUnsafe: false }))._tag,
      ).toBe("Failure");
      expect((await record(disposedFact))._tag).toBe("Failure");
      await record(preparedFact);
      expect((await record(initializedFact))._tag).toBe("Failure");
      await record({ phase: "spawn-attempted", reservationSequence: reservation.event.sequence });
      // A normal terminal needs an accepted initialization; a transport failure does not.
      expect(
        (await record({ phase: "terminal", terminal: "normal", reportedModelUnsafe: false }))._tag,
      ).toBe("Failure");
      expect(
        (
          await record({
            ...initializedFact,
            initialization: "accepted",
            cwdMatched: false,
          })
        )._tag,
      ).toBe("Failure");
      expect(
        (
          await record({
            phase: "terminal",
            terminal: "transport-error",
            reportedModelUnsafe: false,
          })
        )._tag,
      ).toBe("Success");
      // Earlier phases cannot be introduced after later facts.
      expect((await record(initializedFact))._tag).toBe("Failure");
      expect((await nativeEvents()).map((event) => event.payload.phase)).toEqual([
        "prepared",
        "spawn-attempted",
        "terminal",
      ]);
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_progress_survives_ordinary_attempt_updates_and_rejects_replacement", async () => {
    const fixture = await nativeFixture();
    try {
      const { rig, attempt, record, stored } = fixture;
      await progressThroughTerminal(fixture);
      const facts = (await stored()).native;
      const privateFacts = (await stored()).nativePrivate;
      // The engine writes attempt state without native fields; the observed facts must remain.
      await rig.run(rig.store.putAttempt({ ...attempt, state: "failed", remoteStop: "unknown" }));
      expect(await stored()).toMatchObject({
        state: "failed",
        native: facts,
        nativePrivate: privateFacts,
      });
      const replacement = await rig.run(
        Effect.result(
          rig.store.putAttempt({
            ...attempt,
            state: "failed",
            remoteStop: "unknown",
            native: {
              ...facts!,
              actualModel: decodeSafeIdentifier("other-model"),
            },
          }),
        ),
      );
      expect(replacement._tag).toBe("Failure");
      const injection = await rig.run(
        Effect.result(
          rig.store.putAttempt({
            ...attempt,
            state: "failed",
            remoteStop: "unknown",
            nativePrivate: { ...privateFacts!, resolvedExecutable: "/private/canary/other" },
          }),
        ),
      );
      expect(injection._tag).toBe("Failure");
      expect((await record(preparedFact))._tag).toBe("Success");
      expect(await stored()).toMatchObject({ native: facts, nativePrivate: privateFacts });
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_facts_cannot_be_injected_through_an_ordinary_attempt_write", async () => {
    const fixture = await nativeFixture();
    try {
      const { rig, attempt, task, stored } = fixture;
      const facts = await rig.run(
        Store.initialNativeFacts(
          {
            identity: decodeSafeIdentifier("native-trusted"),
            providerInstanceId: decodeProviderInstance("claude-work"),
            providerBindingIdentity: decodeSafeIdentifier("binding-1"),
            expectedRuntimeVersion: decodeNativeRuntimeVersion("2.1.295"),
            executableDigest: "b".repeat(64),
          },
          task.id,
          attempt.id,
        ),
      );
      const injections = [
        { ...attempt, native: facts },
        { ...attempt, nativePrivate: decodeNativePrivate(preparedFact.private) },
      ];
      for (const injected of injections)
        expect((await rig.run(Effect.result(rig.store.putAttempt(injected))))._tag).toBe("Failure");
      expect((await stored()).native).toBeUndefined();
      expect((await stored()).nativePrivate).toBeUndefined();
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_late_disposal_after_uncertain_attempt_appends_evidence_without_rewriting_it", async () => {
    const fixture = await nativeFixture();
    try {
      const { rig, attempt, record, nativeEvents, stored } = fixture;
      await progressThroughTerminal(fixture);
      // The deadline expired with the child still unconfirmed: this is the immutable outcome.
      const unconfirmed = { ...disposedFact, childExited: false, disposalDeadlineExceeded: true };
      expect((await record(unconfirmed))._tag).toBe("Success");
      await rig.run(
        rig.store.putAttempt({ ...attempt, state: "uncertain", remoteStop: "unknown" }),
      );
      const uncertain = await stored();
      expect(uncertain.native).toMatchObject({
        localStop: "unknown",
        childExited: false,
        disposalDeadlineExceeded: true,
      });
      const late = { ...disposedFact, disposalDeadlineExceeded: true };
      expect((await record(late))._tag).toBe("Success");
      expect(await stored()).toEqual(uncertain);
      const events = await nativeEvents();
      expect(events.map((event) => [event.payload.phase, event.payload.late ?? false])).toEqual([
        ["prepared", false],
        ["spawn-attempted", false],
        ["initialized", false],
        ["terminal", false],
        ["disposed", false],
        ["disposed", true],
      ]);
      expect(events.at(-1)?.payload.native).toMatchObject({
        localStop: "confirmed-owned-resources",
        disposalDeadlineExceeded: true,
      });
      // The acknowledgement is itself idempotent and cannot change into different evidence.
      expect((await record(late))._tag).toBe("Success");
      expect((await record({ ...late, toolsSettled: false }))._tag).toBe("Failure");
      expect((await nativeEvents()).length).toBe(events.length);
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_progress_downgrades_only_unsafe_reported_models_to_unknown", async () => {
    const fixture = await nativeFixture();
    try {
      const { record, reservation, nativeEvents, stored } = fixture;
      await record(preparedFact);
      await record({ phase: "spawn-attempted", reservationSequence: reservation.event.sequence });
      await record(initializedFact);
      await record({ phase: "terminal", terminal: "refused", reportedModelUnsafe: true });
      expect((await stored()).native?.actualModel).toBe("unknown");
      // The accepted initialization remains the historical event.
      expect((await nativeEvents())[2]?.payload.native).toMatchObject({
        actualModel: "reported-model",
      });
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_progress_admits_launch_only_while_active_but_still_records_closing_facts", async () => {
    const fixture = await nativeFixture();
    try {
      const { rig, job, reservation, record, stored } = fixture;
      await record(preparedFact);
      await rig.run(
        rig.store.updateJob(job.id, { state: "cancelling", cancellationReason: "owner" }),
      );
      expect(
        (
          await record({
            phase: "spawn-attempted",
            reservationSequence: reservation.event.sequence,
          })
        )._tag,
      ).toBe("Failure");
      expect(
        (
          await record({
            phase: "terminal",
            terminal: "transport-error",
            reportedModelUnsafe: false,
          })
        )._tag,
      ).toBe("Success");
      expect((await record({ ...disposedFact, childExited: false }))._tag).toBe("Success");
      expect((await stored()).native).toMatchObject({
        spawn: "not-attempted",
        localStop: "not-started",
      });
    } finally {
      await fixture.rig.dispose();
    }
  });
  it("native_progress_rejects_a_non_trusted_task_route", async () => {
    const rig = await registered();
    try {
      const job = await rig.accept(rig.job(), "owner", "direct", "digest");
      const task = decodeNativeTask({
        id: "direct-task",
        reviewId: job.id,
        role: "discovery",
        snapshotId: job.snapshotId,
        route: job.profile.routes.discovery,
        remaining: job.profile.limits,
        contextArtifactIds: [],
      });
      await rig.run(rig.store.putTask(task));
      const attempt: Store.StoredAttempt = {
        id: "direct-attempt",
        taskId: task.id,
        state: "running",
        requestDigest: Result.digest(Result.canonicalJson(task)),
        remoteStop: "unknown",
      };
      await rig.run(rig.store.putAttempt(attempt));
      const result = await rig.run(
        Effect.result(
          rig.store.recordNativeProgress(
            task.id,
            attempt.id,
            preparedFact as unknown as Store.NativeProgress,
          ),
        ),
      );
      expect(result._tag).toBe("Failure");
      expect(
        (await rig.events(job.id)).filter((event) => event.type === "native.progress"),
      ).toEqual([]);
    } finally {
      await rig.dispose();
    }
  });
});

describe("retained native compatibility", () => {
  it("native compatibility uses the latest original attempt per exact connection model role", async () => {
    const f = await nativeFixture();
    const { rig, task, attempt, record } = f;
    const query = () => rig.run(rig.store.listNativeCompatibility([task.route.connectionId]));
    try {
      expect(await rig.run(rig.store.listNativeCompatibility([]))).toEqual([]);
      expect(await query()).toMatchObject([
        {
          connectionId: "native-trusted",
          role: "discovery",
          requestedModel: "fixture-model",
          state: "unverified",
          native: null,
        },
      ]);
      await progressThroughTerminal(f);
      expect((await record(disposedFact))._tag).toBe("Success");
      await rig.run(rig.store.putAttempt({ ...attempt, state: "completed" }));
      expect(await query()).toMatchObject([
        {
          state: "compatible-at-last-attempt",
          checkedAt: preparedFact.checkedAt,
          native: { actualModel: "reported-model", localStop: "confirmed-owned-resources" },
        },
      ]);
      const later = { ...task, id: decodeNativeTask({ ...task, id: "later-native-task" }).id };
      await rig.run(rig.store.putTask(later));
      await rig.run(
        rig.store.putAttempt({
          ...attempt,
          id: "later-attempt",
          taskId: later.id,
          state: "failed",
          requestDigest: Result.digest(Result.canonicalJson(later)),
        }),
      );
      await rig.run(
        rig.store.appendNext(f.job.id, {
          type: "task.limited",
          handler: "information",
          at: "2026-10-17T11:00:00.000Z",
          payload: { taskId: later.id, code: "NATIVE_UNAVAILABLE" },
        }),
      );
      expect(await query()).toMatchObject([
        { state: "unsupported", checkedAt: "2026-10-17T11:00:00.000Z", native: null },
      ]);
      expect(
        await rig.run(
          rig.store.listNativeCompatibility([
            decodeCompatibilityConnectionId("different-connection"),
          ]),
        ),
      ).toEqual([]);
      expect(JSON.stringify(await query())).not.toContain("/private/canary");
    } finally {
      await rig.dispose();
    }
  });
  it("native compatibility cannot promote late disposal after an uncertain original outcome", async () => {
    const f = await nativeFixture();
    try {
      await progressThroughTerminal(f);
      expect(
        (await f.record({ ...disposedFact, childExited: false, disposalDeadlineExceeded: true }))
          ._tag,
      ).toBe("Success");
      await f.rig.run(f.rig.store.putAttempt({ ...f.attempt, state: "uncertain" }));
      expect((await f.record(disposedFact))._tag).toBe("Success");
      expect(
        await f.rig.run(f.rig.store.listNativeCompatibility([f.task.route.connectionId])),
      ).toMatchObject([
        { state: "failed", native: { localStop: "unknown", disposalDeadlineExceeded: true } },
      ]);
    } finally {
      await f.rig.dispose();
    }
  });
  it("native compatibility masks unsafe requested labels and ignores old direct task branches", async () => {
    const f = await nativeFixture();
    try {
      const unsafe = decodeNativeTask({
        ...f.task,
        id: "unsafe-label-task",
        route: { ...f.task.route, model: "private/requested-model-canary" },
      });
      await f.rig.run(f.rig.store.putTask(unsafe));
      await f.rig.run(
        f.rig.store.putAttempt({
          ...f.attempt,
          id: "unsafe-label-attempt",
          taskId: unsafe.id,
          requestDigest: Result.digest(Result.canonicalJson(unsafe)),
        }),
      );
      const legacy = decodeNativeTask({
        ...f.task,
        id: "legacy-task",
        route: {
          connectionId: f.task.route.connectionId,
          model: "legacy",
          options: {},
          fallback: null,
        },
      });
      await f.rig.run(f.rig.store.putTask(legacy));
      await f.rig.run(
        f.rig.store.putAttempt({
          ...f.attempt,
          id: "legacy-attempt",
          taskId: legacy.id,
          requestDigest: Result.digest(Result.canonicalJson(legacy)),
        }),
      );
      const status = await f.rig.run(
        f.rig.store.listNativeCompatibility([f.task.route.connectionId]),
      );
      expect(status.map((item) => item.requestedModel)).toEqual(["unknown", "fixture-model"]);
      expect(JSON.stringify(status)).not.toContain("private/requested-model-canary");
    } finally {
      await f.rig.dispose();
    }
  });
});

it("native atomic completion and request accounting honor a tighter original dispatch deadline", async () => {
  const f = await nativeCompletionFixture();
  try {
    await f.rig.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{
          sequence: number;
          body: string;
        }>`SELECT sequence, body FROM review_events WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = 'task.dispatch'`;
        const event = JSON.parse(rows[0]!.body);
        yield* sql`UPDATE review_events SET body = ${JSON.stringify({ ...event, payload: { ...event.payload, deadline: Date.now() - 1 } })} WHERE review_id = ${f.job.id} AND sequence = ${rows[0]!.sequence}`;
      }),
    );
    const before = (await f.rig.events(f.job.id)).filter(
      (event) => event.type === "model.request-reserved",
    ).length;
    expect(await f.rig.run(f.rig.store.completeNativeTask(f.task, f.attempt.id, f.output))).toBe(
      "expired",
    );
    expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
    expect((await f.rig.events(f.job.id)).some((event) => event.type === "task.completed")).toBe(
      false,
    );
    expect(
      (await f.rig.run(Effect.flip(f.rig.store.reserveRequest(f.task, "native-dispatch")))).code,
    ).toBe("TIME_LIMIT");
    expect(
      (await f.rig.events(f.job.id)).filter((event) => event.type === "model.request-reserved"),
    ).toHaveLength(before);
  } finally {
    await f.rig.dispose();
  }
});

it.each(["legacy", "malformed", "looser"] as const)(
  "native completion preserves %s dispatch deadline authority",
  async (kind) => {
    const f = await nativeCompletionFixture();
    try {
      if (kind !== "legacy")
        await f.rig.run(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<{
              sequence: number;
              body: string;
            }>`SELECT sequence, body FROM review_events WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = 'task.dispatch'`;
            const event = JSON.parse(rows[0]!.body);
            yield* sql`UPDATE review_events SET body = ${JSON.stringify({ ...event, at: kind === "looser" ? new Date(Date.now() - f.task.remaining.taskMs - 1).toISOString() : event.at, payload: { ...event.payload, deadline: kind === "malformed" ? "private-invalid-deadline-canary" : Date.now() + 60000 } })} WHERE review_id = ${f.job.id} AND sequence = ${rows[0]!.sequence}`;
          }),
        );
      const before = (await f.rig.events(f.job.id)).filter(
        (event) => event.type === "model.request-reserved",
      ).length;
      if (kind !== "legacy") {
        const failure = await f.rig.run(
          Effect.flip(f.rig.store.reserveRequest(f.task, "native-dispatch")),
        );
        expect(failure.code).toBe("TIME_LIMIT");
        expect(JSON.stringify(failure)).not.toContain("private-invalid-deadline-canary");
      }
      expect(await f.rig.run(f.rig.store.completeNativeTask(f.task, f.attempt.id, f.output))).toBe(
        kind === "legacy" ? "completed" : "expired",
      );
      expect(
        (await f.rig.events(f.job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(before);
      expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toEqual(
        kind === "legacy" ? expect.anything() : null,
      );
    } finally {
      await f.rig.dispose();
    }
  },
);

const decodeDirectRunnerResult = Schema.decodeUnknownSync(C.RunnerResult);
const decodeDirectOutputId = Schema.decodeUnknownSync(C.ArtifactId);
const directCompletionFixture = async (kind: "bounded" | "legacy" | "fallback" = "bounded") => {
  const rig = await registered();
  const base = rig.job();
  const primary = base.profile.routes.discovery;
  const fallback = { connectionId: "direct-fallback", model: "fallback-model", options: {} };
  const profile =
    kind === "fallback"
      ? decodeProfile({
          ...base.profile,
          routes: { ...base.profile.routes, discovery: { ...primary, fallback } },
        })
      : base.profile;
  const job = await rig.accept({ ...base, profile }, "owner", "direct-completion", "digest");
  await rig.run(rig.store.updateJob(job.id, { state: "running" }));
  const task = decodeMixedTask({
    id: "direct-completion-task",
    reviewId: job.id,
    snapshotId: job.snapshotId,
    role: "discovery",
    route: kind === "fallback" ? { ...fallback, fallback: null } : primary,
    remaining: job.profile.limits,
    contextArtifactIds: [],
  });
  await rig.run(rig.store.putTask(task));
  await rig.run(Tools.bindTaskFocus(rig.store, task, []));
  const attempt: Store.StoredAttempt = {
    id: `model-attempt-${task.id}`,
    taskId: task.id,
    state: "running",
    requestDigest: Result.digest(Result.canonicalJson(task)),
    remoteStop: "unknown",
  };
  await rig.run(rig.store.putAttempt(attempt));
  await rig.run(
    rig.store.appendNext(job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      at: new Date().toISOString(),
      payload: {
        taskId: task.id,
        attemptId: attempt.id,
        role: task.role,
        ...(kind === "legacy" ? {} : { deadline: Date.now() + 60000 }),
      },
    }),
  );
  await rig.run(rig.store.reserveRequest(task, "responses-request"));
  const output = decodeDirectRunnerResult({
    status: "completed",
    artifact: { role: "discovery", candidates: [], reviewedPaths: [], unreviewedPaths: [] },
    actualConnectionId: task.route.connectionId,
    actualModel: "observed-direct-model",
    usage: { controllableRequests: 1 },
    remoteStop: "confirmed",
  });
  const outputId = decodeDirectOutputId(`role-output-${task.id}`);
  const stored = async () => (await rig.run(rig.store.listAttempts(job.id)))[0]!;
  return { rig, job, task, attempt, output, outputId, stored };
};
describe("atomic direct completion", () => {
  it.each(["bounded", "legacy", "fallback"] as const)(
    "accepts the original %s result with unchanged producing metadata",
    async (kind) => {
      const f = await directCompletionFixture(kind);
      try {
        expect(
          await f.rig.run(f.rig.store.completeDirectTask(f.task, f.attempt.id, f.output)),
        ).toBe("completed");
        expect(await f.stored()).toEqual({
          ...f.attempt,
          state: "completed",
          remoteStop: "confirmed",
        });
        expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toMatchObject({
          content: f.output.artifact,
          digest: Result.digest(Result.canonicalJson(f.output.artifact)),
        });
        const events = await f.rig.events(f.job.id);
        expect(events.filter((event) => event.type === "task.completed")).toHaveLength(1);
        expect(events.at(-1)?.payload).toMatchObject({
          taskId: f.task.id,
          artifactId: f.outputId,
          requestedConnectionId: f.task.route.connectionId,
          requestedModel: f.task.route.model,
          actualConnectionId: f.output.actualConnectionId,
          actualModel: f.output.actualModel,
          usage: f.output.usage,
          remoteStop: "confirmed",
        });
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(1);
      } finally {
        await f.rig.dispose();
      }
    },
  );
  it.each([
    "task",
    "attempt",
    "digest",
    "route",
    "connection",
    "remote stop",
    "role",
    "status",
    "settled attempt",
    "dispatch attempt",
    "duplicate dispatch",
    "missing dispatch",
    "terminal job",
  ] as const)("rejects changed %s without any partial completion", async (changed) => {
    const f = await directCompletionFixture();
    try {
      let task = f.task;
      let output = f.output;
      if (changed === "task") task = { ...task, remaining: { ...task.remaining, taskMs: 1 } };
      if (changed === "connection")
        output = { ...output, actualConnectionId: decodeCompatibilityConnectionId("foreign") };
      if (changed === "remote stop") output = { ...output, remoteStop: "unknown" };
      if (changed === "role")
        output = {
          ...output,
          artifact: { role: "reporting", narrative: "foreign", findingIds: [], observationIds: [] },
        };
      if (changed === "status") output = { ...output, status: "cancelled" };
      if (changed === "settled attempt")
        await f.rig.run(f.rig.store.putAttempt({ ...f.attempt, state: "uncertain" }));
      if (changed === "terminal job")
        await f.rig.run(f.rig.store.updateJob(f.job.id, { state: "completed" }));
      if (changed === "digest" || changed === "route") {
        if (changed === "route")
          task = { ...task, route: { ...task.route, model: "unsaved-model" } };
        await f.rig.run(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            if (changed === "route")
              yield* sql`UPDATE review_tasks SET body = ${JSON.stringify(task)} WHERE id = ${task.id}`;
            yield* sql`UPDATE review_attempts SET body = ${JSON.stringify({ ...f.attempt, requestDigest: changed === "digest" ? "foreign-digest" : Result.digest(Result.canonicalJson(task)) })} WHERE id = ${f.attempt.id}`;
          }),
        );
      }
      const dispatch = (await f.rig.events(f.job.id)).find(
        (event) => event.type === "task.dispatch",
      )!;
      if (changed === "duplicate dispatch")
        await f.rig.run(
          f.rig.store.appendNext(f.job.id, {
            type: dispatch.type,
            handler: "dispatch",
            at: dispatch.at,
            payload: {
              taskId: f.task.id,
              attemptId: f.attempt.id,
              role: f.task.role,
              deadline: dispatch.payload.deadline!,
            },
          }),
        );
      if (changed === "missing dispatch" || changed === "dispatch attempt")
        await f.rig.run(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            if (changed === "missing dispatch") {
              yield* sql`DELETE FROM review_dispatches WHERE review_id = ${f.job.id} AND sequence = ${dispatch.sequence}`;
              yield* sql`DELETE FROM review_events WHERE review_id = ${f.job.id} AND sequence = ${dispatch.sequence}`;
            } else
              yield* sql`UPDATE review_events SET body = ${JSON.stringify({ ...dispatch, payload: { ...dispatch.payload, attemptId: "foreign-attempt" } })} WHERE review_id = ${f.job.id} AND sequence = ${dispatch.sequence}`;
          }),
        );
      const before = await f.stored();
      const events = await f.rig.events(f.job.id);
      expect(
        (
          await f.rig.run(
            Effect.result(
              f.rig.store.completeDirectTask(
                task,
                changed === "attempt" ? "foreign" : f.attempt.id,
                output,
              ),
            ),
          )
        )._tag,
      ).toBe("Failure");
      expect(await f.stored()).toEqual(before);
      expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
      expect(await f.rig.events(f.job.id)).toEqual(events);
    } finally {
      await f.rig.dispose();
    }
  });
  it.each([
    "cancel",
    "absolute deadline",
    "malformed deadline",
    "looser deadline",
    "job deadline",
  ] as const)("retains controlled facts when %s wins", async (winner) => {
    const f = await directCompletionFixture();
    try {
      if (winner === "cancel")
        await f.rig.run(
          f.rig.store.updateJob(f.job.id, {
            state: "cancelling",
            cancellationReason: "owner stop",
          }),
        );
      else {
        const event = (await f.rig.events(f.job.id)).find((event) =>
          winner === "job deadline" ? event.sequence === 1 : event.type === "task.dispatch",
        )!;
        const changed =
          winner === "job deadline"
            ? { ...event, at: "1999-01-01T00:00:00.000Z" }
            : {
                ...event,
                at: winner === "looser deadline" ? "1999-01-01T00:00:00.000Z" : event.at,
                payload: {
                  ...event.payload,
                  deadline:
                    winner === "malformed deadline"
                      ? "invalid-deadline-canary"
                      : winner === "looser deadline"
                        ? Date.now() + 60000
                        : Date.now() - 1,
                },
              };
        await f.rig.run(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`UPDATE review_events SET body = ${JSON.stringify(changed)} WHERE review_id = ${f.job.id} AND sequence = ${event.sequence}`;
          }),
        );
      }
      expect(await f.rig.run(f.rig.store.completeDirectTask(f.task, f.attempt.id, f.output))).toBe(
        winner === "cancel" ? "cancelled" : "expired",
      );
      expect(await f.stored()).toEqual({
        ...f.attempt,
        state: "cancelled",
        remoteStop: "confirmed",
      });
      expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
      const events = await f.rig.events(f.job.id);
      expect(events.some((event) => event.type === "task.completed")).toBe(false);
      expect(events.at(-1)?.payload).toMatchObject({
        code: winner === "cancel" ? "CANCELLED" : "TIME_LIMIT",
        requestedConnectionId: f.task.route.connectionId,
        requestedModel: f.task.route.model,
        actualConnectionId: f.output.actualConnectionId,
        actualModel: f.output.actualModel,
        usage: f.output.usage,
        remoteStop: "confirmed",
      });
      expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(1);
      expect(JSON.stringify(events.at(-1))).not.toContain("invalid-deadline-canary");
    } finally {
      await f.rig.dispose();
    }
  });
  it("rolls back artifact and attempt when the completion event cannot persist", async () => {
    const f = await directCompletionFixture();
    try {
      await f.rig.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`CREATE TRIGGER deny_direct_completion BEFORE INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'task.completed' BEGIN SELECT RAISE(ABORT, 'fixture direct persistence failure'); END`;
        }),
      );
      const before = await f.rig.events(f.job.id);
      expect(
        (
          await f.rig.run(
            Effect.result(f.rig.store.completeDirectTask(f.task, f.attempt.id, f.output)),
          )
        )._tag,
      ).toBe("Failure");
      expect(await f.stored()).toEqual(f.attempt);
      expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
      expect(await f.rig.events(f.job.id)).toEqual(before);
    } finally {
      await f.rig.dispose();
    }
  });
  it("does not admit a trusted native result through the standard completion port", async () => {
    const f = await nativeCompletionFixture();
    try {
      const before = await f.rig.events(f.job.id);
      expect(
        (
          await f.rig.run(
            Effect.result(f.rig.store.completeDirectTask(f.task, f.attempt.id, f.output)),
          )
        )._tag,
      ).toBe("Failure");
      expect(await f.stored()).toEqual(f.original);
      expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
      expect(await f.rig.events(f.job.id)).toEqual(before);
    } finally {
      await f.rig.dispose();
    }
  });
});

it("task3_fix1_input_retention_rolls_back_nested_completion_at_final_guard", async () => {
  const f = await directCompletionFixture();
  try {
    const before = await f.rig.events(f.job.id);
    let checks = 0;
    const result = await f.rig.run(
      f.rig.store
        .withInputRetention(f.rig.store.completeDirectTask(f.task, f.attempt.id, f.output), () => {
          if (++checks === 2) throw new Error("synthetic stop");
        })
        .pipe(Effect.result),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") expect(result.failure.code).toBe("INPUT_STOP_UNAVAILABLE");
    expect(checks).toBe(2);
    expect(await f.stored()).toEqual(f.attempt);
    expect(await f.rig.run(f.rig.store.getArtifact(f.outputId))).toBeNull();
    expect(await f.rig.events(f.job.id)).toEqual(before);
    expect(
      await f.rig.run(
        f.rig.store.withInputRetention(
          f.rig.store.completeDirectTask(f.task, f.attempt.id, f.output),
          () => {},
        ),
      ),
    ).toBe("completed");
  } finally {
    await f.rig.dispose();
  }
});

const decodeReopenedConnection = Schema.decodeUnknownSync(
  Configuration.ResponsesConnectionConfiguration,
);
const decodeReopenedProfile = Schema.decodeUnknownSync(C.SavedReviewProfile);
it.live("recovery_never_rescans_replays_or_rebills_and_preserves_prepared_history_views", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => NodeFS.mkdtempSync("/private/tmp/preparation-history-")),
      (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
    );
    const persistence = Layer.effectDiscard(runMigrations()).pipe(
      Layer.provideMerge(
        NodeSqliteClient.layer({ filename: NodePath.join(directory, "state.sqlite") }),
      ),
    );
    const preparation = PreparationStore.layer.pipe(
      Layer.provide(Configuration.layer),
      Layer.provide(Store.layer),
    );
    const capabilities = CapabilityStore.layer.pipe(
      Layer.provide(Configuration.layer),
      Layer.provide(Store.layer),
    );
    const renderer = Reports.layer.pipe(
      Layer.provide(preparation),
      Layer.provide(capabilities),
      Layer.provide(Store.layer),
      Layer.provide(Configuration.layer),
    );
    const domain = Layer.mergeAll(
      Store.layer,
      Configuration.layer,
      preparation,
      capabilities,
      renderer,
    ).pipe(Layer.provide(persistence));
    const connection = decodeReopenedConnection({
      id: "history-connection",
      identity: "original-revision",
      kind: "openai-responses",
      label: "History fixture",
      endpoint: "https://history.invalid/responses",
    });
    const route = {
      connectionId: connection.id,
      model: "original-model",
      options: {},
      fallback: null,
    };
    const profile = decodeReopenedProfile({
      id: "history-profile",
      version: 1,
      routes: { discovery: route, investigation: route, challenge: route, reporting: route },
      limits: {
        jobMs: 90000,
        taskMs: 60000,
        checkMs: 60000,
        preparationMs: 60000,
        modelRequests: 6,
        interventionsPerCandidate: 8,
      },
    });
    const snapshot = decodeMixedSnapshot({
      id: "history-snapshot",
      repositoryId: "history-repository",
      root: "/synthetic",
      baseCommit: "base",
      headCommit: "head",
      files: [],
      requirementsDigest: "requirements",
      configDigest: "config",
    });
    const original = decodeMixedJob({
      id: "history-review",
      state: "queued",
      input: {
        repositoryId: snapshot.repositoryId,
        mode: "automatic",
        input: { kind: "committed", baseRef: "base", headRef: "head" },
        profileId: profile.id,
        profileVersion: 1,
        requirements: [],
        exclusions: [],
        limits: null,
        targetProfileId: null,
      },
      snapshotId: snapshot.id,
      baseSnapshotId: snapshot.id,
      profile,
      cancellationReason: null,
    });
    const before = yield* Effect.scoped(
      Effect.gen(function* () {
        const store = yield* Store.ReviewStore;
        const config = yield* Configuration.ReviewConfigurationStore;
        const capture = yield* CapabilityStore.ReviewCapabilityStore;
        const reports = yield* Reports.ReportRenderer;
        yield* config.putConnection(connection);
        yield* config.putExecution({
          id: "history-execution",
          runtime: null,
          preparation: { registry: "https://registry.npmjs.org/", commands: [] },
          scripts: false,
        });
        yield* config.appendProfile({ profile, executionId: "history-execution" }, 0);
        yield* store.putSnapshot(snapshot);
        yield* store.accept(original, "history-owner", "same-key", "original-create-digest");
        const task = decodeMixedTask({
          id: "history-task",
          reviewId: original.id,
          snapshotId: snapshot.id,
          role: "discovery",
          route,
          remaining: profile.limits,
          contextArtifactIds: [],
        });
        yield* store.putTask(task);
        const requestDigest = Result.digest(Result.canonicalJson(task));
        yield* store.putAttempt({
          id: "history-attempt",
          taskId: task.id,
          state: "planned",
          requestDigest,
          remoteStop: "unknown",
        });
        const key = yield* CapabilityKey.deriveKey(connection, task.route.model, task.role);
        const binding = {
          attemptId: "history-attempt",
          taskId: task.id,
          reviewId: original.id,
          requestDigest,
          key,
          keyDigest: CapabilityKey.keyDigest(key),
          recordedAt: "2026-10-20T00:00:00.000Z",
          inspection: CapabilityProjection.project(key, CapabilityKey.declaration(connection), []),
        };
        yield* capture.bindAttempt(binding);
        const final = yield* store.updateJob(original.id, { state: "partial" });
        const report = yield* reports.render(final, "json");
        const saved = {
          id: C.ArtifactId.make(`review-report-${final.id}`),
          reviewId: final.id,
          snapshotId: final.snapshotId,
          kind: "review-report",
          content: { format: "json", content: report.content },
          digest: Result.digest(Result.canonicalJson({ format: "json", content: report.content })),
        };
        yield* store.putArtifact(saved);
        const unfinished = { ...original, id: C.ReviewId.make("unfinished-history-review") };
        yield* store.accept(unfinished, "history-owner", "unfinished-key", "unfinished-digest");
        yield* store.updateJob(unfinished.id, { state: "running" });
        return {
          saved,
          binding,
          final,
          receipt: yield* store.findReceipt("history-owner", "same-key"),
        };
      }).pipe(Effect.provide(domain)),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        const store = yield* Store.ReviewStore;
        const config = yield* Configuration.ReviewConfigurationStore;
        const capture = yield* CapabilityStore.ReviewCapabilityStore;
        const reports = yield* Reports.ReportRenderer;
        yield* store.recoverInterrupted();
        expect((yield* store.get(C.ReviewId.make("unfinished-history-review")))?.state).toBe(
          "interrupted",
        );
        expect(yield* store.getArtifact(before.saved.id)).toEqual(before.saved);
        expect(yield* store.findReceipt("history-owner", "same-key")).toEqual(before.receipt);
        expect(yield* capture.getAttemptBinding("history-attempt")).toEqual(before.binding);
        expect(yield* store.get(original.id)).toEqual(before.final);
        const same = yield* store.accept(
          { ...original, id: C.ReviewId.make("unused-proposal") },
          "history-owner",
          "same-key",
          "original-create-digest",
        );
        expect(same.id).toBe(original.id);
        yield* config.retireConnection(connection.id);
        yield* config.retireExecution("history-execution");
        const view = JSON.parse((yield* reports.renderPreparedView(before.final, "json")).content);
        expect(view.sourceReportDigest).toBe(before.saved.digest);
        expect(view.report.capabilityAttempts).toEqual(
          JSON.parse(before.saved.content.content).capabilityAttempts,
        );
        expect(view.secretPreparation.summary).toMatchObject({
          state: "legacy-unprepared",
          executionId: null,
          mode: null,
          policyDigest: null,
        });
        expect(yield* store.getArtifact(before.saved.id)).toEqual(before.saved);
        expect(
          (yield* store.events(original.id)).filter(
            (entry) =>
              entry.type === "model.request-reserved" ||
              entry.type.startsWith("secret-preparation."),
          ),
        ).toEqual([]);
        expect(yield* capture.getAttemptBinding("history-attempt")).toEqual(before.binding);
      }).pipe(Effect.provide(domain)),
    );
  }).pipe(Effect.scoped),
);

const t3ProgressLayer = Store.layer.pipe(
  Layer.provideMerge(Configuration.layer),
  Layer.provideMerge(SqlitePersistenceMemory),
);
const t3ProgressFixture = Effect.gen(function* () {
  const store = yield* Store.ReviewStore;
  const configuration = yield* Configuration.ReviewConfigurationStore;
  const connection = yield* decodeT3Connection({
    id: "t3-review",
    identity: "t3-revision",
    label: "T3 review",
    kind: "t3-provider",
    nativeContract: "native-trusted-host-v1",
    providerInstanceId: "opencode-work",
    bindingIdentity: "a".repeat(64),
    reviewProfileId: "profile-v1",
    bridgeVersion: "t3-review-bridge-v1",
  });
  yield* configuration.putConnection(connection);
  const snapshot = decodeMixedSnapshot({
    id: "t3-snapshot",
    repositoryId: "repo",
    baseCommit: "base",
    headCommit: "head",
    files: [],
    root: "/fixture/prepared",
    requirementsDigest: "requirements",
    configDigest: "config",
  });
  yield* store.putSnapshot(snapshot);
  const route = {
    connectionId: connection.id,
    model: "opencode-go/model-id",
    options: {},
    nativeContract: "native-trusted-host-v1",
    fallback: null,
  };
  const job = decodeMixedJob({
    id: "t3-job",
    state: "queued",
    snapshotId: snapshot.id,
    baseSnapshotId: snapshot.id,
    cancellationReason: null,
    input: {
      repositoryId: "repo",
      mode: "automatic",
      input: { kind: "committed", baseRef: "base", headRef: "head" },
      profileId: "profile",
      profileVersion: 1,
      requirements: [],
      exclusions: [],
      limits: null,
      targetProfileId: null,
      nativeContractIntent: "native-trusted-host-v1",
    },
    profile: {
      id: "profile",
      version: 1,
      routes: { discovery: route, investigation: route, challenge: route, reporting: route },
      limits: {
        jobMs: 900000,
        taskMs: 300000,
        checkMs: 60000,
        preparationMs: 300000,
        modelRequests: 6,
        interventionsPerCandidate: 8,
      },
    },
  });
  yield* store.accept(job, "owner", "t3-progress", "request-digest");
  const task = decodeMixedTask({
    id: "t3-task",
    reviewId: job.id,
    role: "discovery",
    snapshotId: snapshot.id,
    route,
    remaining: job.profile.limits,
    contextArtifactIds: [],
  });
  yield* store.putTask(task);
  yield* Tools.bindTaskFocus(store, task, []);
  const attempt: Store.StoredAttempt = {
    id: "t3-attempt",
    taskId: task.id,
    state: "running",
    requestDigest: Result.digest(Result.canonicalJson(task)),
    remoteStop: "unknown",
  };
  yield* store.putAttempt(attempt);
  return { store, job, task, attempt, connection };
});
const t3Prepared = {
  phase: "prepared",
  driver: C.ProviderDriverKind.make("opencode"),
  bindingIdentity: "a".repeat(64),
  reviewProfileId: "profile-v1",
  bridgeVersion: "t3-review-bridge-v1",
  inventoryDigest: "b".repeat(64),
} as const;
const t3Initialized = {
  phase: "initialized",
  policy: "accepted",
  observedRuntimeVersion: "2.0.1",
  actualModel: "opencode-go/model-id",
  profileId: "profile-v1",
  inventoryDigest: "b".repeat(64),
  qualification: {
    runtimeVersion: "2.0.1",
    model: "opencode-go/model-id",
    role: "discovery",
    profileId: "profile-v1",
    evidenceId: "qualified-v2-model-discovery",
  },
} as const;
const t3Closed = {
  phase: "closed",
  ownedSession: "stopped",
  pendingOwnedWork: "none",
  remoteStop: "unknown",
  descendants: "unknown",
  toolAdmission: "closed",
  toolsDrained: "drained",
} as const;

it.effect(
  "T3 progress persists one original reserved dispatch with exact qualified ready facts and separate closure",
  () =>
    Effect.gen(function* () {
      const { store, job, task, attempt } = yield* t3ProgressFixture;
      expect(store.recordT3ProviderProgress).toBeTypeOf("function");
      yield* store.recordT3ProviderProgress(task.id, attempt.id, t3Prepared);
      yield* store.recordT3ProviderProgress(task.id, attempt.id, t3Prepared);
      const reservation = yield* store.reserveRequest(task, "native-dispatch");
      yield* store.recordT3ProviderProgress(task.id, attempt.id, {
        phase: "dispatch-reserved",
        reservationSequence: reservation.event.sequence,
      });
      yield* store.recordT3ProviderProgress(task.id, attempt.id, t3Initialized);
      yield* store.recordT3ProviderProgress(task.id, attempt.id, {
        phase: "terminal",
        reason: "completed",
        inputTokens: 19,
        outputTokens: null,
      });
      yield* store.recordT3ProviderProgress(task.id, attempt.id, t3Closed);
      const saved = (yield* store.listAttempts(job.id))[0]!;
      expect(saved.native).toBeUndefined();
      expect(saved.providerReview).toMatchObject({
        connectionId: "t3-review",
        connectionIdentity: "t3-revision",
        providerInstanceId: "opencode-work",
        driver: "opencode",
        actualModel: "opencode-go/model-id",
        observedRuntimeVersion: "2.0.1",
        qualificationEvidenceId: "qualified-v2-model-discovery",
        dispatchCount: 1,
        internalRequests: "unknown",
        cost: "unknown",
        inputTokens: 19,
        outputTokens: null,
        remoteStop: "unknown",
        descendants: "unknown",
        toolAdmission: "closed",
        toolsDrained: "drained",
      });
      const history = (yield* store.events(job.id)).filter(
        (event) => event.type === "provider-review.progress",
      );
      expect(history.map((event) => event.payload.phase)).toEqual([
        "prepared",
        "dispatch-reserved",
        "initialized",
        "terminal",
        "closed",
      ]);
      expect(Result.canonicalJson(history)).not.toContain("/fixture/prepared");
      yield* store.putAttempt({ ...attempt, state: "uncertain" });
      expect((yield* store.listAttempts(job.id))[0]!.providerReview).toEqual(saved.providerReview);
      expect(
        (yield* Effect.flip(
          store.putAttempt({
            ...attempt,
            providerReview: { ...saved.providerReview!, actualModel: "other/model" },
          }),
        )).code,
      ).toBe("conflict");
    }).pipe(Effect.provide(t3ProgressLayer)),
);

it.effect(
  "T3 progress rejects forged reservations, skipped phases, foreign attempts and unqualified ready versions",
  () =>
    Effect.gen(function* () {
      const { store, job, task, attempt } = yield* t3ProgressFixture;
      expect(store.recordT3ProviderProgress).toBeTypeOf("function");
      const record = (fact: Store.T3ProviderProgress) =>
        store.recordT3ProviderProgress(task.id, attempt.id, fact);
      expect((yield* Effect.flip(record(t3Initialized))).code).toBe("conflict");
      expect(
        (yield* Effect.flip(
          store.recordT3ProviderProgress(C.TaskId.make("foreign"), attempt.id, t3Prepared),
        )).code,
      ).toBe("ownership");
      expect(
        (yield* Effect.flip(record({ ...t3Prepared, bindingIdentity: "c".repeat(64) }))).code,
      ).toBe("conflict");
      yield* record(t3Prepared);
      expect(
        (yield* Effect.flip(record({ phase: "dispatch-reserved", reservationSequence: 1 }))).code,
      ).toBe("conflict");
      const reservation = yield* store.reserveRequest(task, "native-dispatch");
      yield* record({
        phase: "dispatch-reserved",
        reservationSequence: reservation.event.sequence,
      });
      for (const changed of [
        { ...t3Initialized, observedRuntimeVersion: "2.0.2" },
        { ...t3Initialized, actualModel: "other/model" },
        { ...t3Initialized, inventoryDigest: "c".repeat(64) },
        { ...t3Initialized, qualification: null },
        {
          ...t3Initialized,
          qualification: { ...t3Initialized.qualification, role: "reporting" as const },
        },
      ])
        expect((yield* Effect.flip(record(changed))).code).toBe("conflict");
      yield* record(t3Initialized);
      expect(
        (yield* Effect.flip(record({ ...t3Initialized, actualModel: "other/model" }))).code,
      ).toBe("conflict");
      yield* store.updateJob(job.id, { state: "cancelling", cancellationReason: "cancelled" });
      yield* record({
        phase: "terminal",
        reason: "cancelled",
        inputTokens: null,
        outputTokens: null,
      });
      yield* record({
        ...t3Closed,
        ownedSession: "unknown",
        pendingOwnedWork: "unknown",
        toolsDrained: "unknown",
      });
      const saved = (yield* store.listAttempts(job.id))[0]!.providerReview!;
      expect(saved.ownedSession).toBe("unknown");
      expect(saved.toolsDrained).toBe("unknown");
    }).pipe(Effect.provide(t3ProgressLayer)),
);

it.effect("T3 progress rejects malformed facts and foreign saved route or request authority", () =>
  Effect.gen(function* () {
    const { store, job, task, attempt } = yield* t3ProgressFixture;
    expect(
      (yield* Effect.flip(
        store.recordT3ProviderProgress(
          task.id,
          attempt.id,
          Object.assign({ ...t3Prepared }, { location: "/private/canary" }),
        ),
      )).code,
    ).toBe("invalid");
    const foreignAttempt = { ...attempt, id: "foreign-digest-attempt", requestDigest: "forged" };
    yield* store.putAttempt(foreignAttempt);
    expect(
      (yield* Effect.flip(store.recordT3ProviderProgress(task.id, foreignAttempt.id, t3Prepared)))
        .code,
    ).toBe("ownership");
    const foreignTask = {
      ...task,
      id: C.TaskId.make("foreign-route-task"),
      route: { ...task.route, model: "foreign/model" },
    };
    yield* store.putTask(foreignTask);
    const routedAttempt = {
      ...attempt,
      id: "foreign-route-attempt",
      taskId: foreignTask.id,
      requestDigest: Result.digest(Result.canonicalJson(foreignTask)),
    };
    yield* store.putAttempt(routedAttempt);
    expect(
      (yield* Effect.flip(
        store.recordT3ProviderProgress(foreignTask.id, routedAttempt.id, t3Prepared),
      )).code,
    ).toBe("ownership");
    expect(
      (yield* store.events(job.id)).filter((event) => event.type === "provider-review.progress"),
    ).toEqual([]);
    yield* store.recordT3ProviderProgress(task.id, attempt.id, t3Prepared);
    const saved = (yield* store.listAttempts(job.id)).find((row) => row.id === attempt.id)!;
    const providerReview = saved.providerReview;
    if (providerReview === undefined)
      return yield* Effect.die("The prepared attempt must retain provider review facts.");
    expect(
      (yield* Effect.flip(
        store.putAttempt({
          ...attempt,
          id: "forged-facts-attempt",
          providerReview,
        }),
      )).code,
    ).toBe("conflict");
    yield* store.updateJob(job.id, { state: "cancelling", cancellationReason: "cancelled" });
    const reservation = { phase: "dispatch-reserved", reservationSequence: 1 } as const;
    expect(
      (yield* Effect.flip(store.recordT3ProviderProgress(task.id, attempt.id, reservation))).code,
    ).toBe("TASK_DENIED");
  }).pipe(Effect.provide(t3ProgressLayer)),
);

const t3SettlementFixture = (withBinding = true) =>
  Effect.gen(function* () {
    const f = yield* t3ProgressFixture;
    const configuration = yield* Configuration.ReviewConfigurationStore;
    yield* configuration.putExecution({
      id: "t3-settlement-execution",
      runtime: null,
      preparation: { registry: "https://registry.npmjs.org/", commands: [] },
      scripts: false,
    });
    yield* configuration.appendProfile(
      { profile: f.job.profile, executionId: "t3-settlement-execution" },
      0,
    );
    yield* f.store.updateJob(f.job.id, { state: "running" });

    yield* f.store.putAttempt({ ...f.attempt, state: "planned" });
    const capabilities = yield* CapabilityStore.ReviewCapabilityStore.pipe(
      Effect.provide(CapabilityStore.layer),
    );
    const key = yield* CapabilityKey.deriveKey(f.connection, f.task.route.model, f.task.role);
    if (withBinding)
      yield* capabilities.bindAttempt({
        attemptId: f.attempt.id,
        taskId: f.task.id,
        reviewId: f.job.id,
        requestDigest: f.attempt.requestDigest,
        key,
        keyDigest: CapabilityKey.keyDigest(key),
        recordedAt: DateTime.formatIso(yield* DateTime.now),
        inspection: CapabilityProjection.project(key, CapabilityKey.declaration(f.connection), []),
      });
    yield* f.store.appendNext(f.job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      intentId: `task:${f.task.id}`,
      at: DateTime.formatIso(yield* DateTime.now),
      payload: { taskId: f.task.id, role: f.task.role, attemptId: f.attempt.id },
    });
    yield* f.store.putAttempt(f.attempt);
    yield* f.store.recordT3ProviderProgress(f.task.id, f.attempt.id, t3Prepared);
    const reservation = yield* f.store.reserveRequest(f.task, "native-dispatch");
    yield* f.store.recordT3ProviderProgress(f.task.id, f.attempt.id, {
      phase: "dispatch-reserved",
      reservationSequence: reservation.event.sequence,
    });
    yield* f.store.recordT3ProviderProgress(f.task.id, f.attempt.id, t3Initialized);
    yield* f.store.recordT3ProviderProgress(f.task.id, f.attempt.id, {
      phase: "terminal",
      reason: "completed",
      inputTokens: 7,
      outputTokens: null,
    });
    yield* f.store.recordT3ProviderProgress(f.task.id, f.attempt.id, t3Closed);
    const original = (yield* f.store.listAttempts(f.job.id))[0]!;
    const output: C.RunnerResult = {
      status: "completed",
      artifact: { role: "discovery", candidates: [], reviewedPaths: [], unreviewedPaths: [] },
      actualConnectionId: f.connection.id,
      actualModel: f.task.route.model,
      usage: {
        controllableDispatches: 1,
        nativeInternalRequests: "unknown",
        nativeCost: "unknown",
        inputTokens: 7,
        outputTokens: null,
      },
      remoteStop: "unknown",
      ...(original.providerReview ? { providerReview: original.providerReview } : {}),
    };
    return {
      ...f,
      output,
      original,
      sql: yield* SqlClient.SqlClient,
      outputId: C.ArtifactId.make(`role-output-${f.task.id}`),
    };
  });

it.live("T3 atomic settlement commits original facts, artifact and event together", () =>
  Effect.gen(function* () {
    const f = yield* t3SettlementFixture();
    expect(f.store.completeT3ProviderTask).toBeTypeOf("function");
    expect(yield* f.store.completeT3ProviderTask(f.task, f.attempt.id, f.output)).toBe("completed");
    expect((yield* f.store.listAttempts(f.job.id))[0]).toEqual({
      ...f.original,
      state: "completed",
    });
    expect(yield* f.store.getArtifact(f.outputId)).toMatchObject({
      kind: "role-artifact",
      content: f.output.artifact,
    });
    expect((yield* f.store.events(f.job.id)).at(-1)?.payload).toMatchObject({
      artifactId: f.outputId,
      actualModel: f.task.route.model,
      remoteStop: "unknown",
    });
    expect(Result.canonicalJson((yield* f.store.events(f.job.id)).at(-1)?.payload)).not.toContain(
      "bindingIdentity",
    );
  }).pipe(Effect.provide(t3ProgressLayer)),
);

it.live.each([
  "model",
  "facts",
  "usage",
  "closure",
  "qualification",
  "reservation",
  "capability",
  "uncertain",
] as const)("T3 atomic settlement refuses changed %s without partial writes", (changed) =>
  Effect.gen(function* () {
    const f = yield* t3SettlementFixture(changed !== "capability");
    expect(f.store.completeT3ProviderTask).toBeTypeOf("function");
    let output = f.output;
    if (changed === "model") output = { ...output, actualModel: "foreign/model" };
    if (changed === "facts")
      output = {
        ...output,
        providerReview: { ...output.providerReview!, bindingIdentity: "c".repeat(64) },
      };
    if (changed === "usage")
      output = { ...output, usage: { controllableDispatches: 0, forged: "untrusted" } };
    if (changed === "uncertain") yield* f.store.putAttempt({ ...f.attempt, state: "uncertain" });
    if (changed === "closure") {
      const facts = { ...f.original.providerReview!, pendingOwnedWork: "unknown" as const };
      yield* f.sql`UPDATE review_attempts SET body = ${Result.canonicalJson({ ...f.original, providerReview: facts })} WHERE id = ${f.attempt.id}`;
      output = { ...output, providerReview: facts };
    }
    if (changed === "qualification")
      yield* f.sql`UPDATE review_events SET body = json_set(body, '$.payload.progress.qualification', null) WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = 'provider-review.progress' AND json_extract(body, '$.payload.phase') = 'initialized'`;
    if (changed === "reservation")
      yield* f.sql`UPDATE review_events SET body = json_set(body, '$.payload.kind', 'responses-request') WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = 'model.request-reserved'`;
    const before = yield* f.store.listAttempts(f.job.id);
    expect(
      (yield* Effect.result(f.store.completeT3ProviderTask(f.task, f.attempt.id, output)))._tag,
    ).toBe("Failure");
    expect(yield* f.store.listAttempts(f.job.id)).toEqual(before);
    expect(yield* f.store.getArtifact(f.outputId)).toBeNull();
    expect((yield* f.store.events(f.job.id)).some((event) => event.type === "task.completed")).toBe(
      false,
    );
  }).pipe(Effect.provide(t3ProgressLayer)),
);

it.live.each(["cancel", "expiry", "persistence"] as const)(
  "T3 atomic settlement preserves %s authority",
  (winner) =>
    Effect.gen(function* () {
      const f = yield* t3SettlementFixture();
      expect(f.store.completeT3ProviderTask).toBeTypeOf("function");
      if (winner === "cancel")
        yield* f.store.updateJob(f.job.id, {
          state: "cancelling",
          cancellationReason: "owner stop",
        });
      if (winner === "expiry")
        yield* f.sql`UPDATE review_events SET body = json_set(body, '$.at', '1999-01-01T00:00:00.000Z') WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = 'task.dispatch'`;
      if (winner === "persistence")
        yield* f.sql`CREATE TRIGGER deny_t3_completion BEFORE INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'task.completed' BEGIN SELECT RAISE(ABORT, 'fixture completion persistence failure'); END`;
      const outcome = yield* Effect.result(
        f.store.completeT3ProviderTask(f.task, f.attempt.id, f.output),
      );
      if (winner === "persistence") {
        expect(outcome._tag).toBe("Failure");
        expect((yield* f.store.listAttempts(f.job.id))[0]).toEqual(f.original);
      } else {
        expect(outcome).toMatchObject({
          _tag: "Success",
          success: winner === "cancel" ? "cancelled" : "expired",
        });
        expect((yield* f.store.listAttempts(f.job.id))[0]).toMatchObject({
          state: "cancelled",
          remoteStop: "unknown",
          providerReview: f.original.providerReview,
        });
      }
      expect(yield* f.store.getArtifact(f.outputId)).toBeNull();
      expect(
        (yield* f.store.events(f.job.id)).some((event) => event.type === "task.completed"),
      ).toBe(false);
    }).pipe(Effect.provide(t3ProgressLayer)),
);

const decodeTriageCandidate = Schema.decodeEffect(C.Candidate);
const decodeScannerObservation = Schema.decodeUnknownSync(C.DiagnosticObservation);
const decodeScannerCheck = Schema.decodeUnknownSync(C.CheckRequest);
const scannerReservationFixture = Effect.gen(function* () {
  const f = yield* t3ProgressFixture;
  const observation = decodeScannerObservation({
    id: "scanner-observation",
    request: {
      snapshotId: f.job.snapshotId,
      tool: "semgrep-ce",
      configurationDigest: "a".repeat(64),
      advisoryDigest: null,
    },
    toolVersion: "1.181.0",
    imageDigest: `sha256:${"b".repeat(64)}`,
    outcome: "partial",
    alerts: [
      {
        tool: "semgrep-ce",
        ruleId: "node-eval",
        path: "app.ts",
        startLine: 1,
        endLine: 1,
        severity: "high",
        message: "A scanner lead",
        fingerprint: "c".repeat(64),
        rawArtifactId: "diagnostic-raw-scanner",
      },
    ],
    artifactIds: ["diagnostic-raw-scanner"],
    skippedPaths: [],
    errors: [],
  });
  const leads = {
    observationId: observation.id,
    leads: observation.alerts.map((alert) => ({ kind: "scanner-lead", alert })),
  };
  const observationId = C.ArtifactId.make(
    Store.diagnosticArtifactId("observation", f.job.id, observation.id),
  );
  const leadsId = C.ArtifactId.make(Store.diagnosticArtifactId("leads", f.job.id, observation.id));
  const rawId = C.ArtifactId.make("diagnostic-raw-scanner");
  const rawContent = { tool: "semgrep-ce", stdout: "sealed scanner output", stderr: "" };
  for (const artifact of [
    { id: rawId, kind: "diagnostic-raw", content: rawContent },
    { id: observationId, kind: "diagnostic-observation", content: Runner.json(observation) },
    { id: leadsId, kind: "diagnostic-leads", content: leads },
  ])
    yield* f.store.putArtifact({
      ...artifact,
      reviewId: f.job.id,
      snapshotId: f.job.snapshotId,
      digest: Result.digest(Result.canonicalJson(artifact.content)),
    });
  yield* f.store.appendNext(f.job.id, {
    type: "diagnostic.leads",
    handler: "information",
    at: DateTime.formatIso(yield* DateTime.now),
    payload: { observationId: observation.id, artifactId: leadsId, outcome: observation.outcome },
  });
  yield* f.store.appendNext(f.job.id, {
    type: "diagnostic.retained",
    handler: "information",
    at: DateTime.formatIso(yield* DateTime.now),
    payload: {
      artifactId: observationId,
      tool: observation.request.tool,
      snapshotId: observation.request.snapshotId,
      configurationDigest: observation.request.configurationDigest,
      advisoryDigest: null,
    },
  });
  const task = decodeMixedTask({
    ...f.task,
    id: "scanner-investigation",
    role: "investigation",
    contextArtifactIds: [leadsId],
  });
  yield* f.store.putTask(task);
  yield* Tools.bindTaskFocus(f.store, task, []);
  return { ...f, task, observation, leads, leadsId, observationId };
});

it.effect(
  "scanner-only investigation charges the global request ceiling without claiming a finding",
  () =>
    Effect.gen(function* () {
      const f = yield* scannerReservationFixture;
      for (let i = 1; i <= 6; i++)
        expect((yield* f.store.reserveRequest(f.task, "native-dispatch")).requestCount).toBe(i);
      expect((yield* Effect.flip(f.store.reserveRequest(f.task, "native-dispatch"))).code).toBe(
        "REQUEST_LIMIT",
      );
      expect(yield* f.store.listCandidates(f.job.id)).toEqual([]);
      const request = decodeScannerCheck({
        taskId: f.task.id,
        snapshotId: f.task.snapshotId,
        checkId: "scanner-check",
        sourceArtifactId: "unregistered",
        variantArtifactId: null,
        assertionRequirementIds: [],
        profile: "vitest",
        targetId: null,
      });
      expect((yield* Effect.flip(f.store.registerCheckIntent(f.task, request))).code).toBe(
        "TASK_DENIED",
      );
    }).pipe(Effect.provide(t3ProgressLayer)),
);

it.effect.each([
  "missing-grant",
  "missing-lead-event",
  "missing-retained-event",
  "foreign-review",
  "foreign-snapshot",
  "invalid-digest",
  "invalid-schema",
  "zero-leads",
  "forged-projection",
  "forged-observation",
  "wrong-retained-provenance",
  "wrong-event-review",
  "extra-lead-field",
  "missing-raw",
  "challenge",
] as const)("scanner-only investigation refuses %s authority", (mutation) =>
  Effect.gen(function* () {
    const f = yield* scannerReservationFixture;
    const sql = yield* SqlClient.SqlClient;
    let task = f.task;
    if (mutation === "missing-grant" || mutation === "challenge") {
      task = decodeMixedTask({
        ...task,
        id: `scanner-${mutation}`,
        ...(mutation === "challenge" ? { role: "challenge" } : { contextArtifactIds: [] }),
      });
      yield* f.store.putTask(task);
      yield* Tools.bindTaskFocus(f.store, task, []);
    } else if (mutation === "missing-lead-event" || mutation === "missing-retained-event") {
      const type = mutation === "missing-lead-event" ? "diagnostic.leads" : "diagnostic.retained";
      yield* sql`UPDATE review_events SET body = json_set(body, '$.type', 'unrelated.information') WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = ${type}`;
    } else {
      const id = mutation === "forged-observation" ? f.observationId : f.leadsId;
      const artifact = (yield* f.store.getArtifact(id))!;
      const content =
        mutation === "zero-leads"
          ? { observationId: f.observation.id, leads: [] }
          : mutation === "invalid-schema"
            ? { observationId: f.observation.id, leads: [{ kind: "finding" }] }
            : mutation === "extra-lead-field"
              ? { ...f.leads, findingId: "invented-finding" }
              : mutation === "forged-projection"
                ? {
                    ...f.leads,
                    leads: f.leads.leads.map((lead) => ({
                      ...lead,
                      alert: { ...lead.alert, message: "invented" },
                    })),
                  }
                : mutation === "forged-observation"
                  ? { ...Runner.json(f.observation), alerts: [] }
                  : artifact.content;
      const changed = {
        ...artifact,
        content,
        ...(mutation === "foreign-review" ? { reviewId: "foreign-review" } : {}),
        ...(mutation === "foreign-snapshot" ? { snapshotId: "foreign-snapshot" } : {}),
        digest:
          mutation === "invalid-digest"
            ? "0".repeat(64)
            : Result.digest(Result.canonicalJson(content)),
      };
      if (mutation === "wrong-event-review")
        yield* sql`UPDATE review_events SET body = json_set(body, '$.reviewId', 'foreign-review') WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = 'diagnostic.leads'`;
      else if (mutation === "missing-raw")
        yield* sql`UPDATE review_artifacts SET body = json_set(body, '$.kind', 'unrelated') WHERE id = ${"diagnostic-raw-scanner"}`;
      else if (mutation === "wrong-retained-provenance")
        yield* sql`UPDATE review_events SET body = json_set(body, '$.payload.configurationDigest', ${"f".repeat(64)}) WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = 'diagnostic.retained'`;
      else
        yield* sql`UPDATE review_artifacts SET body = ${Result.canonicalJson(changed)} WHERE id = ${id}`;
    }
    expect((yield* Effect.result(f.store.reserveRequest(task, "native-dispatch")))._tag).toBe(
      "Failure",
    );
    expect(
      (yield* f.store.events(f.job.id)).filter((event) => event.type === "model.request-reserved"),
    ).toEqual([]);
  }).pipe(Effect.provide(t3ProgressLayer)),
);

it.effect.each(["forged-lead", "missing-producer"] as const)(
  "candidate request limits skip scanner-only work and refuse %s history",
  (mutation) =>
    Effect.gen(function* () {
      const f = yield* scannerReservationFixture;
      yield* f.store.reserveRequest(f.task, "native-dispatch");
      const candidate = decodeMixedCandidate({
        id: "scanner-real-candidate",
        type: "production_defect",
        claim: "Source-backed claim",
        conditions: "A branch",
        expected: "Array",
        path: "app.ts",
        line: 1,
        requirementIds: [],
        sourceArtifactIds: [],
      });
      yield* f.store.putCandidate(f.job.id, candidate);
      const task = decodeMixedTask({
        ...f.task,
        id: "candidate-after-scanner",
        contextArtifactIds: [],
        remaining: { ...f.task.remaining, interventionsPerCandidate: 1 },
      });
      yield* f.store.putTask(task);
      yield* Tools.bindTaskFocus(f.store, task, [candidate.id]);
      expect((yield* f.store.reserveRequest(task, "native-dispatch")).requestCount).toBe(2);
      expect((yield* Effect.flip(f.store.reserveRequest(task, "native-dispatch"))).code).toBe(
        "INTERVENTION_LIMIT",
      );
      const sql = yield* SqlClient.SqlClient;
      if (mutation === "forged-lead")
        yield* sql`UPDATE review_artifacts SET body = json_set(body, '$.digest', 'forged') WHERE id = ${f.leadsId}`;
      else
        yield* sql`UPDATE review_events SET body = json_set(body, '$.payload.taskId', 'missing-producer') WHERE review_id = ${f.job.id} AND json_extract(body, '$.type') = 'model.request-reserved' AND json_extract(body, '$.payload.taskId') = ${f.task.id}`;
      expect((yield* Effect.flip(f.store.reserveRequest(task, "native-dispatch"))).code).toBe(
        "TASK_DENIED",
      );
    }).pipe(Effect.provide(t3ProgressLayer)),
);

it.effect(
  "scanner triage completion keeps exact task authority and rejects invented candidate references",
  () =>
    Effect.gen(function* () {
      const f = yield* scannerReservationFixture;
      yield* f.store.validateScannerTriage(f.task, []);
      expect(
        (yield* Effect.flip(f.store.validateScannerTriage(f.task, [C.FindingId.make("invented")])))
          .code,
      ).toBe("TASK_DENIED");
      expect(
        (yield* Effect.flip(
          f.store.validateScannerTriage({ ...f.task, contextArtifactIds: [] }, []),
        )).code,
      ).toBe("TASK_DENIED");
      expect(
        (yield* Effect.flip(f.store.validateScannerTriage({ ...f.task, role: "challenge" }, [])))
          .code,
      ).toBe("TASK_DENIED");
      expect((yield* Tools.readTaskFocus(f.store, f.task))?.findingIds).toEqual([]);
    }).pipe(Effect.provide(t3ProgressLayer)),
);

it.effect(
  "scanner triage candidate references require the exact backend producer and snapshot",
  () =>
    Effect.gen(function* () {
      const f = yield* scannerReservationFixture;
      const content = { path: "app.ts", text: "export const value = 1;" };
      yield* f.store.putArtifact({
        id: C.ArtifactId.make("source"),
        reviewId: null,
        snapshotId: f.task.snapshotId,
        kind: "source",
        content,
        digest: Result.digest(Result.canonicalJson(content)),
      });
      const foreignJob = { ...f.job, id: C.ReviewId.make("foreign-triage-review") };
      yield* f.store.accept(foreignJob, "owner", "foreign-triage", "foreign-triage-digest");
      for (const variant of ["task", "snapshot", "digest", "review", "valid"]) {
        const candidate = yield* decodeTriageCandidate({
          id: `triage-${variant}`,
          type: "production_defect",
          claim: "Claim",
          conditions: "Input",
          expected: "Expected",
          path: "app.ts",
          line: 1,
          requirementIds: [],
          sourceArtifactIds: ["source"],
        });
        yield* f.store.putCandidate(variant === "review" ? foreignJob.id : f.job.id, candidate);
        yield* f.store.appendNext(f.job.id, {
          type: "candidate.submitted",
          handler: "information",
          at: DateTime.formatIso(yield* DateTime.now),
          payload: {
            taskId: variant === "task" ? "other-task" : f.task.id,
            snapshotId: variant === "snapshot" ? "other-snapshot" : f.task.snapshotId,
            findingId: candidate.id,
            candidateDigest:
              variant === "digest" ? "forged" : Result.digest(Result.canonicalJson(candidate)),
          },
        });
        const result = yield* f.store
          .validateScannerTriage(f.task, [candidate.id])
          .pipe(Effect.result);
        expect(result._tag).toBe(variant === "valid" ? "Success" : "Failure");
        if (variant === "valid")
          expect(
            (yield* Effect.flip(
              f.store.validateScannerTriage(f.task, [candidate.id, candidate.id]),
            )).code,
          ).toBe("TASK_DENIED");
      }
    }).pipe(Effect.provide(t3ProgressLayer)),
);

describe("effective limits", () => {
  const limits = {
    jobMs: 1200000,
    taskMs: 420000,
    checkMs: 60000,
    preparationMs: 300000,
    modelRequests: 24,
    interventionsPerCandidate: 8,
  };
  const jobFor = (mode: "automatic" | "detailed", saved = limits) =>
    ({
      input: { mode, limits: null },
      profile: { limits: saved },
    }) as unknown as Parameters<typeof Store.effectiveLimits>[0];

  it("caps detailed reviews at twenty minutes and tasks at seven", () => {
    const effective = Store.effectiveLimits(jobFor("detailed"));
    expect(effective.jobMs).toBe(1200000);
    expect(effective.taskMs).toBe(420000);
    expect(effective.preparationMs).toBe(300000);
    expect(effective.checkMs).toBe(60000);
    const over = Store.effectiveLimits(
      jobFor("detailed", { ...limits, jobMs: 9000000, taskMs: 9000000 }),
    );
    expect(over.jobMs).toBe(1200000);
    expect(over.taskMs).toBe(420000);
  });

  it("keeps an older saved profile at its stored values", () => {
    const effective = Store.effectiveLimits(
      jobFor("detailed", { ...limits, jobMs: 900000, taskMs: 300000 }),
    );
    expect(effective.jobMs).toBe(900000);
    expect(effective.taskMs).toBe(300000);
  });

  it("keeps automatic reviews at ninety seconds", () => {
    const effective = Store.effectiveLimits(jobFor("automatic"));
    expect(effective.jobMs).toBe(90000);
    expect(effective.taskMs).toBe(90000);
    expect(effective.modelRequests).toBe(6);
  });
});
