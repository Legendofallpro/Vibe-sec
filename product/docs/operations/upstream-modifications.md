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

| Upstream path                                                     | Purpose                                                                                                                          |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/index.ts`                                 | Export review and sanitized immutable configuration contracts.                                                                   |
| `packages/contracts/src/environmentHttp.ts`                       | Register authenticated typed review operations and separate owner command inputs from public DTOs.                               |
| `apps/server/src/persistence/Migrations.ts`                       | Register additive migrations 057 and 058 for review persistence and immutable configuration.                                     |
| `apps/server/src/persistence/reconcileV2PreviewMigration.test.ts` | Preserve preview reconciliation regression coverage with additive 057/058 history expectations.                                  |
| `apps/server/src/server.ts`                                       | Compose the shared automated-review application and HTTP graph, preserving upstream diff preview and ordinary provider services. |
| `packages/client-runtime/package.json`                            | Expose the existing selected-environment authenticated HTTP helper through a package subpath.                                    |
| `packages/client-runtime/src/state/environmentHttpAuth.ts`        | Re-export the existing connection authorization service tag for consumers of that helper; authentication behavior is unchanged.  |
| `apps/web/src/components/sidebar/SidebarChrome.tsx`               | Add the Reviews navigation entry.                                                                                                |
| `apps/web/src/components/sidebar/mainAppLocation.ts`              | Keep review routes and descendants in utility-page navigation.                                                                   |
| `apps/web/src/routes/settings.providers.tsx`                      | Mount owner review setup for the already selected authenticated environment, preserving ordinary provider settings.              |
| `apps/web/src/routeTree.gen.ts`                                   | Mechanically register the Reviews routes with the installed TanStack generator.                                                  |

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
