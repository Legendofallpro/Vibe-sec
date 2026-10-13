import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Schema from "effect/Schema";
import * as C from "@t3tools/contracts";
import * as Engine from "./AutomatedReviewService.ts";
import * as Policy from "./EvidencePolicy.ts";
import * as Reports from "./ReportRenderer.ts";
import * as Store from "./ReviewStore.ts";
import * as Source from "./SourceAccess.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Tools from "./runners/ReviewTools.ts";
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
const setup = async (
  options: { filename?: string; behavior?: "normal" | "repair" | "uncertain" | "foreign" } = {},
) => {
  const rig = await makeReviewRig({ ...(options.filename ? { filename: options.filename } : {}) });
  const profile = Schema.decodeUnknownSync(C.ReviewProfile)({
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
      capture: () => {
        captures++;
        return Effect.succeed({ baseSnapshot: snapshots[0]!, snapshot: snapshots[1]! });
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
          worker: {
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
      run: (task, tools) =>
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
                reviewedPaths: ["app.ts"],
                unreviewedPaths: [],
              };
              break;
            }
            case "investigation":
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
            remoteStop: "confirmed" as const,
          };
        }),
    }),
  );
  const runtime = ManagedRuntime.make(
    Engine.layer.pipe(
      Layer.provideMerge(Reports.layer),
      Layer.provideMerge(Policy.layer),
      Layer.provideMerge(Policy.requirementVerificationLayer),
      Layer.provideMerge(external),
    ),
  );
  const service = await runtime.runPromise(Engine.AutomatedReviewService);
  return {
    rig,
    runtime,
    service,
    input,
    profile,
    captures: () => captures,
    calls: () => calls,
    run: runtime.runPromise.bind(runtime),
    dispose: async () => {
      await runtime.dispose();
      await rig.dispose();
    },
  };
};

describe("automated review engine", () => {
  it("discovery_runs_without_test_edits", async () => {
    const test = await setup();
    try {
      const creation = await test.run(
        Effect.result(test.service.create(test.input, principal, "discovery")),
      );
      expect(creation._tag).toBe("Success");
      if (creation._tag !== "Success") return;
      const accepted = creation.success;
      await test.run(test.service.drain());
      const job = await test.run(test.service.inspect(accepted.id, principal));
      expect(job.state).toBe("completed");
      expect((await test.rig.run(test.rig.store.listCandidates(job.id)))[0]?.claim).toBe(
        "The empty-input branch returns null.",
      );
      expect((await test.rig.run(test.rig.store.listDecisions(job.id)))[0]).toMatchObject({
        evidenceState: "Supported by source evidence",
        severity: "low",
      });
      expect(
        (await test.rig.run(test.rig.store.listTasks(job.id))).map((task) => task.role),
      ).toEqual(expect.arrayContaining(["discovery", "investigation", "challenge", "reporting"]));
      expect(accepted.baseSnapshotId).not.toBe(accepted.snapshotId);
      const replay = await test.run(test.service.create(test.input, principal, "discovery"));
      expect(replay.id).toBe(accepted.id);
      expect(test.captures()).toBe(1);
    } finally {
      await test.dispose();
    }
  });
  it("one_repair_counts_toward_limit", async () => {
    const test = await setup({ behavior: "repair" });
    try {
      const accepted = await test.run(test.service.create(test.input, principal, "repair"));
      await test.run(test.service.drain());
      const events = await test.rig.events(accepted.id);
      const requestCount = events.filter((event) => event.type === "model.request-reserved").length;
      const repairAttempts = events.filter(
        (event) => event.type === "task.dispatch" && event.payload.purpose === "repair",
      ).length;
      const exhaustedJobState = (await test.run(test.service.inspect(accepted.id, principal)))
        .state;
      expect(requestCount).toBe(24);
      expect(requestCount).toBeLessThanOrEqual(24);
      expect(repairAttempts).toBe(1);
      expect(exhaustedJobState).toBe("partial");
      expect(await test.rig.run(test.rig.store.listCandidates(accepted.id))).not.toHaveLength(0);
    } finally {
      await test.dispose();
    }
  });
  it("request_cannot_raise_profile_limits", async () => {
    const test = await setup();
    try {
      const raised = { ...test.input, limits: { ...test.profile.limits, modelRequests: 25 } };
      expect(
        (await test.run(Effect.flip(test.service.create(raised, principal, "raised")))).code,
      ).toBe("LIMITS_EXCEEDED");
      const lowered = { ...test.input, limits: { ...test.profile.limits, modelRequests: 1 } };
      const job = await test.run(test.service.create(lowered, principal, "lowered"));
      await test.run(test.service.drain());
      expect((await test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
      expect(
        (await test.rig.events(job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(1);
    } finally {
      await test.dispose();
    }
  });
  it("models_cannot_invent_observations", async () => {
    const test = await setup({ behavior: "foreign" });
    try {
      const job = await test.run(test.service.create(test.input, principal, "foreign"));
      await test.run(test.service.drain());
      expect((await test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
      expect(await test.rig.observations(job.id)).toEqual([]);
      expect(
        (await test.rig.events(job.id)).some(
          (event) => event.type === "task.limited" && event.payload.code === "INVALID_OUTPUT",
        ),
      ).toBe(true);
    } finally {
      await test.dispose();
    }
  });
  it("uncertain_request_is_not_replayed", async () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "automated-review-"));
    const filename = NodePath.join(directory, "state.sqlite");
    let test = await setup({ filename, behavior: "uncertain" });
    try {
      const job = await test.run(test.service.create(test.input, principal, "uncertain"));
      await test.run(test.service.drain());
      expect((await test.rig.run(test.rig.store.listAttempts(job.id)))[0]).toMatchObject({
        state: "uncertain",
        remoteStop: "unknown",
      });
      await test.dispose();
      test = await setup({ filename });
      await test.run(test.service.dispatchPending());
      const replay = await test.run(test.service.create(test.input, principal, "uncertain"));
      await test.run(test.service.drain());
      expect(replay.id).toBe(job.id);
      expect(test.calls()).toBe(0);
      expect(await test.rig.run(test.rig.store.listCandidates(job.id))).toHaveLength(1);
      expect(
        (await test.rig.events(job.id)).filter((event) => event.type === "model.request-reserved"),
      ).toHaveLength(1);
    } finally {
      await test.dispose();
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});
