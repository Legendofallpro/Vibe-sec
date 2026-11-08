import * as C from "@t3tools/contracts";
import { Effect, Layer, Schema, Scope } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Store from "../ReviewStore.ts";
import * as Source from "../SourceAccess.ts";
import * as Containers from "../worker/ContainerController.ts";
import * as Preparation from "../worker/DependencyPreparation.ts";
import * as Result from "../worker/VitestResult.ts";
import * as Targets from "./TargetService.ts";
import * as Checks from "./AccessRuleCheck.ts";
import { makeReviewRig } from "../testkit/ReviewRig.ts";
export const snapshotId = C.SnapshotId.make("snapshot-original");
export const profile = Schema.decodeUnknownSync(C.TargetProfile)({
  id: "http",
  startCommandId: "start",
  resetCommandId: "reset",
  readinessPath: "/ready",
  accountRefs: ["alice-test", "bob-test"],
  rules: [
    {
      actorId: "alice",
      resourceId: "note",
      method: "GET",
      path: "/note",
      expectedStatus: 200,
      bodyCondition: "ok",
    },
    {
      actorId: "bob",
      resourceId: "note",
      method: "GET",
      path: "/note",
      expectedStatus: 403,
      bodyCondition: "denied",
    },
  ],
});
interface Options {
  resetFails?: boolean;
  mismatch?: boolean;
  missingDenied?: boolean;
  redirect?: boolean;
  wrongBody?: boolean;
  cancelDuring?: AbortController;
  stopFails?: boolean;
  sourceMismatch?: boolean;
  accountUnavailable?: boolean;
  onProvision?: (files: ReadonlyArray<Containers.WorkerFile>) => void;
}
export const rig = <A, E>(
  options: Options,
  effect: Effect.Effect<
    A,
    E,
    | Targets.TargetService
    | Checks.AccessRuleCheck
    | Containers.ExecutionCapacity
    | SqlClient.SqlClient
    | Scope.Scope
  >,
) =>
  Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => makeReviewRig(), catch: () => Targets.targetError() }),
    (fixture) =>
      Effect.gen(function* () {
        const sql = yield* Effect.tryPromise({
          try: () => fixture.run(SqlClient.SqlClient),
          catch: () => Targets.targetError(),
        });
        const text = "snapshot source";
        const snapshot = {
          ...fixture.snapshot(),
          files: [
            {
              path: "app.js",
              kind: "file" as const,
              mode: 33188,
              digest: Targets.targetDigest(text).slice(7),
            },
          ],
        };
        yield* fixture.store.putSnapshot(snapshot);
        const body = '{"verified":true,"limit":null,"setupError":null}';
        const guard: typeof Result.MetadataGuard.Type = {
          method: "landlock-pre-node-v1",
          landlockAbi: 6,
          asyncWritesDenied: true,
          descendantsRestricted: true,
          inheritedFilesClosed: true,
          parentSignalsDenied: true,
          coordinatorPathWritesDenied: true,
          protectedResultHandle: true,
        };
        const environment: Result.RuntimeEnvironment = {
          imageId: `sha256:${"a".repeat(64)}`,
          baseImage: Result.BASE_IMAGE,
          dockerVersion: "synthetic",
          platform: "linux",
          architecture: "arm64",
          nodeVersion: "v24.13.1",
          npmVersion: "11.8.0",
          pnpmVersion: "11.10.0",
          vitestVersion: null,
          metadataGuard: guard,
          preparationNetwork: "bridge",
          checkNetwork: "none",
        };
        const output = { text: body, bytes: body.length, truncated: false };
        const phase: Containers.PhaseResult = {
          phase: "preparation",
          handle: "prep",
          termination: "exited",
          exitCode: 0,
          stdout: output,
          stderr: output,
          result: output,
          environment,
          command: ["node", "prepare"],
          stopped: true,
          integrity: {
            version: 1,
            phase: "preparation",
            guard,
            snapshotDigest: options.mismatch
              ? "0".repeat(64)
              : Targets.targetDigest(Result.canonicalJson(snapshot.files)).slice(7),
            overlayDigest: Targets.targetDigest(Result.canonicalJson([])).slice(7),
            toolsDigest: Result.toolsDigest(environment),
            resultDigest: Result.digest(body),
            childExitCode: 0,
            childSignal: null,
            sourceVerified: true,
            reporterComplete: true,
            completed: true,
            limit: null,
            setupError: null,
          },
        };
        const ports = Layer.mergeAll(
          Layer.succeed(SqlClient.SqlClient, sql),
          Layer.succeed(Store.ReviewStore, fixture.store),
          Layer.succeed(Source.SourceAccess, {
            read: (id, path) =>
              Effect.succeed({
                id: C.ArtifactId.make("source"),
                reviewId: null,
                snapshotId: id,
                kind: "source",
                content: { path, text: options.sourceMismatch ? "tampered" : text },
                digest: "unused",
              }),
            search: () => Effect.fail(Targets.targetError()),
          }),
          Layer.succeed(Targets.TargetRegistry, {
            get: () =>
              Effect.succeed({
                profile: options.missingDenied
                  ? { ...profile, rules: profile.rules.slice(0, 1) }
                  : profile,
                port: 3000,
                seedDigest: Targets.targetDigest("seed"),
                repositoryId: snapshot.repositoryId,
              }),
            command: (id) => Effect.succeed(["node", `${id}.mjs`]),
            account: (ref) =>
              options.accountUnavailable
                ? Effect.fail(Targets.targetError())
                : Effect.succeed({
                    actorId: ref.startsWith("alice") ? "alice" : "bob",
                    headers: {
                      authorization: ref.startsWith("alice")
                        ? "Bearer alice-test-secret"
                        : "Bearer bob-test-secret",
                    },
                  }),
          }),
          Layer.succeed(Containers.ContainerController, {
            provision: (files) =>
              Effect.sync(() => {
                options.onProvision?.(files);
                return { id: "workspace", preparationProfile: {}, checkProfile: {} };
              }),
            start: () => Effect.succeed("unused"),
            wait: () => Effect.succeed(phase),
            stop: () => Effect.void,
            discard: () => Effect.void,
          }),
          Layer.succeed(Containers.HttpTargetController, {
            start: () => Effect.succeed({ handle: "target", endpoint: "http://target:3000" }),
            reset: () =>
              options.resetFails
                ? Effect.fail(Targets.targetError())
                : Effect.succeed(Targets.targetDigest("seed")),
            request: (_handle, request) => {
              if (request.url.endsWith("/ready"))
                return Effect.succeed({ status: 200, body: "ready" });
              options.cancelDuring?.abort();
              const allowed = request.headers.authorization === "Bearer alice-test-secret";
              const denied = request.headers.authorization === "Bearer bob-test-secret";
              return Effect.succeed({
                status: options.redirect ? 302 : denied ? 403 : 200,
                body: options.wrongBody
                  ? "alice-test-secret"
                  : denied
                    ? "denied"
                    : allowed
                      ? "ok"
                      : "",
              });
            },
            stop: () => (options.stopFails ? Effect.fail(Targets.targetError()) : Effect.void),
          }),
          Layer.succeed(Preparation.DependencyPreparation, {
            plan: () =>
              Effect.succeed({
                manager: "npm",
                registry: "https://registry.npmjs.org/",
                commands: [],
              }),
            prepare: () => Effect.succeed(phase),
          }),
          Containers.capacityLayer,
        );

        const targetLayer = Targets.layer.pipe(Layer.provideMerge(ports));
        return yield* effect.pipe(
          Effect.scoped,
          Effect.provide(Checks.layer.pipe(Layer.provideMerge(targetLayer))),
        );
      }),
    (fixture) => Effect.promise(() => fixture.dispose()),
  );
