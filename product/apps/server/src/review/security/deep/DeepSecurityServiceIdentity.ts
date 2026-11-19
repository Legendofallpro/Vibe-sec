import * as NodeCrypto from "node:crypto";

/**
 * Backend-only identity of the external service profile an attempt was admitted against.
 *
 * The digest covers the normalized endpoint origin, the configured provider name, the pinned
 * PentAGI source revision and the declared image digest. It deliberately carries no credential,
 * and the endpoint itself never leaves the server: only the digest is persisted or compared.
 */
export const DEEP_SECURITY_SOURCE_REVISION = "cffed9485aa1cca70762cd08a57ac62a80406258";

/** The explicit marker used when no image digest was declared. It never makes a profile usable. */
export const DEEP_SECURITY_IMAGE_UNPINNED = "unpinned";

const IDENTITY_DIGEST = /^sha256:[0-9a-f]{64}$/;
const IMAGE_DIGEST = /^sha256:[0-9a-fA-F]{64}$/;

export type DeepSecurityServiceImage =
  | { readonly state: "pinned"; readonly digest: string }
  | { readonly state: "unpinned" }
  | { readonly state: "invalid" };

export type DeepSecurityServiceUnavailableReason =
  | "image-unpinned"
  | "image-invalid"
  | "endpoint-invalid"
  | "provider-missing";

export interface DeepSecurityServiceIdentityProfile {
  readonly endpointOrigin: string;
  readonly provider: string;
  readonly sourceRevision: string;
  readonly image: Exclude<DeepSecurityServiceImage, { readonly state: "invalid" }>;
}

export interface DeepSecurityServiceIdentity {
  /** Null when the configuration cannot produce a trustworthy identity. */
  readonly digest: string | null;
  /** Backend-only diagnostics. Never copy this into a public DTO. */
  readonly endpointOrigin: string | null;
  readonly provider: string;
  readonly sourceRevision: string;
  readonly image: DeepSecurityServiceImage;
  /** False while any part of the profile is unpinned or invalid. */
  readonly available: boolean;
  readonly unavailableReason: DeepSecurityServiceUnavailableReason | null;
}

/** Stable digest over the profile. Exposed separately so tests can vary the pinned revision. */
export const deepSecurityServiceIdentityDigest = (
  profile: DeepSecurityServiceIdentityProfile,
): string =>
  `sha256:${NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        "deep-security-service-identity-v1",
        profile.endpointOrigin,
        profile.provider,
        profile.sourceRevision,
        profile.image.state === "pinned" ? profile.image.digest : DEEP_SECURITY_IMAGE_UNPINNED,
      ]),
    )
    .digest("hex")}`;

export const isDeepSecurityServiceIdentityDigest = (value: unknown): value is string =>
  typeof value === "string" && IDENTITY_DIGEST.test(value);

/** A reference to the target intent this attempt is bound to. It is not a build-attestation claim. */
export const deepSecurityTargetIdentity = (input: {
  readonly targetId: string;
  readonly snapshotId: string;
}): string => `snapshot:${input.snapshotId}/target:${input.targetId}`;

export const isDeepSecurityTargetIdentity = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 256;

const imageOf = (imageDigest: string | undefined): DeepSecurityServiceImage => {
  if (imageDigest === undefined) return { state: "unpinned" };
  return IMAGE_DIGEST.test(imageDigest)
    ? { state: "pinned", digest: imageDigest.toLowerCase() }
    : { state: "invalid" };
};

export const deepSecurityServiceIdentity = (input: {
  readonly baseUrl: string;
  readonly provider: string | undefined;
  readonly imageDigest: string | undefined;
  /** Overridden only by tests that check the digest's sensitivity to the source pin. */
  readonly sourceRevision?: string;
}): DeepSecurityServiceIdentity => {
  const sourceRevision = input.sourceRevision ?? DEEP_SECURITY_SOURCE_REVISION;
  const provider = input.provider?.trim() ?? "";
  const image = imageOf(input.imageDigest);
  const parsed = URL.parse(input.baseUrl);
  if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    return {
      digest: null,
      endpointOrigin: null,
      provider,
      sourceRevision,
      image,
      available: false,
      unavailableReason: "endpoint-invalid",
    };
  }
  if (image.state === "invalid") {
    return {
      digest: null,
      endpointOrigin: parsed.origin,
      provider,
      sourceRevision,
      image,
      available: false,
      unavailableReason: "image-invalid",
    };
  }
  const digest = deepSecurityServiceIdentityDigest({
    endpointOrigin: parsed.origin,
    provider,
    sourceRevision,
    image,
  });
  const unavailableReason =
    image.state === "unpinned"
      ? ("image-unpinned" as const)
      : provider.length === 0
        ? ("provider-missing" as const)
        : null;
  return {
    digest,
    endpointOrigin: parsed.origin,
    provider,
    sourceRevision,
    image,
    available: unavailableReason === null,
    unavailableReason,
  };
};
