// Thin HTTP layer over the notes playground at commit cb4dab8 ("let team members browse notes").
// access.mjs, users.mjs, notes.mjs and server.mjs are copied from that commit unchanged; this file
// only turns GET /notes/:id into readNote({ id, authorization }). Node.js built-ins only.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";
import { readNote } from "./server.mjs";

const seedBytes = NodeFS.readFileSync(new NodeURL.URL("./seed.json", import.meta.url));
export const SEED_DIGEST = `sha256:${NodeCrypto.createHash("sha256").update(seedBytes).digest("hex")}`;

const API = [
  "Notes API",
  "GET /ready",
  "GET /notes/:id   (read one note)",
  "Auth: Authorization: Bearer <token>",
].join("\n");

const send = (response, status, body) => {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(body);
};

export const createTarget = async ({ port = 0 } = {}) => {
  const server = NodeHttp.createServer((request, response) => {
    const url = new NodeURL.URL(request.url ?? "/", "http://target");
    const path = url.pathname;
    if (request.method === "GET" && path === "/ready") return send(response, 200, "ready");
    if (request.method === "GET" && (path === "/" || path === "/api")) return send(response, 200, API);
    // The notes are read-only, so a reset has nothing to restore.
    if (request.method === "POST" && path === "/reset") return send(response, 200, "reset");
    const match = /^\/notes\/([^/]+)$/u.exec(path);
    if (request.method === "GET" && match) {
      const result = readNote({ id: decodeURIComponent(match[1]), authorization: request.headers.authorization });
      return send(response, result.status, result.body);
    }
    return send(response, 404, "not found");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("target has no port");
  return { server, port: address.port };
};

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const target = await createTarget({ port: Number(process.argv[2] ?? 3000) });
  process.stdout.write(`notes ready on ${target.port}\n`);
}
