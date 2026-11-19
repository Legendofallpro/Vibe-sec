import { assert, describe, it } from "@effect/vitest";
import * as Identity from "./DeepSecurityServiceIdentity.ts";

const IMAGE = `sha256:${"b".repeat(64)}`;
const OTHER_IMAGE = `sha256:${"c".repeat(64)}`;
const base = {
  baseUrl: "http://deep.test:8080/preview",
  provider: "registered-provider",
  imageDigest: IMAGE,
};
const identity = (
  input: Partial<Parameters<typeof Identity.deepSecurityServiceIdentity>[0]> = {},
) => Identity.deepSecurityServiceIdentity({ ...base, ...input });
const digest = (input: Partial<Parameters<typeof Identity.deepSecurityServiceIdentity>[0]> = {}) =>
  identity(input).digest;

describe("DeepSecurityServiceIdentity", () => {
  it("is stable for one profile and ignores a path on the same origin", () => {
    const first = identity();
    assert.strictEqual(identity().digest, first.digest);
    assert.strictEqual(digest({ baseUrl: "http://deep.test:8080/other" }), first.digest);
    assert.strictEqual(first.sourceRevision, Identity.DEEP_SECURITY_SOURCE_REVISION);
    assert.isTrue(first.available);
    assert.isNull(first.unavailableReason);
  });

  it("changes when the endpoint, provider, source revision or image changes", () => {
    const original = digest();
    assert.notStrictEqual(digest({ baseUrl: "http://other.test:8080/preview" }), original);
    assert.notStrictEqual(digest({ provider: "another-provider" }), original);
    assert.notStrictEqual(digest({ imageDigest: OTHER_IMAGE }), original);
    const profile = {
      endpointOrigin: "http://deep.test:8080",
      provider: "registered-provider",
      image: { state: "pinned" as const, digest: IMAGE },
    };
    assert.notStrictEqual(
      Identity.deepSecurityServiceIdentityDigest({ ...profile, sourceRevision: "revision-a" }),
      Identity.deepSecurityServiceIdentityDigest({ ...profile, sourceRevision: "revision-b" }),
    );
  });

  it("marks an undeclared image unpinned and keeps the profile unavailable", () => {
    const unpinned = identity({ imageDigest: undefined });
    assert.isNotNull(unpinned.digest);
    assert.deepStrictEqual(unpinned.image, { state: "unpinned" });
    assert.isFalse(unpinned.available);
    assert.strictEqual(unpinned.unavailableReason, "image-unpinned");
    // The marker is explicit, so an unpinned profile still has a stable digest.
    assert.strictEqual(unpinned.digest, identity({ imageDigest: undefined }).digest);
    assert.notStrictEqual(unpinned.digest, digest());
  });

  it("refuses an invalid image, endpoint or missing provider", () => {
    const invalidImage = identity({ imageDigest: "latest" });
    assert.isNull(invalidImage.digest);
    assert.deepStrictEqual(invalidImage.image, { state: "invalid" });
    assert.strictEqual(invalidImage.unavailableReason, "image-invalid");

    const invalidEndpoint = identity({ baseUrl: "file:///tmp/pentagi" });
    assert.isNull(invalidEndpoint.digest);
    assert.isNull(invalidEndpoint.endpointOrigin);
    assert.strictEqual(invalidEndpoint.unavailableReason, "endpoint-invalid");

    const noProvider = identity({ provider: "  " });
    assert.isNotNull(noProvider.digest);
    assert.isFalse(noProvider.available);
    assert.strictEqual(noProvider.unavailableReason, "provider-missing");
  });

  it("carries no credential and accepts only a digest or reference", () => {
    const first = identity();
    assert.isTrue(Identity.isDeepSecurityServiceIdentityDigest(first.digest));
    assert.isFalse(Identity.isDeepSecurityServiceIdentityDigest("token-canary"));
    assert.strictEqual(
      Identity.deepSecurityTargetIdentity({ targetId: "target-1", snapshotId: "snapshot-1" }),
      "snapshot:snapshot-1/target:target-1",
    );
    assert.isTrue(
      Identity.isDeepSecurityTargetIdentity(
        Identity.deepSecurityTargetIdentity({ targetId: "target-1", snapshotId: "snapshot-1" }),
      ),
    );
    assert.isFalse(Identity.isDeepSecurityTargetIdentity(""));
  });
});
