import * as Layer from "effect/Layer";
import type * as HttpClient from "effect/unstable/http/HttpClient";
import * as Capacity from "./DeepSecurityCapacity.ts";
import * as Store from "./DeepSecurityAttemptStore.ts";
import * as SettingsService from "./DeepSecuritySettingsService.ts";
import * as Worker from "./DeepSecurityWorker.ts";

/** The preview is unqualified. Startup restores local accounting without credentials or HTTP. */
export const makeLayer = (_client: Layer.Layer<HttpClient.HttpClient>) =>
  Layer.mergeAll(Worker.disabledLayer, SettingsService.layer, Store.layer, Capacity.layer);

export const layer = Layer.mergeAll(
  Worker.disabledLayer,
  SettingsService.layer,
  Store.layer,
  Capacity.layer,
);
