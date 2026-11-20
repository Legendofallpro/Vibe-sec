// @effect-diagnostics nodeBuiltinImport:off globalDate:off preferSchemaOverJson:off - Baselines are small local JSON records beside other review state.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as C from "@t3tools/contracts";
import { Effect, Schema } from "effect";
import * as Plain from "./PlainReview.ts";

export interface StartInput {
  readonly reviewId: string;
  readonly repo: string;
  readonly baseRef: string;
  readonly headRef: string;
  readonly model: string;
}

const decode = Schema.decodeUnknownSync(C.PlainBaseline);

/**
 * Runs at most one plain review per Vibe-sec review and keeps its result on disk, so a
 * comparison recorded before a demo can be reopened later. Running state lives in memory;
 * a run interrupted by a restart simply has no record and can be started again.
 */
export const make = (
  directory: string,
  run: (options: Plain.PlainReviewOptions) => Promise<Plain.PlainReviewRecord> = (options) =>
    Plain.runPlainReview(options),
) => {
  const running = new Map<string, C.PlainBaseline>();
  const file = (reviewId: string) => NodePath.join(directory, `${reviewId}.json`);
  const readRecord = (reviewId: string): C.PlainBaseline | null => {
    try {
      return decode(JSON.parse(NodeFS.readFileSync(file(reviewId), "utf8")));
    } catch {
      return null;
    }
  };
  const writeRecord = (record: C.PlainBaseline) => {
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const target = file(record.reviewId);
    const temporary = `${target}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    NodeFS.renameSync(temporary, target);
  };

  const get = (reviewId: string) =>
    Effect.sync(() => running.get(reviewId) ?? readRecord(reviewId));

  const start = (input: StartInput) =>
    Effect.gen(function* () {
      const existing = running.get(input.reviewId) ?? readRecord(input.reviewId);
      if (existing && existing.state !== "failed") return existing;
      const started: C.PlainBaseline = {
        reviewId: input.reviewId,
        state: "running",
        model: input.model,
        baseRef: input.baseRef,
        headRef: input.headRef,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        durationMs: null,
        exitCode: null,
        timedOut: false,
        truncated: false,
        output: null,
        failure: null,
      };
      running.set(input.reviewId, started);
      yield* Effect.tryPromise(() =>
        run({ repo: input.repo, base: input.baseRef, head: input.headRef, model: input.model }),
      ).pipe(
        Effect.map((record): C.PlainBaseline => ({
          ...started,
          state: record.exitCode === 0 && !record.timedOut ? "finished" : "failed",
          finishedAt: record.finishedAt,
          durationMs: record.durationMs,
          exitCode: record.exitCode,
          timedOut: record.timedOut,
          truncated: record.truncated,
          output: record.output,
          failure:
            record.exitCode === 0 && !record.timedOut
              ? null
              : record.timedOut
                ? "The plain review timed out."
                : "The plain review process did not finish successfully.",
        })),
        Effect.catch(() =>
          Effect.succeed<C.PlainBaseline>({
            ...started,
            state: "failed",
            finishedAt: new Date().toISOString(),
            failure: "The plain review could not start for this change.",
          }),
        ),
        Effect.tap((record) =>
          Effect.sync(() => {
            writeRecord(record);
            running.delete(input.reviewId);
          }),
        ),
        Effect.forkDetach,
      );
      return started;
    });

  return { get, start };
};
