# Core Review Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Review a committed Node.js change through the GUI and API, discover a finding, execute a controlled check, and display recorded evidence.

**Architecture:** Add shared contracts, durable review records, snapshot access, bounded runners, and a managed worker to the controlled T3 tree. Compose them through one review service.

**Tech Stack:** TypeScript, Effect Schema/services, SQLite, React, Vitest, Vite Plus, macOS credential storage, and Linux Docker workers.

**Spec:** [Revised specification](../specs/2026-10-03-automated-ai-code-reviewer-design.md).

## Global constraints

- Read the [coordinator](2026-10-09-reviewer-implementation-plan.md), including its exact contracts and global limits.
- Development uses Node.js `^24.13.1`, pnpm `11.10.0`, and T3 revision `fed41fa88bb27cb4325cb208d571393850bc63c2`.
- Detailed jobs have 15 minutes and 24 model requests. Checks have 60 seconds within remaining time.
- Containers have two CPUs, 2 GiB memory, 128 processes, and 1 MiB output per stream.
- Execute no repository code on the GUI host. Worker environments contain no model credentials or harness account files.
- All file paths below are relative to this repository; commands run from `product/`.

## Review focus

- Hostile source text cannot expand tools or read host canaries: M1.2–M1.4.
- A moved branch under an existing create key cannot create a second job: M1.1 and M1.6.
- Lost remote request outcome cannot cause silent paid replay: M1.1 and M1.5.
- Invalid expected assertions and setup errors cannot establish a reproduced defect: M1.4 and M1.5.
- Credential-like content and Markdown cannot leak raw secrets or execute browser content: M1.3 and M1.6.

### M1.1: Durable contracts and accepted work

**Files:** Create `product/source-lock.json`, `product/upstream-base-manifest.json`, `product/docs/operations/upstream-modifications.md`, `product/packages/contracts/src/review/contracts.ts`, `product/packages/contracts/src/review/contracts.test.ts`, `product/apps/server/src/review/ReviewStore.ts`, `product/apps/server/src/review/ReviewStore.test.ts`, `product/apps/server/src/review/testkit/ReviewRig.ts`, and `product/apps/server/src/persistence/Migrations/057_ReviewFoundation.ts`. Modify `product/packages/contracts/src/index.ts` and `product/apps/server/src/persistence/Migrations.ts`.

Import the selected T3 archive as execution preparation. Record archive and commit identity in the source lock. Install only the pinned product dependencies when execution is authorized.

Record `SourceLock` as `{ schemaVersion: 1, importPath: 'product', upstream: { repository: string, revision: string, archiveSha256: string, baseManifestSha256: string } }`. The upstream repository is `https://github.com/pingdotgg/t3code`; the initial revision is the pinned coordinator value. Hash the original imported files in `upstream-base-manifest.json` before edits, using `{ schemaVersion: 1, files: Record<string, string> }` with relative paths and SHA-256 values. Exclude this new manifest and our own added files from the original upstream inventory. Hash the saved manifest bytes for the source lock.

Maintain `upstream-modifications.md` with the upstream file path and purpose of each change; later tasks append their own upstream edits. Keep original engine files in the review directories. These records support future update comparison; the updater is not part of M1.1.

Retain upstream license files. Record applicable notices and inspect dependency terms during import; the T3 root MIT license does not cover every SDK payload. Follow the coordinator's licensing pass before packaging.

**Interfaces:** Define coordinator types. Produce `ReviewStore.accept(job: ReviewJob, principalId: string, key: string, requestDigest: string)`, `findReceipt(principalId: string, key: string)`, `append(event: ReviewEvent)`, `get(id: ReviewId)`, and `recoverInterrupted()`. Store acceptance, events, and dispatch intent transactionally.

- [ ] Write `idempotent_acceptance_preserves_original_resolution`, `changed_payload_conflicts`, `duplicate_event_is_not_redispatched`, `interruption_preserves_uncertain_attempt`, and `source_lock_identifies_original_upstream_base` tests. Assert one persisted job, original snapshot, a conflict for changed payload, no automatic redispatch after recovery, and a source lock whose manifest digest matches the original upstream inventory and excludes our added files.

```ts
const result = await rig.check('idempotent_acceptance_preserves_original_resolution');
expect(result.jobCount).toBe(1);
expect(result.snapshotId).toBe(result.originalSnapshotId);
```

```ts
const sourceResult = await rig.check('source_lock_identifies_original_upstream_base');
expect(sourceResult.lock.upstream.repository).toBe('https://github.com/pingdotgg/t3code');
expect(sourceResult.lock.upstream.revision).toBe('fed41fa88bb27cb4325cb208d571393850bc63c2');
expect(sourceResult.lock.upstream.baseManifestSha256).toBe(sourceResult.computedManifestSha256);
expect(sourceResult.manifestPaths).not.toContain('packages/contracts/src/review/contracts.ts');
```
- [ ] Run `pnpm exec vp test run packages/contracts/src/review/contracts.test.ts apps/server/src/review/ReviewStore.test.ts`. Verify the new behavior fails before implementation.
- [ ] Implement schemas, review tables, foreign keys, sequence uniqueness, receipt ownership, and pending dispatch records. Preserve native T3 records and migrations.
- [ ] Run the focused command again and changed-package type checks. Require passing assertions and a migration that leaves existing fixture T3 data intact.
- [ ] Commit only listed files with `feat(review): add durable review contracts and accepted work`.

### M1.2: Fixed snapshots and constrained source access

**Files:** Create `product/apps/server/src/review/SnapshotService.ts`, `product/apps/server/src/review/SnapshotService.test.ts`, `product/apps/server/src/review/SourceAccess.ts`, and `product/apps/server/src/review/SourceAccess.test.ts`.

**Interfaces:** Consume `ReviewInput` and `RequirementRef`. Produce `SnapshotService.capture(repositoryId: string, input: ReviewInput, requirements: RequirementRef[], exclusions: string[])`, `SourceAccess.read(snapshotId: SnapshotId, path: string)`, and `SourceAccess.search(snapshotId: SnapshotId, query: string)`. Return source artifacts with registered identifiers. Saved capture is defined now and activated by M3.2.

- [ ] Write `committed_content_survives_branch_movement`, `saved_capture_retries_three_times`, `escaping_symlink_is_denied`, `git_hooks_are_not_run`, and `public_snapshot_omits_backend_root`. Assert fixed digests, unstable-capture error, denied reads, untouched hook canary, and no host path in wire results.

```ts
const result = await rig.check('saved_capture_retries_three_times');
expect(result.captureAttempts).toBe(3);
expect(result.errorCode).toBe('UNSTABLE_INPUT');
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/SnapshotService.test.ts apps/server/src/review/SourceAccess.test.ts`. Verify the intended failures.
- [ ] Implement reads from registered repositories, committed object extraction, and saved manifest comparison. Capture declared untracked files and deletions; validate symlinks before materializing them. Keep the checkout unchanged.
- [ ] Run the focused command and server type check. Verify requirement and configuration digests enter input identity; staging metadata does not alter equivalent content identity.
- [ ] Commit listed files with `feat(review): capture fixed repository inputs and constrain source access`.

### M1.3: One native runner and one direct runner

**Files:** Create `product/apps/server/src/review/runners/ReviewRunner.ts`, `product/apps/server/src/review/runners/ReviewTools.ts`, `product/apps/server/src/review/runners/ClaudeReviewRunner.ts`, `product/apps/server/src/review/runners/OpenAIResponsesRunner.ts`, `product/apps/server/src/review/runners/RunnerBoundary.test.ts`, `product/apps/server/src/review/runners/ResponsesRunner.test.ts`, `product/apps/server/src/review/CredentialStore.ts`, and `product/apps/server/src/review/CredentialStore.test.ts`. Modify `product/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` only where review-specific tool availability requires a scoped option.

**Interfaces:** Produce `ReviewRunner.run(task: RoleTask, tools: ReviewToolPorts, signal: AbortSignal)` returning `RunnerResult`. Define `ReviewToolPorts.invoke(name: string, args: JsonObject, task: RoleTask)` returning `JsonObject`. Allowed names are `snapshot.read`, `snapshot.search`, `check.request`, and `finding.submit`. Produce `CredentialStore.put(connectionId: ConnectionId, secret: string)`, `resolve(connectionId: ConnectionId)`, and `remove(connectionId: ConnectionId)`.

- [ ] Write `native_tools_are_available_only_from_review_allowlist`, `embedded_instruction_cannot_read_canary`, `model_cannot_submit_worker_observation`, `split_arguments_execute_once`, and `credential_store_failure_has_no_plaintext_fallback`. Assert denied requests, one validated tool call, and no stored raw canary outside the credential double.

```ts
const result = await rig.check('split_arguments_execute_once');
expect(result.executedCalls).toBe(1);
expect(result.foreignObservationAccepted).toBe(false);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/runners/RunnerBoundary.test.ts apps/server/src/review/runners/ResponsesRunner.test.ts apps/server/src/review/CredentialStore.test.ts`. Verify intended failure.
- [ ] Implement actual Claude tool-availability and approval controls, restricted review-tool dispatch, Responses item handling, and engine schema validation. Use the existing keyring dependency through a namespaced macOS credential service. Do not put secrets in command arguments.

Record whether the Claude bridge uses the unmodified native binary or a custom SDK/API route. Preserve native authentication methods and use its own sign-in flow; do not collect subscription session tokens. Apply the SDK/API authentication terms to a custom integration. Do not modify the upstream Claude binary.
- [ ] Run focused tests and server type check. Then perform separately recorded live harmless path/tool probes for Claude and Responses when credentials and execution are authorized. Missing or failed boundary evidence prevents the milestone gate.
- [ ] Commit listed files with `feat(review): add bounded Claude and Responses task runners`.

### M1.4: Managed preparation and executable observations

**Files:** Create `product/apps/server/src/review/worker/ManagedWorker.ts`, `product/apps/server/src/review/worker/ContainerController.ts`, `product/apps/server/src/review/worker/DependencyPreparation.ts`, `product/apps/server/src/review/worker/VitestResult.ts`, `product/apps/server/src/review/worker/ManagedWorker.test.ts`, `product/apps/server/src/review/worker/VitestResult.test.ts`, and `product/apps/server/src/review/worker/images/node24.Dockerfile`.

**Interfaces:** Produce `ManagedWorker.run(request: CheckRequest, remaining: ReviewLimits, signal: AbortSignal)` returning `CheckObservation`; `ContainerController.start(profile: JsonObject)` and `stop(handle: string)`; `VitestResult.decode(raw: unknown)` returning `{ executed: number, passed: number, failed: number, setupErrors: string[] }`.

- [ ] Write `no_host_or_secret_mounts`, `timeout_waits_for_local_stop`, `empty_selection_is_inconclusive`, `import_error_is_setup_failure`, and `truncated_result_cannot_confirm`. Assert required runtime flags, denied host canary, bounded output, and accurate outcomes.

```ts
const result = await rig.check('import_error_is_setup_failure');
expect(result.outcome).toBe('setup_failed');
expect(result.reproduced).toBe(false);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/worker/ManagedWorker.test.ts apps/server/src/review/worker/VitestResult.test.ts`. Verify intended failure.
- [ ] Implement separate lockfile preparation and check phases. Pin the Node image by digest during implementation. Apply unprivileged execution, capability restrictions, explicit writable job paths, no check-phase external network, and aggregate execution-slot accounting.
- [ ] Run focused tests and recorded container canary checks. A real synthetic Vitest assertion must execute inside the worker; setup failures must preserve their own observations. No host fallback is permitted.
- [ ] Commit listed files with `feat(review): execute checks in bounded disposable workers`.

### M1.5: Discovery, investigation, challenge, and reports

**Files:** Create `product/apps/server/src/review/ReviewService.ts`, `product/apps/server/src/review/EvidencePolicy.ts`, `product/apps/server/src/review/ReportRenderer.ts`, `product/apps/server/src/review/ReviewService.test.ts`, `product/apps/server/src/review/EvidencePolicy.test.ts`, and `product/apps/server/src/review/ReportRenderer.test.ts`.

**Interfaces:** Consume preceding ports. Produce `ReviewService.create(input: CreateReviewInput, principal: ReviewPrincipal, idempotencyKey: string)` returning `ReviewJob`; `inspect(id: ReviewId, principal: ReviewPrincipal)` returning `ReviewJob`; `cancel(id: ReviewId, principal: ReviewPrincipal, reason: string)` returning `ReviewJob`; and `export(id: ReviewId, principal: ReviewPrincipal, format: 'json' | 'markdown')` returning a sanitized export artifact. Define `EvidencePolicy.decide(candidate: Candidate, observationIds: ObservationId[], requirementIds: string[])` returning `FindingDecision`. `ReportRenderer.render(job: ReviewJob, format)` renders recorded facts.

Check the caller-scoped receipt before capturing mutable references again. Register separate exact base and submitted snapshots for comparable checks.

- [ ] Write `discovery_runs_without_test_edits`, `base_pass_head_fail_needs_continuing_requirement`, `models_cannot_invent_observations`, `one_repair_counts_toward_limit`, `request_cannot_raise_profile_limits`, and `uncertain_request_is_not_replayed`. Assert real candidates, inconclusive intent conflicts, rejected foreign evidence, at most 24 detailed requests, accepted lower limits, rejected higher limits, and preserved partial results.

```ts
const result = await rig.check('one_repair_counts_toward_limit');
expect(result.requestCount).toBeLessThanOrEqual(24);
expect(result.repairAttempts).toBe(1);
expect(result.exhaustedJobState).toBe('partial');
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/ReviewService.test.ts apps/server/src/review/EvidencePolicy.test.ts apps/server/src/review/ReportRenderer.test.ts`. Verify intended failure.
- [ ] Implement the four task roles, scoped candidate grouping, bounded correction, persisted dispatch, and evidence rules. Missing planned work yields partial state. Unsuccessful checks remain visible.
- [ ] Run focused tests and server type check. Demonstrate both a supported finding and an honest zero-finding report without certifying safety.
- [ ] Commit listed files with `feat(review): orchestrate discovery and preserve evidence meanings`.

### M1.6: Authenticated GUI and application API

**Files:** Create `product/apps/server/src/review/http.ts`, `product/apps/server/src/review/http.test.ts`, `product/apps/web/src/review/ReviewClient.ts`, `product/apps/web/src/review/ReviewPage.tsx`, `product/apps/web/src/review/ReviewPage.test.tsx`, `product/apps/web/src/routes/reviews.tsx`, `product/apps/web/src/routes/reviews.$reviewId.tsx`, and `product/docs/user/reviews.md`. Modify `product/apps/server/src/server.ts` to compose review layers.

**Interfaces:** HTTP handlers call M1.5 service methods. Extend `ReviewService.list(principal, cursor: string | null, limit: number)` returning `ReviewPageResult`; `findings(id: ReviewId, principal)` returning `FindingDecision[]`; `events(id: ReviewId, principal, afterSequence: number)` returning an Effect stream of `ReviewEvent`; and `evidence(id: ReviewId, artifactId: ArtifactId, principal)` returning an authorized sanitized artifact. Produce `ReviewClient.create(input, key)`, `inspect(id)`, `subscribe(id, afterSequence)`, `cancel(id)`, and `export(id, format)` using shared schemas and same-origin requests.

- [ ] Write `gui_and_api_use_same_job`, `reconnect_recovers_missing_events`, `evidence_requires_scope`, `moving_refs_do_not_break_idempotency`, and `untrusted_markdown_is_sanitized`. Assert identical wire records, ordered events, denied cross-repository artifacts, one create receipt, and safe rendered content.

```ts
const result = await rig.check('gui_and_api_use_same_job');
expect(result.guiJob).toEqual(result.apiJob);
expect(result.crossRepositoryEvidenceStatus).toBe(403);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/http.test.ts apps/web/src/review/ReviewPage.test.tsx`. Verify intended failure.
- [ ] Implement thin authenticated routes and usable setup/progress/evidence views. Mask connection status; show limits and raw producing configuration identifiers. Document the complete review task without implementation detail.
- [ ] Run focused tests and changed-package type checks. Complete one integrated real-client walkthrough only when permitted by the applicable instructions. Record that separately from unit results.
- [ ] Commit listed files with `feat(review): expose one review workflow through GUI and API`.

## Milestone gate

A synthetic committed Node.js change must produce independently discovered findings, managed observations, and matching GUI/API reports.

One job must use the validated Claude route and direct Responses route. Both must pass their actual boundary checks.

If a native boundary cannot be enforced, record the failed feasibility condition and revise that adapter design before expanding support.

No live success, container isolation, or review quality is claimed from these proposed tests.
