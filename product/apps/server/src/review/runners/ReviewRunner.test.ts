import { describe, expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import * as Runner from "./ReviewRunner.ts";

const artifact = {
  role: "discovery",
  candidates: [],
  reviewedPaths: ["app.ts"],
  unreviewedPaths: [],
};
const json = JSON.stringify(artifact);
const fenced = (language: string, body: string) => `\`\`\`${language}\n${body}\n\`\`\``;

describe("final role artifact extraction", () => {
  it.effect.each([
    ["a bare object", json],
    ["surrounding whitespace", `\n\t ${json} \r\n`],
    ["a ```json fence", fenced("json", json)],
    ["a plain ``` fence", fenced("", json)],
    ["whitespace outside a fence", ` \n${fenced("json", json)}\n `],
    ["a CRLF fence", `\`\`\`json\r\n${json}\r\n\`\`\``],
    ["a fence without a newline before the closer", `\`\`\`json\n${json}\`\`\``],
  ] as const)("accepts %s", ([, text]) =>
    Effect.gen(function* () {
      expect(yield* Runner.parseFinalArtifact(text)).toEqual(artifact);
    }),
  );

  it.effect.each([
    ["prose before the object", `Here is the artifact:\n${json}`, "text outside the JSON object"],
    ["prose after the object", `${json}\nHope that helps.`, "text outside the JSON object"],
    ["two objects", `${json}\n${json}`, "text outside the JSON object"],
    ["a truncated object", json.slice(0, -1), "stopped before the JSON object was complete"],
    ["no JSON at all", "I could not complete this review.", "was not valid JSON"],
    ["a non-JSON fence language", fenced("javascript", json), "Markdown code fence"],
    ["prose outside a fence", `${fenced("json", json)}\nDone.`, "Markdown code fence"],
    [
      "two fenced objects",
      `${fenced("json", json)}\n${fenced("json", json)}`,
      "Markdown code fence",
    ],
  ] as const)("rejects %s with a repairable reason", ([, text, reason]) =>
    Effect.gen(function* () {
      const result = yield* Runner.parseFinalArtifact(text).pipe(Effect.result);
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.code).toBe("INVALID_OUTPUT");
        expect(result.failure.message).toContain(reason);
        expect(result.failure.message).not.toContain("reviewedPaths");
      }
    }),
  );

  it.effect("never echoes the rejected reply into the repair reason", () =>
    Effect.gen(function* () {
      const reply = "Here is the artifact:\n" + json;
      const result = yield* Runner.parseFinalArtifact(reply).pipe(Effect.result);
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.message).not.toContain("Here is the artifact");
        expect(result.failure.message).not.toContain(json);
      }
    }),
  );
});

describe("task time cap", () => {
  const taskWith = (taskMs: number, jobMs: number) =>
    ({ remaining: { taskMs, jobMs } }) as Parameters<typeof Runner.bounded>[0];
  /** Starts a task that never finishes and reports whether its signal aborted after the delay. */
  const abortedAfter = async (taskMs: number, jobMs: number, advanceMs: number) => {
    vi.useFakeTimers();
    try {
      let seen: AbortSignal | undefined;
      const running = Effect.runPromise(
        Runner.bounded(taskWith(taskMs, jobMs), new AbortController().signal, (signal) =>
          Effect.callback<never, never>(() => {
            seen = signal;
          }),
        ).pipe(Effect.ignore),
      );
      await vi.advanceTimersByTimeAsync(advanceMs);
      const aborted = seen?.aborted ?? false;
      await vi.advanceTimersByTimeAsync(1);
      await running;
      return aborted;
    } finally {
      vi.useRealTimers();
    }
  };

  it("aborts a task at seven minutes but not before", async () => {
    expect(await abortedAfter(9000000, 9000000, 419999)).toBe(false);
  });
  it("aborts at the seven-minute cap when more time remains", async () => {
    expect(await abortedAfter(9000000, 9000000, 420000)).toBe(true);
  });
  it("still honors a shorter remaining task time", async () => {
    expect(await abortedAfter(60000, 9000000, 60000)).toBe(true);
  });
});
