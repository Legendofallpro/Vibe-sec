# Vibe-sec — contributor task for Claude: security scanner signals

You are helping build Vibe-sec. You have no previous project context. Use this brief to start. Another developer and their agent are working on the review engine at the same time. Work in your own clone and branch, and keep your changes inside the ownership in section 5.

## 1. Product goal

Vibe-sec is an automated AI code reviewer for TypeScript and JavaScript projects that use Node.js. It has a GUI and an application API. Users can choose different models and providers for different review roles: discovery, investigation, challenge and reporting.

The reviewer must find defects, test its claims where possible, retain evidence and state its limits. Model agreement alone is not proof. A passing test does not by itself disprove a defect. A failed setup is not a completed check. **A scanner that did not run, or ran partially, is never a clean result.** That last rule is the heart of your task.

The app builds on a pinned import of T3 Code. Keep its ordinary coding features and upstream records intact.

## 2. GitHub and starting point

Private repository: https://github.com/Legendofallpro/Vibe-sec

The owner grants your human collaborator access. Use that collaborator's own GitHub login. If access fails, report it; do not change repository visibility or ask for anyone else's token.

```sh
git clone https://github.com/Legendofallpro/Vibe-sec.git
cd Vibe-sec
git switch -c contrib/review-diagnostics origin/main
git rev-parse HEAD
cd product
```

If that branch name already exists, pick an unused descriptive one; never overwrite. The application monorepo is under `product/`; run all project commands from there. Record your starting SHA in your handoff. `main` will move while you work; keep your branch independent and rebase or merge `main` in only when the owner asks.

## 3. Current state and limits

On `main`:

- The core review workflow exists: immutable profiles and connections, job history, evidence, reports, application API and GUI, with synthetic test coverage.
- Direct Responses, Anthropic Messages and strict Chat Completions routes are implemented.
- A managed worker runs checks inside containers: `apps/server/src/review/worker/` (`ManagedWorker.ts`, `ContainerController.ts`, `images/`).
- Live provider checks and native runtime qualification are not passed. Do not turn a mock or configured state into a support claim.
- Another agent is actively building native Claude Code review support (branch `codex/m1-core-review`, pull request #4 and later). It is changing, or about to change: `AutomatedReviewService.ts`, `ReviewApplication.ts`, `ReviewStore.ts`, `ReviewConfigurationStore.ts`, `ReviewRunnerResolver.ts`, `ReviewSettingsService.ts`, `ReportRenderer.ts`, `http.ts`, everything under `runners/` (including `ClaudeReviewRunner.ts`, `NativeProcess.ts` and `NativeLaunchSpec.ts`), `apps/server/src/server.ts`, the web files `ReviewSettings.tsx`, `ReviewPage.tsx` and `ReviewClient.ts`, `docs/user/reviews.md`, and the shared contract files `contracts.ts`, `configuration.ts` and `environmentHttp.ts`. **Do not edit any of them.** Your branch starts from `main`; you do not need that agent's unmerged work.

Some detailed plans exist only on the owner's machine. This brief is your specification. Do not invent the contents of files you cannot see.

## 4. Read before changing files

- `product/AGENTS.md` and `product/CLAUDE.md` (mandatory rules: Effect services, schemas, test style, commit rules)
- `product/docs/internals/effect-services.md`
- `product/docs/user/reviews.md`
- `product/packages/contracts/src/review/contracts.ts` — reuse its identifier and evidence types (`SnapshotId`, observation and artifact IDs, limits) instead of redefining them
- `product/apps/server/src/review/worker/ManagedWorker.ts`, `ContainerController.ts` and `images/` — how containers, capacity and limits work today
- `product/apps/server/src/review/EvidencePolicy.ts` and `ManagedEvidence.ts` — how evidence states are named
- `product/apps/server/src/review/testkit/ReviewRig.ts` — the existing test rig style

Use targeted reads. You do not need to audit the whole T3 source tree.

## 5. Your task: managed diagnostic signals (milestone step M3.1)

Give the reviewer real scanner output as evidence, from three tools run in pinned containers:

- **Gitleaks** — secrets in the reviewed source
- **Semgrep CE** — risky code patterns, using rules we write ourselves
- **OSV-Scanner** — known-vulnerable dependencies, using a locally cached advisory database

### Ownership

You may create and edit only:

- `product/apps/server/src/review/diagnostics/**`
- `product/apps/server/src/review/worker/images/diagnostics/**` (Dockerfiles, our Semgrep rules, helper scripts)
- `product/apps/server/src/review/worker/images/diagnostics.lock.json`
- `product/packages/contracts/src/review/diagnostics.ts` and `diagnostics.test.ts`

Do not edit `ManagedWorker.ts`, the review service, the HTTP routes, the store, migrations, the GUI, `package.json` files or the lockfile. Do not add npm dependencies. Where your service must be wired into the worker or review flow, **describe the seam in your handoff** (the exact function and the call you would add); the owner integrates it.

### Planned files

- `diagnostics/DiagnosticService.ts` — runs one request through the correct adapter, enforces limits and cancellation
- `diagnostics/GitleaksAdapter.ts`, `SemgrepAdapter.ts`, `OsvAdapter.ts` — build the container command, parse tool output and exit codes
- `diagnostics/AdvisoryStore.ts` — refreshes the OSV database separately from scans
- `diagnostics/DiagnosticService.test.ts`, `AdvisoryStore.test.ts` — deterministic tests with fake container output
- `diagnostics/DiagnosticService.live.test.ts` — real containers, skipped unless explicitly selected
- `contracts/src/review/diagnostics.ts` — Effect schemas for the types below

### Interfaces

```ts
DiagnosticRequest = {
  snapshotId: SnapshotId,
  tool: 'semgrep-ce' | 'osv-scanner' | 'gitleaks',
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
  tool: 'semgrep-ce' | 'osv-scanner' | 'gitleaks',
  ruleId: string,              // rule, advisory or secret-rule ID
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

1. **Honest outcomes.** Distinguish "ran, found alerts", "ran, found nothing", "ran partially" and "failed". Parse each tool's real exit-code meanings: Gitleaks and Semgrep can exit non-zero when they *find* something. A parser error or a missing advisory database is never `completed` with zero alerts.
2. **Path mapping.** Every alert path must map to a file in the reviewed snapshot. Reject or mark as skipped anything that does not.
3. **Secret masking at the output boundary.** Scanners read the original, unmodified snapshot inside their sealed container; do not rewrite source before scanning (that shifts lines and can change meaning). Instead, sanitize everything that leaves a container: alerts, messages, raw artifacts, and anything that could reach a model. Use every secret Gitleaks found in this snapshot as a mask list, and apply it to all three tools' output. Gitleaks's own report contains the raw secret and is the highest-risk output. Test with a canary secret and assert it appears nowhere in stored output or model input.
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
- `secret_masked_in_all_tool_outputs` (a canary that Gitleaks finds must also be masked if Semgrep's output quotes it)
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

**Important:** `pnpm install` runs a `prepare` script that sets `core.hooksPath` to a pre-commit hook that currently fails. If your commits fail with a "No staged config found" error, run `git config --unset core.hooksPath` and tell the owner. Do not use `--no-verify` to get around other hook failures.

Run live container tests only when Docker is available, and select them explicitly. Record real image digests in the lock file only after a real pull. If you cannot run live tests, say so; do not fake digests.

Record the commands you ran, their exit codes, any failed attempts, and the final results.

## 7. Team and Git workflow

Do not revert other people's work. Stay inside your ownership and your own branch. Do not push to `main` or `codex/m1-core-review`.

Make small, coherent commits after the checks pass, with conventional messages such as `feat(review): add gitleaks diagnostic adapter`. Stage only your owned files. Push your branch regularly. Never force-push, rewrite others' commits, merge branches or change GitHub settings.

When the owner asks for a pull request, target `main`. The owner reviews the diff and test evidence before any merge. Until then, share your branch and compare link.

## 8. How to start and hand back

First, confirm repository access, your starting SHA and branch, your Node version, and whether Docker is available. Read the files in section 4. Then state a short plan and your proposed Semgrep starter rules before writing code. Ask a concrete question if anything in the source makes the task unsafe or ambiguous.

Finish with:

- Branch, commit SHAs and compare link
- What each adapter does, and which tool outcomes it distinguishes
- Exact commands and results, with failures and skipped live tests visible
- Files changed, and confirmation that nothing outside your ownership was touched
- The integration seam: where `DiagnosticService.run` should be called in the worker and review flow, and which contract exports the owner needs to add
- Known limits, such as what Semgrep CE and OSV cannot detect for Node.js

Use plain technical English. Keep names, scripts and comments easy for a human to review.
