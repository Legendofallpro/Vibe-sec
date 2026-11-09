// SYNTHETIC TEST FIXTURE - not a product application.
// Used only by TargetService.live.test.ts. No dependencies beyond Node.js built-ins.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeURL from "node:url";

const seedBytes = NodeFS.readFileSync(new NodeURL.URL("./seed.json", import.meta.url));
export const SEED_DIGEST = `sha256:${NodeCrypto.createHash("sha256").update(seedBytes).digest("hex")}`;

const actors = new Map([
  ["alice-test-secret", "alice"],
  ["bob-test-secret", "bob"],
]);

const bearer = (request) => {
  const header = request.headers.authorization;
  if (typeof header !== "string") return undefined;
  const match = /^Bearer (.+)$/u.exec(header);
  return match ? actors.get(match[1]) : undefined;
};

const send = (response, status, body) => {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(body);
};

export const createSyntheticTarget = async ({ port = 0 } = {}) => {
  const seed = JSON.parse(seedBytes.toString("utf8"));
  let note = structuredClone(seed.note);
  const reset = () => {
    note = structuredClone(seed.note);
  };
  const server = NodeHttp.createServer((request, response) => {
    const url = new NodeURL.URL(request.url ?? "/", "http://target");
    if (request.method === "GET" && url.pathname === "/ready") {
      send(response, 200, "ready");
      return;
    }
    if (request.method === "GET" && url.pathname === "/redirect") {
      response.writeHead(302, { location: "http://outside.invalid/" });
      response.end();
      return;
    }
    if (request.method === "POST" && url.pathname === "/reset") {
      reset();
      send(response, 200, "reset");
      return;
    }
    const actor = bearer(request);
    if (request.method === "GET" && url.pathname === `/notes/${note.id}`) {
      if (!actor) return send(response, 401, "unauthorized");
      if (actor !== note.owner) return send(response, 403, "denied");
      return send(response, 200, note.body);
    }
    if (request.method === "PATCH" && url.pathname === `/notes/${note.id}`) {
      if (!actor) return send(response, 401, "unauthorized");
      if (actor !== note.owner) return send(response, 403, "denied");
      note.body = "mutated";
      return send(response, 200, note.body);
    }
    if (request.method === "GET" && url.pathname === `/notes/${note.id}/insecure`) {
      if (!actor) return send(response, 401, "unauthorized");
      // SYNTHETIC DEFECT: this route skips the ownership check on purpose.
      return send(response, 200, actor === note.owner ? note.body : "leaked");
    }
    send(response, 404, "not found");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("synthetic target has no port");
  return {
    server,
    port: address.port,
    reset,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
};

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const target = await createSyntheticTarget({ port: Number(process.argv[2] ?? 3000) });
  process.stdout.write(`synthetic target ready on ${target.port}\n`);
}
