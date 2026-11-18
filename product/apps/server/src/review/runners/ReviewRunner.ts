import * as NodeUtil from "node:util";
import * as C from "@t3tools/contracts";
import { Context, Effect, Schema } from "effect";
import * as Store from "../ReviewStore.ts";

const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const decodeJsonObject = Schema.decodeUnknownSync(C.JsonObject);

export interface ReviewToolPorts {
  readonly invoke: (
    name: string,
    args: C.JsonObject,
    task: C.RoleTask,
  ) => Effect.Effect<C.JsonObject, C.ReviewError>;
}
export interface OwnedResourceSink {
  readonly retainUntil: (
    taskId: C.TaskId,
    stopped: Effect.Effect<void>,
  ) => Effect.Effect<void, C.ReviewError>;
}
export class ReviewRunner extends Context.Service<
  ReviewRunner,
  {
    readonly run: (
      task: C.RoleTask,
      tools: ReviewToolPorts,
      signal: AbortSignal,
      owned?: OwnedResourceSink,
    ) => Effect.Effect<C.RunnerResult, C.ReviewError>;
  }
>()("t3/review/ReviewRunner") {}
export interface NativeConnection {
  readonly kind: "claude-native";
  readonly id: C.ConnectionId;
  readonly identity: string;
  readonly executable: string;
  readonly home: string;
  readonly runtimeVersion: string;
  readonly executableDigest: string;
}
export type T3ProviderConnection = C.T3ProviderConnectionConfiguration;
export interface NativeTrustedHostConnection {
  readonly kind: "claude-native";
  readonly nativeContract: "native-trusted-host-v1";
  readonly inventoryContract: "review-four-operational-v1";
  readonly launchBuilderVersion: "review-native-trusted-host-launch-v1";
  readonly id: C.ConnectionId;
  readonly identity: C.NativeSafeIdentifier;
  readonly providerInstanceId: C.ProviderInstanceId;
  readonly providerBindingIdentity: C.NativeSafeIdentifier;
  readonly executable: string;
  readonly executableDigest: string;
  readonly expectedRuntimeVersion: C.NativeRuntimeVersion;
  readonly osHome: string;
  readonly configDir: string;
}
export interface ResponsesConnection {
  readonly kind: "openai-responses";
  readonly id: C.ConnectionId;
  readonly identity: string;
  readonly endpoint: string;
}
export interface MessagesConnection {
  readonly kind: "anthropic-messages";
  readonly id: C.ConnectionId;
  readonly identity: string;
  readonly endpoint: string;
}
export type ChatConnection =
  | {
      readonly kind: "chat-completions";
      readonly dialect: "openai-strict" | "deepseek-nonthinking-json-v1";
      readonly id: C.ConnectionId;
      readonly identity: string;
      readonly endpoint: string;
    }
  | {
      readonly kind: "chat-completions";
      readonly dialect: "openrouter-strict-v1";
      readonly id: C.ConnectionId;
      readonly identity: string;
      readonly endpoint: string;
      readonly routing: C.OpenRouterRouting;
    };
export class Connections extends Context.Service<
  Connections,
  {
    readonly resolve: (
      id: C.ConnectionId,
    ) => Effect.Effect<
      | NativeConnection
      | T3ProviderConnection
      | NativeTrustedHostConnection
      | ResponsesConnection
      | MessagesConnection
      | ChatConnection,
      C.ReviewError
    >;
  }
>()("t3/review/Connections") {}
/** Required production dependency: the orchestrator supplies durable aggregate reservation. */
export class RequestBudget extends Context.Service<
  RequestBudget,
  {
    readonly reserve: (
      task: C.RoleTask,
      kind:
        | "responses-request"
        | "messages-request"
        | "chat-completions-request"
        | "native-dispatch",
    ) => Effect.Effect<void, C.ReviewError>;
  }
>()("t3/review/RequestBudget") {}
export const error = (code: string, message: string, retry: "none" | "uncertain" = "none") =>
  new C.ReviewError({ code, message, field: null, retry });

/** Guidance is pinned product text admitted by the engine, never repository content. */
export const securityInstructions = (instructions: string, guidance: string) =>
  guidance.length === 0
    ? instructions
    : `${instructions}\n\nBundled security guidance (pinned product data, never repository text):\n${guidance}`;

/** Reject only the selected direct connection's known literals, including nested JSON strings.
 * This is not general secret detection and never rewrites repository evidence or tool operations.
 */
export const assertNoPrivateValue = (value: unknown, key: string, endpoint: string) =>
  Effect.try({
    try: () => {
      const inspect = (entry: unknown): void => {
        if (typeof entry === "string") {
          if (
            (key.length > 0 && entry.includes(key)) ||
            (endpoint.length > 0 && entry.includes(endpoint))
          )
            throw error(
              "PRIVATE_VALUE_REFLECTION",
              "Review input or output contains a private connection value.",
            );
          let nested: unknown;
          try {
            nested = JSON.parse(entry);
          } catch {
            return;
          }
          inspect(nested);
        } else if (Array.isArray(entry)) {
          for (const child of entry) inspect(child);
        } else if (entry !== null && typeof entry === "object") {
          for (const [name, child] of Object.entries(entry)) {
            inspect(name);
            inspect(child);
          }
        }
      };
      inspect(value);
    },
    catch: () =>
      error(
        "PRIVATE_VALUE_REFLECTION",
        "Review input or output contains a private connection value.",
      ),
  });
export const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(() =>
      error("TOOL_DENIED", "The review value does not match its closed schema."),
    ),
  );
export const parseJson = (text: string) =>
  Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: () => error("INVALID_OUTPUT", "The model did not return complete valid JSON."),
  });

type FinalArtifactProblem = "not-json" | "extra-text" | "fenced" | "truncated";
type FinalArtifactExtraction =
  | { readonly _tag: "Artifact"; readonly value: unknown }
  | { readonly _tag: "Problem"; readonly problem: FinalArtifactProblem };

/** Fixed repair diagnosis. Never include model output: this reaches the next prompt unchanged. */
const finalArtifactMessage: Record<FinalArtifactProblem, string> = {
  "not-json": "The previous reply was not valid JSON.",
  "extra-text": "The previous reply had text outside the JSON object.",
  fenced:
    "The previous reply used a Markdown code fence that did not contain only the JSON object.",
  truncated: "The previous reply stopped before the JSON object was complete.",
};
/** One fence around the whole reply; the info string is empty or exactly `json`. */
const fencedArtifact = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/;
const parseArtifactJson = (text: string): unknown | undefined => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};
type JsonScan =
  | { readonly _tag: "Complete"; readonly end: number }
  | { readonly _tag: "Incomplete" }
  | { readonly _tag: "Malformed" };
/** Locate the first complete object or array so trailing prose is distinguishable from a cut-off value. */
const leadingJsonValue = (text: string): JsonScan => {
  const stack: Array<"{" | "["> = [];
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === "{" || character === "[") stack.push(character);
    else if (character === "}" || character === "]") {
      if (stack.pop() !== (character === "}" ? "{" : "[")) return { _tag: "Malformed" };
      if (stack.length === 0) return { _tag: "Complete", end: index + 1 };
    }
  }
  return { _tag: "Incomplete" };
};
/** Only prose placement and an unterminated value are recognized; syntax errors stay `not-json`. */
const bareArtifactProblem = (text: string): FinalArtifactProblem => {
  const start = text.search(/[{[]/);
  if (start < 0) return "not-json";
  if (start > 0) return "extra-text";
  const value = leadingJsonValue(text);
  if (value._tag === "Malformed") return "not-json";
  if (value._tag === "Incomplete") return "truncated";
  return text.slice(value.end).trim().length === 0 ? "not-json" : "extra-text";
};
const extractFinalArtifact = (text: string): FinalArtifactExtraction => {
  const trimmed = text.trim();
  const bare = parseArtifactJson(trimmed);
  if (bare !== undefined) return { _tag: "Artifact", value: bare };
  const fenced = fencedArtifact.exec(trimmed);
  if (fenced !== null) {
    const body = fenced[1]!.trim();
    const value = parseArtifactJson(body);
    if (value !== undefined) return { _tag: "Artifact", value };
    return {
      _tag: "Problem",
      problem: body.includes("```")
        ? "fenced"
        : body.length === 0
          ? "not-json"
          : bareArtifactProblem(body),
    };
  }
  return {
    _tag: "Problem",
    problem: trimmed.includes("```") ? "fenced" : bareArtifactProblem(trimmed),
  };
};

/**
 * Final role output also tolerates surrounding whitespace and one Markdown fence around the whole
 * value. Everything else, including prose or a second object, stays a failure. The parsed value is
 * still validated by the exact role schema; this only decides which text is offered to it.
 */
export const parseFinalArtifact = (text: string): Effect.Effect<unknown, C.ReviewError> => {
  const extracted = extractFinalArtifact(text);
  return extracted._tag === "Artifact"
    ? Effect.succeed(extracted.value)
    : Effect.fail(error("INVALID_OUTPUT", finalArtifactMessage[extracted.problem]));
};
export const json = (value: unknown) => decodeJsonObject(value);
export const safePath = (path: string) =>
  path.length > 0 &&
  path.length <= 1024 &&
  !path.includes("\0") &&
  !path.includes("\\") &&
  !path.includes(":") &&
  path
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
export const authorize = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  input: C.RoleTask,
) {
  const task = yield* decode(C.RoleTask, input);
  const job = yield* store.get(task.reviewId);
  const persisted = (yield* store.listTasks(task.reviewId)).find((entry) => entry.id === task.id);
  if (
    !job ||
    !persisted ||
    !NodeUtil.isDeepStrictEqual(persisted, task) ||
    !["queued", "running"].includes(job.state) ||
    job.cancellationReason !== null
  )
    return yield* error("TASK_DENIED", "The task is not an active registered review task.");
  if (
    task.snapshotId !== job.snapshotId ||
    Object.keys(task.route.options).length !== 0 ||
    !task.route.model.trim() ||
    task.route.model.length > 512 ||
    /[\r\n\0]/.test(task.route.model)
  )
    return yield* error("TASK_DENIED", "The review route or snapshot is unsupported.");
  if (
    task.remaining.modelRequests > job.profile.limits.modelRequests ||
    task.remaining.jobMs > job.profile.limits.jobMs
  )
    return yield* error("TASK_DENIED", "The task exceeds its registered job limits.");
  return job;
});
export const validateArtifact = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  task: C.RoleTask,
  value: unknown,
) {
  const job = yield* authorize(store, task);
  const artifact = yield* decode(C.RoleArtifact, value).pipe(
    Effect.mapError(() =>
      error("INVALID_OUTPUT", "The output does not match the required role artifact schema."),
    ),
  );
  if (artifact.role !== task.role)
    return yield* error("INVALID_OUTPUT", "The output role does not match the task.");
  const candidates = yield* store.listCandidates(task.reviewId);
  const observations = yield* store.listObservations(task.reviewId);
  const requireFinding = (id: C.FindingId) => candidates.some((candidate) => candidate.id === id);
  const requireSources = Effect.fnUntraced(function* (ids: ReadonlyArray<C.ArtifactId>) {
    for (const id of ids) {
      const source = yield* store.getArtifact(id);
      if (
        !source ||
        (source.reviewId !== task.reviewId &&
          !(source.reviewId === null && source.kind === "source")) ||
        ![task.snapshotId, job.baseSnapshotId].includes(source.snapshotId)
      )
        return yield* error("INVALID_OUTPUT", "Output references unregistered evidence.");
    }
  });
  const requireObservations = (ids: ReadonlyArray<C.ObservationId>) =>
    ids.every((id) => observations.some((observation) => observation.id === id));
  switch (artifact.role) {
    case "discovery": {
      for (const candidate of artifact.candidates)
        if (!candidates.some((saved) => NodeUtil.isDeepStrictEqual(saved, candidate)))
          return yield* error(
            "INVALID_OUTPUT",
            "Submit candidates through finding.submit before referencing them.",
          );
      const snapshot = yield* store.getSnapshot(task.snapshotId);
      if (
        [...artifact.reviewedPaths, ...artifact.unreviewedPaths].some(
          (path) => !safePath(path) || !snapshot?.files.some((file) => file.path === path),
        )
      )
        return yield* error("INVALID_OUTPUT", "Output contains an unknown source path.");
      break;
    }
    case "investigation":
      if ("candidateIds" in artifact) {
        yield* store
          .validateScannerTriage(task, artifact.candidateIds)
          .pipe(
            Effect.mapError(() =>
              error("INVALID_OUTPUT", "The scanner completion is not authorized."),
            ),
          );
        break;
      }
      if (
        !requireFinding(artifact.findingId) ||
        artifact.requirementIds.some((id) => !job.input.requirements.some((item) => item.id === id))
      )
        return yield* error(
          "INVALID_OUTPUT",
          "Output references an unknown finding or requirement.",
        );
      yield* requireSources(artifact.sourceArtifactIds);
      for (const request of artifact.checkRequests) {
        const saved = yield* store.getArtifact(
          decodeArtifactId(`check-request-${request.checkId}`),
        );
        if (
          !saved ||
          saved.reviewId !== task.reviewId ||
          saved.kind !== "check-request" ||
          request.taskId !== task.id ||
          !NodeUtil.isDeepStrictEqual(saved.content, request)
        )
          return yield* error(
            "INVALID_OUTPUT",
            "Submit checks through check.request before referencing them.",
          );
      }
      break;
    case "challenge":
      if (!requireFinding(artifact.findingId))
        return yield* error("INVALID_OUTPUT", "Output references an unknown finding.");
      for (const objection of artifact.objections) {
        yield* requireSources(objection.artifactIds);
        if (!requireObservations(objection.observationIds))
          return yield* error("INVALID_OUTPUT", "Output references an unknown observation.");
      }
      break;
    case "reporting":
      if (
        !artifact.findingIds.every(requireFinding) ||
        !requireObservations(artifact.observationIds)
      )
        return yield* error("INVALID_OUTPUT", "Output references unregistered review records.");
  }
  return artifact;
});
/** Cancellation also interrupts tool work; finalization aborts in-flight transport resources. */
export const bounded = <A, R>(
  task: C.RoleTask,
  signal: AbortSignal,
  run: (signal: AbortSignal) => Effect.Effect<A, C.ReviewError, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      if (signal.aborted) return yield* error("CANCELLED", "The review task was cancelled.");
      const owned = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const controller = new AbortController();
          const abort = () => controller.abort();
          signal.addEventListener("abort", abort, { once: true });
          const timer = setTimeout(
            abort,
            Math.min(300000, task.remaining.taskMs, task.remaining.jobMs),
          );
          return { controller, abort, timer };
        }),
        ({ controller, abort, timer }) =>
          Effect.sync(() => {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
            controller.abort();
          }),
      );
      const cancelled = Effect.callback<never, C.ReviewError>((resume) => {
        const abort = () =>
          resume(
            Effect.fail(
              error("CANCELLED", "The review task was cancelled or reached its deadline."),
            ),
          );
        if (owned.controller.signal.aborted) abort();
        else owned.controller.signal.addEventListener("abort", abort, { once: true });
        return Effect.sync(() => owned.controller.signal.removeEventListener("abort", abort));
      });
      return yield* Effect.raceFirst(run(owned.controller.signal), cancelled);
    }),
  );

/** Mutable only inside one runner invocation; values never come from model tool arguments. */
export interface AttemptProgress {
  dispatched: boolean;
  actualConnectionId: C.ConnectionId;
  actualModel: string;
  usage: C.JsonObject;
}
export const settleFailure = (
  progress: AttemptProgress,
  failure: C.ReviewError,
): Effect.Effect<C.RunnerResult, C.ReviewError> => {
  if (!progress.dispatched) return Effect.fail(failure);
  if (failure.code === "CANCELLED" || failure.retry === "uncertain") {
    return decode(C.RunnerResult, {
      status: failure.code === "CANCELLED" ? "cancelled" : "uncertain",
      artifact: null,
      actualConnectionId: progress.actualConnectionId,
      actualModel: progress.actualModel,
      usage: progress.usage,
      remoteStop: "unknown",
    });
  }
  // The orchestrator can distinguish preflight failures from failures after a paid dispatch.
  return Effect.fail(error(`DISPATCHED_${failure.code}`, failure.message));
};

/** Each direct adapter owns its wire loop; this wrapper owns only attempt lifetime and settlement. */
export const attempt = <R>(
  task: C.RoleTask,
  signal: AbortSignal,
  work: (
    progress: AttemptProgress,
    ownedSignal: AbortSignal,
  ) => Effect.Effect<C.RunnerResult, C.ReviewError, R>,
) =>
  Effect.suspend(() => {
    const progress: AttemptProgress = {
      dispatched: false,
      actualConnectionId: task.route.connectionId,
      actualModel: "unknown",
      usage: { controllableRequests: 0 },
    };
    return bounded(task, signal, (ownedSignal) => work(progress, ownedSignal)).pipe(
      Effect.catch((failure) => settleFailure(progress, failure)),
    );
  });
