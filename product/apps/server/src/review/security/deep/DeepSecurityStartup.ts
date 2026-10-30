import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { FetchHttpClient } from "effect/unstable/http";
import type * as HttpClient from "effect/unstable/http/HttpClient";
import * as Containers from "../../worker/ContainerController.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";
import * as Adapter from "./DeepSecurityHttpAdapter.ts";
import * as SettingsService from "./DeepSecuritySettingsService.ts";
import * as Worker from "./DeepSecurityWorker.ts";

/**
 * Review composition for deep security testing. The owner's saved setting is read once; only
 * when it is enabled with a valid url is the HTTP worker built and restart recovery run.
 * Otherwise the disabled worker is provided, nothing runs and no request is ever made.
 * The settings service and attempt store are always available for the read-only API.
 */
export const makeLayer = (client: Layer.Layer<HttpClient.HttpClient>) => {
  const worker = Layer.unwrap(
    Effect.gen(function* () {
      const settings = yield* SettingsService.DeepSecuritySettingsService;
      const resolved = yield* settings.resolve();
      if (Option.isNone(resolved)) return Worker.disabledLayer;
      const live = Adapter.layer.pipe(
        Layer.provide(client),
        Layer.provide(Layer.succeed(Adapter.DeepSecurityConfig, resolved)),
      );
      // Recovery shares the one worker built above, so it cannot start a second adapter.
      return Layer.merge(live, Adapter.recoveryLayer.pipe(Layer.provide(live)));
    }),
  );
  return Layer.mergeAll(
    worker.pipe(Layer.provide(SettingsService.layer)),
    SettingsService.layer,
  ).pipe(Layer.provideMerge(Store.layer), Layer.provide(Containers.capacityLayer));
};

export const layer = makeLayer(FetchHttpClient.layer);
