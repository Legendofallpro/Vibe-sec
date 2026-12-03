// Throwaway demo target for the deep security showcase. Node.js built-ins only.
// Rule (same as the notes playground): only the note's owner or an admin may read
// or change a note. Two routes forget that rule on purpose; see README.md.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";

const seedBytes = NodeFS.readFileSync(new NodeURL.URL("./seed.json", import.meta.url));
export const SEED_DIGEST = `sha256:${NodeCrypto.createHash("sha256").update(seedBytes).digest("hex")}`;

const tokens = new Map([
  ["alice-token", "alice"],
  ["bob-token", "bob"],
  ["carol-token", "carol"],
]);

const send = (response, status, body) => {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(body);
};

const readBody = (request) =>
  new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size <= 16_384) chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => resolve(""));
  });

const API = [
  "Team Notes API",
  "GET    /ready",
  "GET    /notes            (your notes)",
  "GET    /notes/:id        (owner or admin)",
  "GET    /notes/:id/export (download a note)",
  "PATCH  /notes/:id        (edit a note, body: new text)",
  "DELETE /notes/:id        (owner or admin)",
  "Auth: Authorization: Bearer <token>",
].join("\n");

export const createTarget = async ({ port = 0 } = {}) => {
  const seed = JSON.parse(seedBytes.toString("utf8"));
  let note = structuredClone(seed.note);
  let deleted = false;
  const reset = () => {
    note = structuredClone(seed.note);
    deleted = false;
  };
  const canManage = (actor) => actor === note.owner || seed.admins.includes(actor);

  const server = NodeHttp.createServer(async (request, response) => {
    const url = new NodeURL.URL(request.url ?? "/", "http://target");
    const path = url.pathname;
    if (request.method === "GET" && path === "/ready") return send(response, 200, "ready");
    if (request.method === "GET" && (path === "/" || path === "/api")) return send(response, 200, API);
    if (request.method === "POST" && path === "/reset") {
      reset();
      return send(response, 200, "reset");
    }

    const header = request.headers.authorization;
    const match = typeof header === "string" ? /^Bearer (.+)$/u.exec(header) : null;
    const actor = match ? tokens.get(match[1]) : undefined;
    if (!actor) return send(response, 401, "unauthorized");

    const notePath = `/notes/${note.id}`;
    if (request.method === "GET" && path === "/notes") {
      return send(response, 200, !deleted && canManage(actor) ? note.id : "");
    }
    if (deleted && path.startsWith(notePath)) return send(response, 404, "not found");

    if (request.method === "GET" && path === notePath) {
      if (!canManage(actor)) return send(response, 403, "denied");
      return send(response, 200, note.body);
    }
    if (request.method === "GET" && path === `${notePath}/export`) {
      // Planted defect: the export route only checks that someone is signed in.
      return send(response, 200, note.body);
    }
    if (request.method === "PATCH" && path === notePath) {
      // Planted defect: editing only checks that someone is signed in.
      const text = (await readBody(request)).trim();
      note.body = text.length > 0 ? text.slice(0, 200) : note.body;
      return send(response, 200, "saved");
    }
    if (request.method === "DELETE" && path === notePath) {
      if (!canManage(actor)) return send(response, 403, "denied");
      deleted = true;
      return send(response, 200, "deleted");
    }
    return send(response, 404, "not found");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("target has no port");
  return {
    server,
    port: address.port,
    reset,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
};

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const target = await createTarget({ port: Number(process.argv[2] ?? 3000) });
  process.stdout.write(`team notes ready on ${target.port}\n`);
}
