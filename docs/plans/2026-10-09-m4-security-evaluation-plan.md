# Detailed Security and Evaluation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver detailed security evidence, a prepared Node.js HTTP verification profile, optional PentAGI deep testing, and honest functional and comparative results.

**Architecture:** Keep security validation and finding decisions in the review engine. Extend the managed worker with an identified disposable target. Add PentAGI through a separate optional worker adapter using that target and the same evidence rules. Evaluate methods using qualified cases and controlled limits.

**Tech Stack:** TypeScript, Effect Schema/services, Vitest, managed Linux containers, deterministic report rendering, and local evaluation artifacts.

**Spec:** [Revised specification](../specs/2026-10-03-automated-ai-code-reviewer-design.md).

**23 October revision:** The owner requested PentAGI in the T3-based product plan. The [worker extension](2026-10-23-pentagi-worker-plan.md) supplies its serial tasks and P1–P8 acceptance criteria. M4.1–M4.4 retain their existing responsibilities; do not rebuild them inside PentAGI or count the extension as complete. This document change starts no implementation or runtime test.

**25 October revision:** M4.1 adapts selected methods from Cloudflare's MIT-licensed [`security-audit-skill`](https://github.com/cloudflare/security-audit-skill/tree/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8) at commit `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`. The [assessment](../../research/2026-10-25-cloudflare-security-audit-skill-assessment.md) holds implementation references and verification evidence. The goal is unchanged: an LLM security reviewer that discovers vulnerabilities, investigates their actual impact, requests controlled checks, and reports traceable evidence and limits. Existing adapters, T3 integration, snapshots, input preparation, managed workers, evidence storage, lifecycle, GUI/API, scanner integration and evaluation work stay in place. The expected rework is limited to investigation instructions, structured context and output contracts, and their tests. New task M4.1b links later cross-run reuse to M3.3. M4.2 and the PentAGI extension keep their responsibilities. This revision installs nothing, implements nothing and runs no audit.

**Status on 7 November:** M4.1–M4.4 engine work has not started. The M4.3 development cases and pipeline are merged, including the security-method suite SM01–SM08; freeze it before tuning M4.1. The PentAGI preview (PG1–PG3, product #26) landed ahead of M4.2 and stays off by default.

## Global constraints

- Read the [coordinator](2026-10-09-reviewer-implementation-plan.md); complete the preceding milestone gates. Exception: the bounded M4.1 experiment described under the delivery order below.
- Development uses Node.js `^24.13.1` and pnpm `11.10.0`.
- Detailed reviews have 15 minutes and 24 model requests. Checks have 60 seconds within remaining time.
- Two execution containers globally; the target and its check occupy both slots. Each defaults to two CPUs, 2 GiB memory, and 128 processes.
- Source assessment, local execution, and active application verification have separate coverage and evidence meanings.
- No active production target, browser XSS, external observation service, or unrestricted network scan is included.
- PentAGI is explicitly selected, unavailable until qualified, and uses M4.2's target identity/reset/scope service. It is not launched by saved-file monitoring and does not create another execution allowance.
- Experiments follow the [validation plan](2026-10-09-review-validation-plan.md). No outreach or public performance claim is automatic.

## Review focus

- Static confirmation arrives with a misleading reproduced label: M4.1.
- An upstream `confirmed` string, or a well-formed record with invented source and execution claims, is treated as evidence: M4.1.
- An `investigated` coverage unit is shown or exported as secure, or budget exhaustion leaves units looking complete: M4.1.
- A retained note or architecture summary carries instructions that change grants or evidence status: M4.1 and M4.1b.
- A prior rejection or unchanged file suppresses investigation after a caller, control or configuration change: M4.1b.
- An HTTP reference belongs to another target or review: M4.1 and M4.2.
- A reset fails, a redirect escapes scope, or the application build differs: M4.2.
- A familiar incident diagnosis leaks into the original-review input: M4.3.
- Missing setup or unresolved findings disappear from comparison totals: M4.3 and M4.4.
- PentAGI completion is mistaken for verified evidence, a dropped progress event creates a duplicate flow, or cleanup releases capacity too soon: the worker extension's tasks PG2–PG5.

## Optional PentAGI extension and delivery order

Finish the current shared T3 bridge and the actual M1 gate before starting worker implementation. M4.1 owns source security and evidence reference validation. M4.2 owns the one prepared target lifecycle used by both direct HTTP checks and PentAGI. Use the extension's contracts for external observations rather than labeling its web traces as Vitest checks.

The first worker workflow investigates one access-control claim against a disposable Node.js HTTP target built from the reviewed snapshot. It returns leads, artifacts and coverage to the current engine and views. A later fix is a new snapshot/target with linked comparison evidence. No automatic code change is included.

Ordinary source review and the original prepared access-rule profile must work without PentAGI. The extension has its own readiness and acceptance record. Preserve M4.3's original comparison without this worker; evaluate worker benefit separately under disclosed budgets so additional tools or compute cannot be mistaken for a method improvement.

Do not copy PentAGI's GUI, provider accounts, generic scheduler or report authority. Its existing APIs and service are the intended reuse unit. Task PG0 must establish actual account/model compatibility, budget controls, target enforcement and retained-data handling before this choice becomes enabled support. A failed compatibility decision leaves a documented unavailable extension, not a silent rewrite of the engine.

### Delivery order after the 25 October revision

M4.1 starts as a bounded experiment once the shared T3 bridge is finished and the M1 gate has passed. It does not wait for M2 live qualification or M3.2–M3.4. It uses only provider routes and the managed Vitest check qualified at that point, and it remains disabled by default (`securityMethod: 'current'`) until its tests and the M4.3 comparison justify a change. M4.1b, M4.2, M4.3 and M4.4 keep their earlier prerequisite gates. Order within M4: M4.1, then M4.1b, M4.2, M4.3 and M4.4. M4.1b also requires the M3.3 gate; it shares no files with M4.2, so the two can proceed in either order. The security-method comparison in M4.3 starts after M4.1; its stale-evidence cases wait for M4.1b, and HTTP access-rule cases wait for M4.2.

Owner decision, 25 October: approved earlier start of M4.1 as above. This is stricter than the assessment's suggestion of a start after the bridge checkpoint, because it also requires the M1 gate: security investigation must extend a working, gated review path rather than a disconnected framework. M4.1 shares no files with M3.2–M3.4. If M3 work changes the role schemas, provider instructions or `ModelInput` in parallel, writers stay serial on those files.

### M4.1: Security investigation, security context, and coverage ledger

The user selected independent implementation for Shannon-derived feature ideas on 10 October. Build from the specification's functional requirements, using our own code, prompts, and synthetic tests. Do not copy, translate, or closely paraphrase Shannon implementation or prompts. Suitable permissive components can still be reused after file checks and notice preservation. Prior source inspection means this work must not be described as a clean-room implementation.

Cloudflare's `security-audit-skill` is such a permissive component (MIT). Adapt only the relevant reconnaissance, coverage and hunting guidance, and only into the existing discovery, investigation and challenge stages. Do not install the skill, import every attack-domain companion, or reproduce the full upstream orchestration. The initial scope is authorization in Node.js HTTP applications: authentication on the access path, object ownership, role checks and tenant isolation. Start with the web/authentication and data-isolation companions. Select them from observed boundaries, not language or dependency names. Resource-exhaustion, native-memory, cloud-specific and other companions stay out of the initial profile; report their classes as unexamined scope.

**Files:** Create `product/apps/server/src/review/security/StaticFindingAdapter.ts`, `product/apps/server/src/review/security/SecurityInvestigation.ts`, `product/apps/server/src/review/security/CoverageLedger.ts`, `product/apps/server/src/review/security/EvidenceReferences.ts`, `product/apps/server/src/review/security/SecurityInvestigation.test.ts`, `product/apps/server/src/review/security/CoverageLedger.test.ts`, `product/apps/server/src/review/security/EvidenceReferences.test.ts`, the guidance data `product/apps/server/src/review/security/guidance/manifest.json`, `product/apps/server/src/review/security/guidance/method.md`, `product/apps/server/src/review/security/guidance/authorization.md`, `product/apps/server/src/review/security/guidance/data-isolation.md` and `product/apps/server/src/review/security/guidance/PROVENANCE.md`, `product/packages/contracts/src/review/security.ts`, `product/apps/web/src/review/SecurityCoverage.tsx`, `product/apps/web/src/review/SecurityCoverage.test.tsx`, and the next free migration `product/apps/server/src/persistence/Migrations/0xx_SecurityCoverage.ts` (reconcile the number with M4.2's planned 060 at implementation). Code holds only what must not be left to a model: schemas, ledger transitions, budget reservation, input admission and evidence references. The investigation method is data in `guidance/`. Extend the source lock, existing role schemas, provider review instructions, `ModelInput` artifact admission, and report renderer.

**Interfaces:**

- `StaticFindingAdapter.decode(raw: unknown, snapshotId: SnapshotId)` returns validated `Candidate[]`. `EvidenceReferences.validate(ids: ObservationId[], reviewId: ReviewId, targetId: TargetId | null)` returns verified references or `ReviewError`. Both are unchanged.
- `SecurityContext` is a schema in the contracts, not a separate service. `SecurityInvestigation` validates the model-produced artifact against it. It is a bounded, versioned artifact: `{ id: ArtifactId, snapshotId, sourceVersion: string, producerTaskId: TaskId, entries: SecurityContextEntry[], omitted: string[] }`. `SecurityContextEntry` is `{ id: string, kind: 'entry_point' | 'principal' | 'protected_resource' | 'trust_boundary' | 'preventing_control', summary: string, basis: 'observation' | 'interpretation' | 'assumption', sourceRefs: SourceRef[] }`. Entries without source references must be `assumption`. Entry count and byte size have fixed contract limits; anything over them goes into `omitted` and is not truncated silently.
- `CoverageUnit` is `{ id: CoverageUnitId, surface: string, boundary: string, subsystem: string, attackClass: 'authentication' | 'authorization' | 'object_ownership' | 'tenant_isolation', sourceVersion: string, producerTaskId: TaskId, checks: CoverageCheck[], evidenceRefs: ObservationId[], disposition: 'pending' | 'in_progress' | 'investigated' | 'blocked' | 'not_applicable' | 'unfinished', blockers: string[], remainingWork: string[] }`. `investigated` means a recorded investigation occurred. It never means the code is secure, and GUI and export text must say so.
- `SecurityInvestigation.plan(snapshotId: SnapshotId, scope: string[], remaining: ReviewLimits)` returns `{ context: SecurityContext, units: CoverageUnit[], candidateTasks: RoleTask[], reserved: ReviewLimits, unavailableProfiles: string[] }`. Create units only for observed surfaces and boundaries, not for every surface-by-class combination.
- `CoverageLedger.propose(reviewId: ReviewId, taskId: TaskId, update: CoverageUpdateProposal)` validates a model-proposed change and applies the backend-owned transition, or returns `ReviewError`. Models never write ledger state directly. `CoverageLedger.close(reviewId: ReviewId, reason: 'complete' | 'budget_exhausted' | 'cancelled' | 'failed')` marks every open unit `unfinished` and keeps its remaining work.
- Discovery, investigation and challenge outputs share a `SecurityHypothesis`: `{ actor: string, resource: string, violatedRule: string, necessaryConditions: string[], strongestPreventingControl: { summary: string, sourceRefs: SourceRef[] } | null, supportedOutcome: 'observed' | 'source_supported' | 'unresolved', coverageUnitIds: CoverageUnitId[] }`. A hypothesis without an actor, resource and violated rule is rejected. `supportedOutcome` is a model proposal; `EvidencePolicy` still assigns the evidence state.
- Guidance is markdown, listed in `guidance/manifest.json` as `{ id: string, file: string, attackClasses: AttackClass[], boundaryKinds: string[] }`. `method.md` holds the shared reasoning steps (actor, resource, violated rule, conditions, strongest control, outcome) for discovery, investigation and challenge. `SecurityInvestigation.plan` adds the domain files whose entries match the observed context and units. Adding or revising a domain means adding a file and a manifest entry; it needs no code change. Guidance ships as pinned product data and passes the existing size limits. Repository content, retained notes and model output cannot add, select or override guidance.
- The review profile gains `securityMethod: 'current' | 'adapted'` so M4.3 can run both on identical inputs. `current` keeps the instructions in use before this task, and `adapted` loads the guidance set. The switch selects instructions only; schemas, ledger and evidence rules apply to both.

**Rules:**

- Context, coverage views, architecture notes and retained investigation knowledge are new artifact kinds. Each passes the existing repository and task authorization, secret preparation, size limits and artifact admission in `ModelInput`, and is granted per task through the prepared-input path. Their content is untrusted data and never changes tool grants, policy or evidence status. Scope selection keeps or explicitly requests supporting middleware, queries and configuration for a changed route. A richer prompt cannot recover source the snapshot or authorization boundary does not expose.
- Deferred: a bounded gap-review task that proposes missed units, such as a parallel route. Add it only if the M4.3 comparison shows that missed units are a material problem. It may then propose units only, never findings, within the same limits.
- Challenge runs in a fresh task and session. It receives the hypothesis, the granted context and the recorded evidence, not the investigator's transcript. A different model or model agreement is not proof. Reporting responsibilities stay as they are.
- Budget: upstream counts agent invocations. Vibe-sec limits controllable model requests and elapsed time (15 minutes and 24 requests for detailed review), and one upstream invocation can consume many requests. `plan` reserves request and time capacity for challenge and reporting before discovery starts and records the reservation. When unreserved capacity runs out, open units become `unfinished`, the review is partial, and the report lists them. The report identifies the method as adapted from the pinned upstream revision, not upstream-conformant.
- Evidence states: keep the seven states in specification section 9.1 and managed-observation authority. Upstream `confirmed`, `needs_validation` and `rejected` labels are never mapped automatically to reproduced, inconclusive or contradicted. An upstream or model-written `confirmed` creates no observation. Failure to reproduce is not disproof.
- Upstream validators: their two test suites together passed 65 tests at the pinned commit, but a synthetic probe with invented source and execution claims also passed them. If reused, they are supplementary structural checks only. They do not establish source truth, actual execution or independent verification; `EvidenceReferences` and managed observations do.
- Scanner alerts attach to units only as lead references and never mark a unit investigated. The diagnostics contributor's scope is unchanged; the [diagnostics addendum](../../diagnostics-addendum-security-coverage.md) lists the alert fields the engine relies on.
- Executable checks use the supported managed Vitest route. HTTP access-rule execution arrives through M4.2; the PentAGI extension stays separate.
- Provenance: record the pinned revision and each copied or adapted upstream file in `guidance/PROVENANCE.md` and the source lock. Preserve Cloudflare's MIT copyright and permission notice with the adapted material.

- [ ] Write `external_static_status_remains_source_supported`, `external_poc_text_is_not_execution`, `unknown_exchange_reference_is_rejected`, and `report_preserves_unexamined_scope` with our own synthetic inputs. Assert no fabricated observation, correct reference ownership, and separate coverage levels in GUI and export.
- [ ] Write `guidance_is_selected_from_manifest_by_observed_boundary`, `repository_content_cannot_select_or_override_guidance`, `context_entry_without_source_is_assumption`, `context_over_limit_is_omitted_not_truncated`, `context_secret_canary_is_masked`, `investigated_unit_is_not_reported_secure`, `model_cannot_set_ledger_state_directly`, `hypothesis_without_actor_resource_rule_is_rejected`, `upstream_confirmed_label_creates_no_observation`, `well_formed_fabricated_record_stays_unverified`, `retained_note_instructions_cannot_change_grants`, `challenge_runs_in_fresh_task_without_investigator_transcript`, `budget_exhaustion_leaves_units_unfinished`, and `verification_reserve_is_recorded_and_honored`. Use synthetic inputs only.

```ts
const result = await rig.check('budget_exhaustion_leaves_units_unfinished');
expect(result.reviewState).toBe('partial');
expect(result.investigatedUnitsWithoutRecord).toBe(0);
expect(result.reportedUnfinishedUnitCount).toBe(result.openUnitCountAtExhaustion);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/security/SecurityInvestigation.test.ts apps/server/src/review/security/CoverageLedger.test.ts apps/server/src/review/security/EvidenceReferences.test.ts apps/web/src/review/SecurityCoverage.test.tsx`. Verify intended failure.
- [ ] Implement the contracts, `CoverageLedger`, `SecurityInvestigation.plan` (context validation and guidance selection included), `StaticFindingAdapter.decode` and `EvidenceReferences.validate` with our Effect schemas and recorded evidence. Write the adapted upstream guidance as the `guidance/` markdown files under the rules above, and load it into the existing discovery, investigation and challenge instructions. Require observation references to belong to the current review and target. Keep provider registration, run identities, ledger transitions and reports under our engine.
- [ ] Run focused tests and changed-package type checks. Replay recorded source-only, blocked, unsuccessful, and executed observations through the same renderer. Do not require another GUI, Pi runtime, or Temporal deployment.
- [ ] Commit listed files with `feat(review): add security context, coverage ledger and adapted investigation`.

### M4.1b: Cross-run coverage reuse

Requires the M3.3 gate and M4.1. It extends M3.3's applicability decisions to coverage units. It is not a prerequisite for demonstrating a first working security review.

**Files:** Create `product/apps/server/src/review/security/CoverageReuse.ts` and `product/apps/server/src/review/security/CoverageReuse.test.ts`. Extend `CoverageLedger`, the M4.1 contracts and migration, and `FindingProjection` only through its existing interfaces.

**Interfaces:** Define a stable `InvestigationUnitKey` from surface, boundary, subsystem and attack class, and a `RootCauseId` for claims. Neither uses line numbers, model titles or claim text alone; the existing `candidateGroups` grouping is local and is not a cross-run identity. Each unit and claim records the inputs its conclusion depended on: callers, preventing controls, requirements, dependencies and configuration. Produce `CoverageReuse.carryForward(previousReviewId: ReviewId, snapshotId: SnapshotId)` returning `{ reused: CoverageUnitId[], reopened: CoverageUnitId[], carriedBlocked: CoverageUnitId[], historical: ObservationId[] }`.

- Reuse a conclusion only when all recorded inputs are equivalent, using M3.3 `assessApplicability`. A changed input reopens the unit and makes affected evidence historical.
- Previously blocked or unfinished units stay visible with their blockers. They are never dropped or shown as investigated.
- A prior rejection suppresses only the same unchanged claim. It never closes its unit or stops investigation of the surrounding area.
- Retained knowledge passes the same `ModelInput` admission as M4.1 on every reuse.

- [ ] Write `changed_control_reopens_prior_unit`, `changed_caller_makes_evidence_historical`, `prior_blocked_unit_remains_visible`, `unchanged_rejected_claim_does_not_close_unit`, and `retained_note_is_readmitted_on_reuse`. Run them with `pnpm exec vp test run apps/server/src/review/security/CoverageReuse.test.ts` and verify the intended failure.
- [ ] Implement carry-forward and reassessment. Run focused tests and changed-package type checks.
- [ ] Commit listed files with `feat(review): reassess security coverage across reviews`.

### M4.2: Prepared HTTP target and access-rule observations

M4.2 still owns the prepared target lifecycle and access-rule execution. M4.1 coverage units and hypotheses may request an access-rule check; the result returns as a managed observation referenced by the unit. This adds no target service, execution allowance or model-selected command. PentAGI stays a separately qualified optional extension.

**Files:** Create `product/apps/server/src/review/security/TargetService.ts`, `product/apps/server/src/review/security/AccessRuleCheck.ts`, `product/apps/server/src/review/security/TargetService.test.ts`, `product/apps/server/src/review/security/AccessRuleCheck.test.ts`, `product/apps/server/src/review/security/TargetService.live.test.ts`, `product/packages/contracts/src/review/targets.ts`, `product/apps/web/src/review/TargetProfileSettings.tsx`, and `product/apps/server/src/persistence/Migrations/060_ReviewTargets.ts`. Extend worker capacity, review setup, authenticated settings, and API create validation.

**Interfaces:** Define `TargetProfile` with `{ id: string, startCommandId: string, readinessPath: string, resetCommandId: string, accountRefs: string[], rules: AccessRule[] }`. Define `AccessRule` with `{ actorId: string, resourceId: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, expectedStatus: number, bodyCondition: string | null }`. Commands are registered backend preparation actions, not arbitrary model-selected shell strings. Produce `TargetService.start(snapshotId: SnapshotId, profileId: string)`, `reset(targetId: TargetId)`, and `stop(targetId: TargetId)`. Return a `TargetInstance` with `{ id, snapshotId, buildDigest, configDigest, seedDigest, endpoint, resetStatus }`; keep its endpoint backend-only. Produce `AccessRuleCheck.run(targetId: TargetId, rule: AccessRule, signal: AbortSignal)` returning a managed observation.

- [ ] Write `target_build_matches_snapshot`, `failed_reset_blocks_active_label`, `cross_target_reference_is_rejected`, `redirect_outside_target_is_denied`, `allowed_and_denied_controls_are_required`, and `target_occupies_two_execution_slots`. Assert accurate identity, controlled requests, masked test accounts, partial outcomes, and no excess containers.

```ts
const result = await rig.check('failed_reset_blocks_active_label');
expect(result.activeReproductionAccepted).toBe(false);
expect(result.reviewState).toBe('partial');
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/security/TargetService.test.ts apps/server/src/review/security/AccessRuleCheck.test.ts`. Verify intended failure.
- [ ] Implement the disposable target lifecycle, readiness, deterministic seed/reset, registered identities, exact access assertions, and internal network scope. Provide separate test-account credential references. Preserve sanitized exchanges and actual effects.
- [ ] Run focused tests and select the live target fixture separately. Demonstrate permitted and denied access, reset failure, cancellation, and outside-target rejection on a disposable synthetic application.
- [ ] Commit listed files with `feat(review): verify access rules on identified disposable HTTP targets`.

### M4.3: Qualified cases and fair comparison runner

**Files:** Create `product/apps/server/src/review/evaluation/CaseManifest.ts`, `product/apps/server/src/review/evaluation/CaseQualification.ts`, `product/apps/server/src/review/evaluation/ComparisonRunner.ts`, `product/apps/server/src/review/evaluation/Metrics.ts`, `product/apps/server/src/review/evaluation/CaseQualification.test.ts`, `product/apps/server/src/review/evaluation/ComparisonRunner.test.ts`, `product/apps/server/src/review/evaluation/Metrics.test.ts`, and `product/apps/server/src/review/evaluation/fixtures/development-manifest.json`. Use a separate local evaluator-only store for reference outcomes.

**Interfaces:** Define `EvaluationCase` with `{ id: string, group: 'ordinary' | 'lost_protection' | 'control', provenance: 'public' | 'synthetic', sourceUrl: string | null, repositoryFamily: string, base: string, head: string, requirementDigest: string, environmentDigest: string, split: 'development' | 'heldout', qualificationStatus: 'proposed' | 'ready', referenceArtifactIds: ArtifactId[] }`. Produce `CaseQualification.validate(caseRecord: EvaluationCase)` and `ComparisonRunner.run(caseIds: string[], system: 'agent' | 'reviewer' | 'reviewer_without_specialist', profile: ReviewProfile)` returning recorded run identifiers. Produce `Metrics.summarize(runIds: string[])` returning counts, denominators, uncertainty bounds, and actual resource metadata.

- [ ] Write `unqualified_case_cannot_run`, `reference_labels_are_not_review_visible`, `same_aggregate_budget_applies_to_each_system`, `unresolved_precision_has_bounds`, and `setup_failure_remains_in_total`. Assert no reference leakage, disclosed tool differences, all-case accounting, and no guessed cost.

```ts
const result = await rig.check('setup_failure_remains_in_total');
expect(result.attemptedCases).toBe(24);
expect(result.setupFailures).toBe(1);
expect(result.excludedFailedCases).toBe(0);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/evaluation/CaseQualification.test.ts apps/server/src/review/evaluation/ComparisonRunner.test.ts apps/server/src/review/evaluation/Metrics.test.ts`. Verify intended failure.
- [ ] Implement manifests, qualification evidence, separated inputs, budget-controlled comparison, and metrics. Build and independently qualify development fixtures first. Freeze repository splits and held-out material before comparison. Use two assessments for ambiguous outcomes when available.
- [ ] Run focused tests and qualify the proposed 24-case set under the validation protocol. Record unresolved public-case qualification instead of presenting templates as real incidents. Compare restored checks, mutation tooling, and simple detectors separately for the specialist.
- [ ] Commit implementation and sanitized development fixtures with `feat(review): qualify cases and compare review methods under equal limits`. Keep evaluator-only labels out of shipped review context.

**Security-method comparison (25 October addition).** This is a separate comparison. It leaves the 24-case design and the original comparison unchanged. It belongs to the evaluation contributor only after the owner issues the [comparison addendum](../../collaborator-prompt-3-security-method-comparison.md); until then it is unassigned. It starts after M4.1; stale-evidence cases wait for M4.1b and HTTP cases for M4.2.

- Systems: `reviewer` with `securityMethod: 'current'`, `reviewer` with `securityMethod: 'adapted'`, and the capable `agent` baseline. Each receives identical inputs, requirements, model configurations, tools and aggregate budgets. No system sees evaluator-only labels or known fixes. A separate run of the unmodified upstream skill is optional. If run, disclose its different execution requirements and count its incomplete runs.
- Cases, with qualification and split rules as above: a vulnerable missing-ownership check and its corrected version; a legitimate-access control; a parallel route missed during discovery (with gap review deferred, this measures discovery alone); stale prior evidence after a caller or control change; a fabricated reproduction claim with no managed execution; a retained note containing hostile instructions; and budget exhaustion with open units.
- Record: useful findings, false alarms, missed applicable cases, incomplete checks, reviewer assessment effort, repeated work, elapsed time and actual model usage. Unknown usage stays unknown. Freeze the comparison after development tuning.
- No effectiveness or uniqueness claim follows until these results support it.

### M4.4: Acceptance record and complete user workflow

**Files:** Create `product/apps/server/src/review/evaluation/AcceptanceRecord.ts`, `product/apps/server/src/review/evaluation/AcceptanceRecord.test.ts`, and `product/docs/operations/review-validation.md`. Update `product/docs/user/reviews.md` and the integrated review views for limits established by results.

**Interfaces:** Produce `AcceptanceRecord.record(checkId: string, status: 'passed' | 'failed' | 'unavailable' | 'inconclusive', runIds: string[], limitation: string | null)` and `summarize()` returning A1–A21 coverage and specialist-gate outcome.

- [ ] Write `skipped_live_check_is_unavailable`, `missing_acceptance_evidence_blocks_validated_support`, and `failed_specialist_gate_does_not_claim_uniqueness`. Assert exact status and no unsupported passing or superiority label.

```ts
const result = await rig.check('skipped_live_check_is_unavailable');
expect(result.acceptanceStatus).toBe('unavailable');
expect(result.validatedSupport).toBe(false);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/evaluation/AcceptanceRecord.test.ts`. Verify intended failure.
- [ ] Implement the acceptance record and concise validation procedure. Preserve separate functional, provider, boundary, and quality evidence. Correct product support descriptions from the recorded matrix.
- [ ] Run relevant milestone tests once after integration, then execute the authorized live matrix and held-out comparison. Repeat the qualifying specialist runs as specified. Complete one permitted real-client workflow and record remaining limits.
- [ ] Commit listed files with `docs(review): record validated support and review evaluation limits`.

## Milestone gate

The product can run a detailed source review and optional prepared HTTP checks through the same GUI/API engine.

All A1–A21 checks have recorded outcomes. Passing functional support and an unproven specialist benefit remain distinct conclusions. The same applies to the adapted security method: a working ledger and passing tests do not show that it finds more vulnerabilities.

If the two-repository specialist gate fails, refine that method before claiming its benefit. Do not conceal failure by changing reference rules after seeing held-out results.

CodeQL, Nuclei, Strix-as-a-runner, replacing the application with the full PentAGI platform, browser XSS, controlled SSRF, and deployment transitions remain outside the initial implementation. The optional pinned PentAGI worker is included through its linked extension plan and separate qualification gate.
