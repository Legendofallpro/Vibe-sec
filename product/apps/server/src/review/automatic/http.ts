import * as C from "@t3tools/contracts";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/unstable/httpapi";
import * as Authority from "../ReviewAuthority.ts";
import { authenticatedAuthLayer, mutation, read } from "../http.ts";
import * as MonitorService from "./MonitorService.ts";

const ok = { ok: true as const };

/**
 * Monitor administration requires both create and cancel authority for the repository. The
 * transport only resolves the repository so the same check can run for id-addressed operations.
 */
export const monitorHttpApiLayer = HttpApiBuilder.group(
  C.EnvironmentHttpApi,
  "monitors",
  Effect.fnUntraced(function* (handlers) {
    const monitors = yield* MonitorService.MonitorService;
    const authority = yield* Authority.ReviewAuthority;
    const admin = (repositoryId: string) =>
      Effect.gen(function* () {
        const create = yield* authority.forRepository(repositoryId, "create");
        yield* authority.forRepository(repositoryId, "cancel");
        return {
          id: create.id,
          repositories: [repositoryId],
          scopes: ["create", "cancel"],
        } satisfies C.ReviewPrincipal;
      });
    return handlers
      .handle("listMonitors", ({ query }) =>
        read(
          (query.repositoryId === undefined
            ? authority.readList()
            : authority.forRepository(query.repositoryId, "read")
          ).pipe(Effect.flatMap((principal) => monitors.list(principal, query.repositoryId))),
        ),
      )
      .handle("createMonitor", ({ payload }) =>
        mutation(
          admin(payload.repositoryId).pipe(
            Effect.flatMap((principal) => monitors.create(payload, principal)),
          ),
        ),
      )
      .handle("inspectMonitor", ({ params }) =>
        read(
          monitors
            .repositoryOf(params.monitorId)
            .pipe(
              Effect.flatMap((repositoryId) =>
                authority
                  .forRepository(repositoryId, "read")
                  .pipe(
                    Effect.flatMap((principal) => monitors.inspect(params.monitorId, principal)),
                  ),
              ),
            ),
        ),
      )
      .handle("pauseMonitor", ({ params }) =>
        mutation(
          monitors.repositoryOf(params.monitorId).pipe(
            Effect.flatMap(admin),
            Effect.flatMap((principal) => monitors.pause(params.monitorId, principal)),
          ),
        ),
      )
      .handle("resumeMonitor", ({ params }) =>
        mutation(
          monitors.repositoryOf(params.monitorId).pipe(
            Effect.flatMap(admin),
            Effect.flatMap((principal) => monitors.resume(params.monitorId, principal)),
          ),
        ),
      )
      .handle("removeMonitor", ({ params }) =>
        mutation(
          monitors.repositoryOf(params.monitorId).pipe(
            Effect.flatMap(admin),
            Effect.flatMap((principal) =>
              monitors.remove(params.monitorId, principal).pipe(Effect.as(ok)),
            ),
          ),
        ),
      );
  }),
).pipe(Layer.provide(authenticatedAuthLayer));
