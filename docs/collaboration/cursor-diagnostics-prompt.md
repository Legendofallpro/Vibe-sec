# Vibe-sec — Cursor agent task: Semgrep and OSV-Scanner diagnostic signals

You are a Cursor agent helping the repository owner build Vibe-sec. You have no previous project context; this brief is your specification. Another agent (Codex/Claude) is working on the review engine at the same time in a different checkout on this same machine. Work only in the dedicated worktree described in section 2, on your own branch, and keep your changes inside the ownership in section 5.

## 1. Product goal

Vibe-sec is an automated AI code reviewer for TypeScript and JavaScript projects that use Node.js. It has a GUI and an application API. Users can choose different models and providers for different review roles: discovery, investigation, challenge and reporting.

The reviewer must find defects, test its claims where possible, retain evidence and state its limits. Model agreement alone is not proof. A passing test does not by itself disprove a defect. A failed setup is not a completed check. **A scanner that did not run, or ran partially, is never a clean result.** That last rule is the heart of your task.

The app builds on a pinned import of T3 Code. Keep its ordinary coding features and upstream records intact.

## 2. Workspace and starting point

Private repository: https://github.com/Legendofallpro/Vibe-sec (the owner's own account; you are working on the owner's behalf).

**Your workspace is a dedicated git worktree, already created for you:**

`~/Coding practice/Projects/AI_Code_Reviewer/.worktrees/vibe-sec-diagnostics` on branch `contrib/review-diagnostics`, started from `origin/main`.

It shares one git repository with other worktrees. `vibe-sec-origin` (on `main`) and `vibe-sec-m1` (the other agent's branch, with uncommitted work) are siblings in `.worktrees/`. Rules:

- Work only inside `vibe-sec-diagnostics`. Never edit, switch branches in, reset or run installs inside the other worktrees or the parent `AI_Code_Reviewer` folder.
- Never use `git stash` (one stash list is shared by all worktrees) and never check out another worktree's branch.
- Git config is shared. See the install warning in section 6; it affects the other agent's commits.

Confirm the start:

```sh
cd ~/"Coding practice/Projects/AI_Code_Reviewer/.worktrees/vibe-sec-diagnostics"
git status --short --branch
git rev-parse HEAD
cd product
```

The application monorepo is under `product/`; run all project commands from there. Record your starting SHA in your handoff. `main` will move while you work; merge `main` into your branch only when the owner asks.

## 3. Current state and limits

On `main`:

- The core review workflow exists: immutable profiles and connections, job history, evidence, reports, application API and GUI, with synthetic test coverage.
- Direct Responses, Anthropic Messages, strict Chat Completions, DeepSeek and OpenRouter routes are implemented, plus native Claude Code review support (disabled until a real runtime qualification).
- **A secret-preparation layer already exists** in `apps/server/src/review/input/` (`SecretPreparation.ts`, `ScannerProcess.ts`, `CredentialGuard.ts`). It runs Gitleaks over every piece of text before it can reach a model, records what it found, and refuses to send known secret values (`assertNoKnownValue`). You must reuse it, not rebuild it.
- A managed worker runs checks inside containers: `apps/server/src/review/worker/` (`ManagedWorker.ts`, `ContainerController.ts`, `images/`).
- Live provider checks and native runtime qualification are not passed. Do not turn a mock or configured state into a support claim.
- Another agent is actively changing the review engine on branch `codex/m1-core-review` and merges into `main` often. Treat every existing file under `apps/server/src/review/` as theirs, in particular `AutomatedReviewService.ts`, `ReviewApplication.ts`, `ReviewStore.ts`, `ReviewConfigurationStore.ts`, `ReviewRunnerResolver.ts`, `ReviewSettingsService.ts`, `ReviewCapability*.ts`, `EvidencePolicy.ts`, `ReportRenderer.ts`, `http.ts`, everything under `input/`, `runners/` and `worker/` (except the new paths you own), `apps/server/src/server.ts`, the web files `ReviewSettings.tsx`, `ReviewPage.tsx` and `ReviewClient.ts`, `docs/user/reviews.md`, and the shared contract files `contracts.ts`, `configuration.ts` and `environmentHttp.ts`. **Do not edit any of them.** Your branch starts from `main`; you do not need that agent's unmerged work.

This brief is your specification. For background you may **read** (never edit) the owner's local plan for this step: the `### M3.1` section of `~/Coding practice/Projects/AI_Code_Reviewer/docs/superpowers/plans/2026-10-09-m3-automatic-specialist-plan.md`. Where it and this brief differ, this brief wins.

## 4. Read before changing files

- `product/AGENTS.md` and `product/CLAUDE.md` (mandatory rules: Effect services, schemas, test style, commit rules)
- `product/docs/internals/effect-services.md`
- `product/docs/user/reviews.md`
- `product/packages/contracts/src/review/contracts.ts` — reuse its identifier and evidence types (`SnapshotId`, observation and artifact IDs, limits) instead of redefining them
- `product/apps/server/src/review/worker/ManagedWorker.ts`, `ContainerController.ts` and `images/` — how containers, capacity and limits work today
- `product/apps/server/src/review/EvidencePolicy.ts` and `ManagedEvidence.ts` — how evidence states are named
- `product/apps/server/src/review/input/SecretPreparation.ts`, `ScannerProcess.ts`, `CredentialGuard.ts` and `testkit/PreparationRig.ts` — the existing Gitleaks-based secret preparation you must reuse for masking
- `product/apps/server/src/review/testkit/ReviewRig.ts` — the existing test rig style

Use targeted reads. You do not need to audit the whole T3 source tree.

## 5. Your task: managed diagnostic signals (milestone step M3.1)

Give the reviewer real scanner output as evidence, from two tools run in pinned containers:

- **Semgrep CE** — risky code patterns, using rules we write ourselves
- **OSV-Scanner** — known-vulnerable dependencies, using a locally cached advisory database

Secret detection is **not** part of this task: the existing secret-preparation layer already runs Gitleaks. Do not add a Gitleaks adapter or a second secret masker.

### Ownership

You may create and edit only:

- `product/apps/server/src/review/diagnostics/**`
- `product/apps/server/src/review/worker/images/diagnostics/**` (Dockerfiles, our Semgrep rules, helper scripts)
- `product/apps/server/src/review/worker/images/diagnostics.lock.json`
- `product/packages/contracts/src/review/diagnostics.ts` and `diagnostics.test.ts`

Do not edit `ManagedWorker.ts`, the review service, the HTTP routes, the store, migrations, the GUI, `package.json` files or the lockfile. Do not add npm dependencies. Where your service must be wired into the worker or review flow, **describe the seam in your handoff** (the exact function and the call you would add); the owner integrates it.

### Planned files

- `diagnostics/DiagnosticService.ts` — runs one request through the correct adapter, enforces limits and cancellation
- `diagnostics/SemgrepAdapter.ts`, `OsvAdapter.ts` — build the container command, parse tool output and exit codes
- `diagnostics/AdvisoryStore.ts` — refreshes the OSV database separately from scans
- `diagnostics/DiagnosticService.test.ts`, `AdvisoryStore.test.ts` — deterministic tests with fake container output
- `diagnostics/DiagnosticService.live.test.ts` — real containers, skipped unless explicitly selected
- `contracts/src/review/diagnostics.ts` — Effect schemas for the types below

### Interfaces

```ts
DiagnosticRequest = {
  snapshotId: SnapshotId,
  tool: 'semgrep-ce' | 'osv-scanner',
  configurationDigest: string,
  advisoryDigest: string | null,
}

DiagnosticObservation = {
  id: ObservationId,
  request: DiagnosticRequest,
  toolVersion: string,
  imageDigest: string,
  outcome: 'completed' | 'partial' | 'failed' | 'timeout' | 'cancelled',
  alerts: DiagnosticAlert[],
  skippedPaths: string[],
  errors: string[],
  artifactIds: ArtifactId[],
}

DiagnosticAlert = {
  tool: 'semgrep-ce' | 'osv-scanner',
  ruleId: string,              // Semgrep rule ID or advisory ID
  path: string,                // snapshot-relative, verified to exist
  startLine: number | null,
  endLine: number | null,
  severity: 'low' | 'medium' | 'high' | 'critical' | 'unknown',
  message: string,             // sanitized
  fingerprint: string,         // stable across scans of unchanged code
  rawArtifactId: ArtifactId,   // sanitized raw tool output kept as evidence
}

DiagnosticService.run(request, remaining: ReviewLimits, signal: AbortSignal)
  -> DiagnosticObservation

AdvisoryStore.refresh(sourceId: string)
  -> { digest: string | null, refreshedAt: string | null, error: string | null }
```

Use the existing `ReviewLimits`, ID and JSON types from the contracts package. If a needed type does not exist there, define it in your `diagnostics.ts` and mention it in your handoff.

### Required behavior

1. **Honest outcomes.** Distinguish "ran, found alerts", "ran, found nothing", "ran partially" and "failed". Parse each tool's real exit-code meanings: Semgrep and OSV-Scanner can exit non-zero when they *find* something. A parser error or a missing advisory database is never `completed` with zero alerts.
2. **Path mapping.** Every alert path must map to a file in the reviewed snapshot. Reject or mark as skipped anything that does not.
3. **Secret masking through the existing layer.** Scanners read the original, unmodified snapshot inside their sealed container; do not rewrite source before scanning. Everything that leaves a container (alerts, messages, raw artifacts, anything that could reach a model) must be sanitized using the secrets the existing `SecretPreparation` layer found for this review, and checked with its existing guard (`assertNoKnownValue` or the equivalent read-only API) before storage. Semgrep output quotes matched source lines, so it can contain secrets. Use only public APIs of `input/`; if what you need is not exported, describe the needed export in your handoff instead of editing `input/`. Test with a canary secret (through `testkit/PreparationRig.ts` or an equivalent controlled layer) and assert it appears nowhere in stored output or model input.
4. **Advisory freshness.** `AdvisoryStore.refresh` downloads the OSV data separately. Scans use the fixed cached copy with no network and no model credentials. A new advisory digest must be detectable as a changed input.
5. **Normalized alerts.** Convert each tool's raw output into `DiagnosticAlert`. Keep the full sanitized raw output as an artifact and link it. The fingerprint must stay the same when unrelated lines elsewhere in the file change (for example, hash tool + rule ID + path + the normalized matched code, not the line number). Later steps use it to track freshness and avoid repeat notifications.
6. **Alerts are leads, not findings.** A scanner alert is source-supported evidence for a candidate, not a confirmed defect. Do not write alerts into the report as findings. In your integration seam, describe handing them to the investigation role as candidates. A vulnerable package that the code may never load is a lead to check, not a finding.
7. **Pinning.** `diagnostics.lock.json` records each tool's image digest, tool version, rule set digest, data source, license and notice paths. Reject a run when a pin is missing.
8. **Licensing.** Write our own Semgrep rules. Do not import Semgrep-maintained rule packs; the engine's LGPL does not cover them. Preserve required notices for any image you distribute.
9. **Limits.** Respect the remaining time, output and capacity limits and the abort signal. Close only the containers you started.

### Required tests (write them first and watch them fail)

- `positive_negative_and_partial_reports_remain_distinct`
- `scanner_path_must_map_to_snapshot`
- `raw_secret_is_sanitized_before_storage`
- `new_advisory_digest_emits_input_event`
- `missing_database_is_not_clean`
- `fingerprint_survives_unrelated_line_shift`
- `secret_masked_in_all_tool_outputs` (a canary found by secret preparation must be masked when Semgrep's output quotes it)
- `alerts_never_become_findings_directly`

Assert provenance, skipped coverage, masked canaries in every stored field and a visible missing-data status. Do not copy the implementation into the tests.

## 6. Validation

From `product/`, with Node.js `^24.13.1` and pnpm `11.10.0`:

```sh
pnpm install
pnpm exec vp test run apps/server/src/review/diagnostics packages/contracts/src/review/diagnostics.test.ts
cd apps/server && npx tsc --noEmit && cd ../..
cd packages/contracts && npx tsc --noEmit && cd ../..
pnpm exec vp fmt --check apps/server/src/review/diagnostics packages/contracts/src/review
git diff --check
```

**Important — do this immediately after `pnpm install`:** the install runs a `prepare` script that sets `core.hooksPath` in the git config shared by all worktrees, enabling a pre-commit hook that currently fails. That would break the other agent's commits too. Right after every `pnpm install`, run:

```sh
git config --unset core.hooksPath; git config --get core.hooksPath || echo "hooks clear"
```

Do not use `--no-verify` to get around other hook failures.

Run live container tests only when Docker is available, and select them explicitly. Record real image digests in the lock file only after a real pull. If you cannot run live tests, say so; do not fake digests.

Record the commands you ran, their exit codes, any failed attempts, and the final results.

## 7. Git workflow

Do not revert anyone else's work. Stay inside your ownership and your own branch. Never push to `main` or `codex/m1-core-review`.

Make small, coherent commits after the checks pass, with conventional messages such as `feat(review): add semgrep diagnostic adapter`. Stage only your owned files by explicit path (never `git add -A` or `git add .`). Push your branch (`git push -u origin contrib/review-diagnostics`) after each tested commit. Never force-push, rewrite history, merge branches or change GitHub settings.

When the whole task is done and checked, open a **draft** pull request into `main` with `gh pr create --draft`, describing what was built, the exact test results and the known limits. Do not merge it; the owner has it reviewed first.

Pause and ask the owner in chat before: installing anything outside the project (Docker images are fine to pull for the pinned scanners), anything that needs credentials, changing files outside your ownership, or any action you are unsure is reversible.

## 8. How to start and hand back

First, confirm you are in the `vibe-sec-diagnostics` worktree on branch `contrib/review-diagnostics`, your starting SHA and branch, your Node version (`node -v`), and whether Docker is running (`docker info`). Read the files in section 4. Then state a short plan and your proposed Semgrep starter rules before writing code. Ask a concrete question if anything in the source makes the task unsafe or ambiguous.

Finish with:

- Branch, commit SHAs and the draft pull request link
- What each adapter does, and which tool outcomes it distinguishes
- Exact commands and results, with failures and skipped live tests visible
- Files changed, and confirmation that nothing outside your ownership was touched
- The integration seam: where `DiagnosticService.run` should be called in the worker and review flow, and which contract exports the owner needs to add
- Known limits, such as what Semgrep CE and OSV cannot detect for Node.js

Use plain technical English. Keep names, scripts and comments easy for a human to review.
