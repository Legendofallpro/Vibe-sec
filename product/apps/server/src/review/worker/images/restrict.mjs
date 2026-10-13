import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";

// The only custom pool behavior is the pre-Node executable boundary. Vitest's
// pinned fork entry, advanced IPC and normal stop protocol remain in use.
class ManagedForkWorker {
  name = "managed-forks";
  cacheFs = true;
  constructor(options) {
    this.options = options;
    this.child = null;
  }
  start() {
    this.child = NodeChildProcess.fork(
      "/opt/review/node_modules/vitest/dist/workers/forks.js",
      [],
      {
        execPath: "/opt/review/restrict",
        execArgv: ["--phase=check", "/usr/local/bin/node", ...this.options.execArgv],
        env: this.options.env,
        stdio: "pipe",
        serialization: "advanced",
      },
    );
    this.child.stdout.pipe(this.options.project.vitest.logger.outputStream);
    this.child.stderr.pipe(this.options.project.vitest.logger.errorStream);
  }
  on(event, callback) {
    this.child.on(event, callback);
  }
  off(event, callback) {
    this.child.off(event, callback);
  }
  send(message) {
    this.child.send(message);
  }
  deserialize(message) {
    return message;
  }
  async stop() {
    const child = this.child;
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.kill("SIGTERM");
      const hardStop = setTimeout(() => child.kill("SIGKILL"), 500);
      try {
        await closed;
      } finally {
        clearTimeout(hardStop);
      }
    }
    this.child = null;
  }
}
export const managedForkPool = () => ({
  name: "managed-forks",
  createPoolWorker: (options) => new ManagedForkWorker(options),
});

if (["--probe", "--coordinator-probe"].includes(process.argv[2])) {
  const coordinator = process.argv[2] === "--coordinator-probe";
  const privatePath = "/output/private/guard-canary";
  const denied = async (operation) => {
    try {
      await operation();
    } catch (error) {
      if (error.code === "EACCES" || error.code === "EPERM") return;
      throw error;
    }
    throw new Error("The required metadata guard did not deny a write.");
  };
  await denied(() => NodeFSP.writeFile(privatePath, "async changed"));
  await denied(() => NodeFS.writeFileSync(privatePath, "sync changed"));
  await denied(() => NodeFSP.rename("/output/private", "/output/work/private-redirect"));
  await denied(() => NodeFSP.writeFile("/output/private/vitest.json", "path replaced"));
  await denied(() => NodeFSP.writeFile("/proc/" + process.ppid + "/fd/3", "proc replaced"));
  if (coordinator) {
    await denied(() => NodeFSP.writeFile("/proc/self/fd/3", "reopened handle"));
    NodeFS.writeSync(3, "trusted");
    const stripped = NodeChildProcess.spawnSync(
      "/opt/review/restrict",
      [
        "--phase=check",
        "/usr/local/bin/node",
        "--input-type=module",
        "-e",
        `
        import { writeSync, readlinkSync } from 'node:fs';
        try { if (readlinkSync('/proc/self/fd/3').startsWith('/output/private/')) process.exit(1); }
        catch (error) { if (error.code !== 'ENOENT') process.exit(1); }
        try { writeSync(3, 'forged'); process.exit(1); }
        // Node may reuse a closed FD for its internal eventpoll descriptor.
        catch (error) { process.exit(['EBADF', 'EINVAL'].includes(error.code) ? 0 : 1); }
      `,
      ],
      { stdio: ["ignore", "inherit", "inherit", 3] },
    );
    if (stripped.status !== 0 || stripped.signal !== null)
      throw new Error("A test fork inherited the private result handle.");
  }
  const workPath = "/output/work/guard-positive";
  await NodeFSP.writeFile(workPath, "allowed work");
  if ((await NodeFSP.readFile(workPath, "utf8")) !== "allowed work")
    throw new Error("Writable work probe failed.");
  await NodeFSP.unlink(workPath);
  const descendant = NodeChildProcess.spawnSync(
    "/usr/local/bin/node",
    [
      "--input-type=module",
      "-e",
      `
    import { writeFile } from 'node:fs/promises';
    try { await writeFile('/output/private/guard-canary', 'descendant changed'); process.exit(1); }
    catch (error) { process.exit(error.code === 'EACCES' || error.code === 'EPERM' ? 0 : 1); }
  `,
    ],
    { stdio: "ignore" },
  );
  if (descendant.status !== 0 || descendant.signal !== null)
    throw new Error("A descendant bypassed the required metadata guard.");
}
