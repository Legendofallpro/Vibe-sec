import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as Protocol from "./DeepSecurityProtocol.ts";

/*
 * Synthetic selected-field fixtures derived from the retained pinned sources, recorded in
 * source-derived-protocol-fixtures.json (revision cffed9485aa1cca70762cd08a57ac62a80406258).
 * They are not captured HTTP traffic. Each fixture below names the source shape it mirrors.
 */
const createFixture = JSON.stringify({
  status: "success",
  data: { id: 7, status: "created", title: "untitled" },
});
const listFixture = JSON.stringify({
  status: "success",
  data: { flows: [{ id: 7, status: "created", title: "untitled" }], total: 1 },
});
const termlogFixture = JSON.stringify({ status: "success", data: { termlogs: [], total: 0 } });
const taskFixture = JSON.stringify({
  status: "success",
  data: {
    tasks: [
      {
        id: 3,
        status: "finished",
        title: "inspect notes",
        input: "read note 42",
        result: "GET /notes/42 as bob returned 200",
        flow_id: 7,
      },
    ],
    total: 1,
  },
});

describe("DeepSecurityProtocol", () => {
  it("decodes the pinned HTTP 201 create envelope", () => {
    const decoded = Protocol.decodeCreatedFlow(createFixture);
    assert.isTrue(Option.isSome(decoded));
    if (Option.isSome(decoded)) {
      assert.strictEqual(decoded.value.data.id, 7);
      assert.strictEqual(decoded.value.data.status, "created");
    }
  });

  it("accepts every pinned flow status and rejects an unknown word", () => {
    for (const status of Protocol.FLOW_STATUSES) {
      const decoded = Protocol.decodeFlow(
        JSON.stringify({ status: "success", data: { id: 7, status } }),
      );
      assert.isTrue(Option.isSome(decoded), status);
    }
    assert.isTrue(
      Option.isNone(
        Protocol.decodeFlow(
          JSON.stringify({ status: "success", data: { id: 7, status: "paused" } }),
        ),
      ),
    );
  });

  it("decodes the paginated flow list, which is not an ownership proof", () => {
    const decoded = Protocol.decodeFlowPage(listFixture);
    assert.isTrue(Option.isSome(decoded));
    if (Option.isSome(decoded)) {
      assert.strictEqual(decoded.value.data.total, 1);
      assert.deepStrictEqual(
        decoded.value.data.flows.map((flow) => [flow.id, flow.status]),
        [[7, "created"]],
      );
    }
  });

  it("decodes the named paginated task and termlog pages", () => {
    const tasks = Protocol.decodeTaskPage(taskFixture);
    assert.isTrue(Option.isSome(tasks));
    if (Option.isSome(tasks)) {
      assert.strictEqual(tasks.value.data.tasks[0]?.flow_id, 7);
      assert.strictEqual(tasks.value.data.tasks[0]?.result, "GET /notes/42 as bob returned 200");
    }
    const termlogs = Protocol.decodeTermlogPage(termlogFixture);
    assert.isTrue(Option.isSome(termlogs));
    if (Option.isSome(termlogs)) {
      assert.deepStrictEqual(termlogs.value.data.termlogs, []);
    }
  });

  it("ignores the extra fields the pinned flow model carries", () => {
    const decoded = Protocol.decodeCreatedFlow(
      JSON.stringify({
        status: "success",
        data: {
          id: 7,
          status: "created",
          title: "untitled",
          model: "provider-model",
          model_provider_name: "registered-provider",
          user_id: 1,
          created_at: "2026-11-15T00:00:00Z",
        },
      }),
    );
    assert.isTrue(Option.isSome(decoded));
  });

  it("rejects errors, malformed JSON, wrong selected types and oversized pages", () => {
    assert.isTrue(
      Option.isNone(
        Protocol.decodeCreatedFlow(JSON.stringify({ status: "error", code: "Internal" })),
      ),
    );
    assert.isTrue(Option.isNone(Protocol.decodeCreatedFlow("{not json")));
    assert.isTrue(
      Option.isNone(
        Protocol.decodeCreatedFlow(
          JSON.stringify({ status: "success", data: { id: "seven", status: "created" } }),
        ),
      ),
    );
    const oversized = JSON.stringify({
      status: "success",
      data: {
        flows: Array.from({ length: 1_001 }, (_, index) => ({ id: index + 1, status: "created" })),
        total: 1_001,
      },
    });
    assert.isTrue(Option.isNone(Protocol.decodeFlowPage(oversized)));
  });

  it("rejects a termlog row without a stream type or text", () => {
    assert.isTrue(
      Option.isNone(
        Protocol.decodeTermlogPage(
          JSON.stringify({
            status: "success",
            data: { termlogs: [{ id: 1, flow_id: 7 }], total: 1 },
          }),
        ),
      ),
    );
  });
});
