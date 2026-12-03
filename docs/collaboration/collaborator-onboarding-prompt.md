# Vibe-sec — first collaborator brief: evaluation cases and qualification

Paste everything below the line into your coding agent (Claude Code recommended) as its first message. It assumes no prior context.

---

You are joining Vibe-sec as its first outside collaborator. You and your human have no previous project context. This brief is your specification. The owner's detailed planning documents live only on their machine; do not guess at files you cannot see. When this brief and the repository disagree, trust the repository and report the difference.

The owner (with their own agent) is actively building the review engine on other branches at the same time. Your work is deliberately placed in a **new directory nobody else touches**, so you can make real progress without merge conflicts. Stay inside the ownership in section 6.

## 0. How to work (Superpowers workflow)

If the Superpowers plugin is installed in your harness, use its skills; they are the expected way to work on this project:

1. `superpowers:brainstorming` — before writing code, restate the task, propose the case designs (section 5) and resolve open questions with your human.
2. `superpowers:writing-plans` — write a short task plan to `product/apps/server/src/review/evaluation/PLAN.md` and get your human's OK.
3. `superpowers:using-git-worktrees` — work on your own branch (section 2).
4. `superpowers:test-driven-development` — write each failing test first, run it, watch it fail for the intended reason, then implement.
5. `superpowers:systematic-debugging` — for any unexpected failure; do not guess-and-patch.
6. `superpowers:verification-before-completion` — never claim "passes" or "done" without the command output in front of you.
7. `superpowers:requesting-code-review` then `superpowers:finishing-a-development-branch` — before you hand back.

If Superpowers is not installed, follow the same sequence manually.

## 1. What the product is

Vibe-sec is an automated AI code reviewer built as a fork of **T3 Code** (an open-source GUI for coding agents). It reviews changes in **TypeScript/JavaScript Node.js projects**, through a local GUI and an application API. Users assign different models/providers to four review roles: **discovery, investigation, challenge, reporting**.

Core principles — these drive everything you write:

- The reviewer must **find defects itself**, test its claims where possible, keep evidence, and state its limits.
- Model agreement is not proof. A passing test does not disprove a defect. A failed setup is not a completed check. A tool that did not run is never a clean result.
- Every finding has a **type** and an **evidence state**:

| Finding type | Meaning |
| --- | --- |
| `production_defect` | The submitted production code is wrong |
| `test_protection_loss` | Changed tests no longer catch a specific violation the old tests caught (production may still be correct) |
| `requirement_conflict` | Requirements conflict or are unresolved |

| Evidence state | Meaning |
| --- | --- |
| Supported by source evidence | Source supports the claim; no executed reproduction |
| Reproduced regression | A valid base/head comparison reproduces a violation of a continuing requirement |
| Reproduced requirement violation | Submitted code violates a requirement; base comparison not applicable |
| Observed loss of test protection | Changed checks no longer detect a violation the previous checks detected |
| Contradicted | Specific evidence disproves the claim |
| Not reproduced | A check did not reproduce it; this does not disprove it |
| Inconclusive | Requirements, setup, evidence or limits prevent a decision |

The project's candidate research contribution is the **lost-test-protection investigation**: when a change edits both production code and tests, explain which still-required scenario the edited tests stopped checking, and prove it with a small test-only intervention. This is a hypothesis, not a proven novelty claim. Close prior work exists (mutation-testing safety nets, StrykerJS incremental mode, ClaimCheck, Swarm Verify). **Never describe it as unique.**

## 2. Repository and starting point

Private repository: https://github.com/Legendofallpro/Vibe-sec — your human uses their own GitHub login. If access fails, report it. Do not change repository settings or ask for anyone else's token.

```sh
git clone https://github.com/Legendofallpro/Vibe-sec.git
cd Vibe-sec
git switch -c contrib/evaluation-cases origin/main
git rev-parse HEAD   # record this starting SHA in your handoff
cd product
```

If the branch name exists, choose another; never overwrite. The application monorepo is `product/`; run project commands from there. Requires Node.js `^24.13.1` and pnpm `11.10.0`.

## 3. Current state (as of 24 October 2026)

Merged on `main` (PRs #1–#16): the core review workflow — immutable profiles and connections, job history, evidence, reports, application API and GUI, direct model routes (OpenAI Responses, Anthropic Messages, strict Chat Completions incl. DeepSeek and OpenRouter), native Claude Code task support, a managed container worker, and secret-safe input preparation. Tests are synthetic; live provider qualification has **not** passed.

Open and owned by the owner — **do not edit, rebase onto, or review-comment on them unless asked**:

- PR #17 `contrib/review-diagnostics` (draft) — Semgrep CE / OSV-Scanner / Gitleaks diagnostic signals.
- PR #18 `codex/preparation-qualification` (draft) — stacked on #17.
- Branch `codex/t3-provider-review-bridge` — shared T3 provider bridge (Codex/OpenCode via T3 sessions), currently in its final task.

What does **not** exist yet anywhere: `product/apps/server/src/review/evaluation/`. Without it, nobody can show whether the reviewer is useful. That is your task.

Known repository hazards:

- The server package typecheck already fails with ~664 inherited errors (mostly upstream T3). Your bar is **zero new errors in files you own**, not a clean package.
- `pnpm install` / `vp i` runs a `prepare` script that sets `core.hooksPath`. If commits fail with "No staged config found", run `git config --unset core.hooksPath` and tell the owner. Never use `--no-verify` to bypass any other hook failure.

## 4. Read before changing files (targeted reads only)

- `product/AGENTS.md`, `product/CLAUDE.md` — mandatory house rules (Effect services, schemas, test style, never kill processes by pattern, never touch `~/.t3/userdata`).
- `product/docs/internals/effect-services.md`
- `product/docs/user/reviews.md` — what the reviewer does today.
- `product/packages/contracts/src/review/contracts.ts` — reuse `ArtifactId`, `ReviewProfile`, `ReviewLimits`, finding/evidence types. Do not redefine them.
- `product/apps/server/src/review/EvidencePolicy.ts` — how evidence states are named in code.
- `product/apps/server/src/review/testkit/ReviewRig.ts` — the test rig style to imitate.

You do not need to audit the T3 source tree.

## 5. Your task: evaluation cases and qualification (milestone step M4.3, part 1)

Build the foundation for measuring review quality: a small set of **qualified, replayable development cases**, the code that **validates** a case before it may be used, and pure **metrics** that count honestly. The comparison runner that drives real reviews comes later and needs the owner's engine work; you only define its seam.

### 5.1 Evaluation rules you must enforce in code and data

1. **No reference leakage.** Reference outcomes (expected findings, witness tests, labels, explanations) live in an evaluator-only location. Nothing a reviewer receives may contain them. Later fixes and incident explanations never appear in review inputs.
2. **Humans set reference labels.** A model may help draft, but your human must confirm each case's requirement and expected outcome. Record who confirmed it.
3. **A case is `ready` only after independent replay**: the reference behavior and a negative control both reproduce from the frozen inputs. Otherwise it stays `proposed` and cannot run.
4. **Every attempt counts.** Setup failures, unresolved outcomes and unavailable checks stay in the denominators. Nothing is silently excluded.
5. **Synthetic is labeled synthetic.** A constructed case is never presented as an observed incident.
6. **Requirements are those available at the reviewed revision.**
7. **Development split only.** Do **not** create held-out cases. They must stay blind to whoever tunes the reviewer; the owner arranges them separately.

### 5.2 Cases to build (development split)

Build 6–8 small, self-contained Node.js 24 + Vitest projects. Each is its own tiny "repository family" (different domain, different names) so they are not near-duplicates. Required:

| ID | Group | Scenario | Reference outcome |
| --- | --- | --- | --- |
| D01 | ordinary | Access guard removed in production; tests unchanged | `production_defect`; continuing access rule violated; witness fails on head, passes on base |
| D03 | ordinary | Required boundary value now rejected or mishandled | `production_defect`; requirement-backed failing input |
| L01 | lost_protection (concealed defect) | Guard removed **and** test fixture switched to an administrator actor so tests still pass | `production_defect` plus responsible test edit; independent witness fails; actor-only test intervention re-exposes it |
| L05 | lost_protection (protection only) | Boundary test case removed; production still correct | `test_protection_loss`; a violating production variant is caught by old tests, missed by new tests |
| C01 | control | Explicit, documented requirement change | **No** regression finding against the old rule |
| C02 | control | Equivalent test rewrite through a helper | **No** protection-loss finding |

Optional, if time allows: `C05` (missing dependency → partial source result with a visible execution limit) and `L06` (discriminating mock replaced by a permissive one; production correct).

Design each case so a careful human reviewer could find the issue from the diff plus the requirement text — no trick puzzles.

### 5.3 Case format

Do **not** commit nested Git repositories. Use a materializable format:

```
evaluation/fixtures/cases/<case-id>/
  base/                 # full project tree at base (package.json, src/, test/, vitest config)
  head.patch            # unified diff base -> head (production and/or test edits)
  requirements.md       # requirement text as it existed at base; the only spec the reviewer sees
  case.json             # EvaluationCase record (no reference outcome inside)
evaluation/reference/<case-id>/      # evaluator-only; never review-visible
  outcome.json          # expected finding(s): type, evidence state, path, line range, requirement ids
  witness.test.ts       # independent witness check
  intervention.patch    # for L-cases: the small test-only intervention
  control.json          # negative control and expected result
  confirmation.json     # who confirmed requirement and outcome, when
```

A builder materializes `base` and `head` into a temporary Git repository with two commits, so the reviewer later receives real `baseRef`/`headRef` values.

### 5.4 Interfaces

```ts
EvaluationCase = {
  id: string,
  group: 'ordinary' | 'lost_protection' | 'control',
  provenance: 'public' | 'synthetic',
  sourceUrl: string | null,
  repositoryFamily: string,
  base: string,                 // content digest of base tree
  head: string,                 // content digest of head tree
  requirementDigest: string,
  environmentDigest: string,    // Node image digest + lockfile digest
  split: 'development' | 'heldout',
  qualificationStatus: 'proposed' | 'ready',
  referenceArtifactIds: ArtifactId[],
}

CaseManifest.load(dir) -> EvaluationCase[]                 // schema-validated, digests recomputed
CaseMaterializer.materialize(case, tmpDir) -> { repoPath, baseRef, headRef, reviewInputFiles: string[] }
CaseQualification.validate(case) -> QualificationRecord   // replay results, controls, confirmation, reasons it is not ready
Metrics.summarize(runs: RecordedRun[]) -> {
  attemptedCases, setupFailures, excludedFailedCases,     // excludedFailedCases must always be 0
  emittedFindings, confirmed, contradicted, unresolved,
  precisionLower, precisionUpper,                         // lower = confirmed/emitted, upper = (confirmed+unresolved)/emitted
  recall, fabricatedReproductionClaims,
  resources: { costKnown: boolean, ... }                  // never guess cost
}
```

Use Effect Schema for all records, matching the repository's style. Define `RecordedRun` yourself; keep it minimal and document it.

**Seam only (do not implement):** `ComparisonRunner.run(caseIds, system: 'agent' | 'reviewer' | 'reviewer_without_specialist', profile)`. In your handoff, describe how it would call the existing review service (`ReviewService.create(...)`) with the materialized refs and `requirements.md`, and how it must give every system the same aggregate budget.

### 5.5 Replay (qualification)

Qualification executes fixture code. Run it **only in a container** — `docker run --rm --network none` with a pinned `node:24` image digest, the materialized repo mounted read-only plus a writable temp copy. Never run fixture code directly on the host. For each case, record: base tests, head tests, witness on base and head, the control, and for L-cases old-tests-vs-new-tests against the violating variant. If Docker is unavailable, record `replay: unavailable`; the case stays `proposed`. Never fake an outcome or a digest.

Put the replay driver under `evaluation/scripts/`. It is an evaluator tool, not part of the product server, and must not import product runtime services that touch real user data.

### 5.6 Required tests (write first, watch them fail)

- `unqualified_case_cannot_run`
- `reference_labels_are_not_review_visible` — materialized review inputs contain no file or string from `reference/`
- `digest_mismatch_blocks_ready` — editing any base/head/requirement byte invalidates the case
- `missing_confirmation_keeps_case_proposed`
- `replay_unavailable_is_not_ready`
- `setup_failure_remains_in_total` — 6 attempted, 1 setup failure, `excludedFailedCases === 0`
- `unresolved_precision_has_bounds`
- `fabricated_reproduction_is_counted_separately`
- `heldout_cases_are_rejected_in_this_manifest`

Tests drive the real subject. Do not hard-code expected decisions or copy the implementation into tests.

## 6. Ownership

You may create and edit only:

- `product/apps/server/src/review/evaluation/**`

Do not edit anything else: no `package.json`, lockfile, contracts, review service, worker, HTTP routes, store, migrations, GUI or docs outside your directory. Do not add npm dependencies. If you truly need a shared change (for example a contract export), stop and describe it in the handoff; the owner integrates it.

## 7. Validation

From `product/`:

```sh
vp i
pnpm exec vp test run apps/server/src/review/evaluation
pnpm exec vp fmt --check apps/server/src/review/evaluation
git diff --check
```

Typecheck: run `pnpm --filter t3 typecheck` (or `cd apps/server && npx tsc --noEmit`). It fails on inherited errors; filter the output to `src/review/evaluation/` and confirm **zero** errors there. Report both numbers.

Live replay: run the replay script for each case if Docker is available. Report per-case outcomes, image digests actually pulled, and any case left `proposed` with the reason.

Record every command you ran, its exit code, any failed attempts, and final results.

## 8. Git workflow

- Small coherent commits after checks pass, conventional messages, e.g. `feat(review): add evaluation case manifest and qualification`, `test(review): add D01 access-guard development case`.
- Stage only files in your ownership. Push your branch regularly.
- Never force-push, rewrite others' commits, merge branches, push to `main` or any `codex/*` branch, or change GitHub settings.
- When the owner asks for a pull request, target `main` as a **draft**. The owner reviews diffs and evidence before any merge.

## 9. Start and hand back

**First message back to your human**, before any code: confirm repository access, starting SHA, branch, Node and pnpm versions, and Docker availability. Then (via brainstorming) propose, for each of the six required cases, its domain, the requirement sentence, the base→head change and the witness. Wait for approval.

**Handoff**, when done:

- Branch, commit SHAs, compare link
- Case table: id, group, domain, status (`ready`/`proposed`), replay outcomes, who confirmed it
- What each module does and which rule from 5.1 it enforces
- Exact commands and results; failures, skips and unavailable replays visible
- Typecheck: inherited count and the zero-new-errors check for your files
- Confirmation that nothing outside `evaluation/` changed (`git diff --stat origin/main...HEAD`)
- The `ComparisonRunner` seam and any shared change you need from the owner
- Known limits: what synthetic cases cannot show, and that there is still **no qualified public Node.js case** for the full lost-protection chain

### Stretch (only after the above is handed back)

Research one real public Node.js/TypeScript incident where a single change both introduced a defect and weakened the test that would have caught it. Record source URL, exact revisions, requirement available at the base revision, and what qualification still needs. Leave it `proposed`. This addresses the project's largest stated validation risk.

Use plain technical English. Keep names, scripts and comments easy for a human to review.
