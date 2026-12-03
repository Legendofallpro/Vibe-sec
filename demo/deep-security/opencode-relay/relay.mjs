// Forwards PentAGI's model calls to OpenCode Go unchanged, adding the stable per-conversation
// x-opencode-session header that OpenCode asks third-party clients to send. One session ID per
// relay start, so restarting the relay starts a new conversation. Node.js built-ins only.
import * as crypto from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";

const UPSTREAM = new URL(process.env.RELAY_UPSTREAM ?? "https://opencode.ai/inference/go");
const SESSION = process.env.RELAY_SESSION_ID || `vibesec-deep-${crypto.randomUUID()}`;
const ALLOWED = /^\/v1\/(chat\/completions|models|embeddings|responses)(\?.*)?$/;

http
  .createServer((req, res) => {
    if (!ALLOWED.test(req.url ?? "")) {
      res.writeHead(404).end("not relayed");
      return;
    }
    const headers = { ...req.headers, host: UPSTREAM.host, "x-opencode-session": SESSION };
    delete headers["content-length"];
    delete headers.connection;
    const upstream = https.request(
      {
        host: UPSTREAM.host,
        path: `${UPSTREAM.pathname.replace(/\/$/, "")}${req.url}`,
        method: req.method,
        headers,
        timeout: 600_000,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("upstream timeout")));
    upstream.on("error", (error) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(String(error.message));
    });
    req.pipe(upstream);
  })
  .listen(8787, "0.0.0.0", () => console.log(`relay ready, session ${SESSION.slice(0, 22)}...`));
