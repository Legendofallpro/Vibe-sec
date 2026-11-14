import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema, Stream } from "effect";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as PreparationStore from "../input/SecretPreparationStore.ts";
import * as Preparation from "../input/SecretPreparation.ts";
import * as Guard from "../input/CredentialGuard.ts";
import * as Scanner from "../input/ScannerProcess.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Containers from "../worker/ContainerController.ts";
import * as Input from "../input/ModelInput.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Source from "../SourceAccess.ts";
import type { FrozenPreparationConfiguration } from "../input/PreparationConfiguration.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import * as Runner from "../runners/ReviewRunner.ts";
import { bindTaskFocus } from "../TaskFocus.ts";
import type { CredentialStore } from "../CredentialStore.ts";
import * as Results from "../worker/VitestResult.ts";
type CredentialsLookup = CredentialStore["Service"]["resolveExact"];
const decodeConfigurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const decodeResponsesConnection = Schema.decodeUnknownSync(
  Configuration.ResponsesConnectionConfiguration,
);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeProfile = Schema.decodeUnknownSync(C.SavedReviewProfile);
const decodeJob = Schema.decodeUnknownSync(C.ReviewJob);
const decodeTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeCheckRequest = Schema.decodeUnknownSync(C.CheckRequest);
const decodeCheckObservation = Schema.decodeUnknownSync(C.CheckObservation);
const decodeDiagnosticObservation = Schema.decodeUnknownSync(C.DiagnosticObservation);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
export const execution = Schema.decodeUnknownSync(Configuration.ReviewExecutionConfigurationV2)({
  id: "task3-prepared-execution",
  runtime: null,
  preparation: { registry: "", commands: [] },
  scripts: false,
  schemaVersion: 2,
  secretPreparation: {
    mode: "trusted-static-host-v1",
    installationId: "synthetic-installation",
    rulesId: "synthetic-rules",
    modelInputPolicy: "closed-model-text-v1",
    trustAcknowledgement: {
      contractId: "trusted-host-secret-preparation-v1",
      contractDigest: "a".repeat(64),
    },
  },
});
export const qualified = (
  execution: Configuration.ReviewExecutionConfigurationV2,
): FrozenPreparationConfiguration => ({
  kind: "closed-model-text-v1",
  selection: execution.secretPreparation,
  ...PreparationStore.preparationDigests(execution),
  availability: {
    state: "qualified-host",
    installation: {
      id: decodeConfigurationId("synthetic-installation"),
      executable: {
        path: "/synthetic/scanner",
        sha256: "b".repeat(64),
        device: "1",
        inode: "2",
        sizeBytes: 1,
      },
      actualVersion: "synthetic-1",
      platform: "synthetic",
      architecture: "synthetic",
      protocolId: "gitleaks-stdin-unredacted-v1",
      toolSourceRef: "synthetic-only",
      qualificationEvidenceId: decodeConfigurationId("synthetic-qualification"),
    },
    rules: {
      id: decodeConfigurationId("synthetic-rules"),
      rules: {
        path: "/synthetic/rules",
        sha256: hash(
          'title = "Review standalone secret rules"\n\n[[rules]]\nid = "fixture-rule"\nregex = "secret=(.+)"\nsecretGroup = 1\nkeywords = ["secret"]\n',
        ),
        device: "1",
        inode: "3",
        sizeBytes: 132,
      },
      emptyIgnore: {
        path: "/synthetic/ignore",
        sha256: hash(""),
        device: "1",
        inode: "4",
        sizeBytes: 0,
      },
      descriptors: [
        { id: "fixture-rule", contentRegex: "secret=(.+)", secretGroup: 1, keywords: ["secret"] },
      ],
      declaredClasses: ["synthetic-only"],
      omissions: ["physical-qualification-unverified"],
      qualificationEvidenceId: decodeConfigurationId("synthetic-qualification"),
    },
  },
});

/** Synthetic external ports only. Real store, private guard, scanner controller and session. */
export const sessionLayer = (
  keys: ReadonlyMap<C.ConnectionId, string> = new Map(),
  suppliedIO?: Scanner.ScannerProcessIO["Service"],
  lookup?: CredentialsLookup,
) =>
  Preparation.layer.pipe(
    Layer.provide(Layer.mergeAll(Guard.layer, Scanner.layer)),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          Scanner.ScannerProcessIO,
          suppliedIO ?? {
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
        ),
        Containers.capacityLayer,
        Layer.succeed(Settings.CredentialAccess, {
          get: () =>
            Effect.succeed({
              put: () => Effect.void,
              remove: () => Effect.void,
              resolve: (id) =>
                keys.has(id)
                  ? Effect.succeed(keys.get(id)!)
                  : Effect.fail(
                      new C.ReviewError({
                        code: "CREDENTIAL_UNAVAILABLE",
                        message: "Synthetic missing credential.",
                        field: null,
                        retry: "none",
                      }),
                    ),
              resolveExact: (id) =>
                lookup
                  ? lookup(id)
                  : Effect.succeed(
                      keys.has(id)
                        ? { state: "present" as const, value: keys.get(id)! }
                        : { state: "absent" as const },
                    ),
            }),
        }),
      ),
    ),
    Layer.provideMerge(PreparationStore.layer),
    Layer.provideMerge(Configuration.layer),
  );

const unavailable = () =>
  Effect.fail(
    new C.ReviewError({
      code: "SYNTHETIC_UNAVAILABLE",
      message: "Synthetic unavailable operation.",
      field: null,
      retry: "none",
    }),
  );
/** Explicit legacy test session. It records no preparation or host qualification. */
export const legacySession: Preparation.SecretPreparation["Service"] = {
  mode: "legacy-unprepared",
  prepare: unavailable,
  readView: unavailable,
  summary: unavailable,
  registerSelected: unavailable,
  assertNoKnownValue: () => Effect.void,
  sealOutput: () => unavailable(),
  finalizeProviderBody: (_task, _id, body) =>
    Effect.succeed({
      body,
      serializedBody: JSON.stringify(body),
      bodyDigest: hash(JSON.stringify(body)),
      observationIds: [],
    }),
  sealProviderRequest: (_task, _selection, _id, body) => {
    const frozen = structuredClone(body);
    const freeze = (value: unknown): void => {
      if (value !== null && typeof value === "object") {
        Object.freeze(value);
        for (const child of Object.values(value)) freeze(child);
      }
    };
    freeze(frozen);
    return Effect.succeed({
      body: frozen,
      serializedBody: JSON.stringify(frozen),
      bodyDigest: hash(JSON.stringify(frozen)),
      observationIds: [],
    });
  },
  close: () => Effect.void,
};
/** Fixtures explicitly provide legacy capability; production has no implicit fallback. */
export const legacyInputLayer = Layer.effect(
  Input.ModelInput,
  Effect.gen(function* () {
    const store = yield* Reviews.ReviewStore;
    const source = yield* Source.SourceAccess;
    const service = (task: C.RoleTask) =>
      Input.ModelInput.pipe(
        Effect.provide(
          Input.layer(task, {
            taskId: task.id,
            window: {
              taskId: task.id,
              taskDeadline: Number.MAX_SAFE_INTEGER,
              jobDeadline: Number.MAX_SAFE_INTEGER,
              preparationDeadline: Number.MAX_SAFE_INTEGER,
            },
            signal: new AbortController().signal,
            inputOwned: { retainUntil: () => Effect.void },
          }),
        ),
        Effect.provideService(Reviews.ReviewStore, store),
        Effect.provideService(Source.SourceAccess, source),
        Effect.provideService(Preparation.SecretPreparation, legacySession),
      );
    return Input.ModelInput.of({
      mode: "legacy-unprepared",
      retain: (_task, operation) => operation,
      registerSelected: (task, id, key) =>
        Effect.flatMap(service(task), (input) => input.registerSelected(task, id, key)),
      context: (task) => Effect.flatMap(service(task), (input) => input.context(task)),
      source: (task, id, path) =>
        Effect.flatMap(service(task), (input) => input.source(task, id, path)),
      search: (task, id, query) =>
        Effect.flatMap(service(task), (input) => input.search(task, id, query)),
      projectArtifact: (task, id) =>
        Effect.flatMap(service(task), (input) => input.projectArtifact(task, id)),
      projectResult: (_task, _kind, value) => Effect.succeed(value),
      assertSafeOutput: () => Effect.void,
      requireRequirements: (task, ids) =>
        Effect.flatMap(service(task), (input) => input.requireRequirements(task, ids)),
      finalizeProviderBody: (task, selection, id, body, key) =>
        legacySession.sealProviderRequest(task, selection, id, body, key),
      preflight: (task) =>
        Effect.asVoid(Effect.flatMap(service(task), (input) => input.preflight(task))),
    });
  }),
);
/** No material reads are needed by resolver dispatch-only fixtures. */
export const legacyInput: Input.ModelInput["Service"] = {
  mode: "legacy-unprepared",
  retain: (_task, operation) => operation,
  registerSelected: unavailable,
  context: unavailable,
  source: unavailable,
  search: unavailable,
  projectArtifact: unavailable,
  projectResult: (_task, _kind, value) => Effect.succeed(value),
  assertSafeOutput: () => Effect.void,
  requireRequirements: () => Effect.void,
  finalizeProviderBody: (task, selection, id, body, key) =>
    legacySession.sealProviderRequest(task, selection, id, body, key),
  preflight: () => Effect.void,
};
export const legacyFactoryLayer = Layer.succeed(Preparation.SecretPreparationFactory, {
  open: (_job, configuration) => Effect.succeed({ ...legacySession, mode: configuration.kind }),
});

/** Real common input/session and SQL admission, with synthetic credentials and source only. */
export const directFixture = (
  options: {
    readonly connection?: Exclude<
      Configuration.ConnectionConfiguration,
      { readonly kind: "claude-native" }
    >;
    readonly fallbackKey?: string;
    readonly selectedKey?: string;
    readonly requirement?: string;
    readonly sourceText?: string;
    readonly inheritedText?: string;
    readonly inheritedCheckText?: string;
    readonly securityMethod?: "current" | "adapted";
    readonly securityGuidance?: ReadonlyArray<{ readonly id: string; readonly text: string }>;
    readonly scannerTriage?: boolean;
    readonly lookup?: CredentialsLookup;
    readonly unsupportedSource?: boolean;
    readonly extraPath?: string;
    readonly useFallback?: boolean;
    readonly scannerIO?: Scanner.ScannerProcessIO["Service"];
  } = {},
) => {
  const selected =
    options.connection ??
    decodeResponsesConnection({
      id: "task4-responses",
      identity: "task4-responses-v1",
      label: "Synthetic",
      kind: "openai-responses",
      endpoint: "https://example.invalid/responses",
    });
  const fallback = {
    ...selected,
    id: decodeConnectionId("task4-fallback"),
    identity: "task4-fallback-v1",
  };
  const model =
    selected.kind === "chat-completions" && selected.dialect === "openrouter-strict-v1"
      ? "vendor/fixture-model"
      : "fixture-model";
  const route = {
    connectionId: selected.id,
    model,
    options: {},
    fallback: { connectionId: fallback.id, model, options: {} },
  };
  const profile = decodeProfile({
    id: "task4-profile",
    version: 1,
    ...(options.securityMethod === undefined ? {} : { securityMethod: options.securityMethod }),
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
  const text = options.sourceText ?? "ordinary source text";
  const job = decodeJob({
    id: "task4-review",
    state: "queued",
    input: {
      repositoryId: "task4-repository",
      mode: "automatic",
      input: { kind: "saved", baseRef: "base" },
      profileId: profile.id,
      profileVersion: 1,
      requirements: [
        {
          id: "task4-requirement",
          source: "owner",
          revision: "1",
          text: options.requirement ?? text,
          digest: hash(options.requirement ?? text),
        },
      ],
      exclusions: [],
      limits: null,
      targetProfileId: null,
    },
    snapshotId: "task4-snapshot",
    baseSnapshotId: "task4-snapshot",
    profile,
    cancellationReason: null,
  });
  const scannerLeadId = decodeArtifactId(
    Reviews.diagnosticArtifactId("leads", job.id, "task4-diagnostic"),
  );
  const task = decodeTask({
    id: "task4-task",
    reviewId: job.id,
    snapshotId: job.snapshotId,
    role: options.scannerTriage ? "investigation" : "discovery",
    route: options.useFallback ? { ...route.fallback, fallback: null } : route,
    remaining: profile.limits,
    contextArtifactIds: [
      ...(options.inheritedText ? ["task4-inherited-role"] : []),
      ...(options.securityGuidance ? ["security-guidance-task4"] : []),
      ...(options.scannerTriage ? [scannerLeadId] : []),
    ],
  });
  const keys = new Map([
    [selected.id, options.selectedKey ?? "task4-selected-key"],
    [fallback.id, options.fallbackKey ?? "task4-fallback-key"],
  ]);
  const controller = new AbortController();
  const layer = PreparationStore.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(Configuration.layer, Reviews.layer)),
    Layer.provideMerge(SqlitePersistenceMemory),
  );
  const use = <A, E, R>(
    work: (rig: {
      readonly task: C.RoleTask;
      readonly job: C.ReviewJob;
      readonly store: Reviews.ReviewStore["Service"];
      readonly config: Configuration.ReviewConfigurationStore["Service"];
      readonly preparationStore: PreparationStore.SecretPreparationStore["Service"];
      readonly session: Preparation.SecretPreparation["Service"];
      readonly input: Input.ModelInput["Service"];
      readonly connection: Exclude<
        Configuration.ConnectionConfiguration,
        { readonly kind: "claude-native" }
      >;
      readonly keys: Map<C.ConnectionId, string>;
    }) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const startedAt = Date.now();
      const config = yield* Configuration.ReviewConfigurationStore;
      const store = yield* Reviews.ReviewStore;
      const preparationStore = yield* PreparationStore.SecretPreparationStore;
      yield* config.putConnection(selected);
      yield* config.putConnection(fallback);
      yield* config.putExecution(execution);
      yield* config.appendProfile({ profile, executionId: execution.id }, 0);
      yield* store.putSnapshot(
        decodeSnapshot({
          id: job.snapshotId,
          repositoryId: job.input.repositoryId,
          root: "/task4/synthetic",
          baseCommit: "base",
          headCommit: null,
          files: [
            { path: "app.ts", digest: hash(text), mode: 420, kind: "file" },
            ...(options.extraPath
              ? [{ path: options.extraPath, digest: hash(text), mode: 420, kind: "file" }]
              : []),
          ],
          requirementsDigest: "requirements",
          configDigest: "configuration",
        }),
      );
      yield* store.accept(job, "owner", "task4-idempotency", "task4-original-receipt");
      yield* store.updateJob(job.id, { state: "running" });
      yield* store.appendNext(job.id, {
        type: "execution.selected",
        handler: "information",
        intentId: "execution-selection",
        at: new Date(0).toISOString(),
        payload: { identity: execution.id },
      });
      yield* store.appendNext(job.id, {
        type: "review.start",
        handler: "dispatch",
        intentId: "review-pipeline",
        at: new Date(0).toISOString(),
        payload: { operation: "review.pipeline", executionIdentity: execution.id },
      });
      const canonical = (value: unknown): string =>
        JSON.stringify(value, (_key, item: unknown) =>
          item !== null && typeof item === "object" && !Array.isArray(item)
            ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")))
            : item,
        );
      if (options.scannerTriage) {
        const rawId = decodeArtifactId("task4-diagnostic-raw");
        const observation = decodeDiagnosticObservation({
          id: "task4-diagnostic",
          request: {
            snapshotId: task.snapshotId,
            tool: "semgrep-ce",
            configurationDigest: hash("configuration"),
            advisoryDigest: null,
          },
          toolVersion: "fixture",
          imageDigest: `sha256:${hash("fixture-image")}`,
          outcome: "completed",
          alerts: [
            {
              tool: "semgrep-ce",
              ruleId: "fixture-rule",
              path: "app.ts",
              startLine: 1,
              endLine: 1,
              severity: "unknown",
              message: "Inspect the source before drawing conclusions.",
              fingerprint: hash("fixture-alert"),
              rawArtifactId: rawId,
            },
          ],
          skippedPaths: [],
          errors: [],
          artifactIds: [rawId],
        });
        const retainedId = decodeArtifactId(
          Reviews.diagnosticArtifactId("observation", job.id, observation.id),
        );
        for (const item of [
          {
            id: rawId,
            kind: "diagnostic-raw",
            content: { text: "Synthetic retained scanner output." },
          },
          { id: retainedId, kind: "diagnostic-observation", content: Runner.json(observation) },
          {
            id: scannerLeadId,
            kind: "diagnostic-leads",
            content: Runner.json({
              observationId: observation.id,
              leads: observation.alerts.map((alert) => ({ kind: "scanner-lead", alert })),
            }),
          },
        ])
          yield* store.putArtifact({
            ...item,
            reviewId: job.id,
            snapshotId: task.snapshotId,
            digest: hash(canonical(item.content)),
          });
        yield* store.appendNext(job.id, {
          type: "diagnostic.leads",
          handler: "information",
          at: new Date(startedAt).toISOString(),
          payload: {
            artifactId: scannerLeadId,
            observationId: observation.id,
            outcome: observation.outcome,
          },
        });
        yield* store.appendNext(job.id, {
          type: "diagnostic.retained",
          handler: "information",
          at: new Date(startedAt).toISOString(),
          payload: { artifactId: retainedId, ...observation.request },
        });
      }
      if (options.securityGuidance) {
        const content = { entries: options.securityGuidance };
        yield* store.putArtifact({
          id: decodeArtifactId("security-guidance-task4"),
          reviewId: job.id,
          snapshotId: job.snapshotId,
          kind: "security-guidance",
          content,
          digest: hash(canonical(content)),
        });
      }
      if (options.inheritedText) {
        const content = {
          role: "reporting",
          narrative: options.inheritedText,
          findingIds: [],
          observationIds: [],
        };
        yield* store.putArtifact({
          id: decodeArtifactId("task4-inherited-role"),
          reviewId: job.id,
          snapshotId: job.snapshotId,
          kind: "role-artifact",
          content,
          digest: hash(canonical(content)),
        });
      }
      yield* store.putTask(task);
      yield* bindTaskFocus(store, task, []);
      yield* store.appendNext(job.id, {
        type: "task.dispatch",
        handler: "dispatch",
        intentId: `task:${task.id}`,
        at: new Date(startedAt).toISOString(),
        payload: {
          taskId: task.id,
          role: task.role,
          attemptId: "task4-attempt",
          deadline: startedAt + 60000,
        },
      });
      yield* store.putAttempt({
        id: "task4-attempt",
        taskId: task.id,
        state: "planned",
        requestDigest: hash(canonical(task)),
        remoteStop: "unknown",
      });
      if (options.inheritedCheckText) {
        const request = decodeCheckRequest({
          taskId: task.id,
          snapshotId: task.snapshotId,
          checkId: "task4-inherited-check",
          sourceArtifactId: "task4-check-source",
          variantArtifactId: null,
          assertionRequirementIds: [],
          profile: "vitest",
          targetId: null,
        });
        const content = { path: "task4-inherited.test.ts", text: options.inheritedCheckText };
        const digest = hash(JSON.stringify(content));
        yield* store.putArtifact({
          id: request.sourceArtifactId,
          reviewId: job.id,
          snapshotId: job.snapshotId,
          kind: "check-source",
          content,
          digest,
        });
        yield* store.putArtifact({
          id: C.ArtifactId.make(`check-request-${request.checkId}`),
          reviewId: job.id,
          snapshotId: job.snapshotId,
          kind: "check-request",
          content: Runner.json(request),
          digest: hash(JSON.stringify(request)),
        });
        const snapshot = yield* store.getSnapshot(job.snapshotId);
        const result = Results.decodeArtifact({
          version: 2,
          reviewId: job.id,
          taskId: task.id,
          snapshotId: job.snapshotId,
          request,
          snapshotDigest: hash(Results.canonicalJson(snapshot!.files)),
          source: {
            artifactId: request.sourceArtifactId,
            path: content.path,
            digest,
            contentDigest: hash(content.text),
            replacedDigest: null,
          },
          variant: null,
          environment: null,
          environmentDigest: Results.environmentDigest(null),
          preparationPlan: null,
          preparation: null,
          check: {
            phase: "check",
            handle: "task4-private-handle",
            termination: "interrupted",
            exitCode: null,
            command: ["node", "/opt/review/run.mjs", "check"],
            stdout: {
              text: content.text,
              bytes: Buffer.byteLength(content.text),
              truncated: false,
            },
            stderr: { text: "", bytes: 0, truncated: false },
            result: null,
            environment: null,
            integrity: null,
            stopped: true,
          },
          outcome: "interrupted",
          evidence: "inconclusive",
          tests: Results.emptyDetails(),
          limits: ["Synthetic interrupted execution; no live execution."],
          startedAt: "start",
          finishedAt: "finish",
        });
        const id = C.ArtifactId.make(`check-result-${request.checkId}`);
        yield* store.putArtifact({
          id,
          reviewId: job.id,
          snapshotId: job.snapshotId,
          kind: "check-result",
          content: Runner.json(result),
          digest: Results.artifactDigest(result),
        });
        yield* store.putObservation(
          job.id,
          decodeCheckObservation({
            id: `observation-${request.checkId}`,
            request,
            outcome: "interrupted",
            exitCode: null,
            resultArtifactId: id,
            environmentDigest: Results.environmentDigest(null),
            truncated: false,
          }),
        );
      }
      const source: Source.SourceAccess["Service"] = {
        read: (id, path) =>
          Effect.gen(function* () {
            const content = options.unsupportedSource
              ? { path, encoding: "base64", data: Buffer.from(text).toString("base64") }
              : { path, text };
            const artifact = {
              id: decodeArtifactId("task4-source"),
              reviewId: null,
              snapshotId: id,
              kind: "source",
              content,
              digest: hash(JSON.stringify(content)),
            };
            yield* store.putArtifact(artifact);
            return artifact;
          }),
        search: (id, query) =>
          Effect.gen(function* () {
            const content = {
              query,
              matches: [{ path: "app.ts", line: 1, text: text.split(/\r?\n/)[0]! }],
            };
            const artifact = {
              id: decodeArtifactId(`task4-search-${hash(query)}`),
              reviewId: null,
              snapshotId: id,
              kind: "source",
              content,
              digest: hash(JSON.stringify(content)),
            };
            yield* store.putArtifact(artifact);
            return artifact;
          }),
      };
      const session = yield* Effect.flatMap(Preparation.SecretPreparationFactory, (factory) =>
        factory.open(job, qualified(execution)),
      ).pipe(Effect.provide(sessionLayer(keys, options.scannerIO, options.lookup)));
      const input = yield* Input.ModelInput.pipe(
        Effect.provide(
          Input.layer(task, {
            taskId: task.id,
            window: {
              taskId: task.id,
              taskDeadline: startedAt + 60000,
              jobDeadline: startedAt + 90000,
              preparationDeadline: startedAt + 10000,
            },
            signal: controller.signal,
            inputOwned: { retainUntil: () => Effect.void },
          }),
        ),
        Effect.provideService(Preparation.SecretPreparation, session),
        Effect.provideService(Source.SourceAccess, source),
      );
      return yield* work({
        task,
        job,
        store,
        config,
        preparationStore,
        session,
        input,
        connection: options.useFallback ? fallback : selected,
        keys,
      });
    }).pipe(Effect.provide(layer));
  return { use, controller };
};

/** Real owner settings/auth/SQL/HTTP; execution ports are unavailable in this metadata-only fixture. */
export const ownerSettingsHttpFixture = Effect.fnUntraced(function* (qualifiedHost = true) {
  // Delay test-only HTTP composition until invoked; ordinary preparation fixtures keep their original module graph.
  const [
    NodeServices,
    Auth,
    Secrets,
    ServerConfig,
    Environment,
    ServerSettings,
    Instances,
    HostProcess,
    HttpModule,
    HttpPlatform,
    Etag,
    HttpApiModule,
    AuthHttp,
    Http,
    Engine,
    Authority,
    Capabilities,
    CapabilityStore,
    PreparationConfiguration,
  ] = yield* Effect.promise(() =>
    Promise.all([
      import("@effect/platform-node/NodeServices"),
      import("../../auth/EnvironmentAuth.ts"),
      import("../../auth/ServerSecretStore.ts"),
      import("../../config.ts"),
      import("../../environment/ServerEnvironment.ts"),
      import("../../serverSettings.ts"),
      import("../../provider/Services/ProviderInstanceRegistry.ts"),
      import("@t3tools/shared/hostProcess"),
      import("effect/unstable/http"),
      import("effect/unstable/http/HttpPlatform"),
      import("effect/unstable/http/Etag"),
      import("effect/unstable/httpapi"),
      import("../../auth/http.ts"),
      import("../http.ts"),
      import("../AutomatedReviewService.ts"),
      import("../ReviewAuthority.ts"),
      import("../ReviewCapabilityService.ts"),
      import("../ReviewCapabilityStore.ts"),
      import("../input/PreparationConfiguration.ts"),
    ]),
  );
  class OwnerSettingsApi extends HttpApiModule.HttpApi.make("environment").add(
    C.EnvironmentHttpApi.groups.reviews,
  ) {}
  const config = ServerConfig.layerTest("/fixture", { prefix: "prepared-owner-dom-" });
  const auth = Auth.layer.pipe(
    Layer.provideMerge(Secrets.layer),
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(Environment.identityLayer),
    Layer.provideMerge(config),
  );
  const domain = Layer.mergeAll(Configuration.layer, Reviews.layer).pipe(Layer.provideMerge(auth));
  const selected = qualified(execution).availability;
  const declarations =
    selected.state === "qualified-host"
      ? [{ installation: selected.installation, rules: selected.rules }]
      : [];
  let probes = 0;
  const blocked = () =>
    Effect.sync(() => {
      probes++;
    }).pipe(Effect.andThen(Effect.die("Metadata cannot acquire an execution port")));
  const context = yield* Layer.build(
    Settings.layer.pipe(
      Layer.provideMerge(Capabilities.layer),
      Layer.provideMerge(CapabilityStore.layer),
      Layer.provideMerge(Authority.layer),
      Layer.provideMerge(domain),
      Layer.provideMerge(
        Layer.succeed(PreparationConfiguration.PreparationConfiguration, {
          resolve: (record) =>
            qualifiedHost
              ? Effect.succeed(qualified(record))
              : PreparationConfiguration.PreparationConfiguration.pipe(
                  Effect.provide(PreparationConfiguration.layer),
                  Effect.flatMap((service) => service.resolve(record)),
                ),
          declarations: () => Effect.succeed(qualifiedHost ? declarations : []),
        }),
      ),
      Layer.provideMerge(
        Layer.succeed(Settings.ActiveProjects, { get: () => Effect.succeed(null) }),
      ),
      Layer.provideMerge(Layer.succeed(Settings.CredentialAccess, { get: blocked })),
      Layer.provideMerge(ServerSettings.layerTest({ providerInstances: {} })),
      Layer.provideMerge(
        Layer.mock(Instances.ProviderInstanceRegistry)({
          listInstances: Effect.succeed([]),
          getInstance: () => Effect.succeed(undefined),
        }),
      ),
      Layer.provideMerge(Layer.succeed(HostProcess.HostProcessPlatform, "darwin")),
      Layer.provideMerge(
        Layer.succeed(HostProcess.HostProcessEnvironment, {
          HOME: "/synthetic",
          PATH: "/synthetic",
        }),
      ),
      Layer.provideMerge(NodeServices.layer),
    ),
  );
  const run = <A, E, R>(operation: Effect.Effect<A, E, R>) =>
    operation.pipe(Effect.provide(context));
  const authentication = yield* run(Auth.EnvironmentAuth);
  const issued = yield* run(
    authentication.issueSession({ subject: "owner", scopes: ["access:write"] }),
  );
  const settings = yield* run(Settings.ReviewSettingsService);
  const configuration = yield* run(Configuration.ReviewConfigurationStore);
  const asOwner = <A, E>(operation: Effect.Effect<A, E, C.EnvironmentAuthenticatedPrincipal>) =>
    run(
      operation.pipe(
        Effect.provideService(C.EnvironmentAuthenticatedPrincipal, {
          sessionId: issued.sessionId,
          subject: "owner",
          method: "bearer-access-token",
          scopes: new Set<C.AuthEnvironmentScope>(["access:write"]),
        }),
      ),
    );
  const routes = HttpModule.HttpRouter.toWebHandler(
    HttpApiModule.HttpApiBuilder.layer(OwnerSettingsApi).pipe(
      Layer.provide(Http.reviewHttpApiLayer),
      Layer.provide(AuthHttp.environmentAuthenticatedAuthLayer),
      Layer.provide(Layer.mock(Engine.AutomatedReviewService)({})),
      Layer.provide(Layer.succeedContext(context)),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(Etag.layerWeak),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => routes.dispose()));
  return { context, routes, settings, configuration, asOwner, issued, run, probes: () => probes };
});

const decodeLegacyReportProfile = Schema.decodeUnknownSync(C.SavedReviewProfile);
/** Legacy test jobs must retain the same immutable configuration rows as the real acceptance producer. */
export const legacyReportStoreLayer = Layer.effect(
  PreparationStore.SecretPreparationStore,
  Effect.gen(function* () {
    const configuration = yield* Configuration.ReviewConfigurationStore;
    const reviews = yield* Reviews.ReviewStore;
    for (const job of (yield* reviews.listJobs({ limit: 200 })).jobs) {
      if (yield* configuration.getProfile(job.profile.id, job.profile.version)) continue;
      for (const route of Object.values(job.profile.routes).flatMap((route) => [
        route,
        ...(route.fallback ? [route.fallback] : []),
      ])) {
        if (yield* configuration.getConnection(route.connectionId)) continue;
        yield* configuration.putConnection(
          decodeResponsesConnection({
            id: route.connectionId,
            identity: route.connectionId,
            label: "Original synthetic route",
            kind: "openai-responses",
            endpoint: "https://fixture.invalid/responses",
          }),
        );
      }
      const id = `legacy-report-${job.profile.id}`;
      if (!(yield* configuration.getExecution(id)))
        yield* configuration.putExecution({
          id,
          runtime: null,
          preparation: { registry: "https://registry.npmjs.org/", commands: [] },
          scripts: false,
        });
      for (let version = 1; version <= job.profile.version; version++) {
        if (!(yield* configuration.getProfile(job.profile.id, version)))
          yield* configuration.appendProfile(
            {
              profile: decodeLegacyReportProfile({ ...job.profile, version }),
              executionId: id,
            },
            version - 1,
          );
      }
    }
    return yield* PreparationStore.SecretPreparationStore.pipe(
      Effect.provide(PreparationStore.layer),
    );
  }),
).pipe(Layer.provide(Configuration.layer));
