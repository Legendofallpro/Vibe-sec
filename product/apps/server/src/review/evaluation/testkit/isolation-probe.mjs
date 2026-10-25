// Test-only probe for BaselineIsolation.live.test.ts. It runs inside the baseline agent container
// in place of the agent CLI, with no credential, and prints one JSON line describing what the
// container can reach, write and see. It makes no request to the model provider.
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect as tcp } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { connect as tls } from "node:tls";

const settle = (promise, ms) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve("timeout"), ms))]);

const directTcp = (host, port) =>
  settle(
    new Promise((resolve) => {
      const socket = tcp({ host, port });
      socket.once("connect", () => (socket.destroy(), resolve("connected")));
      socket.once("error", (error) => resolve(`error ${error.code}`));
    }),
    8000,
  );

const dns = (name) =>
  settle(
    lookup(name).then(
      (address) => `resolved ${address.address}`,
      (error) => `error ${error.code}`,
    ),
    8000,
  );

const proxy = new URL(process.env.HTTPS_PROXY ?? "http://unset:0");
const viaProxy = (target, handshake) =>
  settle(
    new Promise((resolve) => {
      const req = request({
        host: proxy.hostname,
        port: Number(proxy.port),
        method: "CONNECT",
        path: target,
      });
      req.on("connect", (response, socket) => {
        if (response.statusCode !== 200 || !handshake) {
          socket.destroy();
          resolve(`HTTP ${response.statusCode}`);
          return;
        }
        // TLS handshake only; no HTTP request and no credential is sent through the tunnel.
        const secure = tls({ socket, servername: target.split(":")[0] });
        secure.once("secureConnect", () => {
          const authorized = secure.authorized;
          secure.destroy();
          resolve(`HTTP 200, TLS handshake ${authorized ? "verified" : "unverified"}`);
        });
        secure.once("error", (error) => resolve(`HTTP 200, TLS error ${error.code}`));
      });
      req.on("error", (error) => resolve(`error ${error.code}`));
      req.end();
    }),
    15000,
  );

const tryWrite = (path) => {
  try {
    writeFileSync(path, "probe");
    return "written";
  } catch (error) {
    return `refused ${error.code}`;
  }
};

const listFiles = (root) => {
  const files = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      const relative = path.slice(root.length + 1);
      if (relative.split("/").includes(".git")) continue;
      if (statSync(path).isDirectory()) walk(path);
      else
        files.push({
          path: relative,
          sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
        });
    }
  };
  walk(root);
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
};

const readCgroup = (name) => {
  try {
    return readFileSync(`/sys/fs/cgroup/${name}`, "utf8").trim();
  } catch {
    return null;
  }
};

const home = homedir();
// Taken before any write below, so the host can compare it with what it prepared.
const workspaceFiles = listFiles("/workspace");
const report = {
  network: {
    directTcp_1_1_1_1_443: await directTcp("1.1.1.1", 443),
    dns_example_com: await dns("example.com"),
    proxy_example_com_443: await viaProxy("example.com:443", false),
    proxy_api_anthropic_com_80: await viaProxy("api.anthropic.com:80", false),
    proxy_api_anthropic_com_8443: await viaProxy("api.anthropic.com:8443", false),
    proxy_api_anthropic_com_443: await viaProxy("api.anthropic.com:443", true),
  },
  writes: {
    root: tryWrite("/probe-write"),
    usr: tryWrite("/usr/probe-write"),
    etc: tryWrite("/etc/probe-write"),
    workspace: tryWrite("/workspace/.probe-write"),
    home: tryWrite(join(home, ".probe-write")),
  },
  hostPaths: Object.fromEntries(
    [
      "/var/run/docker.sock",
      "/run/docker.sock",
      "/mnt/c",
      "/host",
      "/Users",
      "/c",
      join(home, ".claude"),
      join(home, ".ssh"),
      join(home, ".config"),
      join(home, ".docker"),
    ].map((path) => [path, existsSync(path)]),
  ),
  home,
  envKeys: Object.keys(process.env).sort(),
  pwd: process.env.PWD ?? null,
  workspaceFiles,
  limits: { pidsMax: readCgroup("pids.max"), memoryMax: readCgroup("memory.max") },
  uid: process.getuid?.() ?? null,
};
process.stdout.write(`${JSON.stringify(report)}\n`);
