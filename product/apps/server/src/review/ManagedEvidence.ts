import * as NodeCrypto from "node:crypto";
import * as C from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Store from "./ReviewStore.ts";
import * as Result from "./worker/VitestResult.ts";

export interface VerifiedObservation {
  readonly observation: C.CheckObservation;
  readonly result: Result.ExecutionResultArtifact;
  readonly producer: C.RoleTask;
  readonly sourceText: string;
}
const denied = () =>
  new C.ReviewError({
    code: "EVIDENCE_DENIED",
    message: "The stored evidence is not bound to this review context.",
    field: null,
    retry: "none",
  });
const strict = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(denied),
  );
const same = (left: unknown, right: unknown) =>
  Result.canonicalJson(left) === Result.canonicalJson(right);
const safePath = (value: string) =>
  value.length > 0 &&
  value.length <= 1024 &&
  !/[\\\0:]/.test(value) &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const sourceShape = Schema.Union([
  Schema.Struct({ path: Schema.String, text: Schema.String }),
  Schema.Struct({ path: Schema.String, encoding: Schema.Literal("base64"), data: Schema.String }),
  Schema.Struct({
    query: Schema.String,
    matches: Schema.Array(
      Schema.Struct({ path: Schema.String, line: Schema.Int, text: Schema.String }),
    ),
  }),
]);
const checkShape = Schema.Struct({ path: Schema.String, text: Schema.String });
const requestSerialization = (request: C.CheckRequest) =>
  JSON.stringify({
    taskId: request.taskId,
    snapshotId: request.snapshotId,
    checkId: request.checkId,
    sourceArtifactId: request.sourceArtifactId,
    variantArtifactId: request.variantArtifactId,
    assertionRequirementIds: request.assertionRequirementIds,
    profile: request.profile,
    targetId: request.targetId,
    ...(request.productionVariantArtifactId
      ? { productionVariantArtifactId: request.productionVariantArtifactId }
      : {}),
  });
/** The predecessor has two published text layouts. Canonical store ordering never changes their digest meaning. */
const textDigestMatches = (
  artifact: Store.StoredArtifact,
  content: { readonly path: string; readonly text: string },
) =>
  [
    JSON.stringify({ path: content.path, text: content.text }),
    JSON.stringify({ text: content.text, path: content.path }),
  ].some((serialized) => Result.digest(serialized) === artifact.digest);
const ownedSnapshot = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  id: C.SnapshotId,
) {
  const snapshot = yield* store.getSnapshot(id);
  if (
    ![job.snapshotId, job.baseSnapshotId].includes(id) ||
    !snapshot ||
    snapshot.repositoryId !== job.input.repositoryId
  )
    return yield* denied();
  return snapshot;
});
/** Resolve registered bytes rather than trusting source IDs or a snapshot shared with another job. */
export const verifySourceArtifact = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  id: C.ArtifactId,
) {
  const artifact = yield* store.getArtifact(id);
  if (
    !artifact ||
    artifact.kind !== "source" ||
    (artifact.reviewId !== null && artifact.reviewId !== job.id)
  )
    return yield* denied();
  const snapshot = yield* ownedSnapshot(store, job, artifact.snapshotId);
  const content = yield* strict(sourceShape, artifact.content);
  if (Buffer.byteLength(JSON.stringify(content)) > Result.STREAM_LIMIT) return yield* denied();
  if ("path" in content) {
    const file = snapshot.files.find((item) => item.path === content.path);
    if (!safePath(content.path) || !file) return yield* denied();
    if ("text" in content) {
      if (!textDigestMatches(artifact, content) || Result.digest(content.text) !== file.digest)
        return yield* denied();
    } else {
      const body = JSON.stringify({
        path: content.path,
        encoding: content.encoding,
        data: content.data,
      });
      const bytes = Buffer.from(content.data, "base64");
      if (
        Result.digest(body) !== artifact.digest ||
        bytes.toString("base64") !== content.data ||
        bytes.length > Result.STREAM_LIMIT
      )
        return yield* denied();
      // Raw file identity is separate from its JSON source-artifact identity.
      const fileDigest = yield* Effect.sync(() => {
        // digest() accepts strings, so preserve arbitrary bytes without decoding through UTF-8.
        return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
      });
      if (fileDigest !== file.digest) return yield* denied();
    }
  } else {
    const serialized = JSON.stringify({ query: content.query, matches: content.matches });
    if (
      Result.digest(serialized) !== artifact.digest ||
      !content.query ||
      content.matches.some(
        (match) =>
          !safePath(match.path) ||
          !snapshot.files.some((file) => file.path === match.path) ||
          match.line < 1 ||
          !match.text.includes(content.query),
      )
    )
      return yield* denied();
  }
  return artifact;
});

export const verifyObservation = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  job: C.ReviewJob,
  raw: C.CheckObservation,
  receiver?: C.RoleTask,
) {
  const accepted = yield* store.get(job.id);
  if (
    !accepted ||
    !same(accepted.input, job.input) ||
    !same(accepted.profile, job.profile) ||
    accepted.snapshotId !== job.snapshotId ||
    accepted.baseSnapshotId !== job.baseSnapshotId
  )
    return yield* denied();
  const observation = yield* strict(C.CheckObservation, raw);
  const recorded = (yield* store.listObservations(job.id)).find(
    (item) => item.id === observation.id,
  );
  if (!recorded || !same(recorded, observation) || observation.resultArtifactId === null)
    return yield* denied();
  const request = observation.request;
  const requestId = Schema.decodeUnknownSync(C.ArtifactId)(`check-request-${request.checkId}`);
  const resultId = Schema.decodeUnknownSync(C.ArtifactId)(`check-result-${request.checkId}`);
  const tasks = yield* store.listTasks(job.id);
  const producer = tasks.find((task) => task.id === request.taskId);
  if (
    !producer ||
    producer.reviewId !== job.id ||
    producer.snapshotId !== job.snapshotId ||
    ![producer.snapshotId, job.baseSnapshotId].includes(request.snapshotId) ||
    request.profile !== "vitest" ||
    request.targetId !== null ||
    !request.assertionRequirementIds.every((id) =>
      job.input.requirements.some((ref) => ref.id === id),
    )
  )
    return yield* denied();
  if (receiver) {
    const saved = tasks.find((task) => task.id === receiver.id);
    if (
      !saved ||
      !same(saved, receiver) ||
      (receiver.id !== producer.id &&
        (!receiver.contextArtifactIds.includes(requestId) ||
          !receiver.contextArtifactIds.includes(resultId)))
    )
      return yield* denied();
  }
  const registration = yield* store.getArtifact(requestId);
  if (
    !registration ||
    registration.kind !== "check-request" ||
    registration.reviewId !== job.id ||
    registration.snapshotId !== request.snapshotId ||
    !same(yield* strict(C.CheckRequest, registration.content), request) ||
    Result.digest(requestSerialization(request)) !== registration.digest
  )
    return yield* denied();
  const snapshot = yield* ownedSnapshot(store, job, request.snapshotId);
  const overlay = Effect.fnUntraced(function* (
    id: C.ArtifactId,
    kind: "check-source" | "check-variant",
  ) {
    const artifact = yield* store.getArtifact(id);
    if (
      !artifact ||
      artifact.reviewId !== job.id ||
      artifact.snapshotId !== snapshot.id ||
      artifact.kind !== kind
    )
      return yield* denied();
    const content = yield* strict(checkShape, artifact.content);
    if (
      !safePath(content.path) ||
      !/\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/.test(content.path) ||
      !content.text ||
      Buffer.byteLength(content.text) > 65536 ||
      content.text.includes("\0") ||
      !textDigestMatches(artifact, content)
    )
      return yield* denied();
    const replaced = snapshot.files.find((file) => file.path === content.path);
    if (replaced && replaced.kind !== "file") return yield* denied();
    return {
      text: content.text,
      descriptor: {
        artifactId: id,
        path: content.path,
        digest: artifact.digest,
        contentDigest: Result.digest(content.text),
        replacedDigest: replaced?.digest ?? null,
      },
    };
  });
  const source = yield* overlay(request.sourceArtifactId, "check-source");
  const variant =
    request.variantArtifactId === null || request.variantArtifactId === undefined
      ? null
      : yield* overlay(request.variantArtifactId, "check-variant");
  if (variant?.descriptor.path === source.descriptor.path) return yield* denied();
  const production = yield* Effect.gen(function* () {
    if (!request.productionVariantArtifactId) return [];
    const artifact = yield* store.getArtifact(request.productionVariantArtifactId);
    if (
      !artifact ||
      artifact.reviewId !== job.id ||
      artifact.snapshotId !== snapshot.id ||
      artifact.kind !== "production-variant"
    )
      return yield* denied();
    const content = yield* strict(C.ProductionVariant, artifact.content);
    if (
      artifact.digest !== Result.digest(Result.canonicalJson(content)) ||
      content.sourceSnapshotId !== job.baseSnapshotId ||
      new Set(content.paths).size !== content.paths.length
    )
      return yield* denied();
    const base = yield* ownedSnapshot(store, job, job.baseSnapshotId);
    const mutations = new Map<string, C.ProductionMutation>();
    for (const mutation of content.mutations ?? []) {
      if (
        mutations.has(mutation.path) ||
        !content.paths.includes(mutation.path) ||
        !safePath(mutation.path) ||
        /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/.test(mutation.path)
      )
        return yield* denied();
      mutations.set(mutation.path, mutation);
    }
    const descriptors: Array<{
      artifactId: C.ArtifactId;
      path: string;
      digest: string;
      contentDigest: string;
      replacedDigest: string | null;
    }> = [];
    for (const path of content.paths) {
      const entry = base.files.find((file) => file.path === path);
      const replaced = snapshot.files.find((file) => file.path === path);
      if (
        !safePath(path) ||
        /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/.test(path) ||
        !entry ||
        entry.kind !== "file" ||
        (replaced !== undefined && replaced.kind !== "file")
      )
        return yield* denied();
      descriptors.push({
        artifactId: artifact.id,
        path,
        digest: artifact.digest,
        contentDigest: mutations.get(path)?.fileDigest ?? entry.digest,
        replacedDigest: replaced?.digest ?? null,
      });
    }
    return descriptors;
  });
  const saved = yield* store.getArtifact(resultId);
  if (
    !saved ||
    saved.kind !== "check-result" ||
    saved.reviewId !== job.id ||
    saved.snapshotId !== snapshot.id ||
    observation.resultArtifactId !== resultId
  )
    return yield* denied();
  const result = yield* Effect.try({
    try: () => Result.decodeArtifact(saved.content),
    catch: denied,
  });
  if (
    saved.digest !== Result.artifactDigest(result) ||
    result.reviewId !== job.id ||
    result.taskId !== producer.id ||
    result.snapshotId !== snapshot.id ||
    !same(result.request, request) ||
    result.snapshotDigest !== Result.digest(Result.canonicalJson(snapshot.files)) ||
    !same(result.source, source.descriptor) ||
    !same(result.variant, variant?.descriptor ?? null) ||
    !same(result.production ?? null, production.length === 0 ? null : production)
  )
    return yield* denied();
  const truncated = [result.preparation, result.check].some(
    (phase) =>
      phase && (phase.stdout.truncated || phase.stderr.truncated || phase.result?.truncated),
  );
  const expected = {
    id: `observation-${request.checkId}`,
    request,
    outcome: result.outcome,
    exitCode: result.check?.exitCode ?? result.preparation?.exitCode ?? null,
    resultArtifactId: resultId,
    environmentDigest: result.environmentDigest,
    truncated,
  };
  if (!same(observation, expected)) return yield* denied();
  return { observation, result, producer, sourceText: source.text } satisfies VerifiedObservation;
});

/** Keep bounded execution detail, but remove lifecycle handles and captured host roots. */
export const project = (
  verified: VerifiedObservation,
  roots: ReadonlyArray<string>,
): C.JsonObject => {
  const clean = (value: unknown): unknown => {
    if (typeof value === "string")
      return roots.reduce(
        (text, root) => (root ? text.replaceAll(root, "[snapshot]") : text),
        value,
      );
    if (Array.isArray(value)) return value.map(clean);
    if (value !== null && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => key !== "handle")
          .map(([key, item]) => [key, clean(item)]),
      );
    return value;
  };
  return Schema.decodeUnknownSync(C.JsonObject)(clean(verified.result));
};
