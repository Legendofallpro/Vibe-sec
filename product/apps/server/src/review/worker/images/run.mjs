import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";

const imageRequire = NodeModule.createRequire("/usr/local/lib/node_modules/npm/package.json");
const semver = imageRequire("semver");
const cleanEnvironment = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  HOME: "/tmp",
  TMPDIR: "/tmp",
  CI: "true",
  REVIEW_CHECK_PATH: process.env.REVIEW_CHECK_PATH,
};
const toolVersion = (command) => {
  const result = NodeChildProcess.spawnSync(command, ["--version"], {
    env: cleanEnvironment,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error("The pinned runtime tool is unavailable.");
  return result.stdout.trim();
};
const imageVitest = JSON.parse(
  await NodeFSP.readFile("/opt/review/node_modules/vitest/package.json", "utf8"),
);
await NodeFSP.writeFile(
  "/output/environment.json",
  JSON.stringify({
    nodeVersion: process.version,
    npmVersion: toolVersion("npm"),
    pnpmVersion: toolVersion("pnpm"),
    vitestVersion: process.argv[2] === "check" ? imageVitest.version : null,
  }),
);

const runCommand = (command, arguments_) =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, arguments_, {
      cwd: "/job",
      env: cleanEnvironment,
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
const preparationResult = async (verified, limit, setupError) => {
  await NodeFSP.writeFile(
    "/output/preparation.json",
    JSON.stringify({ verified, limit, setupError }),
  );
};

if (process.argv[2] === "preparation") {
  try {
    const control = JSON.parse(await NodeFSP.readFile("/job/.review-input.json", "utf8"));
    const manifest = JSON.parse(await NodeFSP.readFile("/job/package.json", "utf8"));
    if (manifest.engines?.node && !semver.satisfies(process.versions.node, manifest.engines.node)) {
      await preparationResult(false, "The repository requires a different Node.js runtime.", null);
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
      let exitCode = await runCommand(plan.manager, installArguments);
      for (const command of plan.commands) {
        if (exitCode !== 0) break;
        exitCode = await runCommand(command[0], command.slice(1));
      }
      if (exitCode !== 0) {
        await preparationResult(false, null, "Dependency preparation failed.");
        process.exitCode = exitCode;
      } else {
        // Preparation may add dependencies, but it may not rewrite captured repository files.
        for (const entry of control.manifest) {
          const path = "/job/" + entry.path;
          const info = await NodeFSP.lstat(path);
          if (entry.kind === "file" ? !info.isFile() : !info.isSymbolicLink()) {
            throw new Error("A captured file changed type during preparation.");
          }
          const bytes =
            entry.kind === "file"
              ? await NodeFSP.readFile(path)
              : Buffer.from(await NodeFSP.readlink(path));
          if (NodeCrypto.createHash("sha256").update(bytes).digest("hex") !== entry.digest) {
            throw new Error("A captured file changed during preparation.");
          }
        }
        await preparationResult(true, null, null);
      }
    }
  } catch (error) {
    await preparationResult(false, null, String(error.message ?? "Dependency preparation failed."));
    process.exitCode = 1;
  }
} else if (process.argv[2] === "check") {
  // Neither repository scripts nor a repository .bin entry choose the executable or config.
  process.exitCode = await runCommand("node", [
    "/opt/review/node_modules/vitest/vitest.mjs",
    "run",
    "--config",
    "/opt/review/vitest.config.mjs",
    "--configLoader",
    "native",
  ]);
} else {
  throw new Error("The application-owned execution phase is invalid.");
}
