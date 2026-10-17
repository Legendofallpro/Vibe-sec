import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as C from "@t3tools/contracts";
import * as Engine from "./AutomatedReviewService.ts";
import * as Policy from "./EvidencePolicy.ts";
import * as Reports from "./ReportRenderer.ts";
import * as Store from "./ReviewStore.ts";
import * as Source from "./SourceAccess.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Worker from "./worker/ManagedWorker.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const principal = Schema.decodeUnknownSync(C.ReviewPrincipal)({
  id: "owner",
  repositories: ["repo"],
  scopes: ["create", "read", "cancel", "evidence"],
});
const candidateProposal = {
  type: "production_defect",
  claim: "The empty-input branch returns null.",
  conditions: "Input is empty.",
  expected: "Return an array.",
  path: "app.ts",
  line: 1,
  requirementIds: [],
};
const setup = Effect.fnUntraced(function* (
  options: {
    filename?: string;
    behavior?:
      | "normal"
      | "repair"
      | "uncertain"
      | "foreign"
      | "check"
      | "completed-unknown"
      | "unreviewed";
    onDiscovery?: (task: C.RoleTask) => Effect.Effect<void, C.ReviewError>;
    worker?: Worker.ManagedWorker["Service"];
    submitDuring?: C.ReviewRole;
    duplicateSubmission?: boolean;
    profile?: (profile: C.ReviewProfile) => C.ReviewProfile;
  } = {},
) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const rig = yield* Effect.promise(() =>
    makeReviewRig(options.filename ? { filename: options.filename } : {}),
  );
  yield* Scope.addFinalizer(
    scope,
    Effect.promise(() => rig.dispose()),
  );
  const baseProfile = Schema.decodeUnknownSync(C.ReviewProfile)({
    ...rig.job().profile,
    limits: {
      jobMs: 900000,
      taskMs: 300000,
      checkMs: 60000,
      preparationMs: 300000,
      modelRequests: 24,
      interventionsPerCandidate: 8,
    },
  });
  const profile = options.profile?.(baseProfile) ?? baseProfile;
  const input = Schema.decodeUnknownSync(C.CreateReviewInput)({
    ...rig.job().input,
    mode: "detailed",
  });
  const snapshots = ["base-captured", "head-captured"].map((id) =>
    Schema.decodeUnknownSync(C.SourceSnapshot)({
      ...rig.snapshot(),
      id,
      baseCommit: "base-commit",
      headCommit: id === "base-captured" ? "base-commit" : "head-commit",
      files: [
        {
          path: "app.ts",
          digest: hash("export const empty = () => null;\n"),
          mode: 0o100644,
          kind: "file",
        },
      ],
    }),
  );
  let captures = 0;
  let calls = 0;
  const external = Layer.mergeAll(
    Layer.succeed(Store.ReviewStore, rig.store),
    Layer.succeed(Engine.Profiles, { resolve: () => Effect.succeed(profile) }),
    Layer.succeed(Snapshots.SnapshotService, {
      capture: (repositoryId) => {
        captures++;
        return Effect.succeed({
          baseSnapshot: {
            ...snapshots[0]!,
            id: Schema.decodeUnknownSync(C.SnapshotId)(`base-${repositoryId}`),
            repositoryId,
          },
          snapshot: {
            ...snapshots[1]!,
            id: Schema.decodeUnknownSync(C.SnapshotId)(`head-${repositoryId}`),
            repositoryId,
          },
        });
      },
    }),
    Layer.succeed(Policy.RegisteredRequirementSources, { resolve: () => Effect.succeed(null) }),
    Layer.succeed(Worker.ManagedWorker, {
      run: () => Effect.fail(Runner.error("WORKER_UNAVAILABLE", "No check was requested.")),
    }),
    Layer.succeed(Engine.ExecutionSelection, {
      select: () =>
        Effect.succeed({
          identity: "isolated-immutable-v1",
          worker: options.worker ?? {
            run: () => Effect.fail(Runner.error("WORKER_UNAVAILABLE", "No check was requested.")),
          },
        }),
    }),
    Layer.succeed(Source.SourceAccess, {
      read: (snapshotId, path) =>
        Effect.gen(function* () {
          const content = { path, text: "export const empty = () => null;\n" };
          const artifact = {
            id: Schema.decodeUnknownSync(C.ArtifactId)(`source-${snapshotId}`),
            reviewId: null,
            snapshotId,
            kind: "source",
            content,
            digest: hash(JSON.stringify(content)),
          };
          yield* rig.store.putArtifact(artifact);
          return artifact;
        }),
      search: (snapshotId, query) =>
        Effect.gen(function* () {
          const content = { query, matches: [] };
          const artifact = {
            id: Schema.decodeUnknownSync(C.ArtifactId)(`search-${snapshotId}-${hash(query)}`),
            reviewId: null,
            snapshotId,
            kind: "source",
            content,
            digest: hash(JSON.stringify(content)),
          };
          yield* rig.store.putArtifact(artifact);
          return artifact;
        }),
    }),
    Layer.succeed(Engine.RunnerDispatch, {
      run: (task, tools, signal) =>
        Effect.gen(function* () {
          calls++;
          const budget = yield* Runner.RequestBudget;
          const rounds = options.behavior === "repair" && calls === 1 ? 23 : 1;
          for (let index = 0; index < rounds; index++)
            yield* budget.reserve(task, "responses-request");
          const response = yield* tools.invoke(
            "snapshot.search",
            { snapshot: "task", query: "__review_context__" },
            task,
          );
          const context = Schema.decodeUnknownSync(C.JsonObject)(response.taskContext);
          const candidates = Schema.decodeUnknownSync(Schema.Array(C.Candidate))(
            context.candidates,
          );
          if (options.submitDuring === task.role) {
            const source = yield* tools.invoke(
              "snapshot.read",
              { snapshot: "task", path: "app.ts" },
              task,
            );
            yield* tools.invoke(
              "finding.submit",
              {
                ...candidateProposal,
                claim: options.duplicateSubmission
                  ? candidateProposal.claim
                  : "A newly discovered branch violates the obligation.",
                sourceArtifactIds: [Schema.decodeUnknownSync(C.ArtifactId)(source.artifactId)],
              },
              task,
            );
          }
          let artifact: C.RoleArtifact;
          switch (task.role) {
            case "discovery": {
              const source = yield* tools.invoke(
                "snapshot.read",
                { snapshot: "task", path: "app.ts" },
                task,
              );
              const candidate = Schema.decodeUnknownSync(C.Candidate)(
                yield* tools.invoke(
                  "finding.submit",
                  {
                    ...candidateProposal,
                    sourceArtifactIds: [Schema.decodeUnknownSync(C.ArtifactId)(source.artifactId)],
                  },
                  task,
                ),
              );
              if (options.onDiscovery) {
                const waited = yield* Runner.bounded(task, signal, () =>
                  options.onDiscovery!(task),
                ).pipe(Effect.result);
                if (waited._tag === "Failure")
                  return {
                    status: "cancelled" as const,
                    artifact: null,
                    actualConnectionId: task.route.connectionId,
                    actualModel: "observed-model",
                    usage: { controllableRequests: 1 },
                    remoteStop: "unknown" as const,
                  };
              }
              if (options.behavior === "uncertain")
                return {
                  status: "uncertain" as const,
                  artifact: null,
                  actualConnectionId: task.route.connectionId,
                  actualModel: "observed-model",
                  usage: { controllableRequests: 1 },
                  remoteStop: "unknown" as const,
                };
              artifact = {
                role: "discovery",
                candidates: [candidate],
                reviewedPaths: options.behavior === "unreviewed" ? [] : ["app.ts"],
                unreviewedPaths: options.behavior === "unreviewed" ? ["app.ts"] : [],
              };
              break;
            }
            case "investigation":
              if (options.behavior === "check")
                yield* tools.invoke(
                  "check.request",
                  {
                    snapshot: "task",
                    source: {
                      path: "check.test.ts",
                      text: "test('empty', () => expect(empty()).toEqual([]));",
                    },
                    variant: null,
                    assertionRequirementIds: [],
                    profile: "vitest",
                  },
                  task,
                );
              artifact = {
                role: "investigation",
                findingId: candidates[0]!.id,
                requirementIds: [],
                sourceArtifactIds: candidates[0]!.sourceArtifactIds,
                checkRequests: [],
                assumptions: [],
                conflicts: [],
                impactAssessment: {
                  impact: "Callers cannot iterate the returned result.",
                  severity: "low",
                },
              };
              break;
            case "challenge":
              artifact = { role: "challenge", findingId: candidates[0]!.id, objections: [] };
              break;
            case "reporting":
              artifact = {
                role: "reporting",
                narrative: "The recorded source shows a null return.",
                findingIds: candidates.map((candidate) => candidate.id),
                observationIds:
                  options.behavior === "foreign"
                    ? [Schema.decodeUnknownSync(C.ObservationId)("invented")]
                    : [],
              };
              break;
          }
          if (options.behavior === "repair")
            return yield* Runner.error(
              "DISPATCHED_INVALID_OUTPUT",
              "The final JSON was malformed.",
            );
          return {
            status: "completed" as const,
            artifact,
            actualConnectionId: task.route.connectionId,
            actualModel: "observed-model",
            usage: { controllableRequests: 1 },
            remoteStop:
              options.behavior === "completed-unknown"
                ? ("unknown" as const)
                : ("confirmed" as const),
          };
        }),
    }),
  );
  const context = yield* Layer.buildWithScope(
    Engine.layer.pipe(
      Layer.provideMerge(Reports.layer),
      Layer.provideMerge(Policy.layer),
      Layer.provideMerge(Policy.requirementVerificationLayer),
      Layer.provideMerge(external),
    ),
    scope,
  );
  const service = Context.get(context, Engine.AutomatedReviewService);
  return {
    rig,
    service,
    input,
    profile,
    captures: () => captures,
    calls: () => calls,
    run: <A, E, R>(operation: Effect.Effect<A, E, R>) => operation.pipe(Effect.provide(context)),
    dispose: () => Scope.close(scope, Exit.void),
  };
});

describe("automated review engine", () => {
  it.live("native contract intent is required before capture for primary and fallback routes", () =>
    Effect.gen(function* () {
      for (const placement of ["primary", "fallback"] as const) {
        const test = yield* setup({
          profile: (base) => {
            const route = base.routes.discovery;
            const trusted = {
              connectionId: route.connectionId,
              model: route.model,
              options: {},
              nativeContract: "native-trusted-host-v1" as const,
            };
            return {
              ...base,
              routes: {
                ...base.routes,
                discovery:
                  placement === "primary"
                    ? { ...trusted, fallback: null }
                    : { ...route, fallback: trusted },
              },
            };
          },
        });
        try {
          const result = yield* test.run(
            Effect.result(test.service.create(test.input, principal, `native-${placement}`)),
          );
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure") expect(result.failure.code).toBe("NATIVE_CONTRACT_INTENT");
          expect(test.captures()).toBe(0);
          expect(test.calls()).toBe(0);
        } finally {
          yield* test.dispose();
        }
      }
    }),
  );
  it.live(
    "native contract intent cannot opt direct or historical strict profiles into trusted review",
    () =>
      Effect.gen(function* () {
        const test = yield* setup();
        try {
          const input = { ...test.input, nativeContractIntent: "native-trusted-host-v1" as const };
          expect(
            (yield* test.run(
              Effect.flip(test.service.create(input, principal, "extraneous-native-intent")),
            )).code,
          ).toBe("NATIVE_CONTRACT_INTENT");
          expect(test.captures()).toBe(0);
          expect(test.calls()).toBe(0);
          const accepted = yield* test.run(
            test.service.create(test.input, principal, "original-no-native-intent"),
          );
          yield* test.run(test.service.drain());
          Object.assign(test.profile.routes.discovery, {
            nativeContract: "native-trusted-host-v1",
          });
          const replay = yield* test.run(
            test.service.create(test.input, principal, "original-no-native-intent"),
          );
          expect(replay.id).toBe(accepted.id);
          expect(Object.hasOwn(replay.input, "nativeContractIntent")).toBe(false);
          expect(Object.hasOwn(replay.profile.routes.discovery, "nativeContract")).toBe(false);
          expect(test.captures()).toBe(1);
          expect(
            (yield* test.run(
              Effect.flip(test.service.create(input, principal, "original-no-native-intent")),
            )).code,
          ).toBe("conflict");
        } finally {
          yield* test.dispose();
        }
      }),
  );
  it.live(
    "native contract intent is retained in the original accepted request and its replay",
    () =>
      Effect.gen(function* () {
        const test = yield* setup({
          profile: (base) => ({
            ...base,
            routes: {
              ...base.routes,
              discovery: { ...base.routes.discovery, nativeContract: "native-trusted-host-v1" },
            },
          }),
        });
        try {
          const input = { ...test.input, nativeContractIntent: "native-trusted-host-v1" as const };
          const accepted = yield* test.run(
            test.service.create(input, principal, "original-trusted-intent"),
          );
          yield* test.run(test.service.drain());
          Object.assign(test.profile, { version: 2 });
          const replay = yield* test.run(
            test.service.create(input, principal, "original-trusted-intent"),
          );
          expect(replay.id).toBe(accepted.id);
          expect(replay.input.nativeContractIntent).toBe("native-trusted-host-v1");
          expect(replay.profile.version).toBe(1);
          expect(replay.profile.routes.discovery.nativeContract).toBe("native-trusted-host-v1");
          expect(
            (yield* test.run(
              Effect.flip(test.service.create(test.input, principal, "original-trusted-intent")),
            )).code,
          ).toBe("conflict");
          expect(test.captures()).toBe(1);
        } finally {
          yield* test.dispose();
        }
      }),
  );
  it.live("public_reads_redact_private_transport_fields_while_retaining_original_artifacts", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      try {
        const job = yield* test.run(test.service.create(test.input, principal, "public-reads"));
        yield* test.run(test.service.drain());
        const content = {
          text: "/fixture/snapshot/app.ts Bearer transport-canary sk-fixtureprivatekey",
          privateMcpToken: "private-mcp-canary",
          hiddenReasoning: "private-reasoning-canary",
        };
        const id = C.ArtifactId.make("private-diagnostic");
        yield* test.run(
          test.rig.store.putArtifact({
            id,
            reviewId: job.id,
            snapshotId: job.snapshotId,
            kind: "diagnostic",
            content,
            digest: hash(JSON.stringify(content)),
          }),
        );
        const publicArtifact = yield* test.run(test.service.evidence(job.id, id, principal));
        expect(JSON.stringify(publicArtifact)).not.toContain("private-mcp-canary");
        expect(JSON.stringify(publicArtifact)).not.toContain("private-reasoning-canary");
        expect(JSON.stringify(publicArtifact)).not.toContain("/fixture/snapshot");
        expect(JSON.stringify(publicArtifact)).not.toContain("transport-canary");
        expect((yield* test.run(test.rig.store.getArtifact(id)))?.content).toEqual(content);
        expect((yield* test.run(test.service.list(principal, null, 1))).jobs[0]?.id).toBe(job.id);
        const readOnly = { ...principal, scopes: ["read"] as const };
        expect((yield* test.run(test.service.export(job.id, readOnly, "json"))).content).toContain(
          job.id,
        );
        expect(
          (yield* test.run(Effect.flip(test.service.evidence(job.id, id, readOnly)))).code,
        ).toBe("FORBIDDEN");
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live.each(["investigation", "challenge", "reporting"] as const)(
    "candidate_submitted_during_%s_is_retained_as_missing_work_and_partial",
    (role) =>
      Effect.gen(function* () {
        const test = yield* setup({ submitDuring: role });
        try {
          const job = yield* test.run(test.service.create(test.input, principal, `late-${role}`));
          yield* test.run(test.service.drain());
          expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
          const report = JSON.parse(
            (yield* test.run(test.service.export(job.id, principal, "json"))).content,
          );
          const late = report.findings.find(
            (finding: { candidate: { claim: string } }) =>
              finding.candidate.claim === "A newly discovered branch violates the obligation.",
          );
          expect(late).toBeDefined();
          expect(late.decision).toBeNull();
          expect(report.missingWork).toContain(`investigation for ${late.candidate.id} is missing`);
          expect(report.missingWork).toContain(`challenge for ${late.candidate.id} is missing`);
          expect(report.missingWork).toContain(
            `evidence decision for ${late.candidate.id} is missing`,
          );
          expect(
            (yield* test.run(test.rig.store.events(job.id))).some(
              (event) =>
                event.type === "candidate.limited" && event.payload.findingId === late.candidate.id,
            ),
          ).toBe(true);
          expect(test.calls()).toBe(4);
        } finally {
          yield* test.dispose();
        }
      }).pipe(Effect.scoped),
  );
  it.live("late_duplicate_uses_the_existing_backend_group_without_extra_paid_work", () =>
    Effect.gen(function* () {
      const test = yield* setup({ submitDuring: "reporting", duplicateSubmission: true });
      try {
        const job = yield* test.run(test.service.create(test.input, principal, "late-duplicate"));
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("completed");
        expect(yield* test.run(test.rig.store.listCandidates(job.id))).toHaveLength(2);
        const report = JSON.parse(
          (yield* test.run(test.service.export(job.id, principal, "json"))).content,
        );
        expect(report.findings).toHaveLength(1);
        expect(report.findings[0].groupedCandidateIds).toHaveLength(1);
        expect(report.missingWork).toEqual([]);
        expect(test.calls()).toBe(4);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("check_preparation_receives_the_remaining_model_task_deadline", () =>
    Effect.gen(function* () {
      let received: C.ReviewLimits | null = null;
      const test = yield* setup({
        behavior: "check",
        worker: {
          run: (_request, limits) => {
            received = limits;
            return Effect.fail(
              Runner.error(
                "FIXTURE_CHECK_INSPECTION",
                "The isolated worker recorded its dispatch limits.",
              ),
            );
          },
        },
      });
      try {
        const input = {
          ...test.input,
          limits: { ...test.profile.limits, taskMs: 30000, modelRequests: 2 },
        };
        const job = yield* test.run(test.service.create(input, principal, "task-check-deadline"));
        yield* test.run(test.service.drain());
        const limits = received as C.ReviewLimits | null;
        expect(limits).not.toBeNull();
        expect(limits!.jobMs).toBeLessThanOrEqual(limits!.taskMs);
        expect(limits!.preparationMs).toBeLessThanOrEqual(limits!.jobMs);
        expect(limits!.checkMs).toBeLessThanOrEqual(limits!.jobMs);
        expect(
          (yield* test.run(test.rig.store.events(job.id))).some(
            (event) => event.payload.code === "FIXTURE_CHECK_INSPECTION",
          ),
        ).toBe(true);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("accepted_profile_and_receipt_remain_frozen_after_configuration_changes", () =>
    Effect.gen(function* () {
      const entered = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      const test = yield* setup({
        onDiscovery: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      try {
        const accepted = yield* test.run(
          test.service.create(test.input, principal, "frozen-profile"),
        );
        yield* test.run(Deferred.await(entered));
        Object.assign(test.profile, { version: 2 });
        Object.assign(test.profile.routes.investigation, { model: "changed-model" });
        const replay = yield* test.run(
          test.service.create(test.input, principal, "frozen-profile"),
        );
        expect(replay.id).toBe(accepted.id);
        expect(replay.profile.version).toBe(1);
        expect(test.captures()).toBe(1);
        yield* test.run(Deferred.succeed(release, undefined));
        yield* test.run(test.service.drain());
        expect(
          (yield* test.run(test.rig.store.listTasks(accepted.id))).every(
            (task) => task.route.model === "fixture-model",
          ),
        ).toBe(true);
        expect(
          (yield* test.run(
            Effect.result(test.service.inspect(accepted.id, { ...principal, repositories: [] })),
          ))._tag,
        ).toBe("Failure");
      } finally {
        yield* test.run(Deferred.succeed(release, undefined));
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("legacy_acceptance_without_explicit_pipeline_intent_is_not_dispatched", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      try {
        yield* test.run(test.rig.store.putSnapshot(test.rig.snapshot()));
        const job = yield* test.run(
          test.rig.store.accept(test.rig.job(), "owner", "legacy-restart", "digest"),
        );
        yield* test.run(test.service.dispatchPending());
        expect(test.calls()).toBe(0);
        expect(test.captures()).toBe(0);
        expect((yield* test.run(test.rig.store.get(job.id)))?.state).toBe("queued");
        expect(yield* test.run(test.rig.store.listAttempts(job.id))).toHaveLength(0);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("completed_output_with_unknown_stop_preserves_uncertainty_and_stops_paid_work", () =>
    Effect.gen(function* () {
      const test = yield* setup({ behavior: "completed-unknown" });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, "completed-unknown"),
        );
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
        expect(test.calls()).toBe(1);
        expect((yield* test.run(test.rig.store.listAttempts(job.id)))[0]).toMatchObject({
          state: "uncertain",
          remoteStop: "unknown",
        });
        expect(
          (yield* test.run(test.rig.store.events(job.id))).some(
            (event) => event.type === "task.completed",
          ),
        ).toBe(false);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("declared_unreviewed_scope_keeps_the_review_partial", () =>
    Effect.gen(function* () {
      const test = yield* setup({ behavior: "unreviewed" });
      try {
        const job = yield* test.run(test.service.create(test.input, principal, "unreviewed"));
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
        const report = JSON.parse(
          (yield* test.run(test.service.export(job.id, principal, "json"))).content,
        );
        expect(report.scope.unreviewedPaths).toContain("app.ts");
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("scheduler_keeps_two_reviews_and_gives_waiting_detailed_work_the_next_slot", () =>
    Effect.gen(function* () {
      const entered = new Map<string, Deferred.Deferred<void>>();
      const releases = new Map<string, Deferred.Deferred<void>>();
      const starts: string[] = [];
      for (const repository of ["auto-a", "auto-b", "auto-c", "detail-d"]) {
        entered.set(repository, Deferred.makeUnsafe<void>());
        releases.set(repository, Deferred.makeUnsafe<void>());
      }
      const test = yield* setup({
        onDiscovery: (task: C.RoleTask): Effect.Effect<void, C.ReviewError> =>
          Effect.gen(function* () {
            const job = yield* test.rig.store.get(task.reviewId);
            const repository = job!.input.repositoryId;
            starts.push(repository);
            yield* Deferred.succeed(entered.get(repository)!, undefined);
            yield* Deferred.await(releases.get(repository)!);
          }),
      });
      const owner = { ...principal, repositories: ["auto-a", "auto-b", "auto-c", "detail-d"] };
      try {
        const create = (repositoryId: string, mode: C.ReviewMode) =>
          test.run(test.service.create({ ...test.input, repositoryId, mode }, owner, repositoryId));
        yield* create("auto-a", "automatic");
        yield* create("auto-b", "automatic");
        yield* test.run(Deferred.await(entered.get("auto-a")!));
        yield* test.run(Deferred.await(entered.get("auto-b")!));
        yield* create("auto-c", "automatic");
        yield* create("detail-d", "detailed");
        yield* test.run(Deferred.succeed(releases.get("auto-a")!, undefined));
        yield* test.run(Deferred.await(entered.get("detail-d")!));
        expect(starts).toEqual(["auto-a", "auto-b", "detail-d"]);
        yield* test.run(Deferred.succeed(releases.get("auto-b")!, undefined));
        yield* test.run(Deferred.await(entered.get("auto-c")!));
        yield* test.run(Deferred.succeed(releases.get("detail-d")!, undefined));
        yield* test.run(Deferred.succeed(releases.get("auto-c")!, undefined));
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.rig.store.listJobs())).jobs.map((job) => job.state)).toEqual([
          "completed",
          "completed",
          "completed",
          "completed",
        ]);
      } finally {
        for (const release of releases.values())
          yield* test.run(Deferred.succeed(release, undefined));
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("cancellation_keeps_paid_stop_uncertainty_and_registered_partial_candidates", () =>
    Effect.gen(function* () {
      const entered = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      const test = yield* setup({
        onDiscovery: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      try {
        const job = yield* test.run(test.service.create(test.input, principal, "cancel"));
        yield* test.run(Deferred.await(entered));
        yield* test.run(test.service.cancel(job.id, principal, "Owner cancelled the review."));
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("cancelled");
        expect((yield* test.run(test.rig.store.listAttempts(job.id)))[0]).toMatchObject({
          state: "uncertain",
          remoteStop: "unknown",
        });
        expect(yield* test.run(test.rig.store.listCandidates(job.id))).toHaveLength(1);
        expect(
          (yield* test.run(test.rig.store.events(job.id))).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toHaveLength(1);
      } finally {
        yield* test.run(Deferred.succeed(release, undefined));
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("restart_marks_the_recorded_running_model_attempt_uncertain_without_replay", () =>
    Effect.gen(function* () {
      const directory = NodeFS.mkdtempSync(
        NodePath.join(NodeOS.tmpdir(), "review-dispatch-recovery-"),
      );
      const filename = NodePath.join(directory, "state.sqlite");
      const entered = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      let test = yield* setup({
        filename,
        onDiscovery: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      try {
        const job = yield* test.run(test.service.create(test.input, principal, "crash"));
        yield* test.run(Deferred.await(entered));
        yield* test.dispose();
        test = yield* setup({ filename });
        yield* test.run(test.service.dispatchPending());
        expect(test.calls()).toBe(0);
        expect((yield* test.run(test.rig.store.listAttempts(job.id)))[0]).toMatchObject({
          state: "uncertain",
          remoteStop: "unknown",
        });
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe(
          "interrupted",
        );
        expect(yield* test.run(test.rig.store.listCandidates(job.id))).toHaveLength(1);
      } finally {
        yield* test.run(Deferred.succeed(release, undefined));
        yield* test.dispose();
        NodeFS.rmSync(directory, { recursive: true, force: true });
      }
    }).pipe(Effect.scoped),
  );
  it.live("last_paid_request_can_finish_its_registered_check", () =>
    Effect.gen(function* () {
      const test = yield* setup({ behavior: "check" });
      try {
        const input = { ...test.input, limits: { ...test.profile.limits, modelRequests: 2 } };
        const job = yield* test.run(test.service.create(input, principal, "last-check"));
        yield* test.run(test.service.drain());
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(2);
        expect(
          events.some(
            (event) =>
              event.type === "check.limited" && event.payload.code === "WORKER_UNAVAILABLE",
          ),
        ).toBe(true);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("discovery_runs_without_test_edits", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      try {
        const creation = yield* test.run(
          Effect.result(test.service.create(test.input, principal, "discovery")),
        );
        expect(creation._tag).toBe("Success");
        if (creation._tag !== "Success") return;
        const accepted = creation.success;
        yield* test.run(test.service.drain());
        const job = yield* test.run(test.service.inspect(accepted.id, principal));
        expect(job.state).toBe("completed");
        expect(
          (yield* test.run(test.rig.store.listDispatches(job.id))).filter(
            (dispatch) => dispatch.state === "pending" || dispatch.state === "running",
          ),
        ).toHaveLength(0);
        expect((yield* test.run(test.rig.store.listCandidates(job.id)))[0]?.claim).toBe(
          "The empty-input branch returns null.",
        );
        expect((yield* test.run(test.rig.store.listDecisions(job.id)))[0]).toMatchObject({
          evidenceState: "Supported by source evidence",
          severity: "low",
        });
        expect(
          (yield* test.run(test.rig.store.listTasks(job.id))).map((task) => task.role),
        ).toEqual(expect.arrayContaining(["discovery", "investigation", "challenge", "reporting"]));
        expect(accepted.baseSnapshotId).not.toBe(accepted.snapshotId);
        const replay = yield* test.run(test.service.create(test.input, principal, "discovery"));
        expect(replay.id).toBe(accepted.id);
        expect(test.captures()).toBe(1);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("one_repair_counts_toward_limit", () =>
    Effect.gen(function* () {
      const test = yield* setup({ behavior: "repair" });
      try {
        const accepted = yield* test.run(test.service.create(test.input, principal, "repair"));
        yield* test.run(test.service.drain());
        const events = yield* test.run(test.rig.store.events(accepted.id));
        const requestCount = events.filter(
          (event) => event.type === "model.request-reserved",
        ).length;
        const repairAttempts = events.filter(
          (event) => event.type === "task.dispatch" && event.payload.purpose === "repair",
        ).length;
        const exhaustedJobState = (yield* test.run(test.service.inspect(accepted.id, principal)))
          .state;
        expect(requestCount).toBe(24);
        expect(requestCount).toBeLessThanOrEqual(24);
        expect(repairAttempts).toBe(1);
        expect(exhaustedJobState).toBe("partial");
        expect(yield* test.run(test.rig.store.listCandidates(accepted.id))).not.toHaveLength(0);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("request_cannot_raise_profile_limits", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      try {
        const raised = { ...test.input, limits: { ...test.profile.limits, modelRequests: 25 } };
        expect(
          (yield* test.run(Effect.flip(test.service.create(raised, principal, "raised")))).code,
        ).toBe("LIMITS_EXCEEDED");
        const lowered = { ...test.input, limits: { ...test.profile.limits, modelRequests: 1 } };
        const job = yield* test.run(test.service.create(lowered, principal, "lowered"));
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
        expect(
          (yield* test.run(test.rig.store.events(job.id))).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toHaveLength(1);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("models_cannot_invent_observations", () =>
    Effect.gen(function* () {
      const test = yield* setup({ behavior: "foreign" });
      try {
        const job = yield* test.run(test.service.create(test.input, principal, "foreign"));
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
        expect(yield* test.run(test.rig.store.listObservations(job.id))).toEqual([]);
        expect(
          (yield* test.run(test.rig.store.events(job.id))).some(
            (event) => event.type === "task.limited" && event.payload.code === "INVALID_OUTPUT",
          ),
        ).toBe(true);
        const reporting = (yield* test.run(test.rig.store.listTasks(job.id))).find(
          (task) => task.role === "reporting",
        )!;
        const json = JSON.parse(
          (yield* test.run(test.service.export(job.id, principal, "json"))).content,
        );
        expect(
          json.actualRoutes.find((route: { taskId: string }) => route.taskId === reporting.id),
        ).toMatchObject({
          actualConnectionId: reporting.route.connectionId,
          actualModel: "observed-model",
          remoteStop: "confirmed",
          usage: { controllableRequests: 1 },
        });
        const markdown = (yield* test.run(test.service.export(job.id, principal, "markdown")))
          .content;
        expect(markdown).toContain(
          `reporting task ${reporting.id}: observed model observed-model, connection ${reporting.route.connectionId}, stop confirmed.`,
        );
        expect(markdown).toContain(`Usage for task ${reporting.id}: {"controllableRequests":1}`);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("uncertain_request_is_not_replayed", () =>
    Effect.gen(function* () {
      const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "automated-review-"));
      const filename = NodePath.join(directory, "state.sqlite");
      let test = yield* setup({ filename, behavior: "uncertain" });
      try {
        const job = yield* test.run(test.service.create(test.input, principal, "uncertain"));
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.rig.store.listAttempts(job.id)))[0]).toMatchObject({
          state: "uncertain",
          remoteStop: "unknown",
        });
        yield* test.dispose();
        test = yield* setup({ filename });
        yield* test.run(test.service.dispatchPending());
        const replay = yield* test.run(test.service.create(test.input, principal, "uncertain"));
        yield* test.run(test.service.drain());
        expect(replay.id).toBe(job.id);
        expect(test.calls()).toBe(0);
        expect(yield* test.run(test.rig.store.listCandidates(job.id))).toHaveLength(1);
        expect(
          (yield* test.run(test.rig.store.events(job.id))).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toHaveLength(1);
      } finally {
        yield* test.dispose();
        NodeFS.rmSync(directory, { recursive: true, force: true });
      }
    }).pipe(Effect.scoped),
  );
});
