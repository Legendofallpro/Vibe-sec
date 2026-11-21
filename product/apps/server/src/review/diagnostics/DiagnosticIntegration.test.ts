import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Fiber, Schema, Stream } from "effect";
import * as FileSystem from "effect/FileSystem";
import * as Guard from "../input/CredentialGuard.ts";
import * as ModelInput from "../input/ModelInput.ts";
import * as Preparation from "../input/SecretPreparation.ts";
import * as Source from "../SourceAccess.ts";
import * as PreparationRig from "../testkit/PreparationRig.ts";
import { bindTaskFocus } from "../TaskFocus.ts";
import * as Containers from "../worker/ContainerController.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Store from "../ReviewStore.ts";
import * as Advisory from "./AdvisoryStore.ts";
import { readDiagnosticLock } from "./DiagnosticLock.ts";
import {
  coverageWasLimited,
  diagnoseReview,
  dockerContainers,
  advisoryCacheRoot,
} from "./DiagnosticRuntime.ts";
import * as Diagnostics from "./DiagnosticService.ts";

const lockPath = NodeURL.fileURLToPath(
  new URL("../worker/images/diagnostics.lock.json", import.meta.url),
);
const canary = "vibe-sec-canary-9f3a";
const secretText = `secret=${canary}`;
const emptyAdvisories = Advisory.AdvisoryCache.of({
  read: () => Effect.succeed({ digest: null, refreshedAt: null }),
  commit: () => Effect.die("scans do not refresh advisories"),
});

const semgrepReport = (results: ReadonlyArray<unknown>) =>
  JSON.stringify({
    version: "1.181.0",
    results,
    errors: [],
    paths: { scanned: [] },
  });
const finding = (path: string, message: string, lines = "eval(input)") => ({
  check_id: "vibe-sec.node-eval",
  path,
  start: { line: 1, col: 1 },
  end: { line: 1, col: 8 },
  extra: { message, severity: "ERROR", lines },
});

const blank = { data: new Uint8Array(), bytes: 0, truncated: false };
const decodeArtifact = Schema.decodeUnknownEffect(C.ArtifactId);
const decodeTask = Schema.decodeUnknownEffect(C.RoleTask);
const decodeSemgrepImage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ "semgrep-ce": Schema.Struct({ image: Schema.String }) })),
);
/** Stays open. A test that cancels a scan builds its own controller. */
const openSignal = new AbortController().signal;
/**
 * Inside the fixture's 90s job. Far-future deadlines are rejected because they
 * extend the accepted cutoff.
 */
const windowFor = (task: C.RoleTask): Preparation.PreparationWindow => ({
  taskId: task.id,
  taskDeadline: 20_000,
  jobDeadline: 40_000,
  preparationDeadline: 10_000,
});
const gitleaksReport = (match: string, secret: string) =>
  JSON.stringify([{ RuleID: "fixture-rule", Match: match, Secret: secret }]);
const textOf = (value: unknown): string => {
  const parts: string[] = [];
  const visit = (item: unknown): void => {
    if (typeof item === "string") parts.push(item);
    else if (Array.isArray(item)) for (const entry of item) visit(entry);
    else if (item !== null && typeof item === "object") {
      for (const entry of Object.values(item)) visit(entry);
    }
  };
  visit(value);
  return parts.join("\n");
};

/** Run both scanners through the real store and the open preparation session. */
const scan = (
  fields: {
    readonly job: C.ReviewJob;
    readonly session: Preparation.SecretPreparation["Service"];
    readonly store: Store.ReviewStore["Service"];
  },
  containers: Diagnostics.DiagnosticContainers["Service"],
  extra: {
    readonly signal?: AbortSignal;
    readonly advisories?: Advisory.AdvisoryCache["Service"];
    readonly pins?: null;
    readonly job?: C.ReviewJob;
    readonly limits?: C.ReviewLimits;
  } = {},
) =>
  diagnoseReview({
    job: extra.job ?? fields.job,
    session: fields.session,
    signal: extra.signal ?? openSignal,
    store: fields.store,
    containers,
    advisories: extra.advisories ?? emptyAdvisories,
    ...(extra.pins === null ? { pins: null } : {}),
    ...(extra.limits ? { limits: extra.limits } : {}),
  });

const container = (
  onRun: (request: Diagnostics.ContainerRequest) => Diagnostics.ContainerResult,
) => {
  const calls: Diagnostics.ContainerRequest[] = [];
  const service = Diagnostics.DiagnosticContainers.of({
    run: (request) =>
      Effect.sync(() => {
        calls.push(request);
        return onRun(request);
      }),
  });
  return { calls, service };
};

const echoed = (
  request: Diagnostics.ContainerRequest,
  stdout: string,
  exitCode = 0,
): Diagnostics.ContainerResult => ({
  tool: request.tool,
  exitCode,
  termination: "exited",
  stdout,
  stderr: "",
  truncated: false,
  toolVersion: request.toolVersion,
  imageDigest: request.imageDigest,
});

const visibleSpellings = (secret: string, text: string) =>
  Guard.credentialSpellings(secret).filter(
    (spelling) => spelling.length > 0 && text.includes(spelling),
  );

it.effect("a secret learned during the scan is masked before retention and investigation", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let scans = 0;
    const report = gitleaksReport(secretText, canary);
    const rig = PreparationRig.directFixture({
      sourceText: secretText,
      scannerIO: {
        acquire: (invocation) =>
          Effect.gen(function* () {
            const hit = Buffer.from(invocation.input).toString("utf8").includes(canary);
            scans += 1;
            if (scans === 1) {
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
            }
            return {
              writeInput: () => Effect.void,
              closeInput: () => Effect.void,
              stdout: Stream.make(Buffer.from(hit ? report : "[]")),
              stderr: Stream.empty,
              terminate: () => Effect.void,
              kill: () => Effect.void,
              closed: Effect.succeed({ exitCode: hit ? 10 : 0 }),
            };
          }),
      },
    });
    yield* rig.use(({ job, session, store, task }) =>
      Effect.gen(function* () {
        const before = yield* session.sealOutput(
          {
            stdout: canary,
            stderr: "",
            messages: [],
            errors: [],
            paths: [],
            ruleIds: [],
          },
          (sealed) => Effect.succeed(sealed),
        );
        // The scanner has not returned yet, so this value is still unknown.
        expect(before.stdout).toContain(canary);
        const material = yield* Preparation.materialFromString(
          job.id,
          { kind: "requirement", requirementIndex: 0, field: "text" },
          secretText,
        );
        const learning = yield* Effect.forkChild(
          session.prepare(material, windowFor(task), openSignal, {
            retainUntil: () => Effect.void,
          }),
        );
        const semgrep = container((request) =>
          echoed(request, semgrepReport([finding("app.ts", `quoted ${canary}`, secretText)])),
        );
        const held = yield* Effect.forkChild(
          scan(rigFields(job, session, store), {
            ...semgrep.service,
            run: (request) =>
              Effect.gen(function* () {
                yield* Deferred.await(entered);
                yield* Deferred.succeed(release, undefined);
                yield* Fiber.join(learning);
                return yield* semgrep.service.run(request);
              }),
          }),
        );
        const diagnosed = yield* Fiber.join(held);
        const code = diagnosed.observations.find((item) => item.request.tool === "semgrep-ce");
        expect(code?.outcome).toBe("completed");
        expect(code?.alerts).toHaveLength(1);
        const leadsId = yield* decodeArtifact(
          Store.diagnosticArtifactId("leads", job.id, code!.id),
        );
        const retained = textOf({
          observation: code,
          raw: yield* store.getArtifact(code!.artifactIds[0]!),
          leads: yield* store.getArtifact(leadsId),
        });
        expect(visibleSpellings(canary, retained)).toEqual([]);
        const investigation = yield* decodeTask({
          id: "diagnostic-investigation",
          reviewId: job.id,
          role: "investigation",
          snapshotId: job.snapshotId,
          route: task.route,
          remaining: task.remaining,
          contextArtifactIds: [leadsId],
        });
        yield* store.putTask(investigation);
        yield* bindTaskFocus(store, investigation, []);
        yield* store.appendNext(job.id, {
          type: "task.dispatch",
          handler: "dispatch",
          intentId: `task:${investigation.id}`,
          at: "2100-01-01T00:00:00.000Z",
          payload: {
            taskId: investigation.id,
            role: investigation.role,
            attemptId: `model-attempt-${investigation.id}`,
            deadline: 60_000,
          },
        });
        yield* store.putAttempt({
          id: `model-attempt-${investigation.id}`,
          taskId: investigation.id,
          state: "planned",
          requestDigest: Result.digest(Result.canonicalJson(investigation)),
          remoteStop: "confirmed",
        });
        const input = yield* ModelInput.ModelInput.pipe(
          Effect.provide(
            ModelInput.layer(investigation, {
              taskId: investigation.id,
              window: windowFor(investigation),
              signal: openSignal,
              inputOwned: { retainUntil: () => Effect.void },
            }),
          ),
          Effect.provideService(Preparation.SecretPreparation, session),
          Effect.provideService(Source.SourceAccess, {
            read: () => Effect.die("The lead projection does not read source text."),
            search: () => Effect.die("The lead projection does not search source text."),
          }),
        );
        const projected = textOf(yield* input.context(investigation));
        expect(projected).toContain("scanner-lead");
        expect(projected).toContain("vibe-sec.node-eval");
        expect(visibleSpellings(canary, projected)).toEqual([]);
        expect(yield* store.listCandidates(job.id)).toEqual([]);
      }),
    );
  }),
);

const rigFields = (
  job: C.ReviewJob,
  session: Preparation.SecretPreparation["Service"],
  store: Store.ReviewStore["Service"],
) => ({ job, session, store });

it.effect("unsafe identifiers are withheld and a missing pin or database is not a clean scan", () =>
  Effect.gen(function* () {
    const rig = PreparationRig.directFixture({
      sourceText: secretText,
      extraPath: "package-lock.json",
      scannerIO: {
        acquire: () =>
          Effect.succeed({
            writeInput: () => Effect.void,
            closeInput: () => Effect.void,
            stdout: Stream.make(Buffer.from(gitleaksReport(secretText, canary))),
            stderr: Stream.empty,
            terminate: () => Effect.void,
            kill: () => Effect.void,
            closed: Effect.succeed({ exitCode: 10 }),
          }),
      },
    });
    yield* rig.use(({ job, session, store, task }) =>
      Effect.gen(function* () {
        const material = yield* Preparation.materialFromString(
          job.id,
          { kind: "requirement", requirementIndex: 0, field: "text" },
          secretText,
        );
        expect(
          (yield* session.prepare(material, windowFor(task), openSignal, {
            retainUntil: () => Effect.void,
          })).state,
        ).toBe("prepared");
        const unsafe = container((request) =>
          echoed(request, semgrepReport([finding(canary, "matched")])),
        );
        const withheld = yield* scan(rigFields(job, session, store), unsafe.service);
        const semgrep = withheld.observations.find((item) => item.request.tool === "semgrep-ce");
        expect(semgrep?.outcome).toBe("partial");
        expect(semgrep?.alerts).toEqual([]);
        expect(semgrep?.errors.join(" ")).toMatch(/withheld/i);
        expect(coverageWasLimited(semgrep!)).toBe(true);
        const coverage = yield* store.getArtifact(
          yield* decodeArtifact(Store.diagnosticArtifactId("coverage", job.id, semgrep!.id)),
        );
        expect(textOf(coverage)).not.toContain(canary);
        expect(textOf(yield* store.getArtifact(semgrep!.artifactIds[0]!))).not.toContain(canary);

        const missingPin = container((request) => echoed(request, semgrepReport([])));
        const unpinned = yield* scan(rigFields(job, session, store), missingPin.service, {
          pins: null,
        });
        expect(unpinned.observations.map((item) => item.outcome)).toEqual(["failed", "failed"]);
        expect(unpinned.partial).toBe(false);
        expect(missingPin.calls).toEqual([]);
        expect(
          unpinned.observations.every((item) => /pin is missing/i.test(item.errors.join(" "))),
        ).toBe(true);

        const missingDb = container((request) => echoed(request, semgrepReport([])));
        const database = yield* scan(rigFields(job, session, store), missingDb.service);
        const packages = database.observations.find((item) => item.request.tool === "osv-scanner");
        expect(packages?.outcome).toBe("failed");
        expect(packages?.alerts).toEqual([]);
        expect(packages?.errors.join(" ")).toMatch(/advisory database is missing/i);
        // The withheld Semgrep result is already retained for this review.
        expect(database.partial).toBe(true);
        expect(missingDb.calls).toEqual([]);
      }),
    );
  }),
);

it.effect("a missing lockfile keeps the review partial and does not call osv", () =>
  Effect.gen(function* () {
    const rig = PreparationRig.directFixture();
    yield* rig.use(({ job, session, store }) =>
      Effect.gen(function* () {
        const ran = container((request) => echoed(request, semgrepReport([])));
        const diagnosed = yield* scan(rigFields(job, session, store), ran.service);
        const packages = diagnosed.observations.find((item) => item.request.tool === "osv-scanner");
        expect(packages?.outcome).toBe("partial");
        expect(packages?.errors.join(" ")).toMatch(/lockfile/i);
        expect(diagnosed.partial).toBe(true);
        expect(ran.calls.map((call) => call.tool)).toEqual(["semgrep-ce"]);
      }),
    );
  }),
);

it.effect("malformed output, cancellation and the check deadline stay explicit", () =>
  Effect.gen(function* () {
    const rig = PreparationRig.directFixture();
    yield* rig.use(({ job, session, store }) =>
      Effect.gen(function* () {
        const malformed = container((request) => echoed(request, "{"));
        const broken = yield* scan(rigFields(job, session, store), malformed.service);
        const semgrep = broken.observations.find((item) => item.request.tool === "semgrep-ce");
        expect(semgrep?.outcome).toBe("failed");
        expect(semgrep?.alerts).toEqual([]);
        expect(semgrep?.errors.join(" ")).toMatch(/JSON report/i);
        expect(broken.partial).toBe(true);
        expect(
          (yield* store.events(job.id)).some((event) => event.type === "diagnostic.leads"),
        ).toBe(false);

        const cancelled = container((request) => echoed(request, semgrepReport([])));
        // Aborted before the scan. The asserting fiber stays alive, so this is not its signal.
        const controller = new AbortController();
        controller.abort();
        const stopped = yield* scan(rigFields(job, session, store), cancelled.service, {
          signal: controller.signal,
        });
        expect(stopped.observations.map((item) => item.outcome)).toEqual([
          "cancelled",
          "cancelled",
        ]);
        expect(cancelled.calls).toEqual([]);
      }),
    );
    const mixedRig = PreparationRig.directFixture();
    yield* mixedRig.use(({ job, session, store }) =>
      Effect.gen(function* () {
        const mixed = container((request) =>
          echoed(
            request,
            semgrepReport([finding("app.ts", "matched"), { check_id: "", path: "app.ts" }]),
          ),
        );
        const partial = yield* scan(rigFields(job, session, store), mixed.service);
        const mixedResult = partial.observations.find((item) => item.request.tool === "semgrep-ce");
        expect(mixedResult?.outcome).toBe("partial");
        expect(mixedResult?.alerts).toHaveLength(1);
        expect(partial.partial).toBe(true);
        expect(textOf(mixedResult?.alerts)).not.toContain("***");
      }),
    );
    const timedRig = PreparationRig.directFixture();
    yield* timedRig.use(({ job, session, store }) =>
      Effect.gen(function* () {
        const timed = container((request) => echoed(request, semgrepReport([])));
        const first = yield* scan(rigFields(job, session, store), timed.service, {
          limits: { ...job.profile.limits, jobMs: 2_000, taskMs: 8_000, checkMs: 9_000 },
        });
        expect(timed.calls[0]?.timeoutMs).toBe(2_000);
        expect(timed.calls[0]?.network).toBe("none");
        const again = container((request) =>
          echoed(request, semgrepReport([finding("app.ts", "later")])),
        );
        const repeated = yield* scan(rigFields(job, session, store), again.service);
        expect(again.calls).toEqual([]);
        expect(repeated.observations.find((item) => item.request.tool === "semgrep-ce")?.id).toBe(
          first.observations.find((item) => item.request.tool === "semgrep-ce")?.id,
        );
      }),
    );
  }),
);

it.effect("repeated results keep one artifact and a legacy session stores nothing", () =>
  Effect.gen(function* () {
    const rig = PreparationRig.directFixture();
    yield* rig.use(({ job, session, store }) =>
      Effect.gen(function* () {
        const report = semgrepReport([finding("app.ts", "matched eval")]);
        const firstContainers = container((request) => echoed(request, report));
        const first = yield* scan(rigFields(job, session, store), firstContainers.service);
        const againContainers = container((request) => echoed(request, report));
        const again = yield* scan(rigFields(job, session, store), againContainers.service);
        const left = first.observations.find((item) => item.request.tool === "semgrep-ce");
        const right = again.observations.find((item) => item.request.tool === "semgrep-ce");
        expect(againContainers.calls).toEqual([]);
        expect(left?.id).toBe(right?.id);
        expect(left?.artifactIds).toEqual(right?.artifactIds);
        const kept = yield* store.getArtifact(left!.artifactIds[0]!);
        const replayed = yield* store.getArtifact(right!.artifactIds[0]!);
        expect(replayed).toEqual(kept);
        const other = container((request) =>
          echoed(request, semgrepReport([finding("app.ts", "matched other")])),
        );
        const changed = yield* scan(rigFields(job, session, store), other.service);
        expect(other.calls).toEqual([]);
        expect(changed.observations.find((item) => item.request.tool === "semgrep-ce")?.id).toBe(
          left?.id,
        );
        const conflict = yield* store
          .putArtifact({ ...kept!, content: { tampered: true }, digest: "tampered" })
          .pipe(Effect.flip);
        expect(conflict.code).toBe("conflict");
        expect(yield* store.getArtifact(kept!.id)).toEqual(kept);

        const untouched = yield* store.events(job.id);
        const legacy = yield* diagnoseReview({
          job,
          session: PreparationRig.legacySession,
          signal: openSignal,
          store,
          containers: other.service,
          advisories: emptyAdvisories,
        });
        expect(legacy.observations).toEqual([]);
        expect(yield* store.events(job.id)).toEqual(untouched);
      }),
    );
  }),
);

it.effect("publication waits for the preparation permit before another secret can change it", () =>
  Effect.gen(function* () {
    const learned = yield* Deferred.make<void>();
    let waiter: Fiber.Fiber<C.PreparedMaterial, C.ReviewError> | null = null;
    const rig = PreparationRig.directFixture({
      sourceText: secretText,
      scannerIO: {
        acquire: (invocation) =>
          Effect.succeed({
            writeInput: () => Effect.void,
            closeInput: () => Effect.void,
            stdout: Stream.make(
              Buffer.from(
                Buffer.from(invocation.input).includes(canary)
                  ? gitleaksReport(secretText, canary)
                  : "[]",
              ),
            ),
            stderr: Stream.empty,
            terminate: () => Effect.void,
            kill: () => Effect.void,
            closed: Effect.succeed({
              exitCode: Buffer.from(invocation.input).includes(canary) ? 10 : 0,
            }),
          }),
      },
    });
    yield* rig.use(({ job, session, store, task }) =>
      Effect.gen(function* () {
        const material = yield* Preparation.materialFromString(
          job.id,
          { kind: "requirement", requirementIndex: 0, field: "text" },
          secretText,
        );
        const recording = {
          ...store,
          putArtifact: (artifact: Store.StoredArtifact) =>
            Effect.gen(function* () {
              if (artifact.kind === "diagnostic-raw" && waiter === null) {
                waiter = yield* Effect.forkChild(
                  session
                    .prepare(material, windowFor(task), openSignal, {
                      retainUntil: () => Effect.void,
                    })
                    .pipe(Effect.tap(() => Deferred.succeed(learned, undefined))),
                );
                yield* Effect.yieldNow;
                yield* Effect.yieldNow;
                // The seal still holds the preparation permit, so this scan cannot commit yet.
                expect(yield* Deferred.isDone(learned)).toBe(false);
                const stored = yield* store.putArtifact(artifact);
                expect(yield* Deferred.isDone(learned)).toBe(false);
                expect(textOf(artifact.content)).toContain(canary);
                return stored;
              }
              return yield* store.putArtifact(artifact);
            }),
        };
        const semgrep = container((request) =>
          echoed(request, semgrepReport([finding("app.ts", `quoted ${canary}`, secretText)])),
        );
        yield* scan(rigFields(job, session, recording), semgrep.service);
        if (waiter) yield* Fiber.join(waiter);
        const reread = yield* session.sealOutput(
          {
            stdout: secretText,
            stderr: "",
            messages: [],
            errors: [],
            paths: ["app.ts"],
            ruleIds: ["vibe-sec.node-eval"],
          },
          (sealed) => Effect.succeed(sealed),
        );
        expect(reread.stdout).not.toContain(canary);
        expect(reread.clean).toBe(true);
      }),
    );
  }),
);

it.effect("diagnostic containers borrow the shared allowance and always release it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const lockText = yield* fs.readFileString(lockPath);
    const lock = readDiagnosticLock(lockText);
    const calls: string[][] = [];
    const entered = yield* Deferred.make<void>();
    const releaseRun = yield* Deferred.make<void>();
    const docker = Containers.DockerCommands.of({
      run: (args) =>
        Effect.gen(function* () {
          calls.push([...args]);
          if (args[0] === "rm")
            return { exitCode: 0, termination: "exited" as const, stdout: blank, stderr: blank };
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(releaseRun);
          return {
            exitCode: 0,
            termination: "exited" as const,
            stdout: { data: Buffer.from("{}"), bytes: 2, truncated: false },
            stderr: blank,
          };
        }),
    });
    const capacity = yield* Containers.ExecutionCapacity.pipe(
      Effect.provide(Containers.capacityLayer),
    );
    const containers = dockerContainers(
      docker,
      capacity,
      "/tmp/synthetic-snapshot",
      "/tmp/synthetic-advisory",
    );
    const request: Diagnostics.ContainerRequest = {
      tool: "semgrep-ce",
      imageDigest: lock["semgrep-ce"].imageDigest,
      toolVersion: lock["semgrep-ce"].toolVersion,
      argv: ["semgrep", "--json", "--config", "/rules", "/snapshot"],
      network: "none",
      timeoutMs: 1_234,
      signal: openSignal,
    };
    const first = yield* capacity.acquireContainer();
    const second = yield* capacity.acquireContainer();
    const fiber = yield* Effect.forkChild(containers.run(request));
    for (let step = 0; step < 5; step++) yield* Effect.yieldNow;
    expect(calls).toEqual([]);
    yield* capacity.releaseContainer(first);
    yield* Deferred.await(entered);
    const started = calls[0] ?? [];
    expect(started).toContain("--network");
    expect(started).toContain("none");
    expect(started).toContain("--read-only");
    expect(started).toContain("--tmpfs");
    expect(started).toContain("/tmp");
    expect(started).toContain("HOME=/tmp");
    expect(started).toContain("--pull");
    expect(started).toContain("never");
    expect(started).toContain("--entrypoint");
    expect(started).toContain("semgrep");
    const image = yield* decodeSemgrepImage(lockText);
    expect(started).toContain(`${image["semgrep-ce"].image}@${lock["semgrep-ce"].imageDigest}`);
    expect(started).toContain("--mount");
    expect(started.some((arg) => arg.includes("/snapshot,readonly"))).toBe(true);
    yield* Deferred.succeed(releaseRun, undefined);
    const result = yield* Fiber.join(fiber);
    expect(result.toolVersion).toBe(lock["semgrep-ce"].toolVersion);
    expect(calls.some((args) => args[0] === "rm" && args[1] === "-f")).toBe(true);
    // The diagnostic lease is back, and the second test lease is still held.
    const returned = yield* capacity.acquireContainer();
    yield* capacity.releaseContainer(returned);
    yield* capacity.releaseContainer(second);

    const failing = Containers.DockerCommands.of({
      run: (args) =>
        args[0] === "rm"
          ? Effect.succeed({
              exitCode: 0,
              termination: "exited" as const,
              stdout: blank,
              stderr: blank,
            })
          : Effect.fail(
              new C.ReviewError({
                code: "WORKER_UNAVAILABLE",
                message: "Synthetic docker failure.",
                field: null,
                retry: "none",
              }),
            ),
    });
    const failed = yield* dockerContainers(
      failing,
      capacity,
      "/tmp/synthetic-snapshot",
      "/tmp/synthetic-advisory",
    ).run(request);
    expect(failed.toolVersion).toBe("unavailable");
    const left = yield* capacity.acquireContainer();
    const right = yield* capacity.acquireContainer();
    yield* capacity.releaseContainer(left);
    yield* capacity.releaseContainer(right);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("production containers use the qualified scanner invocation", () =>
  Effect.gen(function* () {
    const calls: string[][] = [];
    const text = (value: string) => ({
      data: Buffer.from(value),
      bytes: Buffer.byteLength(value),
      truncated: false,
    });
    const docker = Containers.DockerCommands.of({
      run: (args) =>
        Effect.sync(() => {
          calls.push([...args]);
          if (args[0] === "rm")
            return { exitCode: 0, termination: "exited" as const, stdout: blank, stderr: blank };
          const entrypoint = args[args.indexOf("--entrypoint") + 1];
          const stdout =
            entrypoint === "/osv-scanner"
              ? '{"results":[]}'
              : '{"version":"1.181.0","results":[],"errors":[],"paths":{"scanned":["/snapshot/app.ts"]}}';
          return {
            exitCode: 0,
            termination: "exited" as const,
            stdout: text(stdout),
            stderr: blank,
          };
        }),
    });
    const digest = "ab".repeat(32);
    const advisories = Advisory.AdvisoryCache.of({
      read: () => Effect.succeed({ digest, refreshedAt: "2026-10-21T00:00:00.000Z" }),
      commit: () => Effect.die("This test does not refresh advisories."),
    });
    const rig = PreparationRig.directFixture({ extraPath: "package-lock.json" });
    yield* rig.use(({ job, session, store }) =>
      Effect.gen(function* () {
        const capacity = yield* Containers.ExecutionCapacity.pipe(
          Effect.provide(Containers.capacityLayer),
        );
        yield* diagnoseReview({
          job,
          session,
          signal: openSignal,
          store,
          docker,
          capacity,
          advisories,
        });
        const runs = calls.filter((args) => args[0] === "run");
        const semgrep = runs.find((args) => args[args.indexOf("--entrypoint") + 1] === "semgrep");
        const osv = runs.find((args) => args[args.indexOf("--entrypoint") + 1] === "/osv-scanner");
        expect(semgrep).toBeDefined();
        expect(osv).toBeDefined();
        for (const args of [semgrep!, osv!]) {
          expect(args).toContain("--tmpfs");
          expect(args).toContain("/tmp");
          expect(args).toContain("--read-only");
          expect(args).toContain("--pull");
          expect(args).toContain("never");
          expect(args).toContain("none");
          expect(args.some((arg) => arg.includes("/snapshot,readonly"))).toBe(true);
          expect(args.some((arg) => arg.includes("/rules,readonly"))).toBe(true);
        }
        expect(semgrep).toContain("HOME=/tmp");
        expect(semgrep).toContain("--x-ignore-semgrepignore-files");
        expect(semgrep!.join(" ")).not.toContain("--error");
        expect(osv).toContain("HOME=/osv-home");
        expect(osv).toContain("--offline");
        expect(osv).toContain("--offline-vulnerabilities");
        expect(osv).toContain("--lockfile");
        expect(osv).toContain("/snapshot/package-lock.json");
        expect(osv).not.toContain("--local-db-path");
        expect(osv).toContain(
          `type=bind,source=${advisoryCacheRoot}/osv-scanner,target=/osv-home/.cache/osv-scalibr,readonly`,
        );
      }),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("cancelling a diagnostic container releases only that lease", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const lockText = yield* fs.readFileString(lockPath);
    const lock = readDiagnosticLock(lockText);
    const removed: string[] = [];
    const started = yield* Deferred.make<void>();
    const removalStarted = yield* Deferred.make<void>();
    const removalFinished = yield* Deferred.make<void>();
    const docker = Containers.DockerCommands.of({
      run: (args, _input, _timeout, signal) =>
        Effect.gen(function* () {
          if (args[0] === "rm") {
            removed.push(args[2] ?? "");
            yield* Deferred.succeed(removalStarted, undefined);
            yield* Deferred.await(removalFinished);
            return { exitCode: 0, termination: "exited" as const, stdout: blank, stderr: blank };
          }
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.callback<Containers.DockerCommandResult, never>((resume) => {
            const finish = () =>
              resume(
                Effect.succeed({
                  exitCode: null,
                  termination: "cancelled",
                  stdout: blank,
                  stderr: blank,
                }),
              );
            if (signal?.aborted) finish();
            else signal?.addEventListener("abort", finish, { once: true });
            return Effect.sync(() => signal?.removeEventListener("abort", finish));
          });
        }),
    });
    const capacity = yield* Containers.ExecutionCapacity.pipe(
      Effect.provide(Containers.capacityLayer),
    );
    const containers = dockerContainers(
      docker,
      capacity,
      "/tmp/synthetic-snapshot",
      "/tmp/synthetic-advisory",
    );
    // Aborted while the container is held. The asserting fiber stays alive, so this is not its signal.
    const controller = new AbortController();
    const fiber = yield* Effect.forkChild(
      containers.run({
        tool: "semgrep-ce",
        imageDigest: lock["semgrep-ce"].imageDigest,
        toolVersion: lock["semgrep-ce"].toolVersion,
        argv: ["semgrep", "--json"],
        network: "none",
        timeoutMs: 5_000,
        signal: controller.signal,
      }),
    );
    yield* Deferred.await(started);
    const unrelated = yield* capacity.acquireContainer();
    controller.abort();
    yield* Deferred.await(removalStarted);
    const acquiredDuringRemoval = yield* Deferred.make<void>();
    const blocked = yield* Effect.forkChild(
      capacity
        .acquireContainer()
        .pipe(Effect.tap(() => Deferred.succeed(acquiredDuringRemoval, undefined))),
    );
    for (let step = 0; step < 5; step++) yield* Effect.yieldNow;
    // The diagnostic lease stays held until `rm -f` of that container finishes.
    expect(yield* Deferred.isDone(acquiredDuringRemoval)).toBe(false);
    expect(removed).toEqual([expect.stringMatching(/^review-diagnostic-semgrep-ce-/)]);
    yield* Deferred.succeed(removalFinished, undefined);
    const result = yield* Fiber.join(fiber);
    expect(result.termination).toBe("cancelled");
    const returned = yield* Fiber.join(blocked);
    yield* capacity.releaseContainer(returned);
    yield* capacity.releaseContainer(unrelated);
    const first = yield* capacity.acquireContainer();
    const second = yield* capacity.acquireContainer();
    yield* capacity.releaseContainer(first);
    yield* capacity.releaseContainer(second);
  }).pipe(Effect.provide(NodeServices.layer)),
);

const decodeDiagnosticObservation = Schema.decodeUnknownSync(C.DiagnosticObservation);

it("treats semgrep JS/TS-only scope notice without skipped files as non-limiting", () => {
  const baseObservation = decodeDiagnosticObservation({
    id: "diagnostic-scope-check",
    request: {
      tool: "semgrep-ce",
      snapshotId: "snapshot-1",
      configurationDigest: "a".repeat(64),
      advisoryDigest: null,
    },
    toolVersion: "1.148.0",
    imageDigest: "sha256:81474464c1f07483ba0682a44787fd93c91397419762a04abe2bafaae396304b",
    outcome: "partial",
    alerts: [],
    skippedPaths: [],
    errors: [
      "Semgrep rules cover JavaScript and TypeScript only. Other snapshot files are outside that scope.",
      "[00.10][WARNING]: !!! You're using one or more options starting with '--x-'.",
    ],
    artifactIds: [],
  });
  expect(coverageWasLimited(baseObservation)).toBe(false);
  expect(
    coverageWasLimited({
      ...baseObservation,
      skippedPaths: ["src/app.js"],
    }),
  ).toBe(true);
  expect(
    coverageWasLimited({
      ...baseObservation,
      errors: ["A JavaScript or TypeScript file was not in the Semgrep scan."],
    }),
  ).toBe(true);
  expect(
    coverageWasLimited({
      ...baseObservation,
      errors: ["A scanner identifier was withheld because it contained protected material."],
    }),
  ).toBe(true);
});
