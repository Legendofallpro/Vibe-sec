import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, Option, Scope, Stream } from "effect";
import * as Registry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as Manager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as Review from "../../orchestration-v2/ProviderReview.ts";
import * as Store from "../ReviewStore.ts";
import * as Input from "../input/ModelInput.ts";
import * as ChatSchema from "./ChatSchema.ts";
import * as Host from "./ReviewMcpHost.ts";
import * as RoleInstructions from "./RoleInstructions.ts";
import * as Runner from "./ReviewRunner.ts";
import * as Tools from "./ReviewTools.ts";
import * as Result from "../worker/VitestResult.ts";

const unavailable = () =>
  Runner.error("CONNECTION_UNAVAILABLE", "The exact provider review binding is unavailable.");
const uncertain = () =>
  Runner.error("PROVIDER_REVIEW_TRANSPORT", "Provider review completion is unknown.", "uncertain");

const make = Effect.gen(function* () {
  const input = yield* Input.ModelInput;
  const connections = yield* Runner.Connections;
  const budget = yield* Runner.RequestBudget;
  const store = yield* Store.ReviewStore;
  const manager = yield* Manager.ProviderSessionManagerV2;
  const registry = yield* Registry.ProviderAdapterRegistryV2;
  const host = yield* Host.ReviewMcpHost;
  const fileSystem = yield* FileSystem.FileSystem;
  const qualifications = yield* Review.ReviewQualifications;
  const run: Runner.ReviewRunner["Service"]["run"] = Effect.fn("T3ProviderReviewRunner.run")(
    function* (task, tools, signal, owned) {
      yield* Runner.authorize(store, task);
      const selected = yield* connections.resolve(task.route.connectionId);
      if (
        selected.kind !== "t3-provider" ||
        selected.id !== task.route.connectionId ||
        task.route.nativeContract !== "native-trusted-host-v1" ||
        !owned ||
        input.mode !== "closed-model-text-v1"
      )
        return yield* unavailable();
      const connection = Object.freeze({ ...selected });
      // Saved review options currently admit only an empty object. Never silently discard a future shape.
      if (Object.keys(task.route.options).length !== 0) return yield* unavailable();
      yield* Runner.decode(C.T3ProviderReviewModel, task.route.model);
      const modelSelection = yield* Runner.decode(C.ModelSelection, {
        instanceId: connection.providerInstanceId,
        model: task.route.model,
        options: [],
      });
      if (modelSelection.model !== task.route.model) return yield* unavailable();
      const adapter = yield* registry
        .get(modelSelection.instanceId)
        .pipe(Effect.mapError(unavailable));
      const metadata = registry.getMetadata
        ? yield* registry.getMetadata(modelSelection.instanceId).pipe(Effect.mapError(unavailable))
        : undefined;
      if (
        !adapter.review ||
        !metadata?.enabled ||
        metadata.driver !== adapter.driver ||
        connection.bindingIdentity !==
          Review.bindingIdentity({
            instanceId: modelSelection.instanceId,
            driver: metadata.driver,
            continuationKey: metadata.continuationKey,
            profileId: connection.reviewProfileId,
          })
      )
        return yield* unavailable();
      const eligible = qualifications.filter(
        (entry) =>
          entry.driver === metadata.driver &&
          entry.profileId === connection.reviewProfileId &&
          entry.model === modelSelection.model &&
          entry.role === task.role,
      );
      // A version probe is not qualification. The default catalog deliberately allocates nothing.
      if (eligible.length === 0) return yield* unavailable();
      const attempt = (yield* store.listAttempts(task.reviewId)).find(
        (entry) => entry.taskId === task.id,
      );
      if (!attempt || attempt.state !== "running")
        return yield* Runner.error("TASK_DENIED", "The task has no running registered attempt.");
      yield* input.registerSelected(task, connection.id, connection.bindingIdentity);
      yield* input.preflight(task);
      const outputSchema = Tools.inputSchema(C.RoleArtifact);
      let runtime: Review.ProviderReviewRuntime | undefined;
      let lease: Host.ReviewMcpLease | undefined;
      let hostAcquisition: Fiber.Fiber<Host.ReviewMcpLease, C.ReviewError> | undefined;
      let directory: string | undefined;
      const assertNoAllocatedValue = Effect.fnUntraced(function* (value: unknown) {
        const authority = lease?.tools;
        for (const literal of [
          directory,
          authority?.endpoint,
          authority?.authorizationHeader,
          // The host owns this Bearer header; its raw credential must be guarded too.
          authority?.authorizationHeader.slice("Bearer ".length),
        ])
          if (literal) yield* Runner.assertNoPrivateValue(value, literal, "");
      });
      const guardedTools: Runner.ReviewToolPorts = {
        invoke: Effect.fnUntraced(function* (
          name: string,
          args: C.JsonObject,
          currentTask: C.RoleTask,
        ) {
          // Reject freshly allocated authority before engine tools can commit candidates or checks.
          yield* assertNoAllocatedValue(args);
          const result = yield* tools.invoke(name, args, currentTask);
          yield* assertNoAllocatedValue(result);
          return result;
        }),
      };
      let prepared = false;
      let possibleStart = false;
      let reserved = false;
      let terminal: "completed" | "failed" | "cancelled" | "unknown" | undefined;
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;
      let output = "";
      let failure: C.ReviewError | undefined;
      let cleanupConfirmed = false;
      let providerClosure = Review.unknownClosure;
      let toolsDrained = false;
      let listenerClosed = false;
      let locallyClosed = false;
      let terminalRecorded = false;
      const scope = yield* Scope.make();
      const stopped = yield* Deferred.make<void>();
      const record = (fact: Store.T3ProviderProgress) =>
        store.recordT3ProviderProgress(task.id, attempt.id, fact);
      // A deadline records the conservative snapshot once. A later actual cleanup can still release ownership.
      const recordClosed = yield* Effect.cached(
        Effect.suspend(() =>
          prepared
            ? record({
                phase: "closed",
                ...providerClosure,
                toolAdmission: "closed",
                toolsDrained: toolsDrained ? "drained" : "unknown",
              })
            : Effect.void,
        ),
      );
      const cleanup = Effect.gen(function* () {
        if (lease) yield* lease.seal;
        // A stuck or defective native stop never prevents independent local admission/drain cleanup.
        yield* Effect.all(
          [
            Effect.gen(function* () {
              if (!runtime) return;
              yield* Effect.exit(runtime.stop);
              const observed = yield* Effect.exit(runtime.close);
              providerClosure = Exit.isSuccess(observed) ? observed.value : Review.unknownClosure;
            }),
            Effect.gen(function* () {
              // Joining allocation never abandons a late listener. Its returned lease carries the real close result.
              if (hostAcquisition) yield* Fiber.await(hostAcquisition);
              if (lease) {
                yield* lease.seal;
                yield* Effect.exit(lease.close);
              }
              const closedScope = yield* Effect.exit(Scope.close(scope, Exit.void));
              locallyClosed = Exit.isSuccess(closedScope);
              if (lease) {
                yield* lease.drained;
                toolsDrained = true;
                listenerClosed = Exit.isSuccess(yield* Effect.exit(lease.closed));
              } else {
                toolsDrained = locallyClosed;
                // Host finalizers suppress close failures. No returned lease cannot confirm a captured listener closed.
                listenerClosed = locallyClosed && hostAcquisition === undefined;
              }
            }),
          ],
          { concurrency: "unbounded", discard: true },
        );
        yield* recordClosed;
        cleanupConfirmed =
          locallyClosed &&
          toolsDrained &&
          listenerClosed &&
          (!possibleStart ||
            (providerClosure.ownedSession === "stopped" &&
              providerClosure.pendingOwnedWork === "none"));
        if (cleanupConfirmed) {
          if (directory)
            yield* fileSystem
              .remove(directory, { recursive: true })
              .pipe(Effect.mapError(uncertain));
          yield* Deferred.succeed(stopped, undefined);
        }
      });
      // Cleanup continues after cancellation or a bounded caller wait; capacity follows actual acknowledgments.
      const beginCleanup = yield* Effect.cached(cleanup.pipe(Effect.forkDetach));
      const dispose = Effect.gen(function* () {
        if (lease) yield* lease.seal;
        if (prepared && !terminalRecorded) {
          yield* Effect.exit(
            record({ phase: "terminal", reason: "unknown", inputTokens, outputTokens }),
          );
        }
        const observed = yield* beginCleanup.pipe(
          Effect.flatMap(Fiber.join),
          Effect.timeoutOption("5 seconds"),
        );
        if (Option.isNone(observed)) yield* recordClosed;
      });
      const execute = Runner.bounded(task, signal, (ownedSignal) =>
        Effect.gen(function* () {
          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              yield* owned.retainUntil(task.id, Deferred.await(stopped));
              directory = yield* fileSystem
                .makeTempDirectory({ prefix: "t3-review-" })
                .pipe(Effect.mapError(unavailable));
              hostAcquisition = yield* host
                .open({
                  owner: {
                    kind: "review",
                    reviewId: task.reviewId,
                    taskId: task.id,
                    attemptId: attempt.id,
                  },
                  task,
                  tools: guardedTools,
                  signal: ownedSignal,
                })
                .pipe(
                  Effect.provideService(Scope.Scope, scope),
                  Effect.tap((current) =>
                    Effect.sync(() => {
                      lease = current;
                    }),
                  ),
                  Effect.forkDetach({ uninterruptible: false }),
                );
            }),
          );
          const currentLease = yield* Fiber.join(hostAcquisition!);
          yield* record({
            phase: "prepared",
            driver: metadata.driver,
            bindingIdentity: connection.bindingIdentity,
            reviewProfileId: connection.reviewProfileId,
            bridgeVersion: connection.bridgeVersion,
            inventoryDigest: currentLease.tools.inventoryDigest,
          });
          prepared = true;
          yield* budget.reserve(task, "native-dispatch");
          reserved = true;
          const reservations = (yield* store.events(task.reviewId)).filter(
            (event) =>
              event.type === "model.request-reserved" &&
              event.payload.taskId === task.id &&
              event.payload.kind === "native-dispatch",
          );
          if (reservations.length !== 1)
            return yield* Runner.error(
              "NATIVE_RESERVATION_REUSED",
              "The task does not hold exactly one native reservation.",
            );
          yield* record({
            phase: "dispatch-reserved",
            reservationSequence: reservations[0]!.sequence,
          });
          const open: Review.ProviderReviewOpenInput = {
            owner: {
              kind: "review",
              reviewId: task.reviewId,
              taskId: task.id,
              attemptId: attempt.id,
            },
            providerSessionId: C.ProviderSessionId.make(`review-${NodeCrypto.randomUUID()}`),
            modelSelection,
            bindingIdentity: connection.bindingIdentity,
            profileId: connection.reviewProfileId,
            location: directory!,
            tools: currentLease.tools,
          };
          possibleStart = true;
          // The manager owns in-flight acquisition/cancellation; external provider work stays interruptible.
          runtime = yield* Effect.raceFirst(manager.openReview(open), currentLease.failure).pipe(
            Effect.map((value) => Review.validateRuntime(open, value, metadata.driver)),
            Effect.mapError(uncertain),
          );
          const current = runtime;
          const ready = yield* Effect.raceFirst(current.ready, currentLease.failure).pipe(
            Effect.mapError(uncertain),
          );
          const qualification = eligible.find(
            (entry) => entry.runtimeVersion === ready.runtimeVersion,
          );
          const accepted =
            ready.policy === "accepted" &&
            qualification !== undefined &&
            currentLease.initialized();
          yield* record({
            phase: "initialized",
            policy: accepted ? "accepted" : "unsupported",
            observedRuntimeVersion: ready.runtimeVersion,
            actualModel: ready.actualModel,
            profileId: connection.reviewProfileId,
            inventoryDigest: ready.inventoryDigest,
            qualification: accepted
              ? {
                  runtimeVersion: qualification!.runtimeVersion,
                  model: qualification!.model,
                  role: qualification!.role,
                  profileId: qualification!.profileId,
                  evidenceId: qualification!.evidenceId,
                }
              : null,
          });
          if (!accepted) return yield* unavailable();
          // Native startup can outlive the preparation vocabulary. Revalidate before granting source or sending text.
          yield* input.registerSelected(task, connection.id, connection.bindingIdentity);
          const guidance = input.securityGuidance ? yield* input.securityGuidance(task) : "";
          const roleInstructions = RoleInstructions.buildRoleInstructions(
            task,
            yield* Tools.scannerTriage(store, task),
          );
          const text =
            Runner.securityInstructions(
              `${roleInstructions}\nPrepared task context follows:\n`,
              guidance,
            ) + Result.canonicalJson(yield* input.context(task));
          yield* currentLease.admit;
          const events = yield* current.events.pipe(
            Stream.takeUntil((event) => event.type === "terminal"),
            Stream.runForEach((event) =>
              Effect.gen(function* () {
                if (event.type === "output") output += event.text;
                else if (event.type === "usage") {
                  inputTokens = event.inputTokens;
                  outputTokens = event.outputTokens;
                } else {
                  terminal = event.reason;
                  yield* currentLease.seal;
                }
              }),
            ),
            Effect.mapError(uncertain),
            Effect.forkIn(scope, { startImmediately: true }),
          );
          yield* Effect.raceFirst(current.send({ text, outputSchema }), currentLease.failure).pipe(
            Effect.mapError(uncertain),
          );
          yield* Effect.raceFirst(Fiber.join(events), currentLease.failure);
          if (!terminal) return yield* uncertain();
          yield* record({ phase: "terminal", reason: terminal, inputTokens, outputTokens });
          terminalRecorded = true;
          if (terminal !== "completed")
            return yield* Runner.error(
              terminal === "cancelled" ? "CANCELLED" : "PROVIDER_REVIEW_TERMINAL",
              "The provider review did not complete.",
              "uncertain",
            );
          return yield* input.retain(
            task,
            Effect.gen(function* () {
              const artifact = yield* Runner.parseFinalArtifact(output).pipe(
                // Same reviewed omission marker the chat routes translate: `controls: null` means absent.
                Effect.map((value) =>
                  value !== null && typeof value === "object" && !Array.isArray(value)
                    ? ChatSchema.mapArtifact(value as C.JsonObject, task.role)
                    : value,
                ),
                Effect.flatMap((value) => Tools.validateFocusedArtifact(store, task, value)),
              );
              yield* assertNoAllocatedValue(artifact);
              yield* input.assertSafeOutput(task, "role-artifact", Runner.json(artifact));
              return artifact;
            }),
          );
        }),
      );
      const result = yield* execute.pipe(
        Effect.result,
        Effect.tap((outcome) =>
          Effect.sync(() => {
            if (outcome._tag === "Failure") failure = outcome.failure;
          }),
        ),
        Effect.ensuring(
          dispose.pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                cleanupConfirmed = false;
              }),
            ),
          ),
        ),
      );
      const facts = (yield* store.listAttempts(task.reviewId)).find(
        (entry) => entry.id === attempt.id,
      )?.providerReview;
      if (result._tag === "Failure" && !reserved) return yield* result.failure;
      if (
        result._tag === "Failure" &&
        cleanupConfirmed &&
        failure?.retry !== "uncertain" &&
        failure?.code !== "CANCELLED"
      )
        return yield* Runner.error(
          `DISPATCHED_${failure?.code ?? "INVALID_OUTPUT"}`,
          failure?.message ?? "The review failed.",
        );
      return yield* Runner.decode(C.RunnerResult, {
        status:
          result._tag === "Success" && cleanupConfirmed
            ? "completed"
            : failure?.code === "CANCELLED" && cleanupConfirmed
              ? "cancelled"
              : "uncertain",
        artifact: result._tag === "Success" && cleanupConfirmed ? result.success : null,
        actualConnectionId: connection.id,
        actualModel: facts?.actualModel ?? "unknown",
        usage: {
          controllableDispatches: reserved ? 1 : 0,
          nativeInternalRequests: "unknown",
          nativeCost: "unknown",
          inputTokens,
          outputTokens,
        },
        remoteStop: "unknown",
        ...(facts ? { providerReview: facts } : {}),
      });
    },
  );
  return Runner.ReviewRunner.of({ run });
});
export const layer = Layer.effect(Runner.ReviewRunner, make);
