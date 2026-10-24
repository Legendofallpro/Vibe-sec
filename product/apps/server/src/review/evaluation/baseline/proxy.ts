// Egress proxy for the baseline agent container. The agent's network is internal (no route out);
// this proxy is its only way out and forwards HTTPS CONNECT tunnels to the model provider only.
// It has no dependencies so the baseline image can run it with plain `node proxy.ts`.
import { createServer, type Server } from "node:http";
import { connect } from "node:net";

const ALLOWED_HOST = "api.anthropic.com";
const ALLOWED_PORT = "443";
export const PROXY_PORT = 3128;

/** True only for exactly `api.anthropic.com:443` (host case-insensitive). */
export const isAllowedTarget = (hostPort: string) => {
  const match = /^([A-Za-z0-9.-]+):(\d+)$/.exec(hostPort);
  return match !== null && match[1]!.toLowerCase() === ALLOWED_HOST && match[2] === ALLOWED_PORT;
};

/** Starts the proxy on `port` (0 picks a free port) and returns the server. */
export const startProxy = (port: number): Server => {
  const server = createServer((_request, response) => {
    // Plain HTTP proxying is never needed; the provider is reached over CONNECT only.
    response.writeHead(405, { "content-type": "text/plain" }).end("CONNECT only\n");
  });
  server.on("connect", (request, client, head) => {
    const target = request.url ?? "";
    if (!isAllowedTarget(target)) {
      client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const upstream = connect(Number(ALLOWED_PORT), ALLOWED_HOST, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  server.listen(port);
  return server;
};

if (
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].split(/[\\/]/).at(-1)!)
) {
  startProxy(PROXY_PORT);
}
