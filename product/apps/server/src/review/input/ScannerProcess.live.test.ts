/** Opt-in synthetic protocol qualification; physical pinning lives in PhysicalPreparationRig. */
import { expect, it } from "@effect/vitest";
import { Clock, Deferred, Effect, Fiber, Layer } from "effect";
import * as Physical from "../testkit/PhysicalPreparationRig.ts";
import * as Rig from "../testkit/PreparationRig.ts";
import * as Containers from "../worker/ContainerController.ts";
import type * as Configuration from "./PreparationConfiguration.ts";
import * as Scanner from "./ScannerProcess.ts";
import * as Preparation from "./SecretPreparation.ts";

const live = it.live.skipIf(process.env.SECRET_PREPARATION_LIVE !== "1");
const absentLookup = () => Effect.succeed({ state: "absent" as const });
const descriptors: ReadonlyArray<Configuration.StandaloneRuleDescriptor> = [
  {
    id: "fixture-rule",
    contentRegex: "secret=([A-Za-z0-9_-]{16,})",
    secretGroup: 1,
    keywords: ["secret"],
  },
  {
    id: "fixture-multiline",
    contentRegex: "(?s)BEGIN SYNTHETIC KEY\\n([A-Z0-9\\n]+)\\nEND SYNTHETIC KEY",
    secretGroup: 1,
    keywords: ["SYNTHETIC"],
  },
];

const protocolRules = {
  descriptors,
  declaredClasses: ["synthetic protocol markers only"],
  omissions: ["No production secret coverage qualification"],
};
const physicalDeclaration = Physical.declaration(protocolRules);

const marker = "secret=QUALIFICATION_ONLY_123456";
const maskedMarker = "*".repeat(Buffer.byteLength(marker));
const multiline = "BEGIN SYNTHETIC KEY\nABCDEFGHIJKLMNOP\nQRSTUVWXYZ012345\nEND SYNTHETIC KEY\n";
const maximumUnit = "public text\n".repeat(5458) + " ".repeat(40);
const origin = { kind: "requirement", requirementIndex: 0, field: "text" } as const;

const qualifySession = (fixture: Physical.SessionFixture) =>
  Physical.qualifySession(protocolRules, fixture);

live("physical clean exit 0 and empty report are accepted by the real session", () =>
  qualifySession({
    text: "ordinary public text\n",
    expectedText: "ordinary public text\n",
    exitCode: 0,
  }),
);

live("physical finding exit 10 and unredacted report produce an exact masked view", () =>
  qualifySession({ text: `${marker}\n`, expectedText: `${maskedMarker}\n`, exitCode: 10 }),
);

live("physical repeated findings preserve Unicode and CRLF outside every exact match", () =>
  qualifySession({
    text: `日本語🙂 ${marker}\r\n${marker}\r\n`,
    expectedText: `日本語🙂 ${maskedMarker}\r\n${maskedMarker}\r\n`,
    exitCode: 10,
  }),
);

live("physical multiline matches preserve each original line boundary", () =>
  qualifySession({
    text: multiline,
    expectedText: `${"*".repeat(19)}\n${"*".repeat(16)}\n${"*".repeat(16)}\n${"*".repeat(17)}\n`,
    exitCode: 10,
  }),
);

live("physical BOM and unterminated final line retain their exact bytes", () =>
  qualifySession({ text: `\uFEFF${marker}`, expectedText: `\uFEFF${maskedMarker}`, exitCode: 10 }),
);

live("physical inline gitleaks allow cannot suppress a synthetic finding", () =>
  qualifySession({
    text: `${marker} // gitleaks:allow\n`,
    expectedText: `${maskedMarker} // gitleaks:allow\n`,
    exitCode: 10,
  }),
);

live("physical scanner leaves base64 text unchanged when decoding is disabled", () => {
  const encoded = Buffer.from(marker).toString("base64");
  return qualifySession({ text: encoded, expectedText: encoded, exitCode: 0 });
});

live("physical scanner accepts a valid 65536 byte unit", () =>
  qualifySession({ text: maximumUnit, expectedText: maximumUnit, exitCode: 0 }),
);

live("a 65537 byte unit is withheld before physical scanner acquisition", () =>
  qualifySession({
    text: maximumUnit + " ",
    expectedText: null,
    exitCode: null,
    reason: "unit-limit",
  }),
);

live("a line over 32768 bytes is withheld before physical scanner acquisition", () =>
  qualifySession({
    text: "x".repeat(32769),
    expectedText: null,
    exitCode: null,
    reason: "line-limit",
  }),
);

live("257 physical findings withhold the complete unit", () =>
  qualifySession({
    text: `${marker}\n`.repeat(257),
    expectedText: null,
    exitCode: 10,
    reason: "finding-limit",
  }),
);

live("NUL is rejected while constructing material before any scanner acquisition", () =>
  Effect.gen(function* () {
    yield* physicalDeclaration;
    const text = "synthetic public text\0";
    yield* Rig.directFixture({ requirement: text, lookup: absentLookup }).use(
      ({ job, session, preparationStore }) =>
        Effect.gen(function* () {
          yield* session.close();
          const result = yield* Effect.result(Preparation.materialFromString(job.id, origin, text));
          expect(result._tag).toBe("Failure");
          expect(yield* preparationStore.list(job.id)).toEqual([]);
        }),
    );
  }),
);

live("cancellation closes a real stdin child before owned capacity can be reused", () =>
  Effect.gen(function* () {
    const physical = yield* physicalDeclaration;
    const actualIO = yield* Scanner.ScannerProcessIO.pipe(Effect.provide(Scanner.nodeIOLayer));
    const acquired = yield* Deferred.make<void>();
    const returnChild = yield* Deferred.make<void>();
    const childClosed = yield* Deferred.make<void>();
    const retainedClosed = yield* Deferred.make<void>();
    const queued = yield* Deferred.make<void>();
    const capacityEntered = yield* Deferred.make<void>();
    // This test aborts the child independently while its owning test fiber stays alive.
    const control = new AbortController();
    const retained: Effect.Effect<void>[] = [];
    const heldIO: Scanner.ScannerProcessIO["Service"] = {
      acquire: (invocation) =>
        Effect.gen(function* () {
          const child = yield* actualIO.acquire(invocation);
          yield* Deferred.succeed(acquired, undefined);
          // The actual spawned child waits for stdin until the abort has been issued.
          yield* Deferred.await(returnChild);
          expect(control.signal.aborted).toBe(true);
          return {
            ...child,
            closed: child.closed.pipe(Effect.tap(() => Deferred.succeed(childClosed, undefined))),
          };
        }),
    };
    yield* Rig.directFixture({ requirement: marker, lookup: absentLookup }).use(
      ({ job, task, session }) =>
        Effect.gen(function* () {
          yield* session.close();
          yield* Effect.gen(function* () {
            const scanner = yield* Scanner.ScannerProcess;
            const capacity = yield* Containers.ExecutionCapacity;
            const running = yield* Effect.forkChild(
              scanner.run(
                {
                  ...physical,
                  reviewId: job.id,
                  taskId: task.id,
                  input: Buffer.from(marker),
                  deadline: (yield* Clock.currentTimeMillis) + 5000,
                },
                control.signal,
                {
                  retainUntil: (_task, stopped) =>
                    Effect.sync(() => {
                      retained.push(stopped);
                    }),
                },
              ),
            );
            const acquisition = yield* Effect.raceFirst(
              Deferred.await(acquired).pipe(Effect.as("acquired" as const)),
              Fiber.join(running).pipe(Effect.as("completed" as const)),
            );
            if (acquisition === "completed")
              return yield* new Physical.QualificationError({
                check: "controller completed before physical child acquisition",
              });
            expect(retained).toHaveLength(1);
            const closure = yield* Effect.forkChild(
              retained[0]!.pipe(
                Effect.andThen(
                  Effect.gen(function* () {
                    expect(yield* Deferred.isDone(childClosed)).toBe(true);
                    yield* Deferred.succeed(retainedClosed, undefined);
                  }),
                ),
              ),
            );
            const worker = yield* Effect.forkChild(
              Deferred.succeed(queued, undefined).pipe(
                Effect.andThen(
                  capacity.withJob(
                    job.id,
                    Effect.gen(function* () {
                      expect(yield* Deferred.isDone(childClosed)).toBe(true);
                      yield* Deferred.succeed(capacityEntered, undefined);
                    }),
                  ),
                ),
              ),
            );
            yield* Deferred.await(queued);
            expect(yield* Deferred.isDone(childClosed)).toBe(false);
            expect(yield* Deferred.isDone(retainedClosed)).toBe(false);
            expect(yield* Deferred.isDone(capacityEntered)).toBe(false);
            control.abort();
            yield* Deferred.succeed(returnChild, undefined);
            const result = yield* Fiber.join(running);
            expect(result.reason).toBe("cancelled");
            expect(result.report).toBeNull();
            expect(["terminated", "killed"]).toContain(result.termination);
            yield* Deferred.await(childClosed);
            yield* Fiber.join(closure);
            yield* Fiber.join(worker);
            expect(yield* Deferred.isDone(capacityEntered)).toBe(true);
          }).pipe(
            Effect.provide(
              Scanner.layer.pipe(
                Layer.provideMerge(Containers.capacityLayer),
                Layer.provide(Layer.succeed(Scanner.ScannerProcessIO, heldIO)),
              ),
            ),
            Effect.ensuring(
              Effect.sync(() => control.abort()).pipe(
                Effect.andThen(Deferred.succeed(returnChild, undefined)),
                Effect.andThen(Effect.suspend(() => Effect.all(retained).pipe(Effect.asVoid))),
              ),
            ),
          );
        }),
    );
  }),
);
