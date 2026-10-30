import * as Rules from "./StandaloneSecretRules.ts";
import type { PreparationDeclaration } from "./PreparationConfiguration.ts";

/** Release-owned proof pins. A local manifest selects these claims; it cannot supply them. */
export const sourceReviewPreparationPair = Object.freeze({
  pairId: "gitleaks-8-30-1-darwin-arm64-source-review-v1",
  installationId: "gitleaks-8-30-1-darwin-arm64",
  rulesId: "source-review-secret-patterns-v1",
  evidenceId: "gitleaks-8-30-1-darwin-arm64-source-v1-20261022",
  binarySha256: "ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f",
  binarySizeBytes: 21324882,
  actualVersion: "8.30.1",
  platform: "darwin",
  architecture: "arm64",
  protocolId: "gitleaks-stdin-unredacted-v1" as const,
  toolSourceRef: "https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1",
  rulesSha256: "c40ce43eb446462874b0309bba9aa3114e8fbb89fe4f5f4422fbfa652d685e94",
  rulesSizeBytes: 1407,
  emptyIgnoreSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  emptyIgnoreSizeBytes: 0,
  descriptors: Rules.sourceReviewSecretPatterns.descriptors,
  declaredClasses: Rules.sourceReviewSecretPatterns.declaredClasses,
  omissions: Rules.sourceReviewSecretPatterns.omissions,
});

/** Call only after validateQualifiedDeclaration binds serialized descriptors to the rules digest.
 * Compatibility evidence applies only to this exact pair, not general detection coverage.
 */
export const isSourceReviewQualifiedDeclaration = (
  declaration: PreparationDeclaration,
): boolean => {
  const pair = sourceReviewPreparationPair;
  const { installation, rules } = declaration;
  return (
    installation.id === pair.installationId &&
    rules.id === pair.rulesId &&
    installation.qualificationEvidenceId === pair.evidenceId &&
    rules.qualificationEvidenceId === pair.evidenceId &&
    installation.executable.sha256 === pair.binarySha256 &&
    installation.executable.sizeBytes === pair.binarySizeBytes &&
    installation.actualVersion === pair.actualVersion &&
    installation.platform === pair.platform &&
    installation.architecture === pair.architecture &&
    installation.protocolId === pair.protocolId &&
    installation.toolSourceRef === pair.toolSourceRef &&
    rules.rules.sha256 === pair.rulesSha256 &&
    rules.rules.sizeBytes === pair.rulesSizeBytes &&
    rules.emptyIgnore.sha256 === pair.emptyIgnoreSha256 &&
    rules.emptyIgnore.sizeBytes === pair.emptyIgnoreSizeBytes
  );
};
