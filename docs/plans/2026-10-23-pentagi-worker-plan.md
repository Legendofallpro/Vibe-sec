# Optional PentAGI Deep Security Worker Plan

Date: 23 October 2026.

Status: included at the owner's request. Planning only. No PentAGI integration, installation, model call, container, target test or capability activation has been performed by this revision. Existing product implementation remains paused.

Status on 7 November 2026: PG1–PG3 and part of PG4 (setting, startup wiring, lead hand-off, read API) merged in product PR #26 as a preview, off by default. PG0 is not recorded, so the wire shapes are unverified assumptions. Attempts are in memory only, `ExecutionCapacity` is not wired, and PG4's GUI/API work and PG5 remain. P1–P8 are all unchecked. Do not enable the worker until PG0 and M4.2 exist.

**Goal:** Make deep security testing part of the T3-based coding and review workflow. Reuse PentAGI's investigation tools while Vibe-sec retains review decisions, evidence, scope and resource ownership.

**Prerequisites:** [Product coordinator](2026-10-09-reviewer-implementation-plan.md), [product specification](../specs/2026-10-03-automated-ai-code-reviewer-design.md), [M4 target and evidence work](2026-10-09-m4-security-evaluation-plan.md), and [validation protocol](2026-10-09-review-validation-plan.md).

## Product workflow

1. A developer changes a Node.js or TypeScript application through the existing T3 workflow.
2. Vibe-sec reviews the captured change. Source analysis and scanners can produce leads without starting active testing.
3. The developer selects a deep security check and an eligible disposable target. The interface shows scope, prerequisites, model route, limits and unavailable controls before starting.
4. The existing target service prepares the application from that snapshot, records its build/configuration/seed, and establishes permitted endpoints and test actors.
5. Vibe-sec admits one PentAGI attempt. PentAGI investigates the selected security question inside the allowed environment.
6. Progress, observations and artifacts return to the existing review views. Investigation and challenge assess the observations; external reports do not automatically become findings.
7. After a developer changes the code, a new snapshot and target can check the same scenario. The report links the two runs and states what the comparison proves. Applying a fix remains a separate user action.

The first profile tests a supplied access-control scenario against one local disposable Node.js HTTP application. A positive case uses an unauthorized test actor; a negative control uses a permitted actor or a fixed build with an explicit expected result. Do not infer that a source line caused an observed failure without matching source and target evidence.

Ordinary T3 coding, source review and automatic feedback must remain usable when PentAGI is absent. Its status is separate from the source review's status. Automatic feedback may recommend deep testing but cannot start it.

## Responsibilities and reuse

| Existing owner | Keep or reuse |
| --- | --- |
| T3 | Provider settings, authenticated harness sessions, model picker, projects, editor, Git and client transports |
| Shared T3 review bridge | Prepared role input, four review tools, normal role output validation and native accounting; finish its existing tasks rather than replace it |
| Vibe-sec engine | Review and finding IDs, snapshots, admission, scheduling, investigation, challenge, decisions, coverage, history and reports |
| M4 target service | Build identity, test actors, readiness, seeded state, reset, endpoint policy and owned target shutdown |
| Preparation and artifact services | Sealed input/output, secret masking, safe field handling, bounded artifacts, digests and retention policy |
| PentAGI | Its selected autonomous security investigation, tool runtime, flow progress and supporting traces |
| New worker adapter | Translate the admitted investigation into a flow; bind IDs; reconcile status; collect observations; coordinate owned cancellation and cleanup |

Use a pinned separately operated PentAGI service first. Do not port its whole Go platform, embed a second dashboard, import its user database, duplicate provider sign-in, replace the review scheduler or let its report writer decide Vibe-sec evidence states. Copying selected source requires a specific later dependency/notice decision.

The adapter is a security worker integration, not another `ReviewRunner` implementation for every role. PentAGI runs its own agent/tool loop. The shared T3 role runner is not assumed to be a drop-in model API for that loop.

## Existing work and delivery order

On 30 October the shared bridge, diagnostics and input preparation merged into product `main` (#27). The M1 gate is still open. No core acceptance or merge gate is waived.

When the owner later resumes implementation:

1. Reconcile actual Git state, existing workers and the bridge ledger. Finish Task 2 with focused checks and independent review, then complete Tasks 3–6 without duplicate workers.
2. Establish the actual M1 acceptance evidence and inspect the current integration state before the already-authorized normal Git integration work. Do not call diagnostics qualification the whole M1 gate.
3. Retain the dependent M2/M3/M4 delivery order in the coordinator. Implement the optional worker after the core path and M4.2's target/evidence prerequisites. This addition does not start M2 or reorder unfinished work by itself.
4. Execute PG0–PG5 serially. Each task has one scoped writer and an independent reviewer. Reuse appropriate existing workers where available; models must be GPT-6 or newer, no Astra, effort at most xhigh. The primary agent owns Git, integration and runtime actions.
5. Commit and normally push coherent tested product checkpoints. Preserve owner files and scratch; never use force pushes, broad cleanup or destructive Git commands. Planning files remain local working documents, outside shipped product source.

## Shared limits and activation rules

- The current detailed-review default remains 15 minutes and 24 observable model requests; a model task remains bounded by its task and remaining job limits. The extension creates no fresh deadline or allowance. The existing 60-second check limit also applies where the work is a check. If a useful investigation needs another profile, propose explicit versioned limits before enabling it; do not quietly stretch the current defaults.
- Reserve the entire active execution footprint before starting. The target and testing sandbox share the existing two-container allowance, with existing CPU, memory and process defaults. Count any additional tool execution service as well. Queue or refuse a footprint that does not fit. Separately document control-service resources; a control container is not permission for hidden repository execution.
- Count observable model calls across all worker agents, retries, failover, summaries and report generation when the route supports enforceable admission. If these are internal and unobservable, show unknown internal requests and cost, reserve controllable dispatches, and require an explicitly accepted native-style policy. Do not claim an exact cap from an outer flow count. No such PentAGI exception is approved by this plan.
- A wall-clock watchdog is necessary but not sufficient: qualify actual task stop, child processes and owned sandbox cleanup. Retain unresolved capacity or quarantine the owned environment under the existing resource policy. Never remove another flow's containers or stop a shared PentAGI service to cancel one review.
- Model and target credentials stay in their existing backend mechanisms. Tool sandboxes receive no provider secrets, harness account files, application authority or Docker socket. The PentAGI control service's required Docker access must be documented and confined to an owned worker environment.
- Enforce allowed target traffic outside model prompts, including terminal, browser, redirects, DNS and alternate address spellings. No public scans, production targets, internet tool downloads or automatic web research are included in the first profile.
- Freeze the tool image and required dependencies before a run. Installation/preparation is separate; the investigation does not grant unrestricted package downloads.
- Prevent cross-project memory retrieval and raw secret retention. Bound what enters the worker, its traces, database and memory as well as what enters Vibe-sec. Output masking at the final report alone is insufficient. If the selected deployment cannot satisfy this data policy, keep the profile unavailable.
- Persist intent and ownership before side effects. A lost creation response, interrupted wait or reconnect never authorizes an automatic duplicate flow. Unknown work stays uncertain until reconciled. Uncontrolled restart continuation or internal retries block qualification unless an explicit, qualified policy handles them.
- Keep output to the existing 1 MiB per-stream bound and explicit artifact limits. Record truncation, omitted files and failed export. Missing required material blocks a reproduced label; a valid JSON response or flow-success status is not proof.

## PG0: Resolve compatibility before building the integration

**Owner:** read-only source/API analysis, a small compatibility decision record and synthetic protocol fixtures. No runtime, installation, accounts or model calls. Do not modify the unfinished bridge task.

**Inputs:** Research inspected PentAGI revision `cffed9485aa1cca70762cd08a57ac62a80406258`. This is a reference candidate, not a qualified image. Resolve source-to-build provenance and exact artifact digests before any runtime check. A version or API change requires rechecking the affected controls.

- [ ] Map the pinned OSS edition's actual create/status/stop/finish/artifact operations. Distinguish documented fields from tested dispatch behavior; do not assume an MCP proposal or Enterprise plugin feature is implemented in OSS.
- [ ] Produce a matrix for target enforcement, total footprint, model route, request/deadline control, internal retries/fallback, restart continuation, output bounds, memory isolation and resource closure. Mark each as demonstrated by source, fixture-tested, runtime-unverified or unsupported.
- [ ] Resolve model routing. First check for a supported way to use the owner's intended existing configuration. T3's OpenCode session and PentAGI's OpenCode Go-compatible model API are different routes. Do not extract subscription tokens, silently create a second credential store or expose the restricted review bridge as a general LLM proxy. If separate API configuration or a small upstream patch is necessary, present the concrete scope and tradeoff before adopting it.
- [ ] Define a replayable target scenario and expected artifacts. Identify an execution/network policy that enforces the declared scope even if the agent chooses arbitrary terminal commands.
- [ ] Inventory service storage and traces. Determine how sealed source, synthetic credentials, output and memory remain bounded and project-scoped, including failed runs and cleanup. Record any gap that needs an upstream change.
- [ ] Review exact dependency and distribution notices before packaging. Earlier research found differing README/LICENSE and NOTICE language; do not infer rights from a badge or copy source now.
- [ ] Independently review the decision. A narrow service adapter proceeds only if it can meet the required controls. If it needs a broad PentAGI fork, a new generic provider gateway, or a weaker data/evidence contract, stop expansion and return the specific decision to the owner. No fallback architecture is silently implemented.

If a critical compatibility assumption cannot be resolved from source and fixtures, prepare the smallest concrete runtime probe and obtain the required authorization before PG1. Do not build the whole adapter and defer a fundamental model-route, data-policy or stop-control question to PG5. Such a probe still depends on an owned synthetic target and explicit runtime scope; none is started by this planning request.

**Deliverable:** compatibility decision and a closed list of qualified assumptions for PG1–PG5. Runtime compatibility remains unverified. No enabled support entry.

## PG1: Define external observations and durable worker ownership

**Proposed ownership:** a versioned external-security contract under `packages/contracts/src/review/`, plus narrow additions to existing review persistence, capability and artifact services. Confirm exact files against current source before assigning the writer; do not create a parallel store or reserve a migration number from this old plan.

- [ ] Define a worker configuration reference and exact runtime/profile identity. Keep control endpoint, credential reference, native settings and host paths backend-only.
- [ ] Bind `reviewId`, `snapshotId`, target ID, build/configuration/seed/policy digests, attempt ID and external flow/task IDs. Persist immutable run intent before create; preserve accepted, uncertain and reconciled ownership separately.
- [ ] Define bounded external observations with upstream tool/trace identity, capture origin, content digest, target identity and capture limits. Separate model prose from observed exchanges and local managed checks. Do not encode an HTTP trace as a Vitest observation or extend evidence labels by assertion.
- [ ] Reuse current errors, public projections, ordered events, idempotence and artifact authorization. API callers cannot assert private bindings, readiness, observations or accepted findings.
- [ ] Test historical records, malformed/oversized output, foreign review/target references, forged capture origin, duplicate/conflicting updates and unavailable profile saves. Observe meaningful failures before implementation, then run focused checks and independent review.

**Deliverable:** reviewed contracts and persistence that later tasks can consume. Saving settings cannot enable an unqualified worker.

## PG2: Implement the owned service lifecycle

**Proposed ownership:** a small adapter under `apps/server/src/review/security/pentagi/` and its focused tests; narrow integration with current admission, target and resource services. Reuse their interfaces rather than building another scheduler.

- [ ] Create a flow only after persisted intent, eligible target identity, model-route validation and resource reservation. Supply only admitted prepared material. Do not pass the owner's checkout, raw keys or arbitrary model-selected endpoint.
- [ ] Record the returned flow identity before exposing it as running. Handle asynchronous preparation failure. On lost response, reconcile the original attempt using a proven identity method or retain uncertain status; never blindly repeat create/input.
- [ ] Use subscriptions for responsiveness and bounded readback for correctness. Reconcile current status and deduplicate by owned IDs; stream gaps do not fabricate completion or a second run.
- [ ] Apply remaining deadline and supported accounting across nested work and reports. Fail closed on unsupported mandatory controls. Do not let an upstream automatic resume or fallback bypass a Vibe-sec admission decision.
- [ ] On cancel, supersession, timeout, restart or failure: close publication admission, stop owned work, collect permitted bounded evidence, release owned resources, and record what actually stopped. Do not call report generation during cancellation if that starts new model work.
- [ ] Test uncertain create, duplicate events, missing stream history, preparation failure, exhausted allowance, process detachment, failed cleanup, unrelated sibling flows and restart recovery. Use external-transport doubles; keep real engine admission, persistence and capacity logic in the tests.

**Deliverable:** one worker lifecycle through existing services, still unavailable for real use. Focused checks, independent review and a normal tested checkpoint.

## PG3: Seal evidence and connect investigation

**Proposed ownership:** observation ingestion/validation beside the adapter, narrow preparation/evidence/investigation integration, and focused tests. Consume PG1 contracts and M4 target references; do not duplicate candidate or report decisions.

- [ ] Collect bounded raw trace material separately from model summaries. Validate content and provenance before retaining or projecting it. Treat remote filenames, URLs, archive members and locations as untrusted; reject escaping paths and unsafe artifact fetches.
- [ ] Seal incoming prose with the review's learned secrets and credential spellings. Withhold secret-bearing identifiers or paths instead of rewriting them into misleading locations. Keep canaries out of worker retention, persisted Vibe-sec artifacts, model input, logs and exports according to PG0's proven data policy.
- [ ] Pass usable external leads into normal investigation and challenge. No automatic finding from a report, successful tool call, or flow status. Unknown snapshot/source attribution stays explicit.
- [ ] Accept active evidence only for the matching target, reset state, assertion and controls, captured through an admitted and qualified path. If trace provenance is insufficient, run the existing managed access check for corroboration or leave the claim unverified; do not trust agent-authored text as capture proof.
- [ ] Preserve partial source and active coverage, excluded inputs, truncated artifacts and failed collection. A later fix uses a new snapshot and target; link the comparison without mutating the old observation. A passing unrelated check cannot resolve the earlier finding.
- [ ] Test a real defect, a negative control, fabricated evidence, mismatched builds, reset failure, secret canaries, malicious artifact references, superseded output and a fixed revision. Run focused checks and an independent review before the checkpoint.

**Deliverable:** external observations reach the current engine through its existing evidence decisions. No live qualification claim.

## PG4: Add the workflow to existing GUI and API views

**Proposed ownership:** existing review setup/settings, status, coverage, evidence/report views, authenticated review API contracts/services and focused UI/API tests. Reuse T3's model picker and provider navigation; no second login or dashboard.

- [ ] Offer explicit deep-security selection with an eligible target and supported worker profile. Show unavailable dependencies, actual model route and accounting limits before dispatch. No opt-in means no PentAGI activity.
- [ ] Show source review and external attempt states separately, including waiting, uncertain start, partial results, cancellation and unresolved cleanup. A selected but failed/incomplete active stage keeps the overall review partial; an unselected optional stage does not. The worker finishing cannot make the source review fully clean or release capacity prematurely.
- [ ] Display mapped evidence, unverified leads and unexamined scope in the existing report. Support an explicit check of a new revision linked to the earlier finding; do not add automatic repairs.
- [ ] Route GUI, application API and any supported agent entry point through the same service method and authorization. Remote clients select registered environment-local profiles; they cannot supply arbitrary target URLs or credential values. Backend endpoints and host paths never enter public DTOs.
- [ ] Cover web, desktop wrapper, local/remote connections and agent/API paths. State mobile support or unavailability explicitly; do not silently promise an unimplemented client. Keep capability decisions on the server.
- [ ] Test the opt-in and unavailable flows, duplicate start, cancel, reconnect, unsafe fields, comparison after a fix and ordinary review without the worker. Run focused checks and independent review. An integrated real-client walkthrough remains separately authorized.

**Deliverable:** a coherent, disabled-until-qualified product workflow rather than an embedded PentAGI dashboard.

## PG5: Qualify the composition and record the result

**Owner:** primary agent for actual runtime actions; scoped workers may prepare synthetic fixtures and opt-in tests. No delegated live accounts, model calls, target actions or server/browser launches.

- [ ] Compose the real engine, adapter, preparation, target, persistence and evidence path with only external transports substituted. Prove ordinary reviews still work without the worker and preserve core acceptance results.
- [ ] Independently review the complete integration at the exact final revision. Recheck all Critical and Important findings after fixes; record inherited verification failures separately. Do not replace a failed package check with a passing claim based on a diagnostic count.
- [ ] Present the concrete runtime qualification: pinned build/image digests, owned service/data locations, allowed synthetic target, exact model route, remaining request/time controls, spending uncertainty, network policy, cleanup and artifact-retention scope. Obtain any necessary installation, runtime and credential authorization. Earlier OpenRouter discussion and the $2 ceiling do not authorize a purchase or an unbounded native run.
- [ ] When authorized, run the fixed fixture set: source regression/control, unauthorized access, permitted/fixed behavior, partial coverage, cancellation with a live sibling, reconnect/restart and the changed fixed revision. Distinguish synthetic transport proof from actual containers and model execution.
- [ ] Run checks P1–P8 below and retain exact artifacts. Enable only the worker/profile/model/target scope supported by them. Missing evidence leaves support unavailable; no special-case bypass or blanket readiness from version detection.
- [ ] Measure the extension separately from the existing 24-case reviewer experiment: useful findings, false alarms, attribution, artifact replay, setup effort, elapsed time, resource use, developer assessment effort and actual cleanup. Compare the manual T3-plus-separate-tools workflow where feasible. Do not claim a time saving or unique capability from component adoption alone.
- [ ] Prepare the normal reviewed integration checkpoint under existing Git authorization. The primary agent verifies current main, required checks and the exact diff before a merge. Preserve draft/acceptance gates; this plan is not evidence that a PR is ready.

## Optional extension acceptance gate

These checks apply only to advertising or enabling PentAGI support. Core A1–A21 remain separate. Record each check with exact source/configuration, fixture, command, observations and status: planned, passed, failed, unavailable or inconclusive.

| ID | Required demonstration |
| --- | --- |
| P1 | The user explicitly selects the worker; ordinary review and T3 coding work when it is absent. GUI/API invoke the same authorized service. |
| P2 | Exact snapshot, target build/configuration/seed, worker version and attempt identities survive reconnect; uncertain create cannot produce an automatic duplicate flow. |
| P3 | Model route, internal retry/restart behavior, time, request controls and every execution resource match the admitted policy; unknown usage/cost is displayed honestly. |
| P4 | Terminal/browser/redirect paths cannot reach outside the permitted synthetic target; control authority and provider credentials are absent from tool sandboxes. |
| P5 | Input, traces, memory, retained artifacts and public output meet the secret and project-isolation policy, including canaries and failed runs. |
| P6 | Reports and tool-success text cannot fabricate findings or execution. Matching controlled evidence can support a finding; wrong target, reset failure and incomplete evidence cannot. |
| P7 | Cancel, timeout and interrupted/restarted work reconcile owned resources and retain uncertainty correctly; unrelated flows survive and capacity is not released on an acknowledgment alone. |
| P8 | A new fixed snapshot rechecks the same applicable scenario with controls and linked immutable evidence; incomplete coverage stays visible and ordinary core review behavior is preserved. |

## Upstream maintenance

Pin PentAGI independently of T3 and our application. Record the exact source/build mapping, API/edition, tool image, model route and policy used for qualification. An upstream release is an update candidate, not an automatic installed dependency change.

Recheck affected lifecycle, network, storage, model/retry and evidence behavior before promoting a worker update. Preserve existing run provenance and migration/rollback requirements. Do not add an update scheduler, pull an image or replace a running service during this planning task.

## Research basis and open assumptions

The [local assessment](../../../.worktrees/vibe-sec-diagnostics/product/.logs/pentagi-fit-research-20261023/assessment.md) and [pinned source/API inspection](../../../.worktrees/vibe-sec-diagnostics/product/.logs/pentagi-fit-research-20261023/upstream-source-analysis.md) distinguish source observations from engineering estimates. They are not runtime qualification. Preserve their historical recommendation; this plan records the owner's subsequent direction.

Primary references: [pinned source](https://github.com/vxcontrol/pentagi/tree/cffed9485aa1cca70762cd08a57ac62a80406258), [service architecture](https://pentagi.com/docs/concepts/architecture/), [provider configuration](https://pentagi.com/docs/configuration/llm-providers/), [agent controls](https://pentagi.com/docs/concepts/agents/), [edition comparison](https://pentagi.com/enterprise/), and [MCP proposal at the inspected revision](https://github.com/vxcontrol/pentagi/blob/cffed9485aa1cca70762cd08a57ac62a80406258/examples/proposals/mcp_client_integration.md).

Open assumptions are deliberately gates: OSS extensibility, actual T3/model reuse, enforced total usage, restart continuation, target confinement, memory isolation and cleanup. If any requires a material architecture or policy change, return the concrete choice instead of implementing around it without review.
