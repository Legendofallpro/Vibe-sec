import type { StandaloneRuleDescriptor } from "./PreparationConfiguration.ts";

// These alternatives keep BEGIN/END type labels identical without RE2 backreferences.
// Body lines start with a base64 character, then contain base64/space/tab text.
// The session's unit/line limits bound size; this does not validate key material.
const pemBody = "(?:[A-Za-z0-9+/=][A-Za-z0-9+/= \\t]*\\r?\\n)+";
const pemBlocks = [
  "PRIVATE KEY",
  "RSA PRIVATE KEY",
  "EC PRIVATE KEY",
  "OPENSSH PRIVATE KEY",
  "ENCRYPTED PRIVATE KEY",
]
  .map((label) => `-----BEGIN ${label}-----\\r?\\n${pemBody}-----END ${label}-----`)
  .join("|");

/** Original syntax pack, physically qualified only for the exact PreparationCatalog pair.
 * Compatibility qualification does not establish comprehensive detection coverage or activation.
 */
export const sourceReviewSecretPatterns = Object.freeze({
  id: "source-review-secret-patterns-v1",
  status: "qualified-exact-catalog-pair" as const,
  descriptors: Object.freeze([
    Object.freeze({
      id: "credential-assignment",
      // Complete labels use ASCII word boundaries, so public_api_key is not api_key.
      // Values use this ASCII token alphabet; a terminator prevents a 257-byte prefix hit.
      // Quotes are optional syntax delimiters, not a parser or paired-quote check.
      contentRegex:
        "(?i)[\"']?\\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret)\\b[\"']?[ \\t]*[:=][ \\t]*[\"']?([A-Za-z0-9_./+~=-]{8,256})(?:[\"' \\t\\r\\n,;)}\\]]|$)",
      secretGroup: 1,
      keywords: Object.freeze(["key", "token", "secret", "password", "passwd"]),
    }),
    Object.freeze({
      id: "bearer-token",
      // An ASCII word boundary starts Bearer. One preceding space/tab/colon is
      // optionally part of Match, so a header's leading separator is masked too.
      // Padding is inside group 1; a terminator forbids partial overlong tokens.
      contentRegex:
        "(?i)[ \\t:]?\\bBearer[ \\t]+([-A-Za-z0-9._~+/]{12,256}={0,2})(?:[\"' \\t\\r\\n,;)}\\]]|$)",
      secretGroup: 1,
      keywords: Object.freeze(["bearer"]),
    }),
    Object.freeze({
      id: "pem-private-key-block",
      contentRegex: `(?:${pemBlocks})`,
      secretGroup: 0,
      keywords: Object.freeze(["PRIVATE KEY"]),
    }),
    Object.freeze({
      id: "uri-userinfo-password",
      // Prefixes are unit start or one ASCII space, tab, CR/LF, quote, (, <, =, or >.
      // User is 1-64 ASCII letters/digits or . _ ~ -. Password is nonspace
      // printable ASCII excluding / and @. The required @ prevents a 257-byte hit;
      // the prefix and scheme/user bounds also prevent suffix matches.
      // This recognizes userinfo syntax, not a valid or resolvable URL.
      contentRegex:
        "(?:^|[ \\t\\r\\n\"'(<=>])[A-Za-z][A-Za-z0-9+.-]{0,31}://[A-Za-z0-9._~-]{1,64}:([\\x21-\\x2e\\x30-\\x3f\\x41-\\x7e]{1,256})@",
      secretGroup: 1,
      keywords: Object.freeze(["://"]),
    }),
  ]) satisfies ReadonlyArray<StandaloneRuleDescriptor>,
  declaredClasses: Object.freeze([
    "Labelled ASCII assignments: complete labels; 8-256 characters from letters, digits, _ . / + ~ = -",
    "ASCII word-boundary Bearer tokens: 12-256 letters/digits or - . _ ~ + /, plus 0-2 trailing =",
    "Matching PEM PRIVATE/RSA/EC/OPENSSH/ENCRYPTED PRIVATE KEY markers with base64 text lines",
    "URI userinfo at unit start or after one space/tab/CR/LF, single/double quote, (, <, =, or >; scheme 1-32, user 1-64 letters/digits or . _ ~ -, password 1-256 nonspace printable ASCII excluding / and @",
  ]),
  omissions: Object.freeze([
    "Unknown labels/formats, unlabelled values, and values outside the declared lengths/alphabets may remain visible",
    "No decoding or unescaping; only literal input matching the declared ASCII grammars is detected",
    "Unicode credential values and ASCII punctuation outside each token alphabet may remain visible",
    "Syntax alone cannot distinguish public examples; matching examples are conservatively masked",
    "PEM recognition does not establish cryptographic validity or comprehensive detection coverage",
    "PEM headers, blank or indented body lines, and unsupported type labels may remain visible",
    "A detected short URI password can mask unrelated text because the session masks all exact value occurrences",
  ]),
});
