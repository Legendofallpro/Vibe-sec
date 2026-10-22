import * as C from "../../../../packages/contracts/src/review/capabilities.ts";
import { ReviewError } from "../../../../packages/contracts/src/review/contracts.ts";
import { Effect, Schema } from "effect";
import * as Configuration from "./ReviewConfigurationStore.ts";
import * as Result from "./worker/VitestResult.ts";

const decodeConnection = Schema.decodeUnknownEffect(Configuration.ConnectionConfiguration, {
  onExcessProperty: "error",
});
const decodeKey = Schema.decodeUnknownEffect(C.CapabilityKey);

export const deriveKey = Effect.fn("ReviewCapabilityKey.deriveKey")(function* (
  connection: Configuration.ConnectionConfiguration,
  model: C.CapabilityKey["model"],
  role: C.CapabilityKey["role"],
) {
  const saved = yield* decodeConnection(connection).pipe(
    Effect.mapError(
      () =>
        new ReviewError({
          code: "CAPABILITY_INVALID",
          message: "The saved capability selection is invalid.",
          field: null,
          retry: "none",
        }),
    ),
  );
  const selection =
    saved.kind === "t3-provider"
      ? {
          protocol: "native",
          dialect: "t3-provider-v1",
          mode: saved.nativeContract,
          adapterVersion: saved.bridgeVersion,
        }
      : saved.kind === "openai-responses"
        ? {
            protocol: "responses",
            dialect: "responses-v1",
            mode: "direct-v1",
            adapterVersion: "review-responses-v1",
          }
        : saved.kind === "anthropic-messages"
          ? {
              protocol: "messages",
              dialect: "messages-v1",
              mode: "direct-v1",
              adapterVersion: "review-messages-v1",
            }
          : saved.kind === "chat-completions"
            ? saved.dialect === "openai-strict"
              ? {
                  protocol: "chat-completions",
                  dialect: saved.dialect,
                  mode: "strict-v1",
                  adapterVersion: "review-chat-strict-v1",
                }
              : saved.dialect === "deepseek-nonthinking-json-v1"
                ? {
                    protocol: "chat-completions",
                    dialect: saved.dialect,
                    mode: "nonthinking-v1",
                    adapterVersion: "review-deepseek-nonthinking-v1",
                  }
                : {
                    protocol: "chat-completions",
                    dialect: saved.dialect,
                    mode: "routed-strict-v1",
                    adapterVersion: "review-openrouter-strict-v1",
                  }
            : "nativeContract" in saved
              ? {
                  protocol: "native",
                  dialect: "native-trusted-host-v1",
                  mode: "native-trusted-host-v1",
                  adapterVersion: saved.launchBuilderVersion,
                }
              : {
                  protocol: "native",
                  dialect: "fixed-policy-v1",
                  mode: "fixed-policy-v1",
                  adapterVersion: "review-claude-fixed-policy-v1",
                };
  // The private digest retains every original policy/path/selection field, excluding display identity.
  const { id: _id, identity: _identity, label: _label, ...policy } = saved;
  return yield* decodeKey({
    connectionId: saved.id,
    configurationIdentity: saved.identity,
    ...selection,
    endpointDigest: "endpoint" in saved ? Result.digest(saved.endpoint) : null,
    optionsDigest: Result.digest(Result.canonicalJson({})),
    routingDigest:
      saved.kind === "chat-completions" && saved.dialect === "openrouter-strict-v1"
        ? Result.digest(Result.canonicalJson(saved.routing))
        : null,
    runtimePolicyDigest:
      saved.kind === "claude-native" || saved.kind === "t3-provider"
        ? Result.digest(Result.canonicalJson(policy))
        : null,
    model,
    role,
  }).pipe(
    Effect.mapError(
      () =>
        new ReviewError({
          code: "CAPABILITY_INVALID",
          message: "The saved capability selection is invalid.",
          field: null,
          retry: "none",
        }),
    ),
  );
});
export const keyDigest = (key: C.CapabilityKey): string => Result.digest(Result.canonicalJson(key));
export const declaration = (
  connection: Configuration.ConnectionConfiguration,
): {
  advertised: ReadonlyArray<C.CapabilityName>;
  limitations: ReadonlyArray<C.CapabilityLimitation>;
} => ({
  advertised: C.CapabilityName.literals.filter((name) =>
    connection.kind === "claude-native" || connection.kind === "t3-provider"
      ? name !== "per-http-request-accounting-v1"
      : name !== "native-dispatch-accounting-v1",
  ),
  limitations: C.CapabilityLimitation.literals.filter(
    (name) =>
      ["live-support-unverified", "remote-stop-unknown", "billing-unknown"].includes(name) ||
      (connection.kind === "claude-native" || connection.kind === "t3-provider"
        ? [
            "native-runtime-unverified",
            "native-internal-requests-unknown",
            "native-runtime-disabled",
          ].includes(name)
        : name === "provider-retention-unknown"),
  ),
});
