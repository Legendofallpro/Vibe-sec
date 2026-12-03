# Cloudflare security-audit-skill: fit for Vibe-sec

Assessed: 25 October 2026, Asia/Kolkata.

Status: source-based assessment and recommendations. No product implementation, skill installation, task reassignment, model request, container run, or security audit of a target application was performed.

## Recommendation

Use selected Cloudflare methodology to strengthen Vibe-sec's planned M4.1 security investigation. Retain Vibe-sec's engine, provider routes, managed workers, input preparation, evidence decisions, and GUI/API. A whole new harness is unnecessary.

The strongest additions are explicit security context, coverage accounting, targeted investigation instructions, and carefully scoped reuse of prior investigations. These address the earlier memory question: models need a durable account of what they examined, why it matters, and what remains unresolved. A transcript or a growing summary alone does not provide that.

Adoption is promising, but improved vulnerability detection has not been demonstrated in Vibe-sec. Evaluate a small adapted workflow before adopting the complete upstream orchestration.

## Sources and exact scope

- Cloudflare source: `cloudflare/security-audit-skill`, commit [`c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`](https://github.com/cloudflare/security-audit-skill/tree/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8). Downloaded into a temporary directory; inspected the skill, reconnaissance, hunting, validation/reporting, schemas, validators, tests, and relevant attack-domain companions.
- Inspected local integration baseline: `.worktrees/vibe-sec-diagnostics`, branch `codex/t3-provider-review-bridge`, commit `09b2975b67ce47e4c560e6bd78f715aba78822a1`. Despite the directory name, this checkout contains the current bridge and diagnostic integration. During the assessment the branch advanced to `b9f913d58ffb4cd542e721209e722e871a2f9707`; its only changed file adds an opt-in OpenCode control-preflight test. It does not change the production-code comparison, and that live test was not run here.
- Older local comparison: `.worktrees/vibe-sec-m1`, commit `332a2f97ed9c68d0a423c413207e2f22f6ebc1c5`.
- Owner planning inputs: `docs/PROJECT_PLAN.md` updated 24 October, the revised specification, M4 security plan including the 23 October PentAGI addition, and the evaluation collaborator brief.

Local source and planning files were read as they existed. Private remote branches and current runtime qualification were not independently refreshed. The older outer planning checkout at `11e0cca` is not the current product implementation.

## What Cloudflare actually supplies

The public repository contains a portable agent workflow, attack-domain guidance, a findings schema, and dependency-free Node validators. It does not contain Cloudflare's complete fleet vulnerability-discovery service. The [accompanying article](https://blog.cloudflare.com/build-your-own-vulnerability-harness/) describes a larger internal system; its performance observations cannot be attributed to this skill or to Vibe-sec.

The [skill](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/SKILL.md) specifies multiple investigation and verification stages, explicit budgets, output ownership, and sandbox requirements. Those requirements are instructions for a host to implement, rather than an execution sandbox or scheduler supplied by the repository.

The root [MIT license](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/LICENSE) permits modification and redistribution subject to retaining its copyright and permission notice. If material is imported, record the pinned revision and copied/adapted files in Vibe-sec's provenance records and preserve the notice. This is a more straightforward reuse route than the separately restricted Shannon material discussed in existing plans.

## Fit against the current implementation

| Upstream component | Current Vibe-sec evidence | Assessment |
| --- | --- | --- |
| Architecture and authority reconnaissance | Role context currently supplies snapshots, requirements, candidates, observations, and artifacts; no dedicated security architecture/coverage subsystem was found | High-value addition to M4.1 |
| Coverage-led investigation and gap review | Discovery records reviewed/unreviewed paths; a file list does not capture which boundary or security property was examined | Highest-priority structural improvement |
| Investigation guidance selected by domain | Existing provider instructions mainly enforce role, tool, and evidence discipline | Add focused security methodology while preserving these constraints |
| Separate challenge/verification | Pipeline already performs discovery, per-candidate investigation, challenge, evidence decision, and reporting | Strengthen existing stages; avoid duplicating the pipeline |
| Structured records | Typed role outputs, source grants, protected observations, and evidence policy already exist | Borrow useful fields; retain backend evidence authority |
| Prior-run reuse | Durable records exist; M3.3 plans applicability reassessment | Extend existing storage and freshness work, rather than introducing a general memory platform |
| Resource-scoped execution | Managed checks currently accept Vitest; ordinary check containers have network disabled | Reuse supported checks; wider upstream execution examples remain unavailable until corresponding workers are qualified |

Relevant implementation locations in the inspected bridge checkout:

- `product/apps/server/src/review/AutomatedReviewService.ts`: scanner-to-investigation flow, task context grants, candidate grouping, staged review, partial outcomes.
- `product/apps/server/src/review/input/ModelInput.ts`: task context, admitted artifact kinds, input preparation, and controlled projections to models.
- `product/apps/server/src/review/runners/ReviewToolDefinitions.ts`: the four operational tools; check proposals currently select Vitest.
- `product/apps/server/src/review/runners/T3ProviderReviewRunner.ts`: T3 integration, exact route qualifications, and restricted review instructions.
- `product/apps/server/src/review/ManagedEvidence.ts` and `EvidencePolicy.ts`: source/observation ownership and evidence classification.
- `product/apps/server/src/review/diagnostics/DiagnosticService.ts`: managed scanner observations and leads; scanner results do not directly become findings.

The latest source includes diagnostic integration that was absent from the older inspection in this chat. It also includes the shared T3 bridge. Source presence and synthetic coverage do not establish that every live provider, tool image, or execution route is qualified.

## The improvements worth adapting

### 1. Give investigations a source-linked security context

The [reconnaissance instructions](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/RECONNAISSANCE.md) gather architecture, authority, input surfaces, controls, and execution limits before investigation.

For Vibe-sec, the practical output would be a bounded, versioned artifact identifying entry points, protected resources, relevant controls, and supporting source references. Every claim should be marked as an observation, an interpretation, or an unresolved assumption. Grant the relevant portion to investigation and challenge through the existing prepared-input path.

A changed route may depend on unchanged middleware, storage queries, or configuration. Scope selection must retain or explicitly request that supporting source. A richer prompt cannot recover source that the snapshot or authorization boundary does not expose.

### 2. Record security coverage, rather than only files visited

Upstream identifies work by combinations of surface, boundary, subsystem, and attack class. Its [hunting workflow](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/HUNTING.md) records checks and gaps for each assignment.

For example, visiting `GET /documents/:id` is distinct from examining ownership enforcement, tenant-scoped caching, and export behavior. The backend should retain the requested check, producer, source version, evidence references, disposition, and unfinished work. Models propose updates; backend validation owns transitions. A reviewed unit means a recorded investigation occurred, not that the code is proven safe.

Start with an authorization-focused subset. Avoid generating every possible surface-by-class combination or loading the entire ledger into every task. A bounded critic can identify missed units without producing additional vulnerability findings itself.

### 3. Improve the investigation questions

The ordinary attack guidance asks investigators to trace an actual lower-trust input through controls to a meaningful effect. Adapt that into security-specific discovery and challenge instructions. Require the actor, resource, violated rule, preventing controls, necessary conditions, and observed or unresolved result.

Relevant initial companions are [web/authentication](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/WEB-PROTOCOL-AND-AUTH.md), [data isolation](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/DATA-ISOLATION-AND-LIFECYCLE.md), and [resource limits](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/RESOURCE-EXHAUSTION-AND-AVAILABILITY.md). Select them from observed boundaries, not simply language or dependency names. Native-memory and cloud-specific material need not enter the initial Node profile.

The [AI/LLM companion](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/AI-AND-LLM.md) is also useful when evaluating Vibe-sec itself: model output, retrieved material, and persistent memory remain untrusted. A saved model assertion must never become tool policy or authorization.

### 4. Reuse prior work conservatively

Use stable identities for investigation units and root causes. Current `candidateGroups` compares claim text, conditions, path, line, and requirements; it is useful local grouping, but not a durable cross-run root-cause identity.

Attach retained knowledge to source and relevant conditions. Changes in callers, controls, requirements, dependencies, or configuration can invalidate a conclusion even if its cited function is unchanged. Retain previous records as history, queue affected work for reassessment, and keep blocked areas visible. Prior rejection should suppress only an unchanged disproved claim, not the surrounding coverage obligation.

This fits M3.3's freshness work. It should be a later extension of the first working security review, not a prerequisite for demonstrating one.

## Integration constraints

1. **Installing the skill is insufficient.** Direct API runners construct their own requests; they will not automatically read an installed `SKILL.md`. Current native review routes expose four controlled operations, not arbitrary delegation, shell, or audit-directory writes. Integrate selected instructions and typed outputs through the engine.
2. **Do not transplant the orchestration unchanged.** Upstream budgets agent invocations; Vibe-sec bounds controllable model requests and elapsed time. One invocation can consume many requests. Its reconnaissance, hunter, critic, and verifier calls will not automatically fit the existing 90-second/six-request or 15-minute/24-request profiles. Reserve time for verification and report unfinished units honestly. An adapted workflow must not claim full upstream conformance.
3. **Fresh verification is useful, not proof of independence or correctness.** Keep challenge in a separate task/session with relevant source and evidence. Different models can share errors. Additional final-record verification is optional engineering work with a measurable cost; do not add redundant stages before demonstrating benefit.
4. **Keep evidence labels separate.** Upstream uses `confirmed`, `needs_validation`, and `rejected`; Vibe-sec has seven evidence states. There is no safe automatic one-to-one mapping. A source-backed blocked lead may remain source-supported or inconclusive. Failure to reproduce is not disproof. An upstream `confirmed` string cannot create a managed observation.
5. **Treat external records as untrusted input.** The [reporting workflow](https://github.com/cloudflare/security-audit-skill/blob/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8/skills/security-audit/VALIDATION-AND-REPORTING.md) depends on real verification outside its format validators. Import useful trace, blocker, and remediation fields only after validating bindings to Vibe-sec snapshots and observations.
6. **Preserve the execution boundary.** Broader fixture, browser, binary, or HTTP examples are methodology, not implemented Vibe-sec support. Upstream also describes strict scratch-file promotion; its scripts do not supply that sandbox or promotion service. Do not replace existing evidence storage with arbitrary agent-written paths or weaken container controls to emulate the blog's internal harness.
7. **Preserve model-input preparation.** Architecture summaries, coverage notes, prior results, and imported findings can contain secrets or hostile instructions. New artifact kinds must pass explicit admission, sanitization, size, repository, source-version, and task-grant checks in `ModelInput`.

## Verification performed

Executed only the downloaded repository's two standalone validator suites, using local Node `v24.7.0` without installing dependencies:

```sh
node --test skills/security-audit/validate-findings.test.cjs skills/security-audit/validate-coverage-ledger.test.cjs
```

Result: 65 tests passed, zero failures, zero skipped; exit 0. This is not a product runtime or integration test and does not qualify Vibe-sec's required Node runtime.

A separate synthetic probe supplied a nonexistent source path, an invented execution-result sentence, and a fabricated source-only coverage check to the exported validators. Both returned zero validation errors. This is consistent with their contract: they check structure and selected consistency rules, not whether source exists, an execution occurred, the claimed invariant is correct, or a verifier was independent. Retain Vibe-sec's stronger managed-evidence binding rather than treating validator success as security confirmation.

## Suggested next work and team impact

After the current bridge checkpoint and required readiness checks, propose a bounded M4.1 experiment: security-context artifact, authorization-focused coverage units, selected investigation prompts, and a gap review feeding the existing investigate/challenge/report sequence. Start with supported managed Vitest checks; add HTTP access-rule execution through M4.2 when its target lifecycle exists. The optional PentAGI worker remains a separate later execution extension.

Keep the diagnostics contributor's scope. Scanner alerts enrich the investigation but cannot replace independent discovery. Keep the evaluation contributor's scope. Add an adapted-Cloudflare comparison only through an explicit brief update; do not silently expand either teammate's assignment.

Compare the current reviewer, the adapted reviewer, and a capable baseline on identical development inputs, model configurations, tools, aggregate budgets, and access to requirements. If testing the unmodified skill separately, disclose its different execution requirements and count incomplete runs. Do not give any system evaluator-only labels or known fixes. Freeze an evaluation after development tuning.

Useful acceptance cases include:

- A missing ownership check is discovered and reproduced; correct ownership enforcement is a negative control.
- A parallel route omitted during discovery is recorded as a gap and receives bounded follow-up.
- A changed caller or access rule prevents automatic reuse of a prior result.
- A fabricated confirmation with no managed execution remains unconfirmed.
- Budget exhaustion preserves unfinished work rather than creating clean coverage.
- Repository instructions embedded in retained notes cannot alter tool grants or evidence status.

Measure confirmed useful findings, false alarms, missed applicable cases, incomplete checks, reviewer assessment effort, repeated work, elapsed time, and actual model usage. The proposed benefit is better investigation discipline and continuity; it remains a hypothesis until measured.
