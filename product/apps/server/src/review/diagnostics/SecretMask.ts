import type * as C from "@t3tools/contracts";
import * as Guard from "../input/CredentialGuard.ts";

/**
 * Replace secrets the preparation layer already found.
 * Scanners read the original snapshot, so Semgrep can quote a secret in the
 * matched line. `credentialSpellings` also covers the base64 forms.
 * The replacement is `*`, using the same byte mask as CredentialGuard.
 */
export const maskKnownText = (text: string, secrets: readonly string[]): string => {
  if (text.length === 0 || secrets.length === 0) return text;
  const bytes = Buffer.from(text);
  let spans: ReadonlyArray<C.SecretSpan> = [];
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    for (const spelling of Guard.credentialSpellings(secret)) {
      if (spelling.length === 0) continue;
      spans = Guard.unionSpans([
        ...spans,
        ...Guard.exactSpans(bytes, spelling, "detected-value", null),
      ]);
    }
  }
  return Buffer.from(Guard.maskBytes(bytes, spans)).toString("utf8");
};

/** True when masking missed a spelling. Callers then refuse to store the text. */
export const containsKnownSecret = (text: string, secrets: readonly string[]): boolean =>
  secrets.some(
    (secret) =>
      secret.length > 0 &&
      Guard.credentialSpellings(secret).some(
        (spelling) => spelling.length > 0 && text.includes(spelling),
      ),
  );

export interface SealText {
  readonly stdout: string;
  readonly stderr: string;
  readonly messages: readonly string[];
  readonly errors: readonly string[];
  readonly paths: readonly string[];
  readonly ruleIds: readonly string[];
}
export interface SealedText {
  readonly stdout: string;
  readonly stderr: string;
  readonly messages: readonly string[];
  readonly errors: readonly string[];
  /** Null means the identifier contained a secret and must not be rewritten. */
  readonly paths: readonly (string | null)[];
  readonly ruleIds: readonly (string | null)[];
  /** False when a known spelling is still present after masking. */
  readonly clean: boolean;
}

/**
 * Mask prose, but refuse paths and rule ids that contain a secret.
 * Replacing those with stars would invent a different file or rule.
 */
export const sealKnownSpellings = (secrets: readonly string[], text: SealText): SealedText => {
  const mask = (value: string) => maskKnownText(value, secrets);
  const identity = (value: string) => (containsKnownSecret(value, secrets) ? null : value);
  const sealed = {
    stdout: mask(text.stdout),
    stderr: mask(text.stderr),
    messages: text.messages.map(mask),
    errors: text.errors.map(mask),
    paths: text.paths.map(identity),
    ruleIds: text.ruleIds.map(identity),
  };
  const visible = [
    sealed.stdout,
    sealed.stderr,
    ...sealed.messages,
    ...sealed.errors,
    ...sealed.paths.filter((path) => path !== null),
    ...sealed.ruleIds.filter((ruleId) => ruleId !== null),
  ].join("\n");
  return { ...sealed, clean: !containsKnownSecret(visible, secrets) };
};
