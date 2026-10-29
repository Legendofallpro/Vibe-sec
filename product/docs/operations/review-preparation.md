# Opt-in review input preparation

Preparation is unavailable unless the server starts with
`T3CODE_REVIEW_PREPARATION_MANIFEST` pointing to an absolute readonly manifest.
This startup opt-in exposes one qualified host pair; an owner must still save an
execution selection and acknowledge the current local trust contract. It does not
change profiles or select a default. No installation or activation has been done
as part of this code change.

The release catalog binds Gitleaks **8.30.1**, **darwin/arm64**, protocol
`gitleaks-stdin-unredacted-v1`, to the original standalone
`source-review-secret-patterns-v1` rules. Its source is the
[official v8.30.1 release](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1).
The qualification evidence identity is
`gitleaks-8-30-1-darwin-arm64-source-v1-20261022`.

| File                 |    Bytes | SHA-256                                                            |
| -------------------- | -------: | ------------------------------------------------------------------ |
| Extracted executable | 21324882 | `ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f` |
| Standalone rules     |     1407 | `c40ce43eb446462874b0309bba9aa3114e8fbb89fe4f5f4422fbfa652d685e94` |
| Empty ignore file    |        0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |

An administrator must separately acquire and verify the pinned executable, copy
the exact shipped `apps/server/src/review/input/rules/source-review-secret-patterns-v1.toml`
artifact, and create an empty ignore file. Keep all three regular files and the
manifest readonly (no owner, group, or other write bits), outside repository
control. Git does not preserve readonly mode; a source checkout may be writable.
After copying and verifying bytes, use `chmod 500` on the executable and
`chmod 400` on the rules, empty ignore file, and manifest in their owner-controlled
locations. The executable needs execute permission. Paths must be absolute,
at most 4096 UTF-8 bytes, and contain no control characters. The exact five-field
manifest is at most 16 KiB:

```json
{
  "schemaVersion": 1,
  "catalogPairId": "gitleaks-8-30-1-darwin-arm64-source-review-v1",
  "executablePath": "/absolute/admin-owned/gitleaks",
  "rulesPath": "/absolute/admin-owned/source-review-secret-patterns-v1.toml",
  "emptyIgnorePath": "/absolute/admin-owned/empty.ignore"
}
```

Set the environment variable for the intended server process, then restart it.
The registry reads once at startup. A changed file requires a restart; there is
no reload, PATH lookup, download, install, scanner probe, or repository config
discovery. Unknown pairs, writable or symbolic-link files, invalid manifests,
unsupported hosts, and mismatched bytes remain unavailable without exposing
local paths or content in configuration results. Managed preparation remains
unavailable. Settings and resolve do not execute the scanner or reread files.

Use saved mode `trusted-static-host-v1`, installation ID
`gitleaks-8-30-1-darwin-arm64`, and rules ID `source-review-secret-patterns-v1`, with
the current `trusted-host-secret-preparation-v1` contract ID and digest supplied
by the server's settings contract. An outdated acknowledgment or different IDs
remain unavailable. Do not manufacture an acknowledgment from this document.

The registry bounds handle reads and checks regular-file type, readonly mode,
identity, size, and hashes. Its static symlink preflight is not an atomic nofollow
open and does not resist trusted-administrator races. The scanner adapter retains
its actual nofollow acquisition and execution-time identity/hash checks. Local
software and host settings remain trusted: no hard host, network, CPU, RAM, or
filesystem sandbox or secure-erasure promise is provided.

Qualification proves compatibility for the exact binary/rules pair using
synthetic fixtures. It does not establish comprehensive detection coverage. The
pack recognizes bounded ASCII labelled assignments, Bearer tokens, supported PEM
private-key blocks, and URI userinfo passwords. Unknown formats, unlabelled or
short values, encoded or escaped credentials, Unicode values, and other omitted
syntax may remain visible; matching public examples can be masked. All other
preparation limitations remain, and historical records are unchanged.
