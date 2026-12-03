# Vibe-sec — diagnostics addendum: link to security coverage

Owner note: this addendum is **not issued yet**. It applies to whichever diagnostics brief is in use ([Cursor](cursor-diagnostics-prompt.md) or [Claude](contributor-claude-prompt.md)). It adds no implementation work and does not change that contributor's ownership. Paste everything below the line when you send it.

---

Your assignment and ownership are unchanged. This note describes how the review engine will use your output in M4.1, so that you keep the needed fields stable.

The owner is adding security coverage units (surface, boundary, subsystem, attack class) to the engine. The engine, not your code, links a `DiagnosticAlert` to a coverage unit as a **lead reference**. An alert never marks a unit as investigated, never becomes a finding, and never replaces independent discovery.

The engine relies on these existing fields:

- `path`: snapshot-relative and mapped to the snapshot (`scanner_path_must_map_to_snapshot`);
- `ruleId` and `fingerprint`: stable across unrelated line shifts (`fingerprint_survives_unrelated_line_shift`);
- `DiagnosticObservation.outcome`, `skippedPaths` and `errors`: a partial or failed scan stays visibly incomplete (`missing_database_is_not_clean`);
- sanitized messages and raw artifacts (`secret_masked_in_all_tool_outputs`).

Requested from you: if any of these fields or tests change meaning in your branch, say so in your PR description. Do not add coverage, security-context or ledger code; that belongs to the owner.
