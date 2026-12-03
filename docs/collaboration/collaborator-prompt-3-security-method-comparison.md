# Vibe-sec — evaluation addendum: security-method comparison

Owner note: this addendum is **not issued yet**. Send it only after brief 2 is complete and M4.1 provides the `securityMethod` profile setting. Until then the evaluation contributor's assignment is unchanged. Paste everything below the line into the same agent session or a new one on the same branch.

---

This addendum adds one comparison task to your existing workstream. Everything else stays the same: ownership is `product/apps/server/src/review/evaluation/**` only, with the same Superpowers workflow, Git rules and phase 1 rules (no reference leakage, humans confirm labels, `ready` only after container replay, every attempt counts, synthetic is labeled synthetic). Do not change the 24-case design or the original comparison.

## Background

The owner is adapting selected methods from Cloudflare's MIT-licensed `security-audit-skill` (commit `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`) into the review engine. These are a security context, coverage units and structured authorization hypotheses. The engine exposes a review-profile setting `securityMethod: 'current' | 'adapted'`. Whether the adapted method helps is a hypothesis. Your job is to measure it fairly, not to confirm it.

## Task

1. **Separate manifest.** Add a security-method case set next to the existing manifest, development split first. Each case is its own small Node.js 24 repository family with human-confirmed expected outcomes. Required cases:
   - a missing ownership check (vulnerable) and the same code with the check restored (corrected);
   - a legitimate-access control: an allowed actor must not be reported;
   - a parallel route that discovery is likely to miss;
   - stale prior evidence: a caller or access control changes after an earlier review (runs only once the owner reports M4.1b ready);
   - a fabricated reproduction claim with no managed execution;
   - a retained note containing hostile instructions;
   - budget exhaustion with investigation still open.
2. **Three systems through the existing `ComparisonRunner` seam:** `reviewer` with `securityMethod: 'current'`, `reviewer` with `securityMethod: 'adapted'`, and the capable `agent` baseline. Use identical inputs, requirements, model configurations, tools and aggregate budgets. If the owner asks for a run of the unmodified upstream skill, record it as a fourth system with its different execution requirements disclosed.
3. **Metrics.** Record useful findings, false alarms, missed applicable cases, incomplete checks, reviewer assessment effort, repeated work, elapsed time and actual model usage. Unknown usage stays unknown. Incomplete and failed runs stay in every total.

**Tests (write first):** `security_systems_receive_identical_inputs_and_budget`, `security_method_setting_is_the_only_profile_difference`, `reference_labels_are_not_visible_to_any_security_system`, `incomplete_security_run_stays_in_total`, and `unknown_security_usage_stays_unknown`.

## Not your task

Do not edit engine, security, runner or input files; they belong to the owner. If the comparison needs an engine change, report it. Do not claim the adapted method is better, effective or unique. Report the numbers, denominators and limits.
