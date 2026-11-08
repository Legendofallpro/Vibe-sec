# Data isolation and access lifecycle

Use this guidance when an observed boundary controls access to stored, derived, exported, restored,
or deleted data, or when an owner, tenant, membership, or permission change affects later access.
Follow one data item through every copy and state transition instead of reviewing endpoints in
isolation.

## Trace one data item

Pick the protected record or object. Draw its primary write, direct read, list and count, cache,
search or index copy, event and background path, export or backup, deletion or revocation, restore,
and migration. Mark the principal and tenant at every edge, and name the query, key, path, policy,
or row-level predicate that enforces the boundary at each one.

## Owner and tenant enforcement

- A tenant or owner field on a record is not isolation. Find the predicate that enforces it for
  each read and write path, and check every path, not only the interactive one.
- An owner or tenant identity accepted from the request body, query, header, or path is untrusted.
  The server must derive the scope from the authenticated principal or from a record it has already
  bound to that principal.
- Compare direct lookup, nested relationship traversal, background jobs, admin operations, imports,
  and legacy routes. These commonly omit the request-scoped identity that the main endpoint carries.
- Check composite keys: cache keys, object paths, uniqueness constraints, search document IDs,
  temporary files, and deduplication keys that omit tenant or environment let two principals
  overwrite or retrieve the same logical entry.
- Check disagreements between a policy layer, ORM default scope, authorization filter, and a raw or
  bypass client. Joins, aggregates, aliases, views, transactions, and error paths can apply a
  different predicate from the one the policy intends.

## Derived copies and alternate readers

- A primary record's access or lifecycle can change while a searchable, cached, embedded, preview,
  log, replica, or analytics copy keeps the old content. Check filtering at retrieval time as well
  as at ingestion and invalidation.
- Private content or credentials emitted into logs, traces, diagnostics, exports, or backups reach
  readers with broader access or longer retention. Confirm the data class and a realistic reader;
  a field name or a public identifier alone is not a finding.
- Counts, filters, ordering, errors, unique constraints, timings, and existence checks can disclose
  protected state. Require a concrete confidential predicate and an observable distinction.

## Deletion, revocation, and restore

- Deletion and revocation are lifecycle contracts. Check current, historical, cached, indexed,
  exported, restored, and queued copies within the product's stated boundary.
- A direct lookup, search, relation traversal, object link, background processor, or restore that
  ignores a soft-delete or tombstone predicate can return or act on deleted or revoked data.
- Removing a membership, lowering a role, withdrawing consent, or revoking a secret must invalidate
  sessions, caches, subscriptions, queued jobs, and materialized data that would otherwise keep
  authorizing later operations.
- Retention and queued work can recreate or retain data after deletion in the primary store. Look
  for tombstone propagation and idempotent deletion.
- Restore, undo, undelete, and replica recovery can reintroduce records, credentials, memberships,
  or permissions that current policy no longer allows. Re-authorize restored state and reapply
  lifecycle changes made after the snapshot.
- Migration and backfill can leave old records without an owner or tenant, collide incompatible
  identifiers, or let old and new readers apply different defaults. Check the migrated and
  partially migrated paths, not only the destination schema.

A retention or privacy preference alone is not an access violation. Require an explicit data-access
boundary or a deletion or revocation guarantee, plus an unauthorized reader or a later operation
that should have been excluded.

## Reason and report

State a hypothesis as actor, resource, violated rule, necessary conditions, strongest preventing
control, and the supported or unresolved outcome. Name the intended source-of-truth policy and the
path that omits or disagrees with it, and check whether another layer enforces the same condition.
Trace a lower-trust input through each control to a concrete effect, and look for permitted behavior
that weakens the claim.

A finding is a model proposal. The backend assigns evidence states from recorded evidence and
managed observations. Do not claim that a request was sent, a control was bypassed, or a record was
read unless a managed observation records it. An investigated unit records work performed; it never
means the code is secure. Respect the request and time budget. When capacity runs out, leave the
unit unfinished and list its remaining work rather than implying that coverage is complete.
