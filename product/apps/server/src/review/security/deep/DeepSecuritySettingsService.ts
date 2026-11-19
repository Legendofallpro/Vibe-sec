import * as C from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as Settings from "../../ReviewSettingsService.ts";
import {
  resolveDeepSecuritySettings,
  type DeepSecuritySettings,
} from "./DeepSecurityHttpAdapter.ts";
import { deepSecurityUnmetRequirements, qualification } from "./DeepSecurityQualification.ts";
import { deepSecurityServiceIdentity } from "./DeepSecurityServiceIdentity.ts";

/** Where the service token lives in the credential store. The saved row only names this. */
const CREDENTIAL_REF = C.ConnectionId.make("deep-security-service");

const StoredSettings = Schema.Struct({
  enabled: Schema.Boolean,
  baseUrl: Schema.NullOr(Schema.String),
  credentialRef: Schema.Literal(CREDENTIAL_REF),
});
type StoredSettings = typeof StoredSettings.Type;
const decodeStored = Schema.decodeUnknownOption(Schema.fromJsonString(StoredSettings));
const encodeStored = Schema.encodeSync(Schema.fromJsonString(StoredSettings));

const invalid = (message: string) =>
  new C.ReviewError({ code: "CONFIGURATION_INVALID", message, field: null, retry: "none" });
const unavailable = () =>
  new C.ReviewError({
    code: "CONFIGURATION_PERSISTENCE",
    message: "Deep security settings could not be read or saved.",
    field: null,
    retry: "none",
  });

/** Owner-managed setting that turns deep security testing on. Off until explicitly enabled. */
export class DeepSecuritySettingsService extends Context.Service<
  DeepSecuritySettingsService,
  {
    /** Never includes the token. */
    readonly status: () => Effect.Effect<C.DeepSecuritySettingsStatus, C.ReviewError>;
    readonly save: (
      edit: C.DeepSecuritySettingsEdit,
    ) => Effect.Effect<C.DeepSecuritySettingsStatus, C.ReviewError>;
    /**
     * The preview is unqualified: saved settings never resolve a runtime or read credentials.
     */
    readonly resolve: () => Effect.Effect<Option.Option<DeepSecuritySettings>>;
  }
>()("t3/review/security/deep/DeepSecuritySettingsService") {}

const validUrl = (baseUrl: string) =>
  Option.isSome(resolveDeepSecuritySettings({ enabled: true, baseUrl, apiToken: undefined }));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const access = yield* Settings.CredentialAccess;

  const load = Effect.gen(function* () {
    const rows = yield* sql<{
      body: string;
    }>`SELECT body FROM review_deep_security_settings WHERE id = 1`;
    if (rows[0] === undefined) return null;
    const decoded = decodeStored(rows[0].body);
    return Option.isSome(decoded) ? decoded.value : null;
  }).pipe(Effect.mapError(unavailable));

  const credentialState = Effect.gen(function* () {
    const credentials = yield* access.get();
    return yield* credentials.resolveExact(CREDENTIAL_REF);
  }).pipe(Effect.catch(() => Effect.succeed({ state: "unavailable" as const })));

  const requirementsFor = (
    baseUrl: string | null,
    credential: "none" | "stored" | "unavailable",
  ) => {
    const identity =
      baseUrl === null
        ? null
        : deepSecurityServiceIdentity({ baseUrl, provider: undefined, imageDigest: undefined });
    const endpoint =
      baseUrl === null
        ? "missing"
        : identity !== null && identity.endpointOrigin !== null
          ? "valid"
          : "invalid";
    return deepSecurityUnmetRequirements({
      endpoint,
      credential,
      // There is no saved model route in this preview, so identity.provider stays empty.
      modelRouteConfigured: identity !== null && identity.provider.length > 0,
      image: identity === null ? "unpinned" : identity.image.state,
    });
  };

  const statusOf = Effect.fnUntraced(function* (stored: StoredSettings | null) {
    if (stored === null)
      return {
        enabled: false,
        baseUrl: null,
        credential: "none" as const,
        ready: false,
        qualificationReason: qualification.reason,
        appliesOn: "restart" as const,
        unmetRequirements: requirementsFor(null, "none"),
      };
    const state = yield* credentialState;
    const credential =
      state.state === "present"
        ? ("stored" as const)
        : state.state === "absent"
          ? ("none" as const)
          : ("unavailable" as const);
    return {
      enabled: stored.enabled,
      baseUrl: stored.baseUrl,
      credential,
      ready: false,
      qualificationReason: qualification.reason,
      appliesOn: "restart" as const,
      unmetRequirements: requirementsFor(stored.baseUrl, credential),
    };
  });

  const status = Effect.fn("DeepSecuritySettings.status")(function* () {
    return yield* statusOf(yield* load);
  });

  const save = Effect.fn("DeepSecuritySettings.save")(function* (edit: C.DeepSecuritySettingsEdit) {
    const baseUrl = edit.baseUrl === null ? null : edit.baseUrl.trim();
    if (baseUrl !== null && !validUrl(baseUrl))
      return yield* invalid("Use a plain http or https base URL without credentials or a query.");
    if (edit.enabled && baseUrl === null)
      return yield* invalid("Enabling deep security testing needs a base URL.");
    if (edit.token !== undefined) {
      const credentials = yield* access.get();
      yield* edit.token === null
        ? credentials.remove(CREDENTIAL_REF)
        : credentials.put(CREDENTIAL_REF, edit.token);
    }
    const stored: StoredSettings = {
      enabled: edit.enabled,
      baseUrl,
      credentialRef: CREDENTIAL_REF,
    };
    yield* sql`INSERT INTO review_deep_security_settings (id, body) VALUES (1, ${encodeStored(stored)}) ON CONFLICT (id) DO UPDATE SET body = excluded.body`.pipe(
      Effect.mapError(unavailable),
    );
    return yield* statusOf(stored);
  });

  // Unqualified configurations never resolve credentials or construct a live worker.
  const resolve = () => Effect.succeed(Option.none<DeepSecuritySettings>());

  return DeepSecuritySettingsService.of({ status, save, resolve });
});

export const layer = Layer.effect(DeepSecuritySettingsService, make);
