import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import { Clock, Context, Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Targets from "./TargetService.ts";
import * as Containers from "../worker/ContainerController.ts";

export class AccessRuleCheck extends Context.Service<
  AccessRuleCheck,
  {
    readonly run: (
      targetId: C.TargetId,
      rule: C.AccessRule,
      signal: AbortSignal,
    ) => Effect.Effect<C.AccessRuleObservation, C.ReviewError>;
  }
>()("t3/review/security/AccessRuleCheck") {}
const decodeRule = Schema.decodeUnknownEffect(C.AccessRule, { onExcessProperty: "error" });
const encodeObservation = Schema.encodeSync(Schema.fromJsonString(C.AccessRuleObservation));
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const targets = yield* Targets.TargetService;
  const registry = yield* Targets.TargetRegistry;
  const http = yield* Containers.HttpTargetController;
  const run = Effect.fn("AccessRuleCheck.run")(function* (
    targetId: C.TargetId,
    raw: C.AccessRule,
    signal: AbortSignal,
  ) {
    const startedAt = yield* Clock.currentTimeMillis;
    const rule = yield* decodeRule(raw).pipe(Effect.mapError(Targets.targetError));
    return yield* targets.withTarget(
      targetId,
      (target) =>
        Effect.gen(function* () {
          const rules = target.profile.rules.filter(
            (r) =>
              r.resourceId === rule.resourceId && r.path === rule.path && r.method === rule.method,
          );
          if (!rules.some((r) => JSON.stringify(r) === JSON.stringify(rule)))
            return yield* Targets.targetError();
          const exchanges: C.AccessRuleObservation["exchanges"][number][] = [];
          const limitations: string[] = [];
          let outcome: C.AccessRuleObservation["outcome"] = "completed";
          const secrets: string[] = [];
          const mask = (text: string) => {
            let result = text;
            for (const secret of secrets.toSorted((a, b) => b.length - a.length))
              if (secret) result = result.split(secret).join("[MASKED]");
            return result
              .replace(/(?:Bearer\s+)[^\s"<>]+/gi, "Bearer [MASKED]")
              .replace(
                /((?:password|token|secret|cookie|authorization)["']?\s*[:=]\s*["']?)[^\s,"'}<>]+/gi,
                "$1[MASKED]",
              );
          };
          if (signal.aborted) outcome = "cancelled";
          else if (!target.activeReproductionAccepted) {
            outcome = "setup_failed";
            limitations.push("TARGET_IDENTITY_BLOCKED");
          } else if (
            !rules.some((r) => r.expectedStatus >= 200 && r.expectedStatus < 300) ||
            !rules.some((r) => [401, 403, 404].includes(r.expectedStatus)) ||
            new Set(rules.map((r) => r.actorId)).size < 2
          ) {
            outcome = "setup_failed";
            limitations.push("CONTROLS_REQUIRED");
          } else {
            const accounts = new Map<string, Readonly<Record<string, string>>>();
            for (const ref of target.profile.accountRefs) {
              const resolved = yield* Effect.result(registry.account(ref));
              if (resolved._tag === "Failure") {
                outcome = "setup_failed";
                limitations.push("ACCOUNT_UNAVAILABLE");
                break;
              }
              const account = resolved.success;
              accounts.set(account.actorId, account.headers);
              secrets.push(
                ...Object.values(account.headers),
                ...Object.values(account.headers).map((v) => v.replace(/^Bearer\s+/i, "")),
              );
            }
            const deadline = Math.min(target.deadline, (yield* Clock.currentTimeMillis) + 60000);
            for (const control of rules) {
              if (outcome !== "completed") break;
              if (signal.aborted) {
                outcome = "cancelled";
                break;
              }
              if ((yield* Clock.currentTimeMillis) >= deadline) {
                outcome = "timeout";
                break;
              }
              const headers = accounts.get(control.actorId);
              if (!headers) {
                outcome = "setup_failed";
                limitations.push("ACCOUNT_UNAVAILABLE");
                break;
              }
              const url = new URL(control.path, target.instance.endpoint);
              if (url.origin !== new URL(target.instance.endpoint).origin) {
                outcome = "setup_failed";
                limitations.push("OUTSIDE_TARGET");
                break;
              }
              const result = yield* Effect.result(
                http
                  .request(
                    target.handle,
                    { url: url.href, method: control.method, headers },
                    signal,
                  )
                  .pipe(Effect.timeout(Math.max(1, deadline - (yield* Clock.currentTimeMillis)))),
              );
              if (result._tag === "Failure") {
                outcome = signal.aborted
                  ? "cancelled"
                  : result.failure._tag === "TimeoutError" ||
                      ("code" in result.failure && result.failure.code === "WORKER_TIMEOUT")
                    ? "timeout"
                    : "setup_failed";
                limitations.push("REQUEST_INCOMPLETE");
                break;
              }
              const response = result.success;
              const redirect = response.status >= 300 && response.status < 400;
              if (redirect) limitations.push("REDIRECT_DENIED");
              exchanges.push({
                rule: {
                  ...control,
                  bodyCondition:
                    control.bodyCondition === null ? null : mask(control.bodyCondition),
                },
                requestHeaders: Object.fromEntries(
                  Object.keys(headers).map((key) => [key, "[MASKED]"]),
                ),
                status: response.status,
                body: mask(response.body),
                passed:
                  !redirect &&
                  response.status === control.expectedStatus &&
                  (control.bodyCondition === null || response.body === control.bodyCondition),
              });
              if (redirect) {
                outcome = "setup_failed";
                break;
              }
            }
          }
          if (signal.aborted) outcome = "cancelled";
          const accepted =
            outcome === "completed" &&
            exchanges.length === rules.length &&
            exchanges.length >= 2 &&
            exchanges.every((e) => e.passed);
          const observation: C.AccessRuleObservation = {
            id: C.ObservationId.make(`access-${NodeCrypto.randomUUID()}`),
            targetId,
            snapshotId: target.instance.snapshotId,
            buildDigest: target.instance.buildDigest,
            configDigest: target.instance.configDigest,
            seedDigest: target.instance.seedDigest,
            resetStatus: target.instance.resetStatus,
            buildStatus: target.instance.buildStatus,
            origin: "managed",
            startedAt,
            finishedAt: yield* Clock.currentTimeMillis,
            environment: target.environment,
            commandIds: [target.profile.startCommandId, target.profile.resetCommandId],
            outcome,
            activeReproductionAccepted: accepted,
            reviewState: accepted ? "complete" : "partial",
            exchanges,
            limitations,
          };
          yield* sql`INSERT INTO review_target_observations (id,target_id,body) VALUES (${observation.id},${targetId},${encodeObservation(observation)})`.pipe(
            Effect.mapError(Targets.targetError),
          );
          return observation;
        }),
      signal,
    );
  });
  return AccessRuleCheck.of({ run });
});
export const layer = Layer.effect(AccessRuleCheck, make);
