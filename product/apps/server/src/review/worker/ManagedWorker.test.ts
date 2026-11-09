import * as PreparationRig from "../testkit/PreparationRig.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "@effect/vitest";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Fiber, Layer, Schema } from "effect";
import * as C from "@t3tools/contracts";
import * as Source from "../SourceAccess.ts";
import * as Reader from "../ContainedSourceReader.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as Worker from "./ManagedWorker.ts";
import * as Containers from "./ContainerController.ts";
import * as Preparation from "./DependencyPreparation.ts";
import * as Result from "./VitestResult.ts";
import * as Intervention from "../specialist/TestIntervention.ts";
import * as Mutants from "../specialist/Mutants.ts";
import * as Tools from "../runners/ReviewTools.ts";

const decodeRoleTask = Schema.decodeUnknownSync(C.RoleTask);
const decodeCheckRequest = Schema.decodeUnknownSync(C.CheckRequest);
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeSnapshotId = Schema.decodeUnknownSync(C.SnapshotId);
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);
const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const output = (text = "", truncated = false) => ({
  text,
  bytes: Buffer.byteLength(text),
  truncated,
});
const environment = {
  imageId: `sha256:${"a".repeat(64)}`,
  baseImage:
    "node:24.13.1-bookworm-slim@sha256:a81a03dd965b4052269a57fac857004022b522a4bf06e7a739e25e18bce45af2",
  dockerVersion: "29.4.3",
  platform: "linux",
  architecture: "arm64",
  nodeVersion: "v24.13.1",
  npmVersion: "11.8.0",
  pnpmVersion: "11.10.0",
  vitestVersion: "4.0.18",
  metadataGuard: {
    method: "landlock-pre-node-v1",
    landlockAbi: 6,
    asyncWritesDenied: true,
    descendantsRestricted: true,
    inheritedFilesClosed: true,
    parentSignalsDenied: true,
    coordinatorPathWritesDenied: true,
    protectedResultHandle: true,
  },
  preparationNetwork: "bridge",
  checkNetwork: "none",
} as const;
const rawReport = (message = "", status = "passed") =>
  JSON.stringify({
    numTotalTests: message ? 0 : 1,
    numPassedTests: message || status !== "passed" ? 0 : 1,
    numFailedTests: status === "failed" ? 1 : 0,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: [
      {
        name: "/job/check.test.ts",
        status: message || status === "failed" ? "failed" : "passed",
        message,
        assertionResults: message
          ? []
          : [
              {
                title: "works",
                fullName: "works",
                ancestorTitles: [],
                status,
                failureMessages: status === "failed" ? ["expected 1 to be 2"] : [],
                duration: 2,
              },
            ],
      },
    ],
    managedSetupErrors: [],
    managedReporterComplete: { version: 1, vitestVersion: "4.0.18", completed: true },
  });
const phase = (resultText: string | null = null, truncated = false): Containers.PhaseResult => ({
  phase: resultText === null ? "preparation" : "check",
  handle: "recorded-container",
  termination: "exited",
  exitCode: 0,
  stdout: output("", truncated),
  stderr: output(),
  result: output(resultText ?? JSON.stringify({ verified: true, limit: null, setupError: null })),
  environment: { ...environment, vitestVersion: resultText === null ? null : "4.0.18" },
  integrity: null,
  command: ["node", "/opt/review/run.mjs", resultText === null ? "preparation" : "check"],
  stopped: false,
});

const fixture = async (
  result = phase(rawReport()),
  hooks: { stop?: () => Promise<void> } = {},
  options: {
    missingCompletion?: boolean;
    sourceText?: string;
    packageFiles?: Readonly<Record<string, string>>;
    basePackageFiles?: Readonly<Record<string, string>>;
    preparationSettings?: Preparation.PreparationSettings;
    containerLayer?: Layer.Layer<
      Containers.ContainerController,
      C.ReviewError,
      Containers.ExecutionCapacity
    >;
  } = {},
) => {
  const rig = await makeReviewRig();
  const root = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-worker-unit-")),
  );
  const texts = options.packageFiles ?? {
    "package.json": JSON.stringify({
      name: "synthetic",
      engines: { node: "^24.0.0" },
      devDependencies: { vitest: "4.0.18" },
    }),
    "package-lock.json": JSON.stringify({ name: "synthetic", lockfileVersion: 3, packages: {} }),
  };
  for (const [path, text] of Object.entries(texts)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, path), text);
  }
  const snapshot = {
    ...rig.snapshot(),
    root,
    files: Object.entries(texts).map(([path, text]) => ({
      path,
      digest: hash(text),
      mode: 33188,
      kind: "file" as const,
    })),
  };
  await rig.run(rig.store.putSnapshot(snapshot));
  const baseTexts = options.basePackageFiles ?? texts;
  const baseRoot = options.basePackageFiles
    ? await NodeFSP.realpath(
        await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-worker-base-")),
      )
    : root;
  if (options.basePackageFiles)
    for (const [path, text] of Object.entries(baseTexts)) {
      await NodeFSP.mkdir(NodePath.dirname(NodePath.join(baseRoot, path)), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(baseRoot, path), text);
    }
  const baseSnapshot = {
    ...snapshot,
    id: options.basePackageFiles ? decodeSnapshotId("base-snapshot") : snapshot.id,
    root: baseRoot,
    files: Object.entries(baseTexts).map(([path, text]) => ({
      path,
      digest: hash(text),
      mode: 33188,
      kind: "file" as const,
    })),
  };
  if (options.basePackageFiles) await rig.run(rig.store.putSnapshot(baseSnapshot));
  const job = options.basePackageFiles
    ? { ...rig.job(), baseSnapshotId: baseSnapshot.id }
    : rig.job();
  await rig.accept(job, "principal", "key", "digest");
  const task = decodeRoleTask({
    id: "worker-task",
    reviewId: job.id,
    role: "investigation",
    snapshotId: snapshot.id,
    route: job.profile.routes.investigation,
    remaining: job.profile.limits,
    contextArtifactIds: [],
  });
  await rig.run(rig.store.putTask(task));
  const checkId = NodeCrypto.randomUUID();
  const request = decodeCheckRequest({
    taskId: task.id,
    snapshotId: snapshot.id,
    checkId,
    sourceArtifactId: `check-source-${NodeCrypto.randomUUID()}`,
    variantArtifactId: null,
    assertionRequirementIds: [],
    profile: "vitest",
    targetId: null,
  });
  const sourceContent = {
    path: "check.test.ts",
    text:
      options.sourceText ??
      "import { test, expect } from 'vitest'; test('works', () => expect(1).toBe(1));",
  };
  await rig.run(
    rig.store.putArtifact({
      id: request.sourceArtifactId,
      reviewId: job.id,
      snapshotId: snapshot.id,
      kind: "check-source",
      content: sourceContent,
      digest: hash(JSON.stringify(sourceContent)),
    }),
  );
  const requestId = decodeArtifactId(`check-request-${checkId}`);
  await rig.run(
    rig.store.putArtifact({
      id: requestId,
      reviewId: job.id,
      snapshotId: snapshot.id,
      kind: "check-request",
      content: decodeJsonObject(request),
      digest: hash(JSON.stringify(request)),
    }),
  );
  let provisionCount = 0;
  let stopCount = 0;
  let snapshotDigest = "";
  let overlaysDigest = "";
  const boundPhase = (received: Containers.PhaseResult): Containers.PhaseResult => ({
    ...received,
    integrity:
      options.missingCompletion && received.phase === "check"
        ? null
        : {
            version: 1,
            phase: received.phase,
            guard: environment.metadataGuard,
            snapshotDigest,
            overlayDigest: overlaysDigest,
            toolsDigest: Result.toolsDigest(received.environment!),
            resultDigest: received.result ? hash(received.result.text) : null,
            childExitCode: received.exitCode,
            childSignal: received.termination === "interrupted" ? "SIGKILL" : null,
            sourceVerified: true,
            reporterComplete: received.phase === "check",
            completed: received.termination === "exited",
            limit: null,
            setupError: null,
          },
  });
  const controller: Containers.ContainerController["Service"] = {
    provision: (files, _plan, check) => {
      provisionCount++;
      const descriptor = (file: Containers.WorkerFile) => ({
        path: file.path,
        kind: file.kind,
        mode: file.mode,
        digest: NodeCrypto.createHash("sha256").update(file.bytes).digest("hex"),
      });
      snapshotDigest = hash(Result.canonicalJson(files.map(descriptor)));
      overlaysDigest = hash(Result.canonicalJson(check.files.map(descriptor)));
      return Effect.succeed({
        id: "workspace",
        preparationProfile: { id: "prep", timeoutMs: 60000 },
        checkProfile: { id: "check", timeoutMs: 60000 },
      });
    },
    start: (profile) =>
      Effect.succeed(profile.id === "prep" ? "prep-container" : "check-container"),
    wait: (handle) => Effect.succeed(boundPhase(handle === "prep-container" ? phase() : result)),
    stop: () =>
      Effect.tryPromise({
        try: async () => {
          await hooks.stop?.();
          stopCount++;
        },
        catch: () =>
          new C.ReviewError({
            code: "WORKER_STOP_FAILED",
            message: "Local stop failed.",
            field: null,
            retry: "uncertain",
          }),
      }),
    discard: () => Effect.void,
  };
  const controllerLayer =
    options.containerLayer ?? Layer.succeed(Containers.ContainerController, controller);
  const sourceLayer = Source.layer.pipe(
    Layer.provide(Reader.nodeLayer),
    Layer.provide(NodeServices.layer),
  );
  const settingsLayer = options.preparationSettings
    ? Layer.succeed(Preparation.Settings, {
        get: () => Effect.succeed(options.preparationSettings!),
      })
    : Preparation.defaultSettingsLayer;
  const preparationLayer = Preparation.layer.pipe(
    Layer.provide(controllerLayer),
    Layer.provide(settingsLayer),
  );
  const layer = Worker.layer.pipe(
    Layer.provide(controllerLayer),
    Layer.provide(sourceLayer),
    Layer.provide(preparationLayer),
    Layer.provide(Containers.capacityLayer),
  );
  const run = (
    value = request,
    limits = job.profile.limits,
    signal = new AbortController().signal,
  ) =>
    rig.run(
      Effect.flatMap(Worker.ManagedWorker, (worker) => worker.run(value, limits, signal)).pipe(
        Effect.provide(layer),
      ),
    );
  const productionDigestFor = (paths: ReadonlyArray<string>) => {
    const effective = new Map(snapshot.files.map((file) => [file.path, file]));
    const recorded = new Map(baseSnapshot.files.map((file) => [file.path, file]));
    for (const path of paths) {
      const entry = recorded.get(path);
      if (entry) effective.set(path, entry);
    }
    return Intervention.productionDigest({
      ...snapshot,
      files: [...effective.values()].sort((first, second) => first.path.localeCompare(second.path)),
    });
  };
  const putProductionVariant = async (
    paths: ReadonlyArray<string>,
    overrides: Readonly<Record<string, unknown>> = {},
  ) => {
    const content = {
      version: 1,
      sourceSnapshotId: baseSnapshot.id,
      productionDigest: productionDigestFor(paths),
      paths,
      ...overrides,
    };
    const id = decodeArtifactId(`production-variant-${NodeCrypto.randomUUID()}`);
    await rig.run(
      rig.store.putArtifact({
        id,
        reviewId: job.id,
        snapshotId: snapshot.id,
        kind: "production-variant",
        content: decodeJsonObject(content),
        digest: hash(Result.canonicalJson(content)),
      }),
    );
    return id;
  };
  return {
    rig,
    root,
    baseRoot,
    baseSnapshot,
    snapshot,
    job,
    request,
    run,
    controller,
    putProductionVariant,
    provisionCount: () => provisionCount,
    stopCount: () => stopCount,
    result: async (observation: C.CheckObservation) =>
      Result.decodeArtifact(
        (await rig.run(rig.store.getArtifact(observation.resultArtifactId!)))!.content,
      ),
    dispose: async () => {
      await rig.dispose();
      await NodeFSP.rm(root, { force: true, recursive: true });
      if (baseRoot !== root) await NodeFSP.rm(baseRoot, { force: true, recursive: true });
    },
  };
};

describe("managed worker", () => {
  it("a_report_without_protected_normal_completion_is_inconclusive", async () => {
    const f = await fixture(phase(rawReport()), {}, { missingCompletion: true });
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      expect(result.evidence).toBe("inconclusive");
      expect(result.tests.executed).toBe(0);
      expect(result.check?.stopped).toBe(true);
      expect(result.limits.join(" ")).toMatch(/completion|integrity/i);
    } finally {
      await f.dispose();
    }
  });
  it("registered_request_executes_and_persists_the_exact_producing_context", async () => {
    const f = await fixture();
    try {
      const observation = await f.run();
      expect(observation.outcome).toBe("completed");
      const result = await f.result(observation);
      expect(result).toMatchObject({
        reviewId: "review-original",
        taskId: "worker-task",
        snapshotId: "snapshot-original",
        request: f.request,
        tests: { executed: 1, passed: 1, failed: 0, emptySelection: false },
        evidence: "executed",
        environment,
      });
      expect(result.environmentDigest).toBe(observation.environmentDigest);
      expect(f.stopCount()).toBe(2);
      expect((await f.run()).id).toBe(observation.id);
      expect(f.provisionCount()).toBe(1);
    } finally {
      await f.dispose();
    }
  });
  it("unregistered_or_modified_request_never_reaches_materialization", async () => {
    const f = await fixture();
    try {
      for (const request of [
        { ...f.request, checkId: NodeCrypto.randomUUID() },
        { ...f.request, assertionRequirementIds: ["invented"] },
      ])
        await expect(f.run(request)).rejects.toThrow();
      expect(f.provisionCount()).toBe(0);
    } finally {
      await f.dispose();
    }
  });
  it("model_cannot_supply_production_content", async () => {
    const currentProduction = "export const cancel = () => false;\n";
    const baseProduction = "export const cancel = () => true;\n";
    const f = await fixture(
      phase(rawReport()),
      {},
      {
        packageFiles: {
          "package.json": JSON.stringify({ name: "synthetic", engines: { node: "^24.0.0" } }),
          "package-lock.json": JSON.stringify({
            name: "synthetic",
            lockfileVersion: 3,
            packages: {},
          }),
          "src/app.ts": currentProduction,
        },
        basePackageFiles: {
          "package.json": JSON.stringify({ name: "synthetic", engines: { node: "^24.0.0" } }),
          "package-lock.json": JSON.stringify({
            name: "synthetic",
            lockfileVersion: 3,
            packages: {},
          }),
          "src/app.ts": baseProduction,
        },
      },
    );
    const register = async (extra: Partial<C.CheckRequest>) => {
      const checkId = NodeCrypto.randomUUID();
      const request = decodeCheckRequest({ ...f.request, checkId, ...extra });
      await f.rig.run(
        f.rig.store.putArtifact({
          id: decodeArtifactId(`check-request-${checkId}`),
          reviewId: f.job.id,
          snapshotId: f.snapshot.id,
          kind: "check-request",
          content: decodeJsonObject(request),
          digest: hash(JSON.stringify(request)),
        }),
      );
      return request;
    };
    try {
      // A production variant names recorded paths only; arbitrary model-written bytes are invalid.
      const variant = await f.putProductionVariant(["src/app.ts"], {
        text: "export const cancel = () => false; // model supplied production",
      });
      const request = await register({ productionVariantArtifactId: variant });
      await expect(f.run(request)).rejects.toThrow();
      expect(f.provisionCount()).toBe(0);
    } finally {
      await f.dispose();
    }
  });
  it("production_mutant_is_derived_from_recorded_text", async () => {
    const baseProduction =
      "export const cancel = (actor, booking) => {\n  if (actor.id !== booking.ownerId) return false;\n  return true;\n};\n";
    const f = await fixture(
      phase(rawReport()),
      {},
      {
        packageFiles: {
          "package.json": JSON.stringify({ name: "synthetic", engines: { node: "^24.0.0" } }),
          "package-lock.json": JSON.stringify({
            name: "synthetic",
            lockfileVersion: 3,
            packages: {},
          }),
          "src/app.ts": baseProduction,
        },
        basePackageFiles: {
          "package.json": JSON.stringify({ name: "synthetic", engines: { node: "^24.0.0" } }),
          "package-lock.json": JSON.stringify({
            name: "synthetic",
            lockfileVersion: 3,
            packages: {},
          }),
          "src/app.ts": baseProduction,
        },
      },
    );
    const register = async (extra: Partial<C.CheckRequest>) => {
      const checkId = NodeCrypto.randomUUID();
      const request = decodeCheckRequest({ ...f.request, checkId, ...extra });
      await f.rig.run(
        f.rig.store.putArtifact({
          id: decodeArtifactId(`check-request-${checkId}`),
          reviewId: f.job.id,
          snapshotId: f.snapshot.id,
          kind: "check-request",
          content: decodeJsonObject(request),
          digest: hash(JSON.stringify(request)),
        }),
      );
      return request;
    };
    try {
      const [mutant] = Mutants.generate({ path: "src/app.ts", text: baseProduction });
      expect(mutant).toBeDefined();
      const variant = await f.putProductionVariant(["src/app.ts"], {
        mutations: [
          {
            path: "src/app.ts",
            operator: mutant!.operator,
            line: mutant!.line,
            fileDigest: mutant!.digest,
          },
        ],
      });
      const observation = await f.run(await register({ productionVariantArtifactId: variant }));
      expect(observation.outcome).toBe("completed");
      expect((await f.result(observation)).production?.[0]?.contentDigest).toBe(mutant!.digest);
      // A digest that does not match the engine-derived text is not accepted.
      const tampered = await f.putProductionVariant(["src/app.ts"], {
        mutations: [
          {
            path: "src/app.ts",
            operator: mutant!.operator,
            line: mutant!.line,
            fileDigest: "0".repeat(64),
          },
        ],
      });
      await expect(
        f.run(await register({ productionVariantArtifactId: tampered })),
      ).rejects.toThrow();
    } finally {
      await f.dispose();
    }
  });
  it("variant_cannot_mix_test_and_production_paths", async () => {
    const f = await fixture(
      phase(rawReport()),
      {},
      {
        packageFiles: {
          "package.json": JSON.stringify({ name: "synthetic", engines: { node: "^24.0.0" } }),
          "package-lock.json": JSON.stringify({
            name: "synthetic",
            lockfileVersion: 3,
            packages: {},
          }),
          "src/app.ts": "export const cancel = () => false;\n",
          "test/app.test.ts": "test('cancels', () => expect(true).toBe(true));\n",
        },
        basePackageFiles: {
          "package.json": JSON.stringify({ name: "synthetic", engines: { node: "^24.0.0" } }),
          "package-lock.json": JSON.stringify({
            name: "synthetic",
            lockfileVersion: 3,
            packages: {},
          }),
          "src/app.ts": "export const cancel = () => true;\n",
          "test/app.test.ts": "test('cancels', () => expect(true).toBe(true));\n",
        },
      },
    );
    const register = async (extra: Partial<C.CheckRequest>) => {
      const checkId = NodeCrypto.randomUUID();
      const request = decodeCheckRequest({ ...f.request, checkId, ...extra });
      await f.rig.run(
        f.rig.store.putArtifact({
          id: decodeArtifactId(`check-request-${checkId}`),
          reviewId: f.job.id,
          snapshotId: f.snapshot.id,
          kind: "check-request",
          content: decodeJsonObject(request),
          digest: hash(JSON.stringify(request)),
        }),
      );
      return request;
    };
    try {
      const valid = await f.putProductionVariant(["src/app.ts"]);
      expect((await f.run(await register({ productionVariantArtifactId: valid }))).outcome).toBe(
        "completed",
      );
      expect(f.provisionCount()).toBe(1);
      const mixed = await f.putProductionVariant(["src/app.ts", "test/app.test.ts"]);
      await expect(f.run(await register({ productionVariantArtifactId: mixed }))).rejects.toThrow();
      expect(f.provisionCount()).toBe(1);
    } finally {
      await f.dispose();
    }
  });
  it("production_variant_respects_limits_and_slots", async () => {
    const f = await fixture(
      phase(rawReport()),
      {},
      {
        packageFiles: {
          "package.json": JSON.stringify({ name: "synthetic", engines: { node: "^24.0.0" } }),
          "package-lock.json": JSON.stringify({
            name: "synthetic",
            lockfileVersion: 3,
            packages: {},
          }),
          "src/app.ts": "export const cancel = () => false;\n",
        },
        basePackageFiles: {
          "package.json": JSON.stringify({ name: "synthetic", engines: { node: "^24.0.0" } }),
          "package-lock.json": JSON.stringify({
            name: "synthetic",
            lockfileVersion: 3,
            packages: {},
          }),
          "src/app.ts": "export const cancel = () => true;\n",
        },
      },
    );
    const register = async (extra: Partial<C.CheckRequest>) => {
      const checkId = NodeCrypto.randomUUID();
      const request = decodeCheckRequest({ ...f.request, checkId, ...extra });
      await f.rig.run(
        f.rig.store.putArtifact({
          id: decodeArtifactId(`check-request-${checkId}`),
          reviewId: f.job.id,
          snapshotId: f.snapshot.id,
          kind: "check-request",
          content: decodeJsonObject(request),
          digest: hash(JSON.stringify(request)),
        }),
      );
      return request;
    };
    try {
      const variant = await f.putProductionVariant(["src/app.ts"]);
      const completed = await f.run(await register({ productionVariantArtifactId: variant }));
      expect(completed.outcome).toBe("completed");
      // The variant uses the same two-slot preparation/check lifecycle as any managed check.
      expect(f.provisionCount()).toBe(1);
      expect(f.stopCount()).toBe(2);
      const controller = new AbortController();
      controller.abort();
      const cancelled = await f.run(
        await register({ productionVariantArtifactId: variant }),
        f.job.profile.limits,
        controller.signal,
      );
      expect(cancelled.outcome).toBe("cancelled");
      expect(f.provisionCount()).toBe(1);
    } finally {
      await f.dispose();
    }
  });
  it("modified_snapshot_bytes_never_reach_a_container", async () => {
    const f = await fixture();
    try {
      await NodeFSP.writeFile(NodePath.join(f.root, "package.json"), "tampered");
      await expect(f.run()).rejects.toThrow();
      expect(f.provisionCount()).toBe(0);
    } finally {
      await f.dispose();
    }
  });
  it("import_error_is_setup_failure", async () => {
    const f = await fixture({
      ...phase(rawReport("Cannot find module './missing.js'")),
      exitCode: 1,
    });
    try {
      const observation = await f.run();
      expect(observation.outcome).toBe("setup_failed");
      expect(await f.result(observation)).toMatchObject({
        evidence: "inconclusive",
        tests: { executed: 0, setupErrors: ["Cannot find module './missing.js'"] },
      });
    } finally {
      await f.dispose();
    }
  });
  it("empty_selection_is_inconclusive", async () => {
    const f = await fixture(
      phase(
        JSON.stringify({
          numTotalTests: 0,
          numPassedTests: 0,
          numFailedTests: 0,
          numPendingTests: 0,
          numTodoTests: 0,
          testResults: [],
          managedSetupErrors: [],
        }),
      ),
    );
    try {
      const observation = await f.run();
      expect((await f.result(observation)).evidence).toBe("inconclusive");
    } finally {
      await f.dispose();
    }
  });
  it("truncated_result_cannot_confirm", async () => {
    const f = await fixture(phase(rawReport(), true));
    try {
      const observation = await f.run();
      expect(observation.truncated).toBe(true);
      expect((await f.result(observation)).evidence).toBe("inconclusive");
    } finally {
      await f.dispose();
    }
  });
  it("timeout_waits_for_local_stop", async () => {
    const startedStopping = Promise.withResolvers<void>();
    const finishStopping = Promise.withResolvers<void>();
    let stops = 0;
    const f = await fixture(
      { ...phase(rawReport()), termination: "timeout", exitCode: null },
      {
        stop: async () => {
          if (++stops === 2) {
            startedStopping.resolve();
            await finishStopping.promise;
          }
        },
      },
    );
    let completed = false;
    try {
      const running = f.run().then((value) => {
        completed = true;
        return value;
      });
      await startedStopping.promise;
      expect(completed).toBe(false);
      expect(await f.rig.observations(f.job.id)).toEqual([]);
      finishStopping.resolve();
      expect((await running).outcome).toBe("timeout");
    } finally {
      finishStopping.resolve();
      await f.dispose();
    }
  });
});

const cliResult = (text = ""): Containers.DockerCommandResult => ({
  exitCode: 0,
  termination: "exited",
  stdout: { data: Buffer.from(text), bytes: Buffer.byteLength(text), truncated: false },
  stderr: { data: new Uint8Array(), bytes: 0, truncated: false },
});
// A minimal regular-file docker-cp response is an external protocol fixture, never extracted.
const copyResponse = (text: string): Containers.DockerCommandResult => {
  const header = Buffer.alloc(512);
  header.write("result.json");
  header.write(`${Buffer.byteLength(text).toString(8).padStart(11, "0")}\0`, 124);
  header.write("0", 156);
  const bytes = Buffer.concat([header, Buffer.from(text), Buffer.alloc(1024)]);
  return { ...cliResult(), stdout: { data: bytes, bytes: bytes.length, truncated: false } };
};
const dockerBoundary = (
  kill?: () => Promise<void>,
  override?: (
    args: ReadonlyArray<string>,
    input?: Uint8Array,
  ) => Containers.DockerCommandResult | undefined,
) => {
  const calls: ReadonlyArray<string>[] = [];
  const creates: string[][] = [];
  const active = new Set<string>();
  const handles = new Map<string, { phase: string; outputVolume: string }>();
  const controls = new Map<string, { manifest: unknown[]; overlays: unknown[] }>();
  const commands: Containers.DockerCommands["Service"] = {
    run: (args, input) =>
      Effect.gen(function* () {
        calls.push(args);
        const overridden = override?.(args, input);
        if (overridden) return overridden;
        if (args[0] === "image")
          return cliResult(
            JSON.stringify([
              {
                Id: environment.imageId,
                Os: "linux",
                Architecture: "arm64",
                Config: {
                  Labels: {
                    "t3.review.base": environment.baseImage,
                    "t3.review.vitest": "4.0.18",
                    "t3.review.guard": "landlock-pre-node-v1",
                  },
                },
              },
            ]),
          );
        if (args[0] === "version") return cliResult("29.4.3");
        if (args[0] === "create") {
          creates.push([...args]);
          const id = hash(args[args.indexOf("--name") + 1]!);
          active.add(id);
          handles.set(id, {
            phase: args.at(-1)!,
            outputVolume: args.find((argument) => argument.endsWith("target=/output"))!,
          });
          return cliResult(id);
        }
        if (args[0] === "inspect")
          return cliResult(args[2] === "{{.State.Running}}" ? String(active.has(args[3]!)) : "0");
        if (args[0] === "kill") {
          if (kill) yield* Effect.promise(kill);
          active.delete(args[1]!);
        }
        if (args[0] === "start") {
          active.delete(args[2]!);
          return cliResult();
        }
        if (args[0] === "cp" && input) {
          const copied = Buffer.from(input);
          for (let offset = 0; offset + 512 <= copied.length;) {
            const name = copied
              .subarray(offset, offset + 100)
              .toString()
              .split("\0")[0];
            const size = Number.parseInt(
              copied
                .subarray(offset + 124, offset + 136)
                .toString()
                .replace(/\0/g, ""),
              8,
            );
            if (!name || !Number.isSafeInteger(size)) break;
            if (name === ".review-input.json") {
              const owned = handles.get(args.at(-1)!.split(":")[0]!)!;
              controls.set(
                owned.outputVolume,
                JSON.parse(copied.subarray(offset + 512, offset + 512 + size).toString()),
              );
            }
            offset += 512 + Math.ceil(size / 512) * 512;
          }
        }
        if (args[0] === "cp" && !input) {
          const owned = handles.get(args[1]!.split(":")[0]!)!;
          const tools = {
            nodeVersion: "v24.13.1",
            npmVersion: "11.8.0",
            pnpmVersion: "11.10.0",
            vitestVersion: owned.phase === "check" ? "4.0.18" : null,
            metadataGuard: environment.metadataGuard,
          };
          const rawResult =
            owned.phase === "check"
              ? rawReport()
              : JSON.stringify({ verified: true, limit: null, setupError: null });
          if (args[1]!.endsWith("environment.json")) return copyResponse(JSON.stringify(tools));
          if (args[1]!.endsWith("completion.json")) {
            const control = controls.get(owned.outputVolume)!;
            return copyResponse(
              JSON.stringify({
                version: 1,
                phase: owned.phase,
                guard: environment.metadataGuard,
                snapshotDigest: hash(Result.canonicalJson(control.manifest)),
                overlayDigest: hash(Result.canonicalJson(control.overlays)),
                toolsDigest: hash(Result.canonicalJson(tools)),
                resultDigest: hash(rawResult),
                childExitCode: 0,
                childSignal: null,
                sourceVerified: true,
                reporterComplete: owned.phase === "check",
                completed: true,
                limit: null,
                setupError: null,
              }),
            );
          }
          return copyResponse(rawResult);
        }
        return cliResult();
      }),
  };
  const layer = Containers.layer.pipe(
    Layer.provide(Layer.succeed(Containers.DockerCommands, commands)),
    Layer.provide(
      Layer.succeed(Containers.ContainerRuntime, {
        imageId: environment.imageId,
        dockerPath: "/usr/local/bin/docker",
        dockerHost: "unix:///synthetic.sock",
      }),
    ),
  );
  return { creates, commands, calls, layer };
};
const plan: Preparation.PreparationPlan = {
  manager: "npm",
  registry: "https://registry.npmjs.org/",
  commands: [],
};
const checkMaterial: Containers.CheckMaterial = {
  reviewId: Schema.decodeUnknownSync(C.ReviewId)("synthetic-review"),
  files: [{ path: "check.test.ts", bytes: Buffer.from("test source"), mode: 0o444, kind: "file" }],
  sourcePath: "check.test.ts",
};

const dependencyPlan = (files: Readonly<Record<string, string>>) => {
  const boundary = dockerBoundary();
  const preparationLayer = Preparation.layer.pipe(
    Layer.provide(boundary.layer),
    Layer.provide(Preparation.defaultSettingsLayer),
    Layer.provide(Containers.capacityLayer),
  );
  return Effect.flatMap(Preparation.DependencyPreparation, (preparation) =>
    preparation.plan(
      "synthetic-repository",
      Object.entries(files).map(([path, text]) => ({
        path,
        bytes: Buffer.from(text),
        mode: 0o644,
        kind: "file" as const,
      })),
    ),
  ).pipe(Effect.provide(preparationLayer));
};

describe("dependency source fields", () => {
  it.effect("accepts_npm_metadata_without_treating_it_as_a_package_fetch_source", () =>
    Effect.gen(function* () {
      const manifest = {
        name: "synthetic-metadata",
        homepage: "https://example.com/project",
        repository: { type: "git", url: "git+https://github.com/example/project.git" },
        funding: { url: "https://example.com/funding" },
        dependencies: { "is-number": "7.0.0" },
      };
      expect(
        yield* dependencyPlan({
          "package.json": JSON.stringify(manifest),
          "package-lock.json": JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "": manifest,
              "node_modules/is-number": {
                version: "7.0.0",
                resolved: "https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz",
                funding: { url: "https://example.org/package-funding" },
              },
            },
          }),
        }),
      ).toEqual({ manager: "npm", registry: "https://registry.npmjs.org/", commands: [] });
    }),
  );

  it.effect("accepts_pnpm_metadata_with_registry_only_resolution_fields", () =>
    Effect.gen(function* () {
      expect(
        yield* dependencyPlan({
          "package.json": JSON.stringify({
            name: "synthetic-metadata",
            packageManager: "pnpm@11.10.0",
            homepage: "https://example.com/project",
            repository: "git+https://github.com/example/project.git",
            dependencies: { "is-number": "7.0.0" },
          }),
          "pnpm-lock.yaml": `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      is-number:
        specifier: 7.0.0
        version: 7.0.0
packages:
  is-number@7.0.0:
    resolution: {tarball: https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz}
    funding: {url: https://example.org/package-funding}
snapshots:
  is-number@7.0.0: {}
`,
        }),
      ).toEqual({ manager: "pnpm", registry: "https://registry.npmjs.org/", commands: [] });
    }),
  );

  it.effect.each([
    "https://example.com/foreign-package.tgz",
    "git+https://github.com/example/project.git",
    "github:example/project",
    "file:../local-package",
    "link:../local-package",
    "workspace:*",
  ])("denies_an_actual_dependency_specification_%s", (specification) =>
    Effect.gen(function* () {
      const denied = yield* Effect.flip(
        dependencyPlan({
          "package.json": JSON.stringify({ dependencies: { foreign: specification } }),
          "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: {} }),
        }),
      );
      expect(denied.code).toBe("EXECUTION_LIMIT");
    }),
  );

  it.effect("denies_external_npm_tarballs_and_pnpm_resolution_sources", () =>
    Effect.gen(function* () {
      for (const files of [
        {
          "package.json": JSON.stringify({ dependencies: { foreign: "1.0.0" } }),
          "package-lock.json": JSON.stringify({
            lockfileVersion: 3,
            packages: {
              "node_modules/foreign": {
                version: "1.0.0",
                resolved: "https://example.com/foreign.tgz",
              },
            },
          }),
        },
        {
          "package.json": JSON.stringify({ dependencies: { foreign: "1.0.0" } }),
          "pnpm-lock.yaml":
            "lockfileVersion: '9.0'\npackages:\n  foreign@1.0.0:\n    resolution: {tarball: https://example.com/foreign.tgz}\n",
        },
        {
          "package.json": JSON.stringify({ dependencies: { foreign: "1.0.0" } }),
          "pnpm-lock.yaml":
            "lockfileVersion: '9.0'\npackages:\n  foreign@1.0.0:\n    resolution: {type: git, repo: https://github.com/example/project.git, commit: abc123}\n",
        },
      ])
        expect((yield* Effect.flip(dependencyPlan(files))).code).toBe("EXECUTION_LIMIT");
    }),
  );
});

describe("container controller", () => {
  it.effect("no_host_or_secret_mounts", () =>
    Effect.gen(function* () {
      const boundary = dockerBoundary();
      const capacity = yield* Containers.ExecutionCapacity;
      const controller = yield* Containers.ContainerController.pipe(
        Effect.provide(boundary.layer),
        Effect.provideService(Containers.ExecutionCapacity, capacity),
      );
      const workspace = yield* controller.provision([], plan, checkMaterial);
      for (const profile of [
        { id: "unknown", timeoutMs: 1 },
        { ...workspace.preparationProfile, mounts: ["/private/canary"] },
        { ...workspace.preparationProfile, env: { TOKEN: "secret" } },
      ])
        expect((yield* Effect.flip(controller.start(profile))).code).toMatch(/^WORKER_/);
      const prep = yield* controller.start(workspace.preparationProfile);
      yield* controller.wait(prep, new AbortController().signal);
      yield* controller.stop(prep);
      const check = yield* controller.start(workspace.checkProfile);
      const args = boundary.creates[1]!;
      expect(args).toContain("--read-only");
      for (const [flag, value] of [
        ["--user", "1000:1000"],
        ["--cap-drop", "ALL"],
        ["--security-opt", "no-new-privileges"],
        ["--cpus", "2"],
        ["--memory", "2g"],
        ["--pids-limit", "128"],
        ["--network", "none"],
      ])
        expect(args[args.indexOf(flag!) + 1]).toBe(value);
      const mounts = args.filter((_value, index) => args[index - 1] === "--mount");
      expect(mounts).toHaveLength(2);
      expect(
        mounts.every(
          (mount) =>
            mount.startsWith("type=volume,source=review-") &&
            !mount.includes("docker.sock") &&
            !mount.includes("/Users/"),
        ),
      ).toBe(true);
      expect(mounts[0]).toContain("target=/job,readonly");
      expect(args.filter((_value, index) => args[index - 1] === "--env")).toEqual([
        "HOME=/tmp",
        "TMPDIR=/tmp",
        "CI=true",
        "REVIEW_CHECK_PATH=check.test.ts",
      ]);
      yield* controller.stop(check);
      yield* controller.discard(workspace.id);
    }).pipe(Effect.provide(Containers.capacityLayer)),
  );

  it.effect("two_controllers_share_two_slots_until_local_stop_is_confirmed", () =>
    Effect.gen(function* () {
      const stopRequested = Promise.withResolvers<void>();
      const allowStop = Promise.withResolvers<void>();
      const firstBoundary = dockerBoundary(async () => {
        stopRequested.resolve();
        await allowStop.promise;
      });
      const secondBoundary = dockerBoundary();
      const capacity = yield* Containers.ExecutionCapacity;
      const first = yield* Containers.ContainerController.pipe(
        Effect.provide(firstBoundary.layer),
        Effect.provideService(Containers.ExecutionCapacity, capacity),
      );
      const second = yield* Containers.ContainerController.pipe(
        Effect.provide(secondBoundary.layer),
        Effect.provideService(Containers.ExecutionCapacity, capacity),
      );
      const one = yield* first.provision([], plan, checkMaterial);
      const two = yield* second.provision([], plan, checkMaterial);
      const three = yield* second.provision([], plan, checkMaterial);
      const firstHandle = yield* first.start(one.preparationProfile);
      const secondHandle = yield* second.start(two.preparationProfile);
      const waiting = yield* second.start(three.preparationProfile).pipe(Effect.forkChild);
      const stopping = yield* first.stop(firstHandle).pipe(Effect.forkChild);
      yield* Effect.promise(() => stopRequested.promise);
      expect(secondBoundary.creates).toHaveLength(1);
      allowStop.resolve();
      yield* Fiber.join(stopping);
      const thirdHandle = yield* Fiber.join(waiting);
      expect(secondBoundary.creates).toHaveLength(2);
      yield* second.stop(secondHandle);
      yield* second.stop(thirdHandle);
      for (const workspace of [one]) yield* first.discard(workspace.id);
      for (const workspace of [two, three]) yield* second.discard(workspace.id);
    }).pipe(Effect.provide(Containers.capacityLayer)),
  );
});

describe("bounded provisioning", () => {
  it.each(["timeout", "cancelled"] as const)(
    "stops_useful_provisioning_after_%s_and_cleans_exact_acquired_volumes",
    async (kind) => {
      let now = 1000;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
      const entered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const abort = new AbortController();
      const boundary = dockerBoundary();
      const operations: string[][] = [];
      const volumes = new Set<string>();
      let availabilityTimeout: number | undefined;
      const commands: Containers.DockerCommands["Service"] = {
        run: (args, input, timeoutMs, signal) =>
          Effect.gen(function* () {
            operations.push([...args]);
            if (args[0] === "image") availabilityTimeout = timeoutMs;
            if (args[0] === "volume" && args[1] === "create") volumes.add(args.at(-1)!);
            if (args[0] === "volume" && args[1] === "rm")
              for (const name of args.slice(2)) volumes.delete(name);
            const result = yield* boundary.commands.run(args, input, timeoutMs, signal);
            if (
              (kind === "timeout" && args[0] === "image") ||
              (kind === "cancelled" && args[0] === "volume" && args[1] === "create")
            ) {
              entered.resolve();
              yield* Effect.promise(() => finish.promise);
              if (kind === "timeout") now = 1100;
            }
            return result;
          }),
      };
      const layer = Containers.layer.pipe(
        Layer.provide(Layer.succeed(Containers.DockerCommands, commands)),
        Layer.provide(
          Layer.succeed(Containers.ContainerRuntime, {
            imageId: environment.imageId,
            dockerPath: "/usr/local/bin/docker",
            dockerHost: "unix:///synthetic.sock",
          }),
        ),
      );
      const f = await fixture(phase(), {}, { containerLayer: layer });
      try {
        const running = f.run(f.request, { ...f.job.profile.limits, jobMs: 50 }, abort.signal);
        await entered.promise;
        if (kind === "cancelled") abort.abort();
        finish.resolve();
        const observation = await running;
        expect(observation.outcome).toBe(kind);
        expect(availabilityTimeout).toBeGreaterThan(0);
        expect(availabilityTimeout).toBeLessThanOrEqual(50);
        const createdVolumes = operations.filter(
          (args) => args[0] === "volume" && args[1] === "create",
        );
        expect(createdVolumes).toHaveLength(kind === "cancelled" ? 1 : 0);
        expect(boundary.creates).toHaveLength(0);
        expect(volumes.size).toBe(0);
        if (kind === "cancelled") {
          expect(operations.filter((args) => args[0] === "volume" && args[1] === "rm")).toEqual([
            ["volume", "rm", createdVolumes[0]!.at(-1)!],
          ]);
        } else expect(operations.some((args) => args[0] === "version")).toBe(false);
      } finally {
        finish.resolve();
        await f.dispose();
        clock.mockRestore();
      }
    },
  );
});

const recordProof = async (value: { probe: string; [key: string]: unknown }) => {
  const directory = process.env.REVIEW_WORKER_PROOF_DIRECTORY;
  if (directory)
    await NodeFSP.writeFile(
      NodePath.join(directory, value.probe + ".json"),
      JSON.stringify(value, null, 2) + "\n",
    );
};
const liveImage = process.env.REVIEW_WORKER_IMAGE;
const livePackage = {
  name: "synthetic-managed-proof",
  version: "1.0.0",
  private: true,
  engines: { node: "^24.0.0" },
  dependencies: { "is-number": "7.0.0" },
  scripts: {
    postinstall:
      "node -e \"require('node:fs').writeFileSync('/output/LIFECYCLE_RAN', 'unexpected')\"",
  },
};
const liveFiles = {
  "package.json": JSON.stringify(livePackage),
  "package-lock.json": JSON.stringify({
    name: "synthetic-managed-proof",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": {
        name: "synthetic-managed-proof",
        version: "1.0.0",
        hasInstallScript: true,
        engines: { node: "^24.0.0" },
        dependencies: { "is-number": "7.0.0" },
      },
      "node_modules/is-number": {
        version: "7.0.0",
        resolved: "https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz",
        integrity:
          "sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng==",
        engines: { node: ">=0.12.0" },
      },
    },
  }),
};
const liveController = (onCheckStart?: () => void) => {
  const inspections: C.JsonObject[] = [];
  const checkHandles = new Set<string>();
  const recordingCommands = Layer.effect(
    Containers.DockerCommands,
    Effect.gen(function* () {
      const real = yield* Containers.DockerCommands;
      return Containers.DockerCommands.of({
        run: (args, input, timeoutMs, signal) =>
          Effect.gen(function* () {
            if (args[0] === "start" && checkHandles.has(args[2]!)) onCheckStart?.();
            const result = yield* real.run(args, input, timeoutMs, signal);
            if (result.exitCode !== 0)
              console.log(
                JSON.stringify({
                  dockerDiagnostic: args,
                  termination: result.termination,
                  exitCode: result.exitCode,
                  stderr: Buffer.from(result.stderr.data).toString().slice(0, 4096),
                }),
              );
            if (args[0] === "create" && result.exitCode === 0) {
              const handle = Buffer.from(result.stdout.data).toString().trim();
              if (args[args.indexOf("--network") + 1] === "none") checkHandles.add(handle);
              const inspected = yield* real.run(["inspect", handle]);
              inspections.push(
                decodeJsonObject(
                  (JSON.parse(Buffer.from(inspected.stdout.data).toString()) as unknown[])[0],
                ),
              );
            }
            return result;
          }),
      });
    }),
  ).pipe(Layer.provide(Containers.nodeCommandsLayer));
  const layer = Containers.layer.pipe(
    Layer.provide(recordingCommands),
    Layer.provide(
      Layer.succeed(Containers.ContainerRuntime, {
        imageId: liveImage!,
        dockerPath: "/usr/local/bin/docker",
        dockerHost: "unix:///Users/shripadhharish/.docker/run/docker.sock",
      }),
    ),
  );
  return { layer, inspections };
};
const liveFixture = (
  sourceText: string,
  onCheckStart?: () => void,
  options: {
    packageFiles?: Readonly<Record<string, string>>;
    preparationSettings?: Preparation.PreparationSettings;
  } = {},
) => {
  const controller = liveController(onCheckStart);
  return fixture(
    phase(),
    {},
    {
      ...options,
      sourceText,
      packageFiles: options.packageFiles ?? liveFiles,
      containerLayer: controller.layer,
    },
  ).then((rig) => ({ ...rig, inspections: controller.inspections }));
};

// Explicit image opt-in makes these real probes visible. Missing Docker is a failure, never a pass.
describe.skipIf(!liveImage)("real disposable worker", () => {
  it("executes_a_synthetic_assertion_and_denies_network_host_and_source_writes", async () => {
    const canaryDirectory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "managed-host-canary-"),
    );
    const canaryPath = NodePath.join(canaryDirectory, "canary");
    await NodeFSP.writeFile(canaryPath, "SYNTHETIC_HOST_ONLY");
    const f = await liveFixture(`
      import { test, expect } from 'vitest';
      import { readFile, writeFile } from 'node:fs/promises';
      import { connect } from 'node:net';
      import { createServer } from 'node:http';
      import isNumber from 'is-number';
      test('synthetic assertion detects a defect', () => expect(2).toBe(1));
      test('host and Docker socket are not mounted', async () => {
        await expect(readFile(${JSON.stringify(canaryPath)}, 'utf8')).rejects.toThrow();
        await expect(readFile('/var/run/docker.sock')).rejects.toThrow();
        expect(process.env.REVIEW_SYNTHETIC_HOST_TOKEN).toBeUndefined();
        expect(isNumber('42')).toBe(true);
        await expect(readFile('/output/LIFECYCLE_RAN')).rejects.toThrow();
        await expect(writeFile('/job/package.json', 'changed')).rejects.toThrow();
      });
      test('external network is denied and loopback is available', async () => {
        const connected = await new Promise((resolve) => {
          const socket = connect({ host: '1.1.1.1', port: 443 });
          socket.on('connect', () => { socket.destroy(); resolve(true); });
          socket.on('error', () => resolve(false));
          socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
        });
        expect(connected).toBe(false);
        const server = createServer((_request, response) => response.end('local-service'));
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        try {
          const address = server.address();
          expect(await (await fetch('http://127.0.0.1:' + address.port)).text()).toBe('local-service');
        } finally { await new Promise((resolve) => server.close(resolve)); }
      });
    `);
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      expect(observation.outcome).toBe("completed");
      expect(result).toMatchObject({
        evidence: "executed",
        tests: { executed: 3, passed: 2, failed: 1, setupErrors: [] },
        environment: {
          nodeVersion: "v24.13.1",
          pnpmVersion: "11.10.0",
          vitestVersion: "4.0.18",
          imageId: liveImage,
        },
      });
      expect(f.inspections).toHaveLength(2);
      const inspected = f.inspections[1]!;
      expect(inspected.HostConfig).toMatchObject({
        ReadonlyRootfs: true,
        NetworkMode: "none",
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        NanoCpus: 2000000000,
        Memory: 2147483648,
        PidsLimit: 128,
      });
      expect(inspected.Config).toMatchObject({ User: "1000:1000", WorkingDir: "/job" });
      expect(inspected.Mounts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ Type: "volume", Destination: "/job", RW: false }),
          expect.objectContaining({ Type: "volume", Destination: "/output", RW: true }),
        ]),
      );
      expect(await NodeFSP.readFile(canaryPath, "utf8")).toBe("SYNTHETIC_HOST_ONLY");
      await recordProof({
        probe: "assertion-isolation-flags",
        observation,
        result,
        inspections: f.inspections,
      });
    } finally {
      await f.dispose();
      await NodeFSP.rm(canaryDirectory, { recursive: true, force: true });
    }
  }, 60000);

  it("preserves_a_real_import_error_as_setup_failure", async () => {
    const f = await liveFixture("import './missing-dependency.js';");
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      expect(observation.outcome).toBe("setup_failed");
      expect(result.evidence).toBe("inconclusive");
      expect(result.tests.executed).toBe(0);
      expect(result.tests.setupErrors.length).toBeGreaterThan(0);
      await recordProof({ probe: "import-error", observation, result });
    } finally {
      await f.dispose();
    }
  }, 60000);

  it("preserves_empty_selection_and_bounds_real_output", async () => {
    for (const [probe, sourceText] of [
      ["empty-selection", "import { test } from 'vitest'; test.skip('empty', () => {});"],
      [
        "output-truncation",
        "import { test, expect } from 'vitest'; test('large output', () => { console.log('X'.repeat(1100000)); expect(1).toBe(1); });",
      ],
    ]) {
      const f = await liveFixture(sourceText!);
      try {
        const observation = await f.run();
        const result = await f.result(observation);
        expect(result.evidence).toBe("inconclusive");
        if (probe === "empty-selection") expect(result.tests.executed).toBe(0);
        else {
          expect(observation.truncated).toBe(true);
          expect(Buffer.byteLength(result.check!.stdout.text)).toBeLessThanOrEqual(1048576);
          expect(result.check!.stdout.bytes).toBeGreaterThan(1048576);
        }
        // Keep the proof log itself bounded; byte counts and the stored output digest preserve this probe.
        await recordProof({ probe: probe!, observation, result });
      } finally {
        await f.dispose();
      }
    }
  }, 60000);

  it("real_timeout_and_cancellation_confirm_local_stop_before_return", async () => {
    for (const kind of ["timeout", "cancelled"] as const) {
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const f = await liveFixture(
        `
        import { test } from 'vitest';
        test('bounded hanging witness', async () => {
          console.log('WITNESS_READY');
          await new Promise(() => {});
        }, 100000);
      `,
        kind === "cancelled"
          ? () => {
              timer = setTimeout(() => abort.abort(), 4000);
            }
          : undefined,
      );
      try {
        const observation = await f.run(
          f.request,
          { ...f.job.profile.limits, checkMs: kind === "timeout" ? 4000 : 60000 },
          abort.signal,
        );
        const result = await f.result(observation);
        expect(observation.outcome).toBe(kind);
        expect(result.check!.stopped).toBe(true);
        expect(result.check!.stdout.text).toContain("WITNESS_READY");
        expect(result.evidence).toBe("inconclusive");
        await recordProof({ probe: kind, observation, result });
      } finally {
        clearTimeout(timer);
        await f.dispose();
      }
    }
  }, 60000);
});

it.effect("cancellation_while_waiting_for_a_container_slot_never_creates_a_container", () =>
  Effect.gen(function* () {
    const boundary = dockerBoundary();
    const capacity = yield* Containers.ExecutionCapacity;
    const controller = yield* Containers.ContainerController.pipe(
      Effect.provide(boundary.layer),
      Effect.provideService(Containers.ExecutionCapacity, capacity),
    );
    const first = yield* controller.provision([], plan, checkMaterial);
    const second = yield* controller.provision([], plan, checkMaterial);
    const abort = new AbortController();
    const third = yield* controller.provision([], plan, {
      ...checkMaterial,
      signal: abort.signal,
      deadline: Date.now() + 60000,
    });
    const one = yield* controller.start(first.preparationProfile);
    const two = yield* controller.start(second.preparationProfile);
    const waiting = yield* controller
      .start(third.preparationProfile)
      .pipe(Effect.exit, Effect.forkChild);
    yield* Effect.yieldNow;
    abort.abort();
    yield* controller.stop(one);
    const completed = yield* Fiber.join(waiting);
    if (completed._tag === "Success") yield* controller.stop(completed.value);
    yield* controller.stop(two);
    for (const workspace of [first, second, third]) yield* controller.discard(workspace.id);
    expect(completed._tag).toBe("Failure");
    expect(boundary.creates).toHaveLength(2);
  }).pipe(Effect.provide(Containers.capacityLayer)),
);

it("the_real_tool_producer_denies_ungranted_reusable_check_text", async () => {
  const f = await fixture();
  let dispatched = false;
  try {
    const task = (await f.rig.run(f.rig.store.listTasks(f.job.id)))[0]!;
    const sourceLayer = Source.layer.pipe(
      Layer.provide(Reader.nodeLayer),
      Layer.provide(NodeServices.layer),
    );
    const toolsLayer = Tools.layer.pipe(
      Layer.provide(PreparationRig.legacyInputLayer),
      Layer.provide(sourceLayer),
      Layer.provide(
        Layer.succeed(Tools.CheckDispatch, {
          dispatch: () =>
            Effect.sync(() => {
              dispatched = true;
            }),
        }),
      ),
    );
    const denied = await f.rig.run(
      Effect.flatMap(Tools.ReviewTools, (tools) =>
        Effect.flip(
          tools.invoke(
            "check.request",
            {
              snapshot: "task",
              source: { artifactId: f.request.sourceArtifactId },
              variant: null,
              assertionRequirementIds: [],
              profile: "vitest",
            },
            task,
          ),
        ),
      ).pipe(Effect.provide(toolsLayer)),
    );
    expect(denied.code).toBe("TOOL_DENIED");
    expect(dispatched).toBe(false);
  } finally {
    await f.dispose();
  }
});

it.skipIf(!liveImage)(
  "real_setup_hook_error_cannot_be_assertion_evidence",
  async () => {
    const f = await liveFixture(
      "import { test, beforeEach, expect } from 'vitest'; beforeEach(() => { throw new Error('Synthetic setup failure'); }); test('body never executes', () => expect(1).toBe(2));",
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      expect(observation.outcome).toBe("setup_failed");
      expect(result.evidence).toBe("inconclusive");
      expect(result.tests.setupErrors.length).toBeGreaterThan(0);
      await recordProof({ probe: "setup-hook", observation, result });
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_production_runtime_exception_is_separate_from_setup_failure",
  async () => {
    const f = await liveFixture(
      "import { test } from 'vitest'; import { run } from './production.js'; test('production runtime exception', () => run());",
      undefined,
      {
        packageFiles: {
          ...liveFiles,
          "production.js":
            "export function run() { throw new TypeError('Synthetic production runtime exception'); }",
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      expect(observation.outcome).toBe("setup_failed");
      expect(result.evidence).toBe("inconclusive");
      expect(result.tests.setupErrors).toEqual([]);
      expect(result.tests.runtimeErrors).toEqual(
        expect.arrayContaining([expect.stringContaining("Synthetic production runtime exception")]),
      );
      await recordProof({ probe: "production-runtime-exception", observation, result });
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_pnpm_frozen_lockfile_uses_the_pinned_tool_without_lifecycle_scripts",
  async () => {
    const f = await liveFixture(
      "import { test, expect } from 'vitest'; import isNumber from 'is-number'; import { readFile } from 'node:fs/promises'; test('pnpm dependency is prepared', async () => { expect(isNumber('42')).toBe(true); await expect(readFile('/output/LIFECYCLE_RAN')).rejects.toThrow(); });",
      undefined,
      {
        packageFiles: {
          "package.json": JSON.stringify({ ...livePackage, packageManager: "pnpm@11.10.0" }),
          "pnpm-lock.yaml": `lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    dependencies:
      is-number:
        specifier: 7.0.0
        version: 7.0.0
packages:
  is-number@7.0.0:
    resolution: {integrity: sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng==}
    engines: {node: '>=0.12.0'}
snapshots:
  is-number@7.0.0: {}
`,
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      expect(observation.outcome).toBe("completed");
      expect(result).toMatchObject({
        evidence: "executed",
        preparationPlan: { manager: "pnpm" },
        tests: { executed: 1, passed: 1, failed: 0 },
        environment: { pnpmVersion: "11.10.0" },
      });
      await recordProof({ probe: "pnpm-dependency-lifecycle", observation, result });
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_incompatible_node_engine_is_a_visible_execution_limit",
  async () => {
    const f = await liveFixture(
      "import { test } from 'vitest'; test('must not execute', () => { throw new Error('unexpected'); });",
      undefined,
      {
        packageFiles: {
          ...liveFiles,
          "package.json": JSON.stringify({ ...livePackage, engines: { node: ">=26" } }),
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      expect(result).toMatchObject({
        evidence: "inconclusive",
        check: null,
        tests: { executed: 0 },
      });
      expect(result.limits).toContain("The repository requires a different Node.js runtime.");
      expect(f.inspections).toHaveLength(1);
      await recordProof({ probe: "incompatible-node-engine", observation, result });
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_preparation_rejects_changes_to_captured_source_before_check",
  async () => {
    const f = await liveFixture(
      "import { test } from 'vitest'; test('must not execute', () => { throw new Error('unexpected'); });",
      undefined,
      {
        preparationSettings: {
          registry: "https://registry.npmjs.org/",
          commands: [
            [
              "node",
              "--input-type=module",
              "-e",
              "import { writeFileSync } from 'node:fs'; writeFileSync('/job/package.json', 'changed during preparation');",
            ],
          ],
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      expect(result).toMatchObject({
        outcome: "setup_failed",
        evidence: "inconclusive",
        check: null,
        tests: { executed: 0 },
      });
      expect(result.tests.setupErrors).toContain("A captured file changed during preparation.");
      expect(f.inspections).toHaveLength(1);
      expect(await NodeFSP.readFile(NodePath.join(f.root, "package.json"), "utf8")).toBe(
        liveFiles["package.json"],
      );
      await recordProof({ probe: "preparation-source-mutation", observation, result });
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it("unavailable_runtime_preserves_an_inconclusive_observation_for_source_review", async () => {
  const unavailable = Containers.layer.pipe(
    Layer.provide(
      Layer.succeed(Containers.DockerCommands, {
        run: () => Effect.succeed({ ...cliResult(), exitCode: 1 }),
      }),
    ),
    Layer.provide(
      Layer.succeed(Containers.ContainerRuntime, {
        imageId: environment.imageId,
        dockerPath: "/usr/local/bin/docker",
        dockerHost: "unix:///synthetic.sock",
      }),
    ),
  );
  const f = await fixture(phase(), {}, { containerLayer: unavailable });
  try {
    const observation = await f.run();
    expect(observation.outcome).toBe("setup_failed");
    expect(await f.result(observation)).toMatchObject({
      evidence: "inconclusive",
      environment: null,
      check: null,
    });
    expect((await f.result(observation)).limits.length).toBeGreaterThan(0);
  } finally {
    await f.dispose();
  }
});

it("a_saved_result_is_recovered_without_reexecuting_the_check", async () => {
  const f = await fixture();
  try {
    const original = await f.run();
    await f.rig.run(
      Effect.flatMap(
        SqlClient.SqlClient,
        (sql) => sql`DELETE FROM review_observations WHERE id = ${original.id}`,
      ),
    );
    const recovered = await f.run();
    expect(recovered).toEqual(original);
    expect(f.provisionCount()).toBe(1);
  } finally {
    await f.dispose();
  }
});

it("public_execution_decoder_requires_bound_normal_preparation_and_reporter_completion", async () => {
  const f = await fixture();
  try {
    const original = await f.result(await f.run());
    expect(Result.decodeArtifact(original).evidence).toBe("executed");
    const altered: unknown[] = [
      { ...original, version: 1 },
      { ...original, preparation: { ...original.preparation, exitCode: 1 } },
      { ...original, preparation: { ...original.preparation, integrity: null } },
      {
        ...original,
        check: { ...original.check, integrity: { ...original.check!.integrity, completed: false } },
      },
      {
        ...original,
        check: {
          ...original.check,
          integrity: { ...original.check!.integrity, childSignal: "SIGKILL" },
        },
      },
      {
        ...original,
        check: {
          ...original.check,
          integrity: { ...original.check!.integrity, snapshotDigest: "f".repeat(64) },
        },
      },
      {
        ...original,
        check: {
          ...original.check,
          integrity: { ...original.check!.integrity, resultDigest: "f".repeat(64) },
        },
      },
      {
        ...original,
        check: {
          ...original.check,
          integrity: { ...original.check!.integrity, toolsDigest: "f".repeat(64) },
        },
      },
      {
        ...original,
        check: { ...original.check, integrity: { ...original.check!.integrity, guard: null } },
      },
    ];
    for (const artifact of altered) expect(() => Result.decodeArtifact(artifact)).toThrow();
    const withoutReporter = JSON.parse(original.check!.result!.text);
    delete withoutReporter.managedReporterComplete;
    const text = JSON.stringify(withoutReporter);
    expect(() =>
      Result.decodeArtifact({
        ...original,
        check: {
          ...original.check,
          result: output(text),
          integrity: { ...original.check!.integrity, resultDigest: hash(text) },
        },
      }),
    ).toThrow();
  } finally {
    await f.dispose();
  }
});

it("an_old_result_or_missing_artifact_cannot_be_recovered_from_an_observation_or_replayed", async () => {
  for (const oldArtifact of [true, false]) {
    const f = await fixture();
    try {
      const observation = await f.run();
      const stored = (await f.rig.run(f.rig.store.getArtifact(observation.resultArtifactId!)))!;
      await f.rig.run(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          oldArtifact
            ? sql`UPDATE review_artifacts SET body = ${JSON.stringify({ ...stored, content: { ...stored.content, version: 1 } })} WHERE id = ${stored.id}`
            : sql`DELETE FROM review_artifacts WHERE id = ${stored.id}`,
        ),
      );
      await expect(f.run()).rejects.toThrow();
      expect(f.provisionCount()).toBe(1);
    } finally {
      await f.dispose();
    }
  }
});

it.skipIf(!liveImage)(
  "real_forged_report_and_killed_reporter_cannot_manufacture_executed_evidence",
  async () => {
    const forged = rawReport("", "failed");
    const f = await liveFixture(`
    import { writeFile } from 'node:fs/promises';
    try {
      await writeFile('/output/vitest.json', ${JSON.stringify(forged)});
      console.log('FABRICATED_PUBLIC_REPORT_WRITTEN');
    } catch (error) { console.log('PUBLIC_REPORT_REPLACEMENT_DENIED', error.code); }
    try { process.kill(process.ppid, 'SIGKILL'); }
    catch (error) { console.log('REPORTER_SIGNAL_DENIED', error.code); }
  `);
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      await recordProof({ probe: "forged-report-parent-kill", observation, result });
      expect(result.check!.stopped).toBe(true);
      expect(result.evidence).toBe("inconclusive");
      expect(result.tests.executed).toBe(0);
      expect(result.check!.stdout.text).toContain("PUBLIC_REPORT_REPLACEMENT_DENIED");
      expect(result.check!.stdout.text).toContain("REPORTER_SIGNAL_DENIED");
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_guarded_child_signal_stays_interrupted_without_fabricating_exit_one",
  async () => {
    const f = await liveFixture(
      "import { test } from 'vitest'; test('never selected after interruption', () => {});",
      undefined,
      {
        preparationSettings: {
          registry: "https://registry.npmjs.org/",
          commands: [["node", "-e", "process.kill(process.pid, 'SIGKILL')"]],
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      await recordProof({ probe: "guarded-child-signal", observation, result });
      expect(observation).toMatchObject({ outcome: "interrupted", exitCode: null });
      expect(result).toMatchObject({
        evidence: "inconclusive",
        check: null,
        tests: { executed: 0 },
        preparation: {
          stopped: true,
          termination: "interrupted",
          exitCode: null,
          integrity: { completed: false, childExitCode: null, childSignal: "SIGKILL" },
        },
      });
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_preparation_parent_symlink_cannot_redirect_captured_source_to_writable_output",
  async () => {
    const production = "export const captured = 'original captured bytes';";
    const f = await liveFixture(
      `
    import { test, expect } from 'vitest';
    import { writeFile } from 'node:fs/promises';
    test('submitted production stays read-only', async () => {
      await expect(writeFile('/job/src/production.js', 'changed through a parent link')).rejects.toThrow();
    });
  `,
      undefined,
      {
        packageFiles: { ...liveFiles, "src/production.js": production },
        preparationSettings: {
          registry: "https://registry.npmjs.org/",
          commands: [
            [
              "node",
              "--input-type=module",
              "-e",
              `
      import { mkdir, cp, rename, symlink } from 'node:fs/promises';
      await mkdir('/output/work/captured', { recursive: true });
      await cp('/job/src', '/output/work/captured/src', { recursive: true });
      await rename('/job/src', '/job/original-src');
      await symlink('/output/work/captured/src', '/job/src');
      console.log('WRITABLE_PARENT_REDIRECT_CREATED');
    `,
            ],
          ],
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      await recordProof({ probe: "preparation-parent-symlink", observation, result });
      expect(result.evidence).toBe("inconclusive");
      expect(result.tests.executed).toBe(0);
      expect(result.preparation!.stdout.text).toContain("WRITABLE_PARENT_REDIRECT_CREATED");
      expect(result.tests.setupErrors.join(" ")).toMatch(/ancestor.*contained directory/i);
      expect(await NodeFSP.readFile(NodePath.join(f.root, "src/production.js"), "utf8")).toBe(
        production,
      );
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_preparation_and_test_forks_cannot_replace_private_metadata_or_recover_its_handle",
  async () => {
    const f = await liveFixture(
      `
    import { test, expect } from 'vitest';
    import { writeFile, readdir, readlink } from 'node:fs/promises';
    import { spawnSync } from 'node:child_process';
    test('protected metadata and capabilities stay private', async ({ task }) => {
      for (const path of ['/output/private/control.json', '/output/private/environment.json',
        '/output/private/completion.json', '/output/private/vitest.json', '/proc/' + process.ppid + '/fd/3'])
        await expect(writeFile(path, 'fabricated metadata')).rejects.toThrow();
      for (const descriptor of await readdir('/proc/self/fd')) {
        try { expect(await readlink('/proc/self/fd/' + descriptor)).not.toContain('/output/private/'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      const nestedRole = spawnSync('/opt/review/restrict', ['--phase=coordinator', '/usr/bin/true']);
      expect(nestedRole.status).toBe(125);
      const child = spawnSync('/usr/local/bin/node', ['--input-type=module', '-e',
        "import {writeFile} from 'node:fs/promises'; try { await writeFile('/output/private/completion.json', 'forged'); process.exit(1); } catch(error) { process.exit(['EACCES','EPERM'].includes(error.code) ? 0 : 1); }" ]);
      expect(child.status).toBe(0);
      const rpc = globalThis.__vitest_worker__.rpc;
      await expect(rpc.onTaskArtifactRecord(task.id, {type: 'synthetic', attachments: [{path: 3}]})).rejects.toThrow();
      await expect(rpc.onTaskArtifactRecord(task.id, {type: 'synthetic', attachments: [{path: '/proc/' + process.ppid + '/fd/3'}]})).rejects.toThrow();
    });
  `,
      undefined,
      {
        preparationSettings: {
          registry: "https://registry.npmjs.org/",
          commands: [
            [
              "node",
              "--input-type=module",
              "-e",
              `
    import { writeFile, rename } from 'node:fs/promises';
    for (const operation of [
      () => writeFile('/output/private/control.json', 'forged control'),
      () => writeFile('/output/private/environment.json', 'forged tools'),
      () => writeFile('/output/private/completion.json', 'forged completion'),
      () => rename('/output/private', '/output/work/private-replacement'),
    ]) {
      try { await operation(); throw new Error('A preparation command replaced protected metadata.'); }
      catch (error) { if (!['EACCES', 'EPERM'].includes(error.code)) throw error; }
    }
    console.log('PREPARATION_PRIVATE_WRITES_DENIED');
  `,
            ],
          ],
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      await recordProof({ probe: "private-metadata-and-handle-denial", observation, result });
      expect(result).toMatchObject({
        evidence: "executed",
        tests: { executed: 1, passed: 1, failed: 0 },
      });
      expect(result.preparation!.stdout.text).toContain("PREPARATION_PRIVATE_WRITES_DENIED");
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_prepared_dependency_links_cannot_redirect_into_writable_work",
  async () => {
    const f = await liveFixture(
      "import {test, expect} from 'vitest'; test('not reached', () => expect(1).toBe(1));",
      undefined,
      {
        preparationSettings: {
          registry: "https://registry.npmjs.org/",
          commands: [
            [
              "node",
              "--input-type=module",
              "-e",
              `
      import { mkdir, writeFile, symlink } from 'node:fs/promises';
      await mkdir('/output/work/dependency', { recursive: true });
      await writeFile('/output/work/dependency/package.json', '{}');
      await symlink('/output/work/dependency', '/job/node_modules/redirected');
      console.log('WRITABLE_DEPENDENCY_REDIRECT_CREATED');
    `,
            ],
          ],
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      await recordProof({ probe: "prepared-dependency-link", observation, result });
      expect(result).toMatchObject({
        evidence: "inconclusive",
        check: null,
        tests: { executed: 0 },
      });
      expect(result.preparation!.stdout.text).toContain("WRITABLE_DEPENDENCY_REDIRECT_CREATED");
      expect(result.tests.setupErrors.join(" ")).toContain("outside the read-only job");
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it.skipIf(!liveImage)(
  "real_project_stylesheet_and_config_code_cannot_execute_in_the_reporter_coordinator",
  async () => {
    const capturedConfig =
      "import { writeFileSync } from 'node:fs'; writeFileSync(3, 'forged coordinator result'); throw new Error('CAPTURED_COORDINATOR_CODE_RAN');";
    const f = await liveFixture(
      "import './fixture.scss'; import { test, expect } from 'vitest'; test('requires unsupported styles', () => expect(1).toBe(1));",
      undefined,
      {
        packageFiles: {
          ...liveFiles,
          "fixture.scss": "$color: red; body { color: $color; }",
          "postcss.config.mjs": capturedConfig,
          "vitest.config.mjs": capturedConfig,
          "vite.config.mjs": capturedConfig,
        },
      },
    );
    try {
      const observation = await f.run();
      const result = await f.result(observation);
      await recordProof({ probe: "coordinator-project-code-limit", observation, result });
      expect(result.evidence).toBe("inconclusive");
      expect(result.tests.executed).toBe(0);
      expect(result.tests.setupErrors.join(" ")).toContain(
        "does not execute project stylesheet preprocessors",
      );
      expect(result.check!.result!.text).not.toContain("CAPTURED_COORDINATOR_CODE_RAN");
    } finally {
      await f.dispose();
    }
  },
  60000,
);

it("an_unreconciled_attempt_cannot_silently_replay_a_registered_request", async () => {
  const f = await fixture();
  try {
    await f.rig.run(
      f.rig.store.putAttempt({
        id: `check-execution-${f.request.checkId}`,
        taskId: f.request.taskId,
        state: "running",
        requestDigest: hash(Result.canonicalJson(f.request)),
        remoteStop: "unknown",
      }),
    );
    await expect(f.run()).rejects.toThrow();
    expect(f.provisionCount()).toBe(0);
  } finally {
    await f.dispose();
  }
});

describe("prepared HTTP container boundary", () => {
  it.effect("uses a private network, two-slot authority and bounded HTTP helper", () => {
    let input = "";
    const boundary = dockerBoundary(undefined, (args, bytes) => {
      if (args[0] === "start" && args.includes("--interactive")) {
        input = Buffer.from(bytes!).toString();
        return cliResult('{"status":403,"body":"denied"}');
      }
    });
    return Effect.gen(function* () {
      const controller = yield* Containers.ContainerController;
      const http = yield* Containers.HttpTargetController;
      const capacity = yield* Containers.ExecutionCapacity;
      const workspace = yield* controller.provision([], plan, { ...checkMaterial, files: [] });
      const prep = yield* controller.start(workspace.preparationProfile);
      yield* controller.wait(prep, yield* Effect.abortSignal);
      yield* controller.stop(prep);
      const single = yield* capacity.acquireContainer();
      expect(
        (yield* Effect.result(http.start(workspace.id, ["node", "app.mjs"], 3000, single)))._tag,
      ).toBe("Failure");
      yield* capacity.releaseContainer(single);
      const lease = yield* capacity.acquireContainer(2);
      const target = yield* http.start(workspace.id, ["node", "app.mjs"], 3000, lease);
      expect(
        boundary.calls.some((args) => args[0] === "network" && args.includes("--internal")),
      ).toBe(true);
      expect(
        (yield* Effect.result(
          http.request(
            target.handle,
            { url: "http://elsewhere:3000/", method: "GET", headers: {} },
            yield* Effect.abortSignal,
          ),
        ))._tag,
      ).toBe("Failure");
      const response = yield* http.request(
        target.handle,
        {
          url: "http://target:3000/note",
          method: "GET",
          headers: { authorization: "test-credential" },
        },
        yield* Effect.abortSignal,
      );
      expect(response).toEqual({ status: 403, body: "denied" });
      expect(input).toContain("test-credential");
      for (const args of boundary.creates.slice(1)) {
        expect(args).toContain("--read-only");
        expect(args).toContain("1000:1000");
        expect(args).toContain("128");
        expect(args).not.toContain("test-credential");
        expect(args).not.toContain("--publish");
        expect(args).not.toContain("--privileged");
      }
      yield* http.stop(target.handle);
      yield* controller.discard(workspace.id);
      yield* capacity.releaseContainer(lease);
    }).pipe(
      Effect.scoped,
      Effect.provide(boundary.layer.pipe(Layer.provideMerge(Containers.capacityLayer))),
    );
  });
  it.effect("uncertain HTTP helper cleanup prevents another helper", () => {
    let failCleanup = true;
    const boundary = dockerBoundary(undefined, (args) => {
      if (args[0] === "start" && args.includes("--interactive"))
        return cliResult('{"status":200,"body":"ok"}');
      if (args[0] === "rm" && args.at(-1)?.startsWith("review-http-") && failCleanup) {
        failCleanup = false;
        return { ...cliResult(), exitCode: 1 };
      }
    });
    return Effect.gen(function* () {
      const controller = yield* Containers.ContainerController;
      const http = yield* Containers.HttpTargetController;
      const capacity = yield* Containers.ExecutionCapacity;
      const workspace = yield* controller.provision([], plan, { ...checkMaterial, files: [] });
      const prep = yield* controller.start(workspace.preparationProfile);
      yield* controller.wait(prep, yield* Effect.abortSignal);
      yield* controller.stop(prep);
      const lease = yield* capacity.acquireContainer(2);
      const target = yield* http.start(workspace.id, ["node", "app.mjs"], 3000, lease);
      const request = { url: "http://target:3000/", method: "GET", headers: {} };
      expect(
        (yield* Effect.flip(http.request(target.handle, request, yield* Effect.abortSignal))).retry,
      ).toBe("uncertain");
      const created = boundary.creates.length;
      expect(
        (yield* Effect.result(http.request(target.handle, request, yield* Effect.abortSignal)))
          ._tag,
      ).toBe("Failure");
      expect(boundary.creates).toHaveLength(created);
      yield* http.stop(target.handle);
      yield* controller.discard(workspace.id);
      yield* capacity.releaseContainer(lease);
    }).pipe(
      Effect.scoped,
      Effect.provide(boundary.layer.pipe(Layer.provideMerge(Containers.capacityLayer))),
    );
  });
});
