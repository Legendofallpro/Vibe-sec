// @effect-diagnostics nodeBuiltinImport:off - The test uses a temporary directory for the stored records.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import * as Runs from "./PlainBaselineRuns.ts";
import type * as Plain from "./PlainReview.ts";

const input = {
  reviewId: "review-1",
  repo: "/repo",
  baseRef: "base",
  headRef: "head",
  model: "opencode-go/deepseek-v4.1-flash",
};

const record = (overrides: Partial<Plain.PlainReviewRecord> = {}): Plain.PlainReviewRecord => ({
  model: input.model,
  prompt: "prompt",
  startedAt: "2026-11-20T00:00:00.000Z",
  finishedAt: "2026-11-20T00:00:30.000Z",
  durationMs: 30_000,
  exitCode: 0,
  output: "### 1. Fail-open authentication",
  timedOut: false,
  truncated: false,
  ...overrides,
});

const temporaryDirectory = Effect.acquireRelease(
  Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "plain-baseline-"))),
  (directory) => Effect.promise(() => NodeFSP.rm(directory, { recursive: true, force: true })),
);

const settled = (runs: ReturnType<typeof Runs.make>, reviewId: string) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt++) {
      const current = yield* runs.get(reviewId);
      if (current && current.state !== "running") return current;
      yield* Effect.yieldNow;
      yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
    }
    return yield* Effect.die("the plain baseline did not settle");
  });

describe("plain baseline runs", () => {
  it.live("runs once, reports running, then keeps the finished record on disk", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const release = yield* Deferred.make<void>();
      let calls = 0;
      const runs = Runs.make(directory, async (options) => {
        calls += 1;
        expect(options).toMatchObject({ repo: "/repo", base: "base", head: "head" });
        await Effect.runPromise(Deferred.await(release));
        return record();
      });
      const started = yield* runs.start(input);
      expect(started.state).toBe("running");
      expect((yield* runs.start(input)).state).toBe("running");
      yield* Deferred.succeed(release, undefined);
      const finished = yield* settled(runs, input.reviewId);
      expect(finished).toMatchObject({
        state: "finished",
        durationMs: 30_000,
        output: "### 1. Fail-open authentication",
        failure: null,
      });
      expect(calls).toBe(1);
      // A later process (or a demo opened days later) reads the stored record.
      const reopened = Runs.make(directory, async () => {
        throw new Error("must not run again");
      });
      expect((yield* reopened.get(input.reviewId))?.state).toBe("finished");
      expect((yield* reopened.start(input)).state).toBe("finished");
    }).pipe(Effect.scoped),
  );

  it.live("records a failed run with a fixed reason and allows a new attempt", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      let calls = 0;
      const runs = Runs.make(directory, async () => {
        calls += 1;
        if (calls === 1) throw new Error("opencode: secret path /Users/someone");
        return record();
      });
      yield* runs.start(input);
      const failed = yield* settled(runs, input.reviewId);
      expect(failed.state).toBe("failed");
      expect(failed.failure).toBe("The plain review could not start for this change.");
      expect(JSON.stringify(failed)).not.toContain("/Users/someone");
      yield* runs.start(input);
      expect((yield* settled(runs, input.reviewId)).state).toBe("finished");
    }).pipe(Effect.scoped),
  );

  it.live("a timed-out run is failed, not finished", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const runs = Runs.make(directory, async () => record({ timedOut: true, exitCode: null }));
      yield* runs.start(input);
      const result = yield* settled(runs, input.reviewId);
      expect(result).toMatchObject({ state: "failed", failure: "The plain review timed out." });
    }).pipe(Effect.scoped),
  );

  it.live("an unknown review has no baseline", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      expect(yield* Runs.make(directory).get("missing")).toBeNull();
    }).pipe(Effect.scoped),
  );
});
