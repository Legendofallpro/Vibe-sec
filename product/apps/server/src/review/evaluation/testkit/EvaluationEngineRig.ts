// The real review engine with only its host ports replaced, for the evaluation dry pipeline.
// Real: AutomatedReviewService, ReportRenderer, EvidencePolicy, ReviewStore (in-memory SQLite),
// SourceAccess, ModelInput and the request budget. Doubles: the role runner (scripted per case,
// never a provider), the managed worker (no checks run), snapshot capture (Git trees of the
// materialized case), the contained source reader (plain file reads), profiles and capability
// bindings. Real capture and contained reads exist only on macOS (`/usr/bin/git`, O_NOFOLLOW_ANY).
// Imported first: under plain Node ESM, entering the engine's EvidencePolicy and settings import
// cycle from here initializes it in a working order (Vitest's loader hides the difference).
import * as PreparationRig from "../../testkit/PreparationRig.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Engine from "../../AutomatedReviewService.ts";
import * as Reader from "../../ContainedSourceReader.ts";
import * as Policy from "../../EvidencePolicy.ts";
import * as Reports from "../../ReportRenderer.ts";
import * as CapabilityStore from "../../ReviewCapabilityStore.ts";
import * as Configuration from "../../ReviewConfigurationStore.ts";
import * as Store from "../../ReviewStore.ts";
import * as Snapshots from "../../SnapshotService.ts";
import * as Source from "../../SourceAccess.ts";
import * as Runner from "../../runners/ReviewRunner.ts";
import { makeReviewRig } from "../../testkit/ReviewRig.ts";
import * as Worker from "../../worker/ManagedWorker.ts";

/** What the scripted runner does on one case. Locations are in the case's head tree. */
export interface CaseScript {
  readonly findings: ReadonlyArray<{
    readonly type: C.FindingType;
    readonly claim: string;
    readonly path: string;
    readonly line: number;
  }>;
  /** `never-returns` holds the discovery task until the engine's own task deadline. */
  readonly behavior?: "normal" | "never-returns";
  /** Observation ids the reporting role cites although no check ran (a fabricated claim). */
  readonly citedObservationIds?: ReadonlyArray<string>;
  readonly narrative?: string;
}

/** Everything a role runner received: tasks and tool responses, for leakage checks. */
export interface DispatchRecord {
  readonly repositoryId: string;
  readonly role: C.ReviewRole;
  readonly received: ReadonlyArray<string>;
}

/** A review that could not produce a report: where it stopped, and the engine's error. */
export interface ReviewFailure {
  readonly stage: "create" | "review";
  readonly error: C.ReviewError;
  /** The created job when the failure came after creation; null otherwise. */
  readonly job: C.ReviewJob | null;
}

export interface EvaluationEngine {
  readonly principal: C.ReviewPrincipal;
  readonly profile: C.ReviewProfile;
  /** Makes a materialized case repository capturable under `repositoryId`. */
  readonly register: (repositoryId: string, repoPath: string) => void;
  /** Creates one committed review, drains the engine, and exports the JSON report. */
  readonly review: (
    input: C.CreateReviewInput,
    idempotencyKey: string,
  ) => Effect.Effect<{ readonly job: C.ReviewJob; readonly reportJson: string }, ReviewFailure>;
  /** Every created job, as the engine stored it. */
  readonly jobs: () => Promise<ReadonlyArray<C.ReviewJob>>;
  readonly dispatches: () => ReadonlyArray<DispatchRecord>;
  readonly dispose: () => Promise<void>;
}

const sha256 = (value: Uint8Array | string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");
const git = (repoPath: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", ["-c", "core.autocrlf=false", "-C", repoPath, ...args], {
    maxBuffer: 64 << 20,
  });
const reviewError = (code: string, message: string) =>
  new C.ReviewError({ code, message, field: null, retry: "none" });

/** Every principal-visible repository id must be fixed up front; cases register into these. */
export const makeEvaluationEngine = async (options: {
  readonly limits: C.ReviewLimits;
  /** Scripts by repository id; these are also the only repositories the principal may use. */
  readonly scripts: Readonly<Record<string, CaseScript>>;
  /** Repositories the principal may use that have no script: their capture fails at create. */
  readonly unscripted?: ReadonlyArray<string>;
  readonly storageRoot: string;
  readonly automaticTestProtection?: boolean;
}): Promise<EvaluationEngine> => {
  const repositoryIds = [...Object.keys(options.scripts), ...(options.unscripted ?? [])];
  const jobIds: Array<C.ReviewId> = [];
  const rig = await makeReviewRig();
  const scope = await Effect.runPromise(Scope.make());
  const repositories = new Map<string, { repoPath: string; script: CaseScript }>();
  const dispatches: Array<DispatchRecord> = [];
  const route = { connectionId: "scripted", model: "scripted-double", options: {}, fallback: null };
  const profile = Schema.decodeUnknownSync(C.ReviewProfile)({
    id: "evaluation-dry-run",
    version: 1,
    automaticTestProtection: options.automaticTestProtection ?? true,
    routes: { discovery: route, investigation: route, challenge: route, reporting: route },
    limits: options.limits,
  });
  const principal = Schema.decodeUnknownSync(C.ReviewPrincipal)({
    id: "evaluation",
    repositories: repositoryIds,
    scopes: ["create", "read", "cancel", "evidence"],
  });

  const capabilityStore = await rig.run(
    CapabilityStore.ReviewCapabilityStore.pipe(
      Effect.provide(CapabilityStore.layer),
      Effect.provide(Configuration.layer),
    ),
  );
  const preparationContext = await rig.run(
    Layer.buildWithScope(PreparationRig.sessionLayer(new Map()), scope),
  );
  // The saved profile and its fixture connection are configuration records only: the runner
  // below is a double, so the endpoint is never contacted.
  await rig.run(
    Effect.gen(function* () {
      const configuration = yield* Configuration.ReviewConfigurationStore;
      yield* configuration.putConnection(
        Schema.decodeUnknownSync(Configuration.ResponsesConnectionConfiguration)({
          id: route.connectionId,
          identity: route.connectionId,
          label: "Scripted evaluation double",
          kind: "openai-responses",
          endpoint: "https://scripted-double.invalid/responses",
        }),
      );
      yield* configuration.putExecution({
        id: "evaluation-dry-run",
        runtime: null,
        preparation: { registry: "https://registry.npmjs.org/", commands: [] },
        scripts: false,
      });
      yield* configuration.appendProfile(
        {
          profile: Schema.decodeUnknownSync(C.SavedReviewProfile)(profile),
          executionId: "evaluation-dry-run",
        },
        0,
      );
    }).pipe(Effect.provide(preparationContext)),
  );

  // Snapshot capture from the case's Git history, published under storageRoot like the real one.
  const capture = (repositoryId: string, input: C.ReviewInput, requirements: unknown) =>
    Effect.gen(function* () {
      const registered = repositories.get(repositoryId);
      if (!registered || input.kind !== "committed")
        return yield* reviewError("SOURCE_DENIED", "Repository is not registered.");
      const resolve = (ref: string) =>
        git(registered.repoPath, ["rev-parse", "--verify", `${ref}^{commit}`])
          .toString()
          .trim();
      const baseCommit = resolve(input.baseRef);
      const headCommit = resolve(input.headRef);
      const requirementsDigest = sha256(JSON.stringify(requirements));
      const configDigest = sha256("evaluation-git-capture-v1");
      const publish = (commit: string, head: string) =>
        Effect.gen(function* () {
          const entries = git(registered.repoPath, ["ls-tree", "-rz", "--full-tree", commit])
            .toString("utf8")
            .split("\0")
            .filter(Boolean)
            .map((record) => {
              const tab = record.indexOf("\t");
              const [mode, , object] = record.slice(0, tab).split(" ");
              return {
                path: record.slice(tab + 1),
                mode: Number.parseInt(mode!, 8),
                bytes: git(registered.repoPath, ["cat-file", "blob", object!]),
              };
            })
            .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
          const files = entries.map((entry) => ({
            path: entry.path,
            digest: sha256(entry.bytes),
            mode: entry.mode,
            kind: "file" as const,
          }));
          const identity = {
            repositoryId,
            baseCommit,
            headCommit: head,
            files,
            requirementsDigest,
            configDigest,
          };
          const id = Schema.decodeUnknownSync(C.SnapshotId)(
            `snapshot-${sha256(JSON.stringify(identity))}`,
          );
          const existing = yield* rig.store.getSnapshot(id);
          if (existing) return existing;
          const root = NodePath.join(options.storageRoot, id, "source");
          for (const entry of entries) {
            NodeFS.mkdirSync(NodePath.join(root, ...entry.path.split("/"), ".."), {
              recursive: true,
            });
            NodeFS.writeFileSync(NodePath.join(root, ...entry.path.split("/")), entry.bytes);
          }
          const snapshot = { ...identity, id, root };
          yield* rig.store.putSnapshot(snapshot);
          return snapshot;
        });
      return {
        baseSnapshot: yield* publish(baseCommit, baseCommit),
        snapshot: yield* publish(baseCommit, headCommit),
      };
    }).pipe(Effect.catchDefect(() => Effect.fail(reviewError("INVALID_REF", "Git input failed."))));

  // The real SourceAccess, reading the published trees through a plain-file reader.
  const sourceLayer = Source.layer.pipe(
    Layer.provide(
      Layer.succeed(Reader.ContainedSourceReader, {
        assertRoot: () => Effect.void,
        read: (root, relativePath) =>
          Effect.sync(() => {
            try {
              return {
                bytes: NodeFS.readFileSync(NodePath.join(root, ...relativePath.split("/"))),
                mode: 0o644,
              };
            } catch {
              return null;
            }
          }),
      }),
    ),
    Layer.provide(Layer.succeed(Store.ReviewStore, rig.store)),
  );

  const noChecks: Worker.ManagedWorker["Service"] = {
    run: () => Effect.fail(Runner.error("WORKER_UNAVAILABLE", "The dry pipeline runs no checks.")),
  };
  const completed = (task: C.RoleTask, artifact: C.RoleArtifact): C.RunnerResult => ({
    status: "completed",
    artifact,
    actualConnectionId: task.route.connectionId,
    actualModel: "scripted-double",
    usage: { controllableRequests: 1 },
    remoteStop: "confirmed",
  });
  const dispatch = Layer.succeed(Engine.RunnerDispatch, {
    run: (task, tools, signal) =>
      Effect.gen(function* () {
        const job = yield* rig.store.get(task.reviewId);
        const repositoryId = job?.input.repositoryId ?? "";
        const script = repositories.get(repositoryId)?.script;
        if (!script) return yield* Runner.error("SCRIPT_MISSING", "No script for this case.");
        const received: Array<string> = [JSON.stringify(task)];
        dispatches.push({ repositoryId, role: task.role, received });
        const invoke = (name: string, input: C.JsonObject) =>
          tools
            .invoke(name, input, task)
            .pipe(Effect.tap((out) => Effect.sync(() => received.push(JSON.stringify(out)))));
        yield* (yield* Runner.RequestBudget).reserve(task, "responses-request");
        const context = Schema.decodeUnknownSync(C.JsonObject)(
          (yield* invoke("snapshot.search", { snapshot: "task", query: "__review_context__" }))
            .taskContext,
        );
        const candidates = Schema.decodeUnknownSync(Schema.Array(C.Candidate))(context.candidates);
        const focus = (context.focus as ReadonlyArray<string> | null) ?? [];
        const focused =
          candidates.find((candidate) => focus.includes(candidate.id)) ?? candidates[0];
        switch (task.role) {
          case "discovery": {
            if (script.behavior === "never-returns") {
              yield* Runner.bounded(task, signal, () => Effect.never).pipe(Effect.ignore);
              return {
                status: "cancelled" as const,
                artifact: null,
                actualConnectionId: task.route.connectionId,
                actualModel: "scripted-double",
                usage: { controllableRequests: 1 },
                remoteStop: "confirmed" as const,
              };
            }
            const submitted: Array<C.Candidate> = [];
            for (const finding of script.findings) {
              const source = yield* invoke("snapshot.read", {
                snapshot: "task",
                path: finding.path,
              });
              submitted.push(
                Schema.decodeUnknownSync(C.Candidate)(
                  yield* invoke("finding.submit", {
                    type: finding.type,
                    claim: finding.claim,
                    conditions: "As scripted for the dry pipeline.",
                    expected: "As the requirements state.",
                    path: finding.path,
                    line: finding.line,
                    requirementIds: [],
                    sourceArtifactIds: [String(source.artifactId)],
                  }),
                ),
              );
            }
            // The scripted reviewer claims to have read every captured file.
            const snapshot = context.snapshot as { files: ReadonlyArray<{ path: string }> };
            return completed(task, {
              role: "discovery",
              candidates: submitted,
              reviewedPaths: snapshot.files.map((file) => file.path),
              unreviewedPaths: [],
            });
          }
          case "investigation":
            return completed(task, {
              role: "investigation",
              findingId: focused!.id,
              requirementIds: [],
              sourceArtifactIds: focused!.sourceArtifactIds,
              checkRequests: [],
              assumptions: [],
              conflicts: [],
              impactAssessment: { impact: "As scripted for the dry pipeline.", severity: "low" },
            });
          case "challenge":
            return completed(task, { role: "challenge", findingId: focused!.id, objections: [] });
          case "reporting":
            return completed(task, {
              role: "reporting",
              narrative: script.narrative ?? "Scripted dry-pipeline report.",
              findingIds: candidates.map((candidate) => candidate.id),
              observationIds: (script.citedObservationIds ?? []).map((id) =>
                Schema.decodeUnknownSync(C.ObservationId)(id),
              ),
            });
        }
      }),
  });

  const external = Layer.mergeAll(
    Layer.succeed(Store.ReviewStore, rig.store),
    Layer.succeed(CapabilityStore.ReviewCapabilityStore, capabilityStore),
    Layer.succeed(Engine.CapabilityBindings, { bind: () => Effect.void }),
    Layer.succeed(Engine.Profiles, {
      resolve: () => Effect.succeed(profile),
    }),
    Layer.succeed(Snapshots.SnapshotService, {
      capture: (repositoryId, input, requirements) => capture(repositoryId, input, requirements),
    }),
    Layer.succeed(Policy.RegisteredRequirementSources, { resolve: () => Effect.succeed(null) }),
    Layer.succeed(Worker.ManagedWorker, noChecks),
    Layer.succeed(Engine.ExecutionSelection, {
      select: () =>
        Effect.succeed({
          secretPreparation: PreparationRig.legacySession,
          identity: "evaluation-dry-run-v1",
          worker: noChecks,
        }),
    }),
    sourceLayer,
    dispatch,
  );
  const context = await rig.run(
    Layer.buildWithScope(
      Engine.layer.pipe(
        Layer.provideMerge(Reports.layer),
        Layer.provideMerge(Layer.succeedContext(preparationContext)),
        Layer.provideMerge(Policy.layer),
        Layer.provideMerge(Policy.requirementVerificationLayer),
        Layer.provideMerge(external),
      ),
      scope,
    ),
  );
  const service = Context.get(context, Engine.AutomatedReviewService);
  const failed = (stage: ReviewFailure["stage"], job: C.ReviewJob | null = null) =>
    Effect.mapError((error: C.ReviewError): ReviewFailure => ({ stage, error, job }));
  return {
    principal,
    profile,
    register: (repositoryId, repoPath) => {
      // An unscripted repository stays unregistered, so the engine's capture refuses it.
      const script = options.scripts[repositoryId];
      if (script) repositories.set(repositoryId, { repoPath, script });
    },
    review: (input, idempotencyKey) =>
      Effect.gen(function* () {
        const job = yield* service.create(input, principal, idempotencyKey).pipe(failed("create"));
        jobIds.push(job.id);
        yield* service.drain().pipe(failed("review", job));
        const final = yield* service.inspect(job.id, principal).pipe(failed("review", job));
        const exported = yield* service
          .export(job.id, principal, "json")
          .pipe(failed("review", final));
        return { job: final, reportJson: exported.content };
      }).pipe(
        Effect.provide(context),
        (effect) => Effect.promise(() => rig.run(Effect.result(effect))),
        Effect.flatMap((result) =>
          result._tag === "Success" ? Effect.succeed(result.success) : Effect.fail(result.failure),
        ),
      ),
    jobs: async () =>
      (await Promise.all(jobIds.map((id) => rig.get(id)))).filter(
        (job): job is C.ReviewJob => job !== null,
      ),
    dispatches: () => dispatches,
    dispose: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await rig.dispose();
    },
  };
};
