import * as PreparationStore from "./input/SecretPreparationStore.ts";
import * as ModelInput from "./input/ModelInput.ts";
import * as ScannerProcess from "./input/ScannerProcess.ts";
import * as PreparationConfiguration from "./input/PreparationConfiguration.ts";
import * as CapabilityStore from "./ReviewCapabilityStore.ts";
import * as Capabilities from "./ReviewCapabilityService.ts";
import * as Authority from "./ReviewAuthority.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Fiber from "effect/Fiber";
import { FileSystem } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { TestClock } from "effect/testing";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Resolver from "./ReviewRunnerResolver.ts";
import * as Settings from "./ReviewSettingsService.ts";
import * as Native from "./runners/ClaudeReviewRunner.ts";
import * as Responses from "./runners/OpenAIResponsesRunner.ts";
import * as Messages from "./runners/AnthropicMessagesRunner.ts";
import * as Chat from "./runners/ChatCompletionsRunner.ts";
import * as Containers from "./worker/ContainerController.ts";
import * as NativeRig from "./testkit/NativeProcessRig.ts";
import * as C from "@t3tools/contracts";
import * as Targets from "./security/TargetService.ts";
import * as SecurityInvestigation from "./security/SecurityInvestigation.ts";
import * as CoverageLedger from "./security/CoverageLedger.ts";
import * as CoverageReuse from "./security/CoverageReuse.ts";
import * as InvestigationInputSource from "./security/InvestigationInputSource.ts";
import * as Guidance from "./security/Guidance.ts";
import * as Engine from "./AutomatedReviewService.ts";
import { diagnoseReview } from "./diagnostics/DiagnosticRuntime.ts";
import * as Advisory from "./diagnostics/AdvisoryStore.ts";
import * as Diagnostics from "./diagnostics/DiagnosticService.ts";
import * as Guard from "./input/CredentialGuard.ts";
import * as PreparationRig from "./testkit/PreparationRig.ts";
import * as SecretPreparation from "./input/SecretPreparation.ts";
import * as Policy from "./EvidencePolicy.ts";
import * as Reports from "./ReportRenderer.ts";
import * as Store from "./ReviewStore.ts";
import * as Source from "./SourceAccess.ts";
import * as Snapshots from "./SnapshotService.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as RoleInstructions from "./runners/RoleInstructions.ts";
import * as ToolDefinitions from "./runners/ReviewToolDefinitions.ts";
import { scenarioDefinition } from "./EndToEndReviewFixture.ts";
import * as ProtectionInvestigator from "./specialist/ProtectionInvestigator.ts";
import * as RequirementChallenge from "./specialist/RequirementChallenge.ts";
import * as TestIntervention from "./specialist/TestIntervention.ts";
import * as Result from "./worker/VitestResult.ts";
import * as Worker from "./worker/ManagedWorker.ts";
import { makeReviewRig } from "./testkit/ReviewRig.ts";

const decodeFixtureSnapshotId = Schema.decodeUnknownSync(C.SnapshotId);
const decodeFixtureJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const decodeFixtureObservationId = Schema.decodeUnknownSync(C.ObservationId);
const decodeFixtureCheckObservation = Schema.decodeUnknownSync(C.CheckObservation);
const decodeFixtureDiagnosticObservation = Schema.decodeUnknownSync(C.DiagnosticObservation);
const decodeFixtureProtectionAssessment = Schema.decodeUnknownSync(C.ProtectionAssessment);

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const decodeNativeMcpReply = Schema.decodeUnknownEffect(
  Schema.Struct({
    result: Schema.Struct({ content: Schema.Array(Schema.Struct({ text: Schema.String })) }),
  }),
);
const decodeResponsesConnection = Schema.decodeUnknownSync(
  Configuration.ResponsesConnectionConfiguration,
);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeNativeIdentifier = Schema.decodeUnknownSync(C.NativeSafeIdentifier);
const decodeSavedPreparationProfile = Schema.decodeUnknownSync(C.SavedReviewProfile);
const decodeReviewProfile = Schema.decodeUnknownSync(C.ReviewProfile);
const decodeConfigurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeSourceSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeCreateInput = Schema.decodeUnknownSync(C.CreateReviewInput);
const principal = Schema.decodeUnknownSync(C.ReviewPrincipal)({
  id: "owner",
  repositories: ["repo"],
  scopes: ["create", "read", "cancel", "evidence"],
});
const decodeTriageCandidate = Schema.decodeUnknownSync(C.Candidate);
const decodeTriageCandidates = Schema.decodeUnknownSync(Schema.Array(C.Candidate));
const candidateProposal = {
  type: "production_defect",
  claim: "The empty-input branch returns null.",
  conditions: "Input is empty.",
  expected: "Return an array.",
  path: "app.ts",
  line: 1,
  requirementIds: [],
};
const decodeCheckSourceContent = Schema.decodeUnknownSync(
  Schema.Struct({ path: Schema.String, text: Schema.String }),
);
const protectionRequirement = {
  id: "R1",
  source: "owner",
  revision: "1",
  text: "Return an array for empty input.",
  digest: hash("Return an array for empty input."),
};
const continuingApplicability = Schema.decodeUnknownSync(Policy.RequirementApplicability)({
  state: "continuing",
  reason: "The same scoped fixture obligation is published at both captured commits.",
  base: {
    snapshotId: "base-captured",
    sourceArtifactId: "requirement-base",
    path: "requirements.json",
    fileDigest: "a".repeat(64),
    revision: "base-commit",
    scopePaths: ["app.ts"],
  },
  submitted: {
    snapshotId: "head-captured",
    sourceArtifactId: "requirement-head",
    path: "requirements.json",
    fileDigest: "a".repeat(64),
    revision: "head-commit",
    scopePaths: ["app.ts"],
  },
});
const continuingVerification: Policy.RequirementVerification["Service"] = {
  verify: () => Effect.succeed(continuingApplicability),
};
/** Synthetic managed worker for the protection flow: recorded variants pass, recorded edits fail. */
const protectionFixtureWorker = (
  store: Store.ReviewStore["Service"],
): Worker.ManagedWorker["Service"] => ({
  run: (request) =>
    Effect.gen(function* () {
      const registration = yield* store.getArtifact(
        C.ArtifactId.make(`check-request-${request.checkId}`),
      );
      if (!registration || registration.reviewId === null)
        return yield* Runner.error("FIXTURE_CHECK", "The check registration is missing.");
      const saved = yield* store.getArtifact(request.sourceArtifactId);
      if (!saved) return yield* Runner.error("FIXTURE_CHECK", "The check source is missing.");
      const source = decodeCheckSourceContent(saved.content);
      const failed = request.variantArtifactId === null;
      const tests: Result.TestDetails = {
        executed: 1,
        passed: failed ? 0 : 1,
        failed: failed ? 1 : 0,
        setupErrors: [],
        runtimeErrors: [],
        emptySelection: false,
        tests: [
          {
            file: source.path,
            name: "empty",
            status: failed ? "failed" : "passed",
            durationMs: 1,
            failureMessages: failed ? ["expected []"] : [],
          },
        ],
      };
      const resultArtifactId = C.ArtifactId.make(`check-result-${request.checkId}`);
      const content = decodeFixtureJsonObject({ tests });
      yield* store.putArtifact({
        id: resultArtifactId,
        reviewId: registration.reviewId,
        snapshotId: request.snapshotId,
        kind: "check-result",
        content,
        digest: NodeCrypto.createHash("sha256").update(JSON.stringify(content)).digest("hex"),
      });
      const observation = decodeFixtureCheckObservation({
        id: `observation-${request.checkId}`,
        request,
        outcome: "completed",
        exitCode: failed ? 1 : 0,
        resultArtifactId,
        environmentDigest: "fixture-environment",
        truncated: false,
      });
      yield* store.putObservation(registration.reviewId, observation);
      return observation;
    }),
});
/** Seed two distinct candidates so each receives its own investigation/challenge chain. */
const seedCandidatePair = (
  task: C.RoleTask,
  tools: Runner.ReviewToolPorts,
  store: Store.ReviewStore["Service"],
) =>
  Effect.gen(function* () {
    const source = yield* tools.invoke("snapshot.read", { snapshot: "task", path: "app.ts" }, task);
    const sourceArtifactId = decodeArtifactId(source.artifactId);
    const candidates = [
      decodeTriageCandidate({
        ...candidateProposal,
        id: "parallel-candidate-one",
        claim: "The first candidate is a real defect.",
        line: 1,
        sourceArtifactIds: [sourceArtifactId],
      }),
      decodeTriageCandidate({
        ...candidateProposal,
        id: "parallel-candidate-two",
        claim: "The second candidate is a real defect.",
        line: 2,
        sourceArtifactIds: [sourceArtifactId],
      }),
    ];
    for (const candidate of candidates) yield* store.putCandidate(task.reviewId, candidate);
    return candidates;
  });
const setup = Effect.fnUntraced(function* (
  options: {
    targetRepositoryId?: string;
    filename?: string;
    sourceFilename?: string;
    preparationIO?: ScannerProcess.ScannerProcessIO["Service"];
    onInputSink?: (taskId: C.TaskId, sink: ScannerProcess.InputChildSink) => void;
    dispatch?: (
      task: C.RoleTask,
      tools: Runner.ReviewToolPorts,
      input: ModelInput.ModelInput["Service"],
      signal: AbortSignal,
      store: Store.ReviewStore["Service"],
    ) => Effect.Effect<C.RunnerResult, C.ReviewError, Runner.RequestBudget>;
    onReport?: (artifact: Store.StoredArtifact) => Effect.Effect<void>;
    preparedContext?: {
      readonly key: string;
      readonly binary: string;
      readonly received: (value: C.JsonObject) => Effect.Effect<void>;
    };
    behavior?:
      | "normal"
      | "repair"
      | "repair-once"
      | "uncertain"
      | "foreign"
      | "check"
      | "completed-unknown"
      | "unreviewed"
      | "forged-native";
    /** Fail the first attempt for one role with this fixed validator reason, then repair normally. */
    recordedMistake?: { readonly role: C.ReviewRole; readonly reason: string };
    onFinalValidation?: (task: C.RoleTask) => Effect.Effect<void>;
    onFinalCandidateValidation?: () => Effect.Effect<void>;
    onDirectAdmission?: () => Effect.Effect<void>;
    afterDirectAdmission?: () => Effect.Effect<void>;
    onSnapshotRead?: () => Effect.Effect<void>;
    onProposalFocusValidation?: () => Effect.Effect<void>;
    afterCandidatePersistence?: () => Effect.Effect<void>;
    afterCheckSourcePersistence?: () => Effect.Effect<void>;
    onDiscovery?: (task: C.RoleTask) => Effect.Effect<void, C.ReviewError>;
    worker?: Worker.ManagedWorker["Service"];
    diagnose?: (
      job: C.ReviewJob,
      session: SecretPreparation.SecretPreparation["Service"],
      signal: AbortSignal,
      store: Store.ReviewStore["Service"],
      limits: C.ReviewLimits,
    ) => Effect.Effect<{ readonly partial: boolean }, C.ReviewError>;
    submitDuring?: C.ReviewRole;
    duplicateSubmission?: boolean;
    profile?: (profile: C.ReviewProfile) => C.ReviewProfile;
    security?: SecurityInvestigation.SecurityInvestigation["Service"];
    ledger?: CoverageLedger.CoverageLedger["Service"];
    reuse?: CoverageReuse.CoverageReuse["Service"];
    productionSecurity?: boolean;
    sourceText?: string;
    /**
     * Exercise the real prepared input path without the legacy prepared-context fixture
     * requirement and binary file. The key is registered for the fallback route.
     */
    preparation?: { readonly key: string };
    /** Per-snapshot text files for a repository-shaped review fixture. */
    snapshotFiles?: {
      readonly base: ReadonlyArray<{ readonly path: string; readonly content: string }>;
      readonly head: ReadonlyArray<{ readonly path: string; readonly content: string }>;
    };
    onPrepare?: (
      material: SecretPreparation.SecretMaterial,
      window: SecretPreparation.PreparationWindow,
    ) => Effect.Effect<void>;
    /** Number of provider requests scripted per task, to measure body preparation. */
    providerRequestsPerTask?: number;
    requirements?: ReadonlyArray<C.RequirementRef>;
    candidateType?: C.Candidate["type"];
    candidateRequirementIds?: ReadonlyArray<string>;
    requirementVerification?: Policy.RequirementVerification["Service"];
    investigationVariant?: boolean;
    workerMode?: "protection";
    protectionTestPath?: string;
    protection?:
      | true
      | {
          readonly worker?: ProtectionInvestigator.ProtectionWorker["Service"];
          readonly edits?:
            | ProtectionInvestigator.RecordedTestEdits["Service"]
            | ((
                store: Store.ReviewStore["Service"],
              ) => ProtectionInvestigator.RecordedTestEdits["Service"]);
        };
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
  const baseProfile = decodeReviewProfile({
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
  let profile = options.profile?.(baseProfile) ?? baseProfile;
  if (options.preparedContext || options.preparation)
    profile = decodeReviewProfile({
      ...profile,
      routes: Object.fromEntries(
        Object.entries(profile.routes).map(([role, route]) => [
          role,
          { ...route, fallback: { connectionId: "fallback", model: "fixture-model", options: {} } },
        ]),
      ),
    });
  const input = decodeCreateInput({
    ...rig.job().input,
    mode: "detailed",
    ...(options.preparedContext
      ? {
          requirements: [
            {
              id: "requirement",
              source: "owner",
              revision: "1",
              text: `Keep ${options.preparedContext.key} private`,
              digest: hash(`Keep ${options.preparedContext.key} private`),
            },
          ],
        }
      : options.requirements
        ? { requirements: options.requirements }
        : {}),
  });
  const sourceText = options.sourceText ?? "export const empty = () => null;\n";
  const snapshots = ["base-captured", "head-captured"].map((id) =>
    decodeSourceSnapshot({
      ...rig.snapshot(),
      id,
      baseCommit: "base-commit",
      headCommit: id === "base-captured" ? "base-commit" : "head-commit",
      files: options.snapshotFiles
        ? (id === "base-captured" ? options.snapshotFiles.base : options.snapshotFiles.head).map(
            (file) => ({
              path: file.path,
              digest: hash(file.content),
              mode: 0o100644,
              kind: "file" as const,
            }),
          )
        : [
            ...(options.preparedContext
              ? [
                  {
                    path: "binary.dat",
                    digest: NodeCrypto.createHash("sha256")
                      .update(Buffer.from(options.preparedContext.binary, "base64"))
                      .digest("hex"),
                    mode: 0o100644,
                    kind: "file",
                  },
                ]
              : []),
            {
              path:
                options.sourceFilename ??
                (options.preparedContext ? `${options.preparedContext.key}.ts` : "app.ts"),
              digest: hash(sourceText),
              mode: 0o100644,
              kind: "file",
            },
            ...(options.protectionTestPath
              ? [
                  {
                    path: options.protectionTestPath,
                    digest: hash("test('old', () => expect(true).toBe(true));\n"),
                    mode: 0o100644,
                    kind: "file" as const,
                  },
                ]
              : []),
          ],
    }),
  );
  const capabilityStore = yield* Effect.promise(() =>
    rig.run(
      CapabilityStore.ReviewCapabilityStore.pipe(
        Effect.provide(CapabilityStore.layer),
        Effect.provide(Configuration.layer),
      ),
    ),
  );
  let returnedTask: C.RoleTask | null = null;
  const store: Store.ReviewStore["Service"] = {
    ...rig.store,
    putCandidate: (id, candidate) =>
      rig.store
        .putCandidate(id, candidate)
        .pipe(Effect.tap(() => options.afterCandidatePersistence?.() ?? Effect.void)),
    getArtifact: (id) =>
      (String(id).startsWith("task-focus-")
        ? (options.onProposalFocusValidation?.() ?? Effect.void)
        : Effect.void
      ).pipe(Effect.andThen(rig.store.getArtifact(id))),
    putArtifact: (artifact) =>
      rig.store
        .putArtifact(artifact)
        .pipe(
          Effect.tap(() =>
            artifact.kind === "review-report"
              ? (options.onReport?.(artifact) ?? Effect.void)
              : artifact.kind === "check-source"
                ? (options.afterCheckSourcePersistence?.() ?? Effect.void)
                : Effect.void,
          ),
        ),
    completeDirectTask: (task, attemptId, output) =>
      (options.onDirectAdmission?.() ?? Effect.void).pipe(
        Effect.andThen(rig.store.completeDirectTask(task, attemptId, output)),
        Effect.tap(() => options.afterDirectAdmission?.() ?? Effect.void),
      ),
    listCandidates: (id) =>
      Effect.gen(function* () {
        if (returnedTask && options.onFinalCandidateValidation) {
          returnedTask = null;
          yield* options.onFinalCandidateValidation();
        }
        return yield* rig.store.listCandidates(id);
      }),
    getSnapshot: (id) =>
      Effect.gen(function* () {
        yield* options.onSnapshotRead?.() ?? Effect.void;
        if (returnedTask && options.onFinalValidation) {
          const task = returnedTask;
          returnedTask = null;
          yield* options.onFinalValidation(task);
        }
        return yield* rig.store.getSnapshot(id);
      }),
  };
  const preparationContext = yield* Effect.promise(() =>
    rig.run(
      Layer.buildWithScope(
        PreparationRig.sessionLayer(
          new Map(
            options.preparedContext
              ? [[decodeConnectionId("fallback"), options.preparedContext.key]]
              : options.preparation
                ? [
                    [decodeConnectionId("connection"), options.preparation.key],
                    [decodeConnectionId("fallback"), options.preparation.key],
                  ]
                : [],
          ),
          options.preparationIO,
        ),
        scope,
      ),
    ),
  );
  if (options.preparedContext || options.preparation)
    yield* Effect.gen(function* () {
      const configuration = yield* Configuration.ReviewConfigurationStore;
      for (const id of ["connection", "fallback"])
        yield* configuration.putConnection(
          decodeResponsesConnection({
            id,
            identity: id,
            label: id,
            kind: "openai-responses",
            endpoint: "https://example.invalid/responses",
          }),
        );
      yield* configuration.putExecution(PreparationRig.execution);
      yield* configuration.appendProfile({ profile, executionId: PreparationRig.execution.id }, 0);
    }).pipe(Effect.provide(preparationContext));
  if (!options.preparedContext && !options.preparation)
    yield* Effect.gen(function* () {
      const configuration = yield* Configuration.ReviewConfigurationStore;
      // A restarted fixture reopens the same database and keeps its saved configuration.
      if (yield* configuration.getProfile(profile.id, profile.version)) return;
      for (const route of Object.values(profile.routes).flatMap((route) => [
        route,
        ...(route.fallback ? [route.fallback] : []),
      ])) {
        if (!(yield* configuration.getConnection(route.connectionId)))
          yield* configuration.putConnection(
            route.nativeContract === "native-trusted-host-v1"
              ? {
                  ...NativeRig.binding,
                  id: route.connectionId,
                  identity: decodeNativeIdentifier(route.connectionId),
                  label: "Original trusted fixture route",
                }
              : decodeResponsesConnection({
                  id: route.connectionId,
                  identity: route.connectionId,
                  label: "Original fixture route",
                  kind: "openai-responses",
                  endpoint: "https://fixture.invalid/responses",
                }),
          );
      }
      yield* configuration.putExecution({
        id: "legacy-engine-fixture",
        runtime: null,
        preparation: { registry: "https://registry.npmjs.org/", commands: [] },
        scripts: false,
      });
      const savedProfile = {
        profile: decodeSavedPreparationProfile(profile),
        executionId: decodeConfigurationId("legacy-engine-fixture"),
      };
      // Reopening a persistent fixture reuses its immutable original version.
      const existing = yield* configuration.getProfile(profile.id, profile.version);
      if (existing) expect(existing.value).toEqual(savedProfile);
      else yield* configuration.appendProfile(savedProfile, 0);
    }).pipe(Effect.provide(preparationContext));
  let captures = 0;
  let calls = 0;
  const repairTasks: C.RoleTask[] = [];
  const repairInstructions: Array<{ readonly task: C.RoleTask; readonly text: string }> = [];
  const snapshotFileText = (snapshotId: C.SnapshotId, path: string) => {
    if (!options.snapshotFiles) return sourceText;
    const files = String(snapshotId).startsWith("base-")
      ? options.snapshotFiles.base
      : options.snapshotFiles.head;
    return files.find((file) => file.path === path)?.content;
  };
  const sourceService: Source.SourceAccess["Service"] = {
    read: (snapshotId, path) =>
      Effect.gen(function* () {
        const text = snapshotFileText(snapshotId, path);
        if (text === undefined)
          return yield* Runner.error("SOURCE_UNAVAILABLE", "The fixture file is not registered.");
        const content = { path, text };
        const artifact = {
          id: decodeArtifactId(
            options.snapshotFiles ? `source-${snapshotId}-${hash(path)}` : `source-${snapshotId}`,
          ),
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
        const content = options.preparedContext
          ? { path: "binary.dat", encoding: "base64", data: options.preparedContext.binary }
          : { query, matches: [] };
        const artifact = {
          id: decodeArtifactId(`search-${snapshotId}-${hash(query)}`),
          reviewId: null,
          snapshotId,
          kind: "source",
          content,
          digest: hash(JSON.stringify(content)),
        };
        yield* rig.store.putArtifact(artifact);
        return artifact;
      }),
  };
  const production = options.productionSecurity
    ? yield* Effect.gen(function* () {
        const guidanceFileSystem = Layer.succeed(
          FileSystem.FileSystem,
          FileSystem.makeNoop({
            readFileString: (path) => Effect.sync(() => NodeFS.readFileSync(path, "utf8")),
            stat: (path) =>
              Effect.sync(
                () => ({ size: NodeFS.statSync(path).size }) as unknown as FileSystem.File.Info,
              ),
          }),
        );
        const base = yield* Layer.buildWithScope(
          Layer.mergeAll(
            CoverageLedger.layer,
            CoverageReuse.layer.pipe(Layer.provide(CoverageLedger.layer)),
            Guidance.layer,
          ).pipe(
            Layer.provide(Layer.succeed(Store.ReviewStore, store)),
            Layer.provide(guidanceFileSystem),
            Layer.provide(SqlitePersistenceMemory),
          ),
          scope,
        );
        const ledger = Context.get(base, CoverageLedger.CoverageLedger);
        const reuse = Context.get(base, CoverageReuse.CoverageReuse);
        const guidance = Context.get(base, Guidance.Guidance);
        const inputs = yield* Layer.buildWithScope(
          InvestigationInputSource.layer.pipe(
            Layer.provide(Layer.succeed(CoverageReuse.CoverageReuse, reuse)),
            Layer.provide(Layer.succeed(Store.ReviewStore, store)),
            Layer.provide(Layer.succeed(Source.SourceAccess, sourceService)),
          ),
          scope,
        ).pipe(
          Effect.map((context) => Context.get(context, SecurityInvestigation.InvestigationInputs)),
        );
        const security = yield* Layer.buildWithScope(
          SecurityInvestigation.layer.pipe(
            Layer.provide(Layer.succeed(SecurityInvestigation.InvestigationInputs, inputs)),
            Layer.provide(Layer.succeed(Guidance.Guidance, guidance)),
            Layer.provide(Layer.succeed(Store.ReviewStore, store)),
          ),
          scope,
        ).pipe(
          Effect.map((context) =>
            Context.get(context, SecurityInvestigation.SecurityInvestigation),
          ),
        );
        return { ledger, reuse, security };
      })
    : null;
  const securityService = options.security ?? production?.security;
  const ledgerService = options.ledger ?? production?.ledger;
  const reuseService = options.reuse ?? production?.reuse;
  const requirementVerificationLayer: Layer.Layer<
    Policy.RequirementVerification,
    never,
    Store.ReviewStore
  > = options.requirementVerification
    ? Layer.succeed(Policy.RequirementVerification, options.requirementVerification)
    : Policy.requirementVerificationLayer;
  const protectionEdits =
    options.protection && typeof options.protection === "object"
      ? typeof options.protection.edits === "function"
        ? options.protection.edits(store)
        : (options.protection.edits ?? null)
      : null;
  const reviewStoreLayer = Layer.succeed(Store.ReviewStore, store);
  const specialistProtectionLayer = options.protection
    ? ProtectionInvestigator.layer.pipe(
        Layer.provide(
          RequirementChallenge.layer.pipe(
            Layer.provide(requirementVerificationLayer.pipe(Layer.provide(reviewStoreLayer))),
            Layer.provide(reviewStoreLayer),
          ),
        ),
        Layer.provide(TestIntervention.layer.pipe(Layer.provide(reviewStoreLayer))),
        Layer.provide(reviewStoreLayer),
      )
    : Layer.empty;
  const external = Layer.mergeAll(
    Layer.succeed(Store.ReviewStore, store),
    Layer.succeed(CapabilityStore.ReviewCapabilityStore, capabilityStore),
    Layer.succeed(Engine.CapabilityBindings, { bind: () => Effect.void }),
    Layer.succeed(Engine.Profiles, { resolve: () => Effect.succeed(profile) }),
    Layer.succeed(Snapshots.SnapshotService, {
      capture: (repositoryId) => {
        captures++;
        return Effect.succeed({
          baseSnapshot: {
            ...snapshots[0]!,
            id: decodeFixtureSnapshotId(`base-${repositoryId}`),
            repositoryId,
          },
          snapshot: {
            ...snapshots[1]!,
            id: decodeFixtureSnapshotId(`head-${repositoryId}`),
            repositoryId,
          },
        });
      },
    }),
    Layer.succeed(Policy.RegisteredRequirementSources, { resolve: () => Effect.succeed(null) }),
    Layer.succeed(
      Worker.ManagedWorker,
      options.worker ??
        (options.workerMode === "protection"
          ? protectionFixtureWorker(store)
          : {
              run: () => Effect.fail(Runner.error("WORKER_UNAVAILABLE", "No check was requested.")),
            }),
    ),
    Layer.succeed(Engine.ExecutionSelection, {
      select: (job) =>
        Effect.gen(function* () {
          const secretPreparation =
            options.preparedContext || options.preparation
              ? yield* Context.get(
                  preparationContext,
                  SecretPreparation.SecretPreparationFactory,
                ).open(job, PreparationRig.qualified(PreparationRig.execution))
              : undefined;
          const session = secretPreparation
            ? {
                ...secretPreparation,
                prepare: (
                  material: SecretPreparation.SecretMaterial,
                  window: SecretPreparation.PreparationWindow,
                  signal: AbortSignal,
                  sink: ScannerProcess.InputChildSink,
                ) => {
                  options.onInputSink?.(window.taskId, sink);
                  return options.onPrepare
                    ? options
                        .onPrepare(material, window)
                        .pipe(
                          Effect.andThen(secretPreparation.prepare(material, window, signal, sink)),
                        )
                    : secretPreparation.prepare(material, window, signal, sink);
                },
              }
            : PreparationRig.legacySession;
          const diagnose =
            options.diagnose && secretPreparation
              ? (signal: AbortSignal, limits: C.ReviewLimits) =>
                  options.diagnose!(job, session, signal, store, limits)
              : undefined;
          return {
            secretPreparation: session,
            ...(diagnose ? { diagnose } : {}),
            identity: options.preparation ? PreparationRig.execution.id : "isolated-immutable-v1",
            worker:
              options.worker ??
              (options.workerMode === "protection"
                ? protectionFixtureWorker(store)
                : {
                    run: () =>
                      Effect.fail(Runner.error("WORKER_UNAVAILABLE", "No check was requested.")),
                  }),
          };
        }),
    }),
    Layer.succeed(Source.SourceAccess, sourceService),
    Layer.succeed(Engine.RunnerDispatch, {
      run: (task, tools, signal, input) =>
        Effect.gen(function* () {
          calls++;
          if (options.dispatch) {
            const result = yield* options.dispatch(task, tools, input, signal, store);
            returnedTask = task;
            return result;
          }
          if (task.repairReason !== undefined) {
            repairTasks.push(task);
            repairInstructions.push({
              task,
              text: RoleInstructions.buildRoleInstructions(task),
            });
          }
          if (
            options.recordedMistake &&
            task.role === options.recordedMistake.role &&
            task.repairReason === undefined
          )
            return yield* Runner.error("DISPATCHED_INVALID_OUTPUT", options.recordedMistake.reason);
          const budget = yield* Runner.RequestBudget;
          const rounds =
            ["repair", "repair-once"].includes(options.behavior ?? "") && calls === 1 ? 23 : 1;
          for (let index = 0; index < rounds; index++)
            yield* budget.reserve(task, "responses-request");
          const response = yield* tools.invoke(
            "snapshot.search",
            { snapshot: "task", query: "__review_context__" },
            task,
          );
          if (options.preparedContext) {
            yield* options.preparedContext.received(response);
            return yield* Runner.error("SYNTHETIC_STOP", "Context captured.");
          }
          const context = decodeFixtureJsonObject(response.taskContext);
          const candidates = decodeTriageCandidates(context.candidates);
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
                type: options.candidateType ?? "production_defect",
                requirementIds: options.candidateRequirementIds ?? candidateProposal.requirementIds,
                claim: options.duplicateSubmission
                  ? candidateProposal.claim
                  : "A newly discovered branch violates the obligation.",
                sourceArtifactIds: [decodeArtifactId(source.artifactId)],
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
              const candidate = decodeSubmittedCandidate(
                yield* tools.invoke(
                  "finding.submit",
                  {
                    ...candidateProposal,
                    type: options.candidateType ?? "production_defect",
                    requirementIds:
                      options.candidateRequirementIds ?? candidateProposal.requirementIds,
                    sourceArtifactIds: [decodeArtifactId(source.artifactId)],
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
              if (options.investigationVariant)
                yield* tools.invoke(
                  "check.request",
                  {
                    snapshot: "task",
                    source: {
                      path: "test/app.test.ts",
                      text: "test('empty', () => expect(empty()).toEqual([])); // CURRENT_TEST\n",
                    },
                    variant: {
                      path: "test/app.test.ts",
                      text: "test('empty', () => expect(empty()).toEqual([])); // OLD_TEST\n",
                    },
                    assertionRequirementIds: [],
                    profile: "vitest",
                  },
                  task,
                );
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
                requirementIds: [...(options.candidateRequirementIds ?? [])],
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
                  options.behavior === "foreign" ? [decodeFixtureObservationId("invented")] : [],
              };
              break;
          }
          if (options.behavior === "repair" || (options.behavior === "repair-once" && calls === 1))
            return yield* Runner.error(
              "DISPATCHED_INVALID_OUTPUT",
              "The final JSON was malformed.",
            );
          returnedTask = task;
          return {
            status: "completed" as const,
            artifact,
            ...(options.behavior === "forged-native"
              ? {
                  native: yield* Store.initialNativeFacts(
                    NativeRig.binding,
                    task.id,
                    `model-attempt-${task.id}`,
                  ),
                }
              : {}),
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
    ...(securityService
      ? [Layer.succeed(SecurityInvestigation.SecurityInvestigation, securityService)]
      : []),
    ...(ledgerService ? [Layer.succeed(CoverageLedger.CoverageLedger, ledgerService)] : []),
    ...(reuseService ? [Layer.succeed(CoverageReuse.CoverageReuse, reuseService)] : []),
    specialistProtectionLayer,
    ...(typeof options.protection === "object" && options.protection.worker
      ? [Layer.succeed(ProtectionInvestigator.ProtectionWorker, options.protection.worker)]
      : []),
    ...(protectionEdits
      ? [Layer.succeed(ProtectionInvestigator.RecordedTestEdits, protectionEdits)]
      : []),
  );
  const context = yield* Layer.buildWithScope(
    Engine.layer.pipe(
      Layer.provideMerge(
        Layer.succeed(Targets.TargetRegistry, {
          get: () =>
            options.targetRepositoryId
              ? Effect.succeed({
                  repositoryId: options.targetRepositoryId,
                  port: 3000,
                  seedDigest: `sha256:${"a".repeat(64)}`,
                  profile: {
                    id: "http",
                    startCommandId: "start",
                    resetCommandId: "reset",
                    readinessPath: "/ready",
                    accountRefs: [],
                    rules: [],
                  },
                })
              : Effect.fail(Targets.targetError()),
          command: () => Effect.die("create must not resolve commands"),
          account: () => Effect.die("create must not resolve accounts"),
        }),
      ),
      Layer.provideMerge(Reports.layer),
      Layer.provideMerge(Layer.succeedContext(preparationContext)),
      Layer.provideMerge(Policy.layer),
      Layer.provideMerge(requirementVerificationLayer),
      Layer.provideMerge(external),
    ),
    scope,
  );
  const service = Context.get(context, Engine.AutomatedReviewService);
  return {
    rig,
    fork: <A, E>(operation: Effect.Effect<A, E>) => Effect.forkIn(operation, scope),
    service,
    preparationStore: Context.get(preparationContext, PreparationStore.SecretPreparationStore),
    input,
    profile,
    snapshots,
    ledger: ledgerService ?? null,
    reuse: reuseService ?? null,
    captures: () => captures,
    calls: () => calls,
    repairTasks: () => repairTasks,
    repairInstructions: () => repairInstructions,
    run: <A, E, R>(operation: Effect.Effect<A, E, R>) => operation.pipe(Effect.provide(context)),
    dispose: () => Scope.close(scope, Exit.void),
  };
});

// The engine, resolver, accounting, progress store and artifact validators are real.
// Only host/process/credential/worker ports are synthetic; no listener or child is started.
const decodeT3Connection = Schema.decodeUnknownSync(
  Configuration.T3ProviderConnectionConfiguration,
);
type T3Behavior = "complete" | "stall" | "stall-with-output" | "stall-unconfirmed" | "fail-other";
const nativeSetup = Effect.fnUntraced(function* (
  options: {
    manual?: boolean;
    preparationIO?: ScannerProcess.ScannerProcessIO["Service"];
    onInputSink?: (taskId: C.TaskId, sink: ScannerProcess.InputChildSink) => void;
    onJobRead?: () => Effect.Effect<void>;
    onCancellationWrite?: () => Effect.Effect<void>;
    beforeReport?: () => Effect.Effect<void>;
    failCapabilityInsert?: boolean;
    afterCapabilityBind?: (task: C.RoleTask) => Effect.Effect<void>;
    io?: NativeRig.RigOptions;
    initialization?: Record<string, unknown>;
    fallback?: boolean;
    unavailablePrimary?: boolean;
    uncertainPreflight?: boolean;
    /** Replace the claude-native connection with a t3-provider one driven by this script. */
    t3?: (task: C.RoleTask, call: number) => T3Behavior;
    modelRequests?: number;
    settlementBindingFailure?: boolean;
    transform?: (result: C.RunnerResult) => C.RunnerResult;
    ignoreOwnership?: boolean;
    nativeLaneStop?: Effect.Effect<void>;
    onPreparationSummary?: () => Effect.Effect<void>;
    beforeResult?: () => Effect.Effect<void>;
    onFinalValidation?: () => Effect.Effect<void>;
    onFinalCandidateValidation?: () => Effect.Effect<void>;
    onCompletionPersistence?: () => Effect.Effect<void>;
    onCompletionCommit?: () => Effect.Effect<void, C.ReviewError>;
    worker?: Worker.ManagedWorker["Service"];
    onSession?: (
      session: NativeRig.Rig,
      task: C.RoleTask,
      tools: Runner.ReviewToolPorts,
      signal: AbortSignal,
    ) => Effect.Effect<void, C.ReviewError>;
  } = {},
) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const database = yield* Layer.buildWithScope(SqlitePersistenceMemory, scope);
  const sql = Context.get(database, SqlClient.SqlClient);
  // Gate the real transaction after all completion writes, before SQLite commits/releases its permit.
  const completionSql = new Proxy(sql, {
    apply: (target, receiver, args) => {
      const strings = args[0] as TemplateStringsArray;
      if (
        options.failCapabilityInsert &&
        strings[0]?.startsWith("INSERT INTO review_attempt_capabilities")
      )
        return Effect.fail(
          Runner.error("SYNTHETIC_PERSISTENCE", "Synthetic capability insert refused."),
        );
      return Reflect.apply(target, receiver, args);
    },
    get: (target, property, receiver) =>
      property === "withTransaction"
        ? <A, E, R>(work: Effect.Effect<A, E, R>) =>
            sql.withTransaction(
              work.pipe(
                Effect.tap((value) =>
                  value === "completed"
                    ? (options.onCompletionCommit?.() ?? Effect.void)
                    : Effect.void,
                ),
              ),
            )
        : Reflect.get(target, property, receiver),
  });
  const data = yield* Layer.buildWithScope(
    Layer.mergeAll(Store.layer, Configuration.layer).pipe(
      Layer.provideMerge(Layer.succeed(SqlClient.SqlClient, completionSql)),
    ),
    scope,
  );
  const actualStore = Context.get(data, Store.ReviewStore);
  const originalConfiguration = Context.get(data, Configuration.ReviewConfigurationStore);
  let failBindingRead = false;
  let failedBindingRead = false;
  const configuration: Configuration.ReviewConfigurationStore["Service"] = {
    ...originalConfiguration,
    getConnection: (id) =>
      Effect.suspend(() => {
        if (failBindingRead) {
          failBindingRead = false;
          failedBindingRead = true;
          return Effect.fail(
            Runner.error(
              "CONFIGURATION_UNAVAILABLE",
              "The original producing binding could not be read.",
            ),
          );
        }
        return originalConfiguration.getConnection(id);
      }),
  };
  const finishes = new Map<C.ReviewId, Deferred.Deferred<void>>();
  const finished = (id: C.ReviewId) => {
    const existing = finishes.get(id);
    if (existing) return existing;
    const created = Deferred.makeUnsafe<void>();
    finishes.set(id, created);
    return created;
  };
  let resultDelivered = false;
  let validationGated = false;
  const store: Store.ReviewStore["Service"] = {
    ...actualStore,
    listCandidates: (id) =>
      Effect.gen(function* () {
        if (resultDelivered && !validationGated && options.onFinalCandidateValidation) {
          validationGated = true;
          yield* options.onFinalCandidateValidation();
        }
        return yield* actualStore.listCandidates(id);
      }),
    get: (id) => (options.onJobRead?.() ?? Effect.void).pipe(Effect.andThen(actualStore.get(id))),
    updateJob: (id, changes) =>
      (changes.cancellationReason !== undefined
        ? (options.onCancellationWrite?.() ?? Effect.void)
        : Effect.void
      ).pipe(Effect.andThen(actualStore.updateJob(id, changes))),
    putArtifact: (artifact) =>
      (artifact.kind === "review-report"
        ? (options.beforeReport?.() ?? Effect.void)
        : Effect.void
      ).pipe(Effect.andThen(actualStore.putArtifact(artifact))),
    getSnapshot: (id) =>
      Effect.suspend(() => {
        if (resultDelivered && !validationGated && options.onFinalValidation) {
          validationGated = true;
          return options.onFinalValidation().pipe(Effect.andThen(actualStore.getSnapshot(id)));
        }
        return actualStore.getSnapshot(id);
      }),
    completeNativeTask: (task, attemptId, output) =>
      (options.onCompletionPersistence?.() ?? Effect.void).pipe(
        Effect.andThen(actualStore.completeNativeTask(task, attemptId, output)),
      ),
    appendNext: (id, event) =>
      actualStore
        .appendNext(id, event)
        .pipe(
          Effect.tap(() =>
            event.type === "review.finished"
              ? Deferred.succeed(finished(id), undefined)
              : Effect.void,
          ),
        ),
  };
  const capabilityStore = yield* CapabilityStore.ReviewCapabilityStore.pipe(
    Effect.provide(CapabilityStore.layer),
    Effect.provideService(Configuration.ReviewConfigurationStore, configuration),
    Effect.provideService(Store.ReviewStore, store),
    Effect.provideService(SqlClient.SqlClient, completionSql),
  );
  const fallbackBinding = {
    ...NativeRig.binding,
    id: decodeConnectionId("native-fallback"),
    identity: decodeNativeIdentifier("native-fallback"),
  };
  const { fallback: _fallback, ...fallbackRoute } = NativeRig.task.route;
  const route = {
    ...NativeRig.task.route,
    fallback: options.fallback ? { ...fallbackRoute, connectionId: fallbackBinding.id } : null,
  };
  const profile = decodeReviewProfile({
    id: "native-profile",
    version: 1,
    routes: { discovery: route, investigation: route, challenge: route, reporting: route },
    limits: {
      ...NativeRig.task.remaining,
      jobMs: 900000,
      taskMs: 300000,
      modelRequests: options.modelRequests ?? 24,
    },
  });
  yield* configuration.putConnection(
    options.t3
      ? decodeT3Connection({
          id: NativeRig.binding.id,
          identity: NativeRig.binding.identity,
          label: "Synthetic t3 provider",
          kind: "t3-provider",
          nativeContract: "native-trusted-host-v1",
          providerInstanceId: "opencode-work",
          bindingIdentity: "a".repeat(64),
          reviewProfileId: "profile-v1",
          bridgeVersion: "t3-review-bridge-v1",
        })
      : { ...NativeRig.binding, label: "Synthetic trusted host" },
  );
  if (options.fallback)
    yield* configuration.putConnection({ ...fallbackBinding, label: "Synthetic fallback" });
  const nativeExecution = options.preparationIO
    ? { ...PreparationRig.execution, id: decodeConfigurationId("native-execution") }
    : {
        id: decodeConfigurationId("native-execution"),
        runtime: null,
        preparation: { registry: "https://registry.npmjs.org/", commands: [] },
        scripts: false as const,
      };
  yield* configuration.putExecution(nativeExecution);
  const preparationFactory = options.preparationIO
    ? yield* SecretPreparation.SecretPreparationFactory.pipe(
        Effect.provide(PreparationRig.sessionLayer(new Map(), options.preparationIO)),
        Effect.provideService(Store.ReviewStore, store),
        Effect.provideService(Configuration.ReviewConfigurationStore, configuration),
        Effect.provideService(SqlClient.SqlClient, completionSql),
      )
    : null;
  yield* configuration.appendProfile(
    { profile, executionId: decodeConfigurationId("native-execution") },
    0,
  );
  const sessions: Array<{ task: C.RoleTask; rig: NativeRig.Rig }> = [];
  const sessionStarts = new Map<C.ReviewId, Deferred.Deferred<NativeRig.Rig>>();
  const sessionStarted = (id: C.ReviewId) => {
    const existing = sessionStarts.get(id);
    if (existing) return existing;
    const created = Deferred.makeUnsafe<NativeRig.Rig>();
    sessionStarts.set(id, created);
    return created;
  };
  const entered = yield* Deferred.make<void>();
  const worker: Worker.ManagedWorker["Service"] = options.worker ?? {
    run: () =>
      Effect.fail(
        Runner.error("WORKER_UNAVAILABLE", "No synthetic worker execution was requested."),
      ),
  };
  const external = Layer.mergeAll(
    Layer.succeed(Store.ReviewStore, store),
    Layer.succeed(CapabilityStore.ReviewCapabilityStore, capabilityStore),
    Layer.succeed(SqlClient.SqlClient, completionSql),
    Layer.succeed(Configuration.ReviewConfigurationStore, configuration),
    Layer.mock(Settings.ReviewSettingsService)({
      resolveNativeBinding: () =>
        Effect.succeed({ ...NativeRig.binding, label: "Synthetic trusted host" }),
    }),
    Layer.succeed(Settings.CredentialAccess, {
      get: () =>
        Effect.fail(
          Runner.error("CREDENTIAL_UNAVAILABLE", "This native fixture has no direct credentials."),
        ),
    }),
    Layer.succeed(Responses.ResponsesHttp, { post: () => Effect.die("Unexpected direct request") }),
    Layer.succeed(Messages.MessagesHttp, { post: () => Effect.die("Unexpected direct request") }),
    Layer.succeed(Chat.ChatHttp, { post: () => Effect.die("Unexpected direct request") }),
    Layer.succeed(Native.NativePolicy, {
      inspect: () =>
        Effect.succeed({
          status: "unknown" as const,
          reason: "Strict native remains unavailable.",
        }),
    }),
    Layer.succeed(Native.NativeProcess, {
      run: () => Effect.die("Unexpected strict process"),
      runTrusted: (binding, task, tools, signal, control) =>
        Effect.gen(function* () {
          const attempts = (yield* store.listAttempts(task.reviewId)).filter(
            (attempt) => attempt.taskId === task.id,
          );
          expect(attempts).toHaveLength(1);
          const capabilityBinding = yield* capabilityStore.getAttemptBinding(attempts[0]!.id);
          expect(capabilityBinding).toMatchObject({
            taskId: task.id,
            reviewId: task.reviewId,
            key: {
              connectionId: task.route.connectionId,
              model: task.route.model,
              role: task.role,
            },
            inspection: { status: "unverified", checkedAt: null, recordIds: [] },
          });
          expect(
            (yield* store.events(task.reviewId)).filter(
              (event) =>
                event.type === "model.request-reserved" && event.payload.taskId === task.id,
            ),
          ).toEqual([]);
          const rig = yield* NativeRig.makeRig(options.io);
          sessions.push({ task, rig });
          yield* Deferred.succeed(sessionStarted(task.reviewId), rig);
          yield* Deferred.succeed(entered, undefined);
          const run = Native.makeTrustedRun(
            options.uncertainPreflight
              ? {
                  ...rig.io,
                  measureExecutable: () =>
                    Effect.fail(
                      Runner.error(
                        "NATIVE_UNAVAILABLE",
                        "The synthetic preflight outcome is uncertain.",
                        "uncertain",
                      ),
                    ),
                }
              : rig.io,
            options.unavailablePrimary &&
              task.role === "discovery" &&
              binding.id === NativeRig.binding.id
              ? []
              : [NativeRig.descriptor],
          )(binding, task, tools, signal, {
            ...control,
            record: (fact) => control.record(fact).pipe(Effect.andThen(rig.control.record(fact))),
            owned: {
              retainUntil: (taskId, stopped) =>
                options.ignoreOwnership
                  ? Effect.void
                  : control.owned.retainUntil(
                      taskId,
                      stopped.pipe(
                        Effect.andThen(Deferred.succeed(rig.stopped, undefined)),
                        Effect.andThen(options.nativeLaneStop ?? Effect.void),
                      ),
                    ),
            },
          });
          if (!options.manual)
            yield* Effect.forkChild(
              Effect.gen(function* () {
                yield* Deferred.await(rig.spawned);
                yield* rig.request(NativeRig.initializeBody);
                yield* rig.emit(NativeRig.initEvent(options.initialization));
                yield* Deferred.await(rig.initRecorded);
                if (
                  rig.recorded.findLast((fact) => fact.phase === "initialized")?.initialization !==
                  "accepted"
                )
                  return;
                yield* rig.sync;
                if (options.onSession) yield* options.onSession(rig, task, tools, signal);
                else
                  yield* rig.emit(
                    NativeRig.resultEvent({
                      result: JSON.stringify(
                        task.role === "discovery"
                          ? {
                              role: "discovery",
                              candidates: [],
                              reviewedPaths: ["app.ts"],
                              unreviewedPaths: [],
                            }
                          : {
                              role: "reporting",
                              narrative: "No registered candidates.",
                              findingIds: [],
                              observationIds: [],
                            },
                      ),
                    }),
                  );
              }).pipe(Effect.tapCause(() => rig.endStdout)),
            );
          return yield* run;
        }),
    }),
    Layer.succeed(Resolver.ExecutionFactory, { build: () => Effect.succeed(worker) }),
    Layer.succeed(Engine.ExecutionSelection, {
      select: (job) =>
        Effect.gen(function* () {
          return {
            identity: "synthetic-execution",
            worker,
            secretPreparation: preparationFactory
              ? yield* preparationFactory
                  .open(
                    job,
                    PreparationRig.qualified(
                      nativeExecution as Configuration.ReviewExecutionConfigurationV2,
                    ),
                  )
                  .pipe(
                    Effect.map((session) => ({
                      ...session,
                      summary: () =>
                        session
                          .summary()
                          .pipe(Effect.tap(() => options.onPreparationSummary?.() ?? Effect.void)),
                      prepare: (
                        material: SecretPreparation.SecretMaterial,
                        window: SecretPreparation.PreparationWindow,
                        signal: AbortSignal,
                        sink: ScannerProcess.InputChildSink,
                      ) => {
                        options.onInputSink?.(window.taskId, sink);
                        return session.prepare(material, window, signal, sink);
                      },
                    })),
                  )
              : PreparationRig.legacySession,
          };
        }),
    }),
    Layer.succeed(Policy.RegisteredRequirementSources, { resolve: () => Effect.succeed(null) }),
    Layer.succeed(Worker.ManagedWorker, worker),
    Layer.succeed(Source.SourceAccess, {
      read: (snapshotId, path) =>
        Effect.gen(function* () {
          const content = { path, text: "export const empty = () => null;" };
          const artifact: Store.StoredArtifact = {
            id: decodeArtifactId(`native-source-${snapshotId}`),
            reviewId: null,
            snapshotId,
            kind: "source",
            content,
            digest: hash(JSON.stringify(content)),
          };
          yield* store.putArtifact(artifact);
          return artifact;
        }),
      search: (snapshotId, query) =>
        Effect.gen(function* () {
          const content = { query, matches: [] };
          const artifact = {
            id: decodeArtifactId(`native-search-${snapshotId}-${hash(query)}`),
            reviewId: null,
            snapshotId,
            kind: "source",
            content,
            digest: hash(JSON.stringify(content)),
          };
          yield* store.putArtifact(artifact);
          return artifact;
        }),
    }),
    Layer.succeed(Snapshots.SnapshotService, {
      capture: (repositoryId) =>
        Effect.succeed({
          baseSnapshot: decodeSourceSnapshot({
            id: `base-${repositoryId}`,
            repositoryId,
            baseCommit: "base",
            headCommit: "base",
            files: [],
            requirementsDigest: "requirements",
            configDigest: "config",
            root: "/fixture/base",
          }),
          snapshot: decodeSourceSnapshot({
            id: `head-${repositoryId}`,
            repositoryId,
            baseCommit: "base",
            headCommit: "head",
            files: [
              {
                path: "app.ts",
                digest: hash("export const empty = () => null;"),
                mode: 33188,
                kind: "file",
              },
            ],
            requirementsDigest: "requirements",
            configDigest: "config",
            root: "/fixture/head",
          }),
        }),
    }),
  );
  const resolver = Resolver.layer.pipe(
    Layer.provide(PreparationRig.legacyFactoryLayer),
    Layer.provide(PreparationConfiguration.layer),
    Layer.provideMerge(CapabilityStore.layer),
    Layer.provideMerge(external),
    Layer.provideMerge(Containers.capacityLayer),
  );
  const t3Calls = new Map<string, number>();
  /** Scripted stand-in for the provider runner. It records the same store facts the real one does. */
  const t3Run = (
    script: (task: C.RoleTask, call: number) => T3Behavior,
    task: C.RoleTask,
    tools: Runner.ReviewToolPorts,
    signal: AbortSignal,
    input: ModelInput.ModelInput["Service"],
    owned: Runner.OwnedResourceSink | undefined,
  ) =>
    Effect.gen(function* () {
      const budget = yield* Runner.RequestBudget;
      const key = `${task.reviewId}:${task.role}`;
      const call = (t3Calls.get(key) ?? 0) + 1;
      t3Calls.set(key, call);
      const behavior = script(task, call);
      const attempt = (yield* store.listAttempts(task.reviewId)).find((a) => a.taskId === task.id)!;
      const record = (fact: Store.T3ProviderProgress) =>
        store.recordT3ProviderProgress(task.id, attempt.id, fact);
      const stopped = yield* Deferred.make<void>();
      yield* owned!.retainUntil(task.id, Deferred.await(stopped));
      yield* record({
        phase: "prepared",
        driver: C.ProviderDriverKind.make("opencode"),
        bindingIdentity: "a".repeat(64),
        reviewProfileId: "profile-v1",
        bridgeVersion: "t3-review-bridge-v1",
        inventoryDigest: "b".repeat(64),
      });
      yield* budget.reserve(task, "native-dispatch");
      const reservation = (yield* store.events(task.reviewId)).find(
        (event) => event.type === "model.request-reserved" && event.payload.taskId === task.id,
      )!;
      yield* record({ phase: "dispatch-reserved", reservationSequence: reservation.sequence });
      yield* record({
        phase: "initialized",
        policy: "accepted",
        observedRuntimeVersion: "2.0.1",
        actualModel: task.route.model,
        profileId: "profile-v1",
        inventoryDigest: "b".repeat(64),
        qualification: {
          runtimeVersion: "2.0.1",
          model: task.route.model,
          role: task.role,
          profileId: "profile-v1",
          evidenceId: "qualified-v2-model",
        },
      } as Store.T3ProviderProgress);
      const close = (confirmed: boolean) =>
        record({
          phase: "closed",
          ownedSession: confirmed ? "stopped" : "unknown",
          pendingOwnedWork: confirmed ? "none" : "unknown",
          remoteStop: "unknown",
          descendants: "unknown",
          toolAdmission: "closed",
          toolsDrained: confirmed ? "drained" : "unknown",
        }).pipe(Effect.andThen(confirmed ? Deferred.succeed(stopped, undefined) : Effect.void));
      if (behavior === "fail-other") {
        yield* record({
          phase: "terminal",
          reason: "failed",
          inputTokens: null,
          outputTokens: null,
        });
        yield* close(true);
        return yield* Runner.error("DISPATCHED_NATIVE_TRANSPORT", "The provider call failed.");
      }
      if (behavior !== "complete") {
        // Fire the task deadline, then settle like the real runner does after the abort.
        yield* TestClock.adjust("301 seconds");
        yield* Effect.callback<void>((resume) => {
          if (signal.aborted) resume(Effect.void);
          else signal.addEventListener("abort", () => resume(Effect.void), { once: true });
        });
        yield* record({
          phase: "terminal",
          reason: "unknown",
          inputTokens: null,
          outputTokens: behavior === "stall-with-output" ? 12 : null,
        });
        yield* close(behavior !== "stall-unconfirmed");
        return yield* Runner.error("PROVIDER_REVIEW_CANCELLED", "The provider call was aborted.");
      }
      yield* record({ phase: "terminal", reason: "completed", inputTokens: 7, outputTokens: 3 });
      yield* close(true);
      let artifact: C.RoleArtifact;
      if (task.role === "discovery") {
        const source = yield* tools.invoke(
          "snapshot.read",
          { snapshot: "task", path: "app.ts" },
          task,
        );
        const candidate = decodeTriageCandidate({
          ...candidateProposal,
          id: "stall-candidate",
          sourceArtifactIds: [decodeArtifactId(source.artifactId)],
        });
        yield* store.putCandidate(task.reviewId, candidate);
        artifact = {
          role: "discovery",
          candidates: [candidate],
          reviewedPaths: ["app.ts"],
          unreviewedPaths: [],
        };
      } else {
        const candidates = decodeTriageCandidates((yield* input.context(task)).candidates);
        const candidate = candidates[0];
        artifact =
          task.role === "investigation"
            ? {
                role: "investigation",
                findingId: candidate!.id,
                requirementIds: [],
                sourceArtifactIds: candidate!.sourceArtifactIds,
                checkRequests: [],
                assumptions: [],
                conflicts: [],
              }
            : task.role === "challenge"
              ? { role: "challenge", findingId: candidate!.id, objections: [] }
              : {
                  role: "reporting",
                  narrative: "Recorded.",
                  findingIds: candidates.map((item) => item.id),
                  observationIds: [],
                };
      }
      const saved = (yield* store.listAttempts(task.reviewId)).find((a) => a.id === attempt.id)!;
      return {
        status: "completed" as const,
        artifact,
        actualConnectionId: task.route.connectionId,
        actualModel: task.route.model,
        usage: {
          controllableDispatches: 1,
          nativeInternalRequests: "unknown" as const,
          nativeCost: "unknown" as const,
          inputTokens: 7,
          outputTokens: 3,
        },
        remoteStop: "unknown" as const,
        providerReview: saved.providerReview!,
      } satisfies C.RunnerResult;
    });
  const dispatchLayer = Layer.effect(
    Engine.RunnerDispatch,
    Effect.gen(function* () {
      const resolved = yield* Resolver.ReviewRunnerResolver;
      return Engine.RunnerDispatch.of({
        run: (task, tools, signal, input, owned) =>
          (options.t3
            ? (t3Run(options.t3, task, tools, signal, input, owned) as Effect.Effect<
                C.RunnerResult,
                C.ReviewError,
                Runner.RequestBudget
              >)
            : resolved.run(task, tools, signal, input, owned)
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                resultDelivered = true;
                if (options.settlementBindingFailure && !failedBindingRead) failBindingRead = true;
              }).pipe(Effect.andThen(options.beforeResult?.() ?? Effect.void)),
            ),
            Effect.map((result) => options.transform?.(result) ?? result),
          ),
      });
    }),
  );
  const ports = Layer.mergeAll(Resolver.profilesLayer, dispatchLayer).pipe(Layer.provide(resolver));
  const bindingLayer = Layer.effect(
    Engine.CapabilityBindings,
    Effect.map(Capabilities.ReviewCapabilityService, (service) =>
      Engine.CapabilityBindings.of({
        bind: (task, attemptId) =>
          service
            .bindTask(task, attemptId)
            .pipe(Effect.andThen(options.afterCapabilityBind?.(task) ?? Effect.void)),
      }),
    ),
  ).pipe(
    Layer.provide(
      Capabilities.layer.pipe(
        Layer.provide(
          Layer.mock(Authority.ReviewAuthority)({
            owner: () => Effect.die("Internal binding does not need owner authority"),
          }),
        ),
      ),
    ),
  );
  const engineLayer = Engine.layer.pipe(
    Layer.provideMerge(bindingLayer),
    Layer.provideMerge(Reports.layer),
    Layer.provideMerge(PreparationStore.layer),
    Layer.provideMerge(Policy.layer),
    Layer.provideMerge(Policy.requirementVerificationLayer),
    Layer.provideMerge(ports),
    Layer.provideMerge(CapabilityStore.layer),
    Layer.provideMerge(external),
  );
  const engineScope = yield* Scope.fork(scope);
  const context = yield* Layer.buildWithScope(engineLayer, engineScope);
  const service = Context.get(context, Engine.AutomatedReviewService);
  const input = decodeCreateInput({
    repositoryId: "repo",
    mode: "detailed",
    input: { kind: "committed", baseRef: "base", headRef: "head" },
    profileId: profile.id,
    profileVersion: 1,
    requirements: [],
    exclusions: [],
    limits: null,
    targetProfileId: null,
    nativeContractIntent: "native-trusted-host-v1",
  });
  return {
    service,
    fork: <A, E>(operation: Effect.Effect<A, E>) => Effect.forkIn(operation, scope),
    store,
    capabilityStore,
    configuration,
    input,
    sessions,
    entered,
    restart: () =>
      Effect.gen(function* () {
        yield* Scope.close(engineScope, Exit.void);
        yield* store.recoverInterrupted();
        const recovered = yield* Layer.buildWithScope(Layer.fresh(engineLayer), scope);
        return Context.get(recovered, Engine.AutomatedReviewService);
      }),
    sessionStarted: (id: C.ReviewId) => Deferred.await(sessionStarted(id)),
    finished: (id: C.ReviewId) => Deferred.await(finished(id)),
    dispose: () => Scope.close(scope, Exit.void),
  };
});

describe("automated review engine", () => {
  it.effect("chosen_target_profile_is_retained_without_starting_a_target", () =>
    Effect.gen(function* () {
      const test = yield* setup({ targetRepositoryId: "repo" });
      const job = yield* test.service.create(
        { ...test.input, targetProfileId: "http" },
        principal,
        "chosen-target",
      );
      expect(job.input.targetProfileId).toBe("http");
      expect((yield* test.rig.store.get(job.id))?.input.targetProfileId).toBe("http");
      yield* test.dispose();
    }).pipe(Effect.scoped),
  );
  it.effect("other_repository_target_profile_is_rejected_on_create", () =>
    Effect.gen(function* () {
      const test = yield* setup({ targetRepositoryId: "other" });
      const failure = yield* Effect.flip(
        test.service.create(
          { ...test.input, targetProfileId: "http" },
          principal,
          "foreign-target",
        ),
      );
      expect(failure.code).toBe("TARGET_DENIED");
      expect(test.captures()).toBe(0);
      yield* test.dispose();
    }).pipe(Effect.scoped),
  );
  it.effect("unknown_target_profile_is_rejected_on_create", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      for (const targetProfileId of ["missing", "bad id", "", "x".repeat(129)]) {
        const failure = yield* Effect.flip(
          test.service.create(
            { ...test.input, targetProfileId },
            principal,
            `target-${targetProfileId}`,
          ),
        );
        expect(failure.code).toBe("TARGET_DENIED");
      }
      expect(test.captures()).toBe(0);
      yield* test.dispose();
    }).pipe(Effect.scoped),
  );
  it.effect("review_without_profile_is_unchanged", () =>
    Effect.gen(function* () {
      const test = yield* setup();
      const job = yield* test.service.create(test.input, principal, "no-target");
      expect(job.input.targetProfileId).toBeNull();
      expect(test.captures()).toBe(1);
      yield* test.dispose();
    }).pipe(Effect.scoped),
  );
  it.effect("foreign_cancelled_and_late_input_registration_is_denied", () =>
    Effect.gen(function* () {
      let captured: { taskId: C.TaskId; sink: ScannerProcess.InputChildSink } | undefined;
      const received = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const test = yield* setup({
        preparedContext: {
          key: "input-registration-canary",
          binary: "YmluYXJ5",
          received: () => Effect.void,
        },
        onInputSink: (taskId, sink) => {
          captured = { taskId, sink };
        },
        dispatch: (task, _tools, input) =>
          Effect.gen(function* () {
            yield* input.context(task);
            yield* Deferred.succeed(received, undefined);
            yield* Deferred.await(release);
            return yield* Runner.error("SYNTHETIC_STOP", "Synthetic input registration milestone.");
          }),
      });
      const job = yield* test.service.create(test.input, principal, "input-registration");
      yield* Deferred.await(received);
      const registration = captured!;
      expect(
        (yield* Effect.flip(registration.sink.retainUntil(C.TaskId.make("foreign"), Effect.void)))
          .code,
      ).toBe("TASK_DENIED");
      yield* test.service.cancel(job.id, principal, "synthetic stop");
      expect(
        (yield* Effect.flip(registration.sink.retainUntil(registration.taskId, Effect.void))).code,
      ).toBe("TASK_DENIED");
      yield* Deferred.succeed(release, undefined);
      yield* test.service.drain();
      expect(
        (yield* Effect.flip(registration.sink.retainUntil(registration.taskId, Effect.void))).code,
      ).toBe("TASK_DENIED");
      yield* test.dispose();
    }),
  );
  it.effect("pipeline_defect_ends_review_with_recorded_limit", () =>
    Effect.gen(function* () {
      // Live run (9 November): an unexpected defect left a review `running` while drain resolved.
      const test = yield* setup({
        dispatch: () => Effect.die(new Error("synthetic runner defect")),
      });
      const job = yield* test.service.create(test.input, principal, "pipeline-defect");
      yield* test.service.drain();
      const saved = yield* test.service.inspect(job.id, principal);
      expect(saved.state).not.toBe("running");
      expect(["partial", "interrupted"]).toContain(saved.state);
      const events = yield* Effect.promise(() => test.rig.events(job.id));
      expect(
        events.some(
          (event) => event.type === "review.limited" && event.payload.code === "INTERNAL_DEFECT",
        ),
      ).toBe(true);
      yield* test.dispose();
    }),
  );
  it.effect("direct_input_close_unknown_stop_halts_later_effects", () =>
    Effect.gen(function* () {
      let captured: { taskId: C.TaskId; sink: ScannerProcess.InputChildSink } | undefined;
      let calls = 0;
      const report = yield* Deferred.make<void>();
      const test = yield* setup({
        preparedContext: {
          key: "unknown-input-canary",
          binary: "YmluYXJ5",
          received: () => Effect.void,
        },
        onInputSink: (taskId, sink) => {
          captured = { taskId, sink };
        },
        onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
        dispatch: (task, _tools, input, signal) =>
          Effect.gen(function* () {
            calls++;
            yield* input.context(task);
            yield* captured!.sink.retainUntil(
              task.id,
              Effect.die("Synthetic unknown scanner stop"),
            );
            yield* Effect.callback<void>((resume) => {
              const abort = () => resume(Effect.void);
              signal.addEventListener("abort", abort, { once: true });
              if (signal.aborted) abort();
              return Effect.sync(() => signal.removeEventListener("abort", abort));
            });
            return yield* Runner.error(
              "SECRET_PREPARATION_BLOCKED",
              "Input closure is unavailable.",
            );
          }),
      });
      const job = yield* test.service.create(test.input, principal, "unknown-input-stop");
      yield* Deferred.await(report);
      expect(calls).toBe(1);
      const events = yield* Effect.promise(() => test.rig.events(job.id));
      expect(events.some((event) => event.type === "native.progress")).toBe(false);
      expect(events.some((event) => event.type === "task.completed")).toBe(false);
      expect(
        (yield* Effect.flip(captured!.sink.retainUntil(captured!.taskId, Effect.void))).code,
      ).toBe("TASK_DENIED");
      yield* test.dispose();
    }),
  );
  it.effect.each([true, false])(
    "input_native_aggregate_waits_for_both_close_orders scanner first %s",
    (scannerFirst) =>
      Effect.gen(function* () {
        const testScope = yield* Effect.scope;
        const scannerEntered = yield* Deferred.make<void>();
        const scannerClose = yield* Deferred.make<void>();
        const scannerSettled = yield* Deferred.make<void>();
        const allowNative = yield* Deferred.make<void>();
        const bodyPending = yield* Deferred.make<void>();
        const bodySeal = yield* Deferred.make<void>();
        let delivered = 0;
        const test = yield* nativeSetup({
          preparationIO: {
            acquire: (invocation) =>
              Effect.gen(function* () {
                const held = Buffer.from(invocation.input).toString("utf8") === "__held_task3__";
                if (held) yield* Deferred.succeed(scannerEntered, undefined);
                return {
                  writeInput: () => Effect.void,
                  closeInput: () => Effect.void,
                  stdout: Stream.make(Buffer.from("[]")),
                  stderr: Stream.empty,
                  terminate: () => Effect.void,
                  kill: () => Effect.void,
                  closed: (held ? Deferred.await(scannerClose) : Effect.void).pipe(
                    Effect.as({ exitCode: 0 }),
                  ),
                };
              }),
          },
          beforeResult: () =>
            Effect.gen(function* () {
              delivered++;
              if (delivered <= 2) {
                yield* Deferred.succeed(bodyPending, undefined);
                yield* Deferred.await(bodySeal);
              }
            }),
          onSession: (rig, task, tools) =>
            Effect.gen(function* () {
              if (task.role === "discovery") {
                yield* Effect.forkIn(
                  tools
                    .invoke("snapshot.search", { snapshot: "task", query: "__held_task3__" }, task)
                    .pipe(
                      Effect.result,
                      Effect.andThen(Deferred.succeed(scannerSettled, undefined)),
                    ),
                  testScope,
                );
                yield* Deferred.await(scannerEntered);
                if (scannerFirst) yield* Deferred.await(allowNative);
              }
              yield* rig.emit(
                NativeRig.resultEvent({
                  result: JSON.stringify(
                    task.role === "discovery"
                      ? {
                          role: "discovery",
                          candidates: [],
                          reviewedPaths: ["app.ts"],
                          unreviewedPaths: [],
                        }
                      : {
                          role: "reporting",
                          narrative: "Synthetic result.",
                          findingIds: [],
                          observationIds: [],
                        },
                  ),
                }),
              );
            }),
        });
        const job = yield* test.service.create(test.input, principal, `aggregate-${scannerFirst}`);
        const rig = yield* test.sessionStarted(job.id);
        yield* Deferred.await(scannerEntered);
        if (scannerFirst) {
          yield* Deferred.succeed(scannerClose, undefined);
          yield* Deferred.await(scannerSettled);
          expect(yield* Deferred.isDone(rig.stopped)).toBe(false);
          yield* Deferred.succeed(allowNative, undefined);
        }
        yield* Deferred.await(rig.stopped);
        yield* Deferred.await(bodyPending);
        // Native acknowledgement is observable while Engine's task body is deliberately still open.
        expect((yield* test.store.listAttempts(job.id))[0]?.state).toBe("running");
        if (!scannerFirst) {
          expect(yield* Deferred.isDone(scannerSettled)).toBe(false);
          yield* Deferred.succeed(scannerClose, undefined);
          yield* Deferred.await(scannerSettled);
        }
        const owner = { ...principal, repositories: ["repo", "aggregate-two", "aggregate-three"] };
        const second = yield* test.service.create(
          { ...test.input, repositoryId: "aggregate-two" },
          owner,
          `aggregate-two-${scannerFirst}`,
        );
        const secondRig = yield* test.sessionStarted(second.id);
        yield* Deferred.await(secondRig.stopped);
        const third = yield* test.service.create(
          { ...test.input, repositoryId: "aggregate-three" },
          owner,
          `aggregate-three-${scannerFirst}`,
        );
        expect(yield* test.store.listTasks(third.id)).toEqual([]);
        yield* Deferred.succeed(bodySeal, undefined);
        yield* test.service.drain();
        expect((yield* test.store.listAttempts(job.id))[0]?.state).toBe("completed");
        yield* test.dispose();
      }),
  );

  it.effect("direct_input_close_retains_capacity_without_native", () =>
    Effect.gen(function* () {
      const testScope = yield* Effect.scope;
      const entered = new Map<C.ReviewId, Deferred.Deferred<void>>();
      const closed = new Map<C.ReviewId, Deferred.Deferred<void>>();
      const reports = yield* Deferred.make<void>();
      const thirdStarted = yield* Deferred.make<void>();
      let reported = 0;
      let starts = 0;
      const gate = (map: Map<C.ReviewId, Deferred.Deferred<void>>, id: C.ReviewId) => {
        let value = map.get(id);
        if (!value) {
          value = Deferred.makeUnsafe<void>();
          map.set(id, value);
        }
        return value;
      };
      const test = yield* setup({
        preparedContext: {
          key: "private-capacity-canary",
          binary: "YmluYXJ5",
          received: () => Effect.void,
        },
        preparationIO: {
          acquire: (invocation) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(gate(entered, invocation.reviewId), undefined);
              return {
                writeInput: () => Effect.void,
                closeInput: () => Effect.void,
                stdout: Stream.make(Buffer.from("[]")),
                stderr: Stream.empty,
                terminate: () => Effect.void,
                kill: () => Effect.void,
                closed: Deferred.await(gate(closed, invocation.reviewId)).pipe(
                  Effect.as({ exitCode: 0 }),
                ),
              };
            }),
        },
        onReport: () =>
          Effect.gen(function* () {
            reported++;
            if (reported === 2) yield* Deferred.succeed(reports, undefined);
          }),
        dispatch: (task, _tools, input) =>
          Effect.gen(function* () {
            if (task.role === "discovery") {
              starts++;
              if (starts === 3) yield* Deferred.succeed(thirdStarted, undefined);
              if (starts <= 2) {
                yield* Effect.forkIn(input.context(task).pipe(Effect.ignore), testScope);
                yield* Deferred.await(gate(entered, task.reviewId));
              }
            }
            return {
              status: "completed",
              artifact:
                task.role === "discovery"
                  ? {
                      role: "discovery",
                      candidates: [],
                      reviewedPaths: ["private-capacity-canary.ts", "binary.dat"],
                      unreviewedPaths: [],
                    }
                  : {
                      role: "reporting",
                      narrative: "Synthetic result.",
                      findingIds: [],
                      observationIds: [],
                    },
              actualConnectionId: task.route.connectionId,
              actualModel: "observed-model",
              usage: {},
              remoteStop: "confirmed",
            };
          }),
      });
      const first = yield* test.service.create(
        { ...test.input, repositoryId: "capacity-one" },
        { ...principal, repositories: ["capacity-one", "capacity-two", "capacity-three"] },
        "input-close-one",
      );
      const second = yield* test.service.create(
        { ...test.input, repositoryId: "capacity-two" },
        { ...principal, repositories: ["capacity-one", "capacity-two", "capacity-three"] },
        "input-close-two",
      );
      yield* Deferred.await(reports);
      const third = yield* test.service.create(
        { ...test.input, repositoryId: "capacity-three" },
        { ...principal, repositories: ["capacity-one", "capacity-two", "capacity-three"] },
        "input-close-three",
      );
      expect(yield* Effect.promise(() => test.rig.run(test.rig.store.listTasks(third.id)))).toEqual(
        [],
      );
      expect(starts).toBe(2);
      expect(yield* Deferred.isDone(thirdStarted)).toBe(false);
      yield* Deferred.succeed(gate(closed, first.id), undefined);
      yield* Deferred.await(thirdStarted);
      yield* Deferred.succeed(gate(closed, second.id), undefined);
      yield* test.service.drain();
      yield* test.dispose();
    }),
  );

  it.live("common_context_withholds_raw_material_before_dispatch", () =>
    Effect.gen(function* () {
      const contextReceived = yield* Deferred.make<void>();
      const fallbackKeyCanary = "task3-fallback-private-canary";
      const binaryBase64Canary = "dGFzazMtYmluYXJ5LXByaXZhdGU=";
      let capturedContext: C.JsonObject = {};
      const test = yield* setup({
        preparedContext: {
          key: fallbackKeyCanary,
          binary: binaryBase64Canary,
          received: (value) =>
            Effect.sync(() => {
              capturedContext = value;
            }).pipe(Effect.andThen(Deferred.succeed(contextReceived, undefined)), Effect.asVoid),
        },
      });
      try {
        const rawRequirement = test.input.requirements[0]!;
        yield* test.service.create(test.input, principal, "common-context");
        yield* test.service.drain();
        expect(yield* Deferred.isDone(contextReceived)).toBe(true);
        expect(JSON.stringify(capturedContext)).not.toContain(fallbackKeyCanary);
        expect(JSON.stringify(capturedContext)).not.toContain(binaryBase64Canary);
        expect(rawRequirement.text).toContain(fallbackKeyCanary);
      } finally {
        yield* test.dispose();
      }
    }),
  );
  it.effect(
    "trusted native invalid initialization fails partially without replacement or fallback",
    () =>
      Effect.gen(function* () {
        const test = yield* nativeSetup({
          initialization: { tools: [...NativeRig.initEvent().tools, "EndConversation"] },
          fallback: true,
        });
        const job = yield* test.service.create(test.input, principal, "native-invalid-init");
        yield* test.service.drain();
        expect((yield* test.store.listAttempts(job.id))[0]?.state).toBe("failed");
        expect((yield* test.service.inspect(job.id, principal)).state).toBe("partial");
        expect(test.sessions).toHaveLength(1);
        yield* test.dispose();
      }),
  );
  it.effect("trusted native transport uncertainty stops every subsequent paid task", () =>
    Effect.gen(function* () {
      const test = yield* nativeSetup({
        fallback: true,
        onSession: (rig) => rig.emit({ type: "unreviewed-control-event" }).pipe(Effect.asVoid),
      });
      const job = yield* test.service.create(test.input, principal, "native-transport-unknown");
      yield* test.service.drain();
      expect((yield* test.store.listAttempts(job.id))[0]).toMatchObject({
        state: "uncertain",
        native: { localStop: "confirmed-owned-resources" },
      });
      expect((yield* test.service.inspect(job.id, principal)).state).toBe("interrupted");
      expect(test.sessions).toHaveLength(1);
      yield* test.dispose();
    }),
  );
  it.effect(
    "trusted native normal invalid output permits one repair within the original deadline",
    () =>
      Effect.gen(function* () {
        const test = yield* nativeSetup({
          fallback: true,
          onSession: (rig, task) =>
            rig
              .emit(
                NativeRig.resultEvent({
                  result:
                    task.role === "discovery"
                      ? JSON.stringify({
                          role: "reporting",
                          narrative: "wrong role",
                          findingIds: [],
                          observationIds: [],
                        })
                      : JSON.stringify({
                          role: "reporting",
                          narrative: "partial review",
                          findingIds: [],
                          observationIds: [],
                        }),
                }),
              )
              .pipe(Effect.asVoid),
        });
        const job = yield* test.service.create(test.input, principal, "native-one-repair");
        yield* test.service.drain();
        const dispatches = (yield* test.store.events(job.id)).filter(
          (event) => event.type === "task.dispatch",
        );
        expect(dispatches.map((event) => event.payload.purpose)).toEqual([
          "initial",
          "repair",
          "initial",
        ]);
        const tasks = yield* test.store.listTasks(job.id);
        const initial = tasks.find((task) => task.id === dispatches[0]!.payload.taskId)!;
        const repair = tasks.find((task) => task.id === dispatches[1]!.payload.taskId)!;
        expect(repair.remaining.taskMs).toBeLessThanOrEqual(initial.remaining.taskMs);
        for (const attempt of yield* test.store.listAttempts(job.id)) {
          const original = tasks.find((task) => task.id === attempt.taskId)!;
          expect(yield* test.capabilityStore.getAttemptBinding(attempt.id)).toMatchObject({
            taskId: original.id,
            requestDigest: attempt.requestDigest,
            key: {
              connectionId: original.route.connectionId,
              model: original.route.model,
              role: original.role,
            },
          });
        }
        expect(
          (yield* test.store.listAttempts(job.id)).filter((attempt) => attempt.state === "failed"),
        ).toHaveLength(2);
        expect((yield* test.service.inspect(job.id, principal)).state).toBe("partial");
        yield* test.dispose();
      }),
  );
  it.effect("trusted native paid pre-spawn failure never selects the saved fallback", () =>
    Effect.gen(function* () {
      const test = yield* nativeSetup({ io: { failLaunchPlan: true }, fallback: true });
      const job = yield* test.service.create(test.input, principal, "native-paid-launch-failure");
      yield* test.service.drain();
      expect(test.sessions).toHaveLength(1);
      expect(
        (yield* test.store.events(job.id)).filter(
          (event) => event.type === "model.request-reserved",
        ),
      ).toHaveLength(1);
      expect(test.sessions[0]!.rig.log).not.toContain("spawn");
      expect((yield* test.service.inspect(job.id, principal)).state).toBe("interrupted");
      yield* test.dispose();
    }),
  );
  it.effect("trusted native free compatibility refusal uses only its saved explicit fallback", () =>
    Effect.gen(function* () {
      const test = yield* nativeSetup({ unavailablePrimary: true, fallback: true });
      const job = yield* test.service.create(test.input, principal, "native-free-fallback");
      yield* test.service.drain();
      const dispatches = (yield* test.store.events(job.id)).filter(
        (event) => event.type === "task.dispatch",
      );
      expect(dispatches.map((event) => event.payload.purpose)).toEqual([
        "initial",
        "fallback",
        "initial",
      ]);
      expect(test.sessions[0]!.rig.log).not.toContain("allocate");
      expect(test.sessions[1]!.task.route.connectionId).toBe("native-fallback");
      expect(test.sessions[1]!.task.route.nativeContract).toBe("native-trusted-host-v1");
      const tasks = yield* test.store.listTasks(job.id);
      for (const attempt of yield* test.store.listAttempts(job.id)) {
        const original = tasks.find((task) => task.id === attempt.taskId)!;
        expect(yield* test.capabilityStore.getAttemptBinding(attempt.id)).toMatchObject({
          taskId: original.id,
          key: {
            connectionId: original.route.connectionId,
            model: original.route.model,
            role: original.role,
          },
          inspection: { status: "unverified", checkedAt: null },
        });
      }
      expect((yield* test.service.inspect(job.id, principal)).state).toBe("completed");
      yield* test.dispose();
    }),
  );
  it.effect.each([
    "missing",
    "forged-descriptor",
    "forged-model",
    "wrong-connection",
    "unowned",
    "malformed",
  ] as const)("trusted native completion rejects %s facts despite a normal artifact", (change) =>
    Effect.gen(function* () {
      const test = yield* nativeSetup({
        ignoreOwnership: change === "unowned",
        transform: (result) =>
          change === "unowned"
            ? result
            : change === "malformed"
              ? ({ ...result, usage: { invalid: undefined } } as unknown as C.RunnerResult)
              : change === "missing"
                ? (() => {
                    const { native: _native, ...withoutNative } = result;
                    return withoutNative;
                  })()
                : change === "wrong-connection"
                  ? {
                      ...result,
                      actualConnectionId: decodeConnectionId("unassigned"),
                    }
                  : change === "forged-model"
                    ? { ...result, actualModel: "forged-model" }
                    : {
                        ...result,
                        native: {
                          ...result.native!,
                          descriptorId: decodeNativeIdentifier("forged"),
                        },
                      },
      });
      const job = yield* test.service.create(test.input, principal, `native-${change}`);
      yield* test.service.drain();
      expect(
        (yield* test.store.listAttempts(job.id))[0]?.state,
        JSON.stringify(
          (yield* test.store.events(job.id)).map((event) => ({
            type: event.type,
            code: event.payload.code,
          })),
        ),
      ).toBe("uncertain");
      expect((yield* test.service.inspect(job.id, principal)).state).toBe("interrupted");
      expect(
        (yield* test.store.events(job.id)).some((event) => event.type === "task.completed"),
      ).toBe(false);
      expect(test.sessions).toHaveLength(1);
      yield* test.dispose();
    }),
  );
  it.effect.each(["missing-native", "wrong-connection", "wrong-model", "forged-native"] as const)(
    "trusted native rejected metadata discards %s provenance from storage and public replay",
    (change) =>
      Effect.gen(function* () {
        const canaries = {
          path: "/private/native-rejection-canary/model.json",
          endpoint: "http://127.0.0.1:45123/native-rejection-canary",
          token: "rejectedNativeTokenCanary0874",
        };
        const forgedConnection = "forged-native-connection";
        const forgedModel = "forged-native-model";
        const test = yield* nativeSetup({
          transform: (result) => {
            const usage = { privateDetails: [canaries.path, canaries.endpoint, canaries.token] };
            if (change === "missing-native") {
              const { native: _native, ...withoutNative } = result;
              return {
                ...withoutNative,
                actualConnectionId: decodeConnectionId(canaries.endpoint),
                actualModel: canaries.path,
                usage,
                remoteStop: "confirmed",
              };
            }
            return {
              ...result,
              usage,
              ...(change === "wrong-connection"
                ? { actualConnectionId: decodeConnectionId(forgedConnection) }
                : change === "wrong-model"
                  ? { actualModel: forgedModel }
                  : {
                      native: {
                        ...result.native!,
                        descriptorId: decodeNativeIdentifier("forged-native-descriptor"),
                      },
                    }),
            };
          },
        });
        const job = yield* test.service.create(test.input, principal, `native-rejected-${change}`);
        yield* test.service.drain();
        const attempts = yield* test.store.listAttempts(job.id);
        const events = yield* test.store.events(job.id);
        const limited = events.find((event) => event.type === "task.limited")!;
        const replay = yield* Stream.runCollect(test.service.events(job.id, principal, 0));
        const resumed = yield* Stream.runCollect(
          test.service.events(job.id, principal, limited.sequence - 1),
        );
        for (const retained of [events, replay, resumed]) {
          const json = JSON.stringify(retained);
          for (const canary of Object.values(canaries)) expect(json).not.toContain(canary);
          expect(json).not.toContain(forgedConnection);
          expect(json).not.toContain(forgedModel);
          expect(json).not.toContain("forged-native-descriptor");
        }
        expect(attempts).toHaveLength(1);
        expect(attempts[0]).toMatchObject({
          state: "uncertain",
          remoteStop: "unknown",
          native: {
            spawn: "attempted",
            actualModel: "reported-model",
            localStop: "confirmed-owned-resources",
          },
        });
        expect(limited.payload).toMatchObject({
          actualConnectionId: test.sessions[0]!.task.route.connectionId,
          actualModel: attempts[0]!.native!.actualModel,
          usage: null,
          remoteStop: "unknown",
          native: attempts[0]!.native,
        });
        expect(replay.find((event) => event.sequence === limited.sequence)).toEqual(limited);
        expect(resumed.find((event) => event.sequence === limited.sequence)).toEqual(limited);
        expect((yield* test.service.inspect(job.id, principal)).state).toBe("interrupted");
        expect(events.some((event) => event.type === "task.completed")).toBe(false);
        expect(test.sessions).toHaveLength(1);
        yield* test.dispose();
      }),
  );
  it.effect.each(["cancel", "deadline"] as const)(
    "trusted native %s with owned confirmation accepts no artifact",
    (cause) =>
      Effect.gen(function* () {
        const test = yield* nativeSetup({ manual: true });
        const job = yield* test.service.create(test.input, principal, `native-${cause}`);
        const rig = yield* test.sessionStarted(job.id);
        yield* Deferred.await(rig.spawned);
        if (cause === "cancel")
          yield* test.service.cancel(job.id, principal, "owner requested stop");
        else yield* TestClock.adjust("5 minutes");
        yield* test.service.drain();
        expect((yield* test.store.listAttempts(job.id))[0]).toMatchObject({
          state: "cancelled",
          remoteStop: "unknown",
          native: {
            childExited: true,
            endpointClosed: true,
            streamsClosed: true,
            toolsSettled: true,
          },
        });
        expect((yield* test.service.inspect(job.id, principal)).state).toBe(
          cause === "cancel" ? "cancelled" : "partial",
        );
        expect(
          (yield* test.store.events(job.id)).some((event) => event.type === "task.completed"),
        ).toBe(false);
        expect(test.sessions).toHaveLength(1);
        yield* test.dispose();
      }),
  );

  it.effect(
    "trusted native recovery retains producing bodies and uncertainty without redispatch",
    () =>
      Effect.gen(function* () {
        const test = yield* nativeSetup({ manual: true, io: { exitOnKill: false } });
        const job = yield* test.service.create(test.input, principal, "native-recovery");
        const rig = yield* test.sessionStarted(job.id);
        yield* Deferred.await(rig.spawned);
        yield* rig.request(NativeRig.initializeBody);
        yield* rig.emit(NativeRig.initEvent());
        yield* Deferred.await(rig.initRecorded);
        const originalJob = yield* test.store.get(job.id);
        const originalTasks = yield* test.store.listTasks(job.id);
        const originalAttempt = (yield* test.store.listAttempts(job.id))[0]!;
        const recovered = yield* test.restart();
        yield* recovered.dispatchPending();
        yield* recovered.drain();
        const interrupted = yield* test.store.get(job.id);
        expect(interrupted).toEqual({ ...originalJob, state: "interrupted" });
        expect(yield* test.store.listTasks(job.id)).toEqual(originalTasks);
        expect((yield* test.store.listAttempts(job.id))[0]).toEqual({
          ...originalAttempt,
          state: "uncertain",
          remoteStop: "unknown",
        });
        expect(test.sessions).toHaveLength(1);
        yield* Deferred.succeed(rig.childExit, { exitCode: 0, signal: null });
        yield* Deferred.await(rig.ownedStopRecorded);
        expect((yield* test.store.listAttempts(job.id))[0]?.state).toBe("uncertain");
        expect(
          (yield* test.store.events(job.id)).some(
            (event) =>
              event.type === "native.progress" &&
              event.payload.late === true &&
              event.payload.phase === "disposed",
          ),
        ).toBe(true);
        yield* test.dispose();
      }),
  );

  it.effect.each(["cancel", "deadline"] as const)(
    "trusted native %s interrupts the real check tool and preserves candidates without observations",
    (cause) =>
      Effect.gen(function* () {
        const workerEntered = yield* Deferred.make<void>();
        const workerInterrupted = yield* Deferred.make<void>();
        let candidate: C.Candidate | undefined;
        const call = (rig: NativeRig.Rig, id: string, name: string, args: C.JsonObject) =>
          Effect.gen(function* () {
            const reply = yield* rig.request({
              jsonrpc: "2.0",
              id,
              method: "tools/call",
              params: { name, arguments: args },
            });
            expect(reply.status).toBe(200);
            const body = yield* decodeNativeMcpReply(reply.body).pipe(
              Effect.mapError(() =>
                Runner.error("FIXTURE_PROTOCOL", "The synthetic tool reply is invalid."),
              ),
            );
            return yield* Runner.decode(C.JsonObject, JSON.parse(body.result.content[0]!.text));
          });
        const test = yield* nativeSetup({
          worker: {
            run: () =>
              Deferred.succeed(workerEntered, undefined).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() => Deferred.succeed(workerInterrupted, undefined)),
              ),
          },
          onSession: (rig, task) =>
            Effect.gen(function* () {
              if (task.role === "discovery") {
                const source = yield* call(rig, "source", "snapshot_read", {
                  snapshot: "task",
                  path: "app.ts",
                });
                candidate = yield* Runner.decode(
                  C.Candidate,
                  yield* call(rig, "candidate", "finding_submit", {
                    ...candidateProposal,
                    sourceArtifactIds: [source.artifactId!],
                  }),
                );
                yield* rig.emit(
                  NativeRig.resultEvent({
                    result: JSON.stringify({
                      role: "discovery",
                      candidates: [candidate],
                      reviewedPaths: ["app.ts"],
                      unreviewedPaths: [],
                    }),
                  }),
                );
              } else {
                // This travels through the actual MCP parser, ReviewTools and engine check dispatcher.
                yield* rig.request({
                  jsonrpc: "2.0",
                  id: "check",
                  method: "tools/call",
                  params: {
                    name: "check_request",
                    arguments: {
                      snapshot: "task",
                      source: {
                        path: "check.test.ts",
                        text: "test('empty', () => expect(empty()).toEqual([]));",
                      },
                      variant: null,
                      assertionRequirementIds: [],
                      profile: "vitest",
                    },
                  },
                });
              }
            }),
        });
        const job = yield* test.service.create(test.input, principal, `native-worker-${cause}`);
        const started = yield* Effect.raceFirst(
          Deferred.await(workerEntered).pipe(Effect.as(true)),
          test.service.drain().pipe(Effect.as(false)),
        );
        expect(
          started,
          JSON.stringify(
            (yield* test.store.events(job.id)).map((event) => ({
              type: event.type,
              code: event.payload.code,
            })),
          ),
        ).toBe(true);
        if (cause === "cancel")
          yield* test.service.cancel(job.id, principal, "owner requested stop");
        else yield* TestClock.adjust("5 minutes");
        yield* Deferred.await(workerInterrupted);
        yield* test.service.drain();
        expect(yield* test.store.listCandidates(job.id)).toEqual([candidate]);
        expect(yield* test.store.listObservations(job.id)).toEqual([]);
        const attempts = yield* test.store.listAttempts(job.id);
        expect(
          attempts.find((attempt) => attempt.native?.taskId === test.sessions[1]!.task.id),
        ).toMatchObject({ state: "cancelled", native: { toolsSettled: true } });
        expect(test.sessions.map(({ task }) => task.role)).toEqual(["discovery", "investigation"]);
        yield* test.dispose();
      }),
  );

  it.effect("native completion commits atomically before an already pending cancellation", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const cancelStarted = yield* Deferred.make<void>();
      const cancelFinished = yield* Deferred.make<void>();
      let awaitingCancellation = false;
      const test = yield* nativeSetup({
        onJobRead: () =>
          awaitingCancellation
            ? Deferred.succeed(cancelStarted, undefined).pipe(Effect.asVoid)
            : Effect.void,
        onCompletionCommit: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      try {
        const job = yield* test.service.create(
          test.input,
          principal,
          "native-commit-before-cancel",
        );
        yield* Deferred.await(entered);
        awaitingCancellation = true;
        const cancellation = yield* Effect.forkChild(
          test.service
            .cancel(job.id, principal, "owner requested stop")
            .pipe(Effect.tap(() => Deferred.succeed(cancelFinished, undefined))),
        );
        yield* Deferred.await(cancelStarted);
        expect(yield* Deferred.isDone(cancelFinished)).toBe(false);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(cancellation);
        yield* test.service.drain();
        const attempts = yield* test.store.listAttempts(job.id);
        const task = test.sessions[0]!.task;
        expect(attempts.find((attempt) => attempt.taskId === task.id)).toMatchObject({
          state: "completed",
          remoteStop: "unknown",
        });
        expect(
          attempts
            .filter((attempt) => attempt.taskId !== task.id)
            .every((attempt) => attempt.state !== "completed" && attempt.native === undefined),
          JSON.stringify({
            attempts: attempts.map(({ taskId, state, native }) => ({
              taskId,
              state,
              native: native !== undefined,
            })),
            events: (yield* test.store.events(job.id)).map(({ sequence, type, payload }) => ({
              sequence,
              type,
              taskId: payload.taskId,
            })),
          }),
        ).toBe(true);
        expect(
          yield* test.store.getArtifact(decodeArtifactId(`role-output-${task.id}`)),
        ).toMatchObject({ kind: "role-artifact", content: { role: "discovery" } });
        const events = yield* test.store.events(job.id);
        const completed = events.filter((event) => event.type === "task.completed");
        expect(completed).toHaveLength(1);
        const cancelled = events.find((event) => event.type === "review.cancel-requested");
        expect(
          cancelled,
          JSON.stringify({
            events: events.map(({ sequence, type }) => ({ sequence, type })),
            job: yield* test.store.get(job.id),
          }),
        ).toBeDefined();
        expect(completed[0]!.sequence).toBeLessThan(cancelled!.sequence);
        const replay = yield* Stream.runCollect(test.service.events(job.id, principal, 0));
        expect(replay.filter((event) => event.type === "task.completed")).toHaveLength(1);
        expect((yield* test.service.inspect(job.id, principal)).state).toBe("cancelled");
        expect(test.sessions.filter(({ rig }) => rig.log.includes("spawn"))).toHaveLength(1);
        for (const { rig } of test.sessions.slice(1)) {
          expect(rig.log).not.toContain("allocate");
          expect(rig.log).not.toContain("spawn");
          expect(rig.invocations).toEqual([]);
          expect(rig.recorded).toEqual([]);
        }
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(1);
      } finally {
        yield* Deferred.succeed(release, undefined);
        yield* test.dispose();
      }
    }),
  );
  it.effect(
    "a failed native completion transaction rolls back accepted output and stays uncertain",
    () =>
      Effect.gen(function* () {
        const test = yield* nativeSetup({
          fallback: true,
          onCompletionCommit: () =>
            Effect.fail(
              Runner.error("persistence", "The synthetic completion transaction failed."),
            ),
        });
        try {
          const job = yield* test.service.create(
            test.input,
            principal,
            "native-completion-persistence-failure",
          );
          yield* test.service.drain();
          const attempts = yield* test.store.listAttempts(job.id);
          expect(attempts).toHaveLength(1);
          expect(attempts[0]).toMatchObject({
            state: "uncertain",
            remoteStop: "unknown",
            native: { localStop: "confirmed-owned-resources" },
          });
          expect(
            yield* test.store.getArtifact(
              decodeArtifactId(`role-output-${test.sessions[0]!.task.id}`),
            ),
          ).toBeNull();
          expect(
            (yield* test.store.events(job.id)).some((event) => event.type === "task.completed"),
          ).toBe(false);
          expect(
            (yield* Stream.runCollect(test.service.events(job.id, principal, 0))).some(
              (event) => event.type === "task.completed",
            ),
          ).toBe(false);
          expect((yield* test.service.inspect(job.id, principal)).state).toBe("interrupted");
          expect(test.sessions).toHaveLength(1);
        } finally {
          yield* test.dispose();
        }
      }),
  );
  it.effect(
    "unsafe later native identity stops paid continuation and retains unknown provenance",
    () =>
      Effect.gen(function* () {
        const test = yield* nativeSetup({
          fallback: true,
          onSession: (rig) =>
            Effect.gen(function* () {
              yield* rig.emit({ type: "assistant", message: { model: NativeRig.ENDPOINT } });
              yield* rig.sync;
              expect((yield* rig.request(NativeRig.toolCall("after-unsafe"))).status).toBe(403);
            }),
        });
        try {
          const job = yield* test.service.create(test.input, principal, "native-unsafe-identity");
          yield* test.service.drain();
          expect((yield* test.store.listAttempts(job.id))[0]).toMatchObject({
            state: "uncertain",
            remoteStop: "unknown",
            native: {
              actualModel: "unknown",
              terminal: "transport-error",
              localStop: "confirmed-owned-resources",
            },
          });
          expect((yield* test.service.inspect(job.id, principal)).state).toBe("interrupted");
          expect(test.sessions).toHaveLength(1);
          expect(test.sessions[0]!.rig.invocations).toEqual([]);
          const events = yield* test.store.events(job.id);
          const replay = yield* Stream.runCollect(test.service.events(job.id, principal, 0));
          expect(events.some((event) => event.type === "task.completed")).toBe(false);
          expect(replay.some((event) => event.type === "task.completed")).toBe(false);
          expect(JSON.stringify({ events, replay })).not.toContain(NativeRig.ENDPOINT);
          expect(yield* test.store.listNativeCompatibility([NativeRig.binding.id])).toMatchObject([
            { state: "failed" },
          ]);
        } finally {
          yield* test.dispose();
        }
      }),
  );
  it.effect.each(["final validation", "completion persistence"] as const)(
    "cancellation wins during %s without publishing native completion",
    (boundary) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const gate = () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)));
        const test = yield* nativeSetup(
          boundary === "final validation"
            ? { onFinalValidation: gate }
            : { onCompletionPersistence: gate },
        );
        try {
          const job = yield* test.service.create(
            test.input,
            principal,
            `native-cancel-${boundary}`,
          );
          yield* Deferred.await(entered);
          yield* test.service.cancel(job.id, principal, "owner requested stop");
          yield* Deferred.succeed(release, undefined);
          yield* test.service.drain();
          const attempts = yield* test.store.listAttempts(job.id);
          expect(attempts).toHaveLength(1);
          expect(attempts[0]).toMatchObject({
            state: "cancelled",
            remoteStop: "unknown",
            native: { localStop: "confirmed-owned-resources" },
          });
          expect(
            yield* test.store.getArtifact(
              decodeArtifactId(`role-output-${test.sessions[0]!.task.id}`),
            ),
          ).toBeNull();
          expect(
            (yield* test.store.events(job.id)).filter((event) => event.type === "task.completed"),
          ).toEqual([]);
          expect((yield* test.service.inspect(job.id, principal)).state).toBe("cancelled");
          const replay = yield* Stream.runCollect(test.service.events(job.id, principal, 0));
          expect(replay.some((event) => event.type === "task.completed")).toBe(false);
          expect(yield* test.store.listNativeCompatibility([NativeRig.binding.id])).toMatchObject([
            { state: "failed" },
          ]);
          expect(test.sessions).toHaveLength(1);
        } finally {
          yield* Deferred.succeed(release, undefined);
          yield* test.dispose();
        }
      }),
  );
  it.effect(
    "trusted native cancellation during result delivery discards the artifact after owned stop",
    () =>
      Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const test = yield* nativeSetup({
          beforeResult: () =>
            Deferred.succeed(ready, undefined).pipe(Effect.andThen(Deferred.await(release))),
        });
        const job = yield* test.service.create(test.input, principal, "native-late-cancel");
        yield* Deferred.await(ready);
        yield* test.service.cancel(job.id, principal, "owner requested stop");
        yield* Deferred.succeed(release, undefined);
        yield* test.service.drain();
        expect((yield* test.store.listAttempts(job.id))[0]?.state).toBe("cancelled");
        expect(
          (yield* test.store.events(job.id)).some((event) => event.type === "task.completed"),
        ).toBe(false);
        expect(test.sessions).toHaveLength(1);
        yield* test.dispose();
      }),
  );
  it.live("direct completion rejects self-supplied native facts", () =>
    Effect.gen(function* () {
      const test = yield* setup({ behavior: "forged-native" });
      const job = yield* test.run(
        test.service.create(test.input, principal, "direct-forged-native"),
      );
      yield* test.run(test.service.drain());
      expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
      expect(
        (yield* test.run(test.rig.store.events(job.id))).some(
          (event) => event.type === "task.completed",
        ),
      ).toBe(false);
      yield* test.dispose();
    }),
  );
  it.live(
    "legacy strict completion with unknown remote stop retains the direct settlement gate",
    () =>
      Effect.gen(function* () {
        const test = yield* setup({
          behavior: "completed-unknown",
          profile: (base) => ({
            ...base,
            routes: {
              ...base.routes,
              discovery: {
                ...base.routes.discovery,
                connectionId: decodeConnectionId("legacy-strict-native"),
              },
            },
          }),
        });
        const job = yield* test.run(
          test.service.create(test.input, principal, "legacy-native-unknown"),
        );
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.rig.store.listAttempts(job.id)))[0]?.state).toBe("uncertain");
        expect(test.calls()).toBe(1);
        yield* test.dispose();
      }),
  );

  it.effect("trusted native uncertain preflight never selects an otherwise free fallback", () =>
    Effect.gen(function* () {
      const test = yield* nativeSetup({ uncertainPreflight: true, fallback: true });
      const job = yield* test.service.create(test.input, principal, "native-uncertain-preflight");
      yield* test.service.drain();
      expect(test.sessions).toHaveLength(1);
      expect((yield* test.service.inspect(job.id, principal)).state).toBe("interrupted");
      expect(
        (yield* test.store.events(job.id)).filter(
          (event) => event.type === "model.request-reserved",
        ),
      ).toHaveLength(0);
      yield* test.dispose();
    }),
  );
  it.effect(
    "trusted native missing producing binding after disposal cannot advance to another task",
    () =>
      Effect.gen(function* () {
        const test = yield* nativeSetup({ settlementBindingFailure: true });
        const job = yield* test.service.create(
          test.input,
          principal,
          "native-settlement-binding-error",
        );
        yield* test.service.drain();
        expect(test.sessions).toHaveLength(1);
        expect((yield* test.store.listAttempts(job.id))[0]?.state).toBe("uncertain");
        expect((yield* test.service.inspect(job.id, principal)).state).toBe("interrupted");
        yield* test.dispose();
      }),
  );
  it.effect("trusted native completion advances with persisted facts and unknown remote stop", () =>
    Effect.gen(function* () {
      const test = yield* nativeSetup();
      const job = yield* test.service.create(test.input, principal, "native-completed");
      yield* test.service.drain();
      expect((yield* test.service.inspect(job.id, principal)).state).toBe("completed");
      expect(test.sessions.map(({ task }) => task.role)).toEqual(["discovery", "reporting"]);
      const attempts = yield* test.store.listAttempts(job.id);
      expect(attempts).toHaveLength(2);
      for (const attempt of attempts)
        expect(attempt).toMatchObject({
          state: "completed",
          remoteStop: "unknown",
          native: {
            initialization: "accepted",
            terminal: "normal",
            localStop: "confirmed-owned-resources",
            descendantStop: "unknown",
          },
        });
      const events = yield* test.store.events(job.id);
      const completed = events.filter((event) => event.type === "task.completed");
      const replay = yield* Stream.runCollect(test.service.events(job.id, principal, 0));
      expect(completed).toHaveLength(2);
      for (const event of completed) {
        const attempt = attempts.find((item) => item.taskId === event.payload.taskId)!;
        expect(event.payload).toMatchObject({
          actualConnectionId: NativeRig.binding.id,
          actualModel: "reported-model",
          native: attempt.native,
          remoteStop: "unknown",
          usage: {
            controllableDispatches: 1,
            nativeInternalRequests: "unknown",
            nativeCost: "unknown",
            providerUsage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 1 },
          },
        });
        expect(replay.find((item) => item.sequence === event.sequence)).toEqual(event);
      }
      yield* test.dispose();
    }),
  );
  it.effect.each(["cancel", "deadline"] as const)(
    "trusted native owned capacity after %s holds two active jobs until actual stop acknowledgement",
    (cause) =>
      Effect.gen(function* () {
        const test = yield* nativeSetup({ manual: true, io: { exitOnKill: false } });
        const owner = { ...principal, repositories: ["repo", "repo-two", "repo-three"] };
        const first = yield* test.service.create(test.input, owner, "native-held-one");
        // Missing engine ownership is an assertion failure, never a hanging started wait.
        const started = yield* Effect.raceFirst(
          Deferred.await(test.entered).pipe(Effect.as(true)),
          test.service.drain().pipe(Effect.as(false)),
        );
        expect(started).toBe(true);
        yield* Deferred.await(test.sessions[0]!.rig.spawned);
        const second = yield* test.service.create(
          { ...test.input, repositoryId: "repo-two" },
          owner,
          "native-held-two",
        );
        const secondRig = yield* test.sessionStarted(second.id);
        yield* Deferred.await(secondRig.spawned);
        expect(test.sessions).toHaveLength(2);
        const third = yield* test.service.create(
          { ...test.input, repositoryId: "repo-three" },
          owner,
          "native-waiting-three",
        );
        if (cause === "cancel") yield* test.service.cancel(first.id, owner, "owner requested stop");
        else yield* TestClock.adjust("5 minutes");
        yield* Deferred.await(test.sessions[0]!.rig.killAttempted);
        yield* TestClock.adjust("5 seconds");
        yield* test.finished(first.id);
        expect((yield* test.service.inspect(first.id, owner)).state).toBe(
          cause === "cancel" ? "cancelling" : "interrupted",
        );
        expect((yield* test.service.inspect(third.id, owner)).state).toBe("queued");
        expect(test.sessions).toHaveLength(2);
        const uncertainAttempt = (yield* test.store.listAttempts(first.id))[0];
        yield* Deferred.succeed(test.sessions[0]!.rig.childExit, { exitCode: 0, signal: null });
        yield* Deferred.await(test.sessions[0]!.rig.stopped);
        yield* test.sessionStarted(third.id);
        expect((yield* test.store.listAttempts(first.id))[0]).toEqual(uncertainAttempt);
        expect(uncertainAttempt?.state).toBe("uncertain");
        expect(test.sessions).toHaveLength(3);
        yield* test.service.cancel(second.id, owner, "finish fixture");
        yield* test.service.cancel(third.id, owner, "finish fixture");
        for (const { rig } of test.sessions.slice(1))
          yield* Deferred.succeed(rig.childExit, { exitCode: 0, signal: null });
        yield* test.service.drain();
        yield* test.dispose();
      }),
  );

  it.effect("uncertain owned stop lets drain finish while its capacity stays reserved", () =>
    Effect.gen(function* () {
      // Live run (19 November): an uncertain remote dispatch recorded review.finished, but the
      // engine kept waiting for an owned stop acknowledgement that never came. The review is
      // terminal and drain must observe that; the unacknowledged slot stays reserved.
      const test = yield* nativeSetup({
        io: { closeFailure: { effect: "closeEndpoint", mode: "fail" } },
      });
      const owner = { ...principal, repositories: ["repo", "repo-two", "repo-three"] };
      try {
        const first = yield* test.service.create(test.input, owner, "uncertain-drain-one");
        yield* test.finished(first.id);
        const second = yield* test.service.create(
          { ...test.input, repositoryId: "repo-two" },
          owner,
          "uncertain-drain-two",
        );
        yield* test.finished(second.id);
        const third = yield* test.service.create(
          { ...test.input, repositoryId: "repo-three" },
          owner,
          "uncertain-drain-three",
        );
        // Both retained reviews still own one of the two active slots, so the third cannot start.
        expect((yield* test.service.inspect(third.id, owner)).state).toBe("queued");
        expect(yield* test.store.listTasks(third.id)).toEqual([]);

        const drain = yield* Effect.forkChild(test.service.drain());
        // Bounded by TestClock, not a wall-clock wait: five simulated seconds is ample for the
        // terminal pipeline to settle, and the original hang still fails the poll.
        for (let tick = 0; tick < 5 && drain.pollUnsafe() === undefined; tick++) {
          yield* TestClock.adjust("1 second");
          yield* Effect.yieldNow;
        }
        expect(drain.pollUnsafe()).toBeDefined();
        yield* Fiber.join(drain);

        for (const job of [first, second]) {
          expect((yield* test.store.listAttempts(job.id))[0]).toMatchObject({
            state: "uncertain",
            remoteStop: "unknown",
          });
          expect(
            (yield* test.store.events(job.id)).find(
              (event) =>
                event.type === "task.limited" && event.payload.code === "UNCERTAIN_DISPATCH",
            )?.payload,
          ).toMatchObject({ remoteStop: "unknown" });
          expect((yield* test.service.inspect(job.id, owner)).state).toBe("interrupted");
        }
        // The retained capacity was never silently released: the queued review still has no task.
        expect(yield* test.store.listTasks(third.id)).toEqual([]);
      } finally {
        yield* test.dispose();
      }
    }),
  );

  it.live("native contract intent is required before capture for primary and fallback routes", () =>
    Effect.gen(function* () {
      for (const placement of ["primary", "fallback"] as const) {
        const test = yield* setup({
          profile: (base) => {
            const route = base.routes.discovery;
            const trusted = {
              connectionId: decodeConnectionId("native-intent"),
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
              discovery: {
                ...base.routes.discovery,
                connectionId: decodeConnectionId("native-intent"),
                nativeContract: "native-trusted-host-v1",
              },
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
  it.live("candidate_dispatch_visits_distinct_locations_before_returning", () =>
    Effect.gen(function* () {
      for (const reverseIds of [false, true]) {
        const files = ["app.ts", "z.ts"].map((path) => ({
          path,
          content: "export const empty = () => null;\n".repeat(12),
        }));
        const dispatched: Array<{
          readonly role: C.ReviewRole;
          readonly findingId: C.FindingId;
          readonly path: string;
          readonly line: number;
        }> = [];
        const specs = [
          { path: "z.ts", line: 1, type: "production_defect" as const },
          { path: "app.ts", line: 10, type: "test_protection_loss" as const },
          { path: "app.ts", line: 2, type: "production_defect" as const },
          { path: "app.ts", line: 2, type: "production_defect" as const },
          {
            path: "app.ts",
            line: 2,
            type: "production_defect" as const,
            conditions: "A distinct input at the same location",
          },
        ];
        const test = yield* setup({
          snapshotFiles: { base: files, head: files },
          dispatch: (task, tools, input, _signal, store) =>
            Effect.gen(function* () {
              yield* store.reserveRequest(task, "responses-request");
              let artifact: C.RoleArtifact;
              if (task.role === "discovery") {
                // Seed persisted findings with controlled IDs to exercise the actual store ordering.
                const candidates: C.Candidate[] = [];
                for (const [index, spec] of specs.entries()) {
                  const source = yield* tools.invoke(
                    "snapshot.read",
                    { snapshot: "task", path: spec.path },
                    task,
                  );
                  const candidate = decodeTriageCandidate({
                    ...candidateProposal,
                    ...spec,
                    id: `ordered-candidate-${reverseIds ? specs.length - index : index + 1}`,
                    sourceArtifactIds: [decodeArtifactId(source.artifactId)],
                  });
                  yield* store.putCandidate(task.reviewId, candidate);
                  candidates.push(candidate);
                }
                artifact = {
                  role: "discovery",
                  candidates,
                  reviewedPaths: files.map((file) => file.path),
                  unreviewedPaths: [],
                };
              } else {
                const context = yield* input.context(task);
                const candidates = decodeTriageCandidates(context.candidates);
                if (task.role === "investigation" || task.role === "challenge") {
                  expect(candidates).toHaveLength(1);
                  const candidate = candidates[0]!;
                  dispatched.push({
                    role: task.role,
                    findingId: candidate.id,
                    path: candidate.path,
                    line: candidate.line,
                  });
                  artifact =
                    task.role === "investigation"
                      ? {
                          role: "investigation",
                          findingId: candidate.id,
                          requirementIds: [],
                          sourceArtifactIds: candidate.sourceArtifactIds,
                          checkRequests: [],
                          assumptions: [],
                          conflicts: [],
                        }
                      : { role: "challenge", findingId: candidate.id, objections: [] };
                } else {
                  artifact = {
                    role: "reporting",
                    narrative: "The source locations were reviewed in deterministic order.",
                    findingIds: candidates.map((candidate) => candidate.id),
                    observationIds: [],
                  };
                }
              }
              return {
                status: "completed" as const,
                artifact,
                actualConnectionId: task.route.connectionId,
                actualModel: "observed-model",
                usage: { controllableRequests: 1 },
                remoteStop: "confirmed" as const,
              };
            }),
        });
        try {
          const job = yield* test.run(
            test.service.create(test.input, principal, `order-${reverseIds}`),
          );
          yield* test.run(test.service.drain());
          const events = yield* test.run(test.rig.store.events(job.id));
          const grouped = events.filter((event) => event.type === "candidate.grouped");
          const specById = new Map(
            specs.map((spec, index) => [
              `ordered-candidate-${reverseIds ? specs.length - index : index + 1}`,
              spec,
            ]),
          );
          // Concurrent chains still receive the same location round-robin, and each candidate's
          // investigation still starts before its own challenge. Only the interleaving of the two
          // chains is no longer fixed.
          expect(
            grouped.map((event) => {
              const spec = specById.get(String(event.payload.findingId))!;
              return { path: spec.path, line: spec.line };
            }),
          ).toEqual([
            { path: "app.ts", line: 2 },
            { path: "app.ts", line: 10 },
            { path: "z.ts", line: 1 },
            { path: "app.ts", line: 2 },
          ]);
          expect(dispatched).toHaveLength(8);
          for (const findingId of new Set(dispatched.map((entry) => entry.findingId))) {
            expect(
              dispatched
                .filter((entry) => entry.findingId === findingId)
                .map((entry) => entry.role),
            ).toEqual(["investigation", "challenge"]);
          }
          expect(
            grouped.filter((event) => (event.payload.duplicateFindingIds as string[]).length === 1),
          ).toHaveLength(1);
          expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(
            10,
          );
          expect(test.calls()).toBe(10);
        } finally {
          yield* test.dispose();
        }
      }
    }).pipe(Effect.scoped),
  );
  // Re-enable with MAX_CONCURRENT_CANDIDATE_CHAINS > 1 after the SQLite lock under overlap is fixed.
  it.live.skip("two_candidate_chains_overlap_investigation_and_challenge", () =>
    Effect.gen(function* () {
      const investigations = { count: 0, both: Deferred.makeUnsafe<void>() };
      const challenges = { count: 0, both: Deferred.makeUnsafe<void>() };
      const entered: string[] = [];
      const test = yield* setup({
        dispatch: (task, tools, input, _signal, store) =>
          Effect.gen(function* () {
            yield* store.reserveRequest(task, "responses-request");
            const completed = (artifact: C.RoleArtifact) => ({
              status: "completed" as const,
              artifact,
              actualConnectionId: task.route.connectionId,
              actualModel: "observed-model",
              usage: { controllableRequests: 1 },
              remoteStop: "confirmed" as const,
            });
            if (task.role === "discovery") {
              const candidates = yield* seedCandidatePair(task, tools, store);
              return completed({
                role: "discovery",
                candidates,
                reviewedPaths: ["app.ts"],
                unreviewedPaths: [],
              });
            }
            const candidates = decodeTriageCandidates((yield* input.context(task)).candidates);
            if (task.role === "investigation" || task.role === "challenge") {
              expect(candidates).toHaveLength(1);
              const candidate = candidates[0]!;
              const gate = task.role === "investigation" ? investigations : challenges;
              entered.push(`${task.role}:${candidate.id}`);
              gate.count++;
              if (gate.count === 2) yield* Deferred.succeed(gate.both, undefined);
              yield* Deferred.await(gate.both);
              return completed(
                task.role === "investigation"
                  ? {
                      role: "investigation",
                      findingId: candidate.id,
                      requirementIds: [],
                      sourceArtifactIds: candidate.sourceArtifactIds,
                      checkRequests: [],
                      assumptions: [],
                      conflicts: [],
                    }
                  : { role: "challenge", findingId: candidate.id, objections: [] },
              );
            }
            return completed({
              role: "reporting",
              narrative: "Both concurrent candidate chains completed.",
              findingIds: candidates.map((candidate) => candidate.id),
              observationIds: [],
            });
          }),
      });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, "parallel-candidate-chains"),
        );
        yield* test.run(test.service.drain());
        // Each investigation waits for the other before returning, so no challenge can start first.
        expect(entered.slice(0, 2).every((entry) => entry.startsWith("investigation:"))).toBe(true);
        expect(entered.slice(2, 4).every((entry) => entry.startsWith("challenge:"))).toBe(true);
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("completed");
        expect(
          (yield* test.run(test.rig.store.listDecisions(job.id))).map(
            (decision) => decision.findingId,
          ),
        ).toEqual(["parallel-candidate-one", "parallel-candidate-two"]);
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(
          events.filter(
            (event) => event.type === "task.completed" && event.payload.role === "investigation",
          ),
        ).toHaveLength(2);
        expect(
          events.filter(
            (event) => event.type === "task.completed" && event.payload.role === "challenge",
          ),
        ).toHaveLength(2);
        expect(test.calls()).toBe(6);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("concurrent_candidate_chains_never_exceed_the_shared_request_limit", () =>
    Effect.gen(function* () {
      const test = yield* setup({
        dispatch: (task, tools, input, _signal, store) =>
          Effect.gen(function* () {
            yield* store.reserveRequest(task, "responses-request");
            const completed = (artifact: C.RoleArtifact) => ({
              status: "completed" as const,
              artifact,
              actualConnectionId: task.route.connectionId,
              actualModel: "observed-model",
              usage: { controllableRequests: 1 },
              remoteStop: "confirmed" as const,
            });
            if (task.role === "discovery") {
              const candidates = yield* seedCandidatePair(task, tools, store);
              return completed({
                role: "discovery",
                candidates,
                reviewedPaths: ["app.ts"],
                unreviewedPaths: [],
              });
            }
            const candidates = decodeTriageCandidates((yield* input.context(task)).candidates);
            if (task.role === "investigation") {
              const candidate = candidates[0]!;
              return completed({
                role: "investigation",
                findingId: candidate.id,
                requirementIds: [],
                sourceArtifactIds: candidate.sourceArtifactIds,
                checkRequests: [],
                assumptions: [],
                conflicts: [],
              });
            }
            if (task.role === "challenge") {
              const candidate = candidates[0]!;
              return completed({ role: "challenge", findingId: candidate.id, objections: [] });
            }
            return completed({
              role: "reporting",
              narrative: "The limited review still reports what it recorded.",
              findingIds: candidates.map((candidate) => candidate.id),
              observationIds: [],
            });
          }),
      });
      try {
        const job = yield* test.run(
          test.service.create(
            {
              ...test.input,
              limits: { ...test.profile.limits, modelRequests: 4 },
            },
            principal,
            "parallel-request-limit",
          ),
        );
        yield* test.run(test.service.drain());
        const events = yield* test.run(test.rig.store.events(job.id));
        // Discovery and both investigations fit. Only one concurrent challenge can reserve the last
        // request; the other is limited rather than overshooting the aggregate ceiling.
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(4);
        // The losing chain may notice the empty budget before or after it registers a challenge
        // task; either way the review records one challenge as limited and the other completes.
        expect(
          events.filter(
            (event) =>
              event.type === "review.limited" &&
              event.payload.role === "challenge" &&
              event.payload.code === "REQUEST_LIMIT",
          ),
        ).toHaveLength(1);
        expect(
          events.filter(
            (event) => event.type === "task.completed" && event.payload.role === "challenge",
          ),
        ).toHaveLength(1);
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
        const report = JSON.parse(
          (yield* test.run(test.service.export(job.id, principal, "json"))).content,
        );
        expect(
          (report.missingWork as string[]).some((item) => item.includes("challenge for")),
        ).toBe(true);
        expect(test.calls()).toBe(events.filter((event) => event.type === "task.dispatch").length);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  // Re-enable with MAX_CONCURRENT_CANDIDATE_CHAINS > 1 after the SQLite lock under overlap is fixed.
  it.live.skip("concurrent_chains_still_hold_the_reporting_reserve", () =>
    Effect.gen(function* () {
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      const started = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      let investigations = 0;
      const test = yield* setup({
        dispatch: (task, tools, input, _signal, store) =>
          Effect.gen(function* () {
            yield* store.reserveRequest(task, "responses-request");
            const completed = (artifact: C.RoleArtifact) => ({
              status: "completed" as const,
              artifact,
              actualConnectionId: task.route.connectionId,
              actualModel: "observed-model",
              usage: { controllableRequests: 1 },
              remoteStop: "confirmed" as const,
            });
            if (task.role === "discovery") {
              const candidates = yield* seedCandidatePair(task, tools, store);
              return completed({
                role: "discovery",
                candidates,
                reviewedPaths: ["app.ts"],
                unreviewedPaths: [],
              });
            }
            const candidates = decodeTriageCandidates((yield* input.context(task)).candidates);
            if (task.role === "investigation") {
              const candidate = candidates[0]!;
              investigations++;
              if (investigations === 2) yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
              return completed({
                role: "investigation",
                findingId: candidate.id,
                requirementIds: [],
                sourceArtifactIds: candidate.sourceArtifactIds,
                checkRequests: [],
                assumptions: [],
                conflicts: [],
              });
            }
            if (task.role === "challenge") {
              const candidate = candidates[0]!;
              return completed({ role: "challenge", findingId: candidate.id, objections: [] });
            }
            return completed({
              role: "reporting",
              narrative: "The reporting reserve stayed available.",
              findingIds: candidates.map((candidate) => candidate.id),
              observationIds: [],
            });
          }),
      });
      try {
        const job = yield* test.run(
          test.service.create(
            {
              ...test.input,
              limits: {
                ...test.profile.limits,
                jobMs: 300000,
                taskMs: 200000,
                preparationMs: 30000,
              },
            },
            principal,
            "parallel-reporting-reserve",
          ),
        );
        yield* test.run(Deferred.await(started));
        // Both chains already began. Advancing the shared clock leaves less than one minimum round
        // before the reporting reserve, so challenge must stop while reporting still runs.
        now += 120000;
        yield* test.run(Deferred.succeed(release, undefined));
        yield* test.run(test.service.drain());
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(
          events.filter(
            (event) => event.type === "task.dispatch" && event.payload.role === "challenge",
          ),
        ).toHaveLength(0);
        expect(
          events.filter(
            (event) =>
              event.type === "review.limited" && event.payload.code === "REPORTING_RESERVE_HELD",
          ),
        ).toHaveLength(2);
        expect(
          events.some(
            (event) => event.type === "task.completed" && event.payload.role === "reporting",
          ),
        ).toBe(true);
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
      } finally {
        clock.mockRestore();
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  // Re-enable with MAX_CONCURRENT_CANDIDATE_CHAINS > 1 after the SQLite lock under overlap is fixed.
  it.live.skip("an_uncertain_candidate_chain_does_not_corrupt_the_other", () =>
    Effect.gen(function* () {
      const both = Deferred.makeUnsafe<void>();
      let investigations = 0;
      const test = yield* setup({
        dispatch: (task, tools, input, _signal, store) =>
          Effect.gen(function* () {
            yield* store.reserveRequest(task, "responses-request");
            const completed = (artifact: C.RoleArtifact) => ({
              status: "completed" as const,
              artifact,
              actualConnectionId: task.route.connectionId,
              actualModel: "observed-model",
              usage: { controllableRequests: 1 },
              remoteStop: "confirmed" as const,
            });
            if (task.role === "discovery") {
              const candidates = yield* seedCandidatePair(task, tools, store);
              return completed({
                role: "discovery",
                candidates,
                reviewedPaths: ["app.ts"],
                unreviewedPaths: [],
              });
            }
            const candidates = decodeTriageCandidates((yield* input.context(task)).candidates);
            if (task.role === "investigation") {
              const candidate = candidates[0]!;
              investigations++;
              if (investigations === 2) yield* Deferred.succeed(both, undefined);
              yield* Deferred.await(both);
              if (candidate.line === 1)
                return {
                  status: "uncertain" as const,
                  artifact: null,
                  actualConnectionId: task.route.connectionId,
                  actualModel: "observed-model",
                  usage: { controllableRequests: 1 },
                  remoteStop: "unknown" as const,
                };
              return completed({
                role: "investigation",
                findingId: candidate.id,
                requirementIds: [],
                sourceArtifactIds: candidate.sourceArtifactIds,
                checkRequests: [],
                assumptions: [],
                conflicts: [],
              });
            }
            if (task.role === "challenge") {
              const candidate = candidates[0]!;
              return completed({ role: "challenge", findingId: candidate.id, objections: [] });
            }
            return completed({
              role: "reporting",
              narrative: "The surviving candidate chain still reports.",
              findingIds: candidates.map((candidate) => candidate.id),
              observationIds: [],
            });
          }),
      });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, "parallel-uncertain-chain"),
        );
        yield* test.run(test.service.drain());
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(
          events.filter(
            (event) =>
              event.type === "task.limited" &&
              event.payload.role === "investigation" &&
              event.payload.code === "UNCERTAIN_DISPATCH",
          ),
        ).toHaveLength(1);
        const survivor = events.find(
          (event) => event.type === "task.completed" && event.payload.role === "investigation",
        );
        expect(survivor).toBeDefined();
        const artifact = yield* test.run(
          test.rig.store.getArtifact(decodeArtifactId(String(survivor!.payload.artifactId))),
        );
        expect(artifact?.content).toMatchObject({
          role: "investigation",
          findingId: "parallel-candidate-two",
        });
        expect(yield* test.run(test.rig.store.listDecisions(job.id))).toHaveLength(2);
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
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
        const inspected = yield* test.run(test.service.inspect(job.id, principal));
        expect(inspected.state).toBe("partial");
        expect(inspected.partialReason?.kind).toBe("work_incomplete");
        expect(inspected.partialReason?.codes).toContain("RUNNER_INCOMPLETE");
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
        const inspected = yield* test.run(test.service.inspect(job.id, principal));
        expect(inspected.state).toBe("partial");
        expect(inspected.partialReason?.kind).toBe("coverage_gaps_only");
        expect(inspected.partialReason?.codes).toContain("UNREVIEWED_SCOPE");
        const report = JSON.parse(
          (yield* test.run(test.service.export(job.id, principal, "json"))).content,
        );
        expect(report.partialReason.kind).toBe("coverage_gaps_only");
        expect(report.partialReason.codes).toContain("UNREVIEWED_SCOPE");
        expect(report.state).toBe("partial");
        expect(report.scope.unreviewedPaths).toContain("app.ts");
        expect(
          (yield* test.run(test.service.export(job.id, principal, "markdown"))).content,
        ).toContain("Partial: all review steps finished; coverage gaps disclosed below.");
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
  it.live.each([undefined, true, false])(
    "automatic protection mode %s controls specialized work after ordinary check registration",
    (automaticTestProtection) =>
      Effect.gen(function* () {
        const test = yield* setup({
          profile: (profile) =>
            automaticTestProtection === undefined
              ? profile
              : { ...profile, automaticTestProtection },
          candidateType: "test_protection_loss",
          candidateRequirementIds: ["R1"],
          requirements: [protectionRequirement],
          requirementVerification: continuingVerification,
          investigationVariant: true,
          protectionTestPath: "test/app.test.ts",
          workerMode: "protection",
          protection: true,
        });
        try {
          const job = yield* test.run(
            test.service.create(test.input, principal, "protection-flow"),
          );
          yield* test.run(test.service.drain());
          const candidate = (yield* test.run(test.rig.store.listCandidates(job.id)))[0]!;
          const artifact = yield* test.run(
            test.rig.store.getArtifact(
              ProtectionInvestigator.assessmentArtifactId(job.id, candidate.id),
            ),
          );
          const events = yield* test.run(test.rig.store.events(job.id));
          expect(job.profile.limits).toEqual(test.profile.limits);
          expect(
            events
              .filter((event) => event.type === "task.dispatch")
              .map((event) => event.payload.role),
          ).toEqual(["discovery", "investigation", "challenge"]);
          // This legacy worker fixture supplies tests-only result objects. Evidence admission
          // rejects those before challenge/reporting, independently of the automatic setting.
          expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(3);
          expect(test.calls()).toBe(3);
          if (automaticTestProtection === false) {
            expect(artifact).toBeNull();
            expect(events.some((event) => event.type === "finding.protection")).toBe(false);
            expect(events.filter((event) => event.type === "check.requested")).toHaveLength(1);
            const artifacts = yield* Effect.promise(() =>
              test.rig.run(
                Effect.flatMap(
                  SqlClient.SqlClient,
                  (sql) =>
                    sql<{
                      count: number;
                    }>`SELECT COUNT(*) AS count FROM review_artifacts WHERE review_id = ${job.id} AND json_extract(body, '$.kind') IN ('test-intervention', 'test-intervention-patch', 'production-variant', 'protection-assessment')`,
                ),
              ),
            );
            expect(artifacts[0]!.count).toBe(0);
          } else {
            expect(artifact?.kind).toBe("protection-assessment");
            const assessment = decodeFixtureProtectionAssessment(artifact!.content);
            expect(assessment.kind).toBe("current_defect");
            expect(assessment.observationIds).toHaveLength(1);
            expect(assessment.interventionArtifactIds).toHaveLength(1);
            expect(assessment.limitations.join(" ")).toContain("minimality");
            expect(
              events.filter((event) => event.type === "check.requested").length,
            ).toBeGreaterThan(1);
            expect(
              events.some(
                (event) =>
                  event.type === "finding.protection" && event.payload.kind === "current_defect",
              ),
            ).toBe(true);
          }
        } finally {
          yield* test.dispose();
        }
      }).pipe(Effect.scoped),
  );
  it.live.each([undefined, true, false])(
    "automatic protection mode %s retains all ordinary roles and model accounting",
    (automaticTestProtection) =>
      Effect.gen(function* () {
        const test = yield* setup({
          profile: (profile) =>
            automaticTestProtection === undefined
              ? profile
              : { ...profile, automaticTestProtection },
          candidateType: "test_protection_loss",
          protection: true,
        });
        try {
          const job = yield* test.run(
            test.service.create(test.input, principal, "ordinary-protection-mode"),
          );
          yield* test.run(test.service.drain());
          const events = yield* test.run(test.rig.store.events(job.id));
          expect(
            events
              .filter((event) => event.type === "task.completed")
              .map((event) => event.payload.role),
          ).toEqual(["discovery", "investigation", "challenge", "reporting"]);
          expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(4);
          expect(test.calls()).toBe(4);
          expect(job.profile.limits).toEqual(test.profile.limits);
          expect(events.filter((event) => event.type === "check.requested")).toHaveLength(0);
          expect(events.some((event) => event.type === "finding.protection")).toBe(
            automaticTestProtection !== false,
          );
        } finally {
          yield* test.dispose();
        }
      }).pipe(Effect.scoped),
  );
  it.live.each([false, true])(
    "specialist_respects_remaining_review_limits reporting reserve=%s",
    (reportingReserve) =>
      Effect.gen(function* () {
        let now = Date.now();
        const startedAt = now;
        const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
        const seen: C.ReviewLimits[] = [];
        const worker: ProtectionInvestigator.ProtectionWorker["Service"] = {
          run: (input, remaining) =>
            Effect.sync(() => {
              seen.push(remaining);
              if (reportingReserve) now += remaining.jobMs + 1;
              return {
                observation: decodeFixtureCheckObservation({
                  id: `observation-${input.checkId}`,
                  request: {
                    taskId: input.taskId,
                    snapshotId: input.snapshotId,
                    checkId: input.checkId,
                    sourceArtifactId: input.testArtifactId,
                    variantArtifactId: input.interventionArtifactId,
                    assertionRequirementIds: input.assertionRequirementIds,
                    profile: "vitest",
                    targetId: null,
                  },
                  outcome: "setup_failed",
                  exitCode: null,
                  resultArtifactId: null,
                  environmentDigest: "fixture-environment",
                  truncated: false,
                }),
                tests: Result.emptyDetails(),
                productionDigest: "fixture-production-digest",
              } satisfies ProtectionInvestigator.ProtectionObservation;
            }),
        };
        const holder: {
          store: Store.ReviewStore["Service"] | null;
          reviewId: C.ReviewId | null;
        } = { store: null, reviewId: null };
        const edits: ProtectionInvestigator.RecordedTestEdits["Service"] = {
          list: (_candidate, snapshotId) =>
            Effect.gen(function* () {
              const store = holder.store;
              const reviewId = holder.reviewId;
              if (!store || !reviewId) return [];
              const snapshot = yield* store.getSnapshot(snapshotId);
              if (!snapshot) return [];
              const productionDigest = TestIntervention.productionDigest(snapshot);
              const recorded: ProtectionInvestigator.RecordedTestEdit[] = [];
              for (let index = 0; index < 20; index++) {
                const patch = {
                  version: 1 as const,
                  productionDigest,
                  changes: [
                    {
                      path: "test/app.test.ts",
                      text: `test('old ${index}', () => expect(${index}).toBe(true));\n`,
                    },
                  ],
                };
                const patchId = C.ArtifactId.make(`fixture-protection-patch-${reviewId}-${index}`);
                yield* store.putArtifact({
                  id: patchId,
                  reviewId,
                  snapshotId,
                  kind: "test-intervention-patch",
                  content: decodeFixtureJsonObject(patch),
                  digest: Result.digest(Result.canonicalJson(patch)),
                });
                recorded.push({
                  patchArtifactId: patchId,
                  testArtifactId: C.ArtifactId.make("fixture-test-source"),
                  witnessArtifactId: null,
                  productionVariantArtifactIds: [],
                });
              }
              return recorded;
            }),
        };
        const ledger = reportingReserve ? yield* makeSecurityLedger() : undefined;
        const test = yield* setup({
          ...(reportingReserve
            ? {
                profile: (profile) => ({
                  ...profile,
                  securityMethod: "adapted",
                  limits: { ...profile.limits, jobMs: 20000 },
                }),
                security: securityPlan(),
                ...(ledger === undefined ? {} : { ledger }),
              }
            : {}),
          candidateType: "test_protection_loss",
          candidateRequirementIds: ["R1"],
          requirements: [protectionRequirement],
          requirementVerification: continuingVerification,
          protectionTestPath: "test/app.test.ts",
          protection: { worker, edits },
        });
        holder.store = test.rig.store;
        try {
          const job = yield* test.run(
            test.service.create(test.input, principal, "protection-limits"),
          );
          holder.reviewId = job.id;
          yield* test.run(test.service.drain());
          expect(seen.length).toBe(reportingReserve ? 1 : 8);
          if (reportingReserve) {
            const events = yield* test.run(test.rig.store.events(job.id));
            const planned = events.find((event) => event.type === "security.planned")!;
            expect(seen[0]!.jobMs).toBe(
              (planned.payload.reporting as { cutoff: number }).cutoff - startedAt,
            );
            expect(
              events.some(
                (event) => event.type === "task.completed" && event.payload.role === "reporting",
              ),
            ).toBe(true);
          }
          expect(seen.every((limits) => limits.interventionsPerCandidate <= 8)).toBe(true);
          expect(seen.every((limits) => limits.jobMs <= test.profile.limits.jobMs)).toBe(true);
          const candidate = (yield* test.run(test.rig.store.listCandidates(job.id)))[0]!;
          const artifact = yield* test.run(
            test.rig.store.getArtifact(
              ProtectionInvestigator.assessmentArtifactId(job.id, candidate.id),
            ),
          );
          const assessment = decodeFixtureProtectionAssessment(artifact!.content);
          expect(assessment.kind).toBe("inconclusive");
        } finally {
          yield* test.dispose();
          clock.mockRestore();
        }
      }).pipe(Effect.scoped),
  );
  it.live("specialist_exhaustion_is_inconclusive_with_limitation", () =>
    Effect.gen(function* () {
      const test = yield* setup({
        candidateType: "test_protection_loss",
        candidateRequirementIds: ["R1"],
        requirements: [protectionRequirement],
        requirementVerification: continuingVerification,
        investigationVariant: true,
        protectionTestPath: "test/app.test.ts",
        workerMode: "protection",
        protection: true,
        profile: (base) => ({
          ...base,
          limits: { ...base.limits, interventionsPerCandidate: 1 },
        }),
      });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, "protection-exhausted"),
        );
        yield* test.run(test.service.drain());
        const candidate = (yield* test.run(test.rig.store.listCandidates(job.id)))[0]!;
        const artifact = yield* test.run(
          test.rig.store.getArtifact(
            ProtectionInvestigator.assessmentArtifactId(job.id, candidate.id),
          ),
        );
        const assessment = decodeFixtureProtectionAssessment(artifact!.content);
        expect(assessment.kind).toBe("inconclusive");
        expect(assessment.limitations.join(" ")).toContain("intervention limit is exhausted");
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(events.filter((event) => event.type === "check.requested")).toHaveLength(1);
      } finally {
        yield* test.dispose();
      }
    }).pipe(Effect.scoped),
  );
  it.live("reviews_without_protection_candidates_are_unchanged", () =>
    Effect.gen(function* () {
      const test = yield* setup({
        protection: {
          worker: { run: () => Effect.die("The specialist must not run.") },
          edits: { list: () => Effect.die("The specialist must not list edits.") },
        },
      });
      try {
        const job = yield* test.run(test.service.create(test.input, principal, "no-protection"));
        yield* test.run(test.service.drain());
        const candidate = (yield* test.run(test.rig.store.listCandidates(job.id)))[0]!;
        expect(
          yield* test.run(
            test.rig.store.getArtifact(
              ProtectionInvestigator.assessmentArtifactId(job.id, candidate.id),
            ),
          ),
        ).toBeNull();
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(events.some((event) => event.type === "finding.protection")).toBe(false);
        expect(events.some((event) => event.type === "check.requested")).toBe(false);
        expect((yield* test.run(test.rig.store.listDecisions(job.id)))[0]).toMatchObject({
          evidenceState: "Supported by source evidence",
        });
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
  it.effect.each([
    [
      "discovery",
      "Each discovery candidate must exactly match one returned by finding.submit for this task.",
    ],
    [
      "investigation",
      "The output findingId must equal the focused finding id recorded for this task.",
    ],
    [
      "challenge",
      "The semanticAssessment must restate the focused candidate's claim, conditions, and expected text exactly.",
    ],
  ] as const)(
    "engine repair for %s carries the fixed validator reason and completes",
    ([role, reason]) =>
      Effect.gen(function* () {
        const test = yield* setup({ recordedMistake: { role, reason } });
        try {
          const job = yield* test.run(
            test.service.create(test.input, principal, `repair-reason-${role}`),
          );
          yield* test.run(test.service.drain());
          expect(test.repairTasks()).toHaveLength(1);
          const repair = test.repairTasks()[0]!;
          expect(repair.role).toBe(role);
          expect(repair.repairReason).toBe(reason);
          expect(test.repairInstructions()[0]?.text).toContain(reason);
          expect(
            (yield* test.run(test.rig.store.events(job.id))).some(
              (event) => event.type === "task.completed" && event.payload.taskId === repair.id,
            ),
          ).toBe(true);
          expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe(
            "completed",
          );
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

it.effect.each(["cancel", "deadline"] as const)(
  "persisted capability binding paused before dispatch lets %s win with zero effects",
  (cause) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<C.RoleTask>();
      const release = yield* Deferred.make<void>();
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const test = yield* nativeSetup({
          afterCapabilityBind: (task) =>
            Deferred.succeed(entered, task).pipe(Effect.andThen(Deferred.await(release))),
        });
        const job = yield* test.service.create(test.input, principal, `bind-${cause}`);
        const task = yield* Deferred.await(entered);
        expect(
          yield* test.capabilityStore.getAttemptBinding(`model-attempt-${task.id}`),
        ).toMatchObject({ taskId: task.id, inspection: { status: "unverified", checkedAt: null } });
        if (cause === "cancel")
          yield* test.service.cancel(job.id, principal, "cancel at binding milestone");
        else now = Date.parse((yield* test.store.events(job.id))[0]!.at) + 900001;
        yield* Deferred.succeed(release, undefined);
        yield* test.service.drain();
        const events = yield* test.store.events(job.id);
        expect(
          events.filter((event) =>
            ["task.dispatch", "model.request-reserved", "check.requested"].includes(event.type),
          ),
        ).toEqual([]);
        expect(
          (yield* test.store.listDispatches(job.id)).filter(
            (dispatch) =>
              events.find((event) => event.sequence === dispatch.sequence)?.type ===
              "task.dispatch",
          ),
        ).toEqual([]);
        expect(test.sessions).toEqual([]);
        expect((yield* test.store.listAttempts(job.id))[0]?.state).toBe("planned");
        expect((yield* test.service.inspect(job.id, principal)).state).toBe(
          cause === "cancel" ? "cancelled" : "partial",
        );
        yield* test.dispose();
      } finally {
        clock.mockRestore();
      }
    }),
);
it.effect("actual capability insertion failure prevents intent reservation runner and checks", () =>
  Effect.gen(function* () {
    const test = yield* nativeSetup({ failCapabilityInsert: true });
    const job = yield* test.service.create(test.input, principal, "bind-storage-failure");
    yield* test.service.drain();
    const events = yield* test.store.events(job.id);
    expect(
      events.filter((event) =>
        ["task.dispatch", "model.request-reserved", "check.requested"].includes(event.type),
      ),
    ).toEqual([]);
    expect(test.sessions).toEqual([]);
    const attempts = yield* test.store.listAttempts(job.id);
    expect(attempts.length).toBeGreaterThan(0);
    for (const attempt of attempts) {
      expect(attempt.state).toBe("planned");
      expect(yield* test.capabilityStore.getAttemptBinding(attempt.id)).toBeNull();
    }
    expect((yield* test.service.inspect(job.id, principal)).state).toBe("partial");
    yield* test.dispose();
  }),
);

it.effect("held non-expired repair binding retains the original absolute deadline", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let discoveryBindings = 0;
    let discoverySessions = 0;
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    try {
      const test = yield* nativeSetup({
        afterCapabilityBind: (task) =>
          task.role === "discovery" && ++discoveryBindings === 2
            ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void,
        onSession: (rig, task) =>
          rig
            .emit(
              NativeRig.resultEvent({
                result: JSON.stringify(
                  task.role === "discovery" && ++discoverySessions === 1
                    ? {
                        role: "reporting",
                        narrative: "wrong role",
                        findingIds: [],
                        observationIds: [],
                      }
                    : task.role === "discovery"
                      ? {
                          role: "discovery",
                          candidates: [],
                          reviewedPaths: ["app.ts"],
                          unreviewedPaths: [],
                        }
                      : {
                          role: "reporting",
                          narrative: "recorded",
                          findingIds: [],
                          observationIds: [],
                        },
                ),
              }),
            )
            .pipe(Effect.asVoid),
      });
      const job = yield* test.service.create(test.input, principal, "held-repair-binding");
      yield* Deferred.await(entered);
      const first = (yield* test.store.events(job.id)).find(
        (event) => event.type === "task.dispatch",
      )!;
      const initial = (yield* test.store.listTasks(job.id)).find(
        (task) => task.id === first.payload.taskId,
      )!;
      vi.setSystemTime(now + 60000);
      yield* Deferred.succeed(release, undefined);
      yield* test.service.drain();
      const repair = (yield* test.store.events(job.id)).find(
        (event) => event.type === "task.dispatch" && event.payload.purpose === "repair",
      )!;
      expect(Date.parse(repair.at)).toBe(now + 60000);
      expect(repair.payload.deadline).toBe(Date.parse(first.at) + initial.remaining.taskMs);
      expect(repair.payload.deadline).toBeGreaterThan(Date.parse(repair.at));
      yield* test.dispose();
    } finally {
      vi.useRealTimers();
    }
  }),
);

it.effect(
  "held repair stops at its inherited cutoff before the saved duration and retains owned settlement",
  () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const repairStarted = yield* Deferred.make<void>();
      let discoveryBindings = 0;
      let discoverySessions = 0;
      vi.useFakeTimers({ toFake: ["Date"] });
      const now = Date.now();
      try {
        const test = yield* nativeSetup({
          afterCapabilityBind: (task) =>
            task.role === "discovery" && ++discoveryBindings === 2
              ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
              : Effect.void,
          onSession: (rig, task) =>
            task.role === "discovery" && ++discoverySessions === 1
              ? rig
                  .emit(
                    NativeRig.resultEvent({
                      result: JSON.stringify({
                        role: "reporting",
                        narrative: "wrong role",
                        findingIds: [],
                        observationIds: [],
                      }),
                    }),
                  )
                  .pipe(Effect.asVoid)
              : Deferred.succeed(repairStarted, undefined).pipe(Effect.asVoid),
        });
        const job = yield* test.service.create(test.input, principal, "held-repair-cutoff");
        yield* Deferred.await(entered);
        vi.setSystemTime(now + 60000);
        yield* Deferred.succeed(release, undefined);
        yield* Deferred.await(repairStarted);
        expect(test.sessions[1]!.task.remaining.taskMs).toBe(300000);
        yield* TestClock.adjust("4 minutes");
        yield* test.service.drain();
        const events = yield* test.store.events(job.id);
        expect(
          events
            .filter((event) => event.type === "task.dispatch")
            .map((event) => event.payload.purpose),
        ).toEqual(["initial", "repair"]);
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(2);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.limited",
            payload: expect.objectContaining({ code: "DISPATCHED_TIME_LIMIT" }),
          }),
        );
        expect(
          (yield* test.store.listAttempts(job.id)).find(
            (attempt) => attempt.taskId === test.sessions[1]!.task.id,
          ),
        ).toMatchObject({
          state: "cancelled",
          remoteStop: "unknown",
          native: { localStop: "confirmed-owned-resources", childExited: true, toolsSettled: true },
        });
        expect((yield* test.service.inspect(job.id, principal)).state).toBe("partial");
        yield* test.dispose();
      } finally {
        vi.useRealTimers();
      }
    }),
);

const runT3 = (
  script: (task: C.RoleTask, call: number) => T3Behavior,
  options: { modelRequests?: number } = {},
) =>
  Effect.gen(function* () {
    const test = yield* nativeSetup({ t3: script, ...options });
    const job = yield* test.service.create(test.input, principal, "t3-stall");
    yield* test.service.drain();
    const events = yield* test.store.events(job.id);
    const dispatched = (role: C.ReviewRole) =>
      events
        .filter((event) => event.type === "task.dispatch" && event.payload.role === role)
        .map((event) => event.payload.purpose);
    const state = (yield* test.service.inspect(job.id, principal)).state;
    yield* test.dispose();
    return { events, dispatched, state };
  });

describe("stalled provider call retry", () => {
  it.effect("retries a confirmed stalled challenge once and then completes", () =>
    Effect.gen(function* () {
      const run = yield* runT3((task, call) =>
        task.role === "challenge" && call === 1 ? "stall" : "complete",
      );
      expect(run.dispatched("challenge")).toEqual(["initial", "retry"]);
      expect(run.dispatched("reporting")).toEqual(["initial"]);
      expect(run.events).toContainEqual(
        expect.objectContaining({
          type: "task.limited",
          payload: expect.objectContaining({ code: "DISPATCHED_TIME_LIMIT", role: "challenge" }),
        }),
      );
      expect(run.state).toBe("completed");
    }),
  );
  it.effect("does not retry twice and ends partial with the limitation recorded", () =>
    Effect.gen(function* () {
      const run = yield* runT3((task) => (task.role === "challenge" ? "stall" : "complete"));
      expect(run.dispatched("challenge")).toEqual(["initial", "retry"]);
      expect(
        run.events.filter(
          (event) =>
            event.type === "task.limited" && event.payload.code === "DISPATCHED_TIME_LIMIT",
        ),
      ).toHaveLength(2);
      expect(run.state).toBe("partial");
    }),
  );
  it.effect.each(["stall-with-output", "stall-unconfirmed", "fail-other"] as const)(
    "does not retry for %s",
    (behavior) =>
      Effect.gen(function* () {
        const run = yield* runT3((task) => (task.role === "challenge" ? behavior : "complete"));
        expect(run.dispatched("challenge")).toEqual(["initial"]);
        expect(run.dispatched("reporting")).toEqual([]);
        expect(run.state).toBe(behavior === "stall-unconfirmed" ? "interrupted" : "partial");
      }),
  );
  it.effect("does not run a retry the request budget cannot fund", () =>
    Effect.gen(function* () {
      const run = yield* runT3(
        (task, call) => (task.role === "challenge" && call === 1 ? "stall" : "complete"),
        { modelRequests: 3 },
      );
      expect(run.dispatched("challenge")).toEqual(["initial"]);
      expect(run.events.filter((event) => event.type === "model.request-reserved")).toHaveLength(3);
      // The unfundable retry is never started; the stalled call's own limit stays on record.
      expect(run.events).toContainEqual(
        expect.objectContaining({
          type: "task.limited",
          payload: expect.objectContaining({ role: "challenge", code: "DISPATCHED_TIME_LIMIT" }),
        }),
      );
      expect(run.state).toBe("partial");
    }),
  );
});

it.effect(
  "invalid unauthorized and foreign cancellation cannot stop an active original attempt",
  () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const test = yield* nativeSetup({
        afterCapabilityBind: () =>
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      });
      try {
        const job = yield* test.service.create(test.input, principal, "cancel-authority-negatives");
        yield* Deferred.await(entered);
        const before = yield* test.store.events(job.id);
        const requests: ReadonlyArray<{
          id: C.ReviewId;
          principal: C.ReviewPrincipal;
          reason: string;
          code: string;
        }> = [
          {
            id: job.id,
            principal: { ...principal, scopes: ["read"] },
            reason: "stop",
            code: "FORBIDDEN",
          },
          {
            id: job.id,
            principal: { ...principal, repositories: ["foreign"] },
            reason: "stop",
            code: "FORBIDDEN",
          },
          { id: job.id, principal, reason: "   ", code: "INVALID_INPUT" },
          { id: job.id, principal, reason: "x".repeat(8193), code: "INVALID_INPUT" },
          { id: "" as C.ReviewId, principal, reason: "stop", code: "INVALID_INPUT" },
          { id: job.id, principal: { ...principal, id: "" }, reason: "stop", code: "FORBIDDEN" },
          {
            id: job.id,
            principal: { ...principal, scopes: "cancel" } as unknown as C.ReviewPrincipal,
            reason: "stop",
            code: "INVALID_INPUT",
          },
          { id: C.ReviewId.make("foreign-review"), principal, reason: "stop", code: "NOT_FOUND" },
        ];
        for (const request of requests) {
          expect(
            (yield* Effect.flip(test.service.cancel(request.id, request.principal, request.reason)))
              .code,
          ).toBe(request.code);
          expect((yield* test.store.get(job.id))?.cancellationReason).toBeNull();
          expect(yield* test.store.events(job.id)).toEqual(before);
        }
        yield* Deferred.succeed(release, undefined);
        yield* test.service.drain();
        expect(test.sessions.map(({ task }) => task.role)).toEqual(["discovery", "reporting"]);
        expect((yield* test.service.inspect(job.id, principal)).state).toBe("completed");
        expect(
          (yield* test.store.events(job.id)).filter(
            (event) => event.type === "model.request-reserved",
          ),
        ).toHaveLength(2);
        const completedEvents = yield* test.store.events(job.id);
        const reportId = decodeArtifactId(`review-report-${job.id}`);
        const originalReport = yield* test.store.getArtifact(reportId);
        expect(originalReport).not.toBeNull();
        expect((yield* test.service.cancel(job.id, principal, "already completed")).state).toBe(
          "completed",
        );
        expect(yield* test.store.events(job.id)).toEqual(completedEvents);
        expect(yield* test.store.getArtifact(reportId)).toEqual(originalReport);
      } finally {
        yield* Deferred.succeed(release, undefined);
        yield* test.dispose();
      }
    }),
);

it.effect.each(["initial", "repair"] as const)(
  "fix1 direct %s cannot complete after final validation crosses its original cutoff",
  (purpose) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<C.RoleTask>();
      const release = yield* Deferred.make<void>();
      vi.useFakeTimers({ toFake: ["Date"] });
      const test = yield* setup({
        ...(purpose === "repair" ? { behavior: "repair-once" as const } : {}),
        onFinalValidation: (task) =>
          task.role === "discovery"
            ? Deferred.succeed(entered, task).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void,
      });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, `fix1-late-${purpose}`),
        );
        const task = yield* Deferred.await(entered);
        const intent = (yield* test.run(test.rig.store.events(job.id))).find(
          (event) => event.type === "task.dispatch" && event.payload.taskId === task.id,
        )!;
        expect(intent.payload.purpose).toBe(purpose);
        const deadline = intent.payload.deadline as number;
        expect(Date.now()).toBeLessThan(deadline);
        vi.setSystemTime(deadline + 1);
        yield* TestClock.adjust(task.remaining.taskMs + 1);
        yield* Deferred.succeed(release, undefined);
        yield* test.run(test.service.drain());
        expect(
          yield* test.run(test.rig.store.getArtifact(decodeArtifactId(`role-output-${task.id}`))),
        ).toBeNull();
        expect(
          (yield* test.run(test.rig.store.listAttempts(job.id))).find(
            (attempt) => attempt.taskId === task.id,
          )?.state,
        ).not.toBe("completed");
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(
          events.filter(
            (event) => event.type === "task.completed" && event.payload.taskId === task.id,
          ),
        ).toEqual([]);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.limited",
            payload: expect.objectContaining({ taskId: task.id, code: "TIME_LIMIT" }),
          }),
        );
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(
          purpose === "repair" ? 24 : 1,
        );
      } finally {
        yield* Deferred.succeed(release, undefined);
        yield* test.dispose();
        vi.useRealTimers();
      }
    }),
);
it.effect("fix1 cancellation write reconciles an owner that finishes while the write is held", () =>
  Effect.gen(function* () {
    const completed = yield* Deferred.make<void>();
    const commit = yield* Deferred.make<void>();
    const writeEntered = yield* Deferred.make<void>();
    const writeRelease = yield* Deferred.make<void>();
    const test = yield* nativeSetup({
      onCompletionCommit: () =>
        Deferred.succeed(completed, undefined).pipe(Effect.andThen(Deferred.await(commit))),
      onCancellationWrite: () =>
        Deferred.succeed(writeEntered, undefined).pipe(
          Effect.andThen(Deferred.await(writeRelease)),
        ),
      beforeReport: () => Deferred.await(writeEntered),
    });
    try {
      const job = yield* test.service.create(test.input, principal, "fix1-cancel-write-finish");
      yield* Deferred.await(completed);
      const cancelling = yield* Effect.forkChild(
        test.service.cancel(job.id, principal, "stop at finalization handoff"),
      );
      yield* Deferred.succeed(commit, undefined);
      yield* Deferred.await(writeEntered);
      // drain observes actual pipeline finalization and release of its active slot.
      yield* test.service.drain();
      const originalEvents = yield* test.store.events(job.id);
      const originalAttempts = yield* test.store.listAttempts(job.id);
      const originalReport = yield* test.store.getArtifact(
        decodeArtifactId(`review-report-${job.id}`),
      );
      expect(originalReport).not.toBeNull();
      expect(originalAttempts.filter((attempt) => attempt.state === "completed")).toHaveLength(1);
      expect(
        originalAttempts.find((attempt) => attempt.taskId === test.sessions[0]!.task.id)?.state,
      ).toBe("completed");
      expect(yield* Deferred.isDone(test.sessions[0]!.rig.stopped)).toBe(true);
      yield* Deferred.succeed(writeRelease, undefined);
      const result = yield* Fiber.join(cancelling);
      expect(result.state).toBe("cancelled");
      expect((yield* test.store.get(job.id))?.state).toBe("cancelled");
      expect(yield* test.store.listAttempts(job.id)).toEqual(originalAttempts);
      expect(yield* test.store.getArtifact(decodeArtifactId(`review-report-${job.id}`))).toEqual(
        originalReport,
      );
      const events = yield* test.store.events(job.id);
      expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(1);
      expect(events.filter((event) => event.type === "review.cancel-requested")).toHaveLength(1);
      expect(events.filter((event) => event.type !== "review.cancel-requested")).toEqual(
        originalEvents,
      );
      // Reporting may be prepared before the owned stop lands, but it never spawns a process.
      for (const session of test.sessions.slice(1))
        expect(yield* Deferred.isDone(session.rig.spawned)).toBe(false);
      yield* test.service.drain();
    } finally {
      yield* Deferred.succeed(commit, undefined);
      yield* Deferred.succeed(writeRelease, undefined);
      yield* test.dispose();
    }
  }),
);

it.effect("fix1 direct admission queued behind SQLite cannot cross its original cutoff", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const locked = yield* Deferred.make<void>();
    const unlock = yield* Deferred.make<void>();
    const admission = yield* Deferred.make<void>();
    vi.useFakeTimers({ toFake: ["Date"] });
    const test = yield* setup({
      onDirectAdmission: () =>
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(admission))),
    });
    try {
      const job = yield* test.run(test.service.create(test.input, principal, "fix1-queued-direct"));
      yield* Deferred.await(entered);
      const task = (yield* test.run(test.rig.store.listTasks(job.id)))[0]!;
      const intent = (yield* test.run(test.rig.store.events(job.id))).find(
        (event) => event.type === "task.dispatch" && event.payload.taskId === task.id,
      )!;
      const deadline = intent.payload.deadline as number;
      expect(Date.now()).toBeLessThan(deadline);
      const holder = yield* Effect.forkChild(
        Effect.promise(() =>
          test.rig.run(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql.withTransaction(
                Deferred.succeed(locked, undefined).pipe(Effect.andThen(Deferred.await(unlock))),
              );
            }),
          ),
        ),
      );
      yield* Deferred.await(locked);
      // Permit direct persistence to run while another real SQLite transaction owns the connection.
      yield* Deferred.succeed(admission, undefined);
      vi.setSystemTime(deadline + 1);
      yield* Deferred.succeed(unlock, undefined);
      yield* Fiber.join(holder);
      yield* test.run(test.service.drain());
      expect(
        yield* test.run(test.rig.store.getArtifact(decodeArtifactId(`role-output-${task.id}`))),
      ).toBeNull();
      expect(
        (yield* test.run(test.rig.store.listAttempts(job.id))).find(
          (attempt) => attempt.taskId === task.id,
        )?.state,
      ).toBe("cancelled");
      const events = yield* test.run(test.rig.store.events(job.id));
      expect(
        events.filter(
          (event) => event.type === "task.completed" && event.payload.taskId === task.id,
        ),
      ).toEqual([]);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "task.limited",
          payload: expect.objectContaining({
            taskId: task.id,
            code: "TIME_LIMIT",
            actualModel: "observed-model",
            remoteStop: "confirmed",
          }),
        }),
      );
      expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(1);
    } finally {
      yield* Deferred.succeed(admission, undefined);
      yield* Deferred.succeed(unlock, undefined);
      yield* test.dispose();
      vi.useRealTimers();
    }
  }),
);

it.effect.each(["initial", "repair"] as const)(
  "fix1 direct %s released before cutoff retains its original completion",
  (purpose) =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<C.RoleTask>();
      const release = yield* Deferred.make<void>();
      const test = yield* setup({
        ...(purpose === "repair" ? { behavior: "repair-once" as const } : {}),
        onFinalValidation: (task) =>
          task.role === "discovery"
            ? Deferred.succeed(entered, task).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void,
      });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, `fix1-on-time-${purpose}`),
        );
        const task = yield* Deferred.await(entered);
        yield* Deferred.succeed(release, undefined);
        yield* test.run(test.service.drain());
        expect(
          yield* test.run(test.rig.store.getArtifact(decodeArtifactId(`role-output-${task.id}`))),
        ).toMatchObject({ content: { role: task.role } });
        expect(
          (yield* test.run(test.rig.store.listAttempts(job.id))).find(
            (attempt) => attempt.taskId === task.id,
          ),
        ).toMatchObject({ state: "completed", remoteStop: "confirmed" });
        const events = yield* test.run(test.rig.store.events(job.id));
        const completed = events.filter(
          (event) => event.type === "task.completed" && event.payload.taskId === task.id,
        );
        expect(completed).toHaveLength(1);
        expect(completed[0]?.payload).toMatchObject({
          requestedConnectionId: task.route.connectionId,
          requestedModel: task.route.model,
          actualConnectionId: task.route.connectionId,
          actualModel: "observed-model",
          usage: { controllableRequests: 1 },
          remoteStop: "confirmed",
        });
        expect(
          events.filter(
            (event) => event.type === "task.limited" && event.payload.taskId === task.id,
          ),
        ).toEqual([]);
      } finally {
        yield* Deferred.succeed(release, undefined);
        yield* test.dispose();
      }
    }),
);
it.effect(
  "fix1 parent cancellation during final validation retains cancellation and producing facts",
  () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<C.RoleTask>();
      const release = yield* Deferred.make<void>();
      const test = yield* setup({
        onFinalValidation: (task) =>
          Deferred.succeed(entered, task).pipe(Effect.andThen(Deferred.await(release))),
      });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, "fix1-validation-parent-stop"),
        );
        const task = yield* Deferred.await(entered);
        yield* test.run(test.service.cancel(job.id, principal, "stop during validation"));
        yield* Deferred.succeed(release, undefined);
        yield* test.run(test.service.drain());
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("cancelled");
        expect(
          yield* test.run(test.rig.store.getArtifact(decodeArtifactId(`role-output-${task.id}`))),
        ).toBeNull();
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(events.filter((event) => event.type === "task.completed")).toEqual([]);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "task.limited",
            payload: expect.objectContaining({
              taskId: task.id,
              code: "CANCELLED",
              actualModel: "observed-model",
              usage: { controllableRequests: 1 },
              remoteStop: "confirmed",
            }),
          }),
        );
        expect(events.filter((event) => event.type === "model.request-reserved")).toHaveLength(1);
      } finally {
        yield* Deferred.succeed(release, undefined);
        yield* test.dispose();
      }
    }),
);

it.effect.each([
  "direct-validation",
  "direct-persistence",
  "native-validation",
  "native-persistence",
] as const)("task3_fix1_unknown_input_stop_blocks_final_admission %s", (boundary) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const stop = yield* Deferred.make<void>();
    const aborted = yield* Deferred.make<void>();
    const report = yield* Deferred.make<void>();
    let inputSink: ScannerProcess.InputChildSink | undefined;
    let taskId: C.TaskId | undefined;
    const hold = () =>
      Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)));
    const register = (task: C.RoleTask, signal: AbortSignal) =>
      Effect.gen(function* () {
        taskId = task.id;
        yield* inputSink!.retainUntil(
          task.id,
          Deferred.await(stop).pipe(Effect.andThen(Effect.die("Synthetic unknown input stop"))),
        );
        signal.addEventListener("abort", () => Deferred.doneUnsafe(aborted, Effect.void), {
          once: true,
        });
        if (signal.aborted) Deferred.doneUnsafe(aborted, Effect.void);
      });
    const native = boundary.startsWith("native");
    const test = native
      ? yield* nativeSetup({
          preparationIO: {
            acquire: () =>
              Effect.succeed({
                writeInput: () => Effect.void,
                closeInput: () => Effect.void,
                stdout: Stream.make(Buffer.from("[]")),
                stderr: Stream.empty,
                terminate: () => Effect.void,
                kill: () => Effect.void,
                closed: Effect.succeed({ exitCode: 0 }),
              }),
          },
          onInputSink: (_id, sink) => {
            inputSink = sink;
          },
          ...(boundary.endsWith("validation")
            ? { onFinalCandidateValidation: hold }
            : { onCompletionCommit: hold }),
          onSession: (rig, task, _tools, signal) =>
            Effect.gen(function* () {
              yield* register(task, signal);
              yield* rig.emit(
                NativeRig.resultEvent({
                  result: JSON.stringify({
                    role: "discovery",
                    candidates: [],
                    reviewedPaths: ["app.ts"],
                    unreviewedPaths: [],
                  }),
                }),
              );
            }),
        })
      : yield* setup({
          preparedContext: {
            key: "task3-fix1-key",
            binary: "YmluYXJ5",
            received: () => Effect.void,
          },
          onInputSink: (_id, sink) => {
            inputSink = sink;
          },
          ...(boundary.endsWith("validation")
            ? { onFinalCandidateValidation: hold }
            : { afterDirectAdmission: hold }),
          onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
          dispatch: (task, _tools, input, signal) =>
            Effect.gen(function* () {
              yield* input.context(task);
              yield* register(task, signal);
              return {
                status: "completed",
                artifact: {
                  role: "discovery",
                  candidates: [],
                  reviewedPaths: [],
                  unreviewedPaths: [],
                },
                actualConnectionId: task.route.connectionId,
                actualModel: "observed-model",
                usage: {},
                remoteStop: "confirmed",
              };
            }),
        });
    try {
      const job = yield* test.service.create(test.input, principal, boundary);
      const reached = yield* Effect.raceFirst(
        Deferred.await(entered).pipe(Effect.as("entered")),
        ("finished" in test ? test.finished(job.id) : Deferred.await(report)).pipe(
          Effect.as("ended"),
        ),
      );
      expect(reached).toBe("entered");
      yield* Deferred.succeed(stop, undefined);
      yield* Deferred.await(aborted);
      yield* Deferred.succeed(release, undefined);
      if ("finished" in test) yield* test.finished(job.id);
      else yield* Deferred.await(report);
      const events =
        "store" in test
          ? yield* test.store.events(job.id)
          : yield* test.run(test.rig.store.events(job.id));
      const artifact =
        "store" in test
          ? yield* test.store.getArtifact(decodeArtifactId(`role-output-${taskId}`))
          : yield* test.run(test.rig.store.getArtifact(decodeArtifactId(`role-output-${taskId}`)));
      expect(artifact).toBeNull();
      if ("store" in test) {
        const attempt = (yield* test.store.listAttempts(job.id)).find(
          (entry) => entry.taskId === taskId,
        );
        expect(attempt?.native).toMatchObject({
          terminal: "normal",
          localStop: "confirmed-owned-resources",
          childExited: true,
          endpointClosed: true,
          toolsSettled: true,
          streamsClosed: true,
        });
        expect(attempt?.remoteStop).toBe("unknown");
      }
      expect(
        events.some(
          (event) =>
            event.type === "task.limited" &&
            event.payload.taskId === taskId &&
            event.payload.code === "INPUT_STOP_UNAVAILABLE",
        ),
      ).toBe(true);
      expect(
        events.some(
          (event) =>
            event.type === "task.limited" && event.payload.code === "NATIVE_SETTLEMENT_UNAVAILABLE",
        ),
      ).toBe(false);
      expect(
        events.filter(
          (event) => event.type === "task.completed" && event.payload.taskId === taskId,
        ),
      ).toEqual([]);
    } finally {
      yield* Deferred.succeed(stop, undefined);
      yield* Deferred.succeed(release, undefined);
      yield* test.dispose();
    }
  }),
);

it.effect.each([
  "candidate-validation",
  "candidate-persistence",
  "check-validation",
  "check-persistence",
] as const)("task3_fix1_unknown_input_stop_rolls_back_proposals %s", (boundary) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const stop = yield* Deferred.make<void>();
    const aborted = yield* Deferred.make<void>();
    const report = yield* Deferred.make<void>();
    const check = boundary.startsWith("check");
    let armed = false;
    let sink: ScannerProcess.InputChildSink | undefined;
    let registered = false;
    let toolResult:
      | { readonly _tag: "Success"; readonly success: C.JsonObject }
      | { readonly _tag: "Failure"; readonly failure: C.ReviewError }
      | undefined;
    let rigStore: Store.ReviewStore["Service"];
    const hold = () =>
      armed
        ? Effect.gen(function* () {
            armed = false;
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
          })
        : Effect.void;
    const test = yield* setup({
      sourceFilename: "app.ts",
      preparedContext: {
        key: "task3-fix1-proposal-key",
        binary: "YmluYXJ5",
        received: () => Effect.void,
      },
      onInputSink: (_id, value) => {
        sink = value;
      },
      ...(boundary === "candidate-validation"
        ? { onSnapshotRead: hold }
        : boundary === "check-validation"
          ? { onProposalFocusValidation: hold }
          : boundary === "candidate-persistence"
            ? { afterCandidatePersistence: hold }
            : { afterCheckSourcePersistence: hold }),
      onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
      dispatch: (task, tools, input, signal) =>
        Effect.gen(function* () {
          yield* input.context(task);
          if (check && task.role === "discovery") {
            yield* tools.invoke("snapshot.read", { snapshot: "task", path: "app.ts" }, task);
            yield* tools.invoke(
              "finding.submit",
              {
                ...candidateProposal,
                path: "app.ts",
                sourceArtifactIds: [`source-${task.snapshotId}`],
              },
              task,
            );
            const candidates = yield* rigStore.listCandidates(task.reviewId);
            return {
              status: "completed",
              artifact: {
                role: "discovery",
                candidates,
                reviewedPaths: ["app.ts"],
                unreviewedPaths: [],
              },
              actualConnectionId: task.route.connectionId,
              actualModel: "observed-model",
              usage: {},
              remoteStop: "confirmed",
            };
          }
          if (!registered) {
            if (!check)
              yield* tools.invoke("snapshot.read", { snapshot: "task", path: "app.ts" }, task);
            registered = true;
            yield* sink!.retainUntil(
              task.id,
              Deferred.await(stop).pipe(Effect.andThen(Effect.die("Synthetic unknown input stop"))),
            );
            signal.addEventListener("abort", () => Deferred.doneUnsafe(aborted, Effect.void), {
              once: true,
            });
            const original = input.assertSafeOutput;
            Object.assign(input, {
              assertSafeOutput: (
                bound: C.RoleTask,
                kind: "candidate" | "check-request" | "role-artifact",
                value: C.JsonObject,
              ) =>
                original(bound, kind, value).pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      armed = true;
                    }),
                  ),
                ),
            });
            toolResult = yield* tools
              .invoke(
                check ? "check.request" : "finding.submit",
                check
                  ? {
                      snapshot: "task",
                      source: { path: "witness.test.ts", text: "test('x',()=>{});" },
                      variant: { path: "variant.test.ts", text: "test('y',()=>{});" },
                      assertionRequirementIds: [],
                      profile: "vitest",
                    }
                  : {
                      ...candidateProposal,
                      path: "app.ts",
                      sourceArtifactIds: [`source-${task.snapshotId}`],
                    },
                task,
              )
              .pipe(Effect.result);
          }
          return yield* Runner.error("SYNTHETIC_STOP", "Synthetic proposal finished.");
        }),
    });
    rigStore = test.rig.store;
    try {
      const job = yield* test.service.create(test.input, principal, boundary);
      expect(
        yield* Effect.raceFirst(
          Deferred.await(entered).pipe(Effect.as("entered")),
          Deferred.await(report).pipe(Effect.as("ended")),
        ),
      ).toBe("entered");
      yield* Deferred.succeed(stop, undefined);
      yield* Deferred.await(aborted);
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(report);
      expect(toolResult?._tag).toBe("Failure");
      const candidates = yield* test.run(test.rig.store.listCandidates(job.id));
      expect(candidates).toHaveLength(check ? 1 : 0);
      const retained = yield* Effect.promise(() =>
        test.rig.run(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql`SELECT id FROM review_artifacts WHERE review_id = ${job.id} AND json_extract(body, '$.kind') IN ('check-source', 'check-variant', 'check-request')`;
          }),
        ),
      );
      expect(retained).toEqual([]);
      const events = yield* test.run(test.rig.store.events(job.id));
      expect(events.filter((event) => event.type === "check.requested")).toEqual([]);
    } finally {
      yield* Deferred.succeed(stop, undefined);
      yield* Deferred.succeed(release, undefined);
      yield* test.dispose();
    }
  }),
);

it.effect.each([true, false])(
  "task3_fix1_combined_capacity_body_sealed_with_last_lane_held scanner-first %s",
  (scannerFirst) =>
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const scannerEntered = new Map<C.ReviewId, Deferred.Deferred<void>>();
      const scannerSettledByReview = new Map<C.ReviewId, Deferred.Deferred<void>>();
      const milestone = (map: Map<C.ReviewId, Deferred.Deferred<void>>, id: C.ReviewId) => {
        let gate = map.get(id);
        if (!gate) {
          gate = Deferred.makeUnsafe<void>();
          map.set(id, gate);
        }
        return gate;
      };
      const scannerClose = yield* Deferred.make<void>();
      const nativeClose = yield* Deferred.make<void>();
      const bodySealed = yield* Deferred.make<void>();
      const test = yield* nativeSetup({
        preparationIO: {
          acquire: (invocation) => {
            const held = Buffer.from(invocation.input).toString("utf8") === "__held_task3_fix1__";
            return (
              held
                ? Deferred.succeed(milestone(scannerEntered, invocation.reviewId), undefined)
                : Effect.void
            ).pipe(
              Effect.as({
                writeInput: () => Effect.void,
                closeInput: () => Effect.void,
                stdout: Stream.make(Buffer.from("[]")),
                stderr: Stream.empty,
                terminate: () => Effect.void,
                kill: () => Effect.void,
                closed: (held ? Deferred.await(scannerClose) : Effect.void).pipe(
                  Effect.as({ exitCode: 0 }),
                ),
              }),
            );
          },
        },
        nativeLaneStop: scannerFirst ? Deferred.await(nativeClose) : Effect.void,
        transform: (result) => ({ ...result, status: "uncertain", artifact: null }),
        onPreparationSummary: () => Deferred.succeed(bodySealed, undefined).pipe(Effect.asVoid),
        onSession: (rig, task, tools) =>
          Effect.gen(function* () {
            yield* Effect.forkIn(
              tools
                .invoke("snapshot.search", { snapshot: "task", query: "__held_task3_fix1__" }, task)
                .pipe(
                  Effect.result,
                  Effect.andThen(
                    Deferred.succeed(milestone(scannerSettledByReview, task.reviewId), undefined),
                  ),
                ),
              scope,
            );
            yield* Deferred.await(milestone(scannerEntered, task.reviewId));
            if (scannerFirst) {
              yield* Deferred.succeed(scannerClose, undefined);
              yield* Deferred.await(milestone(scannerSettledByReview, task.reviewId));
            }
            yield* rig.emit(
              NativeRig.resultEvent({
                result: JSON.stringify({
                  role: "discovery",
                  candidates: [],
                  reviewedPaths: ["app.ts"],
                  unreviewedPaths: [],
                }),
              }),
            );
          }),
      });
      const owner = { ...principal, repositories: ["repo", "combined-two", "combined-three"] };
      try {
        const first = yield* test.service.create(
          test.input,
          owner,
          `combined-first-${scannerFirst}`,
        );
        const firstRig = yield* test.sessionStarted(first.id);
        yield* Deferred.await(firstRig.stopped);
        // Engine calls backend scope summary only after runTask's scoped body has sealed.
        yield* Deferred.await(bodySealed);
        yield* test.finished(first.id);
        const second = yield* test.service.create(
          { ...test.input, repositoryId: "combined-two" },
          owner,
          `combined-second-${scannerFirst}`,
        );
        const secondRig = yield* test.sessionStarted(second.id);
        yield* Deferred.await(secondRig.stopped);
        yield* test.finished(second.id);
        const third = yield* test.service.create(
          { ...test.input, repositoryId: "combined-three" },
          owner,
          `combined-third-${scannerFirst}`,
        );
        expect(yield* test.store.listTasks(third.id)).toEqual([]);
        if (scannerFirst) yield* Deferred.succeed(nativeClose, undefined);
        else {
          expect(yield* Deferred.isDone(milestone(scannerSettledByReview, first.id))).toBe(false);
          yield* Deferred.succeed(scannerClose, undefined);
        }
        yield* test.sessionStarted(third.id);
        yield* test.service.drain();
      } finally {
        yield* Deferred.succeed(nativeClose, undefined);
        yield* Deferred.succeed(scannerClose, undefined);
        yield* test.dispose();
      }
    }),
);

it.effect("task3_fix1_same_input_identity_reaches_tools_and_dispatch", () =>
  Effect.gen(function* () {
    const report = yield* Deferred.make<void>();
    let observed: ModelInput.ModelInput["Service"] | undefined;
    let supplied: ModelInput.ModelInput["Service"] | undefined;
    const test = yield* setup({
      preparedContext: { key: "identity-private", binary: "YmluYXJ5", received: () => Effect.void },
      onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
      dispatch: (task, tools, input) =>
        Effect.gen(function* () {
          supplied = input;
          const search = input.search;
          Object.assign(input, {
            search: (bound: C.RoleTask, id: C.SnapshotId, query: string) =>
              Effect.sync(() => {
                observed = input;
              }).pipe(Effect.andThen(search(bound, id, query))),
          });
          yield* tools.invoke(
            "snapshot.search",
            { snapshot: "task", query: "__review_context__" },
            task,
          );
          expect(observed).toBe(input);
          return yield* Runner.error("SYNTHETIC_STOP", "Identity observed.");
        }),
    });
    try {
      yield* test.service.create(test.input, principal, "same-input");
      yield* Deferred.await(report);
      expect(observed).toBe(supplied);
      expect(observed).toBeDefined();
    } finally {
      yield* test.dispose();
    }
  }),
);

it.effect.each(["raw", "base64", "base64url"] as const)(
  "task3_fix1_complete_role_reflection_has_zero_role_retention %s",
  (spelling) =>
    Effect.gen(function* () {
      const key = "task3-fix1-role-private-key";
      const value = spelling === "raw" ? key : Buffer.from(key).toString(spelling);
      const report = yield* Deferred.make<void>();
      let reflected: C.TaskId | undefined;
      const test = yield* setup({
        preparedContext: { key, binary: "YmluYXJ5", received: () => Effect.void },
        onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
        dispatch: (task, _tools, input) =>
          Effect.gen(function* () {
            yield* input.context(task);
            if (task.role === "reporting") reflected = task.id;
            return {
              status: "completed",
              artifact:
                task.role === "discovery"
                  ? { role: "discovery", candidates: [], reviewedPaths: [], unreviewedPaths: [] }
                  : { role: "reporting", narrative: value, findingIds: [], observationIds: [] },
              actualConnectionId: task.route.connectionId,
              actualModel: "observed-model",
              usage: {},
              remoteStop: "confirmed",
            };
          }),
      });
      try {
        const job = yield* test.service.create(
          test.input,
          principal,
          `role-reflection-${spelling}`,
        );
        yield* Deferred.await(report);
        expect(reflected).toBeDefined();
        expect(
          yield* test.run(test.rig.store.getArtifact(decodeArtifactId(`role-output-${reflected}`))),
        ).toBeNull();
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(
          events.some(
            (event) =>
              event.type === "task.limited" &&
              event.payload.taskId === reflected &&
              event.payload.code === "PRIVATE_VALUE_REFLECTION",
          ),
        ).toBe(true);
        expect(
          events.some(
            (event) => event.type === "task.completed" && event.payload.taskId === reflected,
          ),
        ).toBe(false);
      } finally {
        yield* test.dispose();
      }
    }),
);

it.effect(
  "task3_fix1_failed_scanner_acquisition_without_child_releases_capacity_after_cleanup",
  () =>
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const releases = new Map<C.ReviewId, Deferred.Deferred<void>>();
      const entered = new Map<C.ReviewId, Deferred.Deferred<void>>();
      const reports = yield* Deferred.make<void>();
      const thirdStarted = yield* Deferred.make<void>();
      let starts = 0;
      let finished = 0;
      let acquisitions = 0;
      const gate = (map: Map<C.ReviewId, Deferred.Deferred<void>>, id: C.ReviewId) => {
        let value = map.get(id);
        if (!value) {
          value = Deferred.makeUnsafe<void>();
          map.set(id, value);
        }
        return value;
      };
      const test = yield* setup({
        preparedContext: {
          key: "failed-acquire-private",
          binary: "YmluYXJ5",
          received: () => Effect.void,
        },
        preparationIO: {
          acquire: (invocation) =>
            Effect.gen(function* () {
              acquisitions++;
              yield* Deferred.succeed(gate(entered, invocation.reviewId), undefined);
              yield* Deferred.await(gate(releases, invocation.reviewId));
              // Acquisition never returns a child, so there is no child close/terminate cleanup to invent.
              return yield* Runner.error(
                "SYNTHETIC_ACQUIRE_FAILED",
                "Synthetic no-child acquisition failure.",
              );
            }),
        },
        onReport: () =>
          Effect.gen(function* () {
            finished++;
            if (finished === 2) yield* Deferred.succeed(reports, undefined);
          }),
        dispatch: (task, _tools, input) =>
          Effect.gen(function* () {
            if (task.role !== "discovery")
              return yield* Runner.error("SYNTHETIC_STOP", "Synthetic reporting stop.");
            starts++;
            if (starts <= 2) {
              yield* Effect.forkIn(input.context(task).pipe(Effect.ignore), scope);
              yield* Deferred.await(gate(entered, task.reviewId));
            } else yield* Deferred.succeed(thirdStarted, undefined);
            return yield* Runner.error("SYNTHETIC_STOP", "Synthetic task body sealed.");
          }),
      });
      const owner = {
        ...principal,
        repositories: ["no-child-one", "no-child-two", "no-child-three"],
      };
      try {
        const first = yield* test.service.create(
          { ...test.input, repositoryId: "no-child-one" },
          owner,
          "no-child-one",
        );
        const second = yield* test.service.create(
          { ...test.input, repositoryId: "no-child-two" },
          owner,
          "no-child-two",
        );
        yield* Deferred.await(reports);
        const third = yield* test.service.create(
          { ...test.input, repositoryId: "no-child-three" },
          owner,
          "no-child-three",
        );
        expect(yield* test.run(test.rig.store.listTasks(third.id))).toEqual([]);
        expect(yield* Deferred.isDone(thirdStarted)).toBe(false);
        yield* Deferred.succeed(gate(releases, first.id), undefined);
        yield* Deferred.await(thirdStarted);
        yield* Deferred.succeed(gate(releases, second.id), undefined);
        yield* test.service.drain();
        expect(acquisitions).toBe(2);
      } finally {
        for (const release of releases.values()) yield* Deferred.succeed(release, undefined);
        yield* test.dispose();
      }
    }),
);

const semgrepEvalReport = (message: string) =>
  JSON.stringify({
    version: "1.181.0",
    results: [
      {
        check_id: "vibe-sec.node-eval",
        path: "app.ts",
        start: { line: 1, col: 1 },
        end: { line: 1, col: 8 },
        extra: { message, severity: "ERROR", lines: "eval(input)" },
      },
    ],
    errors: [],
    paths: { scanned: ["app.ts"] },
  });
const textOf = (value: unknown): string => {
  const parts: string[] = [];
  const visit = (item: unknown): void => {
    if (typeof item === "string") parts.push(item);
    else if (Array.isArray(item)) for (const entry of item) visit(entry);
    else if (item !== null && typeof item === "object") {
      for (const [key, entry] of Object.entries(item)) {
        parts.push(key);
        visit(entry);
      }
    }
  };
  visit(value);
  return parts.join("\n");
};
const decodeSubmittedCandidate = Schema.decodeUnknownSync(C.Candidate);

it.effect("diagnostic leads reach investigation and do not become findings", () =>
  Effect.gen(function* () {
    const key = "engine-diagnostic-key";
    const report = yield* Deferred.make<void>();
    const seen: { role: C.ReviewRole; ids: readonly string[]; context: string }[] = [];
    let findingId: C.FindingId | null = null;
    const semgrep = semgrepEvalReport(`matched ${key}`);
    const completed = (artifact: C.RoleArtifact, task: C.RoleTask): C.RunnerResult => ({
      status: "completed",
      artifact,
      actualConnectionId: task.route.connectionId,
      actualModel: "observed-model",
      usage: { controllableRequests: 1 },
      remoteStop: "confirmed",
    });
    const timeouts: number[] = [];
    const test = yield* setup({
      sourceFilename: "app.ts",
      preparedContext: { key, binary: "YmluYXJ5", received: () => Effect.void },
      onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
      diagnose: (job, session, signal, store, limits) =>
        diagnoseReview({
          job,
          session,
          signal,
          store,
          limits,
          containers: Diagnostics.DiagnosticContainers.of({
            run: (request) =>
              Effect.sync(() => {
                timeouts.push(request.timeoutMs);
                return {
                  tool: request.tool,
                  exitCode: request.tool === "semgrep-ce" ? 0 : 1,
                  termination: "exited" as const,
                  stdout: request.tool === "semgrep-ce" ? semgrep : "",
                  stderr: "",
                  truncated: false,
                  toolVersion: request.toolVersion,
                  imageDigest: request.imageDigest,
                };
              }),
          }),
        }),
      dispatch: (task, tools, input) =>
        Effect.gen(function* () {
          const context = yield* input.context(task);
          seen.push({
            role: task.role,
            ids: task.contextArtifactIds,
            context: textOf(context),
          });
          if (task.role === "discovery") {
            const source = yield* tools.invoke(
              "snapshot.read",
              { snapshot: "task", path: "app.ts" },
              task,
            );
            const candidate = decodeSubmittedCandidate(
              yield* tools.invoke(
                "finding.submit",
                {
                  ...candidateProposal,
                  path: "app.ts",
                  sourceArtifactIds: [decodeArtifactId(source.artifactId)],
                },
                task,
              ),
            );
            findingId = candidate.id;
            return completed(
              {
                role: "discovery",
                candidates: [candidate],
                reviewedPaths: ["app.ts", "binary.dat"],
                unreviewedPaths: [],
              },
              task,
            );
          }
          if (task.role === "investigation")
            return completed(
              {
                role: "investigation",
                findingId: findingId!,
                requirementIds: [],
                sourceArtifactIds: [],
                checkRequests: [],
                assumptions: [],
                conflicts: [],
              },
              task,
            );
          if (task.role === "challenge")
            return completed({ role: "challenge", findingId: findingId!, objections: [] }, task);
          return completed(
            {
              role: "reporting",
              narrative: "The recorded source shows a null return.",
              findingIds: findingId ? [findingId] : [],
              observationIds: [],
            },
            task,
          );
        }),
    });
    try {
      const job = yield* test.service.create(test.input, principal, "diagnostic-leads");
      yield* Deferred.await(report);
      const discovery = seen.find((item) => item.role === "discovery");
      const investigation = seen.find((item) => item.role === "investigation");
      expect(discovery?.ids.some((id) => id.startsWith("diagnostic-leads-"))).toBe(false);
      expect(investigation?.ids.some((id) => id.startsWith("diagnostic-leads-"))).toBe(true);
      expect(investigation?.context).toContain("scanner-lead");
      expect(investigation?.context).toContain("vibe-sec.node-eval");
      for (const spelling of Guard.credentialSpellings(key))
        expect(investigation?.context).not.toContain(spelling);
      const candidates = yield* test.run(test.rig.store.listCandidates(job.id));
      expect(candidates).toHaveLength(1);
      expect(textOf(candidates)).not.toContain("scanner-lead");
      expect(textOf(candidates)).not.toContain(key);
      const retained = yield* test.run(
        Effect.gen(function* () {
          const artifacts = [];
          for (const id of investigation?.ids ?? []) {
            const artifact = yield* test.rig.store.getArtifact(decodeArtifactId(id));
            if (artifact?.kind === "diagnostic-leads" || artifact?.kind === "diagnostic-raw")
              artifacts.push(textOf(artifact));
          }
          return artifacts.join("\n");
        }),
      );
      for (const spelling of Guard.credentialSpellings(key))
        expect(retained).not.toContain(spelling);
      const decisions = yield* test.service.findings(job.id, principal);
      expect(decisions.every((decision) => decision.findingId === findingId)).toBe(true);
      expect(timeouts.some((timeout) => timeout > 0 && timeout <= 60_000)).toBe(true);
      expect(timeouts.some((timeout) => timeout >= 900_000)).toBe(false);
    } finally {
      yield* test.dispose();
    }
  }),
);

it.effect("second_review_of_same_snapshot_completes_with_diagnostics", () =>
  Effect.gen(function* () {
    const semgrep = semgrepEvalReport("matched the same snapshot");
    let findingId: C.FindingId | null = null;
    const completed = (artifact: C.RoleArtifact, task: C.RoleTask): C.RunnerResult => ({
      status: "completed",
      artifact,
      actualConnectionId: task.route.connectionId,
      actualModel: "observed-model",
      usage: { controllableRequests: 1 },
      remoteStop: "confirmed",
    });
    const test = yield* setup({
      sourceFilename: "app.ts",
      preparedContext: { key: "repeat-review", binary: "YmluYXJ5", received: () => Effect.void },
      diagnose: (job, session, signal, store, limits) =>
        diagnoseReview({
          job,
          session,
          signal,
          store,
          limits,
          advisories: Advisory.AdvisoryCache.of({
            read: () => Effect.succeed({ digest: null, refreshedAt: null }),
            commit: () => Effect.die("A review scan does not refresh advisories."),
          }),
          containers: Diagnostics.DiagnosticContainers.of({
            run: (request) =>
              Effect.succeed({
                tool: request.tool,
                exitCode: 0,
                termination: "exited" as const,
                stdout: request.tool === "semgrep-ce" ? semgrep : JSON.stringify({ results: [] }),
                stderr: "",
                truncated: false,
                toolVersion: request.toolVersion,
                imageDigest: request.imageDigest,
              }),
          }),
        }).pipe(
          // Artifact identity is this test's subject; scanner coverage policy is exercised by
          // the diagnostic integration tests. One non-code captured file makes the real scan
          // partial, which is not the failure under test.
          Effect.map(() => ({ partial: false })),
        ),
      dispatch: (task, tools, _input, _signal, store) =>
        Effect.gen(function* () {
          const snapshot = yield* store.getSnapshot(task.snapshotId);
          const reviewedPaths = snapshot?.files.map((file) => file.path) ?? [];
          if (task.role === "discovery") {
            const source = yield* tools.invoke(
              "snapshot.read",
              { snapshot: "task", path: "app.ts" },
              task,
            );
            const candidate = decodeSubmittedCandidate(
              yield* tools.invoke(
                "finding.submit",
                { ...candidateProposal, sourceArtifactIds: [decodeArtifactId(source.artifactId)] },
                task,
              ),
            );
            findingId = candidate.id;
            return completed(
              {
                role: "discovery",
                candidates: [candidate],
                reviewedPaths,
                unreviewedPaths: [],
              },
              task,
            );
          }
          if (task.role === "investigation")
            return completed(
              {
                role: "investigation",
                findingId: findingId!,
                requirementIds: [],
                sourceArtifactIds: [],
                checkRequests: [],
                assumptions: [],
                conflicts: [],
              },
              task,
            );
          if (task.role === "challenge")
            return completed({ role: "challenge", findingId: findingId!, objections: [] }, task);
          return completed(
            {
              role: "reporting",
              narrative: "The recorded source shows a null return.",
              findingIds: findingId ? [findingId] : [],
              observationIds: [],
            },
            task,
          );
        }),
    });
    try {
      const first = yield* test.service.create(test.input, principal, "repeat-review-first");
      yield* test.service.drain();
      const second = yield* test.service.create(test.input, principal, "repeat-review-second");
      yield* test.service.drain();

      // Both reviews really did observe one immutable snapshot, not two captures.
      expect(first.id).not.toBe(second.id);
      expect(first.snapshotId).toBe(second.snapshotId);
      expect((yield* test.service.inspect(first.id, principal)).state).toBe("completed");
      expect((yield* test.service.inspect(second.id, principal)).state).toBe("completed");

      const eventsFor = (id: C.ReviewId) => test.run(test.rig.store.events(id));
      const firstEvents = yield* eventsFor(first.id);
      const secondEvents = yield* eventsFor(second.id);
      expect(firstEvents.some((event) => event.payload.code === "DIAGNOSTIC_FAILED")).toBe(false);
      expect(secondEvents.some((event) => event.payload.code === "DIAGNOSTIC_FAILED")).toBe(false);

      const retainedFor = (events: ReadonlyArray<C.ReviewEvent>) =>
        events
          .filter((event) => event.type === "diagnostic.retained")
          .map((event) => decodeArtifactId(String(event.payload.artifactId)));
      const leadsFor = (events: ReadonlyArray<C.ReviewEvent>) =>
        events
          .filter((event) => event.type === "diagnostic.leads")
          .map((event) => decodeArtifactId(String(event.payload.artifactId)));
      const firstRetained = retainedFor(firstEvents);
      const secondRetained = retainedFor(secondEvents);
      const firstLeads = leadsFor(firstEvents);
      const secondLeads = leadsFor(secondEvents);
      expect(firstRetained).toHaveLength(2);
      expect(secondRetained).toHaveLength(2);
      expect(firstLeads).toHaveLength(1);
      expect(secondLeads).toHaveLength(1);
      // The observation and leads artifacts are scoped to their own review.
      expect(firstRetained.filter((id) => secondRetained.includes(id))).toEqual([]);
      expect(firstLeads.filter((id) => secondLeads.includes(id))).toEqual([]);

      const rawIdsFor = (reviewId: C.ReviewId, retained: ReadonlyArray<C.ArtifactId>) =>
        Effect.gen(function* () {
          const rawIds: string[] = [];
          for (const artifactId of retained) {
            const artifact = yield* test.rig.store.getArtifact(artifactId);
            expect(artifact?.kind).toBe("diagnostic-observation");
            expect(artifact?.reviewId).toBe(reviewId);
            const observation = decodeFixtureDiagnosticObservation(artifact!.content);
            for (const rawId of observation.artifactIds) {
              rawIds.push(rawId);
              const raw = yield* test.rig.store.getArtifact(rawId);
              // Raw scanner bytes are content-addressed and shared, never review-owned.
              expect(raw?.kind).toBe("diagnostic-raw");
              expect(raw?.reviewId).toBeNull();
            }
          }
          return rawIds;
        });
      const firstRaw = yield* rawIdsFor(first.id, firstRetained);
      const secondRaw = yield* rawIdsFor(second.id, secondRetained);
      expect(firstRaw.sort()).toEqual(secondRaw.sort());
      expect(new Set(firstRaw).size).toBeGreaterThan(0);
    } finally {
      yield* test.dispose();
    }
  }),
);

it.effect("a review without the diagnostic stage keeps its previous result", () =>
  Effect.gen(function* () {
    const report = yield* Deferred.make<void>();
    const test = yield* setup({
      onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
    });
    try {
      const job = yield* test.service.create(test.input, principal, "legacy-without-diagnostics");
      yield* Deferred.await(report);
      const events = yield* test.run(test.rig.store.events(job.id));
      expect(events.some((event) => event.type === "diagnostic.leads")).toBe(false);
      expect(events.some((event) => event.type.startsWith("diagnostic."))).toBe(false);
      const finished = yield* test.service.inspect(job.id, principal);
      expect(finished.state).toBe("completed");
    } finally {
      yield* test.dispose();
    }
  }),
);

it.effect.each([0, 1, 65])(
  "scanner triage honestly completes and schedules submitted candidates: %s",
  (count) =>
    Effect.gen(function* () {
      const submit = count > 0;
      const report = yield* Deferred.make<void>();
      const seen: { role: C.ReviewRole; context: string; taskId: C.TaskId }[] = [];
      const submitted: C.Candidate[] = [];
      const semgrep = semgrepEvalReport("matched eval");
      const test = yield* setup({
        sourceFilename: "app.ts",
        ...(count > 64
          ? {
              profile: (profile: C.ReviewProfile) =>
                decodeReviewProfile({
                  ...profile,
                  limits: { ...profile.limits, modelRequests: 3 },
                }),
            }
          : {}),
        preparedContext: {
          key: "engine-lead-only",
          binary: "YmluYXJ5",
          received: () => Effect.void,
        },
        onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
        diagnose: (job, session, signal, store, limits) =>
          diagnoseReview({
            job,
            session,
            signal,
            store,
            limits,
            containers: Diagnostics.DiagnosticContainers.of({
              run: (request) =>
                Effect.succeed({
                  tool: request.tool,
                  exitCode: request.tool === "semgrep-ce" ? 0 : 1,
                  termination: "exited",
                  stdout: request.tool === "semgrep-ce" ? semgrep : "",
                  stderr: "",
                  truncated: false,
                  toolVersion: request.toolVersion,
                  imageDigest: request.imageDigest,
                }),
            }),
          }),
        dispatch: (
          task,
          tools,
          input,
          _signal,
          store,
        ): Effect.Effect<C.RunnerResult, C.ReviewError> =>
          Effect.gen(function* () {
            yield* store.reserveRequest(task, "responses-request");
            const prepared = yield* input.context(task);
            const context = textOf(prepared);
            const focused = decodeTriageCandidates(prepared.candidates)[0];
            seen.push({ role: task.role, context, taskId: task.id });
            if (task.role === "discovery")
              return {
                status: "completed" as const,
                artifact: {
                  role: "discovery" as const,
                  candidates: [],
                  reviewedPaths: ["app.ts", "binary.dat"],
                  unreviewedPaths: [],
                },
                actualConnectionId: task.route.connectionId,
                actualModel: "observed-model",
                usage: { controllableRequests: 1 },
                remoteStop: "confirmed" as const,
              };
            let artifact: C.RoleArtifact;
            if (task.role === "investigation" && !focused) {
              if (submit) {
                const source = yield* tools.invoke(
                  "snapshot.read",
                  { snapshot: "task", path: "app.ts" },
                  task,
                );
                const sourceId = yield* Runner.decode(C.ArtifactId, source.artifactId);
                for (let i = 0; i < count; i++)
                  submitted.push(
                    decodeTriageCandidate(
                      yield* tools.invoke(
                        "finding.submit",
                        {
                          ...candidateProposal,
                          claim: `${candidateProposal.claim} (${i})`,
                          sourceArtifactIds: [sourceId],
                        },
                        task,
                      ),
                    ),
                  );
              }
              artifact = {
                role: "investigation",
                mode: "scanner-triage",
                candidateIds: submitted.slice(0, 64).map((candidate) => candidate.id),
              };
            } else if (task.role === "investigation" && focused) {
              artifact = {
                role: "investigation",
                findingId: focused.id,
                sourceArtifactIds: focused.sourceArtifactIds,
                requirementIds: [],
                checkRequests: [],
                assumptions: [],
                conflicts: [],
              };
            } else if (task.role === "challenge" && focused) {
              artifact = { role: "challenge", findingId: focused.id, objections: [] };
            } else
              artifact = {
                role: "reporting",
                narrative: "Review completed.",
                findingIds: submitted.map((candidate) => candidate.id),
                observationIds: [],
              };
            return {
              status: "completed" as const,
              artifact,
              actualConnectionId: task.route.connectionId,
              actualModel: "observed-model",
              usage: { controllableRequests: 1 },
              remoteStop: "confirmed" as const,
            };
          }),
      });
      try {
        const job = yield* test.service.create(test.input, principal, "diagnostic-lead-only");
        yield* test.service.drain();
        expect(yield* Deferred.isDone(report)).toBe(true);
        const discovery = seen.find((item) => item.role === "discovery");
        const investigation = seen.find((item) => item.role === "investigation");
        expect(discovery?.context).not.toContain("scanner-lead");
        expect(investigation?.context).toContain("scanner-lead");
        expect(investigation?.context).toContain("scanner-triage");
        expect(investigation?.context).toContain("candidateIds=[]");
        expect(discovery?.context).not.toContain("scanner-triage");
        expect(investigation?.context).toContain("vibe-sec.node-eval");
        if (count > 64) {
          const tasks = yield* test.run(test.rig.store.listTasks(job.id));
          const events = yield* test.run(test.rig.store.events(job.id));
          expect(yield* test.run(test.rig.store.listCandidates(job.id))).toHaveLength(65);
          expect(events.some((event) => event.payload.code === "CANDIDATE_LIMIT")).toBe(true);
          const reservations = events.filter((event) => event.type === "model.request-reserved");
          expect(reservations).toHaveLength(test.profile.limits.modelRequests);
          expect(reservations.length).toBeLessThanOrEqual(test.profile.limits.modelRequests);
          expect(events.some((event) => event.payload.code === "REQUEST_LIMIT")).toBe(true);
          for (const task of tasks) {
            const focus = yield* test.run(
              test.rig.store.getArtifact(C.ArtifactId.make(`task-focus-${task.id}`)),
            );
            if (task.role === "investigation" || task.role === "challenge")
              expect(focus?.content.findingIds).not.toContain(submitted[64]!.id);
          }
          expect((yield* test.service.inspect(job.id, principal)).state).toBe("partial");
          return;
        }
        expect(seen.map((item) => item.role)).toEqual(
          submit
            ? ["discovery", "investigation", "investigation", "challenge", "reporting"]
            : ["discovery", "investigation", "reporting"],
        );
        const tasks = yield* test.run(test.rig.store.listTasks(job.id));
        const triage = tasks.find((task) => task.id === investigation?.taskId)!;
        const focus = yield* test.run(
          test.rig.store.getArtifact(C.ArtifactId.make(`task-focus-${triage.id}`)),
        );
        expect(focus?.content.findingIds).toEqual([]);
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(events.filter((event) => event.type === "task.completed")).toHaveLength(
          submit ? 5 : 3,
        );
        expect(events.some((event) => event.payload.code === "LATE_CANDIDATE")).toBe(false);
        const findings = yield* test.service.findings(job.id, principal);
        expect(findings).toHaveLength(submit ? 1 : 0);
        if (submit) expect(findings[0]?.evidenceState).toBe("Supported by source evidence");
        expect((yield* test.service.inspect(job.id, principal)).state).toBe("partial");
      } finally {
        yield* test.dispose();
      }
    }),
);

it.effect("diagnostics receive the time still left", () =>
  Effect.gen(function* () {
    const report = yield* Deferred.make<void>();
    const seen: C.ReviewLimits[] = [];
    const test = yield* setup({
      sourceFilename: "app.ts",
      preparedContext: {
        key: "budget-key",
        binary: "YmluYXJ5",
        received: () => Effect.void,
      },
      profile: (profile) =>
        decodeReviewProfile({
          ...profile,
          limits: { ...profile.limits, jobMs: 20000, taskMs: 300000, checkMs: 60000 },
        }),
      onReport: () => Deferred.succeed(report, undefined).pipe(Effect.asVoid),
      diagnose: (_job, _session, _signal, _store, limits) =>
        Effect.sync(() => {
          seen.push(limits);
          return { partial: false };
        }),
    });
    try {
      yield* test.service.create(test.input, principal, "remaining-diagnostic-budget");
      yield* Deferred.await(report);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.jobMs).toBeGreaterThan(0);
      expect(seen[0]?.jobMs).toBeLessThanOrEqual(20000);
      expect(seen[0]?.checkMs).toBeLessThanOrEqual(60000);
    } finally {
      yield* test.dispose();
    }
  }),
);

// ---------------------------------------------------------------------------
// M4.1 slice 3b: security investigation wiring, behind securityMethod 'adapted'
// ---------------------------------------------------------------------------

const decodeSecurityContext = Schema.decodeUnknownSync(C.SecurityContext);
const decodeCoverageUnit = Schema.decodeUnknownSync(C.CoverageUnit);

const securityUnit = (id = "unit-1") =>
  decodeCoverageUnit({
    id,
    surface: "GET /notes/:id",
    boundary: "owner",
    subsystem: "notes",
    attackClass: "object_ownership",
    sourceVersion: "head-commit",
    producerTaskId: "security-plan-task",
    checks: [],
    evidenceRefs: [],
    disposition: "pending",
    blockers: [],
    remainingWork: ["Investigate the strongest preventing control."],
  });

const securityPlan = (
  options: {
    readonly units?: ReadonlyArray<C.CoverageUnit> | undefined;
    readonly guidance?: ReadonlyArray<{ readonly id: string; readonly text: string }> | undefined;
    readonly reserveRequests?: number | undefined;
  } = {},
) =>
  SecurityInvestigation.SecurityInvestigation.of({
    plan: (snapshotId, _scope, remaining) =>
      Effect.succeed({
        context: decodeSecurityContext({
          id: "security-context-plan",
          snapshotId,
          sourceVersion: "head-commit",
          producerTaskId: "security-plan-task",
          entries: [],
          omitted: [],
        }),
        units: options.units ?? [securityUnit()],
        candidateTasks: [],
        reserved: {
          ...remaining,
          modelRequests: options.reserveRequests ?? Math.min(2, remaining.modelRequests),
          jobMs: Math.max(1, Math.ceil(remaining.jobMs / 4)),
        },
        unavailableProfiles: [],
        guidance: options.guidance ?? [{ id: "method", text: "Bundled method guidance." }],
      }),
  });

const makeSecurityLedger = Effect.fnUntraced(function* () {
  const scope = yield* Effect.scope;
  const ledgerContext = yield* Layer.buildWithScope(
    CoverageLedger.layer.pipe(Layer.provide(SqlitePersistenceMemory)),
    scope,
  );
  return Context.get(ledgerContext, CoverageLedger.CoverageLedger);
});

interface SecuritySeen {
  readonly role: C.ReviewRole;
  readonly taskId: C.TaskId;
  readonly ids: ReadonlyArray<C.ArtifactId>;
  readonly guidance: string;
  readonly context: C.JsonObject;
}

const securityRoleResult = (artifact: C.RoleArtifact, task: C.RoleTask): C.RunnerResult => ({
  status: "completed",
  artifact,
  actualConnectionId: task.route.connectionId,
  actualModel: "observed-model",
  usage: { controllableRequests: 1 },
  remoteStop: "confirmed",
});

const securityScriptedDispatch =
  (options: {
    readonly seen: SecuritySeen[];
    readonly proposal?: "update" | "invalid-hypothesis" | "none" | undefined;
    readonly foreignObservation?: boolean | undefined;
    readonly unitId?: string | undefined;
    readonly path?: string | undefined;
    readonly challengeContext?: ((context: C.JsonObject, task: C.RoleTask) => void) | undefined;
    readonly challengeFailure?: "TIME_LIMIT" | "REQUEST_LIMIT" | undefined;
    readonly cancelOnChallenge?: boolean | undefined;
    readonly challengeOutcome?: (
      output: C.RunnerResult,
      task: C.RoleTask,
      store: Store.ReviewStore["Service"],
    ) => Effect.Effect<C.RunnerResult, C.ReviewError, Runner.RequestBudget>;
  }) =>
  (
    task: C.RoleTask,
    tools: Runner.ReviewToolPorts,
    input: ModelInput.ModelInput["Service"],
    _signal: AbortSignal,
    store: Store.ReviewStore["Service"],
  ) =>
    Effect.gen(function* () {
      const budget = yield* Runner.RequestBudget;
      yield* budget.reserve(task, "responses-request");
      const context = yield* input.context(task);
      options.seen.push({
        role: task.role,
        taskId: task.id,
        ids: [...task.contextArtifactIds],
        guidance: input.securityGuidance ? yield* input.securityGuidance(task) : "",
        context,
      });
      if (task.role === "discovery") {
        const sourcePath = options.path ?? "app.ts";
        const source = yield* tools.invoke(
          "snapshot.read",
          { snapshot: "task", path: sourcePath },
          task,
        );
        const candidate = decodeSubmittedCandidate(
          yield* tools.invoke(
            "finding.submit",
            { ...candidateProposal, path: sourcePath, sourceArtifactIds: [source.artifactId!] },
            task,
          ),
        );
        return securityRoleResult(
          {
            role: "discovery",
            candidates: [candidate],
            reviewedPaths: [sourcePath],
            unreviewedPaths: [],
          },
          task,
        );
      }
      const candidates = yield* store.listCandidates(task.reviewId);
      const candidate = candidates[0]!;
      const unitId = options.unitId ?? "unit-1";
      const hypothesis = {
        actor: "non-owner",
        resource: "note",
        violatedRule: "Only the note owner may read it.",
        necessaryConditions: ["The route accepts an arbitrary id."],
        strongestPreventingControl: null,
        supportedOutcome: "observed" as const,
        coverageUnitIds: [unitId],
      };
      if (task.role === "investigation") {
        if (options.proposal === "update")
          yield* tools.invoke(
            "security.propose",
            {
              coverageUpdates: [
                {
                  kind: "update_unit",
                  unitId,
                  requestedDisposition: "in_progress",
                  checks: [],
                  evidenceRefs: [],
                  blockers: [],
                  remainingWork: ["Complete the security investigation."],
                },
                {
                  kind: "update_unit",
                  unitId,
                  requestedDisposition: "investigated",
                  checks: [
                    {
                      id: "check-1",
                      kind: "source_assessment",
                      summary: "Traced the owner lookup and missing comparison.",
                      sourceRefs: [],
                      evidenceRefs: [],
                    },
                  ],
                  evidenceRefs: options.foreignObservation ? ["observation-invented"] : [],
                  blockers: [],
                  remainingWork: [],
                },
              ],
              hypotheses: [hypothesis],
            },
            task,
          );
        if (options.proposal === "invalid-hypothesis")
          yield* tools.invoke(
            "security.propose",
            {
              coverageUpdates: [],
              hypotheses: [
                {
                  resource: hypothesis.resource,
                  violatedRule: hypothesis.violatedRule,
                  necessaryConditions: hypothesis.necessaryConditions,
                  strongestPreventingControl: hypothesis.strongestPreventingControl,
                  supportedOutcome: hypothesis.supportedOutcome,
                  coverageUnitIds: hypothesis.coverageUnitIds,
                },
              ],
            },
            task,
          );
        return securityRoleResult(
          {
            role: "investigation",
            findingId: candidate.id,
            requirementIds: [],
            sourceArtifactIds: candidate.sourceArtifactIds,
            checkRequests: [],
            assumptions: [],
            conflicts: [],
          },
          task,
        );
      }
      if (task.role === "challenge") {
        if (options.cancelOnChallenge)
          yield* store.updateJob(task.reviewId, {
            state: "cancelling",
            cancellationReason: "Owner cancelled this synthetic review.",
          });
        if (options.challengeFailure)
          return yield* Effect.fail(
            Runner.error(options.challengeFailure, "The challenge budget is exhausted."),
          );
        options.challengeContext?.(context, task);
        const output = securityRoleResult(
          {
            role: "challenge",
            findingId: candidate.id,
            objections: [],
          },
          task,
        );
        return options.challengeOutcome
          ? yield* options.challengeOutcome(output, task, store)
          : output;
      }
      return securityRoleResult(
        {
          role: "reporting",
          narrative: "The recorded source shows a null return.",
          findingIds: candidates.map((item) => item.id),
          observationIds: [],
        },
        task,
      );
    });

const runAdaptedReview = (
  options: {
    readonly proposal?: "update" | "invalid-hypothesis" | "none";
    readonly foreignObservation?: boolean;
    readonly reserveRequests?: number;
    readonly modelRequests?: number;
    readonly jobMs?: number;
    readonly challengeOutcome?: Parameters<typeof securityScriptedDispatch>[0]["challengeOutcome"];
    readonly seen?: SecuritySeen[];
    readonly units?: ReadonlyArray<C.CoverageUnit>;
    readonly guidance?: ReadonlyArray<{ readonly id: string; readonly text: string }>;
    readonly challengeContext?: (context: C.JsonObject, task: C.RoleTask) => void;
    readonly challengeFailure?: "TIME_LIMIT" | "REQUEST_LIMIT";
    readonly cancelOnChallenge?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const seen = options.seen ?? [];
    const ledger = yield* makeSecurityLedger();
    const test = yield* setup({
      profile: (profile) => ({
        ...profile,
        securityMethod: "adapted",
        limits: {
          ...profile.limits,
          ...(options.modelRequests === undefined ? {} : { modelRequests: options.modelRequests }),
          ...(options.jobMs === undefined ? {} : { jobMs: options.jobMs }),
        },
      }),
      security: securityPlan({
        units: options.units,
        guidance: options.guidance,
        reserveRequests: options.reserveRequests,
      }),
      ledger,
      dispatch: securityScriptedDispatch({
        seen,
        proposal: options.proposal,
        foreignObservation: options.foreignObservation,
        challengeContext: options.challengeContext,
        challengeFailure: options.challengeFailure,
        cancelOnChallenge: options.cancelOnChallenge,
        ...(options.challengeOutcome === undefined
          ? {}
          : { challengeOutcome: options.challengeOutcome }),
      }),
    });
    const job = yield* test.run(
      test.service.create(test.input, principal, `adapted-${Math.random()}`),
    );
    yield* test.run(test.service.drain());
    const state = yield* test.run(test.service.inspect(job.id, principal));
    const events = yield* test.run(test.rig.store.events(job.id));
    const units = (yield* ledger.read(job.id)).units;
    return { test, job, state, events, units, seen, ledger };
  });

const decodeReviewJob = Schema.decodeUnknownSync(C.ReviewJob);
const routeSource = [
  "export const register = (app) => {",
  '  app.get("/notes/:id", (request, response) => {',
  "    response.json({ id: request.params.id });",
  "  });",
  "};",
  "",
].join("\n");
const routeSurface = {
  surface: "GET /notes/:id",
  boundary: "owner",
  subsystem: "notes",
  attackClass: "object_ownership" as const,
};
const routeUnitIdentity = () => {
  const key = CoverageReuse.investigationUnitKey(routeSurface);
  return { key, id: C.CoverageUnitId.make(key) };
};
const previousTask = C.TaskId.make("previous-security-plan");

type ProductionTest = {
  readonly rig: {
    readonly store: Store.ReviewStore["Service"];
    readonly job: () => C.ReviewJob;
  };
  readonly snapshots: ReadonlyArray<C.SourceSnapshot>;
  readonly ledger: CoverageLedger.CoverageLedger["Service"] | null;
};

const seedPreviousReview = (
  test: ProductionTest,
  snapshot: C.SourceSnapshot,
  disposition: "investigated" | "blocked" = "investigated",
  evidenceRefs: ReadonlyArray<C.ObservationId> = [],
) =>
  Effect.gen(function* () {
    const ledger = test.ledger;
    if (!ledger) return yield* Effect.die("Production security ledger is unavailable.");
    yield* test.rig.store.putSnapshot(snapshot);
    const job = decodeReviewJob({
      ...test.rig.job(),
      id: "review-previous",
      state: "queued",
      snapshotId: snapshot.id,
      baseSnapshotId: snapshot.id,
    });
    yield* test.rig.store.accept(job, "owner", "previous-key", "previous-digest");
    yield* test.rig.store.updateJob(job.id, { state: "completed" });
    const { id, key } = routeUnitIdentity();
    yield* ledger.propose(job.id, previousTask, {
      kind: "add_unit",
      unit: {
        id,
        key,
        ...routeSurface,
        sourceVersion: snapshot.headCommit ?? snapshot.id,
        blockers: [],
        remainingWork: ["Investigate the strongest preventing control."],
      },
    });
    if (disposition === "investigated") {
      yield* ledger.propose(job.id, previousTask, {
        kind: "update_unit",
        unitId: id,
        requestedDisposition: "in_progress",
        checks: [],
        evidenceRefs: [],
        blockers: [],
        remainingWork: ["Complete the security investigation."],
      });
      yield* ledger.propose(job.id, previousTask, {
        kind: "update_unit",
        unitId: id,
        requestedDisposition: "investigated",
        checks: [
          {
            id: "previous-check",
            kind: "source_assessment",
            summary: "The previous review traced the owner lookup.",
            sourceRefs: [],
            evidenceRefs: [],
          },
        ],
        evidenceRefs,
        blockers: [],
        remainingWork: [],
      });
    } else {
      yield* ledger.propose(job.id, previousTask, {
        kind: "update_unit",
        unitId: id,
        requestedDisposition: "blocked",
        checks: [],
        evidenceRefs: [],
        blockers: ["The prepared target was unavailable."],
        remainingWork: ["Retry once the target is available."],
      });
    }
  });

const runProductionReview = (
  options: {
    readonly proposal?: "update" | "none";
    readonly seen?: SecuritySeen[];
    readonly requirements?: ReadonlyArray<C.RequirementRef>;
    readonly seed?: (test: ProductionTest) => Effect.Effect<void, C.ReviewError>;
  } = {},
) =>
  Effect.gen(function* () {
    const seen = options.seen ?? [];
    const test = yield* setup({
      productionSecurity: true,
      sourceText: routeSource,
      sourceFilename: "routes.ts",
      ...(options.requirements === undefined ? {} : { requirements: options.requirements }),
      profile: (profile) => ({ ...profile, securityMethod: "adapted" }),
      dispatch: securityScriptedDispatch({
        seen,
        proposal: options.proposal ?? "none",
        unitId: routeUnitIdentity().id,
        path: "routes.ts",
      }),
    });
    if (options.seed) yield* options.seed(test);
    const job = yield* test.run(
      test.service.create(test.input, principal, `production-security-${Math.random()}`),
    );
    yield* test.run(test.service.drain());
    const state = yield* test.run(test.service.inspect(job.id, principal));
    const events = yield* test.run(test.rig.store.events(job.id));
    if (!test.ledger) return yield* Effect.die("Production security ledger is unavailable.");
    const units = (yield* test.ledger.read(job.id)).units;
    return { test, job, state, events, units, seen };
  });

const providerBodyFor = (
  task: C.RoleTask,
  context: C.JsonObject,
  guidance: string,
): C.JsonObject => ({
  model: task.route.model,
  store: false,
  stream: true,
  include: ["reasoning.encrypted_content"],
  parallel_tool_calls: false,
  instructions: Runner.securityInstructions(
    RoleInstructions.buildRoleInstructions(task) +
      " Return exactly one final JSON RoleArtifact matching this schema: " +
      JSON.stringify(ToolDefinitions.inputSchema(C.RoleArtifact)),
    guidance,
  ),
  tools: ToolDefinitions.toolDefinitionsFor(guidance.length > 0).map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    strict: true,
    parameters: ToolDefinitions.inputSchema(tool.schema),
  })),
  input: [{ role: "user", content: JSON.stringify(context) }],
});

const runTwoFilePreparedReview = (securityMethod: "current" | "adapted") =>
  Effect.gen(function* () {
    const definition = scenarioDefinition("ownership");
    const head = new Map(definition.baseFiles.map((file) => [file.path, file.content]));
    for (const file of definition.changedFiles) head.set(file.path, file.content);
    const snapshotFiles = {
      base: definition.baseFiles.map((file) => ({ path: file.path, content: file.content })),
      head: [...head].map(([path, content]) => ({ path, content })),
    };
    const key = `preparation-budget-${securityMethod}`;
    const seen: SecuritySeen[] = [];
    const prepares: Array<{
      readonly materialId: string;
      readonly rawDigest: string;
      readonly origin: C.PreparationOriginV1;
      readonly taskId: C.TaskId;
      readonly bytes: number;
    }> = [];
    const scannerInvocations: Array<{
      readonly taskId: C.TaskId;
      readonly inputDigest: string;
    }> = [];
    const scripted = securityScriptedDispatch({
      seen,
      proposal: securityMethod === "adapted" ? "update" : "none",
      path: "server.mjs",
    });
    const ledger = securityMethod === "adapted" ? yield* makeSecurityLedger() : undefined;
    const providerRequests = 1;
    const test = yield* setup({
      preparation: { key },
      snapshotFiles,
      profile: (profile) => ({ ...profile, securityMethod }),
      ...(securityMethod === "adapted" ? { security: securityPlan(), ledger: ledger! } : {}),
      onPrepare: (material, window) =>
        Effect.sync(() => {
          prepares.push({
            materialId: material.id,
            rawDigest: NodeCrypto.createHash("sha256").update(material.bytes).digest("hex"),
            origin: material.origin,
            taskId: window.taskId,
            bytes: material.bytes.byteLength,
          });
        }),
      preparationIO: {
        acquire: (invocation) => {
          scannerInvocations.push({
            taskId: invocation.taskId,
            inputDigest: NodeCrypto.createHash("sha256").update(invocation.input).digest("hex"),
          });
          return Effect.succeed({
            writeInput: () => Effect.void,
            closeInput: () => Effect.void,
            stdout: Stream.make(Buffer.from("[]")),
            stderr: Stream.empty,
            terminate: () => Effect.void,
            kill: () => Effect.void,
            closed: Effect.succeed({ exitCode: 0 }),
          });
        },
      },
      dispatch: (task, tools, input, signal, store) =>
        Effect.gen(function* () {
          const context = yield* input.context(task);
          const guidance = input.securityGuidance ? yield* input.securityGuidance(task) : "";
          for (let request = 0; request < providerRequests; request++)
            yield* input.finalizeProviderBody(
              task,
              "responses",
              task.route.connectionId,
              providerBodyFor(task, context, guidance),
              key,
            );
          const result = yield* scripted(task, tools, input, signal, store);
          if (task.role === "discovery" && result.artifact?.role === "discovery") {
            const snapshot = yield* store.getSnapshot(task.snapshotId);
            return {
              ...result,
              artifact: {
                ...result.artifact,
                reviewedPaths:
                  snapshot?.files.map((file) => file.path) ?? result.artifact.reviewedPaths,
              },
            };
          }
          return result;
        }),
    });
    const job = yield* test.run(
      test.service.create(test.input, principal, `preparation-budget-${securityMethod}`),
    );
    yield* test.run(test.service.drain());
    const state = yield* test.run(test.service.inspect(job.id, principal));
    const events = yield* test.run(test.rig.store.events(job.id));
    const tasks = yield* test.run(test.rig.store.listTasks(job.id));
    const observations = yield* test.run(test.preparationStore.list(job.id));
    const roleOf = new Map(tasks.map((task) => [task.id, task.role]));
    const latest = new Map(observations.map((entry) => [entry.materialId, entry]));
    const byRole = new Map<string, number>();
    const byOrigin = new Map<string, number>();
    for (const entry of latest.values()) {
      const role = entry.taskId === null ? "none" : (roleOf.get(entry.taskId) ?? "unknown");
      byRole.set(role, (byRole.get(role) ?? 0) + 1);
      const origin = entry.origin;
      const bucket =
        origin.kind === "task-text"
          ? `task-text:${origin.field.split(".")[0]}`
          : `${origin.kind}:${origin.field}`;
      byOrigin.set(bucket, (byOrigin.get(bucket) ?? 0) + 1);
    }
    const byDigest = new Map<string, Set<string>>();
    for (const entry of latest.values()) {
      const ids = byDigest.get(entry.rawDigest) ?? new Set<string>();
      ids.add(entry.materialId);
      byDigest.set(entry.rawDigest, ids);
    }
    const metrics = {
      securityMethod,
      state: state.state,
      tasks: tasks.map((task) => task.role),
      attempts: prepares.length,
      distinctMaterialAttempts: new Set(prepares.map((entry) => entry.materialId)).size,
      admittedMaterials: latest.size,
      admittedByRole: Object.fromEntries([...byRole].sort()),
      admittedByOrigin: Object.fromEntries([...byOrigin].sort()),
      distinctContents: byDigest.size,
      contentsWithMultipleOrigins: [...byDigest.values()].filter((ids) => ids.size > 1).length,
      scannerInvocations: scannerInvocations.length,
      distinctScannerInputs: new Set(scannerInvocations.map((entry) => entry.inputDigest)).size,
    };
    return { test, job, state, events, metrics };
  });

it.effect.each(["current", "adapted"] as const)(
  "two_file_prepared_review_matches_content_not_origin_%s",
  (securityMethod) =>
    Effect.gen(function* () {
      const result = yield* runTwoFilePreparedReview(securityMethod);
      const limited = result.events.filter(
        (event) =>
          event.type === "task.limited" && event.payload.code === "PREPARATION_UNAVAILABLE",
      );
      expect(limited).toEqual([]);
      expect(result.state.state).toBe("completed");
      expect(result.metrics.contentsWithMultipleOrigins).toBeGreaterThan(0);
      expect(result.metrics.distinctContents).toBeLessThanOrEqual(256);
      // Provenance for every origin is retained even though the old origin ceiling is exceeded.
      expect(result.metrics.admittedMaterials).toBeGreaterThan(256);
      yield* result.test.dispose();
    }).pipe(Effect.scoped),
  // A full scripted review prepares several hundred inputs through the scanner.
  { timeout: 180_000 },
);

it.live("security_method_current_is_unchanged", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    try {
      const job = yield* test.run(test.service.create(test.input, principal, "current-method"));
      yield* test.run(test.service.drain());
      const state = yield* test.run(test.service.inspect(job.id, principal));
      const events = yield* test.run(test.rig.store.events(job.id));
      const tasks = yield* test.run(test.rig.store.listTasks(job.id));
      expect(state.state).toBe("completed");
      expect(events.some((event) => event.type.startsWith("security."))).toBe(false);
      expect(tasks).toHaveLength(4);
      expect(tasks.map((task) => task.role)).toEqual(
        expect.arrayContaining(["discovery", "investigation", "challenge", "reporting"]),
      );
      expect(
        yield* test.run(test.rig.store.getArtifact(decodeArtifactId("security-context-plan"))),
      ).toBeNull();
    } finally {
      yield* test.dispose();
    }
  }).pipe(Effect.scoped),
);

it.live("adapted_grants_context_and_guidance_to_roles", () =>
  Effect.gen(function* () {
    const seen: SecuritySeen[] = [];
    const result = yield* runAdaptedReview({ proposal: "update", seen });
    for (const role of ["discovery", "investigation", "challenge"] as const) {
      const entry = result.seen.find((item) => item.role === role);
      expect(entry, role).toBeDefined();
      expect(entry!.ids).toContain(decodeArtifactId("security-context-plan"));
      expect(entry!.ids).toContain(decodeArtifactId("security-guidance-security-plan-task"));
      expect(entry!.guidance).toContain("Bundled method guidance.");
    }
  }).pipe(Effect.scoped),
);

it.live("guidance_never_comes_from_repository_text", () =>
  Effect.gen(function* () {
    const seen: SecuritySeen[] = [];
    yield* runAdaptedReview({
      proposal: "none",
      seen,
      guidance: [{ id: "method", text: "Pinned product guidance only." }],
    });
    expect(seen.length).toBeGreaterThan(0);
    for (const entry of seen)
      if (entry.role !== "reporting")
        expect(entry.guidance).toBe("## method\n\nPinned product guidance only.");
    expect(seen.some((entry) => entry.guidance.includes("export const empty"))).toBe(false);
  }).pipe(Effect.scoped),
);

it.live("model_coverage_update_goes_through_ledger", () =>
  Effect.gen(function* () {
    const result = yield* runAdaptedReview({ proposal: "update" });
    const unit = result.units.find((item) => item.id === "unit-1");
    expect(unit?.disposition).toBe("investigated");
    expect(unit?.checks).toHaveLength(1);
    expect(unit?.checks[0]?.producerTaskId).toBe(
      result.seen.find((entry) => entry.role === "investigation")!.taskId,
    );
    // `supportedOutcome: observed` is a proposal; EvidencePolicy still assigns the state.
    const decisions = yield* result.test.run(result.test.rig.store.listDecisions(result.job.id));
    expect(decisions[0]?.evidenceState).toBe("Supported by source evidence");
  }).pipe(Effect.scoped),
);

it.live("coverage_evidence_reference_is_validated_in_flow", () =>
  Effect.gen(function* () {
    const result = yield* runAdaptedReview({ proposal: "update", foreignObservation: true });
    expect(
      result.events.some(
        (event) =>
          ["task.limited", "review.limited"].includes(event.type) &&
          event.payload.code === "EVIDENCE_REFERENCE_INVALID",
      ),
    ).toBe(true);
    expect(result.units.find((item) => item.id === "unit-1")?.disposition).toBe("unfinished");
  }).pipe(Effect.scoped),
);

it.live("hypothesis_without_actor_resource_rule_is_rejected_in_flow", () =>
  Effect.gen(function* () {
    const result = yield* runAdaptedReview({ proposal: "invalid-hypothesis" });
    const unit = result.units.find((item) => item.id === "unit-1");
    expect(unit?.disposition).toBe("unfinished");
    const investigation = result.seen.find((entry) => entry.role === "investigation")!;
    expect(
      yield* result.test.run(
        result.test.rig.store.getArtifact(
          decodeArtifactId(`security-hypothesis-${investigation.taskId}`),
        ),
      ),
    ).toBeNull();
    expect(
      result.events.some(
        (event) =>
          ["task.limited", "review.limited"].includes(event.type) &&
          event.payload.code === "SECURITY_HYPOTHESIS_INVALID",
      ),
    ).toBe(true);
  }).pipe(Effect.scoped),
);

it.live("challenge_runs_in_fresh_task_without_investigator_transcript", () =>
  Effect.gen(function* () {
    let challenge: C.JsonObject | null = null;
    const result = yield* runAdaptedReview({
      proposal: "update",
      challengeContext: (context) => {
        challenge = context;
      },
    });
    expect(challenge).not.toBeNull();
    const artifacts = (challenge as unknown as { artifacts: C.JsonObject[] }).artifacts;
    const investigatorTranscript = artifacts.some(
      (artifact) =>
        artifact.kind === "role-artifact" &&
        typeof artifact.content === "object" &&
        artifact.content !== null &&
        "role" in artifact.content &&
        artifact.content.role === "investigation",
    );
    expect(investigatorTranscript).toBe(false);
    expect(artifacts.some((artifact) => artifact.kind === "security-hypothesis")).toBe(true);
    const investigation = result.seen.find((entry) => entry.role === "investigation")!;
    const challengeTask = result.seen.find((entry) => entry.role === "challenge")!;
    expect(challengeTask.taskId).not.toBe(investigation.taskId);
  }).pipe(Effect.scoped),
);

it.live("verification_reserve_is_honored_in_flow", () =>
  Effect.gen(function* () {
    const result = yield* runAdaptedReview({ modelRequests: 2, reserveRequests: 2 });
    expect(result.seen.map((entry) => entry.role)).toEqual(["reporting"]);
    const planned = result.events.find((event) => event.type === "security.planned");
    expect(planned?.payload.reserved).toMatchObject({ modelRequests: 2 });
    expect(result.state.state).toBe("partial");
  }).pipe(Effect.scoped),
);

it.live("budget_exhaustion_leaves_units_unfinished_in_flow", () =>
  Effect.gen(function* () {
    const result = yield* runAdaptedReview({
      modelRequests: 2,
      reserveRequests: 2,
      units: [securityUnit("unit-1"), securityUnit("unit-2")],
    });
    expect(result.state.state).toBe("partial");
    expect(result.units.map((unit) => unit.disposition)).toEqual(["unfinished", "unfinished"]);
    expect(result.units.every((unit) => unit.remainingWork.length > 0)).toBe(true);
    expect((yield* result.ledger.read(result.job.id)).closedReason).toBe("budget_exhausted");
  }).pipe(Effect.scoped),
);

it.live("adapted_plans_with_production_inputs", () =>
  Effect.gen(function* () {
    const requirement = {
      id: "requirement-notes",
      source: "owner",
      revision: "1",
      text: "Only owners may read notes.",
      digest: hash("Only owners may read notes."),
    };
    const result = yield* runProductionReview({
      proposal: "update",
      requirements: [requirement],
    });
    expect(
      result.events.some(
        (event) =>
          event.type === "review.limited" && event.payload.code === "SECURITY_PLAN_UNAVAILABLE",
      ),
    ).toBe(false);
    const planned = result.events.find((event) => event.type === "security.planned");
    expect(planned).toBeDefined();
    const context = yield* result.test.run(
      result.test.rig.store.getArtifact(decodeArtifactId(planned!.payload.contextId as string)),
    );
    expect(context).not.toBeNull();
    const securityContext = decodeSecurityContext(context!.content);
    expect(securityContext.entries.map((entry) => entry.summary)).toContain("GET /notes/:id");
    expect(
      securityContext.entries.some(
        (entry) => entry.kind === "protected_resource" && entry.basis === "assumption",
      ),
    ).toBe(true);
    expect(result.units.map((unit) => unit.id)).toContain(routeUnitIdentity().id);
    expect(result.units[0]?.disposition).toBe("investigated");
  }).pipe(Effect.scoped),
);

it.live("adapted_without_previous_review_starts_fresh", () =>
  Effect.gen(function* () {
    const result = yield* runProductionReview();
    expect(result.events.some((event) => event.type === "security.reused")).toBe(false);
    expect(result.units).toHaveLength(1);
    expect(result.units[0]?.disposition).toBe("unfinished");
    expect(result.units[0]?.checks).toEqual([]);
  }).pipe(Effect.scoped),
);

it.live("adapted_reuses_unchanged_units_from_previous_review", () =>
  Effect.gen(function* () {
    const { id } = routeUnitIdentity();
    const result = yield* runProductionReview({
      seed: (test) => seedPreviousReview(test, test.snapshots[1]!),
    });
    const reused = result.events.find((event) => event.type === "security.reused");
    expect(reused).toBeDefined();
    expect(reused!.payload.reused as ReadonlyArray<string>).toContain(id);
    expect(result.units.find((unit) => unit.id === id)?.disposition).toBe("investigated");
  }).pipe(Effect.scoped),
);

it.live("reopened_unit_is_pending_and_evidence_historical", () =>
  Effect.gen(function* () {
    const { id } = routeUnitIdentity();
    const observation = decodeFixtureObservationId("observation-old");
    const result = yield* runProductionReview({
      seed: (test) =>
        Effect.gen(function* () {
          const base = test.snapshots[1]!;
          const previous = decodeSourceSnapshot({
            ...base,
            id: "previous-reviewed-snapshot",
            files: base.files.map((file) =>
              file.path === "routes.ts" ? { ...file, digest: hash("previous source") } : file,
            ),
          });
          yield* seedPreviousReview(test, previous, "investigated", [observation]);
        }),
    });
    const reused = result.events.find((event) => event.type === "security.reused");
    expect(reused).toBeDefined();
    const payload = reused!.payload as {
      reopened: ReadonlyArray<string>;
      historical: ReadonlyArray<string>;
      seeded: ReadonlyArray<{
        id: string;
        disposition: string;
        evidenceRefs: ReadonlyArray<string>;
      }>;
    };
    expect(payload.reopened).toContain(id);
    expect(payload.historical).toContain(observation);
    const seeded = payload.seeded.find((unit) => unit.id === id);
    expect(seeded?.disposition).toBe("pending");
    expect(seeded?.evidenceRefs).toEqual([]);
    expect(result.units.find((unit) => unit.id === id)?.disposition).toBe("unfinished");
  }).pipe(Effect.scoped),
);

it.live("blocked_prior_unit_stays_visible_on_reuse", () =>
  Effect.gen(function* () {
    const { id } = routeUnitIdentity();
    const result = yield* runProductionReview({
      seed: (test) => seedPreviousReview(test, test.snapshots[1]!, "blocked"),
    });
    const reused = result.events.find((event) => event.type === "security.reused");
    expect(reused).toBeDefined();
    const payload = reused!.payload as {
      carriedBlocked: ReadonlyArray<string>;
      seeded: ReadonlyArray<{ id: string; disposition: string; blockers: ReadonlyArray<string> }>;
    };
    expect(payload.carriedBlocked).toContain(id);
    const seeded = payload.seeded.find((unit) => unit.id === id);
    expect(seeded?.disposition).toBe("blocked");
    expect(seeded?.blockers).toContain("The prepared target was unavailable.");
    const unit = result.units.find((entry) => entry.id === id);
    expect(unit).toBeDefined();
    expect(unit?.disposition).not.toBe("investigated");
    expect(unit?.blockers).toContain("The prepared target was unavailable.");
  }).pipe(Effect.scoped),
);

it.live("current_profile_never_calls_reuse", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const reuse = CoverageReuse.CoverageReuse.of({
      carryForward: () =>
        Effect.sync(() => calls.push("carryForward")).pipe(
          Effect.as({
            reused: [] as ReadonlyArray<C.CoverageUnitId>,
            reopened: [] as ReadonlyArray<C.CoverageUnitId>,
            carriedBlocked: [] as ReadonlyArray<C.CoverageUnitId>,
            historical: [] as ReadonlyArray<C.ObservationId>,
          }),
        ),
      retained: () => Effect.sync(() => calls.push("retained")).pipe(Effect.as([])),
    });
    const ledger = yield* makeSecurityLedger();
    const test = yield* setup({
      profile: (profile) => ({ ...profile, securityMethod: "current" }),
      ledger,
      reuse,
      sourceText: routeSource,
      sourceFilename: "routes.ts",
    });
    yield* seedPreviousReview(test, test.snapshots[1]!);
    yield* test.run(test.service.create(test.input, principal, "current-no-reuse"));
    yield* test.run(test.service.drain());
    expect(calls).toEqual([]);
  }).pipe(Effect.scoped),
);

it.live.each(["TIME_LIMIT", "REQUEST_LIMIT"] as const)(
  "challenge_%s_closes_coverage_as_budget_exhausted",
  (challengeFailure) =>
    Effect.gen(function* () {
      const result = yield* runAdaptedReview({ challengeFailure });
      expect(result.state.state).toBe("partial");
      expect(
        result.events.some(
          (event) =>
            event.type === "task.limited" && String(event.payload.code).includes(challengeFailure),
        ),
      ).toBe(true);
      expect((yield* result.ledger.read(result.job.id)).closedReason).toBe("budget_exhausted");
      expect(result.units.every((unit) => unit.disposition === "unfinished")).toBe(true);
    }).pipe(Effect.scoped),
);

it.live("explicit_cancellation_takes_precedence_over_a_challenge_budget_limit", () =>
  Effect.gen(function* () {
    const result = yield* runAdaptedReview({
      challengeFailure: "TIME_LIMIT",
      cancelOnChallenge: true,
    });
    expect(result.state.state).toBe("cancelled");
    expect((yield* result.ledger.read(result.job.id)).closedReason).toBe("cancelled");
  }).pipe(Effect.scoped),
);

it.live.each([
  "confirmed",
  "cancelled",
  "completed-unknown",
  "cancelled-unknown",
  "job-expired",
  "owner-cancelled",
  "failed",
] as const)("reporting reserve after late challenge requires confirmed stop: %s", (outcome) =>
  Effect.gen(function* () {
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const result = yield* runAdaptedReview({
        jobMs: 20000,
        modelRequests: 24,
        challengeOutcome: (output, task, store) =>
          Effect.gen(function* () {
            const events = yield* store.events(task.reviewId);
            const planned = events.find((event) => event.type === "security.planned")!;
            const allocation = planned.payload.reporting as { cutoff: number; jobDeadline: number };
            const dispatch = events.find(
              (event) => event.type === "task.dispatch" && event.payload.taskId === task.id,
            )!;
            expect(dispatch.payload.deadline).toBe(allocation.cutoff);
            now = outcome === "job-expired" ? allocation.jobDeadline + 1 : allocation.cutoff + 1;
            if (outcome === "owner-cancelled")
              yield* store.updateJob(task.reviewId, {
                state: "cancelling",
                cancellationReason: "Owner cancelled.",
              });
            if (outcome === "failed")
              return yield* Runner.error("DISPATCHED_TIME_LIMIT", "Stop was not confirmed.");
            if (outcome === "completed-unknown") {
              expect(output.status).toBe("completed");
              expect(output.artifact?.role).toBe("challenge");
            }
            return {
              ...output,
              ...(outcome === "completed-unknown" || outcome === "cancelled-unknown"
                ? { remoteStop: "unknown" as const }
                : {}),
              ...(outcome === "cancelled" || outcome === "cancelled-unknown"
                ? { status: "cancelled" as const, artifact: null }
                : {}),
            };
          }),
      });
      try {
        const roles = result.seen.map((entry) => entry.role);
        const reporting = outcome === "confirmed" || outcome === "cancelled";
        expect(roles.includes("reporting")).toBe(reporting);
        const requests = result.events.filter((event) => event.type === "model.request-reserved");
        expect(requests.length).toBeLessThanOrEqual(24);
        expect(
          requests.filter(
            (event) =>
              result.seen.find((entry) => entry.taskId === event.payload.taskId)?.role ===
              "reporting",
          ),
        ).toHaveLength(reporting ? 1 : 0);
        const tasks = yield* result.test.run(result.test.rig.store.listTasks(result.job.id));
        if (outcome === "completed-unknown" || outcome === "cancelled-unknown") {
          const challenge = tasks.find((task) => task.role === "challenge")!;
          const attempts = yield* result.test.run(
            result.test.rig.store.listAttempts(result.job.id),
          );
          expect(attempts.find((attempt) => attempt.taskId === challenge.id)).toMatchObject({
            state: "uncertain",
            remoteStop: "unknown",
          });
          expect(tasks.some((task) => task.role === "reporting")).toBe(false);
        }
        const acceptedAt = Date.parse(
          result.events.find((event) => event.type === "review.accepted")!.at,
        );
        for (const event of result.events.filter((event) => event.type === "task.dispatch"))
          expect(event.payload.deadline as number).toBeLessThanOrEqual(acceptedAt + 20000);
        if (reporting) {
          expect(tasks.find((task) => task.role === "reporting")!.remaining.jobMs).toBeGreaterThan(
            2000,
          );
          expect(
            result.events.some(
              (event) => event.type === "task.completed" && event.payload.role === "reporting",
            ),
          ).toBe(true);
          expect(
            result.events.some(
              (event) => event.type === "task.completed" && event.payload.role === "challenge",
            ),
          ).toBe(false);
        }
      } finally {
        yield* result.test.dispose();
      }
    } finally {
      clock.mockRestore();
    }
  }).pipe(Effect.scoped),
);

it.live(
  "reporting request reserve rejects the next challenge request without spending the last request",
  () =>
    Effect.gen(function* () {
      let denied: C.ReviewError | null = null;
      const result = yield* runAdaptedReview({
        modelRequests: 6,
        challengeOutcome: (output, task) =>
          Effect.gen(function* () {
            const budget = yield* Runner.RequestBudget;
            yield* budget.reserve(task, "responses-request");
            yield* budget.reserve(task, "responses-request");
            const next = yield* Effect.result(budget.reserve(task, "responses-request"));
            expect(next._tag).toBe("Failure");
            if (next._tag === "Failure") denied = next.failure;
            return output;
          }),
      });
      try {
        expect(denied).toMatchObject({ code: "SECURITY_REPORTING_RESERVE_HELD" });
        const reservations = result.events.filter(
          (event) => event.type === "model.request-reserved",
        );
        expect(reservations).toHaveLength(6);
        expect(result.seen.at(-1)?.role).toBe("reporting");
        expect(reservations.at(-1)?.payload.taskId).toBe(result.seen.at(-1)?.taskId);
      } finally {
        yield* result.test.dispose();
      }
    }).pipe(Effect.scoped),
);

it.effect("current_security_method_keeps_preparation_and_reporting_time_before_another_round", () =>
  Effect.gen(function* () {
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const seen: SecuritySeen[] = [];
    const scripted = securityScriptedDispatch({ seen });
    try {
      const test = yield* setup({
        profile: (profile) => ({
          ...profile,
          securityMethod: "current",
          limits: { ...profile.limits, jobMs: 600000, taskMs: 240000 },
        }),
        dispatch: (task, tools, input, signal, store) =>
          scripted(task, tools, input, signal, store).pipe(
            // The first round spends most of the job without a real sleep.
            Effect.tap(() =>
              Effect.sync(() => {
                // Each stays inside its own task deadline; together they leave < 360 s.
                if (task.role === "discovery") now += 30000;
                if (task.role === "investigation") now += 220000;
              }),
            ),
          ),
      });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, "current-reporting-reserve"),
        );
        yield* test.run(test.service.drain());
        const events = yield* test.run(test.rig.store.events(job.id));
        expect(seen.map((entry) => entry.role)).toEqual([
          "discovery",
          "investigation",
          "reporting",
        ]);
        expect(
          events
            .filter((event) => event.type === "task.dispatch")
            .map((event) => event.payload.role),
        ).toEqual(["discovery", "investigation", "reporting"]);
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "review.limited",
            payload: expect.objectContaining({
              role: "challenge",
              code: "REPORTING_RESERVE_HELD",
            }),
          }),
        );
        const reporting = (yield* test.run(test.rig.store.listTasks(job.id))).find(
          (task) => task.role === "reporting",
        )!;
        expect(reporting.remaining.jobMs).toBeGreaterThan(270000);
        expect(
          events.some(
            (event) => event.type === "task.completed" && event.payload.role === "reporting",
          ),
        ).toBe(true);
        expect((yield* test.run(test.service.inspect(job.id, principal))).state).toBe("partial");
        const exported = (yield* test.run(test.service.export(job.id, principal, "json"))).content;
        expect(exported).toContain("challenge for");
        expect(exported).toContain("is missing");
      } finally {
        yield* test.dispose();
      }
    } finally {
      clock.mockRestore();
    }
  }).pipe(Effect.scoped),
);

it.effect("current_security_method_runs_every_round_when_the_reporting_reserve_fits", () =>
  Effect.gen(function* () {
    const seen: SecuritySeen[] = [];
    const test = yield* setup({
      profile: (profile) => ({ ...profile, securityMethod: "current" }),
      dispatch: securityScriptedDispatch({ seen }),
    });
    try {
      const job = yield* test.run(test.service.create(test.input, principal, "current-ample-time"));
      yield* test.run(test.service.drain());
      const events = yield* test.run(test.rig.store.events(job.id));
      expect(seen.map((entry) => entry.role)).toEqual([
        "discovery",
        "investigation",
        "challenge",
        "reporting",
      ]);
      expect(
        events.some(
          (event) =>
            event.type === "review.limited" && event.payload.code === "REPORTING_RESERVE_HELD",
        ),
      ).toBe(false);
      expect(
        events.some(
          (event) => event.type === "task.completed" && event.payload.role === "reporting",
        ),
      ).toBe(true);
    } finally {
      yield* test.dispose();
    }
  }).pipe(Effect.scoped),
);

it.effect("current_security_method_fences_a_late_round_at_the_reporting_reserve", () =>
  Effect.gen(function* () {
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const seen: SecuritySeen[] = [];
    const scripted = securityScriptedDispatch({ seen });
    try {
      const test = yield* setup({
        profile: (profile) => ({
          ...profile,
          securityMethod: "current",
          limits: { ...profile.limits, jobMs: 600000, taskMs: 240000 },
        }),
        dispatch: (task, tools, input, signal, store) =>
          scripted(task, tools, input, signal, store).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (task.role === "investigation") now += 100000;
              }),
            ),
          ),
      });
      try {
        const job = yield* test.run(
          test.service.create(test.input, principal, "current-fenced-round"),
        );
        yield* test.run(test.service.drain());
        expect(seen.map((entry) => entry.role)).toEqual([
          "discovery",
          "investigation",
          "challenge",
          "reporting",
        ]);
        const tasks = yield* test.run(test.rig.store.listTasks(job.id));
        const challenge = tasks.find((task) => task.role === "challenge")!;
        // About 500 s remain after investigation; the 270 s reserve leaves the challenge 230 s.
        expect(challenge.remaining.taskMs).toBeLessThanOrEqual(231000);
        expect(challenge.remaining.taskMs).toBeGreaterThan(200000);
        const reporting = tasks.find((task) => task.role === "reporting")!;
        expect(reporting.remaining.jobMs).toBeGreaterThan(270000);
      } finally {
        yield* test.dispose();
      }
    } finally {
      clock.mockRestore();
    }
  }).pipe(Effect.scoped),
);
