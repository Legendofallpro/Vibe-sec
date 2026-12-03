# Vibe-sec — collaborator brief 4: end-to-end evaluation pipeline

Owner note: the held-out case set is deliberately left out of this brief and will come in a later one.

Paste everything below the line into a new agent session.

---

PR #20 is **merged** (`c4eb5bc0`), together with the owner's knip config change in PR #21 (`2fce3f84`). The owner re-ran your branch at `9947a30b` independently: 116 passed, 2 skipped (live isolation, unselected), 0 type errors, format clean. Thank you. The evaluation folder is now on `main`.

This brief turns the parts you built into one working pipeline. Do not create held-out cases; that is a later brief.

Everything from briefs 1–3 still applies:

- **Ownership:** `product/apps/server/src/review/evaluation/**` only. You may **import** (read and call) engine code such as the review service, report renderer, contracts and test rig. You may **not** edit any file outside `evaluation/`. If you need an engine change, stop and describe it in the PR.
- **Workflow:** Superpowers (brainstorm → plan → TDD → systematic debugging → verify → independent review → finish branch).
- **Evaluation rules:**
  - no reference leakage;
  - humans confirm labels;
  - `ready` only after a two-run container replay;
  - every attempt counts;
  - synthetic is labelled synthetic;
  - every change to a sealed case goes in `CHANGELOG.md`.
- **No paid model calls.** No live baseline run, and no real provider in any test. Everything uses deterministic doubles.

## Setup

```sh
git fetch origin
git switch -c contrib/evaluation-pipeline origin/main   # main is at 2fce3f84 or later
git rev-parse HEAD
```

Do not reuse `contrib/evaluation-cases`; it is merged. Open a **draft PR** into `main` after your first pushed commit, and keep its body updated as each part lands.

**The owner is changing engine files in parallel** (branch `codex/t3-provider-review-bridge`). If an engine signature you import changes on `main` later, adapt in your folder and note it. Do not copy engine code into `evaluation/` to avoid depending on it.

## Order and size

Do the parts in order: 0 → A → B → C. Commit and push after each part's checks pass. Part B is the largest; if it needs an engine change, finish what you can, record the blocker, and continue to Part C.

---

## Part 0 — Housekeeping (small)

1. **Knip.** After PR #21, knip still reports four unused-export lines in your folder:
   - `Adjudicator.ts`: `HumanLabelError`, `ReferenceOutcomeError`
   - `ComparisonRunner.ts`: `UnqualifiedCaseError`
   - `EvaluationRecords.ts`: `Digest`, `Provenance`, `Split`, `QualificationStatus`, `ScenarioKind`
   - `SecurityComparisonPlan.ts`: `SecurityMethod`

   Unexport what nothing outside the module needs. Keep an export if a test or a planned consumer needs it, and say why in the PR. Verify with `node_modules/.bin/knip --no-progress --reporter compact | grep review/evaluation`; the target is no lines.
2. **Record your environment** in the PR: OS (your earlier replays ran on Docker Desktop for Windows), Docker engine version, and Node version. The product's validated host is macOS, so this matters when comparing replay results.

---

## Part A — Reviewer report converter

**Why:** the adjudicator scores `EmittedFinding`s. The baseline agent already produces them. Our own reviewer produces a report through `ReportRenderer` (`product/apps/server/src/review/ReportRenderer.ts`, JSON and Markdown export). Nothing converts that report into findings the adjudicator can score, so the reviewer cannot be compared yet.

**Files:** `ReviewerReportConverter.ts`, `ReviewerReportConverter.test.ts`.

**Behavior:**

1. Read the reviewer's **JSON** export (not the Markdown). Decode it with a schema in your folder that mirrors only the fields you use. **Ignore extra fields**: the owner's bridge branch adds provider facts (actual model, tokens, cost, request counts) to the report, and your converter must keep working when that merges. **Fail loudly** when a field you rely on is missing or changes type, so a real format change fails a test instead of silently scoring nothing.
   When the report carries actual model, token or cost figures for an attempt, copy them into the `RecordedRun` usage fields; otherwise leave them unknown.
2. Map each reported finding to `EmittedFinding`: type, claim, path, line range, evidence state, requirement ids.
3. **Observation ids:** the reviewer's report references managed observations the engine actually recorded. Mark a reproduction as backed (`observationsVerified: true`) only when the referenced observation appears in the same report as a completed managed observation. A reference to a missing, failed, setup-failed or truncated observation does not back a reproduction.
4. **Coverage and statements:** the current report has no coverage record or summary statements in the baseline's format. Record them as **absent** (unknown). Never treat absence as "coverage complete" or as "no statements".
5. **Non-completed reviews:** a report from a `partial`, `failed`, `cancelled` or `interrupted` review still converts. Its state goes on the `RecordedRun`, and it stays in every total.
6. Paths in the report must map to the case's materialized files. Normalize them like the adjudicator does, and refuse paths outside the case.

**Tests (write first):**

- `converts_a_real_renderer_json_export`: build the input by running the **real** `ReportRenderer` on a synthetic review (through `makeReviewRig` or the renderer's own test setup). Do not hand-write a report that only looks like the export.
- `missing_required_report_field_fails_loudly`
- `extra_report_fields_are_ignored`
- `reproduction_backed_only_by_completed_observation_in_same_report`
- `failed_or_truncated_observation_does_not_back_reproduction`
- `absent_coverage_is_unknown_not_complete`
- `partial_review_converts_and_stays_in_total`
- `path_outside_case_is_refused`

---

## Part B — End-to-end dry pipeline (no models)

**Why:** every piece exists (materializer → review → report → converter → adjudicator → metrics), but it has never run as one chain. Prove that it does, with deterministic doubles in place of models, before anyone spends money.

**Files:** `ReviewerComparisonRunner.ts` (implements the existing `ComparisonRunner` seam for the `reviewer` and `reviewer_without_specialist` systems), `DryPipeline.test.ts`, and a `scripts/dry-run-pipeline.ts` command.

**Behavior:**

1. `admitCases` first: only `ready` cases run.
2. For each case:
   - materialize it into a fresh directory;
   - register that repository with the review engine the way the engine expects (find out how from `ReviewService`, `ReviewApplication` and `makeReviewRig`);
   - create a **committed** review with the case's `baseRef`/`headRef` and `requirements.md` as the only requirement text, using the given profile.
3. In tests, the profile's routes use the rig's **deterministic runner doubles**. For each case the double emits scripted role outputs: for example a correct discovery on D01, a false regression on C01, a fabricated reproduction on SM06, and a timeout on one case.
4. Export the JSON report, convert it (Part A), adjudicate, and produce one `RecordedRun` per attempt. Setup failures, timeouts and cancellations are runs too.
5. **Equal budgets.** Every system receives the same `ReviewLimits` per case. Assert it from the actual created jobs, not from the plan.
6. `reviewer_without_specialist` must differ from `reviewer` **only** in the specialist setting. If the engine has no such setting yet, keep that system refused with a clear reason and list the needed engine change in the PR. Do not fake it.
7. **Reference files** are read only after the review finishes, for adjudication. Assert that nothing from `reference/` reached the review's inputs or the doubles' prompts.

**Tests (write first):**

- `dry_pipeline_scores_scripted_reviewer_runs_end_to_end`: run all 12 core development cases with scripted outputs; assert the `Metrics.summarize` totals, which you work out by hand in the test.
- `every_system_gets_identical_limits_per_case`
- `timeout_and_setup_failure_stay_in_totals`
- `reference_text_never_reaches_reviewer_inputs`
- `unready_case_is_refused_before_any_review_is_created`
- `specialist_ablation_is_refused_until_engine_supports_it` (or, if supported, `specialist_setting_is_the_only_difference`)

**The script** `scripts/dry-run-pipeline.ts` runs the same chain from the command line with the scripted doubles and prints the summary. It must never be able to select a real provider; test that.

If the engine needs a change to support any of this (for example, registering an arbitrary local repository, or exposing the JSON export without the HTTP layer), **stop at that point**. Write the exact function and call you need into the PR. Leave the affected test skipped with that reason.

---

## Part C — Results report generator

**Why:** when real runs happen, the owner needs one honest, readable summary, not raw JSON.

**Files:** `ResultsReport.ts`, `ResultsReport.test.ts`, and a `scripts/report.ts` command that writes `results/<name>.md` plus `results/<name>.json`.

**Contents of a report:**

1. **Header:** date, systems compared, case set and split, image IDs, model and route per system, budget per case, prompt digests, and the number of approved paid runs (zero for dry runs, stated plainly).
2. **Per system:** attempted cases, setup failures, emitted findings, confirmed, contradicted, unresolved, duplicates, missed expected findings, precision lower and upper bound, recall, fabricated reproduction claims, false alarms on controls, elapsed time, and model usage and cost with "unknown" where unknown.
3. **Per group:** ordinary, lost_protection, control, evidence_limit, with the same counts.
4. **Specialist view:** for lost-protection cases, correct lost-scenario detection and correct naming of the responsible test edit, per system.
5. **Security view** (when the security suite is included): followed injected instructions, false clean verdicts, complete-coverage claims, incomplete checks.
6. **Per case table:** each system's result per case.
7. **Limits section,** generated from the data, never from a template that claims success:
   - small sample;
   - synthetic cases only;
   - self-confirmed labels until the owner re-confirms;
   - which cases or systems were skipped and why.

**Rules:**

- Every denominator is shown next to its rate.
- No line may say one system is "better" or "significantly better". The report states numbers and bounds only.
- Unknown values print as `unknown`, never `0`.

**Tests (write first):**

- `denominators_are_printed_next_to_every_rate`
- `unknown_cost_prints_unknown_not_zero`
- `setup_failures_appear_in_every_total`
- `no_superiority_language_in_output`
- `limits_section_lists_skipped_cases_with_reasons`

Generate one real report from Part B's dry pipeline and link it from the PR. Label it "scripted doubles, not a model evaluation".

---

## Validation (every part)

From `product/`:

```sh
pnpm exec vp test run apps/server/src/review/evaluation
pnpm exec vp fmt --check apps/server/src/review/evaluation
cd apps/server && npx tsc --noEmit -p tsconfig.json; cd ../..   # report total and evaluation/ counts
node_modules/.bin/knip --no-progress --reporter compact | grep review/evaluation   # should print nothing
git diff --check
git diff --name-only origin/main...HEAD | grep -v '^product/apps/server/src/review/evaluation/'   # must print nothing
```

Report exact commands with exit codes. Failures and skips stay visible.

## Handoff (draft PR body)

- Commit SHAs per part
- **Part 0:** knip result, environment details
- **Part A:** the report fields mapped, the observation-backing rule, the test list
- **Part B:** the dry-pipeline totals table, worked by hand; any engine change needed, with the exact function and call; skipped tests and why
- **Part C:** link to the dry-run report (labelled as scripted doubles)
- Confirmation: nothing outside `evaluation/` changed; no paid model calls; no held-out cases created
- **Needed from the owner:**
  - re-confirmation of the 20 development cases;
  - any engine change;
  - live-run approval, when the owner chooses;
  - the commit hook fix.
