# Opt-in provider review qualification

Reviews through an Existing T3 provider ("Existing T3 provider · Trusted host v1")
require exact runtime, model and role qualification. The server starts unqualified
unless it is given `T3CODE_REVIEW_QUALIFICATION_MANIFEST`, an absolute path to a
readonly JSON manifest. The registry reads it once at startup; a changed file
requires a restart. Without it, trusted-host reviews remain unavailable.

The manifest is at most 16 KiB and names only audited runtime versions. For
OpenCode, those are the `2.0.x` releases accepted by the adapter plus `2.1.4` and
`2.2.6`. Each entry must contain exactly `driver`, `runtimeVersion`, `model`,
`role`, `profileId` and `evidenceId`. Unknown fields, writable or symbolic-link
files, invalid manifests, oversized files and unaudited versions yield no
qualifications. Failures log one fixed reason and never expose the path or file
content.

Keep the manifest a regular file with no write bits (`chmod 400`), outside
repository control:

```json
{
  "schemaVersion": 1,
  "qualifications": [
    {
      "driver": "opencode",
      "runtimeVersion": "2.2.6",
      "model": "opencode-go/deepseek-v4.1-flash",
      "role": "discovery",
      "profileId": "opencode-2-review-v1",
      "evidenceId": "opencode-2-2-6-deepseek-v4-1-flash-demo-v1"
    },
    {
      "driver": "opencode",
      "runtimeVersion": "2.2.6",
      "model": "opencode-go/deepseek-v4.1-flash",
      "role": "investigation",
      "profileId": "opencode-2-review-v1",
      "evidenceId": "opencode-2-2-6-deepseek-v4-1-flash-demo-v1"
    },
    {
      "driver": "opencode",
      "runtimeVersion": "2.2.6",
      "model": "opencode-go/deepseek-v4.1-flash",
      "role": "challenge",
      "profileId": "opencode-2-review-v1",
      "evidenceId": "opencode-2-2-6-deepseek-v4-1-flash-demo-v1"
    },
    {
      "driver": "opencode",
      "runtimeVersion": "2.2.6",
      "model": "opencode-go/deepseek-v4.1-flash",
      "role": "reporting",
      "profileId": "opencode-2-review-v1",
      "evidenceId": "opencode-2-2-6-deepseek-v4-1-flash-demo-v1"
    }
  ]
}
```

Set the variable for the intended server process and restart it. Dispatch still
rechecks the observed runtime version, actual model, inventory digest and the
saved connection binding, so a declaration cannot substitute for an installed or
signed-in runtime.
