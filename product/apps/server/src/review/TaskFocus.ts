import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Store from "./ReviewStore.ts";
import * as Runner from "./runners/ReviewRunner.ts";
import * as Result from "./worker/VitestResult.ts";
const decodeArtifactId = Schema.decodeUnknownSync(C.ArtifactId);
const denied = () =>
  Runner.error("TOOL_DENIED", "The tool proposal is not authorized for this review task.");
export const TaskFocus = Store.TaskFocus;
export type TaskFocus = typeof TaskFocus.Type;
const focusId = (task: C.RoleTask) => decodeArtifactId(`task-focus-${task.id}`);
export const bindTaskFocus = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  task: C.RoleTask,
  ids: ReadonlyArray<C.FindingId>,
) {
  const saved = (yield* store.listTasks(task.reviewId)).find((entry) => entry.id === task.id);
  const candidates = yield* store.listCandidates(task.reviewId);
  if (
    !saved ||
    Result.canonicalJson(saved) !== Result.canonicalJson(task) ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !candidates.some((candidate) => candidate.id === id))
  )
    return yield* denied();
  const content = yield* Runner.decode(TaskFocus, {
    version: 1,
    taskId: task.id,
    reviewId: task.reviewId,
    findingIds: [...ids],
  });
  yield* store.putArtifact({
    id: focusId(task),
    reviewId: task.reviewId,
    snapshotId: task.snapshotId,
    kind: "task-focus",
    content: Runner.json(content),
    digest: Result.digest(Result.canonicalJson(content)),
  });
});
export const readTaskFocus = Effect.fnUntraced(function* (
  store: Store.ReviewStore["Service"],
  task: C.RoleTask,
) {
  const artifact = yield* store.getArtifact(focusId(task));
  if (!artifact) return null;
  const focus = yield* Runner.decode(TaskFocus, artifact.content);
  if (
    artifact.kind !== "task-focus" ||
    artifact.reviewId !== task.reviewId ||
    artifact.snapshotId !== task.snapshotId ||
    focus.taskId !== task.id ||
    focus.reviewId !== task.reviewId ||
    artifact.digest !== Result.digest(Result.canonicalJson(focus)) ||
    new Set(focus.findingIds).size !== focus.findingIds.length
  )
    return yield* denied();
  const candidates = yield* store.listCandidates(task.reviewId);
  if (focus.findingIds.some((id) => !candidates.some((candidate) => candidate.id === id)))
    return yield* denied();
  return focus;
});
