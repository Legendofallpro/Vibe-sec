import type * as C from "@t3tools/contracts";
import { Effect, Stream } from "effect";

/** One owned POST/SSE acquisition. Each protocol supplies explicit headers and a fixed masked error. */
export const postEventStream = (
  request: {
    readonly endpoint: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: C.JsonObject;
    readonly serializedBody: string;
  },
  signal: AbortSignal,
  transportError: () => C.ReviewError,
): Effect.Effect<Stream.Stream<Uint8Array, C.ReviewError>, C.ReviewError> =>
  Effect.suspend(() => {
    try {
      if (
        request.body === null ||
        typeof request.body !== "object" ||
        Array.isArray(request.body) ||
        typeof request.serializedBody !== "string" ||
        Buffer.byteLength(request.serializedBody) > 1024 * 1024 ||
        JSON.stringify(request.body) !== request.serializedBody
      )
        return Effect.fail(transportError());
    } catch {
      return Effect.fail(transportError());
    }
    return Effect.callback((resume, interrupted) => {
      const pending = (async () => {
        const response = await fetch(request.endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([signal, interrupted]),
          headers: request.headers,
          body: request.serializedBody,
        });
        if (
          !response.ok ||
          response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
            "text/event-stream" ||
          !response.body
        ) {
          await response.body?.cancel();
          throw transportError();
        }
        return response;
      })();
      pending.then(
        (response) =>
          resume(
            Effect.succeed(
              Stream.fromReadableStream({
                evaluate: () => response.body!,
                onError: transportError,
              }),
            ),
          ),
        () => resume(Effect.fail(transportError())),
      );
      // Interruption must settle acquisition and dispose even a late response before returning.
      return Effect.promise(async () => {
        const response = await pending.catch(() => undefined);
        await response?.body?.cancel().catch(() => undefined);
      });
    });
  });
