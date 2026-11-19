import { credentialSpellings } from "../../input/CredentialGuard.ts";

const REDACTED = "[REDACTED]";
const MIN_LEARNED_SECRET_LENGTH = 4;

const shapes: ReadonlyArray<RegExp> = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
];

/** Keeps the key and masks the value, so the output still reads as what the service printed. */
const assignment =
  /(?<![A-Za-z0-9])((?:password|passwd|secret|token|api[_-]?key|authorization)["']?\s*[:=]\s*["']?)([^\s"',;]{6,})/gi;

/** Masks learned secrets and common credential shapes before anything is stored. */
export const maskSecrets = (
  text: string,
  learnedSecrets: ReadonlyArray<string>,
): { readonly text: string; readonly masked: boolean } => {
  const spellings = learnedSecrets
    .filter((secret) => secret.length >= MIN_LEARNED_SECRET_LENGTH)
    .flatMap((secret) => credentialSpellings(secret))
    .toSorted((left, right) => right.length - left.length);
  let current = text;
  for (const spelling of spellings) current = current.split(spelling).join(REDACTED);
  for (const shape of shapes) current = current.replace(shape, REDACTED);
  current = current.replace(assignment, (_whole, key: string) => `${key}${REDACTED}`);
  return { text: current, masked: current !== text };
};

/** An identifier that masking would change is withheld, never rewritten into a false location. */
export const containsSecret = (value: string, learnedSecrets: ReadonlyArray<string>): boolean =>
  maskSecrets(value, learnedSecrets).masked;

const pathToken = /(?:[A-Za-z]:\\|\/)(?:[^\s"'`<>|]+)/g;

/** Paths are withheld as a whole when any path segment would need masking. */
export const secretBearingPath = (text: string, learnedSecrets: ReadonlyArray<string>): boolean => {
  for (const match of text.matchAll(pathToken)) {
    if (match[0] !== undefined && containsSecret(match[0], learnedSecrets)) return true;
  }
  return false;
};
