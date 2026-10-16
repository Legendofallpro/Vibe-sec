import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

const phase = process.argv[2];
const FileFlags = NodeFS.constants;
const privateDirectory = "/output/private";
const cleanEnvironment = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  HOME: "/tmp",
  TMPDIR: "/tmp",
  CI: "true",
  REVIEW_CHECK_PATH: process.env.REVIEW_CHECK_PATH,
};
const canonicalJson = (value) =>
  JSON.stringify(value, (_key, item) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([first], [second]) =>
            first < second ? -1 : first > second ? 1 : 0,
          ),
        )
      : item,
  );
const digest = (value) => NodeCrypto.createHash("sha256").update(value).digest("hex");
const metadata = (name) => privateDirectory + "/" + name + ".json";
const writeMetadata = (name, value) => NodeFSP.writeFile(metadata(name), canonicalJson(value));
const readMetadata = async (name) => JSON.parse(await NodeFSP.readFile(metadata(name), "utf8"));

const ensureDirectory = async (path) => {
  await NodeFSP.mkdir(path, { recursive: true });
  if (!(await NodeFSP.lstat(path)).isDirectory() || (await NodeFSP.realpath(path)) !== path)
    throw new Error("The private metadata hierarchy is not application-controlled.");
};
const toolVersion = (command) => {
  const result = NodeChildProcess.spawnSync(command, ["--version"], {
    env: cleanEnvironment,
    encoding: "utf8",
  });
  if (result.status !== 0 || result.signal !== null)
    throw new Error("The pinned runtime tool is unavailable.");
  return result.stdout.trim();
};
const guardSupport = () => {
  const result = NodeChildProcess.spawnSync("/opt/review/restrict", ["--self-test"], {
    env: cleanEnvironment,
    encoding: "utf8",
    timeout: 12000,
  });
  if (result.status !== 0 || result.signal !== null) return null;
  try {
    const support = JSON.parse(result.stdout);
    if (
      support.method !== "landlock-pre-node-v1" ||
      !Number.isInteger(support.landlockAbi) ||
      support.landlockAbi < 6 ||
      support.asyncWritesDenied !== true ||
      support.descendantsRestricted !== true ||
      support.inheritedFilesClosed !== true ||
      support.parentSignalsDenied !== true ||
      support.coordinatorPathWritesDenied !== true ||
      support.protectedResultHandle !== true
    )
      return null;
    return support;
  } catch {
    return null;
  }
};
const runGuarded = (command, arguments_) =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      "/opt/review/restrict",
      ["--phase=preparation", command, ...arguments_],
      {
        cwd: "/job",
        env: cleanEnvironment,
        stdio: ["ignore", "inherit", "inherit"],
      },
    );
    child.on("error", reject);
    child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
  });
const runVitest = async () => {
  const report = await NodeFSP.open(
    metadata("vitest"),
    FileFlags.O_WRONLY | FileFlags.O_CREAT | FileFlags.O_TRUNC | FileFlags.O_NOFOLLOW,
    0o600,
  );
  try {
    return await new Promise((resolve, reject) => {
      // The coordinator cannot write private paths. Its image reporter receives
      // one result FD; the pre-Node test launcher strips all private file handles.
      const child = NodeChildProcess.spawn(
        "/opt/review/restrict",
        [
          "--phase=coordinator",
          "/usr/local/bin/node",
          "/opt/review/node_modules/vitest/vitest.mjs",
          "run",
          "--config",
          "/opt/review/vitest.config.mjs",
          "--configLoader",
          "native",
        ],
        { cwd: "/job", env: cleanEnvironment, stdio: ["ignore", "inherit", "inherit", report.fd] },
      );
      child.on("error", reject);
      child.on("close", (exitCode, signal) => resolve({ exitCode, signal }));
    });
  } finally {
    await report.close();
  }
};

const capturedLayout = async (manifest) => {
  for (const entry of manifest) {
    const parts = entry.path.split("/");
    for (let depth = 1; depth < parts.length; depth++) {
      const parent = "/job/" + parts.slice(0, depth).join("/");
      if (!(await NodeFSP.lstat(parent)).isDirectory())
        throw new Error("A captured ancestor is no longer a contained directory.");
    }
    const path = "/job/" + entry.path;
    const info = await NodeFSP.lstat(path);
    if (entry.kind === "file" ? !info.isFile() : !info.isSymbolicLink())
      throw new Error("A captured file changed type during preparation.");
    // Git records link type/target rather than portable POSIX link permissions.
    if (entry.kind === "file" && (info.mode & 0o777) !== (entry.mode & 0o777))
      throw new Error("A captured file changed permissions during preparation.");
    const bytes =
      entry.kind === "file"
        ? await NodeFSP.readFile(path)
        : Buffer.from(await NodeFSP.readlink(path));
    if (digest(bytes) !== entry.digest)
      throw new Error("A captured file changed during preparation.");
  }
};
const containedPreparedTree = async () => {
  const pending = [{ path: "/job", depth: 0 }];
  let entries = 0;
  let links = 0;
  while (pending.length) {
    const directory = pending.pop();
    if (directory.depth > 64)
      throw new Error("The prepared layout exceeds the supported directory depth.");
    for (const entry of await NodeFSP.readdir(directory.path, { withFileTypes: true })) {
      if (++entries > 100000) throw new Error("The prepared layout has too many entries.");
      const path = NodePath.join(directory.path, entry.name);
      if (entry.isSymbolicLink()) {
        if (++links > 10000) throw new Error("The prepared layout has too many symbolic links.");
        const resolved = await NodeFSP.realpath(path);
        if (resolved !== "/job" && !resolved.startsWith("/job/"))
          throw new Error(
            "A prepared symbolic link redirects source or dependencies outside the read-only job.",
          );
      } else if (entry.isDirectory()) pending.push({ path, depth: directory.depth + 1 });
      else if (!entry.isFile())
        throw new Error("The prepared layout contains an unsupported entry type.");
    }
  }
};

if (!["preparation", "check"].includes(phase))
  throw new Error("The application-owned execution phase is invalid.");
await ensureDirectory("/output");
await ensureDirectory(privateDirectory);
await ensureDirectory("/output/work");
// This control copy is protected before any preparation child can write /job.
const control =
  phase === "preparation"
    ? JSON.parse(await NodeFSP.readFile("/job/.review-input.json", "utf8"))
    : await readMetadata("control");
if (phase === "preparation") await writeMetadata("control", control);
await NodeFSP.rm(metadata("completion"), { force: true });
await NodeFSP.rm(metadata("vitest"), { force: true });

const guard = guardSupport();
const imageVitest = JSON.parse(
  await NodeFSP.readFile("/opt/review/node_modules/vitest/package.json", "utf8"),
);
const tools = {
  nodeVersion: process.version,
  npmVersion: toolVersion("npm"),
  pnpmVersion: toolVersion("pnpm"),
  vitestVersion: phase === "check" ? imageVitest.version : null,
  metadataGuard: guard,
};
await writeMetadata("environment", tools);
let child = { exitCode: null, signal: null };
let sourceVerified = false;
let reporterComplete = false;
let resultDigest = null;
let preparation = { verified: false, limit: null, setupError: null };

try {
  if (!guard) {
    preparation.limit = "Managed metadata isolation is unavailable in this container runtime.";
    process.exitCode = 2;
  } else if (phase === "preparation") {
    const imageRequire = NodeModule.createRequire("/usr/local/lib/node_modules/npm/package.json");
    const semver = imageRequire("semver");
    const manifest = JSON.parse(await NodeFSP.readFile("/job/package.json", "utf8"));
    if (manifest.engines?.node && !semver.satisfies(process.versions.node, manifest.engines.node)) {
      preparation.limit = "The repository requires a different Node.js runtime.";
      process.exitCode = 2;
    } else {
      const { plan } = control;
      const installArguments =
        plan.manager === "npm"
          ? [
              "ci",
              "--ignore-scripts",
              "--no-audit",
              "--no-fund",
              "--registry",
              plan.registry,
              "--userconfig",
              "/opt/review/npm-user.conf",
              "--globalconfig",
              "/opt/review/npm-global.conf",
              "--cache",
              "/tmp/npm",
            ]
          : [
              "install",
              "--frozen-lockfile",
              "--ignore-scripts",
              "--config.registry=" + plan.registry,
              "--config.userconfig=/opt/review/npm-user.conf",
              "--config.globalconfig=/opt/review/npm-global.conf",
              "--config.manage-package-manager-versions=false",
              "--config.ignore-pnpmfile=true",
              "--store-dir",
              "/tmp/pnpm-store",
            ];
      child = await runGuarded(plan.manager, installArguments);
      for (const command of plan.commands) {
        if (child.signal !== null || child.exitCode !== 0) break;
        child = await runGuarded(command[0], command.slice(1));
      }
      if (child.signal !== null || child.exitCode !== 0) {
        preparation.setupError =
          child.signal === null
            ? "Dependency preparation failed."
            : "Dependency preparation terminated by signal " + child.signal + ".";
        process.exitCode = child.signal === null ? (child.exitCode ?? 2) : 2;
      } else {
        await capturedLayout(control.manifest);
        await containedPreparedTree();
        preparation.verified = sourceVerified = true;
      }
    }
  } else {
    // Preparation is stopped before this container starts. /job is read-only here,
    // so this final verification closes late writes by preparation descendants.
    const expected = new Map(control.manifest.map((entry) => [entry.path, entry]));
    for (const overlay of control.overlays) expected.set(overlay.path, overlay);
    await capturedLayout([...expected.values()]);
    await containedPreparedTree();
    sourceVerified = true;
    child = await runVitest();
    if (child.signal !== null) process.exitCode = 2;
    else process.exitCode = child.exitCode ?? 2;
    if (child.signal === null && [0, 1].includes(child.exitCode)) {
      const report = await NodeFSP.readFile(metadata("vitest"));
      if (report.length === 0)
        throw new Error(
          "The trusted Vitest reporter did not complete; see captured coordinator stderr.",
        );
      const completed = JSON.parse(report).managedReporterComplete;
      resultDigest = digest(report);
      reporterComplete =
        completed?.version === 1 &&
        completed.vitestVersion === "4.0.18" &&
        completed.completed === true;
      if (!reporterComplete) process.exitCode = 2;
    }
  }
} catch (error) {
  preparation.setupError = String(error.message ?? "Managed execution failed.");
  process.exitCode = 2;
}
if (phase === "preparation" || !reporterComplete) {
  await writeMetadata("preparation", preparation);
  if (phase === "preparation")
    resultDigest = digest(await NodeFSP.readFile(metadata("preparation")));
}
await writeMetadata("completion", {
  version: 1,
  phase,
  guard,
  snapshotDigest: digest(canonicalJson(control.manifest)),
  overlayDigest: digest(canonicalJson(control.overlays)),
  toolsDigest: digest(canonicalJson(tools)),
  resultDigest,
  childExitCode: child.exitCode,
  childSignal: child.signal,
  sourceVerified,
  reporterComplete,
  completed:
    guard !== null &&
    sourceVerified &&
    child.signal === null &&
    (phase === "preparation"
      ? child.exitCode === 0 && preparation.verified
      : [0, 1].includes(child.exitCode) && reporterComplete),
  limit: preparation.limit,
  setupError: preparation.setupError,
});
