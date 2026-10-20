import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import {
  configurationDigestFor,
  readDiagnosticLock,
  ruleSetDigest,
  rulesBesideLock,
} from "./DiagnosticLock.ts";

const lockPath = NodePath.join(import.meta.dirname, "../worker/images/diagnostics.lock.json");

it("pinned_lock_matches_pulled_images_and_our_rules", () => {
  const lock = readDiagnosticLock(lockPath);
  const rules = NodeFS.readdirSync(rulesBesideLock(lockPath))
    .filter((name) => name.endsWith(".yaml"))
    .map((name) => ({
      name,
      text: NodeFS.readFileSync(NodePath.join(rulesBesideLock(lockPath), name), "utf8"),
    }));
  const semgrepRules = ruleSetDigest(rules);
  expect(lock["semgrep-ce"].imageDigest).toBe(
    "sha256:81474464c1f07483ba0682a44787fd93c91397419762a04abe2bafaae396304b",
  );
  expect(lock["semgrep-ce"].toolVersion).toBe("1.181.0");
  expect(lock["semgrep-ce"].ruleSetDigest).toBe(semgrepRules);
  expect(lock["semgrep-ce"].configurationDigest).toBe(
    configurationDigestFor({
      imageDigest: lock["semgrep-ce"].imageDigest,
      toolVersion: lock["semgrep-ce"].toolVersion,
      ruleSetDigest: semgrepRules,
    }),
  );
  expect(lock["osv-scanner"].imageDigest).toBe(
    "sha256:4f3b7e2c64b9d38a5febc5a7e4a3dfef1d1362f726dea7a2ef4762b46469fcd0",
  );
  expect(lock["osv-scanner"].toolVersion).toBe("2.7.0");
  expect(lock["osv-scanner"].ruleSetDigest).toBeNull();
  expect(lock["osv-scanner"].dataSource).toBe(
    "https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip",
  );
  expect(lock["osv-scanner"].configurationDigest).toBe(
    configurationDigestFor({
      imageDigest: lock["osv-scanner"].imageDigest,
      toolVersion: lock["osv-scanner"].toolVersion,
      ruleSetDigest: null,
    }),
  );
});
