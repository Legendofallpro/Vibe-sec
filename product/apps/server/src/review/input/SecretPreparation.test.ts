import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import * as Sqlite from "@t3tools/shared/nodeSqliteClient";
import { Clock, Deferred, Effect, Fiber, Layer, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Migrations from "../../persistence/Migrations.ts";
import * as Configuration from "../ReviewConfigurationStore.ts";
import * as Reviews from "../ReviewStore.ts";
import * as Task4Rig from "../testkit/PreparationRig.ts";
import * as Preparation from "./SecretPreparationStore.ts";

const decodeTaskId = Schema.decodeUnknownSync(C.TaskId);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeReviewId = Schema.decodeUnknownSync(C.ReviewId);
const decodeConnectionId = Schema.decodeUnknownSync(C.ConnectionId);
const decodeProfileId = Schema.decodeUnknownSync(C.ProfileId);
const decodeSnapshot = Schema.decodeUnknownSync(C.SourceSnapshot);
const decodeConfigurationId = Schema.decodeUnknownSync(C.ReviewConfigurationId);
const decodeExecution = Schema.decodeUnknownSync(Configuration.ReviewExecutionConfigurationV2);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
// Independent fixture encoding: expected JSON bytes are sorted here, never by production helpers.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")))
      : item,
  );
const raw = "alpha 秘密\r\nomega";
const execution = Schema.decodeUnknownSync(Configuration.ReviewExecutionConfigurationV2)({
  id: "prepared-execution",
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
const connection = Schema.decodeUnknownSync(Configuration.ResponsesConnectionConfiguration)({
  id: "connection",
  identity: "connection",
  label: "Fixture",
  kind: "openai-responses",
  endpoint: "https://example.invalid/responses",
});
const route = { connectionId: connection.id, model: "fixture-model", options: {}, fallback: null };
const profile = Schema.decodeUnknownSync(C.SavedReviewProfile)({
  id: "profile",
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
const job = Schema.decodeUnknownSync(C.ReviewJob)({
  id: "review",
  state: "queued",
  input: {
    repositoryId: "repo",
    mode: "automatic",
    input: { kind: "saved", baseRef: "base" },
    profileId: profile.id,
    profileVersion: 1,
    requirements: [{ id: "req", source: "owner", revision: "1", text: raw, digest: hash(raw) }],
    exclusions: [],
    limits: null,
    targetProfileId: null,
  },
  snapshotId: "snapshot",
  baseSnapshotId: "snapshot",
  profile,
  cancellationReason: null,
});
const task = Schema.decodeUnknownSync(C.RoleTask)({
  id: "task",
  reviewId: job.id,
  snapshotId: job.snapshotId,
  role: "discovery",
  route,
  remaining: profile.limits,
  contextArtifactIds: ["source"],
});
const database = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | Preparation.SecretPreparationStore
    | Configuration.ReviewConfigurationStore
    | Reviews.ReviewStore
    | SqlClient.SqlClient
  >,
  filename = ":memory:",
) =>
  Effect.gen(function* () {
    yield* Migrations.runMigrations();
    return yield* effect;
  }).pipe(
    Effect.provide(
      Preparation.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(Configuration.layer, Reviews.layer)),
        Layer.provideMerge(Sqlite.layer({ filename })),
      ),
    ),
  );
const seedFor = (
  text = raw,
  mode: "automatic" | "detailed" = "automatic",
  requirements?: C.ReviewJob["input"]["requirements"],
  producingProfile: C.SavedReviewProfile = profile,
  producingExecution: Configuration.ReviewExecutionConfigurationV2 = execution,
) =>
  Effect.gen(function* () {
    const fixtureProfile =
      mode === "detailed"
        ? {
            ...producingProfile,
            limits: {
              ...producingProfile.limits,
              jobMs: 900000,
              taskMs: 300000,
              preparationMs: 300000,
              modelRequests: 24,
            },
          }
        : producingProfile;
    const activeJob = {
      ...job,
      profile: fixtureProfile,
      input: {
        ...job.input,
        mode,
        profileId: fixtureProfile.id,
        profileVersion: fixtureProfile.version,
        requirements: requirements ?? [{ ...job.input.requirements[0]!, text, digest: hash(text) }],
      },
    };
    const activeTask = {
      ...task,
      route: fixtureProfile.routes.discovery,
      remaining: fixtureProfile.limits,
    };
    const configuration = yield* Configuration.ReviewConfigurationStore;
    const reviews = yield* Reviews.ReviewStore;
    yield* configuration.putConnection(connection);
    yield* configuration.putExecution(producingExecution);
    yield* configuration.appendProfile(
      { profile: fixtureProfile, executionId: producingExecution.id },
      0,
    );
    yield* reviews.putSnapshot(
      decodeSnapshot({
        id: job.snapshotId,
        repositoryId: "repo",
        root: "/fixture",
        baseCommit: "base",
        headCommit: null,
        files: [{ path: "file.ts", digest: hash(raw), mode: 420, kind: "file" }],
        requirementsDigest: "requirements",
        configDigest: "configuration",
      }),
    );
    yield* reviews.putArtifact({
      id: decodeArtifactId("source"),
      reviewId: null,
      snapshotId: job.snapshotId,
      kind: "source",
      content: { path: "file.ts", text: raw },
      digest: hash(JSON.stringify({ path: "file.ts", text: raw })),
    });
    yield* reviews.accept(activeJob, "principal", "key", "original-receipt-digest");
    const events = yield* reviews.events(job.id);
    const sql = yield* SqlClient.SqlClient;
    for (const event of events)
      yield* sql`UPDATE review_events SET body = ${JSON.stringify({ ...event, at: new Date(0).toISOString() })} WHERE review_id = ${job.id} AND sequence = ${event.sequence}`;
    yield* reviews.updateJob(job.id, { state: "running" });
    yield* reviews.appendNext(job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      intentId: `task:${task.id}`,
      at: new Date(0).toISOString(),
      payload: {
        taskId: task.id,
        role: task.role,
        attemptId: "attempt",
        deadline: fixtureProfile.limits.taskMs,
      },
    });
    yield* reviews.putTask(activeTask);
    yield* reviews.putAttempt({
      id: "attempt",
      taskId: task.id,
      state: "planned",
      requestDigest: hash(canonical(activeTask)),
      remoteStop: "unknown",
    });
    return {
      job: activeJob,
      task: activeTask,
      preparation: yield* Preparation.SecretPreparationStore,
      reviews,
      configuration,
      sql: yield* SqlClient.SqlClient,
    };
  });
const seed = seedFor();
import * as Guard from "./CredentialGuard.ts";
import * as Credentials from "../CredentialStore.ts";
import * as Settings from "../ReviewSettingsService.ts";
import * as Containers from "../worker/ContainerController.ts";
import * as Session from "./SecretPreparation.ts";
import * as Process from "./ScannerProcess.ts";
import * as PreparationConfiguration from "./PreparationConfiguration.ts";
import * as Catalog from "./PreparationCatalog.ts";
import * as Rules from "./StandaloneSecretRules.ts";

const qualified: PreparationConfiguration.FrozenPreparationConfiguration = {
  kind: "closed-model-text-v1",
  selection: execution.secretPreparation,
  ...Preparation.preparationDigests(execution),
  availability: {
    state: "qualified-host",
    installation: {
      id: Schema.decodeUnknownSync(C.ReviewConfigurationId)("synthetic-installation"),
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
      qualificationEvidenceId: Schema.decodeUnknownSync(C.ReviewConfigurationId)(
        "synthetic-qualification",
      ),
    },
    rules: {
      id: Schema.decodeUnknownSync(C.ReviewConfigurationId)("synthetic-rules"),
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
      qualificationEvidenceId: Schema.decodeUnknownSync(C.ReviewConfigurationId)(
        "synthetic-qualification",
      ),
    },
  },
};
const material: Session.SecretMaterial = {
  id: Schema.decodeUnknownSync(C.ReviewConfigurationId)(
    `preparation-material-${hash(canonical({ reviewId: job.id, origin: { kind: "requirement", requirementIndex: 0, field: "text" }, rawDigest: hash(raw) }))}`,
  ),
  reviewId: job.id,
  origin: { kind: "requirement", requirementIndex: 0, field: "text" },
  bytes: Buffer.from(raw),
};
it.effect("preparation_waits_for_owned_close_before_committing", () =>
  database(
    Effect.gen(function* () {
      const { preparation, reviews, configuration } = yield* seed;
      const started = yield* Deferred.make<void>();
      const reportDrained = yield* Deferred.make<void>();
      const allowClose = yield* Deferred.make<void>();
      const committed = yield* Deferred.make<void>();
      const retained: Effect.Effect<void>[] = [];
      const inputOwned: Process.InputChildSink = {
        retainUntil: (id, stopped) =>
          Effect.sync(() => {
            expect(id).toBe(task.id);
            retained.push(stopped);
          }),
      };
      const processIO = Layer.succeed(Process.ScannerProcessIO, {
        acquire: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            return {
              writeInput: () => Effect.void,
              closeInput: () => Effect.void,
              stdout: Stream.fromEffect(
                Deferred.succeed(reportDrained, undefined).pipe(
                  Effect.as(
                    Buffer.from(
                      JSON.stringify([{ RuleID: "fixture-rule", Match: "秘密", Secret: "秘密" }]),
                    ),
                  ),
                ),
              ),
              stderr: Stream.empty,
              terminate: () => Effect.void,
              kill: () => Effect.void,
              closed: Deferred.await(allowClose).pipe(Effect.as({ exitCode: 10 })),
            };
          }),
      });
      yield* Effect.gen(function* () {
        const factory = yield* Session.SecretPreparationFactory;
        const session = yield* factory.open(job, qualified);
        const window: Session.PreparationWindow = {
          taskId: task.id,
          taskDeadline: 60000,
          jobDeadline: 90000,
          preparationDeadline: 10000,
        };
        const preparing = yield* Effect.forkChild(
          session.prepare(material, window, new AbortController().signal, inputOwned),
        );
        const first = yield* Effect.raceFirst(
          Deferred.await(started).pipe(Effect.as("started")),
          Fiber.await(preparing).pipe(Effect.as("ended")),
        );
        expect(first).toBe("started");
        yield* Deferred.await(reportDrained);
        expect(yield* Deferred.isDone(committed)).toBe(false);
        yield* Deferred.succeed(allowClose, undefined);
        const result = yield* Fiber.join(preparing);
        expect(result.state).toBe("prepared");
        expect((yield* session.readView(result)).text).not.toContain("秘密");
        expect(yield* Deferred.isDone(committed)).toBe(true);
        yield* Effect.all(retained);
        yield* session.close();
      }).pipe(
        Effect.provide(
          Session.layer.pipe(
            Layer.provide(Layer.mergeAll(Guard.layer, Process.layer)),
            Layer.provide(
              Layer.mergeAll(
                processIO,
                Containers.capacityLayer,
                Layer.succeed(Settings.CredentialAccess, {
                  get: () =>
                    Effect.succeed({
                      put: () => Effect.void,
                      resolve: () =>
                        Effect.fail(
                          new C.ReviewError({
                            code: "TEST",
                            message: "Synthetic missing key.",
                            field: null,
                            retry: "none",
                          }),
                        ),
                      resolveExact: () => Effect.succeed({ state: "absent" as const }),
                      remove: () => Effect.void,
                    }),
                }),
              ),
            ),
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(Reviews.ReviewStore, reviews),
                Layer.succeed(Configuration.ReviewConfigurationStore, configuration),
                Layer.succeed(Preparation.SecretPreparationStore, {
                  ...preparation,
                  commit: (observation, view) =>
                    preparation
                      .commit(observation, view)
                      .pipe(Effect.tap(() => Deferred.succeed(committed, undefined))),
                }),
              ),
            ),
          ),
        ),
      );
    }),
  ),
);

const sink: Process.InputChildSink = { retainUntil: () => Effect.void };
const defaultWindow: Session.PreparationWindow = {
  taskId: task.id,
  taskDeadline: 60000,
  jobDeadline: 90000,
  preparationDeadline: 10000,
};
const childFor = (report: Uint8Array, exitCode: number | null): Process.ScannerChild => ({
  writeInput: () => Effect.void,
  closeInput: () => Effect.void,
  stdout: Stream.make(report),
  stderr: Stream.empty,
  closed: Effect.succeed({ exitCode }),
  terminate: () => Effect.void,
  kill: () => Effect.void,
});
const sessionProgram = <A, E>(
  effect: Effect.Effect<A, E, Session.SecretPreparationFactory>,
  io: Process.ScannerProcessIO["Service"],
  read: (id: string, signal?: AbortSignal) => Promise<string | undefined> = async () => undefined,
  afterCommit: Effect.Effect<void> = Effect.void,
) =>
  Effect.gen(function* () {
    const reviews = yield* Reviews.ReviewStore,
      configuration = yield* Configuration.ReviewConfigurationStore,
      preparation = yield* Preparation.SecretPreparationStore;
    const access = Layer.effect(
      Settings.CredentialAccess,
      Effect.gen(function* () {
        const credentials = yield* Credentials.CredentialStore;
        return { get: () => Effect.succeed(credentials) };
      }),
    ).pipe(
      Layer.provide(
        Credentials.layer.pipe(
          Layer.provide(
            Layer.succeed(Credentials.Keyring, {
              platform: "darwin",
              entry: (_service, id) => ({
                getPassword: (signal) => read(id, signal),
                setPassword: async () => {},
                deleteCredential: async () => false,
              }),
            }),
          ),
        ),
      ),
    );
    return yield* effect.pipe(
      Effect.provide(
        Session.layer.pipe(
          Layer.provide(Layer.mergeAll(Guard.layer, Process.layer)),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Process.ScannerProcessIO, io),
              Containers.capacityLayer,
              access,
            ),
          ),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Reviews.ReviewStore, reviews),
              Layer.succeed(Configuration.ReviewConfigurationStore, configuration),
              Layer.succeed(Preparation.SecretPreparationStore, {
                ...preparation,
                commit: (observation, view) =>
                  preparation.commit(observation, view).pipe(Effect.tap(() => afterCommit)),
              }),
            ),
          ),
        ),
      ),
    );
  });
const runMaterial = (text: string, report: unknown, exitCode: number | null = 0) =>
  database(
    Effect.gen(function* () {
      const seeded = yield* seedFor(text);
      return yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const material = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            text,
          );
          const result = yield* session.prepare(
            material,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          const view = yield* session.readView(result);
          const observation = (yield* seeded.preparation.get(job.id, result.observationId))
            .observation;
          yield* session.close();
          return { result, view, observation };
        }),
        {
          acquire: () =>
            Effect.succeed(
              childFor(
                report instanceof Uint8Array ? report : Buffer.from(JSON.stringify(report)),
                exitCode,
              ),
            ),
        },
      );
    }),
  );
it.effect("unavailable_messages_name_the_failed_check", () =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(
      Session.materialFromString(
        job.id,
        { kind: "requirement", requirementIndex: 0, field: "text" },
        "a\ud800b",
      ),
    );
    expect(failure).toMatchObject({
      code: "PREPARATION_UNAVAILABLE",
      message: "Input preparation is unavailable (text-not-utf8).",
      field: null,
      retry: "none",
    });
  }),
);
it.effect("ordinary_identifier_is_not_a_secret", () =>
  Effect.gen(function* () {
    const text = "validateRepositoryAuthorizationBoundary ZGF0YS1pZGVudGlmaWVy";
    const { result, view, observation } = yield* runMaterial(text, []);
    expect(result.state).toBe("prepared");
    expect(view.text).toBe(text);
    expect(observation.spans).toEqual([]);
    expect(observation.scannerInputDigest).toBe(hash(text));
  }),
);
it.effect.each(["exact-catalog", "unrelated-evidence"] as const)(
  "synthetic_session_projects_catalog_qualification_limits %s",
  (identity) =>
    database(
      Effect.gen(function* () {
        // Synthetic projection coverage only: the scanner IO never executes the pinned binary.
        const pair = Catalog.sourceReviewPreparationPair;
        const producingExecution = decodeExecution({
          ...execution,
          id: "catalog-projection-execution",
          secretPreparation: {
            mode: "trusted-static-host-v1",
            installationId: pair.installationId,
            rulesId: pair.rulesId,
            modelInputPolicy: "closed-model-text-v1",
            trustAcknowledgement: {
              contractId: PreparationConfiguration.trustedHostPreparationDescriptor.contractId,
              contractDigest: PreparationConfiguration.trustedHostPreparationContractDigest,
            },
          },
        });
        const evidenceId = decodeConfigurationId(
          identity === "exact-catalog" ? pair.evidenceId : "synthetic-unrelated-qualification",
        );
        const selected: PreparationConfiguration.FrozenPreparationConfiguration = {
          kind: "closed-model-text-v1",
          selection: producingExecution.secretPreparation,
          ...Preparation.preparationDigests(producingExecution),
          availability: {
            state: "qualified-host",
            installation: {
              id: decodeConfigurationId(pair.installationId),
              executable: {
                path: "/synthetic/catalog-scanner",
                device: "synthetic-device",
                inode: "synthetic-scanner",
                sha256: pair.binarySha256,
                sizeBytes: pair.binarySizeBytes,
              },
              actualVersion: pair.actualVersion,
              platform: pair.platform,
              architecture: pair.architecture,
              protocolId: pair.protocolId,
              toolSourceRef: pair.toolSourceRef,
              qualificationEvidenceId: evidenceId,
            },
            rules: {
              id: decodeConfigurationId(pair.rulesId),
              rules: {
                path: "/synthetic/catalog-rules",
                device: "synthetic-device",
                inode: "synthetic-rules",
                sha256: pair.rulesSha256,
                sizeBytes: pair.rulesSizeBytes,
              },
              emptyIgnore: {
                path: "/synthetic/catalog-ignore",
                device: "synthetic-device",
                inode: "synthetic-ignore",
                sha256: pair.emptyIgnoreSha256,
                sizeBytes: pair.emptyIgnoreSizeBytes,
              },
              descriptors: Rules.sourceReviewSecretPatterns.descriptors,
              declaredClasses: Rules.sourceReviewSecretPatterns.declaredClasses,
              omissions: Rules.sourceReviewSecretPatterns.omissions,
              qualificationEvidenceId: evidenceId,
            },
          },
        };
        const text = "ordinary synthetic projection text";
        const seeded = yield* seedFor(text, "automatic", undefined, profile, producingExecution);
        let scans = 0;
        yield* sessionProgram(
          Effect.gen(function* () {
            const session = yield* (yield* Session.SecretPreparationFactory).open(
              seeded.job,
              selected,
            );
            try {
              const material = yield* Session.materialFromString(
                seeded.job.id,
                { kind: "requirement", requirementIndex: 0, field: "text" },
                text,
              );
              const result = yield* session.prepare(
                material,
                defaultWindow,
                yield* Effect.abortSignal,
                sink,
              );
              expect(result.state).toBe("prepared");
              expect(scans).toBe(1);
              const { observation } = yield* seeded.preparation.get(
                seeded.job.id,
                result.observationId,
              );
              expect(observation.limitations).toEqual(result.limitations);
              expect(observation.limitations.includes("physical-qualification-unverified")).toBe(
                identity === "unrelated-evidence",
              );
              for (const limitation of [
                "detection-may-miss-secrets",
                "trusted-host-unconfined",
                "network-not-enforced",
              ])
                expect(observation.limitations).toContain(limitation);
            } finally {
              yield* session.close();
            }
          }).pipe(Effect.scoped),
          {
            acquire: () =>
              Effect.sync(() => {
                scans++;
                return childFor(Buffer.from("[]"), 0);
              }),
          },
        );
      }),
    ),
);
it.effect("exact_multiline_unicode_crlf_and_repeat_mapping", () =>
  Effect.gen(function* () {
    const match = "秘密😀\r\nvalue",
      secret = "秘密😀";
    const text = `\ufeffprefix ${match} middle ${match} extra ${secret} tail`;
    const { view, observation } = yield* runMaterial(
      text,
      [
        {
          RuleID: "fixture-rule",
          Match: match,
          Secret: secret,
          File: "stdin",
          StartLine: 999999,
          EndLine: 0,
          StartColumn: 0,
          Fingerprint: "raw-report-only-canary",
        },
      ],
      10,
    );
    expect(observation.mapping).toBe("all_exact_match_occurrences");
    expect(view.text).toBe(
      "\ufeffprefix " +
        "*".repeat(10) +
        "\r\n" +
        "*".repeat(5) +
        " middle " +
        "*".repeat(10) +
        "\r\n" +
        "*".repeat(5) +
        " extra " +
        "*".repeat(10) +
        " tail",
    );
    expect(Buffer.byteLength(view.text!)).toBe(Buffer.byteLength(text));
    expect(view.text!.match(/\r\n/g)).toHaveLength(2);
    expect(JSON.stringify({ view, observation })).not.toContain("raw-report-only-canary");
  }),
);
it.effect("malformed_report_withholds_whole_unit", () =>
  Effect.gen(function* () {
    const base = { RuleID: "fixture-rule", Match: "secret", Secret: "secret" };
    const cases: ReadonlyArray<readonly [unknown, number | null, C.PreparationReason]> = [
      [[], 10, "invalid-report"],
      [[base], 0, "invalid-report"],
      [[base], 1, "invalid-report"],
      [[base], 11, "invalid-report"],
      [[], null, "invalid-report"],
      [[{ ...base, Unknown: "raw-private-canary" }], 10, "invalid-report"],
      [[{ ...base, RuleID: "unknown" }], 10, "invalid-report"],
      [[{ ...base, Match: "" }], 10, "invalid-report"],
      [[{ ...base, Secret: "" }], 10, "invalid-report"],
      [[{ ...base, Match: "other" }], 10, "invalid-report"],
      [[{ ...base, File: "/private/path" }], 10, "invalid-report"],
      [[{ ...base, SymlinkFile: "stdin" }], 10, "invalid-report"],
      [[{ ...base, StartLine: -1 }], 10, "invalid-report"],
      [[{ ...base, Entropy: -1 }], 10, "invalid-report"],
      [[{ ...base, Tags: Array.from({ length: 129 }, () => "tag") }], 10, "invalid-report"],
      [[{ ...base, Match: "decoded-only", Secret: "decoded" }], 10, "unmappable-match"],
      [Buffer.from([0xff]), 10, "invalid-report"],
      [Buffer.from("{not-json}"), 10, "invalid-report"],
    ];
    for (const [report, exitCode, reason] of cases) {
      const { result, view, observation } = yield* runMaterial(
        "prefix secret tail",
        report,
        exitCode,
      );
      expect(result.state).toBe("withheld");
      expect(result.reasons).toContain(reason);
      expect(view.text).toBeNull();
      expect(observation.viewDigest).toBeNull();
      expect(JSON.stringify({ result, view, observation })).not.toContain("raw-private-canary");
      expect(JSON.stringify(observation)).not.toContain("/private/path");
    }
  }),
);
it.effect("input_and_finding_bounds_are_closed", () =>
  Effect.gen(function* () {
    for (const [text, state, reason] of [
      ["x".repeat(32768), "prepared", null],
      ["x".repeat(32769), "withheld", "line-limit"],
      ["x".repeat(32768) + "\n" + "y".repeat(32767), "prepared", null],
      ["x".repeat(32768) + "\n" + "y".repeat(32768), "withheld", "unit-limit"],
    ] as const) {
      const { result } = yield* runMaterial(text, []);
      expect(result.state).toBe(state);
      expect(result.reasons).toEqual(reason ? [reason] : []);
    }
    for (const count of [256, 257]) {
      const { result } = yield* runMaterial(
        "secret",
        Array.from({ length: count }, () => ({
          RuleID: "fixture-rule",
          Match: "secret",
          Secret: "secret",
        })),
        10,
      );
      expect(result.state).toBe(count === 256 ? "prepared" : "withheld");
      if (count > 256) expect(result.reasons).toContain("finding-limit");
    }
    for (const text of ["a\0b", "a\ud800b"])
      expect(
        (yield* Effect.result(
          Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            text,
          ),
        ))._tag,
      ).toBe("Failure");
  }),
);
it.effect(
  "known_values_are_masked_in_actual_scanner_input_and_late_key_change_invalidates_views",
  () =>
    database(
      Effect.gen(function* () {
        const key = "synthetic-selected-key";
        let current = key;
        const spellings = Guard.credentialSpellings(key),
          text = spellings.join(" ");
        const seeded = yield* seedFor(text);
        const inputs: string[] = [];
        yield* sessionProgram(
          Effect.gen(function* () {
            const session = yield* (yield* Session.SecretPreparationFactory).open(
              seeded.job,
              qualified,
            );
            const material = yield* Session.materialFromString(
              job.id,
              { kind: "requirement", requirementIndex: 0, field: "text" },
              text,
            );
            const prepared = yield* session.prepare(
              material,
              defaultWindow,
              new AbortController().signal,
              sink,
            );
            expect(prepared.state).toBe("prepared");
            for (const spelling of spellings) expect(inputs[0]).not.toContain(spelling);
            const observation = (yield* seeded.preparation.get(job.id, prepared.observationId))
              .observation;
            expect(observation.scannerInputDigest).toBe(hash(inputs[0]!));
            expect(JSON.stringify(observation)).not.toContain(key);
            current = "new-synthetic-key";
            expect(
              (yield* Effect.result(session.registerSelected(seeded.task, connection.id, current)))
                ._tag,
            ).toBe("Failure");
            expect((yield* Effect.result(session.readView(prepared)))._tag).toBe("Failure");
            const latest = (yield* seeded.preparation.list(job.id)).at(-1)!;
            expect(latest.state).toBe("withheld");
            expect(latest.reasons).toContain("structure-conflict");
            yield* session.close();
          }),
          {
            acquire: (invocation) =>
              Effect.sync(() => {
                inputs.push(Buffer.from(invocation.input).toString());
                return childFor(Buffer.from("[]"), 0);
              }),
          },
          async () => current,
        );
      }),
    ),
);
it.effect("detected_values_invalidate_still_unsent_view_revisions", () =>
  database(
    Effect.gen(function* () {
      const text = "prefix detected-secret tail";
      const requirements = [
        { ...job.input.requirements[0]!, text, digest: hash(text) },
        { ...job.input.requirements[0]!, id: "other", text: `${text} `, digest: hash(`${text} `) },
      ];
      const seeded = yield* seedFor(text, "automatic", requirements);
      let calls = 0;
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const first = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            text,
          );
          const second = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 1, field: "text" },
            `${text} `,
          );
          const old = yield* session.prepare(
            first,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          yield* session.prepare(second, defaultWindow, new AbortController().signal, sink);
          expect((yield* Effect.result(session.readView(old)))._tag).toBe("Failure");
          const history = yield* seeded.preparation.list(job.id);
          const latest = history.findLast((value) => value.materialId === first.id)!;
          expect((yield* seeded.preparation.get(job.id, latest.id)).view?.text).not.toContain(
            "detected-secret",
          );
          yield* session.close();
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              calls++;
              return childFor(
                Buffer.from(
                  JSON.stringify(
                    calls === 1
                      ? []
                      : [
                          {
                            RuleID: "fixture-rule",
                            Match: "detected-secret",
                            Secret: "detected-secret",
                          },
                        ],
                  ),
                ),
                calls === 1 ? 0 : 10,
              );
            }),
        },
      );
    }),
  ),
);
// Each real scan round needs its own admitted original; a repeated material reuses its view.
const allowanceRequirements = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const text = `safe allowance unit ${index}`;
    return { ...job.input.requirements[0]!, id: `allowance-${index}`, text, digest: hash(text) };
  });
it.effect("exhausted_scanner_allowance_reuses_safe_views_and_scans_but_rejects_new_content", () =>
  database(
    Effect.gen(function* () {
      yield* TestClock.setTime(0);
      const requirements = allowanceRequirements(5);
      requirements[3] = {
        ...requirements[3]!,
        text: requirements[0]!.text,
        digest: requirements[0]!.digest,
      };
      const smallProfile = { ...profile, limits: { ...profile.limits, preparationMs: 1000 } };
      const seeded = yield* seedFor(requirements[0]!.text, "automatic", requirements, smallProfile);
      let calls = 0;
      let credential = "old-credential";
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const prepare = Effect.fnUntraced(function* (
            index: number,
            signal = new AbortController().signal,
          ) {
            const material = yield* Session.materialFromString(
              seeded.job.id,
              { kind: "requirement", requirementIndex: index, field: "text" },
              requirements[index]!.text,
            );
            return yield* session.prepare(material, defaultWindow, signal, sink);
          });
          const original = yield* prepare(0);
          expect(original.state).toBe("prepared");
          expect((yield* prepare(1)).state).toBe("prepared");
          expect((yield* prepare(2)).reasons).toContain("time-limit");
          expect(calls).toBe(3);

          // Same origin reuses its immutable view; a new origin still records fresh provenance.
          expect(yield* prepare(0)).toEqual(original);
          const sameBytes = yield* prepare(3);
          expect(sameBytes.state).toBe("prepared");
          expect(sameBytes.observationId).not.toBe(original.observationId);
          expect((yield* session.readView(sameBytes)).text).toBe(requirements[0]!.text);
          expect((yield* prepare(4)).reasons).toContain("time-limit");
          expect(calls).toBe(3);

          // A changed credential changes scanner input, so cached unmasked text cannot escape.
          credential = requirements[0]!.text;
          expect((yield* prepare(0)).reasons).toContain("time-limit");
          expect((yield* Effect.result(session.readView(original)))._tag).toBe("Failure");
          expect(calls).toBe(3);

          const controller = new AbortController();
          controller.abort();
          expect((yield* prepare(0, controller.signal)).reasons).toContain("cancelled");
          expect(calls).toBe(3);
          yield* session.close();
        }),
        {
          acquire: () =>
            Effect.gen(function* () {
              calls++;
              yield* TestClock.adjust(400);
              return childFor(Buffer.from("[]"), 0);
            }),
        },
        async () => credential,
      );
    }),
  ),
);
it.effect("preparation_allowance_survives_idle_review_time_without_reset", () =>
  database(
    Effect.gen(function* () {
      const requirements = allowanceRequirements(21);
      const seeded = yield* seedFor(requirements[0]!.text, "detailed", requirements);
      let gate: { started: Deferred.Deferred<void>; close: Deferred.Deferred<void> } | undefined;
      let calls = 0;
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const step = Effect.fnUntraced(function* (
            requirementIndex: number,
            window: Session.PreparationWindow,
          ) {
            const material = yield* Session.materialFromString(
              seeded.job.id,
              { kind: "requirement", requirementIndex, field: "text" },
              requirements[requirementIndex]!.text,
            );
            const current = {
              started: yield* Deferred.make<void>(),
              close: yield* Deferred.make<void>(),
            };
            gate = current;
            const running = yield* Effect.forkChild(
              session.prepare(material, window, new AbortController().signal, sink),
            );
            try {
              expect(
                yield* Effect.raceFirst(
                  Deferred.await(current.started).pipe(Effect.as("started")),
                  Fiber.await(running).pipe(Effect.as("ended")),
                ),
              ).toBe("started");
              yield* TestClock.adjust(1500);
              yield* Deferred.succeed(current.close, undefined);
              return yield* Fiber.join(running);
            } finally {
              // Release owned close even when an assertion fails before the normal release.
              yield* Deferred.succeed(current.close, undefined);
              yield* Fiber.await(running);
            }
          });
          try {
            const firstWindow = {
              taskId: task.id,
              taskDeadline: 300000,
              jobDeadline: 900000,
              preparationDeadline: 30000,
            };
            const first = yield* step(0, firstWindow);
            expect(first.state).toBe("prepared");
            const repeated = yield* Session.materialFromString(
              seeded.job.id,
              { kind: "requirement", requirementIndex: 0, field: "text" },
              requirements[0]!.text,
            );
            expect(
              yield* session.prepare(repeated, firstWindow, yield* Effect.abortSignal, sink),
            ).toEqual(first);
            expect(calls).toBe(1);
            expect(yield* seeded.preparation.list(job.id)).toHaveLength(1);
            yield* seeded.reviews.appendNext(job.id, {
              type: "task.completed",
              handler: "information",
              at: new Date(1500).toISOString(),
              payload: { taskId: task.id },
            });
            yield* TestClock.adjust(310000);
            const now = yield* Clock.currentTimeMillis;
            const later = { ...seeded.task, id: decodeTaskId("later-task") };
            yield* seeded.reviews.putTask(later);
            yield* seeded.reviews.putAttempt({
              id: "later-attempt",
              taskId: later.id,
              state: "planned",
              requestDigest: hash(canonical(later)),
              remoteStop: "unknown",
            });
            yield* seeded.reviews.appendNext(job.id, {
              type: "task.dispatch",
              handler: "dispatch",
              intentId: `task:${later.id}`,
              at: new Date(now).toISOString(),
              payload: {
                taskId: later.id,
                role: later.role,
                attemptId: "later-attempt",
                deadline: now + 300000,
              },
            });
            for (let index = 1; index < 20; index++) {
              const current = yield* Clock.currentTimeMillis;
              const result = yield* step(index, {
                taskId: later.id,
                taskDeadline: now + 300000,
                jobDeadline: 900000,
                preparationDeadline: current + 30000,
              });
              expect(result.state).toBe(index === 19 ? "withheld" : "prepared");
              if (index === 19) expect(result.reasons).toContain("time-limit");
            }
            const fresh = yield* Session.materialFromString(
              seeded.job.id,
              { kind: "requirement", requirementIndex: 20, field: "text" },
              requirements[20]!.text,
            );
            const exhausted = yield* session.prepare(
              fresh,
              {
                taskId: later.id,
                taskDeadline: now + 300000,
                jobDeadline: 900000,
                preparationDeadline: 900000,
              },
              new AbortController().signal,
              sink,
            );
            expect(exhausted.state).toBe("withheld");
            expect(exhausted.reasons).toContain("time-limit");
            expect(calls).toBe(20);
          } finally {
            yield* session.close();
          }
        }).pipe(Effect.scoped),
        {
          acquire: () =>
            Effect.gen(function* () {
              calls++;
              const current = gate!;
              yield* Deferred.succeed(current.started, undefined);
              return {
                ...childFor(Buffer.from("[]"), 0),
                closed: Deferred.await(current.close).pipe(Effect.as({ exitCode: 0 })),
              };
            }),
        },
      );
    }),
  ),
);
it.effect("automatic_allowance_is_shared_across_every_round", () =>
  database(
    Effect.gen(function* () {
      const requirements = allowanceRequirements(8);
      const seeded = yield* seedFor(requirements[0]!.text, "automatic", requirements);
      let gate: { started: Deferred.Deferred<void>; close: Deferred.Deferred<void> } | undefined,
        calls = 0;
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          try {
            for (let index = 0; index < 7; index++) {
              const material = yield* Session.materialFromString(
                seeded.job.id,
                { kind: "requirement", requirementIndex: index, field: "text" },
                requirements[index]!.text,
              );
              const current = {
                started: yield* Deferred.make<void>(),
                close: yield* Deferred.make<void>(),
              };
              gate = current;
              const now = yield* Clock.currentTimeMillis;
              const running = yield* Effect.forkChild(
                session.prepare(
                  material,
                  { ...defaultWindow, preparationDeadline: now + 10000 },
                  new AbortController().signal,
                  sink,
                ),
              );
              try {
                expect(
                  yield* Effect.raceFirst(
                    Deferred.await(current.started).pipe(Effect.as("started")),
                    Fiber.await(running).pipe(Effect.as("ended")),
                  ),
                ).toBe("started");
                yield* TestClock.adjust(1500);
                yield* Deferred.succeed(current.close, undefined);
                const result = yield* Fiber.join(running);
                expect(result.state).toBe(index === 6 ? "withheld" : "prepared");
                if (index === 6) expect(result.reasons).toContain("time-limit");
              } finally {
                yield* Deferred.succeed(current.close, undefined);
                yield* Fiber.await(running);
              }
            }
            const fresh = yield* Session.materialFromString(
              seeded.job.id,
              { kind: "requirement", requirementIndex: 7, field: "text" },
              requirements[7]!.text,
            );
            expect(
              (yield* session.prepare(
                fresh,
                { ...defaultWindow, preparationDeadline: 90000 },
                new AbortController().signal,
                sink,
              )).reasons,
            ).toContain("time-limit");
            expect(calls).toBe(7);
          } finally {
            yield* session.close();
          }
        }),
        {
          acquire: () =>
            Effect.gen(function* () {
              calls++;
              const current = gate!;
              yield* Deferred.succeed(current.started, undefined);
              return {
                ...childFor(Buffer.from("[]"), 0),
                closed: Deferred.await(current.close).pipe(Effect.as({ exitCode: 0 })),
              };
            }),
        },
      );
    }),
  ),
);
type Seeded = {
  readonly job: C.ReviewJob;
  readonly task: C.RoleTask;
  readonly reviews: Reviews.ReviewStore["Service"];
};
const addTask = (seeded: Seeded, id: string, role: C.ReviewRole = "investigation") =>
  Effect.gen(function* () {
    const added = { ...seeded.task, id: decodeTaskId(id), role };
    yield* seeded.reviews.putTask(added);
    yield* seeded.reviews.putAttempt({
      id: `${id}-attempt`,
      taskId: added.id,
      state: "planned",
      requestDigest: hash(canonical(added)),
      remoteStop: "unknown",
    });
    yield* seeded.reviews.appendNext(seeded.job.id, {
      type: "task.dispatch",
      handler: "dispatch",
      intentId: `task:${added.id}`,
      at: new Date(0).toISOString(),
      payload: {
        taskId: added.id,
        role: added.role,
        attemptId: `${id}-attempt`,
        deadline: seeded.job.profile.limits.taskMs,
      },
    });
    return added;
  });
it.effect("overlapping_tasks_keep_their_own_read_views_for_shared_content", () =>
  database(
    Effect.gen(function* () {
      const seeded = yield* seedFor(raw);
      const other = yield* addTask(seeded, "overlap-task");
      yield* seeded.reviews.appendNext(seeded.job.id, {
        type: "execution.selected",
        handler: "information",
        intentId: "execution-selection",
        at: new Date(0).toISOString(),
        payload: { identity: execution.id },
      });
      yield* seeded.reviews.appendNext(seeded.job.id, {
        type: "review.start",
        handler: "dispatch",
        intentId: "review-pipeline",
        at: new Date(0).toISOString(),
        payload: { operation: "review.pipeline", executionIdentity: execution.id },
      });
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const shared = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            raw,
          );
          const firstPrepared = yield* Deferred.make<void>();
          const secondPrepared = yield* Deferred.make<void>();
          const first = yield* Effect.forkChild(
            Effect.gen(function* () {
              const result = yield* session.prepare(
                shared,
                defaultWindow,
                new AbortController().signal,
                sink,
              );
              yield* Deferred.succeed(firstPrepared, undefined);
              yield* Deferred.await(secondPrepared);
              return { result, view: yield* session.readView(result) };
            }),
          );
          const second = yield* Effect.forkChild(
            Effect.gen(function* () {
              yield* Deferred.await(firstPrepared);
              const result = yield* session.prepare(
                shared,
                { ...defaultWindow, taskId: other.id },
                new AbortController().signal,
                sink,
              );
              yield* Deferred.succeed(secondPrepared, undefined);
              return { result, view: yield* session.readView(result) };
            }),
          );
          const firstResult = yield* Fiber.join(first);
          const secondResult = yield* Fiber.join(second);
          expect(firstResult.result.state).toBe("prepared");
          expect(secondResult.result.state).toBe("prepared");
          expect(firstResult.result.observationId).not.toBe(secondResult.result.observationId);
          expect(firstResult.view.text).toBe(raw);
          expect(secondResult.view.text).toBe(raw);
          const sealedFirst = yield* session.sealProviderRequest(
            seeded.task,
            "responses",
            connection.id,
            { model: "fixture-model", input: raw },
            "key",
          );
          const sealedSecond = yield* session.sealProviderRequest(
            other,
            "responses",
            connection.id,
            { model: "fixture-model", input: raw },
            "key",
          );
          expect(sealedFirst.observationIds).toEqual([firstResult.result.observationId]);
          expect(sealedSecond.observationIds).toEqual([secondResult.result.observationId]);
          yield* session.close();
        }),
        { acquire: () => Effect.succeed(childFor(Buffer.from("[]"), 0)) },
        async () => "key",
      );
    }),
  ),
);
it.effect("overlapping_tasks_keep_distinct_read_views_for_different_content", () =>
  database(
    Effect.gen(function* () {
      const otherText = `${raw} extra`;
      const requirements = [
        { ...job.input.requirements[0]!, text: raw, digest: hash(raw) },
        { ...job.input.requirements[0]!, id: "other", text: otherText, digest: hash(otherText) },
      ];
      const seeded = yield* seedFor(raw, "automatic", requirements);
      const other = yield* addTask(seeded, "overlap-task");
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const firstMaterial = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            raw,
          );
          const secondMaterial = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 1, field: "text" },
            otherText,
          );
          const firstPrepared = yield* Deferred.make<void>();
          const secondPrepared = yield* Deferred.make<void>();
          const first = yield* Effect.forkChild(
            Effect.gen(function* () {
              const result = yield* session.prepare(
                firstMaterial,
                defaultWindow,
                new AbortController().signal,
                sink,
              );
              yield* Deferred.succeed(firstPrepared, undefined);
              yield* Deferred.await(secondPrepared);
              return { result, view: yield* session.readView(result) };
            }),
          );
          const second = yield* Effect.forkChild(
            Effect.gen(function* () {
              yield* Deferred.await(firstPrepared);
              const result = yield* session.prepare(
                secondMaterial,
                { ...defaultWindow, taskId: other.id },
                new AbortController().signal,
                sink,
              );
              yield* Deferred.succeed(secondPrepared, undefined);
              return { result, view: yield* session.readView(result) };
            }),
          );
          const firstResult = yield* Fiber.join(first);
          const secondResult = yield* Fiber.join(second);
          expect(firstResult.view.text).toBe(raw);
          expect(secondResult.view.text).toBe(otherText);
          yield* session.close();
        }),
        { acquire: () => Effect.succeed(childFor(Buffer.from("[]"), 0)) },
      );
    }),
  ),
);
it.effect("overlapping_tasks_resolve_reads_against_their_own_windows", () =>
  database(
    Effect.gen(function* () {
      yield* TestClock.setTime(0);
      const seeded = yield* seedFor(raw);
      const other = yield* addTask(seeded, "overlap-task");
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const shared = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            raw,
          );
          const early = yield* session.prepare(
            shared,
            { ...defaultWindow, taskDeadline: 1000 },
            new AbortController().signal,
            sink,
          );
          const later = yield* session.prepare(
            shared,
            { ...defaultWindow, taskId: other.id },
            new AbortController().signal,
            sink,
          );
          yield* TestClock.adjust(2000);
          expect((yield* Effect.flip(session.readView(early))).message).toContain(
            "read-view-expired",
          );
          expect((yield* session.readView(later)).text).toBe(raw);
          yield* session.close();
        }),
        { acquire: () => Effect.succeed(childFor(Buffer.from("[]"), 0)) },
      );
    }),
  ),
);
it.effect("a_detection_in_one_overlapping_task_still_invalidates_the_other_view", () =>
  database(
    Effect.gen(function* () {
      const secret = "detected-secret";
      const firstText = `prefix ${secret} tail`;
      const secondText = `${secret} elsewhere`;
      const requirements = [
        { ...job.input.requirements[0]!, text: firstText, digest: hash(firstText) },
        { ...job.input.requirements[0]!, id: "other", text: secondText, digest: hash(secondText) },
      ];
      const seeded = yield* seedFor(firstText, "automatic", requirements);
      const other = yield* addTask(seeded, "overlap-task");
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const firstMaterial = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            firstText,
          );
          const secondMaterial = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 1, field: "text" },
            secondText,
          );
          const firstPrepared = yield* Deferred.make<void>();
          const secondPrepared = yield* Deferred.make<void>();
          const first = yield* Effect.forkChild(
            Effect.gen(function* () {
              const result = yield* session.prepare(
                firstMaterial,
                defaultWindow,
                new AbortController().signal,
                sink,
              );
              yield* Deferred.succeed(firstPrepared, undefined);
              yield* Deferred.await(secondPrepared);
              return result;
            }),
          );
          const second = yield* Effect.forkChild(
            Effect.gen(function* () {
              yield* Deferred.await(firstPrepared);
              const result = yield* session.prepare(
                secondMaterial,
                { ...defaultWindow, taskId: other.id },
                new AbortController().signal,
                sink,
              );
              yield* Deferred.succeed(secondPrepared, undefined);
              return result;
            }),
          );
          const firstResult = yield* Fiber.join(first);
          const secondResult = yield* Fiber.join(second);
          expect(firstResult.state).toBe("prepared");
          expect(secondResult.state).toBe("prepared");
          expect((yield* Effect.result(session.readView(firstResult)))._tag).toBe("Failure");
          expect((yield* session.readView(secondResult)).text).not.toContain(secret);
          yield* session.close();
        }),
        {
          acquire: (invocation) =>
            Effect.sync(() => {
              const input = Buffer.from(invocation.input).toString("utf8");
              const found = input.includes("elsewhere");
              return childFor(
                Buffer.from(
                  found
                    ? JSON.stringify([{ RuleID: "fixture-rule", Match: secret, Secret: secret }])
                    : "[]",
                ),
                found ? 10 : 0,
              );
            }),
        },
      );
    }),
  ),
);
it.effect("two_review_sessions_do_not_share_private_state", () =>
  database(
    Effect.gen(function* () {
      const text = "private-detected-secret";
      const seeded = yield* seedFor(text);
      let calls = 0;
      const other = { ...seeded.job, id: decodeReviewId("second-review") },
        otherTask = {
          ...seeded.task,
          id: decodeTaskId("second-task"),
          reviewId: decodeReviewId("second-review"),
        };
      yield* seeded.reviews.accept(other, "principal", "second-key", "second-digest");
      const sql = yield* SqlClient.SqlClient;
      for (const event of yield* seeded.reviews.events(other.id))
        yield* sql`UPDATE review_events SET body = ${JSON.stringify({ ...event, at: new Date(0).toISOString() })} WHERE review_id = ${other.id} AND sequence = ${event.sequence}`;
      yield* seeded.reviews.updateJob(other.id, { state: "running" });
      yield* seeded.reviews.putTask(otherTask);
      yield* seeded.reviews.putAttempt({
        id: "second-attempt",
        taskId: otherTask.id,
        state: "planned",
        requestDigest: hash(canonical(otherTask)),
        remoteStop: "unknown",
      });
      yield* seeded.reviews.appendNext(other.id, {
        type: "task.dispatch",
        handler: "dispatch",
        intentId: `task:${otherTask.id}`,
        at: new Date(0).toISOString(),
        payload: {
          taskId: otherTask.id,
          role: otherTask.role,
          attemptId: "second-attempt",
          deadline: 60000,
        },
      });
      yield* sessionProgram(
        Effect.gen(function* () {
          const factory = yield* Session.SecretPreparationFactory;
          const first = yield* factory.open(seeded.job, qualified),
            second = yield* factory.open(other, qualified);
          const a = yield* first.prepare(
            yield* Session.materialFromString(
              job.id,
              { kind: "requirement", requirementIndex: 0, field: "text" },
              text,
            ),
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          const b = yield* second.prepare(
            yield* Session.materialFromString(
              other.id,
              { kind: "requirement", requirementIndex: 0, field: "text" },
              text,
            ),
            { ...defaultWindow, taskId: otherTask.id },
            new AbortController().signal,
            sink,
          );
          expect((yield* first.readView(a)).text).not.toContain(text);
          expect((yield* second.readView(b)).text).toBe(text);
          yield* first.close();
          expect((yield* second.readView(b)).text).toBe(text);
          yield* second.close();
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              calls++;
              return childFor(
                Buffer.from(
                  JSON.stringify(
                    calls === 1 ? [{ RuleID: "fixture-rule", Match: text, Secret: text }] : [],
                  ),
                ),
                calls === 1 ? 10 : 0,
              );
            }),
        },
      );
    }),
  ),
);
it.effect("exact_source_grants_are_required_before_private_io", () =>
  database(
    Effect.gen(function* () {
      const seeded = yield* seed;
      let calls = 0;
      const fresh = { ...seeded.task, id: decodeTaskId("fresh-task"), contextArtifactIds: [] };
      yield* seeded.reviews.putTask(fresh);
      yield* seeded.reviews.putAttempt({
        id: "fresh-attempt",
        taskId: fresh.id,
        state: "planned",
        requestDigest: hash(canonical(fresh)),
        remoteStop: "unknown",
      });
      yield* seeded.reviews.appendNext(job.id, {
        type: "task.dispatch",
        handler: "dispatch",
        intentId: `task:${fresh.id}`,
        at: new Date(0).toISOString(),
        payload: {
          taskId: fresh.id,
          role: fresh.role,
          attemptId: "fresh-attempt",
          deadline: 60000,
        },
      });
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const material = yield* Session.materialFromString(
            job.id,
            {
              kind: "source",
              snapshotId: job.snapshotId,
              artifactId: decodeArtifactId("source"),
              fileDigest: hash(raw),
              field: "text",
            },
            raw,
          );
          const original = yield* session.prepare(
            material,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          yield* seeded.reviews.appendNext(job.id, {
            type: "task.completed",
            handler: "information",
            at: new Date(0).toISOString(),
            payload: { taskId: task.id },
          });
          const window = { ...defaultWindow, taskId: fresh.id };
          expect(
            (yield* Effect.result(
              session.prepare(material, window, new AbortController().signal, sink),
            ))._tag,
          ).toBe("Failure");
          expect(calls).toBe(1);
          yield* seeded.reviews.appendNext(job.id, {
            type: "task.source-granted",
            handler: "information",
            at: new Date(0).toISOString(),
            payload: { taskId: task.id, artifactId: "source" },
          });
          expect(
            (yield* Effect.result(
              session.prepare(material, window, new AbortController().signal, sink),
            ))._tag,
          ).toBe("Failure");
          expect(calls).toBe(1);
          yield* seeded.reviews.appendNext(job.id, {
            type: "task.source-granted",
            handler: "information",
            at: new Date(0).toISOString(),
            payload: { taskId: fresh.id, artifactId: "source" },
          });
          expect(
            (yield* session.prepare(material, window, new AbortController().signal, sink)).state,
          ).toBe("prepared");
          // The identical input reuses the completed scan; the grant still gated a new observation.
          expect(calls).toBe(1);
          const latest = (yield* seeded.preparation.list(job.id)).at(-1)!;
          expect(latest.taskId).toBe(fresh.id);
          expect(latest.materialId).toBe(material.id);
          expect(latest.id).not.toBe(original.observationId);
          expect((yield* Effect.result(session.readView(original)))._tag).toBe("Failure");
          yield* session.close();
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              calls++;
              return childFor(Buffer.from("[]"), 0);
            }),
        },
      );
    }),
  ),
);
it.effect("span_limit_accepts_the_exact_union_ceiling_and_withholds_the_next_span", () =>
  Effect.gen(function* () {
    for (const count of [4096, 4097]) {
      const { result, observation } = yield* runMaterial(
        "s ".repeat(count),
        [{ RuleID: "fixture-rule", Match: "s", Secret: "s" }],
        10,
      );
      expect(result.state).toBe(count === 4096 ? "prepared" : "withheld");
      if (count === 4096) expect(observation.spans).toHaveLength(4096);
      else expect(result.reasons).toContain("span-limit");
    }
  }),
);
it.effect("private_vocabulary_limit_accepts_exact_bytes_and_withholds_the_next_value", () =>
  database(
    Effect.gen(function* () {
      const texts = Array.from(
        { length: 17 },
        (_, index) =>
          `unit-${index.toString().padStart(2, "0")} ` +
          "x".repeat(32758) +
          "\n" +
          "y".repeat(32768) +
          "\n",
      );
      expect(Buffer.byteLength(texts[0]!)).toBe(65536);
      const requirements = texts.map((text, index) => ({
        ...job.input.requirements[0]!,
        id: `req-${index}`,
        text,
        digest: hash(text),
      }));
      const seeded = yield* seedFor(texts[0]!, "automatic", requirements);
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          for (let index = 0; index < texts.length; index++) {
            const material = yield* Session.materialFromString(
              job.id,
              { kind: "requirement", requirementIndex: index, field: "text" },
              texts[index]!,
            );
            const result = yield* session.prepare(
              material,
              defaultWindow,
              new AbortController().signal,
              sink,
            );
            expect(result.state).toBe(index === 16 ? "withheld" : "prepared");
            if (index === 16) expect(result.reasons).toContain("vocabulary-limit");
          }
          yield* session.close();
        }),
        {
          acquire: (invocation) =>
            Effect.succeed(
              childFor(
                Buffer.from(
                  JSON.stringify([
                    {
                      RuleID: "fixture-rule",
                      Match: Buffer.from(invocation.input).toString(),
                      Secret: Buffer.from(invocation.input).toString(),
                    },
                  ]),
                ),
                10,
              ),
            ),
        },
      );
    }),
  ),
);
it.effect(
  "unit_and_total_job_byte_limits_reject_without_scanning_prefixes",
  () =>
    Effect.gen(function* () {
      for (const scenario of ["units", "bytes"] as const)
        yield* database(
          Effect.gen(function* () {
            const count = scenario === "units" ? 257 : 65;
            const text = scenario === "units" ? "x" : "x".repeat(32768) + "\n" + "y".repeat(32767);
            // Limits count distinct content, so each unit differs while keeping the same size.
            const unitText = (index: number) =>
              index === count - 1 && scenario === "bytes"
                ? "z"
                : scenario === "units"
                  ? `x${index}`
                  : text.slice(0, -6) + String(index).padStart(6, "0");
            const requirements = Array.from({ length: count }, (_, index) => ({
              ...job.input.requirements[0]!,
              id: `req-${index}`,
              text: unitText(index),
              digest: hash(unitText(index)),
            }));
            const seeded = yield* seedFor(text, "automatic", requirements);
            let calls = 0;
            const sql = yield* SqlClient.SqlClient;
            yield* sql`CREATE TRIGGER reject_preparation_fixture BEFORE INSERT ON review_artifacts WHEN json_extract(NEW.body, '$.kind') = 'secret-preparation-view' BEGIN SELECT RAISE(ABORT, 'synthetic storage refusal'); END`;
            yield* sessionProgram(
              Effect.gen(function* () {
                const session = yield* (yield* Session.SecretPreparationFactory).open(
                  seeded.job,
                  qualified,
                );
                const maximum = scenario === "units" ? 256 : 64;
                for (let index = 0; index < maximum; index++) {
                  const material = yield* Session.materialFromString(
                    job.id,
                    { kind: "requirement", requirementIndex: index, field: "text" },
                    requirements[index]!.text,
                  );
                  // Failed persistence still consumes an admitted original unit; only the final boundary unit commits.
                  if (index === maximum - 1) yield* sql`DROP TRIGGER reject_preparation_fixture`;
                  const result = yield* Effect.result(
                    session.prepare(material, defaultWindow, new AbortController().signal, sink),
                  );
                  expect(result._tag).toBe(index === maximum - 1 ? "Success" : "Failure");
                  if (result._tag === "Success") expect(result.success.state).toBe("prepared");
                }
                const extra = yield* Session.materialFromString(
                  job.id,
                  { kind: "requirement", requirementIndex: maximum, field: "text" },
                  requirements[maximum]!.text,
                );
                expect(
                  (yield* Effect.result(
                    session.prepare(extra, defaultWindow, new AbortController().signal, sink),
                  ))._tag,
                ).toBe("Failure");
                expect(calls).toBe(maximum);
                yield* session.close();
              }),
              {
                acquire: () =>
                  Effect.sync(() => {
                    calls++;
                    return childFor(Buffer.from("[]"), 0);
                  }),
              },
            );
          }),
        );
    }),
  60000,
);
it.effect("unqualified_v2_and_original_legacy_never_fall_back_to_host_or_raw_preparation", () =>
  database(
    Effect.gen(function* () {
      const seeded = yield* seed;
      let processes = 0,
        credentials = 0;
      yield* sessionProgram(
        Effect.gen(function* () {
          const factory = yield* Session.SecretPreparationFactory;
          expect(
            (yield* Effect.result(
              factory.open(seeded.job, { kind: "legacy-unprepared", executionId: execution.id }),
            ))._tag,
          ).toBe("Failure");
          const unavailable = {
            ...qualified,
            availability: { state: "unavailable" as const, reason: "scanner-unavailable" as const },
          };
          const service = yield* factory.open(seeded.job, unavailable);
          const result = yield* service.prepare(
            material,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          expect(result.state).toBe("withheld");
          expect(result.reasons).toContain("scanner-unavailable");
          yield* service.close();
          const legacy = {
            id: "legacy-execution",
            runtime: null,
            preparation: { registry: "", commands: [] },
            scripts: false as const,
          };
          yield* seeded.configuration.putExecution(legacy);
          const legacyProfile = {
            ...profile,
            id: decodeProfileId("legacy-profile"),
          };
          yield* seeded.configuration.appendProfile(
            { profile: legacyProfile, executionId: legacy.id },
            0,
          );
          const legacyJob = {
            ...job,
            id: decodeReviewId("legacy-review"),
            profile: legacyProfile,
            input: { ...job.input, profileId: legacyProfile.id },
          };
          yield* seeded.reviews.accept(legacyJob, "principal", "legacy-key", "legacy-digest");
          const legacyService = yield* factory.open(legacyJob, {
            kind: "legacy-unprepared",
            executionId: legacy.id,
          });
          expect(legacyService.mode).toBe("legacy-unprepared");
          expect(
            (yield* Effect.result(
              legacyService.prepare(
                { ...material, reviewId: legacyJob.id },
                defaultWindow,
                new AbortController().signal,
                sink,
              ),
            ))._tag,
          ).toBe("Failure");
          expect((yield* legacyService.summary()).state).toBe("legacy-unprepared");
          expect(yield* seeded.preparation.list(legacyJob.id)).toEqual([]);
          yield* legacyService.close();
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              processes++;
              return childFor(Buffer.from("[]"), 0);
            }),
        },
        async () => {
          credentials++;
          throw new Error("lookup prohibited");
        },
      );
      expect(processes).toBe(0);
      expect(credentials).toBe(0);
    }),
  ),
);
it.effect("explicit_binary_and_base64_artifacts_and_unregistered_task_text_are_withheld", () =>
  database(
    Effect.gen(function* () {
      const seeded = yield* seed;
      let processes = 0;
      const content = { encoding: "base64", data: "cHJpdmF0ZS1jYW5hcnk=" };
      const id = decodeArtifactId("binary-artifact"),
        text = canonical(content);
      yield* seeded.reviews.putArtifact({
        id,
        reviewId: job.id,
        snapshotId: job.snapshotId,
        kind: "unknown-binary",
        content,
        digest: hash(text),
      });
      const fresh = { ...task, id: decodeTaskId("binary-task"), contextArtifactIds: [id] };
      yield* seeded.reviews.putTask(fresh);
      yield* seeded.reviews.putAttempt({
        id: "binary-attempt",
        taskId: fresh.id,
        state: "planned",
        requestDigest: hash(canonical(fresh)),
        remoteStop: "unknown",
      });
      yield* seeded.reviews.appendNext(job.id, {
        type: "task.dispatch",
        handler: "dispatch",
        intentId: `task:${fresh.id}`,
        at: new Date(0).toISOString(),
        payload: {
          taskId: fresh.id,
          role: fresh.role,
          attemptId: "binary-attempt",
          deadline: 60000,
        },
      });
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const binary = yield* Session.materialFromString(
            job.id,
            { kind: "artifact", artifactId: id, field: "content" },
            text,
          );
          const result = yield* session.prepare(
            binary,
            { ...defaultWindow, taskId: fresh.id },
            new AbortController().signal,
            sink,
          );
          expect(result.reasons).toContain("unsupported-artifact");
          expect((yield* session.readView(result)).text).toBeNull();
          const transient = yield* Session.materialFromString(
            job.id,
            { kind: "task-text", taskId: fresh.id, field: "invented.rawTask" },
            "private-task-canary",
          );
          expect(
            (yield* Effect.result(
              session.prepare(
                transient,
                { ...defaultWindow, taskId: fresh.id },
                new AbortController().signal,
                sink,
              ),
            ))._tag,
          ).toBe("Failure");
          expect(processes).toBe(0);
          yield* session.close();
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              processes++;
              return childFor(Buffer.from("[]"), 0);
            }),
        },
      );
    }),
  ),
);
it.effect("combined_vocabulary_cap_and_generation_growth_latch_without_forgetting", () =>
  Effect.gen(function* () {
    for (const growth of ["detected", "credential"] as const)
      yield* database(
        Effect.gen(function* () {
          const texts = Array.from(
            { length: 16 },
            (_, index) =>
              `unit-${index.toString().padStart(2, "0")} ` +
              "x".repeat(32758) +
              "\n" +
              "y".repeat(index === 15 ? 32761 : 32768) +
              "\n",
          );
          texts.push("z");
          expect(texts.slice(0, 16).reduce((sum, text) => sum + Buffer.byteLength(text), 0)).toBe(
            1048569,
          );
          // "key" plus its distinct base64 spelling occupy 7 bytes; both private sets are individually below 1MiB.
          let actual = "key",
            calls = 0;
          const requirements = texts.map((text, index) => ({
            ...job.input.requirements[0]!,
            id: `req-${index}`,
            text,
            digest: hash(text),
          }));
          const seeded = yield* seedFor(texts[0]!, "automatic", requirements);
          yield* sessionProgram(
            Effect.gen(function* () {
              const session = yield* (yield* Session.SecretPreparationFactory).open(
                seeded.job,
                qualified,
              );
              const materials: Session.SecretMaterial[] = [];
              for (let index = 0; index < 16; index++) {
                const material = yield* Session.materialFromString(
                  job.id,
                  { kind: "requirement", requirementIndex: index, field: "text" },
                  texts[index]!,
                );
                materials.push(material);
                expect(
                  (yield* session.prepare(
                    material,
                    defaultWindow,
                    new AbortController().signal,
                    sink,
                  )).state,
                ).toBe("prepared");
              }
              if (growth === "credential") actual = "keys";
              const extra = yield* Session.materialFromString(
                job.id,
                { kind: "requirement", requirementIndex: 16, field: "text" },
                texts[16]!,
              );
              const result = yield* session.prepare(
                growth === "credential" ? materials[0]! : extra,
                defaultWindow,
                new AbortController().signal,
                sink,
              );
              expect(result.state).toBe("withheld");
              expect(result.reasons).toContain("vocabulary-limit");
              const after = calls;
              actual = "key";
              const retry = yield* session.prepare(
                materials[0]!,
                defaultWindow,
                new AbortController().signal,
                sink,
              );
              expect(retry.reasons).toContain("vocabulary-limit");
              expect(calls).toBe(after);
              expect(
                (yield* Effect.result(
                  session.finalizeProviderBody(
                    seeded.task,
                    connection.id,
                    { input: "safe" },
                    actual,
                  ),
                ))._tag,
              ).toBe("Failure");
              const latest = new Map(
                (yield* seeded.preparation.list(job.id)).map((value) => [value.materialId, value]),
              );
              expect([...latest.values()].every((value) => value.state === "withheld")).toBe(true);
              yield* session.close();
            }),
            {
              acquire: (invocation) =>
                Effect.sync(() => {
                  calls++;
                  const text = Buffer.from(invocation.input).toString();
                  return childFor(
                    Buffer.from(
                      JSON.stringify([{ RuleID: "fixture-rule", Match: text, Secret: text }]),
                    ),
                    10,
                  );
                }),
            },
            async () => actual,
          );
        }),
      );
  }),
);
it.effect("known_credential_span_bound_is_exact_before_scanning", () =>
  Effect.gen(function* () {
    for (const count of [4096, 4097])
      yield* database(
        Effect.gen(function* () {
          const text = "s ".repeat(count),
            seeded = yield* seedFor(text);
          let calls = 0;
          yield* sessionProgram(
            Effect.gen(function* () {
              const session = yield* (yield* Session.SecretPreparationFactory).open(
                seeded.job,
                qualified,
              );
              const material = yield* Session.materialFromString(
                job.id,
                { kind: "requirement", requirementIndex: 0, field: "text" },
                text,
              );
              const result = yield* session.prepare(
                material,
                defaultWindow,
                new AbortController().signal,
                sink,
              );
              expect(result.state).toBe(count === 4096 ? "prepared" : "withheld");
              expect(calls).toBe(count === 4096 ? 1 : 0);
              if (count === 4097) expect(result.reasons).toContain("span-limit");
              yield* session.close();
            }),
            {
              acquire: () =>
                Effect.sync(() => {
                  calls++;
                  return childFor(Buffer.from("[]"), 0);
                }),
            },
            async () => "s",
          );
        }),
      );
  }),
);
it.effect("finalizer_refresh_enforces_its_exact_generation_and_strips_private_state", () =>
  Effect.gen(function* () {
    for (const changeDuringFinalizer of [false, true])
      yield* database(
        Effect.gen(function* () {
          const fallback = {
            ...connection,
            id: decodeConnectionId("body-fallback"),
            identity: "body-fallback-identity",
          };
          const configuration = yield* Configuration.ReviewConfigurationStore;
          yield* configuration.putConnection(fallback);
          const bodyRoute = {
            ...route,
            fallback: { connectionId: fallback.id, model: "fallback-model", options: {} },
          };
          const bodyProfile = {
            ...profile,
            routes: {
              discovery: bodyRoute,
              investigation: bodyRoute,
              challenge: bodyRoute,
              reporting: bodyRoute,
            },
          };
          const texts = Array.from(
            { length: 16 },
            (_, index) =>
              `unit-${index.toString().padStart(2, "0")} ` +
              "x".repeat(32758) +
              "\n" +
              "y".repeat(index === 15 ? 32761 : 32768) +
              "\n",
          );
          const requirements = texts.map((text, index) => ({
            ...job.input.requirements[0]!,
            id: `req-${index}`,
            text,
            digest: hash(text),
          }));
          const seeded = yield* seedFor(texts[0]!, "automatic", requirements, bodyProfile);
          let finalizing = false,
            fallbackReads = 0,
            processes = 0;
          const sql = yield* SqlClient.SqlClient;
          yield* sessionProgram(
            Effect.gen(function* () {
              const session = yield* (yield* Session.SecretPreparationFactory).open(
                seeded.job,
                qualified,
              );
              for (let index = 0; index < texts.length; index++)
                expect(
                  (yield* session.prepare(
                    yield* Session.materialFromString(
                      job.id,
                      { kind: "requirement", requirementIndex: index, field: "text" },
                      texts[index]!,
                    ),
                    defaultWindow,
                    new AbortController().signal,
                    sink,
                  )).state,
                ).toBe("prepared");
              finalizing = true;
              const result = yield* Effect.result(
                session.finalizeProviderBody(
                  seeded.task,
                  connection.id,
                  { input: [{ text: "safe" }] },
                  "key",
                ),
              );
              expect(result._tag).toBe(changeDuringFinalizer ? "Failure" : "Success");
              if (result._tag === "Success") {
                expect(Object.keys(result.success).sort()).toEqual([
                  "body",
                  "bodyDigest",
                  "observationIds",
                  "serializedBody",
                ]);
                expect(result.success.observationIds).toHaveLength(16);
                expect(JSON.stringify(result.success.body)).toBe(result.success.serializedBody);
                expect(result.success.bodyDigest).toBe(hash(result.success.serializedBody));
                expect(Object.isFrozen(result.success.body.input)).toBe(true);
              } else {
                expect((yield* session.summary()).state).toBe("blocked");
                expect(
                  (yield* session.prepare(
                    yield* Session.materialFromString(
                      job.id,
                      { kind: "requirement", requirementIndex: 0, field: "text" },
                      texts[0]!,
                    ),
                    defaultWindow,
                    new AbortController().signal,
                    sink,
                  )).reasons,
                ).toContain("vocabulary-limit");
              }
              expect(processes).toBe(16);
              expect(fallbackReads).toBe(2);
              expect(
                (yield* seeded.reviews.events(job.id)).filter(
                  (event) => event.type === "model.request-reserved",
                ),
              ).toEqual([]);
              expect(
                (yield* sql<{
                  count: number;
                }>`SELECT COUNT(*) AS count FROM review_artifacts WHERE json_extract(body, '$.kind') = 'secret-preparation-body'`)[0]
                  ?.count,
              ).toBe(0);
              yield* session.close();
            }),
            {
              acquire: (invocation) =>
                Effect.sync(() => {
                  processes++;
                  const text = Buffer.from(invocation.input).toString();
                  return childFor(
                    Buffer.from(
                      JSON.stringify([{ RuleID: "fixture-rule", Match: text, Secret: text }]),
                    ),
                    10,
                  );
                }),
            },
            async (id) => {
              if (id === connection.id) return "key";
              if (finalizing) {
                fallbackReads++;
                if (changeDuringFinalizer && fallbackReads >= 2) return "z";
              }
              return undefined;
            },
          );
        }),
      );
  }),
);
it.effect("failed_detected_value_revision_cannot_leave_an_unsent_view_usable", () =>
  database(
    Effect.gen(function* () {
      const text = "detected-secret",
        requirements = [0, 1].map((index) => ({
          ...job.input.requirements[0]!,
          id: `req-${index}`,
          text: index === 0 ? text : `${text} `,
          digest: hash(index === 0 ? text : `${text} `),
        }));
      const seeded = yield* seedFor(text, "automatic", requirements),
        sql = yield* SqlClient.SqlClient;
      let calls = 0;
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const first = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            text,
          );
          const old = yield* session.prepare(
            first,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          yield* sql`CREATE TRIGGER fail_revision_fixture BEFORE INSERT ON review_artifacts WHEN json_extract(NEW.body, '$.kind') = 'secret-preparation-view' BEGIN SELECT RAISE(ABORT, 'synthetic revision refusal'); END`;
          const second = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 1, field: "text" },
            `${text} `,
          );
          expect(
            (yield* Effect.result(
              session.prepare(second, defaultWindow, new AbortController().signal, sink),
            ))._tag,
          ).toBe("Failure");
          expect((yield* Effect.result(session.readView(old)))._tag).toBe("Failure");
          expect(
            (yield* Effect.result(
              session.finalizeProviderBody(seeded.task, connection.id, { input: "safe" }, "key"),
            ))._tag,
          ).toBe("Failure");
          yield* sql`DROP TRIGGER fail_revision_fixture`;
          yield* session.close();
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              calls++;
              return childFor(
                Buffer.from(
                  JSON.stringify(
                    calls === 1 ? [] : [{ RuleID: "fixture-rule", Match: text, Secret: text }],
                  ),
                ),
                calls === 1 ? 0 : 10,
              );
            }),
        },
        async () => "key",
      );
    }),
  ),
);
it.effect(
  "successful_cached_view_survives_idle_preparation_cutoff_but_not_task_expiry_or_cancel",
  () =>
    Effect.gen(function* () {
      for (const terminal of ["expired", "cancelled"] as const)
        yield* database(
          Effect.gen(function* () {
            yield* TestClock.setTime(0);
            const seeded = yield* seedFor("safe");
            let calls = 0;
            yield* sessionProgram(
              Effect.gen(function* () {
                const session = yield* (yield* Session.SecretPreparationFactory).open(
                  seeded.job,
                  qualified,
                );
                const material = yield* Session.materialFromString(
                  job.id,
                  { kind: "requirement", requirementIndex: 0, field: "text" },
                  "safe",
                );
                const prepared = yield* session.prepare(
                  material,
                  defaultWindow,
                  new AbortController().signal,
                  sink,
                );
                yield* TestClock.adjust(15000);
                expect((yield* session.readView(prepared)).text).toBe("safe");
                expect(
                  (yield* session.finalizeProviderBody(
                    seeded.task,
                    connection.id,
                    { input: "safe" },
                    "key",
                  )).observationIds,
                ).toEqual([prepared.observationId]);
                if (terminal === "expired") yield* TestClock.adjust(45000);
                else
                  yield* seeded.reviews.updateJob(job.id, {
                    state: "cancelling",
                    cancellationReason: "synthetic cancellation",
                  });
                expect((yield* Effect.result(session.readView(prepared)))._tag).toBe("Failure");
                expect(
                  (yield* Effect.result(
                    session.finalizeProviderBody(
                      seeded.task,
                      connection.id,
                      { input: "safe" },
                      "key",
                    ),
                  ))._tag,
                ).toBe("Failure");
                expect(calls).toBe(1);
                yield* session.close();
              }),
              {
                acquire: () =>
                  Effect.sync(() => {
                    calls++;
                    return childFor(Buffer.from("[]"), 0);
                  }),
              },
              async () => "key",
            );
          }),
        );
    }),
);
it.effect("credential_acquisition_honors_cancellation_and_the_shared_preparation_cutoff", () =>
  Effect.gen(function* () {
    for (const stop of ["cancelled", "time-limit"] as const)
      yield* database(
        Effect.gen(function* () {
          const seeded = yield* seedFor("safe"),
            started = yield* Deferred.make<void>(),
            aborted = yield* Deferred.make<void>();
          let processes = 0;
          const controller = new AbortController();
          yield* sessionProgram(
            Effect.gen(function* () {
              const session = yield* (yield* Session.SecretPreparationFactory).open(
                seeded.job,
                qualified,
              );
              const material = yield* Session.materialFromString(
                job.id,
                { kind: "requirement", requirementIndex: 0, field: "text" },
                "safe",
              );
              const preparing = yield* Effect.forkChild(
                session.prepare(material, defaultWindow, controller.signal, sink),
              );
              yield* Deferred.await(started);
              if (stop === "cancelled") controller.abort();
              else yield* TestClock.adjust(10001);
              const result = yield* Fiber.join(preparing);
              expect(result.state).toBe("withheld");
              expect(result.reasons).toContain(stop);
              expect(processes).toBe(0);
              yield* Deferred.await(aborted);
              yield* session.close();
            }),
            {
              acquire: () =>
                Effect.sync(() => {
                  processes++;
                  return childFor(Buffer.from("[]"), 0);
                }),
            },
            (_id, signal) =>
              new Promise((_resolve, reject) => {
                const abort = () => {
                  Deferred.doneUnsafe(aborted, Effect.void);
                  reject(new Error("synthetic aborted key lookup"));
                };
                if (signal?.aborted) abort();
                else signal?.addEventListener("abort", abort, { once: true });
                Deferred.doneUnsafe(started, Effect.void);
              }),
          );
        }),
      );
  }),
);
it.effect("late_commit_is_historical_and_cannot_authorize_a_prepared_view", () =>
  database(
    Effect.gen(function* () {
      const seeded = yield* seedFor("safe"),
        committed = yield* Deferred.make<void>(),
        allowReturn = yield* Deferred.make<void>();
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const material = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            "safe",
          );
          const preparing = yield* Effect.forkChild(
            Effect.result(
              session.prepare(material, defaultWindow, new AbortController().signal, sink),
            ),
          );
          yield* Deferred.await(committed);
          yield* TestClock.adjust(10001);
          yield* Deferred.succeed(allowReturn, undefined);
          expect((yield* Fiber.join(preparing))._tag).toBe("Failure");
          const observation = (yield* seeded.preparation.list(job.id)).at(-1)!;
          const historical: C.PreparedMaterial = {
            observationId: observation.id,
            viewArtifactId: observation.viewArtifactId,
            state: observation.state,
            rawDigest: observation.rawDigest,
            scannerInputDigest: observation.scannerInputDigest,
            viewDigest: observation.viewDigest,
            reasons: observation.reasons,
            limitations: observation.limitations,
          };
          expect(observation.state).toBe("prepared");
          expect((yield* Effect.result(session.readView(historical)))._tag).toBe("Failure");
          expect(
            (yield* Effect.result(
              session.finalizeProviderBody(seeded.task, connection.id, { input: "safe" }, "key"),
            ))._tag,
          ).toBe("Failure");
          yield* session.close();
        }),
        { acquire: () => Effect.succeed(childFor(Buffer.from("[]"), 0)) },
        async () => "key",
        Deferred.succeed(committed, undefined).pipe(Effect.andThen(Deferred.await(allowReturn))),
      );
    }),
  ),
);
it.effect("large_repeated_match_is_never_a_prefix_scan", () =>
  Effect.gen(function* () {
    const text = "s".repeat(5000) + " extra s";
    const { view, observation } = yield* runMaterial(
      text,
      [{ RuleID: "fixture-rule", Match: "s", Secret: "s" }],
      10,
    );
    expect(view.text).toBe("*".repeat(5000) + " extra *");
    expect(observation.spans).toHaveLength(2);
  }),
);
it.effect("stale_captured_body_is_refused_after_detected_value_revision", () =>
  database(
    Effect.gen(function* () {
      const secret = 'detected-"secret"\\秘密\nvalue',
        text = `prefix ${secret} tail`;
      const requirements = [0, 1].map((index) => ({
        ...job.input.requirements[0]!,
        id: `req-${index}`,
        text: index === 0 ? text : `${text} `,
        digest: hash(index === 0 ? text : `${text} `),
      }));
      const seeded = yield* seedFor(text, "automatic", requirements),
        sql = yield* SqlClient.SqlClient;
      let scans = 0,
        reads = 0;
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const first = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 0, field: "text" },
            text,
          );
          const second = yield* Session.materialFromString(
            job.id,
            { kind: "requirement", requirementIndex: 1, field: "text" },
            `${text} `,
          );
          const old = yield* session.prepare(
            first,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          const captured = { input: (yield* session.readView(old)).text! };
          const discovered = yield* session.prepare(
            second,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          expect((yield* Effect.result(session.readView(old)))._tag).toBe("Failure");
          const history = yield* seeded.preparation.list(job.id),
            revised = history.findLast((value) => value.materialId === first.id)!;
          expect(revised.id).not.toBe(old.observationId);
          const freshText = (yield* seeded.preparation.get(job.id, revised.id)).view!.text!;
          expect(freshText).not.toContain(secret);
          for (const staleBody of [
            captured,
            { input: JSON.stringify(secret).slice(1, -1) },
            { [secret]: "safe" },
          ]) {
            const stale = yield* Effect.result(
              session.finalizeProviderBody(seeded.task, connection.id, staleBody, "key"),
            );
            expect(stale._tag).toBe("Failure");
            if (stale._tag === "Failure")
              expect(JSON.stringify(stale.failure)).not.toContain(secret);
          }
          const before = reads;
          const rebuilt = yield* session.finalizeProviderBody(
            seeded.task,
            connection.id,
            { input: freshText },
            "key",
          );
          expect(reads - before).toBe(2);
          expect(scans).toBe(2);
          expect(JSON.stringify(rebuilt.body)).toBe(rebuilt.serializedBody);
          expect(hash(rebuilt.serializedBody)).toBe(rebuilt.bodyDigest);
          expect(rebuilt.observationIds).toEqual([revised.id, discovered.observationId]);
          expect(rebuilt.serializedBody).not.toContain(secret);
          expect(
            (yield* seeded.reviews.events(job.id)).filter(
              (event) => event.type === "model.request-reserved",
            ),
          ).toEqual([]);
          expect(
            (yield* sql<{
              count: number;
            }>`SELECT COUNT(*) AS count FROM review_artifacts WHERE json_extract(body, '$.kind') = 'secret-preparation-body'`)[0]
              ?.count,
          ).toBe(0);
          yield* session.close();
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              scans++;
              return childFor(
                Buffer.from(
                  JSON.stringify(
                    scans === 1 ? [] : [{ RuleID: "fixture-rule", Match: secret, Secret: secret }],
                  ),
                ),
                scans === 1 ? 0 : 10,
              );
            }),
        },
        async () => {
          reads++;
          return "key";
        },
      );
    }),
  ),
);
it.effect.each([
  "detected-revision",
  "failed-revision",
  "closed",
  "refresh-required",
  "vocabulary-limited",
] as const)("body_finalization_refuses_after_serialized_queued_%s", (change) =>
  database(
    Effect.gen(function* () {
      const secret = "interleaved-detected-secret";
      const texts =
        change === "vocabulary-limited"
          ? [
              ...Array.from(
                { length: 16 },
                (_, index) =>
                  `unit-${index.toString().padStart(2, "0")} ` +
                  "x".repeat(32758) +
                  "\n" +
                  "y".repeat(index === 15 ? 32761 : 32768) +
                  "\n",
              ),
              "z",
            ]
          : // Different bytes so the second unit is scanned rather than reusing the first scan.
            [`prefix ${secret} tail`, `prefix ${secret} tail `];
      const requirements = texts.map((text, index) => ({
        ...job.input.requirements[0]!,
        id: `req-${index}`,
        text,
        digest: hash(text),
      }));
      const fallbackId = decodeConnectionId("interleaved-fallback"),
        configuration = yield* Configuration.ReviewConfigurationStore;
      if (change === "refresh-required")
        yield* configuration.putConnection({
          ...connection,
          id: fallbackId,
          identity: "interleaved-fallback-identity",
        });
      const selectedRoute =
        change === "refresh-required"
          ? {
              ...route,
              fallback: { connectionId: fallbackId, model: "fallback-model", options: {} },
            }
          : route;
      const producingProfile = {
        ...profile,
        routes: {
          discovery: selectedRoute,
          investigation: selectedRoute,
          challenge: selectedRoute,
          reporting: selectedRoute,
        },
      };
      const seeded = yield* seedFor(texts[0]!, "automatic", requirements, producingProfile),
        sql = yield* SqlClient.SqlClient;
      const registrationRead = yield* Deferred.make<void>(),
        actionQueued = yield* Deferred.make<void>(),
        revisionStarted = yield* Deferred.make<void>(),
        allowRevisionClose = yield* Deferred.make<void>(),
        allowMutation = yield* Deferred.make<void>(),
        retryQueued = yield* Deferred.make<void>();
      const allowRegistration = Promise.withResolvers<string | undefined>();
      let finalizing = false,
        registrationHeld = false,
        scans = 0,
        fallbackValue = "fallback-key";
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          let first: C.PreparedMaterial | undefined;
          const initialCount = change === "vocabulary-limited" ? 16 : 1;
          for (let index = 0; index < initialCount; index++) {
            const prepared = yield* session.prepare(
              yield* Session.materialFromString(
                job.id,
                { kind: "requirement", requirementIndex: index, field: "text" },
                texts[index]!,
              ),
              defaultWindow,
              new AbortController().signal,
              sink,
            );
            if (index === 0) first = prepared;
          }
          const captured =
            change === "detected-revision"
              ? { input: (yield* session.readView(first!)).text! }
              : { input: "safe" };
          if (change === "failed-revision")
            yield* sql`CREATE TRIGGER fail_interleaved_revision BEFORE INSERT ON review_artifacts WHEN json_extract(NEW.body, '$.kind') = 'secret-preparation-view' BEGIN SELECT RAISE(ABORT, 'synthetic revision refusal'); END`;
          finalizing = true;
          const finalizer = yield* Effect.forkChild(
            Effect.result(
              session.finalizeProviderBody(seeded.task, connection.id, captured, "key"),
            ),
          );
          yield* Deferred.await(registrationRead);
          const mutation =
            change === "closed"
              ? session.close().pipe(Effect.as("closed"))
              : change === "refresh-required"
                ? Effect.sync(() => {
                    fallbackValue = "changed-fallback-key";
                  }).pipe(
                    Effect.andThen(session.registerSelected(seeded.task, connection.id, "key")),
                  )
                : session.prepare(
                    yield* Session.materialFromString(
                      job.id,
                      { kind: "requirement", requirementIndex: initialCount, field: "text" },
                      texts[initialCount]!,
                    ),
                    defaultWindow,
                    new AbortController().signal,
                    sink,
                  );
          // Explicit milestones serialize this control; a queued semaphore waiter alone
          // does not establish the registration/finalization gap.
          const changing = yield* Effect.forkChild(
            Deferred.succeed(actionQueued, undefined).pipe(
              Effect.andThen(Deferred.await(allowMutation)),
              Effect.andThen(Effect.result(mutation)),
            ),
          );
          yield* Deferred.await(actionQueued);
          allowRegistration.resolve("key");
          expect((yield* Fiber.join(finalizer))._tag).toBe("Success");
          yield* Deferred.succeed(allowMutation, undefined);
          const hasProcess =
            change === "detected-revision" ||
            change === "failed-revision" ||
            change === "vocabulary-limited";
          if (hasProcess) yield* Deferred.await(revisionStarted);
          else yield* Fiber.await(changing);
          // For revision controls, this retry is invoked while the real preparation still
          // owns its session state and the synthetic process has not reported closure.
          const retry = yield* Effect.forkChild(
            Deferred.succeed(retryQueued, undefined).pipe(
              Effect.andThen(
                Effect.result(
                  session.finalizeProviderBody(seeded.task, connection.id, captured, "key"),
                ),
              ),
            ),
          );
          yield* Deferred.await(retryQueued);
          if (hasProcess) yield* Deferred.succeed(allowRevisionClose, undefined);
          const changed = yield* Fiber.join(changing);
          expect(changed._tag).toBe(
            change === "failed-revision" || change === "refresh-required" ? "Failure" : "Success",
          );
          if (change === "failed-revision") yield* sql`DROP TRIGGER fail_interleaved_revision`;
          const result = yield* Fiber.join(retry);
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure")
            expect(JSON.stringify(result.failure)).not.toContain(secret);
          expect(
            (yield* seeded.reviews.events(job.id)).filter(
              (event) => event.type === "model.request-reserved",
            ),
          ).toEqual([]);
          expect(
            (yield* sql<{
              count: number;
            }>`SELECT COUNT(*) AS count FROM review_artifacts WHERE json_extract(body, '$.kind') = 'secret-preparation-body'`)[0]
              ?.count,
          ).toBe(0);
          if (change !== "closed") yield* session.close();
        }),
        {
          acquire: (invocation) =>
            Effect.gen(function* () {
              scans++;
              const text = Buffer.from(invocation.input).toString();
              const findings =
                change === "vocabulary-limited"
                  ? [{ RuleID: "fixture-rule", Match: text, Secret: text }]
                  : scans === 1
                    ? []
                    : [{ RuleID: "fixture-rule", Match: secret, Secret: secret }];
              const child = childFor(
                Buffer.from(JSON.stringify(findings)),
                findings.length === 0 ? 0 : 10,
              );
              if (finalizing) {
                yield* Deferred.succeed(revisionStarted, undefined);
                return {
                  ...child,
                  closed: Deferred.await(allowRevisionClose).pipe(Effect.as({ exitCode: 10 })),
                };
              }
              return child;
            }),
        },
        async (id) => {
          if (id === fallbackId) return fallbackValue;
          if (finalizing && !registrationHeld) {
            registrationHeld = true;
            Deferred.doneUnsafe(registrationRead, Effect.void);
            return await allowRegistration.promise;
          }
          return "key";
        },
      );
    }),
  ),
);

it.effect("final_body_and_admission_are_checked_after_awaited_credential_refresh", () =>
  Effect.gen(function* () {
    for (const change of ["detected-body", "task-expired", "entry-expired", "cancelled"] as const)
      yield* database(
        Effect.gen(function* () {
          yield* TestClock.setTime(0);
          const secret = 'awaited-"detected"\\秘密\nvalue',
            seeded = yield* seedFor(secret),
            lookupStarted = yield* Deferred.make<void>();
          const allowLookup = Promise.withResolvers<string | undefined>();
          let finalizing = false,
            reads = 0,
            scans = 0;
          yield* sessionProgram(
            Effect.gen(function* () {
              const session = yield* (yield* Session.SecretPreparationFactory).open(
                seeded.job,
                qualified,
              );
              const material = yield* Session.materialFromString(
                job.id,
                { kind: "requirement", requirementIndex: 0, field: "text" },
                secret,
              );
              yield* session.prepare(
                material,
                {
                  ...defaultWindow,
                  taskDeadline: change === "entry-expired" ? 500 : defaultWindow.taskDeadline,
                },
                new AbortController().signal,
                sink,
              );
              const body = { input: "safe" };
              finalizing = true;
              const finalizer = yield* Effect.forkChild(
                Effect.result(
                  session.finalizeProviderBody(seeded.task, connection.id, body, "key"),
                ),
              );
              yield* Deferred.await(lookupStarted);
              if (change === "detected-body") body.input = JSON.stringify(secret).slice(1, -1);
              else if (change === "cancelled")
                yield* seeded.reviews.updateJob(job.id, {
                  state: "cancelling",
                  cancellationReason: "synthetic awaited cancellation",
                });
              else yield* TestClock.adjust(change === "entry-expired" ? 500 : 60000);
              allowLookup.resolve("key");
              expect((yield* Fiber.join(finalizer))._tag, change).toBe("Failure");
              expect(reads).toBe(2);
              expect(scans).toBe(1);
              expect(
                (yield* seeded.reviews.events(job.id)).filter(
                  (event) => event.type === "model.request-reserved",
                ),
              ).toEqual([]);
              yield* session.close();
            }),
            {
              acquire: () =>
                Effect.sync(() => {
                  scans++;
                  return childFor(
                    Buffer.from(
                      JSON.stringify([{ RuleID: "fixture-rule", Match: secret, Secret: secret }]),
                    ),
                    10,
                  );
                }),
            },
            async () => {
              if (finalizing && ++reads === 2) {
                Deferred.doneUnsafe(lookupStarted, Effect.void);
                return await allowLookup.promise;
              }
              return "key";
            },
          );
        }),
      );
  }),
);

it.effect("preparation_transient_uses_current_task_capture_and_bounded_existing_entry", () =>
  database(
    Effect.gen(function* () {
      yield* seed;
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* Effect.flatMap(Session.SecretPreparationFactory, (factory) =>
            factory.open(job, qualified),
          );
          const transient = yield* Session.materialFromString(
            job.id,
            { kind: "task-text", taskId: task.id, field: "search.query" },
            raw,
          );
          const prepared = yield* session.prepare(
            transient,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          expect((yield* session.readView(prepared)).text).toBe(raw);
          const foreign = yield* Session.materialFromString(
            job.id,
            { kind: "task-text", taskId: decodeTaskId("foreign"), field: "search.query" },
            raw,
          );
          expect(
            (yield* session
              .prepare(foreign, defaultWindow, new AbortController().signal, sink)
              .pipe(Effect.result))._tag,
          ).toBe("Failure");
          const arbitrary = yield* Session.materialFromString(
            job.id,
            { kind: "task-text", taskId: task.id, field: "provider.messages[0].text" },
            raw,
          );
          expect(
            (yield* session
              .prepare(arbitrary, defaultWindow, new AbortController().signal, sink)
              .pipe(Effect.result))._tag,
          ).toBe("Failure");
          yield* session.close();
          expect((yield* session.readView(prepared).pipe(Effect.result))._tag).toBe("Failure");
        }),
        { acquire: () => Effect.succeed(childFor(Buffer.from("[]"), 0)) },
      );
    }),
  ),
);

it.effect.each(["detection", "generation"] as const)(
  "fix1_terminal_transient_revisions_allow_current_task_recapture %s",
  (trigger) =>
    database(
      Effect.gen(function* () {
        const seeded = yield* seed;
        let key: string | undefined;
        yield* sessionProgram(
          Effect.gen(function* () {
            const session = yield* Effect.flatMap(Session.SecretPreparationFactory, (factory) =>
              factory.open(job, qualified),
            );
            const query = trigger === "detection" ? "alpha 秘密" : "alpha";
            const first = yield* Session.materialFromString(
              job.id,
              { kind: "task-text", taskId: task.id, field: "search.query" },
              query,
            );
            const prior = yield* session.prepare(
              first,
              defaultWindow,
              new AbortController().signal,
              sink,
            );
            expect((yield* session.readView(prior)).text).toBe(
              trigger === "detection" ? "alpha ******" : "alpha",
            );
            yield* seeded.reviews.putAttempt({
              id: "attempt",
              taskId: task.id,
              state: "completed",
              requestDigest: hash(canonical(task)),
              remoteStop: "confirmed",
            });
            yield* seeded.reviews.appendNext(job.id, {
              type: "task.completed",
              handler: "information",
              at: new Date(0).toISOString(),
              payload: { taskId: task.id, role: task.role },
            });
            const next = { ...task, id: decodeTaskId("task-b"), role: "investigation" as const };
            yield* seeded.reviews.putTask(next);
            yield* seeded.reviews.putAttempt({
              id: "attempt-b",
              taskId: next.id,
              state: "running",
              requestDigest: hash(canonical(next)),
              remoteStop: "unknown",
            });
            yield* seeded.reviews.appendNext(job.id, {
              type: "task.dispatch",
              handler: "dispatch",
              intentId: `task:${next.id}`,
              at: new Date(0).toISOString(),
              payload: {
                taskId: next.id,
                role: next.role,
                attemptId: "attempt-b",
                deadline: 60000,
              },
            });
            if (trigger === "generation") key = "new-review-private-key";
            const nextWindow = { ...defaultWindow, taskId: next.id };
            const current = yield* session.prepare(
              material,
              nextWindow,
              new AbortController().signal,
              sink,
            );
            expect(current.state).toBe("prepared");
            expect((yield* session.readView(prior).pipe(Effect.result))._tag).toBe("Failure");
            const recaptured = yield* Session.materialFromString(
              job.id,
              { kind: "task-text", taskId: next.id, field: "search.query" },
              query,
            );
            const currentQuery = yield* session.prepare(
              recaptured,
              nextWindow,
              new AbortController().signal,
              sink,
            );
            expect(recaptured.id).not.toBe(first.id);
            expect((yield* session.readView(currentQuery)).text).toBe(
              trigger === "detection" ? "************" : "alpha",
            );
            expect(
              (yield* session
                .prepare(first, nextWindow, new AbortController().signal, sink)
                .pipe(Effect.result))._tag,
            ).toBe("Failure");
            yield* session.close();
          }),
          {
            acquire: (invocation) => {
              const input = Buffer.from(invocation.input).toString("utf8");
              const found = trigger === "detection" && (input === raw || input === "alpha 秘密");
              return Effect.succeed(
                childFor(
                  Buffer.from(
                    found
                      ? JSON.stringify([
                          {
                            RuleID: "fixture-rule",
                            Match: input === raw ? raw : "秘密",
                            Secret: input === raw ? "alpha 秘密" : "秘密",
                          },
                        ])
                      : "[]",
                  ),
                  found ? 10 : 0,
                ),
              );
            },
          },
          async () => key,
        );
      }),
    ),
);

it.effect.each(["units", "bytes"] as const)(
  "task3_fix1_stored_and_transient_share_original_bounds %s",
  (limit) =>
    database(
      Effect.gen(function* () {
        const count = limit === "units" ? 128 : 32;
        const text = limit === "units" ? "x" : "x".repeat(32767) + "\n" + "y".repeat(32768);
        // Limits count distinct content, so each unit differs while keeping the same size.
        const unitText = (index: number) =>
          limit === "units" ? `x${index}` : text.slice(0, -6) + String(index).padStart(6, "0");
        const transientText = (index: number) =>
          limit === "units"
            ? `t${index}`
            : text.slice(0, -7) + "t" + String(index).padStart(6, "0");
        const requirements = Array.from({ length: count }, (_, index) => ({
          id: `req-${index}`,
          source: "owner",
          revision: "1",
          text: unitText(index),
          digest: hash(unitText(index)),
        }));
        const seeded = yield* seedFor("", "automatic", requirements);
        let scans = 0;
        yield* sessionProgram(
          Effect.gen(function* () {
            const session = yield* Effect.flatMap(Session.SecretPreparationFactory, (factory) =>
              factory.open(seeded.job, qualified),
            );
            for (let index = 0; index < count; index++) {
              const stored = yield* Session.materialFromString(
                job.id,
                { kind: "requirement", requirementIndex: index, field: "text" },
                unitText(index),
              );
              yield* session.prepare(stored, defaultWindow, new AbortController().signal, sink);
              const transient = yield* Session.materialFromString(
                job.id,
                {
                  kind: "task-text",
                  taskId: task.id,
                  field: `candidate.${index % 64}.${index < 64 ? "claim" : "conditions"}`,
                },
                transientText(index),
              );
              yield* session.prepare(transient, defaultWindow, new AbortController().signal, sink);
            }
            const before = scans;
            const extra = yield* Session.materialFromString(
              job.id,
              { kind: "task-text", taskId: task.id, field: "search.query" },
              "z",
            );
            const refused = yield* session
              .prepare(extra, defaultWindow, new AbortController().signal, sink)
              .pipe(Effect.result);
            expect(refused._tag).toBe("Failure");
            if (refused._tag === "Failure")
              expect(refused.failure.code).toBe("PREPARATION_UNAVAILABLE");
            expect(scans).toBe(before);
            const summary = yield* session.summary();
            expect(summary.preparedUnits).toBe(count * 2);
            expect(
              (yield* seeded.preparation.list(job.id)).reduce(
                (sum, entry) => sum + entry.originalBytes,
                0,
              ),
            ).toBe(
              Array.from(
                { length: count },
                (_, index) =>
                  Buffer.byteLength(unitText(index)) + Buffer.byteLength(transientText(index)),
              ).reduce((sum, bytes) => sum + bytes, 0),
            );
            yield* session.close();
          }),
          {
            acquire: () => {
              scans++;
              return Effect.succeed(childFor(Buffer.from("[]"), 0));
            },
          },
        );
      }),
    ),
  { timeout: 60000 },
);

it.effect.each(["acquisition", "child-close"] as const)(
  "task3_fix1_scanner_cutoff_waits_true_owned_stop %s",
  (boundary) =>
    database(
      Effect.gen(function* () {
        yield* seed;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const stopped = yield* Deferred.make<void>();
        let stopEffect: Effect.Effect<void> | undefined;
        let terminated = 0;
        yield* sessionProgram(
          Effect.gen(function* () {
            const session = yield* Effect.flatMap(Session.SecretPreparationFactory, (factory) =>
              factory.open(job, qualified),
            );
            const completed = yield* Deferred.make<void>();
            const pending = yield* Effect.forkChild(
              session
                .prepare(material, defaultWindow, new AbortController().signal, {
                  retainUntil: (_id, whenStopped) =>
                    Effect.sync(() => {
                      stopEffect = whenStopped;
                    }),
                })
                .pipe(Effect.tap(() => Deferred.succeed(completed, undefined))),
            );
            try {
              yield* Deferred.await(entered);
              const observing = yield* Effect.forkChild(
                stopEffect!.pipe(Effect.andThen(Deferred.succeed(stopped, undefined))),
              );
              yield* TestClock.adjust(2000);
              if (boundary === "child-close") yield* TestClock.adjust(1000);
              expect(yield* Deferred.isDone(stopped)).toBe(false);
              expect(yield* Deferred.isDone(completed)).toBe(false);
              yield* Deferred.succeed(release, undefined);
              const result = yield* Fiber.join(pending);
              expect(result.state).toBe("withheld");
              expect(result.reasons).toContain("time-limit");
              yield* Fiber.join(observing);
              expect(yield* Deferred.isDone(stopped)).toBe(true);
              expect(terminated).toBeGreaterThan(0);
            } finally {
              yield* Deferred.succeed(release, undefined);
              yield* session.close();
            }
          }),
          {
            acquire: () =>
              Effect.gen(function* () {
                if (boundary === "acquisition") {
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                }
                return {
                  writeInput: () => Effect.void,
                  closeInput: () => Effect.void,
                  stdout: Stream.fromEffect(
                    Deferred.succeed(entered, undefined).pipe(Effect.as(Buffer.from("[]"))),
                  ),
                  stderr: Stream.empty,
                  closed: (boundary === "child-close" ? Deferred.await(release) : Effect.void).pipe(
                    Effect.as({ exitCode: 0 }),
                  ),
                  terminate: () =>
                    Effect.sync(() => {
                      terminated++;
                    }),
                  kill: () => Effect.void,
                };
              }),
          },
        );
      }),
    ),
);

it.effect("prepared_same_task_context_read_and_search_reuse_exact_refs_without_scanning", () => {
  let scans = 0;
  const rig = Task4Rig.directFixture({
    scannerIO: {
      acquire: () =>
        Effect.sync(() => {
          scans++;
          return {
            writeInput: () => Effect.void,
            closeInput: () => Effect.void,
            stdout: Stream.make(Buffer.from("[]")),
            stderr: Stream.empty,
            terminate: () => Effect.void,
            kill: () => Effect.void,
            closed: Effect.succeed({ exitCode: 0 }),
          };
        }),
    },
  });
  return rig.use(({ task, input, keys, session, preparationStore }) =>
    Effect.gen(function* () {
      yield* input.registerSelected(
        task,
        task.route.connectionId,
        keys.get(task.route.connectionId)!,
      );
      const context = yield* input.context(task);
      const contextScans = scans;
      expect(yield* input.context(task)).toEqual(context);
      expect(scans).toBe(contextScans);
      const source = yield* input.source(task, task.snapshotId, "app.ts");
      const readScans = scans;
      expect(yield* input.source(task, task.snapshotId, "app.ts")).toEqual(source);
      expect(scans).toBe(readScans);
      const search = yield* input.search(task, task.snapshotId, "ordinary");
      const searchScans = scans;
      expect(yield* input.search(task, task.snapshotId, "ordinary")).toEqual(search);
      expect(scans).toBe(searchScans);
      const old = (yield* preparationStore.list(task.reviewId)).find(
        (item) => item.origin.kind === "source" && item.origin.field === "text",
      )!;
      const ref: C.PreparedMaterial = {
        observationId: old.id,
        viewArtifactId: old.viewArtifactId,
        state: old.state,
        rawDigest: old.rawDigest,
        scannerInputDigest: old.scannerInputDigest,
        viewDigest: old.viewDigest,
        reasons: old.reasons,
        limitations: old.limitations,
      };
      keys.set(task.route.connectionId, "task4-new-same-ref-key");
      expect(
        (yield* Effect.result(
          input.registerSelected(task, task.route.connectionId, "task4-new-same-ref-key"),
        ))._tag,
      ).toBe("Failure");
      expect((yield* Effect.result(session.readView(ref)))._tag).toBe("Failure");
      rig.controller.abort();
      expect((yield* Effect.result(input.source(task, task.snapshotId, "app.ts")))._tag).toBe(
        "Failure",
      );
      expect(scans).toBe(searchScans);
    }),
  );
});
it.effect("queued_preparations_are_not_charged_for_waiting_behind_other_scans", () =>
  database(
    Effect.gen(function* () {
      yield* TestClock.setTime(0);
      const seeded = yield* seedFor("safe");
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          // Thirty queued scans of 100 ms take 3 s; charging each one for the wait ahead of it
          // would cost about 46 s and exhaust the 30 s detailed-review scanner budget.
          const materials = yield* Effect.forEach(
            Array.from({ length: 30 }, (_, index) => index),
            (index) =>
              Session.materialFromString(
                job.id,
                { kind: "task-text", taskId: task.id, field: `candidate.${index}.claim` },
                `queued text ${index}`,
              ),
          );
          const results = yield* Effect.forEach(
            materials,
            (material) =>
              Effect.result(
                session.prepare(material, defaultWindow, new AbortController().signal, sink),
              ),
            { concurrency: "unbounded" },
          );
          expect(
            results.map((result) => (result._tag === "Success" ? result.success.state : "failed")),
          ).toEqual(Array.from({ length: 30 }, () => "prepared"));
          yield* session.close();
        }),
        {
          acquire: () => TestClock.adjust(100).pipe(Effect.as(childFor(Buffer.from("[]"), 0))),
        },
      );
    }),
  ),
);

it.effect("preScan_batches_clean_materials_and_falls_back_when_a_secret_is_found", () =>
  database(
    Effect.gen(function* () {
      yield* TestClock.setTime(0);
      const seeded = yield* seedFor("safe");
      let calls = 0;
      const scannedInputs: string[] = [];
      const childScanning = (
        onInput: (text: string) => { report: Uint8Array; exitCode: number },
      ) => {
        let buffer = Buffer.alloc(0);
        return {
          writeInput: (chunk: Uint8Array) =>
            Effect.sync(() => {
              buffer = Buffer.concat([buffer, chunk]);
            }),
          closeInput: () => Effect.void,
          stdout: Stream.fromEffect(
            Effect.sync(() => {
              const text = buffer.toString("utf8");
              scannedInputs.push(text);
              return onInput(text).report;
            }),
          ),
          stderr: Stream.empty,
          closed: Effect.sync(() => ({ exitCode: onInput(buffer.toString("utf8")).exitCode })),
          terminate: () => Effect.void,
          kill: () => Effect.void,
        };
      };
      yield* sessionProgram(
        Effect.gen(function* () {
          const session = yield* (yield* Session.SecretPreparationFactory).open(
            seeded.job,
            qualified,
          );
          const cleanMaterials = yield* Effect.forEach(
            Array.from({ length: 10 }, (_, index) => index),
            (index) =>
              Session.materialFromString(
                job.id,
                { kind: "task-text", taskId: task.id, field: `candidate.${index}.claim` },
                `clean field ${index}`,
              ),
          );
          yield* session.preScan!(
            cleanMaterials,
            defaultWindow,
            new AbortController().signal,
            sink,
          );
          expect(calls).toBe(1);
          const cleanResults = yield* Effect.forEach(cleanMaterials, (entry) =>
            session.prepare(entry, defaultWindow, new AbortController().signal, sink),
          );
          expect(cleanResults.every((item) => item.state === "prepared")).toBe(true);
          // All 10 individual prepare() calls reused the single clean pre-scan result.
          expect(calls).toBe(1);

          const dirtyBatch = yield* Effect.forEach(
            ["safe one", "secret=top-secret-123", "safe two"],
            (text, index) =>
              Session.materialFromString(
                job.id,
                { kind: "task-text", taskId: task.id, field: `candidate.${10 + index}.claim` },
                text,
              ),
          );
          yield* session.preScan!(dirtyBatch, defaultWindow, new AbortController().signal, sink);
          // Batch scan saw a finding and stayed at 2 calls without poisoning clean cache.
          expect(calls).toBe(2);
          const dirtyResults = yield* Effect.forEach(dirtyBatch, (entry) =>
            session.prepare(entry, defaultWindow, new AbortController().signal, sink),
          );
          // Individual fallback scans each of the 3 distinct items (2 -> 5 total calls).
          expect(calls).toBe(5);
          expect(dirtyResults.every((item) => item.state === "prepared")).toBe(true);
          const dirtyView = yield* session.readView(dirtyResults[1]!);
          expect(dirtyView.text).not.toContain("top-secret-123");
          expect(dirtyView.text).toBe("*".repeat("secret=top-secret-123".length));
          yield* session.close();
        }),
        {
          acquire: () =>
            Effect.sync(() => {
              calls++;
              return childScanning((text) =>
                text.includes("top-secret-123")
                  ? {
                      report: Buffer.from(
                        JSON.stringify([
                          {
                            RuleID: "fixture-rule",
                            Match: "secret=top-secret-123",
                            Secret: "top-secret-123",
                          },
                        ]),
                      ),
                      exitCode: 10,
                    }
                  : { report: Buffer.from("[]"), exitCode: 0 },
              );
            }),
        },
      );
      expect(scannedInputs).toHaveLength(5);
    }),
  ),
);
