import * as InputPreparation from "./review/inputPreparation.ts";
import * as Targets from "./review/targets.ts";
import * as Capabilities from "./review/capabilities.ts";
import * as DeepSecurity from "./review/deepSecurity.ts";
import * as Security from "./review/security.ts";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaParser from "effect/SchemaParser";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as HttpApi from "effect/unstable/httpapi/HttpApi";
import * as HttpApiEndpoint from "effect/unstable/httpapi/HttpApiEndpoint";
import * as HttpApiGroup from "effect/unstable/httpapi/HttpApiGroup";
import * as HttpApiSchema from "effect/unstable/httpapi/HttpApiSchema";
import * as HttpApiMiddleware from "effect/unstable/httpapi/HttpApiMiddleware";
import * as HttpServerRespondable from "effect/unstable/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/unstable/http/HttpServerResponse";
import * as Review from "./review/contracts.ts";
import * as ReviewConfiguration from "./review/configuration.ts";
import * as Freshness from "./review/freshness.ts";
import * as PlainBaseline from "./review/plainBaseline.ts";
import * as Monitors from "./review/monitors.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

import {
  AuthAccessTokenResult,
  AuthBrowserSessionRequest,
  AuthBrowserSessionResult,
  AuthClientSession,
  AuthCreatePairingCredentialInput,
  AuthPairingCredentialResult,
  AuthPairingLink,
  AuthRevokeClientSessionInput,
  AuthRevokePairingLinkInput,
  AuthEnvironmentScope,
  AuthTokenExchangeRequest,
  AuthSessionState,
  AuthWebSocketTicketResult,
  ServerAuthSessionMethod,
} from "./auth.ts";
import {
  ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "./environment.ts";
import {
  DpopFailureReason,
  AuthSessionId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import {
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadDetailSnapshot,
  OrchestrationV2ThreadHistoryPage,
} from "./orchestrationV2.ts";
import { Project, ProjectMutation, ProjectSnapshot } from "./project.ts";
import {
  PullRequestDiffInput,
  PullRequestDiffResult,
  PullRequestOperationError,
  PullRequestUnavailableError,
} from "./pullRequest.ts";
import {
  RelayCloudEnvironmentHealthRequest,
  RelayCloudMintCredentialRequest,
  RelayEnvironmentConfigRequest,
  RelayEnvironmentHealthResponse,
  RelayEnvironmentLinkProof,
  RelayEnvironmentMintResponse,
  RelayLinkProofRequest,
} from "./relay.ts";

const OptionalBearerHeaders = Schema.Struct({
  authorization: Schema.optionalKey(Schema.String),
  dpop: Schema.optionalKey(Schema.String),
});

const OrchestrationProtocolHeaders = Schema.Struct({
  authorization: Schema.optionalKey(Schema.String),
  dpop: Schema.optionalKey(Schema.String),
  [ORCHESTRATION_PROTOCOL_HEADER]: Schema.Literal(ORCHESTRATION_PROTOCOL_VERSION_TEXT),
});

const OptionalDpopProofHeaders = Schema.Struct({
  dpop: Schema.optionalKey(Schema.String),
});

export const EnvironmentRequestInvalidReason = Schema.Literals([
  "invalid_scope",
  "scope_not_granted",
  "invalid_command",
  "invalid_history_cursor",
]);
export type EnvironmentRequestInvalidReason = typeof EnvironmentRequestInvalidReason.Type;

export const EnvironmentAuthInvalidReason = Schema.Literals([
  "missing_credential",
  "invalid_credential",
]);
export type EnvironmentAuthInvalidReason = typeof EnvironmentAuthInvalidReason.Type;

export const EnvironmentOperationForbiddenReason = Schema.Literals([
  "current_session_revoke_not_allowed",
]);
export type EnvironmentOperationForbiddenReason = typeof EnvironmentOperationForbiddenReason.Type;

export const EnvironmentInternalErrorReason = Schema.Literals([
  "bootstrap_validation_failed",
  "browser_session_issuance_failed",
  "browser_session_cookie_failed",
  "access_token_issuance_failed",
  "websocket_ticket_issuance_failed",
  "pairing_credential_issuance_failed",
  "pairing_links_load_failed",
  "pairing_link_revoke_failed",
  "client_sessions_load_failed",
  "client_session_revoke_failed",
  "project_snapshot_failed",
  "project_mutation_failed",
  "orchestration_snapshot_failed",
  "orchestration_thread_snapshot_failed",
  "orchestration_thread_bounded_snapshot_failed",
  "orchestration_thread_history_failed",
  "internal_error",
]);
export type EnvironmentInternalErrorReason = typeof EnvironmentInternalErrorReason.Type;

export class EnvironmentRequestInvalidError extends Schema.TaggedError<EnvironmentRequestInvalidError>()(
  "EnvironmentRequestInvalidError",
  {
    code: Schema.Literal("invalid_request"),
    reason: EnvironmentRequestInvalidReason,
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 400 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentRequestInvalidError)(this, { status: 400 });
  }

  override get message(): string {
    return `The environment rejected the request (${this.reason}).`;
  }
}

export class EnvironmentAuthInvalidError extends Schema.TaggedError<EnvironmentAuthInvalidError>()(
  "EnvironmentAuthInvalidError",
  {
    code: Schema.Literal("auth_invalid"),
    reason: EnvironmentAuthInvalidReason,
    // Older servers do not send a DPoP failure category.
    dpopFailureReason: Schema.optionalKey(DpopFailureReason),
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 401 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentAuthInvalidError)(this, { status: 401 });
  }

  override get message(): string {
    return `The environment rejected this client's credentials (${this.reason}).`;
  }
}

export class EnvironmentScopeRequiredError extends Schema.TaggedError<EnvironmentScopeRequiredError>()(
  "EnvironmentScopeRequiredError",
  {
    code: Schema.Literal("insufficient_scope"),
    requiredScope: AuthEnvironmentScope,
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 403 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentScopeRequiredError)(this, { status: 403 });
  }

  override get message(): string {
    return `This request needs the ${this.requiredScope} scope, which this client does not have.`;
  }
}

export class EnvironmentOperationForbiddenError extends Schema.TaggedError<EnvironmentOperationForbiddenError>()(
  "EnvironmentOperationForbiddenError",
  {
    code: Schema.Literal("operation_forbidden"),
    reason: EnvironmentOperationForbiddenReason,
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 403 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentOperationForbiddenError)(this, { status: 403 });
  }

  override get message(): string {
    return `The environment refused this operation (${this.reason}).`;
  }
}

export class EnvironmentInternalError extends Schema.TaggedError<EnvironmentInternalError>()(
  "EnvironmentInternalError",
  {
    code: Schema.Literal("internal_error"),
    reason: EnvironmentInternalErrorReason,
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 500 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentInternalError)(this, { status: 500 });
  }

  override get message(): string {
    return `The environment failed to answer this request (${this.reason}).`;
  }
}

export const EnvironmentResourceNotFoundReason = Schema.Literals(["thread_not_found"]);
export type EnvironmentResourceNotFoundReason = typeof EnvironmentResourceNotFoundReason.Type;

export class EnvironmentResourceNotFoundError extends Schema.TaggedError<EnvironmentResourceNotFoundError>()(
  "EnvironmentResourceNotFoundError",
  {
    code: Schema.Literal("not_found"),
    reason: EnvironmentResourceNotFoundReason,
    traceId: TrimmedNonEmptyString,
  },
  { httpApiStatus: 404 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentResourceNotFoundError)(this, { status: 404 });
  }

  override get message(): string {
    return `The environment could not find what this request named (${this.reason}).`;
  }
}

export const EnvironmentHttpCommonError = Schema.Union([
  EnvironmentRequestInvalidError,
  EnvironmentAuthInvalidError,
  EnvironmentScopeRequiredError,
  EnvironmentOperationForbiddenError,
  EnvironmentResourceNotFoundError,
  EnvironmentInternalError,
]);
export type EnvironmentHttpCommonError = typeof EnvironmentHttpCommonError.Type;

const EnvironmentAuthenticationErrors = [
  EnvironmentAuthInvalidError,
  EnvironmentInternalError,
] as const;

export class EnvironmentHttpBadRequestError extends Schema.TaggedError<EnvironmentHttpBadRequestError>()(
  "EnvironmentHttpBadRequestError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentHttpBadRequestError)(this, { status: 400 });
  }
}

export class EnvironmentHttpUnauthorizedError extends Schema.TaggedError<EnvironmentHttpUnauthorizedError>()(
  "EnvironmentHttpUnauthorizedError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 401 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentHttpUnauthorizedError)(this, { status: 401 });
  }
}

export class EnvironmentHttpForbiddenError extends Schema.TaggedError<EnvironmentHttpForbiddenError>()(
  "EnvironmentHttpForbiddenError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 403 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentHttpForbiddenError)(this, { status: 403 });
  }
}

export class EnvironmentHttpInternalServerError extends Schema.TaggedError<EnvironmentHttpInternalServerError>()(
  "EnvironmentHttpInternalServerError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 500 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentHttpInternalServerError)(this, { status: 500 });
  }
}

export class EnvironmentHttpConflictError extends Schema.TaggedError<EnvironmentHttpConflictError>()(
  "EnvironmentHttpConflictError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 409 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentHttpConflictError)(this, { status: 409 });
  }
}

export class EnvironmentCloudEndpointUnavailableError extends Schema.TaggedError<EnvironmentCloudEndpointUnavailableError>()(
  "EnvironmentCloudEndpointUnavailableError",
  {
    message: Schema.String,
    endpointRuntimeStatus: Schema.Unknown,
  },
  { httpApiStatus: 503 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentCloudEndpointUnavailableError)(this, {
      status: 503,
    });
  }
}
const EnvironmentSessionCreationErrors = [
  EnvironmentAuthInvalidError,
  EnvironmentInternalError,
] as const;
const EnvironmentTokenExchangeErrors = [
  EnvironmentRequestInvalidError,
  EnvironmentAuthInvalidError,
  EnvironmentInternalError,
] as const;
const EnvironmentScopedOperationErrors = [
  EnvironmentScopeRequiredError,
  EnvironmentInternalError,
] as const;
const EnvironmentPairingCredentialErrors = [
  EnvironmentRequestInvalidError,
  ...EnvironmentScopedOperationErrors,
] as const;
const EnvironmentSessionRevokeErrors = [
  EnvironmentScopeRequiredError,
  EnvironmentOperationForbiddenError,
  EnvironmentInternalError,
] as const;
const EnvironmentProjectSnapshotErrors = [
  EnvironmentScopeRequiredError,
  EnvironmentInternalError,
] as const;
const EnvironmentOrchestrationSnapshotErrors = [
  EnvironmentScopeRequiredError,
  EnvironmentInternalError,
] as const;
const EnvironmentOrchestrationThreadSnapshotErrors = [
  EnvironmentScopeRequiredError,
  EnvironmentResourceNotFoundError,
  EnvironmentInternalError,
] as const;
const EnvironmentProjectMutationErrors = [
  EnvironmentRequestInvalidError,
  EnvironmentScopeRequiredError,
  EnvironmentInternalError,
] as const;

export interface EnvironmentSessionPrincipalShape {
  readonly sessionId: AuthSessionId;
  readonly subject: string;
  readonly method: ServerAuthSessionMethod;
  readonly scopes: ReadonlySet<AuthEnvironmentScope>;
  readonly proofKeyThumbprint?: string;
  readonly expiresAt?: DateTime.DateTime;
}

export class EnvironmentAuthenticatedPrincipal extends Context.Service<
  EnvironmentAuthenticatedPrincipal,
  EnvironmentSessionPrincipalShape
>()("@t3tools/contracts/environmentHttp/EnvironmentAuthenticatedPrincipal") {}

export class EnvironmentAuthenticatedAuth extends HttpApiMiddleware.Service<
  EnvironmentAuthenticatedAuth,
  { provides: EnvironmentAuthenticatedPrincipal }
>()("EnvironmentAuthenticatedAuth", {
  error: EnvironmentAuthenticationErrors,
}) {}

const EnvironmentHttpCloudErrors = [
  EnvironmentHttpBadRequestError,
  EnvironmentHttpUnauthorizedError,
  EnvironmentHttpForbiddenError,
  EnvironmentHttpConflictError,
  EnvironmentHttpInternalServerError,
  EnvironmentScopeRequiredError,
] as const;

export const EnvironmentCloudRelayConfigResult = Schema.Struct({
  ok: Schema.Boolean,
  endpointRuntimeStatus: Schema.Unknown,
});
export type EnvironmentCloudRelayConfigResult = typeof EnvironmentCloudRelayConfigResult.Type;

export const EnvironmentCloudLinkStateResult = Schema.Struct({
  linked: Schema.Boolean,
  cloudUserId: Schema.NullOr(Schema.String),
  relayUrl: Schema.NullOr(Schema.String),
  relayIssuer: Schema.NullOr(Schema.String),
  // A managed Cloudflare tunnel is provisioned for this link. False for a
  // publish-only link (activity publishing without a relay-managed tunnel), so
  // clients can present the two capabilities as independent settings.
  // Optional so newer clients tolerate older environment servers.
  managedTunnelActive: Schema.optional(Schema.Boolean),
  publishAgentActivity: Schema.Boolean,
});
export type EnvironmentCloudLinkStateResult = typeof EnvironmentCloudLinkStateResult.Type;

export const EnvironmentCloudPreferencesRequest = Schema.Struct({
  publishAgentActivity: Schema.Boolean,
});
export type EnvironmentCloudPreferencesRequest = typeof EnvironmentCloudPreferencesRequest.Type;

export const AuthPairingLinkRevokeResult = Schema.Struct({
  revoked: Schema.Boolean,
});
export type AuthPairingLinkRevokeResult = typeof AuthPairingLinkRevokeResult.Type;

export const AuthClientSessionRevokeResult = Schema.Struct({
  revoked: Schema.Boolean,
});
export type AuthClientSessionRevokeResult = typeof AuthClientSessionRevokeResult.Type;

export const AuthOtherClientSessionsRevokeResult = Schema.Struct({
  revokedCount: Schema.Number,
});
export type AuthOtherClientSessionsRevokeResult = typeof AuthOtherClientSessionsRevokeResult.Type;

class EnvironmentMetadataHttpApi extends HttpApiGroup.make("metadata").add(
  HttpApiEndpoint.get("descriptor", "/.well-known/t3/environment", {
    success: ExecutionEnvironmentDescriptor,
  }),
) {}

class EnvironmentAuthHttpApi extends HttpApiGroup.make("auth")
  .add(
    HttpApiEndpoint.get("session", "/api/auth/session", {
      headers: OptionalBearerHeaders,
      success: AuthSessionState,
      error: [EnvironmentInternalError],
    }),
  )
  .add(
    HttpApiEndpoint.post("browserSession", "/api/auth/browser-session", {
      payload: AuthBrowserSessionRequest,
      success: AuthBrowserSessionResult,
      error: EnvironmentSessionCreationErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("token", "/oauth/token", {
      headers: OptionalDpopProofHeaders,
      payload: AuthTokenExchangeRequest,
      success: AuthAccessTokenResult,
      error: EnvironmentTokenExchangeErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("webSocketTicket", "/api/auth/websocket-ticket", {
      headers: OptionalBearerHeaders,
      success: AuthWebSocketTicketResult,
      error: [EnvironmentInternalError],
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("pairingCredential", "/api/auth/pairing-token", {
      headers: OptionalBearerHeaders,
      payload: AuthCreatePairingCredentialInput,
      success: AuthPairingCredentialResult,
      error: EnvironmentPairingCredentialErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("pairingLinks", "/api/auth/pairing-links", {
      headers: OptionalBearerHeaders,
      success: Schema.Array(AuthPairingLink),
      error: EnvironmentScopedOperationErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("revokePairingLink", "/api/auth/pairing-links/revoke", {
      headers: OptionalBearerHeaders,
      payload: AuthRevokePairingLinkInput,
      success: AuthPairingLinkRevokeResult,
      error: EnvironmentScopedOperationErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("clients", "/api/auth/clients", {
      headers: OptionalBearerHeaders,
      success: Schema.Array(AuthClientSession),
      error: EnvironmentScopedOperationErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("revokeClient", "/api/auth/clients/revoke", {
      headers: OptionalBearerHeaders,
      payload: AuthRevokeClientSessionInput,
      success: AuthClientSessionRevokeResult,
      error: EnvironmentSessionRevokeErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("revokeOtherClients", "/api/auth/clients/revoke-others", {
      headers: OptionalBearerHeaders,
      success: AuthOtherClientSessionsRevokeResult,
      error: EnvironmentScopedOperationErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  ) {}

const EnvironmentOrchestrationThreadSnapshotParams = Schema.Struct({
  threadId: ThreadId,
});

const EnvironmentOrchestrationThreadHistoryQuery = Schema.Struct({
  cursor: TrimmedNonEmptyString,
});

const EnvironmentOrchestrationThreadHistoryErrors = [
  EnvironmentRequestInvalidError,
  EnvironmentScopeRequiredError,
  EnvironmentResourceNotFoundError,
  EnvironmentInternalError,
] as const;

class EnvironmentOrchestrationHttpApi extends HttpApiGroup.make("orchestration")
  .add(
    HttpApiEndpoint.get("shellSnapshot", "/api/orchestration/shell", {
      headers: OrchestrationProtocolHeaders,
      success: OrchestrationV2ShellSnapshot,
      error: EnvironmentOrchestrationSnapshotErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("threadSnapshot", "/api/orchestration/threads/:threadId", {
      headers: OrchestrationProtocolHeaders,
      params: EnvironmentOrchestrationThreadSnapshotParams,
      success: OrchestrationV2ThreadDetailSnapshot,
      error: EnvironmentOrchestrationThreadSnapshotErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("threadBoundedSnapshot", "/api/orchestration/threads/:threadId/bounded", {
      headers: OrchestrationProtocolHeaders,
      params: EnvironmentOrchestrationThreadSnapshotParams,
      success: OrchestrationV2ThreadBoundedSnapshot,
      error: EnvironmentOrchestrationThreadSnapshotErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("threadHistoryPage", "/api/orchestration/threads/:threadId/history", {
      headers: OrchestrationProtocolHeaders,
      params: EnvironmentOrchestrationThreadSnapshotParams,
      query: EnvironmentOrchestrationThreadHistoryQuery,
      success: OrchestrationV2ThreadHistoryPage,
      error: EnvironmentOrchestrationThreadHistoryErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  ) {}

class EnvironmentProjectsHttpApi extends HttpApiGroup.make("projects")
  .add(
    HttpApiEndpoint.get("snapshot", "/api/projects", {
      headers: OptionalBearerHeaders,
      success: ProjectSnapshot,
      error: EnvironmentProjectSnapshotErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("mutate", "/api/projects/mutate", {
      headers: OptionalBearerHeaders,
      payload: ProjectMutation,
      success: Project,
      error: EnvironmentProjectMutationErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  ) {}

/** Large, compressible pull-request payloads travel over HTTP rather than the RPC socket. */
class EnvironmentPullRequestsHttpApi extends HttpApiGroup.make("pullRequests").add(
  HttpApiEndpoint.post("diff", "/api/pull-requests/diff", {
    headers: OptionalBearerHeaders,
    payload: PullRequestDiffInput,
    success: PullRequestDiffResult,
    error: [
      PullRequestUnavailableError,
      PullRequestOperationError,
      EnvironmentAuthInvalidError,
      EnvironmentScopeRequiredError,
      EnvironmentInternalError,
    ],
  }).middleware(EnvironmentAuthenticatedAuth),
) {}

class EnvironmentConnectHttpApi extends HttpApiGroup.make("connect")
  .add(
    HttpApiEndpoint.post("linkProof", "/api/connect/link-proof", {
      headers: OptionalBearerHeaders,
      payload: RelayLinkProofRequest,
      success: RelayEnvironmentLinkProof,
      error: EnvironmentHttpCloudErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("relayConfig", "/api/connect/relay-config", {
      headers: OptionalBearerHeaders,
      payload: RelayEnvironmentConfigRequest,
      success: EnvironmentCloudRelayConfigResult,
      error: [...EnvironmentHttpCloudErrors, EnvironmentCloudEndpointUnavailableError],
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.get("linkState", "/api/connect/link-state", {
      headers: OptionalBearerHeaders,
      success: EnvironmentCloudLinkStateResult,
      error: EnvironmentHttpCloudErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("unlink", "/api/connect/unlink", {
      headers: OptionalBearerHeaders,
      success: EnvironmentCloudRelayConfigResult,
      error: EnvironmentHttpCloudErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("preferences", "/api/connect/preferences", {
      headers: OptionalBearerHeaders,
      payload: EnvironmentCloudPreferencesRequest,
      success: EnvironmentCloudLinkStateResult,
      error: EnvironmentHttpCloudErrors,
    }).middleware(EnvironmentAuthenticatedAuth),
  )
  .add(
    HttpApiEndpoint.post("health", "/api/t3-connect/health", {
      payload: RelayCloudEnvironmentHealthRequest,
      success: RelayEnvironmentHealthResponse,
      error: EnvironmentHttpCloudErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("mintCredential", "/api/connect/mint-credential", {
      payload: RelayCloudMintCredentialRequest,
      success: RelayEnvironmentMintResponse,
      error: EnvironmentHttpCloudErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("t3MintCredential", "/api/t3-connect/mint-credential", {
      payload: RelayCloudMintCredentialRequest,
      success: RelayEnvironmentMintResponse,
      error: EnvironmentHttpCloudErrors,
    }),
  ) {}

/** Owner commands may contain transient secrets/private paths; none are public settings DTOs. */
const trustedNativeReviewConnectionCommand = Schema.Struct({
  kind: Schema.Literal("claude-native"),
  nativeContract: Review.NativeContract,
  providerInstanceId: ProviderInstanceId,
  expectedRuntimeVersion: Review.NativeRuntimeVersion,
  label: ReviewConfiguration.ReviewTokenInput.fields.label,
});
const deepSeekReviewConnectionCommand = Schema.Struct({
  kind: Schema.Literal("chat-completions"),
  dialect: Schema.Literal("deepseek-nonthinking-json-v1"),
  label: ReviewConfiguration.ReviewTokenInput.fields.label,
  endpoint: Schema.Literal("https://api.deepseek.com/beta/chat/completions"),
});
const openRouterReviewConnectionCommand = Schema.Struct({
  kind: Schema.Literal("chat-completions"),
  dialect: Schema.Literal("openrouter-strict-v1"),
  label: ReviewConfiguration.ReviewTokenInput.fields.label,
  endpoint: Schema.Literal("https://openrouter.ai/api/v1/chat/completions"),
  routing: ReviewConfiguration.OpenRouterRouting,
});
const historicalReviewConnectionCommand = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("chat-completions"),
    dialect: Schema.Literal("openai-strict"),
    label: Schema.String,
    endpoint: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("anthropic-messages"),
    label: Schema.String,
    endpoint: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("openai-responses"),
    label: Schema.String,
    endpoint: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("claude-native"),
    label: Schema.String,
    executable: Schema.String,
    home: Schema.String,
    runtimeVersion: Schema.String,
    executableDigest: Schema.String,
  }),
]);
const reviewConnectionCommandShape = Schema.Union([
  ReviewConfiguration.T3ProviderReviewConnectionCommand,
  trustedNativeReviewConnectionCommand,
  deepSeekReviewConnectionCommand,
  openRouterReviewConnectionCommand,
  historicalReviewConnectionCommand,
]);
const decodeTrustedNativeReviewConnectionCommand = SchemaParser.decodeUnknownEffect(
  trustedNativeReviewConnectionCommand,
);
const decodeT3ProviderReviewConnectionCommand = SchemaParser.decodeUnknownEffect(
  ReviewConfiguration.T3ProviderReviewConnectionCommand,
);
const decodeOpenRouterReviewConnectionCommand = SchemaParser.decodeUnknownEffect(
  openRouterReviewConnectionCommand,
);
const decodeDeepSeekReviewConnectionCommand = SchemaParser.decodeUnknownEffect(
  deepSeekReviewConnectionCommand,
);
const decodeHistoricalReviewConnectionCommand = SchemaParser.decodeUnknownEffect(
  historicalReviewConnectionCommand,
);
export const ReviewConnectionCommand = Schema.Unknown.pipe(
  Schema.decodeTo(
    reviewConnectionCommandShape,
    SchemaTransformation.transformEffect<typeof reviewConnectionCommandShape.Encoded, unknown>({
      // Select from raw input before a historical branch can erase an explicit contract.
      decode: (input, options) =>
        typeof input === "object" &&
        input !== null &&
        "kind" in input &&
        input.kind === "t3-provider"
          ? decodeT3ProviderReviewConnectionCommand(input, {
              ...options,
              onExcessProperty: "error",
            })
          : typeof input === "object" && input !== null && "nativeContract" in input
            ? decodeTrustedNativeReviewConnectionCommand(input, {
                ...options,
                onExcessProperty: "error",
              })
            : typeof input === "object" &&
                input !== null &&
                "kind" in input &&
                input.kind === "chat-completions" &&
                "dialect" in input &&
                input.dialect === "openrouter-strict-v1"
              ? decodeOpenRouterReviewConnectionCommand(input, {
                  ...options,
                  onExcessProperty: "error",
                })
              : typeof input === "object" &&
                  input !== null &&
                  "kind" in input &&
                  input.kind === "chat-completions" &&
                  "dialect" in input &&
                  input.dialect === "deepseek-nonthinking-json-v1"
                ? decodeDeepSeekReviewConnectionCommand(input, {
                    ...options,
                    onExcessProperty: "error",
                  })
                : decodeHistoricalReviewConnectionCommand(input, options),
      encode: (value) => Effect.succeed(value),
    }),
  ),
);
export type ReviewConnectionCommand = typeof ReviewConnectionCommand.Type;
export const LegacyReviewExecutionCommand = Schema.Struct({
  runtime: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        imageId: Schema.String,
        dockerPath: Schema.String,
        dockerHost: Schema.String,
      }),
    ),
  ),
  preparation: Schema.optional(
    Schema.Struct({ registry: Schema.String, commands: Schema.Array(Schema.Array(Schema.String)) }),
  ),
  scripts: Schema.optional(Schema.Literal(false)),
});
const strictReviewSchema = <
  S extends Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never },
>(
  schema: S,
) =>
  Schema.Unknown.pipe(
    Schema.decodeTo(
      schema,
      SchemaTransformation.transformEffect<S["Encoded"], unknown>({
        decode: SchemaParser.decodeUnknownEffect(schema, { onExcessProperty: "error" }),
        encode: (value) => Effect.succeed(value),
      }),
    ),
  );
export const ReviewExecutionCommandV2 = Schema.Struct({
  ...LegacyReviewExecutionCommand.fields,
  schemaVersion: Schema.Literal(2),
  secretPreparation: InputPreparation.SecretPreparationSelectionV1,
});
export type LegacyReviewExecutionCommand = typeof LegacyReviewExecutionCommand.Type;
export type ReviewExecutionCommandV2 = typeof ReviewExecutionCommandV2.Type;
export const ReviewExecutionCommand = strictReviewSchema(
  Schema.Union([ReviewExecutionCommandV2, LegacyReviewExecutionCommand]),
);
export const ReviewSettingsQuery = strictReviewSchema(
  Schema.Struct({
    projection: Schema.optionalKey(Schema.Literals(["legacy", "secret-preparation-v1"])),
  }),
);
const reviewSettingsResponse = strictReviewSchema(
  Schema.Union([InputPreparation.PublicReviewSettingsV2, ReviewConfiguration.PublicReviewSettings]),
);
export type ReviewExecutionCommand = typeof ReviewExecutionCommand.Type;
export const ReviewPreparationInput = Schema.Struct({
  repositoryId: ReviewConfiguration.ReviewConfigurationId,
  input: Review.ReviewInput.members[0],
  sourceIds: Schema.Array(ReviewConfiguration.ReviewConfigurationId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(64),
  ),
});
export type ReviewPreparationInput = typeof ReviewPreparationInput.Type;
export const PreparedReviewRequirements = Schema.Struct({
  input: Review.ReviewInput.members[0],
  requirements: Schema.Array(Review.RequirementRef),
});
export type PreparedReviewRequirements = typeof PreparedReviewRequirements.Type;
export const PublicReviewArtifact = Schema.Struct({
  id: Review.ArtifactId,
  reviewId: Schema.NullOr(Review.ReviewId),
  snapshotId: Review.SnapshotId,
  kind: Schema.String,
  content: Review.JsonObject,
  digest: Schema.String,
});
export type PublicReviewArtifact = typeof PublicReviewArtifact.Type;
export const ReviewExport = Schema.Struct({
  format: Schema.Literals(["json", "markdown"]),
  mediaType: Schema.String,
  filename: Schema.String,
  content: Schema.String,
});
export type ReviewExport = typeof ReviewExport.Type;
export const ReviewHttpField = Schema.Literals([
  "input",
  "repositoryId",
  "profileId",
  "profileVersion",
  "limits",
  "requirements",
  "sourceIds",
  "reason",
  "cursor",
  "limit",
  "afterSequence",
  "format",
  "idempotencyKey",
  "connection",
  "executionId",
  "projectId",
  "path",
  "secret",
  "grants",
  "ttlMs",
  "capture",
  "storage",
  "secretPreparation",
]);
export type ReviewHttpField = typeof ReviewHttpField.Type;
export const ReviewHttpLocator = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("field"), field: ReviewHttpField }),
  Schema.Struct({ kind: Schema.Literal("task"), taskId: Review.TaskId }),
]);
export type ReviewHttpLocator = typeof ReviewHttpLocator.Type;
const reviewErrorFields = {
  code: Schema.String,
  message: Schema.String,
  retry: Review.ReviewError.fields.retry,
  locator: Schema.NullOr(ReviewHttpLocator),
};
export class ReviewHttpError extends Schema.TaggedError<ReviewHttpError>()(
  "ReviewHttpError",
  reviewErrorFields,
  { httpApiStatus: 400 },
) {}
export class ReviewHttpForbiddenError extends Schema.TaggedError<ReviewHttpForbiddenError>()(
  "ReviewHttpForbiddenError",
  reviewErrorFields,
  { httpApiStatus: 403 },
) {}
const reviewErrors = [ReviewHttpError, ReviewHttpForbiddenError] as const;
const reviewParams = Schema.Struct({ reviewId: Review.ReviewId });
const identityParams = Schema.Struct({ id: ReviewConfiguration.ReviewConfigurationId });
const reviewEndpointOptions = { headers: OptionalBearerHeaders, error: reviewErrors };
const successVoid = Schema.Struct({ ok: Schema.Literal(true) });
class EnvironmentReviewsHttpApi extends HttpApiGroup.make("reviews")
  .add(
    HttpApiEndpoint.post("create", "/api/v1/reviews", {
      ...reviewEndpointOptions,
      payload: Schema.Struct({
        input: Review.CreateReviewInput,
        idempotencyKey: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
      }),
      success: Review.ReviewJob,
    }),
  )
  .add(
    HttpApiEndpoint.get("list", "/api/v1/reviews", {
      ...reviewEndpointOptions,
      query: Schema.Struct({
        cursor: Schema.optionalKey(Schema.String),
        limit: Schema.optionalKey(Schema.NumberFromString),
      }),
      success: Review.ReviewPageResult,
    }),
  )
  .add(
    HttpApiEndpoint.post("prepare", "/api/v1/reviews/requirements/prepare", {
      ...reviewEndpointOptions,
      payload: ReviewPreparationInput,
      success: PreparedReviewRequirements,
    }),
  )
  .add(
    HttpApiEndpoint.get("inspect", "/api/v1/reviews/:reviewId", {
      ...reviewEndpointOptions,
      params: reviewParams,
      success: Review.ReviewJob,
    }),
  )
  .add(
    HttpApiEndpoint.get("secretPreparation", "/api/v1/reviews/:reviewId/secret-preparation", {
      ...reviewEndpointOptions,
      params: reviewParams,
      success: InputPreparation.SecretPreparationSummaryV1,
    }),
  )
  .add(
    HttpApiEndpoint.get("findings", "/api/v1/reviews/:reviewId/findings", {
      ...reviewEndpointOptions,
      params: reviewParams,
      success: Schema.Array(Freshness.ReviewFinding),
    }),
  )
  .add(
    HttpApiEndpoint.post("startPlainBaseline", "/api/v1/reviews/:reviewId/plain-baseline", {
      ...reviewEndpointOptions,
      params: reviewParams,
      success: PlainBaseline.PlainBaseline,
    }),
  )
  .add(
    HttpApiEndpoint.get("plainBaseline", "/api/v1/reviews/:reviewId/plain-baseline", {
      ...reviewEndpointOptions,
      params: reviewParams,
      success: Schema.NullOr(PlainBaseline.PlainBaseline),
    }),
  )
  .add(
    HttpApiEndpoint.get("coverage", "/api/v1/reviews/:reviewId/coverage", {
      ...reviewEndpointOptions,
      params: reviewParams,
      success: Security.SecurityCoverageView,
    }),
  )
  .add(
    HttpApiEndpoint.get("findingViews", "/api/v1/review-findings", {
      ...reviewEndpointOptions,
      query: Schema.Struct({ repositoryId: Schema.String }),
      success: Schema.Array(Freshness.FindingView),
    }),
  )
  .add(
    HttpApiEndpoint.get("events", "/api/v1/reviews/:reviewId/events", {
      ...reviewEndpointOptions,
      headers: Schema.Struct({
        ...OptionalBearerHeaders.fields,
        "last-event-id": Schema.optionalKey(Schema.String),
      }),
      params: reviewParams,
      query: Schema.Struct({ afterSequence: Schema.optionalKey(Schema.NumberFromString) }),
      success: HttpApiSchema.StreamSse({
        events: Schema.Struct({
          id: Schema.String,
          event: Schema.Literal("review"),
          data: Schema.fromJsonString(Review.ReviewEvent),
        }),
        error: Schema.Union(reviewErrors),
      }),
    }),
  )
  .add(
    HttpApiEndpoint.get("replay", "/api/v1/reviews/:reviewId/events/replay", {
      ...reviewEndpointOptions,
      params: reviewParams,
      query: Schema.Struct({ afterSequence: Schema.optionalKey(Schema.NumberFromString) }),
      success: Schema.Array(Review.ReviewEvent),
    }),
  )
  .add(
    HttpApiEndpoint.get("evidence", "/api/v1/reviews/:reviewId/evidence/:artifactId", {
      ...reviewEndpointOptions,
      params: Schema.Struct({ ...reviewParams.fields, artifactId: Review.ArtifactId }),
      success: PublicReviewArtifact,
    }),
  )
  .add(
    HttpApiEndpoint.post("cancel", "/api/v1/reviews/:reviewId/cancel", {
      ...reviewEndpointOptions,
      params: reviewParams,
      payload: Schema.Struct({ reason: Schema.String }),
      success: Review.ReviewJob,
    }),
  )
  .add(
    HttpApiEndpoint.get("export", "/api/v1/reviews/:reviewId/export", {
      ...reviewEndpointOptions,
      params: reviewParams,
      query: strictReviewSchema(
        Schema.Struct({
          format: Schema.Literals(["json", "markdown"]),
          projection: Schema.optionalKey(Schema.Literals(["original", "prepared-view-v1"])),
        }),
      ),
      success: ReviewExport,
    }),
  )
  .add(
    HttpApiEndpoint.get("settings", "/api/reviews/settings/status", {
      ...reviewEndpointOptions,
      query: ReviewSettingsQuery,
      success: reviewSettingsResponse,
    }),
  )
  .add(
    HttpApiEndpoint.get(
      "connectionCapabilities",
      "/api/reviews/settings/connections/:id/capabilities",
      {
        ...reviewEndpointOptions,
        params: identityParams,
        query: Capabilities.CapabilityInspectionQuery,
        success: Capabilities.PublicCapabilityInspection,
      },
    ),
  )
  .add(
    HttpApiEndpoint.post("saveConnection", "/api/reviews/settings/connections", {
      ...reviewEndpointOptions,
      payload: Schema.Struct({
        connection: ReviewConnectionCommand,
        secret: Schema.optional(Schema.String),
      }),
      success: ReviewConfiguration.PublicReviewConnection,
    }),
  )
  .add(
    HttpApiEndpoint.post("putCredential", "/api/reviews/settings/connections/:id/credential", {
      ...reviewEndpointOptions,
      params: identityParams,
      payload: Schema.Struct({ secret: Schema.String }),
      success: ReviewConfiguration.PublicReviewConnection,
    }),
  )
  .add(
    HttpApiEndpoint.post(
      "removeCredential",
      "/api/reviews/settings/connections/:id/remove-credential",
      { ...reviewEndpointOptions, params: identityParams, success: successVoid },
    ),
  )
  .add(
    HttpApiEndpoint.post("retireConnection", "/api/reviews/settings/connections/:id/retire", {
      ...reviewEndpointOptions,
      params: identityParams,
      success: successVoid,
    }),
  )
  .add(
    HttpApiEndpoint.post("saveExecution", "/api/reviews/settings/execution", {
      ...reviewEndpointOptions,
      payload: ReviewExecutionCommand,
      success: Schema.Struct({ id: ReviewConfiguration.ReviewConfigurationId }),
    }),
  )
  .add(
    HttpApiEndpoint.post("retireExecution", "/api/reviews/settings/execution/:id/retire", {
      ...reviewEndpointOptions,
      params: identityParams,
      success: successVoid,
    }),
  )
  .add(
    HttpApiEndpoint.post("saveProfile", "/api/reviews/settings/profiles", {
      ...reviewEndpointOptions,
      payload: ReviewConfiguration.ReviewProfileEdit,
      success: ReviewConfiguration.SavedReviewProfile,
    }),
  )
  .add(
    HttpApiEndpoint.post("retireProfile", "/api/reviews/settings/profiles/:id/retire", {
      ...reviewEndpointOptions,
      params: identityParams,
      success: successVoid,
    }),
  )
  .add(
    HttpApiEndpoint.post("registerRepository", "/api/reviews/settings/repositories", {
      ...reviewEndpointOptions,
      payload: ReviewConfiguration.ReviewRepositoryRegistration,
      success: ReviewConfiguration.PublicReviewRepository,
    }),
  )
  .add(
    HttpApiEndpoint.post("retireRepository", "/api/reviews/settings/repositories/:id/retire", {
      ...reviewEndpointOptions,
      params: identityParams,
      success: successVoid,
    }),
  )
  .add(
    HttpApiEndpoint.get("targetProfiles", "/api/reviews/settings/targets", {
      ...reviewEndpointOptions,
      query: strictReviewSchema(
        Schema.Struct({ repositoryId: ReviewConfiguration.ReviewConfigurationId }),
      ),
      success: Schema.Array(Targets.TargetProfileRegistration),
    }),
  )
  .add(
    HttpApiEndpoint.post("saveTargetProfile", "/api/reviews/settings/targets", {
      ...reviewEndpointOptions,
      payload: strictReviewSchema(Targets.TargetProfileRegistration),
      success: Targets.TargetProfileRegistration,
    }),
  )
  .add(
    HttpApiEndpoint.post("removeTargetProfile", "/api/reviews/settings/targets/remove", {
      ...reviewEndpointOptions,
      payload: strictReviewSchema(
        Schema.Struct({
          repositoryId: ReviewConfiguration.ReviewConfigurationId,
          profileId: Targets.TargetProfileId,
        }),
      ),
      success: successVoid,
    }),
  )
  .add(
    HttpApiEndpoint.post("saveSource", "/api/reviews/settings/sources", {
      ...reviewEndpointOptions,
      payload: ReviewConfiguration.ReviewSourceEdit,
      success: ReviewConfiguration.PublicReviewSource,
    }),
  )
  .add(
    HttpApiEndpoint.post("retireSource", "/api/reviews/settings/sources/retire", {
      ...reviewEndpointOptions,
      payload: Schema.Struct({
        repositoryId: ReviewConfiguration.ReviewConfigurationId,
        sourceId: ReviewConfiguration.ReviewConfigurationId,
      }),
      success: successVoid,
    }),
  )
  .add(
    HttpApiEndpoint.post("activateSources", "/api/reviews/settings/sources/activate", {
      ...reviewEndpointOptions,
      success: successVoid,
    }),
  )
  .add(
    HttpApiEndpoint.post("grantCurrentSession", "/api/reviews/grants", {
      ...reviewEndpointOptions,
      payload: ReviewConfiguration.ReviewGrants,
      success: successVoid,
    }),
  )
  .add(
    HttpApiEndpoint.post("issueToken", "/api/reviews/tokens", {
      ...reviewEndpointOptions,
      payload: ReviewConfiguration.ReviewTokenInput,
      success: ReviewConfiguration.IssuedReviewToken,
    }),
  )
  .add(
    HttpApiEndpoint.post("revokeToken", "/api/reviews/tokens/revoke", {
      ...reviewEndpointOptions,
      payload: Schema.Struct({ sessionId: AuthSessionId }),
      success: successVoid,
    }),
  )
  .middleware(EnvironmentAuthenticatedAuth) {}

const monitorParams = Schema.Struct({ monitorId: Review.MonitorId });
class EnvironmentMonitorHttpApi extends HttpApiGroup.make("monitors")
  .add(
    HttpApiEndpoint.get("listMonitors", "/api/v1/review-monitors", {
      ...reviewEndpointOptions,
      query: Schema.Struct({ repositoryId: Schema.optionalKey(Schema.String) }),
      success: Schema.Array(Monitors.MonitorRecord),
    }),
  )
  .add(
    HttpApiEndpoint.post("createMonitor", "/api/v1/review-monitors", {
      ...reviewEndpointOptions,
      payload: Monitors.MonitorConfig,
      success: Monitors.MonitorRecord,
    }),
  )
  .add(
    HttpApiEndpoint.get("inspectMonitor", "/api/v1/review-monitors/:monitorId", {
      ...reviewEndpointOptions,
      params: monitorParams,
      success: Monitors.MonitorRecord,
    }),
  )
  .add(
    HttpApiEndpoint.post("pauseMonitor", "/api/v1/review-monitors/:monitorId/pause", {
      ...reviewEndpointOptions,
      params: monitorParams,
      success: Monitors.MonitorRecord,
    }),
  )
  .add(
    HttpApiEndpoint.post("resumeMonitor", "/api/v1/review-monitors/:monitorId/resume", {
      ...reviewEndpointOptions,
      params: monitorParams,
      success: Monitors.MonitorRecord,
    }),
  )
  .add(
    HttpApiEndpoint.delete("removeMonitor", "/api/v1/review-monitors/:monitorId", {
      ...reviewEndpointOptions,
      params: monitorParams,
      success: successVoid,
    }),
  )
  .middleware(EnvironmentAuthenticatedAuth) {}

class EnvironmentDeepSecurityHttpApi extends HttpApiGroup.make("deepSecurity")
  .add(
    HttpApiEndpoint.get("deepSecurityStatus", "/api/reviews/settings/deep-security", {
      ...reviewEndpointOptions,
      success: DeepSecurity.DeepSecuritySettingsStatus,
    }),
  )
  .add(
    HttpApiEndpoint.post("deepSecuritySave", "/api/reviews/settings/deep-security", {
      ...reviewEndpointOptions,
      payload: DeepSecurity.DeepSecuritySettingsEdit,
      success: DeepSecurity.DeepSecuritySettingsStatus,
    }),
  )
  .add(
    HttpApiEndpoint.get("deepSecurityJob", "/api/v1/reviews/:reviewId/deep-security", {
      ...reviewEndpointOptions,
      params: reviewParams,
      success: DeepSecurity.DeepSecurityJobView,
    }),
  )
  .middleware(EnvironmentAuthenticatedAuth) {}

export class EnvironmentHttpApi extends HttpApi.make("environment")
  .add(EnvironmentMetadataHttpApi)
  .add(EnvironmentAuthHttpApi)
  .add(EnvironmentOrchestrationHttpApi)
  .add(EnvironmentPullRequestsHttpApi)
  .add(EnvironmentProjectsHttpApi)
  .add(EnvironmentConnectHttpApi)
  .add(EnvironmentReviewsHttpApi)
  .add(EnvironmentMonitorHttpApi)
  .add(EnvironmentDeepSecurityHttpApi) {}
