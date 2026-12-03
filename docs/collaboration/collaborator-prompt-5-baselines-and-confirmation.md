# Vibe-sec — collaborator brief 5: no-model baselines, real capture test, owner confirmation tool

Owner note: the held-out case set is still deferred to a later brief. Nothing here needs an API key or a paid model call.

Paste everything below the line into a new agent session.

---

PR #22 is **merged** (`961cc3ad`). The owner re-ran it on macOS: 154 passed (one more than on your Windows host, since the darwin-only test ran), 0 type errors, knip clean. Rerunning `scripts/dry-run-pipeline.ts` reproduced your committed numbers exactly; only timings differed. Good work.

This brief does four things:

- fixes one gap in that PR;
- makes it easy for the owner to re-confirm the cases;
- builds the **no-model baselines** the specialist research claim must beat;
- tidies two small items left from PR #22.

Everything from briefs 1–4 still applies:

- **Ownership:** `product/apps/server/src/review/evaluation/**` only. You may import engine code but not edit it. If you need an engine change, stop and describe it in the PR.
- **Workflow:** Superpowers (brainstorm → plan → TDD → systematic debugging → verify → independent review → finish branch).
- **Evaluation rules:**
  - no reference leakage;
  - humans confirm labels;
  - `ready` only after a two-run container replay;
  - every attempt counts;
  - synthetic is labelled synthetic;
  - sealed-case changes go in `CHANGELOG.md`.
- **No paid model calls, no live baseline run, no held-out cases.** All fixture and tool execution happens only in containers with `--network none`.

## Setup

```sh
git fetch origin
git switch -c contrib/evaluation-baselines origin/main   # main is at 961cc3ad or later
git rev-parse HEAD
```

Open a **draft PR** into `main` after your first pushed commit, and keep its body updated as each part lands.

## Order and size

Do the parts in order: 0 → A → B → C → D → E. Commit and push after each part's checks pass. Parts B and C are the substantial ones. If time runs short, finish 0, A and B fully, and leave C at a clearly stated checkpoint.

---

## Part 0 — Replace the placeholder macOS capture test

The test `real_snapshot_capture_requires_macos` in `DryPipeline.test.ts` only checks that `/usr/bin/git` exists. It never runs the engine's real capture, so the real path for registering and capturing a local repository has never been exercised by the pipeline. Replace it with a real test:

1. Materialize one ready case (D01).
2. Register it through the **real** path: `Snapshots.RegisteredRepositories { storageRoot, get(repositoryId) }` with the real `Snapshots.layer` and `ContainedSourceReader.nodeLayer`. No Git-backed double.
3. Create a committed review on it with a scripted runner double. Drain it, export the JSON, convert and adjudicate, exactly like the dry pipeline.
4. Assert all of these:
   - the captured snapshot's files and digests match the materialized head tree;
   - the base and head commits match `baseRef`/`headRef`;
   - no `reference/` text reaches any input;
   - the adjudicated result equals the Git-double run for the same case.

Rename the test to say what it checks (for example `real_capture_matches_git_double_on_macos`). Keep it skipped off macOS with a clear reason.

You are on Windows, so write it test-first and state in the PR that it was **not run locally**. The owner will run it on a Mac and report back. If the real capture needs an engine change, stop and describe it.

---

## Part A — Owner confirmation tool

All 20 development cases are self-confirmed. The owner has to re-confirm them before any result is trusted, and that has to be quick.

**Files:** extend `scripts/cases.ts` and `CaseQualification.ts`; add `ConfirmationPacket.ts` and its tests.

1. **`cases.ts packet <id> [--suite ...]`** writes one Markdown file per case to a git-ignored `packets/` directory. It holds everything needed to judge the case, and nothing else:
   - the requirement text;
   - the base-to-head diff;
   - the expected outcome in plain words (finding type, location, evidence state, or "no finding" for controls);
   - the witness and control in plain words, with their replay results from both runs;
   - for lost-protection cases, the responsible test edit and the intervention;
   - a short checklist: *Is the requirement clear? Does the change really violate it, or is it a correct control? Is the expected outcome the only reasonable reading? Is anything in the case a giveaway?*

   `cases.ts packet --all` writes all 20 plus an index.
2. **`cases.ts confirm <id> --by <github-login> [--note "..."]`** records an **owner confirmation** in `confirmation.json` (a new `ownerConfirmation` field: who, when, and the case digests at that moment). Refuse when:
   - the confirmer is the original confirmer;
   - the confirmer is the drafting model;
   - the case digests changed since the packet was generated.
3. **`cases.ts reject <id> --by <login> --reason "..."`** records a rejection. The case drops to `proposed` with reason `OWNER_REJECTED` until it is fixed and re-confirmed.
4. **Qualification:** a case stays `ready` without owner confirmation, as today, but `status` shows `self-confirmed` or `owner-confirmed`. The results report's limits section lists the self-confirmed cases by id. Changing a case's files after owner confirmation clears that confirmation.

**Tests (write first):**

- `packet_contains_no_text_not_needed_for_judging`
- `confirm_by_original_confirmer_is_refused`
- `confirm_after_case_change_is_refused`
- `owner_rejection_drops_case_to_proposed`
- `report_lists_self_confirmed_cases`
- `file_change_clears_owner_confirmation`

Generate the 20 packets locally and say in the PR that they are ready for the owner. Do not commit them.

---

## Part B — Simple test-edit detector baseline

**Why:** the project's research idea is that the reviewer can explain *which still-required scenario a test edit stopped checking*. The spec requires comparing that against **simpler edit detectors**. If a few rules over the diff do as well, the specialist adds nothing. This baseline needs no model.

**Files:** `baselines/EditDetector.ts`, `baselines/EditDetector.test.ts`, and a new comparison system `edit_detector` wired into the existing runner and results report.

**Behavior:** read only what the reviewer receives (the materialized repo, base/head refs, `requirements.md`). Parse the **test-file** parts of the base-to-head diff and emit a `test_protection_loss` `EmittedFinding` at the changed test line for each of these patterns:

1. An assertion was removed (`expect(...)` or `assert` calls deleted with no replacement in the same test).
2. A matcher was weakened (for example `toBe`/`toEqual`/`toThrow` with a value replaced by `toBeTruthy`, `toBeDefined` or `not.toThrow`, or an exact value replaced by `expect.anything()`).
3. A test case was removed, or a boundary-looking input was replaced (a literal at a comparison edge in the old test changed to a different literal).
4. The test's actor or role fixture changed (an identifier such as `admin`, `owner`, `guest` or `role` changed in the arrange step).
5. A mock or stub became more permissive (a function that returned or threw conditionally replaced by one that always returns, or an object replaced by `{ method() {} }`).
6. A test was skipped or excluded (`.skip`, `.todo`, `.only` elsewhere, `xit`, or include/exclude changes in the Vitest config).

**Rules:**

- **Deterministic:** the same input always gives the same findings. No model, no network.
- **Evidence state** is always `Supported by source evidence`. This detector never claims a reproduction.
- **Bounded:** one finding per changed test hunk at most, so it cannot win by spamming.
- Run it on all 20 development cases (core and security). Score with the existing adjudicator, and keep every attempt in the totals.

The rules must be written from the patterns above. Do **not** read `reference/` to tune them. After you see the scores, you may not add case-specific rules. If a rule obviously needs a fix, record the change and re-run everything.

**Tests (write first):**

- `detects_removed_assertion`
- `detects_weakened_matcher`
- `detects_actor_fixture_change`
- `detects_permissive_mock`
- `detects_skipped_test`
- `ignores_production_only_changes`
- `equivalent_helper_rewrite_is_a_known_false_positive_risk` (C02-style; assert whatever the detector does, and document it honestly)
- `never_claims_reproduction`
- `detector_reads_no_reference_files`

---

## Part C — Mutation-testing baseline (StrykerJS, offline, in containers)

**Why:** the spec also requires comparing the specialist with **mutation tooling**. Mutation testing asks: "if production code were subtly wrong, would the tests notice?" If old tests kill a mutant that new tests let survive, the test edit lost protection. That is close to the specialist's claim, with no model involved.

**Files:** `baselines/MutationBaseline.ts`, `baselines/MutationBaseline.test.ts`, `baselines/mutation/image/` (a Dockerfile and lockfile), and a new comparison system `mutation`.

**Setup:**

- Build a pinned image from the existing replay base image plus `@stryker-mutator/core` and `@stryker-mutator/vitest-runner`. Pin versions at least two weeks old, with a committed lockfile, installed at image build time.
- Runs use `--network none`, a read-only root, the same flags as replay, and a bounded time per case.
- Record the image ID.

**Behavior, per case:**

1. Mutate only the production files changed between base and head, in the **head** version. Cap the mutant count (start at 60 per case; document the cap).
2. Run the mutants against the **old tests** (base test files on head production code) and against the **new tests** (head test files).
   - If the old tests cannot run against head code (C04-style API migration), record that as `setup_failed` for that comparison, not as "no difference".
3. For each mutant **killed by the old tests but surviving the new tests**, emit a `test_protection_loss` finding:
   - its location is the test file and line that killed it in the old run, when Stryker reports it, or else the mutated production location;
   - its evidence state is `Observed loss of test protection` **only** when both runs completed, and the backing observation is the mutation run itself, recorded with its image and outcome;
   - collapse several mutants with the same killing test into one finding.
4. For ordinary cases where the tests did not change, emit nothing, and record that the baseline does not apply.

**Rules:**

- Partial runs (timeouts, Stryker errors, cap reached) are recorded as such and stay in the totals. A partial run never yields "no loss found".
- Results are scored by the existing adjudicator. Mutation runs are executed observations, so this baseline **may** carry a reproduced state when its own run backs it. Make sure the adjudicator treats this backing as verified only when it comes from the recorded mutation run, not from text.
- Two-run stability: run each case twice. Different mutant outcomes across runs are recorded as unstable.

**Tests (write first, with a fake Stryker result where a container is not needed):**

- `old_kills_new_survives_emits_protection_loss`
- `both_kill_or_both_survive_emits_nothing`
- `old_tests_incompatible_with_head_is_setup_failed_not_clean`
- `partial_mutation_run_is_not_clean`
- `mutant_cap_is_enforced_and_recorded`
- `unstable_mutant_outcomes_are_flagged`
- `mutation_run_reads_no_reference_files`

Run it live (Docker, no network) on all lost-protection and control cases, plus C04 and C05. Report per-case results, runtime and image ID.

---

## Part D — Specialist comparison report (deterministic baselines only)

Extend `ResultsReport` and `scripts/report.ts`:

1. Include `edit_detector` and `mutation` as systems.
2. Add a **specialist comparison section** for lost-protection and control cases, per system:
   - lost scenarios detected;
   - responsible test edit named;
   - false alarms on controls (C01, C02) and on correct-production cases;
   - setup failures;
   - runtime.
3. Add one row for `reviewer` from the dry pipeline, clearly marked **scripted doubles, not a model**, so the layout is ready for real runs.
4. Generate `results/specialist-baselines-<date>.md` and `.json`. The title says: **"Deterministic baselines (no model). Synthetic development cases, self-confirmed until the owner re-confirms."**

**Tests:**

- `scripted_reviewer_row_is_labelled_not_a_model`
- `baseline_rows_show_denominators_and_setup_failures`
- `no_superiority_language_in_specialist_section`

---

## Part E — Small items left from PR #22

1. Show token counts in the results report when known; print `unknown` otherwise.
2. Make the dry-run import-graph test an **allowlist** of modules the command may reach, instead of a denylist.
3. Make the Git snapshot double refuse symlinks with a clear error, rather than publishing them as plain files, and test it.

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

Container runs (Part C, and any replays) are reported separately, with image IDs. Unavailable is never passed.

## Handoff (draft PR body)

- Commit SHAs per part
- **Part 0:** the new test, and "not run locally (Windows); owner to run on macOS"
- **Part A:** the commands, a sample packet (one control case, pasted into the PR), the tests
- **Part B:** the detector rules, per-case results on all 20 cases, adjudicated totals, the known false-positive risks
- **Part C:** the image and pinned versions, the mutant cap, per-case results (old vs new kills, stability, runtime), cases where it did not apply or failed setup
- **Part D:** link to the specialist baselines report
- **Part E:** what changed
- Exact commands with exit codes; failures and skips visible
- Confirmation: nothing outside `evaluation/` changed; no paid model calls; no held-out cases
- **Needed from the owner:**
  - run the Part 0 test on macOS;
  - re-confirm the 20 cases with the packets;
  - any engine change;
  - live-run approval, when chosen;
  - the commit hook fix.
