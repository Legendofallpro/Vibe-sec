import { expect, it, vi } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import * as Responses from "./OpenAIResponsesRunner.ts";
import * as Messages from "./AnthropicMessagesRunner.ts";
import * as Chat from "./ChatCompletionsRunner.ts";

const ports = [
  { name: "Chat", service: Chat.ChatHttp, code: "CHAT_TRANSPORT" },
  { name: "Responses", service: Responses.ResponsesHttp, code: "RESPONSES_TRANSPORT" },
  { name: "Messages", service: Messages.MessagesHttp, code: "MESSAGES_TRANSPORT" },
] as const;
const layer = Layer.mergeAll(Responses.httpLayer, Messages.httpLayer, Chat.httpLayer);
it.effect.each(ports)(
  "$name production HTTP admits only an exact SSE MIME and preserves protocol auth",
  ({ name, service, code }) =>
    Effect.gen(function* () {
      const http = yield* service;
      const signal = new AbortController().signal;
      const request = {
        endpoint: "https://private.invalid/protocol",
        key: "synthetic-http-private",
        body: { stream: true, model: "engine-model" },
      };
      const fetch = vi.spyOn(globalThis, "fetch");
      try {
        for (const mime of [
          "text/event-stream; charset=utf-8",
          "Text/Event-Stream ; charset=utf-8",
          "text/event-stream-bogus",
          "application/json",
        ]) {
          let cancelled = false;
          fetch.mockResolvedValueOnce(
            new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(Buffer.from("data: ok\n\n"));
                  controller.close();
                },
                cancel() {
                  cancelled = true;
                },
              }),
              { headers: { "content-type": mime } },
            ),
          );
          const before = fetch.mock.calls.length;
          const response = yield* Effect.result(http.post(request, signal));
          const valid =
            mime === "text/event-stream; charset=utf-8" ||
            mime === "Text/Event-Stream ; charset=utf-8";
          expect(response._tag).toBe(valid ? "Success" : "Failure");
          if (response._tag === "Success")
            expect(Buffer.concat(yield* Stream.runCollect(response.success)).toString()).toBe(
              "data: ok\n\n",
            );
          else {
            expect(response.failure.code).toBe(code);
            expect(cancelled).toBe(true);
          }
          expect(fetch.mock.calls.length).toBe(before + 1);
          const [endpoint, init] = fetch.mock.calls.at(-1)!;
          expect(endpoint).toBe(request.endpoint);
          expect(init).toMatchObject({
            method: "POST",
            redirect: "error",
            body: '{"stream":true,"model":"engine-model"}',
          });
          const headers = new Headers(init?.headers);
          expect(headers.get("accept")).toBe("text/event-stream");
          expect(headers.get("content-type")).toBe("application/json");
          expect(headers.get(name === "Messages" ? "x-api-key" : "authorization")).toBe(
            name === "Messages" ? request.key : `Bearer ${request.key}`,
          );
          expect(headers.get("anthropic-version")).toBe(name === "Messages" ? "2023-06-01" : null);
          expect(init?.body).not.toContain(request.key);
        }
      } finally {
        fetch.mockRestore();
      }
    }).pipe(Effect.provide(layer)),
);

it.effect.each(ports)(
  "$name production HTTP masks failures, consumes once and cancels a rejected body",
  ({ service, code }) =>
    Effect.gen(function* () {
      const http = yield* service;
      const fetch = vi.spyOn(globalThis, "fetch");
      try {
        for (const mode of ["status", "missing-body", "fetch", "stream"] as const) {
          let cancelled = false;
          const stream = new ReadableStream({
            start(controller) {
              if (mode === "stream") controller.error(new Error("synthetic-http-private"));
            },
            cancel() {
              cancelled = true;
            },
          });
          if (mode === "fetch") fetch.mockRejectedValueOnce(new Error("synthetic-http-private"));
          else
            fetch.mockResolvedValueOnce(
              new Response(mode === "missing-body" ? null : stream, {
                status: mode === "status" ? 400 : 200,
                headers: { "content-type": "text/event-stream" },
              }),
            );
          const before = fetch.mock.calls.length;
          const result = yield* Effect.result(
            http
              .post(
                {
                  endpoint: "https://private.invalid/protocol",
                  key: "synthetic-http-private",
                  body: {},
                },
                new AbortController().signal,
              )
              .pipe(Effect.flatMap(Stream.runCollect)),
          );
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure") {
            expect(result.failure.code).toBe(code);
            expect(result.failure.retry).toBe("uncertain");
          }
          expect(JSON.stringify(result)).not.toMatch(/synthetic-http-private|private.invalid/);
          expect(fetch.mock.calls.length).toBe(before + 1);
          if (mode === "status") expect(cancelled).toBe(true);
        }
      } finally {
        fetch.mockRestore();
      }
    }).pipe(Effect.provide(layer)),
);

it.effect.each(ports)("$name stream interruption awaits reader cleanup", ({ service }) =>
  Effect.gen(function* () {
    const http = yield* service;
    const entered = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      let begin: (() => void) | undefined;
      let dispose: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        begin = resolve;
      });
      const completed = new Promise<void>((resolve) => {
        dispose = resolve;
      });
      fetch.mockResolvedValueOnce(
        new Response(
          new ReadableStream(
            {
              pull() {
                begin?.();
                return new Promise(() => {});
              },
              async cancel() {
                dispose?.();
              },
            },
            { highWaterMark: 0 },
          ),
          { headers: { "content-type": "text/event-stream" } },
        ),
      );
      const stream = yield* http.post(
        { endpoint: "https://private.invalid/protocol", key: "synthetic-private", body: {} },
        new AbortController().signal,
      );
      const fiber = yield* Stream.runDrain(stream).pipe(Effect.forkChild);
      yield* Effect.promise(() => started).pipe(
        Effect.andThen(Deferred.succeed(entered, undefined)),
      );
      yield* Deferred.await(entered);
      yield* Fiber.interrupt(fiber);
      yield* Effect.promise(() => completed).pipe(
        Effect.andThen(Deferred.succeed(cleaned, undefined)),
      );
      yield* Deferred.await(cleaned);
      expect(fetch.mock.calls).toHaveLength(1);
    } finally {
      fetch.mockRestore();
    }
  }).pipe(Effect.provide(layer)),
);

it.effect.each(ports)(
  "$name interrupted acquisition aborts fetch and awaits late body disposal",
  ({ service }) =>
    Effect.gen(function* () {
      const http = yield* service;
      const finished = yield* Deferred.make<void>();
      let enter: (() => void) | undefined;
      let cancel: (() => void) | undefined;
      let release: (() => void) | undefined;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const cancelling = new Promise<void>((resolve) => {
        cancel = resolve;
      });
      const disposal = new Promise<void>((resolve) => {
        release = resolve;
      });
      let signal: AbortSignal | undefined;
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(
        (_endpoint, init) =>
          new Promise<Response>((resolve) => {
            signal = init?.signal ?? undefined;
            signal?.addEventListener(
              "abort",
              () =>
                resolve(
                  new Response(
                    new ReadableStream(
                      {
                        cancel: async () => {
                          cancel?.();
                          await disposal;
                        },
                      },
                      { highWaterMark: 0 },
                    ),
                    { headers: { "content-type": "text/event-stream" } },
                  ),
                ),
              { once: true },
            );
            enter?.();
          }),
      );
      try {
        const request = yield* http
          .post(
            { endpoint: "https://private.invalid/protocol", key: "synthetic-private", body: {} },
            new AbortController().signal,
          )
          .pipe(Effect.forkChild);
        yield* Effect.promise(() => entered);
        const interrupt = yield* Fiber.interrupt(request).pipe(
          Effect.andThen(Deferred.succeed(finished, undefined)),
          Effect.forkChild,
        );
        yield* Effect.promise(() => cancelling);
        expect(signal?.aborted).toBe(true);
        expect(yield* Deferred.isDone(finished)).toBe(false);
        release?.();
        yield* Fiber.join(interrupt);
        expect(yield* Deferred.isDone(finished)).toBe(true);
        expect(fetch.mock.calls).toHaveLength(1);
      } finally {
        release?.();
        fetch.mockRestore();
      }
    }).pipe(Effect.provide(layer)),
);
