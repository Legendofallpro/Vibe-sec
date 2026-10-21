import * as NodeCrypto from "node:crypto";
import * as Schema from "effect/Schema";
import * as D from "../../../../../packages/contracts/src/review/diagnostics.ts";

const hash = (value: string) => NodeCrypto.createHash("sha256").update(value).digest("hex");

/** Changes when the image, tool version, or our Semgrep rules change. */
export const configurationDigestFor = (pin: {
  readonly imageDigest: string;
  readonly toolVersion: string;
  readonly ruleSetDigest: string | null;
}): string => hash([pin.imageDigest, pin.toolVersion, pin.ruleSetDigest ?? ""].join("\0"));

/** Hash of our rule files. Line numbers inside fixtures are not part of it. */
export const ruleSetDigest = (
  files: ReadonlyArray<{ readonly name: string; readonly text: string }>,
): string => {
  const digest = NodeCrypto.createHash("sha256");
  for (const file of [...files].sort((left, right) => left.name.localeCompare(right.name))) {
    digest.update(file.name);
    digest.update("\0");
    digest.update(file.text);
    digest.update("\0");
  }
  return digest.digest("hex");
};

const LockFile = Schema.Struct({
  "semgrep-ce": D.DiagnosticPin,
  "osv-scanner": D.DiagnosticPin,
});
export type DiagnosticLock = typeof LockFile.Type;
const decodeLock = Schema.decodeSync(Schema.fromJsonString(LockFile));

/** Reject a lock that is missing either tool. Callers pass the file text, not a path. */
export const readDiagnosticLock = (text: string): DiagnosticLock => {
  const decoded = decodeLock(text);
  if (
    decoded["semgrep-ce"].tool !== "semgrep-ce" ||
    decoded["osv-scanner"].tool !== "osv-scanner" ||
    decoded["semgrep-ce"].imageDigest.length === 0 ||
    decoded["osv-scanner"].imageDigest.length === 0
  )
    throw new Error("The diagnostic lock is missing a pin.");
  return decoded;
};

const parentDirectory = (path: string) => {
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? path : path.slice(0, slash);
};

export const rulesBesideLock = (lockPath: string): string =>
  `${parentDirectory(lockPath)}/diagnostics/rules`;
