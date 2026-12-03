# Automated AI Code Reviewer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. The user selects execution before implementation.

**Goal:** Deliver a useful T3 Code fork with an automated reviewer, application API, mixed model connections, automatic feedback, evidence-based detailed security review, and optional PentAGI active security testing.

**Architecture:** Keep a controlled T3 snapshot under `product/` and one review engine behind thin GUI and HTTP transports. Reuse T3's provider host through the shared review bridge. Route execution and diagnostics through managed workers. Add PentAGI as an optional external security worker using the same target, preparation, evidence and resource authority.

**Tech Stack:** TypeScript, Effect services and schemas, React, TanStack Router, T3 SQLite persistence, Vitest through Vite Plus, Docker-compatible Linux workers, and pinned diagnostic tools.

**Spec:** [Revised product specification](../specs/2026-10-03-automated-ai-code-reviewer-design.md).

Prepared: 9–10 October 2026. Revised: 23 October 2026 for the owner-requested PentAGI addition, and 25 October 2026 for the adapted Cloudflare security methods in M4.1/M4.1b. Execution position refreshed 7 November 2026 from the product repository. Earlier implementation approvals remain recorded in the execution ledgers. This document revision does not resume paused implementation or authorize new runtime actions.

## Current execution position

The source import and substantial review work already exist in the private product repository. Do not repeat the original import instructions or finished tasks below. Product `main` is the current source; the [bridge ledger](../../../.worktrees/vibe-sec-diagnostics/.superpowers/sdd/t3-provider-review-bridge-plan/progress.md) is now history.

State on 7 November 2026 (product `main` at `6911d5b2`):

- **Merged 30 October:** #24 green review suite, macOS review CI and the daily T3 Code sync proposal; #27 the shared T3 bridge together with diagnostics (#17), qualified input preparation (#18) and the OpenCode tool-registration fix (#25). #27 reported 1,867 focused tests passing; the server typecheck still carries about 660 inherited errors.
- **PentAGI worker preview (#26):** contracts, HTTP adapter, masking, evidence mapping, a setting, startup wiring, lead hand-off and a read API, off by default. This landed before the M1 gate, M4.2 and PG0, ahead of the order below. PG0 compatibility is unrecorded, attempts are in memory only, capacity is not wired, and PG4–PG5 remain. It is not enabled support.
- **Evaluation:** cases (#20) and pipeline (#22) are merged, including the security-method suite SM01–SM08 (SM05 waits for M4.1b). Development cases are self-confirmed and await owner re-confirmation. #23 (no-model baselines, real capture test, owner confirmation tool) is open and awaits owner review.
- **Not started:** M4.1 engine work (no coverage ledger or `securityMethod` setting), M4.1b, M4.2 target service, M3.2–M3.4.
- **The M1 gate is still open.** Free OpenCode runs on 29 October passed after the registry fix, and #27 adds an opt-in live probe, but no gate record exists. M2 live qualification is also pending. The PentAGI extension neither satisfies the gate nor expands the release's mandatory dependencies.

Next, in order: owner review of #23; record the M1 gate (one native harness route, one direct API route and a managed check through the GUI/API, under owner-authorized live runs); then the M4.1 bounded experiment with SM01–SM08 frozen before tuning. Record a PG0 decision for the PentAGI preview and keep it off until M4.2 exists. Verify current remote state before acting; this summary is not merge or run authorization.

## Product direction added on 23 October

The product is a T3-based development environment with integrated automated review and deep security testing. Useful integration is a valid goal even when individual capabilities overlap other products. Do not describe the combination as proven unique or require the lost-protection hypothesis to justify the whole fork.

T3 owns the coding interface and provider sessions. Vibe-sec owns review decisions and evidence. PentAGI supplies a selected active investigation through an optional service adapter. The user stays in the existing review workflow to select a target, observe progress, inspect evidence and check a later fix.

The [PentAGI worker plan](2026-10-23-pentagi-worker-plan.md) owns this addition. It reuses M4's prepared target instead of building another target manager. It starts with one access-control investigation against a disposable Node.js application. It is not a new generic gateway, a replacement reviewer, an automatic production scanner, or an installation requirement for ordinary T3 use.

## Security method revision on 25 October

M4.1 adapts selected reconnaissance, coverage and hunting methods from Cloudflare's MIT-licensed `security-audit-skill` at commit `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`; see the [assessment](../../research/2026-10-25-cloudflare-security-audit-skill-assessment.md). It adds a bounded source-linked security context, a coverage ledger with backend-owned transitions, and structured hypotheses in the existing discovery, investigation and challenge stages. The initial scope is authorization in Node.js. New task M4.1b adds cross-run reuse on top of M3.3. Engine, workers, evidence states, managed-observation authority, M4.2 and the PentAGI extension keep their responsibilities. Contributor assignments are unchanged; new work for them is offered only through explicit brief addenda. This revision installs nothing and starts no implementation.

## Global constraints

- Validated host: macOS. Product development: Node.js `^24.13.1`, pnpm `11.10.0`.
- T3 input: `fed41fa88bb27cb4325cb208d571393850bc63c2`; Shannon assessment input: `f6a770d1199934e1e0b8af25e47f4faed96f3723`.
- Reviewed runtime: Node.js 24, npm or pnpm lockfiles, and Vitest for initial executable checks.
- Detailed review: 15 minutes and 24 model requests. Automatic job: 90 seconds and six model requests.
- Request totals bound direct API calls and controllable dispatches. Unknown native internal calls are not represented as an exact enforced total.
- Model task: five minutes within remaining job time. Check: 60 seconds. Preparation: five minutes within remaining job time.
- Specialist search: at most eight interventions per candidate within job limits.
- Global capacity: two reviews and two execution containers. One automatic and one detailed job per repository; reserve a slot for waiting detailed work.
- Each job permits one active model task and one active check. Each container defaults to two CPUs, 2 GiB memory, and 128 processes.
- Output: 1 MiB per stream. Record truncation and reject incomplete required evidence.
- Saved-content settling: 750 ms; maximum coalescing: five seconds; capture retries: three.
- Advisory refresh: once per 24 hours for enabled sources. Record data age and refresh failure.
- Repository code never executes on the GUI host. Workers receive no provider keys, harness account files, application tokens, or Docker socket.
- Direct keys use the macOS credential store with no plaintext fallback. Native accounts retain their integration's mechanism.
- Evidence states remain exactly as defined in specification section 9.1. Only managed observations support executed labels.
- Fallback is disabled by default. One format-repair attempt counts toward aggregate limits.
- No production scans, automatic fixes, external comments, outreach, publishing, or deployment.
- PentAGI runs only by explicit deep-security selection after qualification. Its sandboxes share existing execution capacity; internal retries, reporting and restored work do not receive fresh budgets. Preserve unknown usage and closure honestly.
- Use short technical English in product copy. Do not claim certified STE compliance.

## Review focus

| Input or failure | Expected behavior | Owning tests |
| --- | --- | --- |
| Hostile repository instructions and escaping paths | Denied reads and commands; no credential selection | M1.2, M1.3, M1.4 |
| Paid request outcome lost during interruption | Preserve uncertainty; no silent replay | M1.1, M1.5, M2.1 |
| Cited file unchanged but caller or requirement changed | Invalidate affected investigation | M3.3 |
| Static verdict or scanner result claims reproduction | Require a corresponding managed observation | M1.5, M4.1 |
| Target reset fails or redirects outside scope | Block active claim and preserve partial results | M4.2 |
| Upstream `confirmed` label or well-formed invented record | No observation or reproduced state; stays unverified | M4.1 |
| Budget runs out with open coverage units | Units `unfinished`, review partial, never shown as investigated | M4.1 |
| Prior rejection or blocked unit after a caller or control change | Unit reopened or kept visible; rejection suppresses only the unchanged claim | M4.1b |

## Current workspace and execution preparation

Apply the [quick licensing pass](../../research/2026-10-10-quick-licensing-pass.md) at import and packaging. Preserve T3 and applicable dependency notices. Record copied file provenance and inspect actual dependency artifacts.

The user selected independent implementation on 10 October for source whose terms do not fit. M4 writes original security validation, prompts, and reporting logic from the specification; no Shannon source or prompt import is planned. M4.1 may adapt selected MIT-licensed Cloudflare `security-audit-skill` guidance; record the pinned revision and adapted files, and preserve its notice. M3 uses our own or separately suitable Semgrep rules. CodeQL engine execution and redistribution remain outside default support. Verify each connection's actual authentication and service terms, including Claude's distinct native and SDK/API routes.

The following import steps are historical bootstrap instructions, not the current next task. The product now exists in linked project worktrees; use the current ledger and actual source lock. Planned file paths must be reconciled with the current implementation before assigning ownership.

Prepare an isolated worktree at execution time through the worktree skill. Preserve current documents and unrelated user files.

Import the pinned T3 archive into `product/`, without nested Git metadata. Do not reset this repository or copy a temporary research checkout blindly.

M1.1 records the imported upstream base manifest and an inventory of changed upstream files. Keep original review modules separate and the integration changes small. The source lock identifies the repository, exact revision, archive digest, and base-manifest digest; it does not use a floating branch as the active build input.

Inspect the imported `AGENTS.md` and Effect-service guidance before edits. Keep these planning documents outside the imported product tree.

Use isolated development data, rather than the user's live T3 data. Do not copy credentials or production databases to obtain convenient tests.

Read upstream instructions for browser verification before any real-client walkthrough. No browser or runtime session is started by this planning request.

Existing verified integration points, relative to `product/`:

- `apps/server/src/server.ts`: compose the review service and authenticated HTTP routes.
- `apps/server/src/persistence/Migrations.ts`: register review migrations after pinned migration 56.
- `apps/server/src/orchestration-v2/ProviderAdapter.ts`: native adapter boundary and normalized events.
- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`: initial native bridge and actual tool availability controls.
- `packages/contracts/src/index.ts`: export shared review schemas.
- `apps/web/src/routes/`: add review and review-settings routes using the existing router pattern.

At implementation, verify the source lock before using these paths. A different upstream revision requires an updated path and compatibility review.

## Milestone sequence

| Milestone | Working deliverable | Plan | Gate |
| --- | --- | --- | --- |
| M1 | GUI/API committed-change review with discovery, checks, evidence, and one mixed profile | [Core workflow](2026-10-09-m1-core-review-plan.md) | Actual Claude/direct boundary and complete review path |
| M2 | Required connection types, task profiles, credentials, and capability records | [Connections](2026-10-09-m2-connections-plan.md) | Declared protocol and native capabilities supported by evidence |
| M3 | Saved-file feedback, diagnostics, freshness, and lost-protection investigation | [Automatic feedback](2026-10-09-m3-automatic-specialist-plan.md) | Correct edit sessions and specialist evidence meanings |
| M4 | Detailed source security and prepared HTTP verification; feasibility evaluation | [Detailed security](2026-10-09-m4-security-evaluation-plan.md) | Functional acceptance and honest recorded experiment results |
| M4 optional extension | PentAGI deep investigation of the same prepared target, integrated status/evidence and checks after a fix | [PentAGI worker](2026-10-23-pentagi-worker-plan.md) | P1–P8, exact qualified worker/model/target profile; independent from core release acceptance |

Each milestone extends working software from the preceding milestone. Do not build disconnected frameworks before completing the first review path.

M4 task order is M4.1, M4.1b (also after the M3.3 gate), M4.2, M4.3 and M4.4; M4.1b and M4.2 share no files. Owner decision on 25 October: M4.1 may start as a bounded, default-off experiment after the bridge and the M1 gate, without waiting for M2 live qualification or M3.2–M3.4. M4.1b still needs the M3.3 gate; M4.2–M4.4 keep their prerequisites.

PentAGI task order is PG0 compatibility decision, PG1 contracts, PG2 owned lifecycle, PG3 sealed evidence, PG4 existing GUI/API integration, and PG5 end-to-end qualification. Acceptance checks are P1–P8. Complete the current bridge and core acceptance first. The extension's runtime tasks also depend on M4.2 target readiness. PG1–PG3 and part of PG4 landed early as an off-by-default preview (#26); PG0 and the remaining tasks still follow this order.

An internal alpha can precede the specialist benefit result. Advertised first-release support still requires its applicable functional acceptance checks.

## Upstream maintenance workstream

The user approved automated upstream maintenance on 10 October. Establish provenance and separate review modules in M1. Add the repository update pipeline after the first complete review path passes its gate; it is separate from the core feature task IDs below.

The pipeline checks stable T3 releases daily, prepares a candidate branch, reapplies our changes, runs compatibility checks, and creates or updates one PR per upstream revision. Nightlies are opt-in development candidates; previews are excluded. Conflicts, required source/notice changes, and failed or unavailable checks remain visible. Maintainer review precedes merge and publication.

Use the actual imported packaging and CI interfaces to write that workstream's task plan after M1. Its required checks are defined in the [validation plan](2026-10-09-review-validation-plan.md#upstream-maintenance-and-installed-update-validation). This planning addition does not start a scheduler or publish a PR.

Installed updates use our verified release artifacts, wait for idle review work, and check client/server compatibility. Prepare database backup and restore before migrations; do not promise binary rollback can reverse schema changes. Route inherited application update controls to our feed, or make installation unavailable until the feed is ready. Provider updates remain a separate operation with capability reassessment.

Do not enable installed automatic updates before their packaging, publisher identity, state recovery, and migration gates pass. An upstream source update is not itself a release of our application.

## File ownership and boundaries

| Planned location | Responsibility |
| --- | --- |
| `product/packages/contracts/src/review/` | Versioned schemas, identifiers, wire input and output |
| `product/apps/server/src/review/` | Engine, persistence, source access, runners, workers, diagnostics, automatic scheduling, security |
| `product/apps/web/src/review/` | Review views and transport client; no execution or evidence decisions |
| `product/apps/web/src/routes/reviews*.tsx` | Review navigation and authenticated settings entry points |
| `product/apps/server/src/review/testkit/` | Synthetic fixtures, deterministic doubles, deferred completions, and fake clock |
| `product/apps/server/src/review/evaluation/` | Case qualification, controlled comparisons, and sanitized results |
| `product/apps/server/src/review/security/pentagi/` (proposed) | External worker compatibility, lifecycle and observation mapping; consume existing targets, budgets, preparation and evidence services |
| `product/docs/user/reviews.md` | User tasks and supported limits |

The task plans assign exact files within these locations. Do not merge engine decisions into a route or React component.

## Shared interfaces

Use Effect Schema as the source of runtime validation and inferred TypeScript types. Wire values must be JSON-compatible.

Identifiers are branded non-empty strings: `ReviewId`, `TaskId`, `SnapshotId`, `FindingId`, `ObservationId`, `ArtifactId`, `ConnectionId`, `ProfileId`, `MonitorId`, and `TargetId`.

Define the following contracts in M1.1. Later tasks extend them only through explicit versioned schemas.

| Type | Exact shape or rule |
| --- | --- |
| `ReviewRole` | `discovery`, `investigation`, `challenge`, `reporting` |
| `ReviewMode` | `automatic` or `detailed` |
| `ReviewInput` | `{ kind: 'committed', baseRef: string, headRef: string }` or `{ kind: 'saved', baseRef: string }` |
| `RequirementRef` | `{ id: string, source: string, revision: string, digest: string, text: string }` |
| `ReviewLimits` | `{ jobMs, taskMs, checkMs, preparationMs, modelRequests, interventionsPerCandidate }`, all positive integers |
| `RouteAssignment` | `{ connectionId: ConnectionId, model: string, options: JsonObject, fallback: RouteAssignmentWithoutFallback \| null }` |
| `RouteAssignmentWithoutFallback` | `{ connectionId: ConnectionId, model: string, options: JsonObject }` |
| `ReviewProfile` | `{ id: ProfileId, version: number, routes: Record<ReviewRole, RouteAssignment>, limits: ReviewLimits }` |
| `CreateReviewInput` | `{ repositoryId: string, mode: ReviewMode, input: ReviewInput, profileId: ProfileId, profileVersion: number, requirements: RequirementRef[], exclusions: string[], limits: ReviewLimits \| null, targetProfileId: string \| null }` |
| `ReviewPrincipal` | `{ id: string, repositories: string[], scopes: ('create' \| 'read' \| 'cancel' \| 'evidence')[] }` |
| `SnapshotFile` | `{ path: string, digest: string, mode: number, kind: 'file' \| 'symlink' }` |
| `SourceSnapshot` | `{ id: SnapshotId, repositoryId: string, baseCommit: string, headCommit: string \| null, files: SnapshotFile[], requirementsDigest: string, configDigest: string, root: string }`; `root` is backend-only |
| `ReviewError` | Tagged error with `{ code: string, message: string, field: string \| null, retry: 'none' \| 'safe' \| 'uncertain' }`; no secret content |
| `ReviewEvent` | `{ reviewId: ReviewId, sequence: number, type: string, payload: JsonObject, at: string }` |
| `ReviewJob` | `{ id: ReviewId, state: ReviewState, input: CreateReviewInput, snapshotId: SnapshotId, baseSnapshotId: SnapshotId, profile: ReviewProfile, cancellationReason: string \| null }` |
| `ReviewState` | Lowercase wire forms of the eight job states in specification section 13 |
| `Candidate` | `{ id: FindingId, type: FindingType, claim: string, conditions: string, expected: string, path: string, line: number, requirementIds: string[], sourceArtifactIds: ArtifactId[] }` |
| `FindingType` | `production_defect`, `test_protection_loss`, `requirement_conflict` |
| `CheckRequest` | `{ taskId: TaskId, snapshotId: SnapshotId, checkId: string, sourceArtifactId: ArtifactId, variantArtifactId: ArtifactId \| null, assertionRequirementIds: string[], profile: 'vitest' \| 'http-access', targetId: TargetId \| null }` |
| `CheckObservation` | `{ id: ObservationId, request: CheckRequest, outcome: 'completed' \| 'setup_failed' \| 'timeout' \| 'cancelled' \| 'interrupted', exitCode: number \| null, resultArtifactId: ArtifactId \| null, environmentDigest: string, truncated: boolean }` |
| `RoleTask` | `{ id: TaskId, reviewId: ReviewId, role: ReviewRole, snapshotId: SnapshotId, route: RouteAssignment, remaining: ReviewLimits, contextArtifactIds: ArtifactId[] }` |
| `RoleArtifact` | The four exact variants below; no worker observation may appear as a model-produced observation |
| `RunnerResult` | `{ status: 'completed' \| 'failed' \| 'cancelled' \| 'uncertain', artifact: RoleArtifact \| null, actualConnectionId: ConnectionId, actualModel: string, usage: JsonObject \| null, remoteStop: 'confirmed' \| 'unknown' }` |

`JsonObject` is a string-keyed object of JSON values. `ReviewState` uses `queued`, `running`, `cancelling`, `completed`, `partial`, `cancelled`, `failed`, and `interrupted`.

Define `RoleArtifact` as the union of:

- `{ role: 'discovery', candidates: Candidate[], reviewedPaths: string[], unreviewedPaths: string[] }`.
- `{ role: 'investigation', findingId: FindingId, requirementIds: string[], sourceArtifactIds: ArtifactId[], checkRequests: CheckRequest[], assumptions: string[], conflicts: string[] }`.
- `{ role: 'challenge', findingId: FindingId, objections: { claim: string, artifactIds: ArtifactId[], observationIds: ObservationId[] }[] }`.
- `{ role: 'reporting', narrative: string, findingIds: FindingId[], observationIds: ObservationId[] }`.

Define `FindingDecision` with `{ findingId: FindingId, type: FindingType, severity: 'critical' | 'high' | 'medium' | 'low' | 'info', evidenceState: string, requirementIds: string[], observationIds: ObservationId[], limitations: string[] }`.

Validate `evidenceState` against the specification's seven states. Require referenced observations to belong to the review and applicable snapshot.

Define `ReviewPageResult` with `{ jobs: ReviewJob[], nextCursor: string | null }`. Public snapshot views omit backend storage paths.

Declare Effect service methods through their owning tasks. All use `Effect.Effect<Result, ReviewError>` unless the task declares a pure function.

`ReviewService.create(input, principal, idempotencyKey)` is the single GUI/API entry point. Resolve mutable references only when the first valid request is accepted.

Models submit candidates and check requests. Models cannot submit `CheckObservation` through the runner result contract.

Null request limits select the saved profile's limits. Explicit limits can only reduce them; higher values require a new authenticated profile version.

M1.1 also defines `makeReviewRig(options)` in the testkit. It supplies isolated stores, registered fixture inputs, deferred runners, and a fake clock.

The rig exposes Promise wrappers for service methods, `events(reviewId)`, `observations(reviewId)`, and `advance(ms)` for deterministic tests.

Provide `fixture(name: string): JsonObject` from a fixed fixture registry and `check(name: string): Promise<JsonObject>` from the rig.

These helpers let plan test assertions name scenarios without duplicating fixture setup. Each owning task defines the named fixture's inputs and observations.

The rig drives the actual subject and collects its outputs. It must not return hard-coded expected decisions in place of executing the subject.

Adapters reserve remaining request capacity before each controllable model call, including tool rounds, repairs, retries, and fallbacks.

Native adapters use observable request and supported turn controls. They report unavailable internal usage and cannot manufacture exact provider-call counts.

Use synthetic credentials and fixture repositories. Test examples in the milestone plans are design examples, not code written in this planning phase.

## Commands and task discipline

All milestone commands run from `product/`, unless stated otherwise. Invoke `pnpm exec vp test run <exact files>` for focused tests.

For a behavioral task: write its failing tests, verify the intended failure, implement the named interface, verify passing behavior, then commit only its files.

Run type checks for changed packages. Do not run recursive repository-wide checks by default; respect imported upstream instructions.

Use `pnpm --filter t3 typecheck`, `pnpm --filter @t3tools/contracts typecheck`, or `pnpm --filter @t3tools/web typecheck` when those packages change.

Live tests must be explicitly selected. Unavailable prerequisites produce an unavailable result; do not relabel skipped tests as live success.

## Specification coverage

| Spec sections | Task owners |
| --- | --- |
| 1–3, product scope and terms | All milestone gates; M1.1 contracts |
| 4–5, architecture and T3 reuse | M1.1, M1.3, M1.6 |
| 5.1, security references, original implementation, and tools | M3.1, M4.1 |
| 5.2, optional PentAGI worker | Worker tasks PG0–PG5; separate acceptance P1–P8 |
| 6, connections and assignments | M1.3, M2.1–M2.3 |
| 7.1–7.5, review workflow | M1.2, M1.5, M1.6 |
| 7.6, automatic feedback | M3.1–M3.3 |
| 7.7, detailed security | M4.1, M4.1b, M4.2; optional worker PG2–PG5 |
| 8, specialist contribution | M3.4, M4.3 |
| 9, evidence and diagnostics | M1.1, M1.5, M3.1, M3.3, M3.4, M4.1b |
| 10, workers and credentials | M1.2–M1.4, M2.3, M4.2 |
| 11–12, GUI and application API | M1.6, M2.3, M3.3, M4.1, M4.2 |
| 13, lifecycle and failures | M1.1, M1.5, M3.2 |
| 14–15, acceptance and evaluation | Validation matrix; M4.3–M4.4 |
| 16–17, delivery and references | This coordinator and linked research |

## Self-review and handoff

The task plans define file ownership, interfaces, behavioral assertions, verification commands, and milestone gates.

The [validation plan](2026-10-09-review-validation-plan.md) maps A1–A21 to task owners and separates functional acceptance from claimed specialist benefit.

The [additional-tool assessment](../../research/2026-10-09-additional-tool-integration-assessment.md) explains first-release adapters and later candidates.

This coordinator is not a completion ledger. Earlier implementation and checks are recorded in their task ledgers; original unchecked examples do not reset finished work. No PentAGI task is complete. This document revision performs no product implementation, dependency installation, runtime test or benchmark.

The owner previously selected scoped subagents, serial writers and independent reviews. Keep task ownership explicit and avoid duplicate work. This request updates the plans only.

Use product `main` and the current execution position above before the historical milestone tasks here. Continue the remaining worker tasks only after their stated prerequisites and the PG0 compatibility decision.

The optional worker's precise model route, operating footprint and runtime controls remain unqualified. No new agents or live actions are dispatched by this plan revision.
