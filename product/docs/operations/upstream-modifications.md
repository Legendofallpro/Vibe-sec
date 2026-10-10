# Upstream import and modifications

The original T3 Code archive is pinned by `source-lock.json` to commit
`fed41fa88bb27cb4325cb208d571393850bc63c2`. The original import is local
commit `fdc882a`, with the omitted original `.claude/skills` directory symlink
restored by the coordinator's bootstrap correction.

`upstream-base-manifest.json` inventories 24,068 original archive entries. Each
regular file hashes its original archive bytes with SHA-256; each symlink hashes
its target text as UTF-8 without dereferencing. Directories are excluded. The
manifest uses sorted relative paths, JSON indentation of two spaces, and a final
newline. `source-lock.json` hashes those saved manifest bytes. Added review
modules and provenance files are excluded from the original inventory. The
inventory was checked against the archive, rather than regenerated from the
modified tree.

## Changed upstream files

| Upstream path | Purpose |
| --- | --- |
| `packages/contracts/src/index.ts` | Export version-one review contracts and schemas. |
| `apps/server/src/persistence/Migrations.ts` | Register additive migration 057 for review persistence. |

M1.1 adds contracts under `packages/contracts/src/review`, the backend review
store and testkit, and migration `057_ReviewFoundation.ts`. Native T3 records,
previous migration definitions, engine files, and license files remain intact.
Later tasks append their upstream modifications to this table.

## License and packaging follow-up

The imported root `LICENSE` is MIT and remains in the original inventory.
Vendored `.repos` reference sources retain their own license files; the root MIT
notice does not replace those licenses or SDK terms. The complete imported
inventory includes these reference sources for update comparison.

Installed `@anthropic-ai/claude-agent-sdk` `LICENSE.md` states that Anthropic
retains all rights and use is subject to its legal agreements. Installed
`@cursor/sdk` `LICENSE.md` similarly retains Anysphere's rights and refers to
Cursor's terms. These payloads are not declared covered by T3's MIT license.
The imported `pnpm-workspace.yaml` overrides exclude all eight platform-specific
Claude SDK native binary packages because T3 uses the user's Claude executable.
Other SDKs and runtime/native payloads still need the coordinator's complete
license and redistribution pass before packaging. This task records inspection
of these installed notices; it does not claim packaging clearance or alter the
pinned dependency lockfile.
