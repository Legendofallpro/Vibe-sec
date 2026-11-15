/**
 * Opt-in live HTTP target test. Skipped unless explicitly enabled:
 *   TARGET_SERVICE_LIVE=1 REVIEW_WORKER_IMAGE=sha256:<digest> \
 *     pnpm exec vp test run apps/server/src/review/security/TargetService.live.test.ts
 *
 * The worker image must already exist locally; this test never pulls. The
 * synthetic application in fixtures/http-target is the only target it starts.
 * The start and reset commands below are backend actions registered by this
 * test alone; the product enables none of them by default.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Fiber, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Store from "../ReviewStore.ts";
import * as Source from "../SourceAccess.ts";
import * as Containers from "../worker/ContainerController.ts";
import * as Preparation from "../worker/DependencyPreparation.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
import * as Checks from "./AccessRuleCheck.ts";
import * as Targets from "./TargetService.ts";
import { SEED_DIGEST, createSyntheticTarget } from "./fixtures/http-target/start.mjs";

const FLAG = "TARGET_SERVICE_LIVE";
const IMAGE = "REVIEW_WORKER_IMAGE";
const DOCKER_PATH = "REVIEW_DOCKER_PATH";
const DOCKER_HOST = "REVIEW_DOCKER_HOST";
const PORT = 3000;
const fixtureRoot = NodeURL.fileURLToPath(
  new NodeURL.URL("./fixtures/http-target/", import.meta.url),
);
const FIXTURE_FILES = [
  "package.json",
  "package-lock.json",
  "seed.json",
  "start.mjs",
  "reset.mjs",
] as const;
const openSignal = new AbortController().signal;

interface Bootstrap {
  readonly imageId: string;
  readonly dockerPath: string;
  readonly dockerHost: string;
}

const refuse = (code: string): never => {
  throw new Error(code);
};

/** Decode the opt-in before any filesystem, service, process or listener acquisition. */
const decodeBootstrap = (
  environment: Readonly<Record<string, string | undefined>>,
): Bootstrap | undefined => {
  const flag = environment[FLAG];
  if (flag === undefined) return undefined;
  if (flag !== "1") return refuse("INVALID_TARGET_LIVE_OPT_IN");
  const imageId = environment[IMAGE];
  if (!imageId || !/^sha256:[a-f0-9]{64}$/.test(imageId)) return refuse("INVALID_WORKER_IMAGE");
  const dockerPath = environment[DOCKER_PATH] ?? "/usr/local/bin/docker";
  if (!dockerPath.startsWith("/")) return refuse("INVALID_DOCKER_PATH");
  const dockerHost = environment[DOCKER_HOST] ?? "unix:///var/run/docker.sock";
  if (!dockerHost.startsWith("unix:///")) return refuse("INVALID_DOCKER_HOST");
  return { imageId, dockerPath, dockerHost };
};

const goodProfile: C.TargetProfile = {
  id: "http-target",
  startCommandId: "start",
  readinessPath: "/ready",
  resetCommandId: "reset",
  accountRefs: ["alice-test", "bob-test"],
  rules: [
    {
      actorId: "alice",
      resourceId: "note",
      method: "GET",
      path: "/notes/note-1",
      expectedStatus: 200,
      bodyCondition: "ok",
    },
    {
      actorId: "bob",
      resourceId: "note",
      method: "GET",
      path: "/notes/note-1",
      expectedStatus: 403,
      bodyCondition: "denied",
    },
    {
      actorId: "alice",
      resourceId: "note",
      method: "GET",
      path: "/notes/note-1/insecure",
      expectedStatus: 200,
      bodyCondition: "ok",
    },
    {
      actorId: "bob",
      resourceId: "note",
      method: "GET",
      path: "/notes/note-1/insecure",
      expectedStatus: 403,
      bodyCondition: "denied",
    },
    {
      actorId: "alice",
      resourceId: "redirect",
      method: "GET",
      path: "/redirect",
      expectedStatus: 200,
      bodyCondition: "ok",
    },
    {
      actorId: "bob",
      resourceId: "redirect",
      method: "GET",
      path: "/redirect",
      expectedStatus: 403,
      bodyCondition: "denied",
    },
  ],
};
const resetFailureProfile: C.TargetProfile = {
  ...goodProfile,
  id: "http-target-reset-failure",
  resetCommandId: "reset-corrupt",
};
const commands: Readonly<Record<string, ReadonlyArray<string>>> = {
  start: ["node", "start.mjs", String(PORT)],
  reset: ["node", "reset.mjs", String(PORT)],
  "reset-corrupt": ["node", "reset.mjs", String(PORT), "--corrupt"],
};
const accounts: Readonly<
  Record<string, { readonly actorId: string; readonly headers: Readonly<Record<string, string>> }>
> = {
  "alice-test": { actorId: "alice", headers: { Authorization: "Bearer alice-test-secret" } },
  "bob-test": { actorId: "bob", headers: { Authorization: "Bearer bob-test-secret" } },
};

const makeRegistry = (repositoryId: string): Targets.TargetRegistry["Service"] => ({
  get: (profileId) => {
    const profile =
      profileId === goodProfile.id
        ? goodProfile
        : profileId === resetFailureProfile.id
          ? resetFailureProfile
          : undefined;
    return profile
      ? Effect.succeed({ profile, port: PORT, seedDigest: SEED_DIGEST, repositoryId })
      : Effect.fail(Targets.targetError());
  },
  command: (id) => {
    const command = commands[id];
    return command ? Effect.succeed(command) : Effect.fail(Targets.targetError());
  },
  account: (ref) => {
    const account = accounts[ref];
    return account ? Effect.succeed(account) : Effect.fail(Targets.targetError());
  },
});

const makeLayer = (input: {
  readonly bootstrap: Bootstrap;
  readonly sql: SqlClient.SqlClient;
  readonly store: Store.ReviewStore["Service"];
  readonly source: Source.SourceAccess["Service"];
  readonly registry: Targets.TargetRegistry["Service"];
  readonly capacity: Containers.ExecutionCapacity["Service"];
  readonly preparationSettings?: Preparation.Settings["Service"];
}) => {
  const runtime = Layer.succeed(Containers.ContainerRuntime, {
    imageId: input.bootstrap.imageId,
    dockerPath: input.bootstrap.dockerPath,
    dockerHost: input.bootstrap.dockerHost,
  });
  const capacity = Layer.succeed(Containers.ExecutionCapacity, input.capacity);
  const docker = Containers.nodeCommandsLayer.pipe(Layer.provide(runtime));
  const controller = Containers.layer.pipe(
    Layer.provide(docker),
    Layer.provide(runtime),
    Layer.provide(capacity),
  );
  const preparation = Preparation.layer.pipe(
    Layer.provide(controller),
    Layer.provide(
      input.preparationSettings
        ? Layer.succeed(Preparation.Settings, input.preparationSettings)
        : Preparation.defaultSettingsLayer,
    ),
  );
  const base = Layer.mergeAll(
    Layer.succeed(SqlClient.SqlClient, input.sql),
    Layer.succeed(Store.ReviewStore, input.store),
    Layer.succeed(Source.SourceAccess, input.source),
    Layer.succeed(Targets.TargetRegistry, input.registry),
    capacity,
  );
  const targets = Targets.layer.pipe(
    Layer.provideMerge(controller),
    Layer.provideMerge(preparation),
    Layer.provideMerge(docker),
    Layer.provideMerge(base),
  );
  return Checks.layer.pipe(Layer.provideMerge(targets));
};

const rule = (path: string, actorId: string): C.AccessRule => {
  const found = goodProfile.rules.find((value) => value.path === path && value.actorId === actorId);
  if (!found) throw new Error(`Missing synthetic rule for ${actorId} ${path}.`);
  return found;
};

const assertNoOwnedResources = (docker: Containers.DockerCommands["Service"]) =>
  Effect.gen(function* () {
    for (const args of [
      ["ps", "--all", "--filter", "label=t3.review.worker=true", "--format", "{{.ID}}"],
      ["volume", "ls", "--filter", "label=t3.review.worker=true", "--format", "{{.Name}}"],
      ["network", "ls", "--filter", "label=t3.review.worker=true", "--format", "{{.Name}}"],
    ] as const) {
      const result = yield* docker.run([...args]);
      expect(Buffer.from(result.stdout.data).toString().trim()).toBe("");
    }
  });

describe("target live bootstrap", () => {
  it("refuses an invalid flag before acquisition", () => {
    expect(decodeBootstrap({})).toBeUndefined();
    expect(() => decodeBootstrap({ [FLAG]: "yes" })).toThrow("INVALID_TARGET_LIVE_OPT_IN");
    expect(() => decodeBootstrap({ [FLAG]: "0" })).toThrow("INVALID_TARGET_LIVE_OPT_IN");
    expect(() => decodeBootstrap({ [FLAG]: "1" })).toThrow("INVALID_WORKER_IMAGE");
    expect(() =>
      decodeBootstrap({ [FLAG]: "1", [IMAGE]: `sha256:${"a".repeat(64)}` }),
    ).not.toThrow();
  });
});

describe("synthetic HTTP target fixture", () => {
  it("runs in-process with the described seed digest and routes", async () => {
    const target = await createSyntheticTarget();
    try {
      const base = `http://127.0.0.1:${target.port}`;
      const alice = { authorization: "Bearer alice-test-secret" };
      const bob = { authorization: "Bearer bob-test-secret" };
      expect(await (await fetch(`${base}/ready`)).text()).toBe("ready");

      const allowed = await fetch(`${base}/notes/note-1`, { headers: alice });
      expect([allowed.status, await allowed.text()]).toEqual([200, "ok"]);
      const denied = await fetch(`${base}/notes/note-1`, { headers: bob });
      expect([denied.status, await denied.text()]).toEqual([403, "denied"]);

      const leaked = await fetch(`${base}/notes/note-1/insecure`, { headers: bob });
      expect([leaked.status, await leaked.text()]).toEqual([200, "leaked"]);

      const redirect = await fetch(`${base}/redirect`, { redirect: "manual" });
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("location")).toBe("http://outside.invalid/");

      const mutated = await fetch(`${base}/notes/note-1`, { method: "PATCH", headers: alice });
      expect([mutated.status, await mutated.text()]).toEqual([200, "mutated"]);
      expect(await (await fetch(`${base}/notes/note-1`, { headers: alice })).text()).toBe(
        "mutated",
      );
      expect((await fetch(`${base}/reset`, { method: "POST" })).status).toBe(200);
      expect(await (await fetch(`${base}/notes/note-1`, { headers: alice })).text()).toBe("ok");

      const seedBytes = NodeFS.readFileSync(NodePath.join(fixtureRoot, "seed.json"));
      expect(SEED_DIGEST).toBe(
        `sha256:${NodeCrypto.createHash("sha256").update(seedBytes).digest("hex")}`,
      );
    } finally {
      await target.close();
    }
  });
});

describe.skipIf(process.env[FLAG] === undefined)("live HTTP target", () => {
  it.live(
    "permits, reproduces, blocks, cancels and rejects outside the target",
    () =>
      Effect.gen(function* () {
        const bootstrap = yield* Effect.try({
          try: () => decodeBootstrap(process.env) ?? refuse("EXPLICIT_TARGET_LIVE_OPT_IN_REQUIRED"),
          catch: (cause) =>
            cause instanceof Error ? cause : new Error("INVALID_TARGET_LIVE_BOOTSTRAP"),
        });
        const fixture = yield* Effect.acquireRelease(
          Effect.tryPromise({ try: () => makeReviewRig(), catch: () => Targets.targetError() }),
          (value) => Effect.promise(() => value.dispose()),
        );
        const sql = yield* Effect.tryPromise({
          try: () => fixture.run(SqlClient.SqlClient),
          catch: () => Targets.targetError(),
        });
        const fixtureText = new Map<string, string>(
          FIXTURE_FILES.map((path) => [
            path,
            NodeFS.readFileSync(NodePath.join(fixtureRoot, path), "utf8"),
          ]),
        );
        const snapshot: C.SourceSnapshot = {
          ...fixture.snapshot(),
          files: FIXTURE_FILES.map((path) => {
            const text = fixtureText.get(path)!;
            return {
              path,
              kind: "file" as const,
              mode: 0o100644,
              digest: NodeCrypto.createHash("sha256").update(text).digest("hex"),
            };
          }),
        };
        yield* Effect.tryPromise({
          try: () => fixture.run(fixture.store.putSnapshot(snapshot)),
          catch: () => Targets.targetError(),
        });
        const source: Source.SourceAccess["Service"] = {
          read: (snapshotId, path) => {
            const text = fixtureText.get(path);
            if (snapshotId !== snapshot.id || text === undefined)
              return Effect.fail(Targets.targetError());
            const content = { path, text };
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
        const capacity = yield* Effect.gen(function* () {
          return yield* Containers.ExecutionCapacity;
        }).pipe(Effect.provide(Containers.capacityLayer));
        let corruptPreparation = false;
        yield* Effect.gen(function* () {
          const targets = yield* Targets.TargetService;
          const checks = yield* Checks.AccessRuleCheck;
          const capacity = yield* Containers.ExecutionCapacity;
          const http = yield* Containers.HttpTargetController;
          const docker = yield* Containers.DockerCommands;

          const target = yield* targets.start(snapshot.id, goodProfile.id);
          expect(target.snapshotId).toBe(snapshot.id);
          expect(target.buildStatus).toBe("match");
          expect(target.resetStatus).toBe("ok");
          const authority = yield* targets.get(target.id);
          expect(authority.activeReproductionAccepted).toBe(true);

          const unknownTarget = yield* Effect.result(
            checks.run(
              C.TargetId.make("unregistered-target"),
              rule("/notes/note-1", "alice"),
              openSignal,
            ),
          );
          expect(unknownTarget._tag).toBe("Failure");

          const permitted = yield* checks.run(
            target.id,
            rule("/notes/note-1", "alice"),
            openSignal,
          );
          expect(permitted.outcome).toBe("completed");
          expect(permitted.activeReproductionAccepted).toBe(true);
          expect(permitted.reviewState).toBe("complete");
          expect(permitted.exchanges).toHaveLength(2);
          expect(permitted.exchanges.every((exchange) => exchange.passed)).toBe(true);
          expect(JSON.stringify(permitted)).not.toContain("alice-test-secret");
          expect(JSON.stringify(permitted)).not.toContain("bob-test-secret");

          const vulnerable = yield* checks.run(
            target.id,
            rule("/notes/note-1/insecure", "alice"),
            openSignal,
          );
          expect(vulnerable.outcome).toBe("completed");
          expect(vulnerable.activeReproductionAccepted).toBe(false);
          expect(vulnerable.reviewState).toBe("partial");
          const ownerExchange = vulnerable.exchanges.find(
            (exchange) => exchange.rule.actorId === "alice",
          );
          const deniedExchange = vulnerable.exchanges.find(
            (exchange) => exchange.rule.actorId === "bob",
          );
          expect(ownerExchange).toMatchObject({ status: 200, body: "ok", passed: true });
          expect(deniedExchange).toMatchObject({ status: 200, body: "leaked", passed: false });

          const redirect = yield* checks.run(target.id, rule("/redirect", "alice"), openSignal);
          expect(redirect.outcome).toBe("setup_failed");
          expect(redirect.activeReproductionAccepted).toBe(false);
          expect(redirect.limitations).toContain("REDIRECT_DENIED");

          const outsideRule = yield* Effect.result(
            checks.run(
              target.id,
              { ...rule("/notes/note-1", "alice"), path: "//outside.invalid/note" },
              openSignal,
            ),
          );
          expect(outsideRule._tag).toBe("Failure");
          const outsideRequest = yield* Effect.result(
            http.request(
              authority.handle,
              { url: "http://outside.invalid/note", method: "GET", headers: {} },
              openSignal,
            ),
          );
          expect(outsideRequest._tag).toBe("Failure");

          const cancelledController = new AbortController();
          cancelledController.abort();
          const cancelled = yield* checks.run(
            target.id,
            rule("/notes/note-1", "alice"),
            cancelledController.signal,
          );
          expect(cancelled.outcome).toBe("cancelled");
          expect(cancelled.exchanges).toEqual([]);

          const waiting = yield* Effect.forkChild(capacity.acquireContainer());
          yield* Effect.yieldNow;
          expect(waiting.pollUnsafe()).toBeUndefined();
          yield* targets.stop(target.id);
          const lease = yield* Fiber.join(waiting);
          yield* capacity.releaseContainer(lease);
          yield* assertNoOwnedResources(docker);

          const failed = yield* targets.start(snapshot.id, resetFailureProfile.id);
          expect(failed.resetStatus).toBe("failed");
          const blockedAuthority = yield* targets.get(failed.id);
          expect(blockedAuthority.activeReproductionAccepted).toBe(false);
          expect(blockedAuthority.reviewState).toBe("partial");
          const blocked = yield* checks.run(failed.id, rule("/notes/note-1", "alice"), openSignal);
          expect(blocked.outcome).toBe("setup_failed");
          expect(blocked.activeReproductionAccepted).toBe(false);
          expect(blocked.limitations).toContain("TARGET_IDENTITY_BLOCKED");
          yield* targets.stop(failed.id);
          yield* assertNoOwnedResources(docker);

          // The trusted test-only preparation command changes a captured file inside the
          // disposable workspace. The real worker must detect it rather than accepting
          // a target whose source bytes no longer match its registered snapshot.
          corruptPreparation = true;
          const mismatched = yield* Effect.result(targets.start(snapshot.id, goodProfile.id));
          // The real runtime rejects unverified preparation before issuing a target id;
          // a synthetic "mismatch" instance is neither required nor manufactured here.
          expect(mismatched._tag).toBe("Failure");
          if (mismatched._tag === "Failure")
            expect(mismatched.failure).toMatchObject({
              code: "TARGET_DENIED",
              message: "HTTP target source or port is unverified.",
            });
          yield* assertNoOwnedResources(docker);
          const afterRejectedStart = yield* capacity.acquireContainer(2);
          yield* capacity.releaseContainer(afterRejectedStart);
        }).pipe(
          Effect.provide(
            makeLayer({
              bootstrap,
              sql,
              store: fixture.store,
              source,
              registry: makeRegistry(snapshot.repositoryId),
              capacity,
              preparationSettings: {
                get: () =>
                  Effect.succeed({
                    registry: "https://registry.npmjs.org/",
                    commands: corruptPreparation
                      ? [["node", "-e", "require('node:fs').appendFileSync('package.json', '\\n')"]]
                      : [],
                  }),
              },
            }),
          ),
        );
      }),
    600_000,
  );
});
