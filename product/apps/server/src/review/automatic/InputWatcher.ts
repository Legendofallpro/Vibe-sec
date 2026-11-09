import * as NodeFS from "node:fs";
import * as C from "@t3tools/contracts";
import { Clock, Context, Duration, Effect, Fiber, Layer, Queue } from "effect";

export const SETTLING_MS = 750;
export const MAX_COALESCING_MS = 5_000;

interface Burst {
  readonly firstAt: number;
  readonly reasons: Set<C.MonitorReason>;
  debounce: Fiber.Fiber<void, never> | null;
  cap: Fiber.Fiber<void, never> | null;
}

/**
 * Coalesce a continuous stream of input signals. Capture is attempted 750 ms after the latest
 * event, but never later than five seconds after the first event in the burst.
 */
export class InputWatcher extends Context.Service<
  InputWatcher,
  {
    readonly watch: (
      key: string,
      root: string | null,
      handler: Effect.Effect<void, C.ReviewError>,
    ) => Effect.Effect<void, C.ReviewError>;
    readonly stop: (key: string) => Effect.Effect<void>;
    readonly observe: (key: string, reason: C.MonitorReason) => Effect.Effect<void>;
  }
>()("t3/review/automatic/InputWatcher") {}

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const bursts = new Map<string, Burst>();
  const handlers = new Map<string, Effect.Effect<void, C.ReviewError>>();
  const active = new Set<string>();
  const waiting = new Set<string>();
  const watchers = new Map<string, NodeFS.FSWatcher>();

  const flush = (key: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (active.has(key)) {
        waiting.add(key);
        return;
      }
      active.add(key);
      let again = true;
      while (again) {
        again = false;
        const burst = bursts.get(key);
        if (!burst || burst.reasons.size === 0) break;
        bursts.delete(key);
        if (burst.debounce) yield* Fiber.interrupt(burst.debounce).pipe(Effect.ignore);
        if (burst.cap) yield* Fiber.interrupt(burst.cap).pipe(Effect.ignore);
        const handler = handlers.get(key);
        if (handler) yield* handler.pipe(Effect.catch(() => Effect.void));
        const next = bursts.get(key);
        if (next && next.reasons.size > 0) again = true;
      }
      active.delete(key);
      if (waiting.delete(key)) yield* flush(key);
    });

  const schedule = (key: string, burst: Burst): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (burst.debounce) yield* Fiber.interrupt(burst.debounce).pipe(Effect.ignore);
      burst.debounce = yield* Effect.forkIn(
        Effect.sleep(Duration.millis(SETTLING_MS)).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const current = bursts.get(key);
              if (current === burst) burst.debounce = null;
              return flush(key);
            }),
          ),
        ),
        scope,
      );
      if (burst.cap === null)
        burst.cap = yield* Effect.forkIn(
          Effect.sleep(Duration.millis(MAX_COALESCING_MS)).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                const current = bursts.get(key);
                if (current === burst) burst.cap = null;
                return flush(key);
              }),
            ),
          ),
          scope,
        );
    });

  const observe = (key: string, reason: C.MonitorReason) =>
    Effect.gen(function* () {
      if (!handlers.has(key)) return;
      const now = yield* Clock.currentTimeMillis;
      let burst = bursts.get(key);
      if (!burst) {
        burst = { firstAt: now, reasons: new Set(), debounce: null, cap: null };
        bursts.set(key, burst);
      }
      burst.reasons.add(reason);
      yield* schedule(key, burst);
    });

  const watch = (key: string, root: string | null, handler: Effect.Effect<void, C.ReviewError>) =>
    Effect.gen(function* () {
      handlers.set(key, handler);
      if (root === null) return;
      const queue = yield* Queue.unbounded<C.MonitorReason>();
      yield* Effect.forkIn(
        Effect.forever(Queue.take(queue).pipe(Effect.flatMap((reason) => observe(key, reason)))),
        scope,
      );
      const watcher = yield* Effect.sync(() => {
        try {
          return NodeFS.watch(root, { recursive: true }, () => {
            Effect.runFork(Queue.offer(queue, "files"));
          });
        } catch {
          return null;
        }
      });
      if (watcher) watchers.set(key, watcher);
    });

  const stop = (key: string) =>
    Effect.gen(function* () {
      handlers.delete(key);
      active.delete(key);
      waiting.delete(key);
      const burst = bursts.get(key);
      if (burst) {
        if (burst.debounce) yield* Fiber.interrupt(burst.debounce).pipe(Effect.ignore);
        if (burst.cap) yield* Fiber.interrupt(burst.cap).pipe(Effect.ignore);
        bursts.delete(key);
      }
      const watcher = watchers.get(key);
      if (watcher) watcher.close();
      watchers.delete(key);
    });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    }),
  );

  return InputWatcher.of({ watch, stop, observe });
});

export const layer = Layer.effect(InputWatcher, make);
