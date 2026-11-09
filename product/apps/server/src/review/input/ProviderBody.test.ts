import { expect, it } from "@effect/vitest";
import * as C from "@t3tools/contracts";
import { Effect, Schema, Stream } from "effect";
import * as Definitions from "../runners/ReviewToolDefinitions.ts";
import * as Rig from "../testkit/PreparationRig.ts";
import * as Input from "./ModelInput.ts";
import * as Scanner from "./ScannerProcess.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";

const decodeCheckRequest = Schema.decodeUnknownSync(C.CheckRequest);
const responseBody = (
  task: C.RoleTask,
  context: C.JsonObject,
  history: ReadonlyArray<C.JsonObject> = [],
): C.JsonObject => ({
  model: task.route.model,
  store: false,
  stream: true,
  include: ["reasoning.encrypted_content"],
  parallel_tool_calls: false,
  instructions: "Review only the assigned source.",
  tools: Definitions.toolDefinitions.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    strict: true,
    parameters: Definitions.inputSchema(tool.schema),
  })),
  input: [{ role: "user", content: JSON.stringify(context) }, ...history],
});
const selected = (input: Input.ModelInput["Service"], task: C.RoleTask) =>
  input.registerSelected(task, task.route.connectionId, "task4-selected-key");
const call = (
  name = "snapshot_read",
  args: C.JsonObject = { snapshot: "task", path: "app.ts" },
): C.JsonObject => ({
  type: "function_call",
  id: "item",
  call_id: "call",
  name,
  arguments: JSON.stringify(args),
  status: "completed",
});

it.effect.each([
  {
    name: "encrypted reasoning",
    item: { type: "reasoning", id: "reason", summary: [], encrypted_content: "opaque" },
  },
  {
    name: "unknown reasoning",
    item: { type: "reasoning", id: "reason", summary: [], extra: "opaque" },
  },
  {
    name: "unknown summary",
    item: { type: "reasoning", id: "reason", summary: [{ type: "encrypted", text: "opaque" }] },
  },
  {
    name: "annotation",
    item: {
      type: "message",
      id: "message",
      role: "assistant",
      status: "completed",
      content: [
        {
          type: "output_text",
          text: "ordinary",
          annotations: [{ type: "url_citation", url: "opaque" }],
        },
      ],
    },
  },
  {
    name: "typed image",
    item: {
      type: "message",
      id: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "input_image", image_url: "data:image/png;base64,opaque" }],
    },
  },
  {
    name: "typed tool attachment",
    item: call("snapshot_read", {
      snapshot: "task",
      path: "app.ts",
      encoding: "base64",
      data: "opaque",
    }),
  },
])("prepared_closed_history_refuses_$name", ({ item }) => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input, store }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const context = yield* input.context(task);
      const result = yield* Effect.result(
        input.finalizeProviderBody(
          task,
          "responses",
          task.route.connectionId,
          responseBody(task, context, [item]),
          "task4-selected-key",
        ),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") expect(result.failure.code).toBe("MODEL_INPUT_UNSUPPORTED");
      expect(
        (yield* store.events(task.reviewId)).some(
          (event) => event.type === "secret-preparation.body-finalized",
        ),
      ).toBe(false);
    }),
  );
});

it.effect.each(["fixture-model", "snapshot_read", "parameters"])(
  "prepared_fixed_structure_conflict_%s",
  (key) => {
    const rig = Rig.directFixture({ fallbackKey: key });
    return rig.use(({ task, input, store }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        const result = yield* Effect.result(
          input.finalizeProviderBody(
            task,
            "responses",
            task.route.connectionId,
            responseBody(task, context),
            "task4-selected-key",
          ),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure.code).toBe("MODEL_INPUT_STRUCTURE_CONFLICT");
        expect(
          (yield* store.events(task.reviewId)).some(
            (event) => event.type === "secret-preparation.body-finalized",
          ),
        ).toBe(false);
      }),
    );
  },
);

it.effect("prepared_result_receipt_requires_exact_successfully_published_bytes", () => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const context = yield* input.context(task);
      const source = yield* input.source(task, task.snapshotId, "app.ts");
      for (const content of [
        { ...source, rawDigest: "forged" },
        {
          artifactId: source.artifactId,
          snapshotId: source.snapshotId,
          content: { text: "arbitrary raw" },
        },
      ]) {
        const result = yield* Effect.result(
          input.finalizeProviderBody(
            task,
            "responses",
            task.route.connectionId,
            responseBody(task, context, [
              call(),
              { type: "function_call_output", call_id: "call", output: JSON.stringify(content) },
            ]),
            "task4-selected-key",
          ),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") expect(result.failure.code).toBe("PREPARATION_UNAVAILABLE");
      }
    }),
  );
});

it.effect("prepared_all_original_refs_are_checked_after_later_provider_discovery", () => {
  const needle = "pending-discovery";
  const io: Scanner.ScannerProcessIO["Service"] = {
    acquire: (invocation) =>
      Effect.sync(() => {
        const found = Buffer.from(invocation.input).toString("utf8") === `discover ${needle}`;
        return {
          writeInput: () => Effect.void,
          closeInput: () => Effect.void,
          stdout: Stream.make(
            Buffer.from(
              found
                ? JSON.stringify([{ RuleID: "fixture-rule", Match: needle, Secret: needle }])
                : "[]",
            ),
          ),
          stderr: Stream.empty,
          terminate: () => Effect.void,
          kill: () => Effect.void,
          closed: Effect.succeed({ exitCode: found ? 10 : 0 }),
        };
      }),
  };
  const rig = Rig.directFixture({ requirement: needle, scannerIO: io });
  return rig.use(({ task, input, store }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const old = yield* input.context(task);
      const message = {
        type: "message",
        id: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: `discover ${needle}`, annotations: [] }],
      };
      const stale = yield* Effect.result(
        input.finalizeProviderBody(
          task,
          "responses",
          task.route.connectionId,
          responseBody(task, old, [message]),
          "task4-selected-key",
        ),
      );
      expect(stale._tag).toBe("Failure");
      if (stale._tag === "Failure") expect(stale.failure.code).toBe("PREPARATION_UNAVAILABLE");
      expect(
        (yield* store.events(task.reviewId)).some(
          (event) => event.type === "secret-preparation.body-finalized",
        ),
      ).toBe(false);
      const fresh = yield* input.context(task);
      const finalized = yield* input.finalizeProviderBody(
        task,
        "responses",
        task.route.connectionId,
        responseBody(task, fresh),
        "task4-selected-key",
      );
      expect(finalized.serializedBody).not.toContain(needle);
    }),
  );
});

const checkResult = (task: C.RoleTask, index = 0) =>
  decodeCheckRequest({
    taskId: task.id,
    snapshotId: task.snapshotId,
    checkId: `check-${index}`,
    sourceArtifactId: "source",
    variantArtifactId: null,
    assertionRequirementIds: [],
    profile: "vitest",
    targetId: null,
  });
it.effect("prepared_no_provenance_check_result_receipt_cannot_be_rebound", () => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input, keys }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      const value = checkResult(task);
      const original = yield* input.projectResult(task, "check-request", value);
      expect(original.preparation).toBeUndefined();
      keys.set(task.route.connectionId, "task4-revised-key");
      expect(
        (yield* Effect.result(
          input.registerSelected(task, task.route.connectionId, "task4-revised-key"),
        ))._tag,
      ).toBe("Failure");
      const ambiguous = yield* Effect.result(input.projectResult(task, "check-request", value));
      expect(ambiguous._tag).toBe("Failure");
      if (ambiguous._tag === "Failure")
        expect(ambiguous.failure.code).toBe("PREPARATION_UNAVAILABLE");
    }),
  );
});

it.effect("prepared_successful_receipt_metadata_has_finite_task_cap", () => {
  const rig = Rig.directFixture();
  return rig.use(({ task, input }) =>
    Effect.gen(function* () {
      yield* selected(input, task);
      for (let i = 0; i < 256; i++)
        yield* input.projectResult(task, "check-request", checkResult(task, i));
      const result = yield* Effect.result(
        input.projectResult(task, "check-request", checkResult(task, 256)),
      );
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") expect(result.failure.code).toBe("PREPARATION_UNAVAILABLE");
    }),
  );
});

it.effect.each(["transaction", "cancel-after-record"] as const)(
  "prepared_body_record_is_required_and_rechecks_admission: %s",
  (mode) => {
    const rig = Rig.directFixture();
    return rig.use(({ task, input, store }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        const sql = yield* SqlClient.SqlClient;
        if (mode === "transaction")
          yield* sql`CREATE TRIGGER secret_preparation_task_4_body_failure BEFORE INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'secret-preparation.body-finalized' BEGIN SELECT RAISE(ABORT, 'synthetic body record refusal'); END`;
        else
          yield* sql`CREATE TRIGGER secret_preparation_task_4_body_cancel AFTER INSERT ON review_events WHEN json_extract(NEW.body, '$.type') = 'secret-preparation.body-finalized' BEGIN UPDATE review_jobs SET body = json_set(body, '$.state', 'cancelled', '$.cancellationReason', 'synthetic input stop') WHERE id = NEW.review_id; END`;
        const result = yield* Effect.result(
          input.finalizeProviderBody(
            task,
            "responses",
            task.route.connectionId,
            responseBody(task, context),
            "task4-selected-key",
          ),
        );
        expect(result._tag).toBe("Failure");
        const records = (yield* store.events(task.reviewId)).filter(
          (event) => event.type === "secret-preparation.body-finalized",
        );
        expect(records).toHaveLength(mode === "transaction" ? 0 : 1);
      }),
    );
  },
);

it.effect.each(["units", "bytes"] as const)(
  "prepared_provider_captures_share_job_caps: %s",
  (limit) => {
    const rig = Rig.directFixture();
    return rig.use(({ task, input, store, preparationStore }) =>
      Effect.gen(function* () {
        yield* selected(input, task);
        const context = yield* input.context(task);
        // Caps count distinct content, so each round carries new history rather than a resend.
        const bodyFor = (round: number) =>
          responseBody(task, context, [
            {
              type: "message",
              id: "bounded-history",
              role: "assistant",
              status: "completed",
              content: Array.from({ length: limit === "units" ? 80 : 70 }, (_, index) => ({
                type: "output_text",
                text:
                  limit === "units"
                    ? `ordinary provider text ${round}-${index}`
                    : `${round}-${index}:` + "x".repeat(31000) + "\n" + "y".repeat(31000),
                annotations: [],
              })),
            },
          ]);
        let successes = 0;
        let failure: C.ReviewError | undefined;
        for (let round = 0; round < 24; round++) {
          const result = yield* Effect.result(
            input.finalizeProviderBody(
              task,
              "responses",
              task.route.connectionId,
              bodyFor(round),
              "task4-selected-key",
            ),
          );
          if (result._tag === "Failure") {
            failure = result.failure;
            break;
          }
          successes++;
        }
        expect(failure?.code).toBe("PREPARATION_UNAVAILABLE");
        if (limit === "units") expect(successes).toBeGreaterThan(0);
        const observations = yield* preparationStore.list(task.reviewId);
        const originals = new Map(
          // The caps count distinct content; several origins may name the same bytes.
          observations.map((item) => [item.rawDigest, item.originalBytes]),
        );
        expect(originals.size).toBeLessThanOrEqual(256);
        expect(
          [...originals.values()].reduce((total, bytes) => total + bytes, 0),
        ).toBeLessThanOrEqual(4 * 1024 * 1024);
        expect(
          (yield* store.events(task.reviewId)).filter(
            (event) => event.type === "secret-preparation.body-finalized",
          ),
        ).toHaveLength(successes);
      }),
    );
  },
);
