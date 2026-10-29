// Copied only into a fresh model-control root; never loaded by the review runtime.
import * as NodeFS from "node:fs";

const suffixes = ["snapshot_read", "snapshot_search", "check_request", "finding_submit"];
const bodyLimit = 256 * 1024;

async function requestBody(request) {
  let reader;
  let timer;
  try {
    reader = request.clone().body?.getReader();
    if (!reader) return { code: "BODY_INVALID" };
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("BODY_TIMEOUT")), 1000);
    });
    const chunks = [];
    let size = 0;
    while (true) {
      const part = await Promise.race([reader.read(), timeout]);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > bodyLimit) return { code: "BODY_LIMIT" };
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return { value: JSON.parse(new TextDecoder().decode(bytes)) };
    } catch {
      return { code: "BODY_INVALID" };
    }
  } catch {
    return { code: "BODY_UNAVAILABLE" };
  } finally {
    clearTimeout(timer);
    // A clone tees the original stream; waiting for cancellation could wait on the real sender.
    if (reader) void reader.cancel().catch(() => {});
  }
}

export default {
  id: "t3.model-control-tool-trace",
  async setup(ctx) {
    let model;
    try {
      model = JSON.parse(
        NodeFS.readFileSync(new URL("./tool-trace-config.json", import.meta.url), "utf8"),
      );
      if (typeof model.providerID !== "string" || typeof model.id !== "string") throw new Error();
    } catch {
      throw new Error("TOOL_TRACE_CONFIG_INVALID");
    }
    const traceFile = new URL("./tool-trace.jsonl", import.meta.url);
    try {
      NodeFS.writeFileSync(traceFile, "", { mode: 0o600, flag: "wx" });
    } catch {
      throw new Error("TOOL_TRACE_CREATE_FAILED");
    }
    let records = 0;
    const record = (value) => {
      if (records >= 8) return;
      try {
        NodeFS.appendFileSync(traceFile, `${JSON.stringify(value)}\n`);
        records++;
      } catch {
        throw new Error("TOOL_TRACE_WRITE_FAILED");
      }
    };
    const selected = (event) =>
      event.model?.providerID === model.providerID && event.model?.id === model.id;
    const summarize = (stage, event, names) => {
      if (!/^ses_[A-Za-z0-9_]+$/.test(event.sessionID)) {
        record({ stage, code: "SESSION_INVALID" });
        return;
      }
      const expected = suffixes.map((suffix) => `t3_review_${event.sessionID}_${suffix}`);
      record({
        stage,
        toolCount: names.length,
        expectedToolsExact:
          names.length === expected.length && expected.every((name) => names.includes(name)),
      });
    };
    await ctx.session.hook("context", async (event) => {
      if (records >= 8 || !selected(event)) return;
      if (!/^ses_[A-Za-z0-9_]+$/.test(event.sessionID)) {
        record({ stage: "context", code: "SESSION_INVALID" });
        return;
      }
      let registry;
      try {
        registry = await ctx.tool.list();
      } catch {
        record({ stage: "registry", code: "REGISTRY_UNAVAILABLE" });
      }
      if (registry) {
        const namespace = `t3_review_${event.sessionID}`;
        const owned = registry.filter((tool) => tool.options?.namespace === namespace);
        const expected = suffixes.map((suffix) => `${namespace}_${suffix}`);
        const exact =
          owned.length === expected.length &&
          expected.every((name) => owned.some((tool) => tool.id === name));
        record({
          stage: "registry",
          registryTotal: registry.length,
          ownedReviewCount: owned.length,
          expectedToolsExact: exact,
          directToolsExact: exact && owned.every((tool) => tool.options?.codemode === false),
        });
      }
      if (!event.tools || typeof event.tools !== "object" || Array.isArray(event.tools)) {
        record({ stage: "context", code: "TOOLS_INVALID" });
        return;
      }
      summarize("context", event, Object.keys(event.tools));
    });
    await ctx.session.hook("http.request", async (event) => {
      if (records >= 8 || !selected(event) || event.kind !== "primary") return;
      const body = await requestBody(event.request);
      if (body.code) {
        record({ stage: "http", code: body.code });
        return;
      }
      const tools = body.value?.tools ?? [];
      if (!Array.isArray(tools)) {
        record({ stage: "http", code: "TOOLS_INVALID" });
        return;
      }
      summarize(
        "http",
        event,
        tools.map((tool) => (tool?.type === "function" ? tool.function?.name : undefined)),
      );
    });
    record({ stage: "ready" });
  },
};
