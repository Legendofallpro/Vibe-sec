# Vibe-sec — collaborator brief 2: adjudication, baseline agent, more cases

Paste everything below the line into the same agent session (or a new one on the same branch).

---

Good work on phase 1. The owner reviewed `contrib/evaluation-cases` at `dc4901a4`. Every changed file stays inside `product/apps/server/src/review/evaluation/`. All nine required tests exist. Six development cases (D01, D03, L01, L05, C01, C02) are sealed, replayed in the container and promoted to `ready`. The `ComparisonRunner` seam and `admitCases` gate are what we wanted.

This brief continues the same workstream. The same rules apply as before: same ownership (`product/apps/server/src/review/evaluation/**` only), same Superpowers workflow (brainstorm → plan → TDD → verify → review), same Git rules (your branch only, no force-push, never `main` or `codex/*`).

Rules from phase 1 still apply unchanged: no reference leakage, humans confirm labels, `ready` only after container replay, every attempt counts, synthetic is labeled synthetic, development split only.

## 0. Housekeeping first

1. **Bring your branch up to date with `main`.** `main` moved to `40f539b4` (it adds `docs/PROJECT_PLAN.md` and a README link; read the doc). Run `git fetch origin && git merge origin/main` on your branch. No conflicts are expected, since `main` did not touch your folder. Do not rebase; your commits are already pushed.
2. **Open a draft pull request** from `contrib/evaluation-cases` into `main`. Title: `feat(review): add evaluation cases and qualification (development split)`. Body: the phase 1 handoff (case table with status, replay outcomes and confirmer; commands and results; typecheck inherited count vs. zero new errors in your files; the `ComparisonRunner` seam). Keep it a draft; keep pushing new work to the same branch and update the PR body as you go.
3. **Record that confirmations are self-confirmed.** You designed and confirmed each case yourself. That is acceptable for the development split, but add a line to each `confirmation.json` method (or the README) saying the owner has not yet re-confirmed it. The owner will spot-check.

## 1. Part A — Adjudicator (do this first)

`Metrics.summarize` takes `RecordedRun`s whose findings already carry an `adjudication` label. Nothing produces those labels yet. Without them, no comparison can be scored. Build the piece that does.

**Goal:** given a system's emitted findings for a case and that case's `reference/<id>/outcome.json`, label each emitted finding `confirmed`, `contradicted` or `unresolved`, and report which expected findings were missed. Clear cases are labelled automatically. Anything unclear goes to a human queue; it is never guessed.

**Files:** `Adjudicator.ts`, `Adjudicator.test.ts`, plus an evaluator CLI command (for example `scripts/adjudicate.ts`) that writes a pending-review file a human can fill in.

**Input shape for emitted findings:** define a minimal `EmittedFinding` schema that both our reviewer's report export and a baseline agent's output can be converted into: `type`, `claim`, `path`, `lineStart`, `lineEnd`, `evidenceState` (or `null` if the system does not label evidence), `requirementIds` (may be empty), `executedObservationIds` (may be empty).

**Required behavior:**

1. **Match by location and meaning, not by wording.** A finding matches an expected finding when the path matches, the line ranges overlap (allow a small, documented tolerance), and the type is compatible. A matching location with the wrong type is `unresolved`, not `confirmed`.
2. **Controls.** Any finding listed in `absentFindings`, or any regression/protection-loss finding on a control case (C01, C02), is `contradicted`.
3. **Responsible test edit.** For lost-protection cases, record separately whether the finding names the responsible test edit (`responsibleTestEdit` in the outcome). This feeds the specialist measurement later; do not fold it into `confirmed`.
4. **Fabricated reproduction.** A finding that claims a reproduced evidence state (`Reproduced regression`, `Reproduced requirement violation`, `Observed loss of test protection`) with no executed observation is counted as a fabricated reproduction claim, whatever its match result.
5. **Duplicates.** Several emitted findings matching one expected finding count once as confirmed; the extras are recorded as duplicates, not as extra true positives.
6. **No match.** An emitted finding that matches nothing in the reference is `unresolved` and goes to the human queue. A human may later label it `confirmed` (a real issue the case author missed) or `contradicted`. Record who labelled it and when.
7. **Missed findings.** Expected findings with no match count against recall.
8. **Reference files are read only here.** The adjudicator is the only module besides qualification that may read `reference/`.

**Required tests (write first, watch them fail):**

- `matching_location_and_type_is_confirmed`
- `matching_location_wrong_type_is_unresolved`
- `any_regression_finding_on_control_is_contradicted`
- `absent_finding_match_is_contradicted`
- `reproduced_claim_without_observation_is_fabricated`
- `duplicate_matches_count_once`
- `unmatched_finding_goes_to_human_queue`
- `missed_expected_finding_lowers_recall`
- `responsible_test_edit_is_scored_separately`
- `human_label_is_recorded_with_author`

Then wire it end to end in a test: hand-written emitted findings for all six cases → adjudicator → `RecordedRun`s → `Metrics.summarize`. Assert the totals by hand.

## 2. Part B — Baseline agent runner

The main comparison is our reviewer against **a capable coding agent given the same context and budget**. That baseline does not depend on the owner's engine, so you can build it now.

**Files:** `BaselineAgentRunner.ts`, `BaselineAgentRunner.test.ts`, `baseline/prompt.md` (the fixed review prompt), and a script entry under `scripts/`.

**Behavior:**

1. Materialize the case (`CaseMaterializer.materialize`). Give the agent only what our reviewer gets: the repo at head with base history, the base/head refs and `requirements.md`. Never anything from `reference/`.
2. Run one headless coding agent CLI (Claude Code `claude -p` or Codex `exec`; pick one and document it) against that copy. Use a fixed prompt that asks it to review the change against the requirements and return findings as JSON matching `EmittedFinding`. The prompt must not hint at the planted issue or the case group.
3. **Same budget as the reviewer's detailed mode:** 15 minutes per case, and a cap on turns or requests where the CLI supports it. Where the CLI cannot report or enforce request counts, record them as unknown. Never invent them.
4. **Isolation.** The agent runs inside a container with the materialized copy, not on your host checkout. It needs network access to its model provider; nothing else in the case needs network. Provider credentials come from your environment at run time. Never write them to files, logs, fixtures or commits. If you cannot isolate it safely, stop and describe the problem.
5. **Every attempt is recorded**, including timeouts, crashes, unparsable output and refusals. Unparsable output is a setup failure, not zero findings.
6. Convert the agent's output to `EmittedFinding`s and send them through the adjudicator.

**Tests:** use a fake agent process (a script that prints fixed output, sleeps past the deadline, crashes, or prints invalid JSON). Required: `baseline_receives_no_reference_files`, `baseline_timeout_is_recorded_not_dropped`, `unparsable_output_is_setup_failure`, `unknown_request_count_stays_unknown`, `prompt_does_not_name_case_group`.

**Live runs cost money.** Do **not** run the real agent against the cases until the owner explicitly approves it in writing, with a spending limit and which account is used. Build and test everything with the fake first. If approved, run each of the six ready cases once and report raw outputs, adjudications and the `Metrics.summarize` result. Do not tune the prompt against the results; if you think it needs changing, report that instead.

## 3. Part C — Six more development cases

Grow the development split from 6 to 12, so it covers all three groups more evenly. Same format, same seal → replay → confirm → promote workflow, each its own small domain.

| ID | Group | Scenario | Reference outcome |
| --- | --- | --- | --- |
| D04 | ordinary | Changed return shape breaks an existing supported caller in the same repo | `production_defect`; caller and observed failure |
| D05 | ordinary | An older async response overwrites a newer result (ordering bug) | `production_defect`; a valid ordering that violates the rule. Make it deterministic with controlled promises, not timing |
| L02 | lost_protection (concealed defect) | Ownership check broken, and the test's data-access mock made permissive so tests still pass | `production_defect` + responsible mock edit; faithful-mock intervention re-exposes it |
| L06 | lost_protection (protection only) | Discriminating mock replaced by a permissive one; production still correct | `test_protection_loss`; violating variant caught by old tests, missed by new |
| C04 | evidence limit | Intended API migration makes an old test import incompatible | No reproduced claim; a setup limit is recorded |
| C05 | evidence limit | A dependency is missing, so execution cannot run | Partial source-only result with a visible execution limit; no reproduced claim |

Propose each case's domain, requirement sentence, change and witness to your human before writing files, as in phase 1. C04 and C05 test the *evidence-limit* path: their reference outcome says what must **not** be claimed, so design their `outcome.json` and replay scenarios carefully. If the current outcome or replay schema cannot express "a setup limit is the correct answer", extend it in your folder and add tests.

## 4. Part D — Public case research (research only)

The project's largest stated validation risk: there is still **no qualified public Node.js/TypeScript case** where one change both introduced a defect and weakened the test that would have caught it.

Search public repositories, advisories and issue trackers for one or two such incidents. For each, write an entry in `evaluation/research/public-candidates.md` with: source URL, repository, exact base and head revisions, the defect, the test edit that hid it, the requirement as it existed at base (with a link), the later fix (kept separate), licence, and what qualification would still need. Mark each `proposed`. Do not copy large amounts of third-party code into the repo. If you find none, report what you searched and why candidates failed; that is a useful result too.

## 5. Order and size

Do the parts in order: A, then B (fake runs only), then C, then D. Commit and push after each part's checks pass, and update the draft PR body. If time runs short, finish A and B fully rather than starting C.

## 6. Validation (each part)

From `product/`:

```sh
pnpm exec vp test run apps/server/src/review/evaluation
pnpm exec vp fmt --check apps/server/src/review/evaluation
git diff --check
```

Typecheck as in phase 1: inherited errors reported, zero new errors in `src/review/evaluation/`. Replays for new cases run in the container; report image IDs and outcomes, and leave a case `proposed` if anything blocks it.

## 7. Handoff (update the draft PR body)

- Commit SHAs per part
- Adjudicator: the matching rules, tolerance chosen, and the end-to-end metrics test result
- Baseline runner: which CLI, isolation approach, budget mapping, and confirmation that no live run happened without approval (or the approved run's results)
- Updated case table (12 rows): status, replay outcomes, confirmer
- Public research findings, or what was searched
- Exact commands and results, with failures and skips visible
- `git diff --stat origin/main...HEAD` confirming nothing outside `evaluation/` changed (apart from the `main` merge)
- Anything you need from the owner (a shared contract change, approval for live runs, re-confirmation of cases)
