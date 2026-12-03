# Automatic Feedback and Specialist Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide meaningful saved-file feedback, useful diagnostic signals, and controlled explanations of lost test protection.

**Architecture:** Reuse fixed snapshots and the M1 engine. A durable monitor service selects bounded work; a freshness service governs current applicability. Diagnostic and specialist checks produce observations through managed workers.

**Tech Stack:** Effect services, fake-clock Vitest tests, filesystem observation, SQLite, managed Semgrep CE/OSV-Scanner/Gitleaks, and Vitest test variants.

**Spec:** [Revised specification](../specs/2026-10-03-automated-ai-code-reviewer-design.md).

## Global constraints

- Read the [coordinator](2026-10-09-reviewer-implementation-plan.md); complete M1 and M2 first.
- Development uses Node.js `^24.13.1` and pnpm `11.10.0`.
- Automatic jobs: 90 seconds and six model requests. Detailed jobs: 15 minutes and 24 requests.
- Settling: 750 ms. Maximum coalescing: five seconds. Capture attempts: three.
- Global limits: two reviews and two execution containers. Preserve the slot reserved for waiting detailed work.
- Specialist interventions: at most eight per candidate within remaining limits.
- Enabled advisory refresh defaults to once per 24 hours. Data age and errors remain visible.
- No raw secret report is persisted or sent to a model. No automatic active application scan starts from a file event.

## Review focus

- A diagnostic exits with findings or parser errors, rather than ordinary success: M3.1.
- Continuous saves never settle, or a capture straddles two saves: M3.2.
- Staging preserves content, but a changed caller invalidates the claim: M3.3.
- Evidence correction requires no unrelated code edit and preserves history: M3.3.
- A restored old test fails during import or uses an impossible mock: M3.4.

### M3.1: Managed diagnostic signals and advisory inputs

**Files:** Create `product/apps/server/src/review/diagnostics/DiagnosticService.ts`, `product/apps/server/src/review/diagnostics/SemgrepAdapter.ts`, `product/apps/server/src/review/diagnostics/OsvAdapter.ts`, `product/apps/server/src/review/diagnostics/GitleaksAdapter.ts`, `product/apps/server/src/review/diagnostics/AdvisoryStore.ts`, `product/apps/server/src/review/diagnostics/DiagnosticService.test.ts`, `product/apps/server/src/review/diagnostics/AdvisoryStore.test.ts`, and `product/apps/server/src/review/diagnostics/DiagnosticService.live.test.ts`; create `product/packages/contracts/src/review/diagnostics.ts` and `product/apps/server/src/review/worker/images/diagnostics.lock.json`. Extend the managed worker and source redaction interfaces.

**Interfaces:** Define `DiagnosticRequest` with `{ snapshotId: SnapshotId, tool: 'semgrep-ce' | 'osv-scanner' | 'gitleaks', configurationDigest: string, advisoryDigest: string | null }`. Define `DiagnosticAlert` with `{ tool, ruleId: string, path: string, startLine: number | null, endLine: number | null, severity: 'low' | 'medium' | 'high' | 'critical' | 'unknown', message: string, fingerprint: string, rawArtifactId: ArtifactId }`; the fingerprint excludes line numbers so it survives unrelated edits. Define `DiagnosticObservation` with `{ id: ObservationId, request: DiagnosticRequest, toolVersion: string, imageDigest: string, outcome: 'completed' | 'partial' | 'failed' | 'timeout' | 'cancelled', alerts: DiagnosticAlert[], skippedPaths: string[], errors: string[], artifactIds: ArtifactId[] }`. Produce `DiagnosticService.run(request, remaining: ReviewLimits, signal: AbortSignal)` returning `DiagnosticObservation`; `ManagedWorker.runDiagnostic(request: DiagnosticRequest, remaining: ReviewLimits, signal: AbortSignal)` returns the same observation; `AdvisoryStore.refresh(sourceId: string)` returns `{ digest: string | null, refreshedAt: string | null, error: string | null }`.

The diagnostics lock also records engine, rule, and data provenance with applicable license and notice paths. Use our own or separately suitable Semgrep rules. Do not import Semgrep-maintained packs under an assumption that the engine's LGPL covers them. Preserve required source and notices when distributing the CE executable or image.

- [ ] Write `positive_negative_and_partial_reports_remain_distinct`, `scanner_path_must_map_to_snapshot`, `raw_secret_is_sanitized_before_storage`, `new_advisory_digest_emits_input_event`, and `missing_database_is_not_clean`, `fingerprint_survives_unrelated_line_shift`, `secret_masked_in_all_tool_outputs`, and `alerts_never_become_findings_directly`. Assert provenance, skipped coverage, masked canaries in every stored field, and visible missing-data status.

```ts
const result = await rig.check('raw_secret_is_sanitized_before_storage');
expect(result.storedOutputContainsCanary).toBe(false);
expect(result.modelInputContainsCanary).toBe(false);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/diagnostics/DiagnosticService.test.ts apps/server/src/review/diagnostics/AdvisoryStore.test.ts`. Verify intended failure.
- [ ] Implement pinned container adapters and trusted local rule configuration. Parse tool-specific exit codes and versions. Scan the unmodified snapshot inside each container. Sanitize at the output boundary: apply the snapshot's Gitleaks matches as a mask list to every tool's alerts, messages and raw artifacts, and to anything that can reach a model. Normalize raw output into `DiagnosticAlert` and keep sanitized raw output as a linked artifact. Alerts are source-supported candidate leads for the investigation role, never report findings by themselves. Refresh advisory data separately, then scan fixed cached data without network or model credentials.
- [ ] Run focused tests and server type check. Select live diagnostic fixtures separately. Pin verified image and data digests in the lock file; reject missing pins. Record Semgrep CE and Node.js advisory applicability limits.
- [ ] Commit listed files with `feat(review): add bounded diagnostic signals and advisory freshness`.

### M3.2: Saved-file selection, durable monitors, and fair scheduling

**Files:** Create `product/apps/server/src/review/automatic/MonitorService.ts`, `product/apps/server/src/review/automatic/InputWatcher.ts`, `product/apps/server/src/review/automatic/WorkSelector.ts`, `product/apps/server/src/review/automatic/ReviewScheduler.ts`, `product/apps/server/src/review/automatic/MonitorService.test.ts`, `product/apps/server/src/review/automatic/ReviewScheduler.test.ts`, `product/packages/contracts/src/review/monitors.ts`, and `product/apps/server/src/persistence/Migrations/059_ReviewMonitors.ts`. Extend review HTTP routes and server composition.

**Interfaces:** Define `MonitorConfig` with `{ repositoryId: string, baseRef: string, profileId: ProfileId, profileVersion: number, requirements: RequirementRef[], exclusions: string[] }`; `MonitorRecord` adds `{ id: MonitorId, state: 'enabled' | 'paused', lastSnapshotId: SnapshotId | null }`. Produce `MonitorService.create(config, principal)`, `inspect(id: MonitorId, principal)`, `pause(id: MonitorId, principal)`, and `resume(id: MonitorId, principal)` returning `MonitorRecord`; `remove(id: MonitorId, principal)` returns void; `observe(id: MonitorId, reason: 'files' | 'requirements' | 'advisories' | 'base')` returns recorded pending-work identity. Produce `WorkSelector.select(previous: SourceSnapshot | null, current: SourceSnapshot, reason)` returning `{ paths: string[], reasons: string[], runDiscovery: boolean }`.

- [ ] Write `saves_within_750ms_coalesce`, `five_seconds_triggers_capture_attempt`, `unstable_capture_dispatches_nothing`, `detailed_queue_keeps_reserved_slot`, `superseded_work_is_cancelled`, and `restart_pauses_monitors`. Assert fixed inputs, no excess request or container capacity, and no paid work silently restarted.

```ts
const result = await rig.check('saves_within_750ms_coalesce');
expect(result.jobsBefore750ms).toBe(0);
expect(result.jobsAfterSettling).toBe(1);
expect(result.modelRequests).toBeLessThanOrEqual(6);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/automatic/MonitorService.test.ts apps/server/src/review/automatic/ReviewScheduler.test.ts`. Verify intended failure with a fake clock and deferred completions.
- [ ] Implement registered-root watching, requirement/advisory events, bounded selection, persisted pending work, and cancellation reasons. Use snapshots to compare meaning; file event counts alone cannot authorize a full review. Continue ordinary discovery without scanner or test-edit triggers.
- [ ] Run focused tests, migration checks, and server type check. Demonstrate pause/resume and branch change through authenticated monitor API operations.
- [ ] Commit listed files with `feat(review): schedule focused saved-file feedback with fair queues`.

### M3.3: Freshness, corrections, and grouped feedback

Forward note (25 October): M4.1b later reuses these applicability decisions for security coverage units and root-cause identities. Base identity and invalidation on recorded inputs, not on finding kind, so that reuse needs no rewrite. This adds no M4 dependency, file or test to M3.3 or its gate.

**Files:** Create `product/apps/server/src/review/FindingProjection.ts`, `product/apps/server/src/review/FindingProjection.test.ts`, `product/apps/server/src/review/NotificationPolicy.ts`, `product/apps/server/src/review/NotificationPolicy.test.ts`, `product/apps/web/src/review/AutomaticFeedback.tsx`, `product/apps/web/src/review/AutomaticFeedback.test.tsx`, and `product/apps/web/src/routes/settings.review-monitors.tsx`. Extend evidence storage and shared view schemas.

**Interfaces:** Produce `FindingProjection.apply(reviewId: ReviewId, snapshotId: SnapshotId, observations: ObservationId[])`, `assessApplicability(findingId: FindingId, snapshotId: SnapshotId)`, and `correct(findingId: FindingId, reason: string, observationIds: ObservationId[])`. Define applicability as `current`, `historical`, or `unknown`. Produce pure `NotificationPolicy.select(previous: JsonObject | null, current: JsonObject)` returning `{ notify: boolean, reason: 'new' | 'worse' | 'evidence' | 'unchanged' }`.

- [ ] Write `late_result_is_historical`, `equivalent_staging_preserves_evidence`, `unchanged_file_changed_caller_invalidates`, `reclassification_preserves_prior_decision`, and `repeated_finding_does_not_notify`. Assert current labels only for applicable evidence and new notification only for a material supported change.

```ts
const result = await rig.check('late_result_is_historical');
expect(result.applicability).toBe('historical');
expect(result.currentObservationIds).not.toContain(result.oldObservationId);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/FindingProjection.test.ts apps/server/src/review/NotificationPolicy.test.ts apps/web/src/review/AutomaticFeedback.test.tsx`. Verify intended failure.
- [ ] Implement backend identifiers, conservative investigation-group invalidation, uncertain related-finding links, corrections, and notification grouping. Keep dismissal separate from contradicted or resolved evidence. Add GUI monitor controls and current/history views.
- [ ] Run focused tests and changed-package type checks. Verify GUI/API agreement after staged-equivalent inputs and delayed runner completion.
- [ ] Commit listed files with `feat(review): preserve current evidence and group automatic feedback`.

### M3.4: Bounded lost-scenario investigation

**Files:** Create `product/apps/server/src/review/specialist/ProtectionInvestigator.ts`, `product/apps/server/src/review/specialist/TestIntervention.ts`, `product/apps/server/src/review/specialist/RequirementChallenge.ts`, `product/apps/server/src/review/specialist/ProtectionInvestigator.test.ts`, `product/apps/server/src/review/specialist/TestIntervention.test.ts`, and `product/apps/web/src/review/ProtectionEvidence.tsx`. Extend finding view and worker variant contracts.

**Interfaces:** Produce `ProtectionInvestigator.investigate(candidate: Candidate, snapshotId: SnapshotId, remaining: ReviewLimits)` returning `{ kind: 'current_defect' | 'protection_only' | 'inconclusive', scenario: string, requirementIds: string[], observationIds: ObservationId[], interventionArtifactIds: ArtifactId[], limitations: string[] }`. Produce `TestIntervention.apply(snapshotId: SnapshotId, patchArtifactId: ArtifactId)` returning a managed variant identifier; validate changed paths and preserve the production digest for test-only comparisons.

- [ ] Write `actor_only_intervention_exposes_same_defect`, `production_correct_protection_loss_is_separate`, `intended_policy_change_is_not_regression`, `equivalent_helper_retains_protection`, `incompatible_old_test_is_inconclusive`, and `eight_interventions_are_the_limit`. Assert independent violation evidence, fixed production digest, realistic conditions, distinct labels, and preserved bounded-search limits.

```ts
const result = await rig.check('eight_interventions_are_the_limit');
expect(result.interventionCount).toBeLessThanOrEqual(8);
expect(result.productionDigest).toBe(result.submittedProductionDigest);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/specialist/ProtectionInvestigator.test.ts apps/server/src/review/specialist/TestIntervention.test.ts`. Verify intended failure.
- [ ] Implement requirement-backed scenario selection and a bounded search over recorded test edits. For protection-only cases, independently establish the violating production variant before comparing tests. Do not claim global minimality from a small successful intervention.
- [ ] Run focused tests and changed-package type checks. Record one actual synthetic current-defect case and one protection-only case through the worker, with negative controls and visible GUI evidence.
- [ ] Commit listed files with `feat(review): explain lost test protection with controlled evidence`.

## Milestone gate

Complete the editing-session suite and diagnostic matrix from the [validation plan](2026-10-09-review-validation-plan.md).

Automatic and detailed jobs must share evidence rules while retaining separate snapshots and scheduling intent.

Specialist feasibility demonstrations do not establish public incident frequency, user adoption, or superiority over close baselines.
