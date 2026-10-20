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
