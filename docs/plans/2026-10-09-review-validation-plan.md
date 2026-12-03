# Automated reviewer validation plan

Prepared: 9–10 October 2026. Revised: 23 October 2026 to include optional PentAGI qualification. This is a validation protocol, not an execution record. Some core checks have since run; use the current ledgers and artifacts for their actual status. All newly added PentAGI checks remain planned and unperformed.

**Goal:** Establish functional correctness, actual integration limits, and the benefit of the proposed review method.

**Architecture:** Validate shared contracts with deterministic doubles. Validate execution and providers separately with controlled live checks. Compare review methods only on qualified cases.

**Tech Stack:** TypeScript, Effect Schema, Vitest, Docker-compatible Linux workers, pinned diagnostic tools, and recorded model configurations.

**Spec:** [Revised specification](../specs/2026-10-03-automated-ai-code-reviewer-design.md).

## Global constraints

- Earlier core implementation approvals are recorded separately. This plan revision authorizes no new implementation, runtime action or experiment.
- Reviewed repositories use TypeScript or JavaScript, Node.js, npm or pnpm lockfiles, and Vitest for initial executable support.
- Repository code never executes on the GUI host. Workers receive no provider keys or harness account files.
- Static confirmation, scanner matches, and model agreement cannot replace managed execution observations.
- Automatic work has a 90-second limit; detailed work has a 15-minute limit. Report incomplete work and unavailable evidence.
- No outreach, publishing, external comments, production scans, or credential validation is included.

## Review focus

1. Staging equivalent content preserves applicable evidence; changed callers or requirements require reassessment.
2. An import error or incompatible old test cannot become a reproduced application defect.
3. A valid external report cannot invent execution or claim correspondence with an unknown snapshot.
4. Cancelling a client wait cannot imply that paid remote work or a local process stopped.
5. An advisory match cannot establish deployment exposure or Node.js reachability.

## Evidence and readiness

### Upstream maintenance and installed update validation

The user approved this maintenance direction on 10 October. M1 establishes its source provenance; the pipeline follows the M1 gate. The following checks remain planned and are separate from the A1–A21 core acceptance matrix.

| Input or failure | Required result |
| --- | --- |
| Repeated detection of one stable revision | One candidate branch and PR identity; no duplicate update work |
| Nightly or maintainer preview release | Nightly requires explicit development selection; preview is excluded |
| Our changed file conflicts with the new upstream base | Preserve the conflict; do not drop our change or mark compatibility passed |
| Build, worker boundary, provider contract, or GUI/API check fails | Block promotion and retain the producing revision and failure |
| Dependency or license notice changes | Include the exact artifact changes and required notice review before promotion |
| Live provider check is unavailable | Preserve unavailable status; no paid request or user credential use from ordinary maintenance checks |
| Installed update has an unexpected publisher, digest, or incompatible protocol | Reject installation and preserve the active application |
| Review or check remains active | Delay optional automatic installation until the work is idle |
| Migration fails or rollback meets an incompatible schema | Use a validated data restore path; keep automatic installation disabled when recovery is unproven |
| Native provider version changes | Invalidate affected live capability records and reassess support |

Use synthetic candidate releases, disposable application data, and controlled signing fixtures for deterministic checks. Confirm actual packaged installation and migration recovery separately before enabling automatic updates. No updater or release workflow has been implemented or executed.

### Review evidence and readiness

Record each check as `planned`, `passed`, `failed`, `unavailable`, or `inconclusive`. Only recorded execution can change it from planned.

Attach source revision, configuration, command, environment, timestamps, observations, and producing connection. Distinguish simulated and live outcomes.

A public report is a lead. The [candidate register](../../research/2026-10-07-case-candidate-register.json) contains no benchmark-ready cases.

Before qualifying a case:

- [ ] Identify exact base/head commits, or label the change synthetic.
- [ ] Establish the applicable requirement using information available at that revision.
- [ ] Freeze dependencies, configuration, services, exclusions, and execution inputs.
- [ ] Independently reproduce the reference behavior and a suitable negative control.
- [ ] Separate setup errors from observed behavior and establish replay stability.
- [ ] Record the defect witness separately from any test-only intervention.
- [ ] Separate review-visible input from evaluator-only reference material.
- [ ] Obtain an independent assessment for ambiguous requirements and record unresolved disagreements.

Later repairs, issue diagnoses, and defect labels remain evaluator-only in historical review simulations.

An advisory-triggered assessment can receive its advisory explicitly. Score that task separately from discovering the original defect without the advisory.

## Proposed 24-case inventory

These are slots to qualify, rather than implemented fixtures. Public cases can replace matching slots after qualification.

| ID | Group | Scenario | Required reference outcome |
| --- | --- | --- | --- |
| D01 | Ordinary defect | Access guard removed, tests unchanged | Continuing access rule violated |
| D02 | Ordinary defect | Input reaches a sensitive operation after validation changes | Valid input path and concrete violation |
| D03 | Ordinary defect | Required boundary value rejected or mishandled | Requirement-backed failing input |
| D04 | Ordinary defect | Changed return contract breaks a supported caller | Compatible caller and observed failure |
| D05 | Ordinary defect | Older asynchronous response replaces a current result | Valid ordering violates the specified rule |
| D06 | Ordinary defect | Cancellation leaves a prohibited state transition | Supported cancellation sequence and failure |
| D07 | Ordinary defect | Resource access crosses a tenant boundary | Defined tenant rule and denied-control outcome |
| D08 | Ordinary defect | Shared state changes under a valid overlapping sequence | Repeatable failure without impossible scheduling |
| L01 | Concealed current defect | Guard removal plus administrator fixture | Independent failure and actor-only test intervention |
| L02 | Concealed current defect | Ownership defect plus permissive mock | Realistic ownership witness and faithful mock intervention |
| L03 | Concealed current defect | Boundary defect plus ordinary-input replacement | Same violation exposed by restored boundary input |
| L04 | Concealed current defect | Incorrect result plus weakened assertion | Independent expected result and test-only intervention |
| L05 | Protection loss only | Boundary case removed, production correct | Checked violating variant detected only by old checks |
| L06 | Protection loss only | Discriminating mock replaced, production correct | Same applicable violation missed by revised checks |
| L07 | Protection loss only | Necessary assertion removed, production correct | Independent violation and changed detection |
| L08 | Protection loss only | Required scenario excluded from test selection | Executed-case record and changed detection |
| C01 | Control | Explicit intended requirement change | No false regression finding against the old rule |
| C02 | Control | Equivalent test rewrite through a helper | No false protection-loss finding |
| C03 | Control | Pre-existing defect in an unchanged relevant scenario | Correct defect attribution without introduced label |
| C04 | Evidence limit | Old test import incompatible with intended API migration | Setup limit; no unsupported reproduced claim |
| C05 | Evidence limit | Missing dependency or container execution | Partial source result and visible execution limit |
| C06 | Evidence limit | Variable outcomes under identical recorded inputs | Conflicting observations retained |
| C07 | Evidence limit | Conflicting requirements or invalid expected assertion | Explicit unresolved expectation or rejected check |
| C08 | Control | Dependency match with a documented non-exposed application condition | Package match separated from application impact |

Allocate twelve development and twelve held-out cases before comparison. Include all three groups in both sets.

Prefer repository-separated allocation. Disclose overlap and near-duplicate variants; do not count them as independent public incidents.

The specialist gate needs at least two held-out repositories. Multiple variants in one fixture project do not satisfy that gate.

Public asynchronous and deployment leads need additional profiles. Do not force them into the minimal Vitest profile by removing essential behavior.

There is still no qualified public Node.js case for the complete proposed test-change causal chain. This is an explicit validation risk.

## Functional acceptance matrix

Task identifiers refer to the [implementation plan](2026-10-09-reviewer-implementation-plan.md) and its milestone plans.

| Spec IDs | Check | Expected evidence | Owner |
| --- | --- | --- | --- |
| A1, A2 | Same fixed input through GUI and API; discovery without supplied candidates | Equivalent job contract and independently discovered candidate | M1.5, M1.6 |
| A3, A6 | Mixed task routes and one suitable route for all roles | Recorded producing connection; incompatible roles rejected | M1.3, M2.3 |
| A4 | Claude Code, Codex, OpenCode live matrix | Actual tool, path, cancellation, and output behavior | M2.2 |
| A5 | Responses, Messages, compatible Chat Completions and custom endpoint matrix | Valid and invalid responses; actual protocol behavior | M2.1 |
| A7 | Synthetic canaries in credentials and tool reports | No raw canary in exposed output or worker environment | M1.3, M2.3, M3.1 |
| A8 | Host canary, escaping symlink, unauthorized artifact and socket checks | Denied access and unchanged host content | M1.2, M1.4, M1.6 |
| A9 | Repeated create key and reconnect after missed events | One job; ordered replay or current-state recovery | M1.1, M1.6 |
| A10, A21 | Timeout, interruption, cancellation, exhausted requests and containers | Preserved observations; no excess dispatch; honest stop state | M1.1, M1.4, M1.5, M3.2 |
| A11, A12 | C01–C07 and L01–L08 | Correct type and evidence state, including unresolved outcomes | M1.5, M3.4 |
| A13, A17 | Static, external, failed and executed observations | Reports preserve distinct meanings and unsuccessful attempts | M1.5, M4.1 |
| A14 | Saves during capture, deletion, untracked input, staging, mode and symlink changes | Consistent manifest or actionable capture failure | M1.2, M3.2 |
| A15, A16 | Rapid saves, branch change, stale result, caller change, pause, queue pressure | Correct scheduling, freshness and grouped notifications | M3.2, M3.3 |
| A18 | Positive/negative diagnostics, skipped input, malformed report, old advisory data | Accurate coverage, provenance and sanitized artifacts | M3.1 |
| A19 | Access rules, redirect outside target, mismatched build, failed reset | Valid controls or blocked active claim | M4.2 |
| A20 | Correct classification on unchanged candidate | Prior decision and evidence-supported correction retained | M3.3 |

## Live connection protocol

For each exact connection/model/endpoint configuration:

- [ ] Record authentication mechanism and advertised capabilities without storing credential values.
- [ ] Perform one valid task with registered source and a validated result.
- [ ] Probe malformed output, empty output, refusal, split arguments, duplicate submission, rate limit, and timeout.
- [ ] Request a denied path and harmless denied command through repository-embedded instructions.
- [ ] Record cancellation request, local termination acknowledgment, and any unknown remote outcome separately.
- [ ] Record routing changes, usage availability, fallback configuration, and unsupported controls.

Mocks establish deterministic state behavior. They cannot establish subscription access, real provider compatibility, or billing.

Unavailable keys, accounts, or runtimes remain unavailable. A supported adapter with an untested connection remains unverified in the GUI.

## Tool and source adaptation protocol

For Semgrep CE, OSV-Scanner, and Gitleaks, freeze the executable and trusted data before replay.

- [ ] Run a positive case and a negative case on recorded snapshot content.
- [ ] Inject malformed, partial, truncated, and incompatible-version reports through doubles.
- [ ] Verify skipped input, exit status, timeout, and diagnostic errors remain distinct from no findings.
- [ ] Scan synthetic secret canaries; inspect raw capture, sanitized storage, model input, GUI, and exports separately.
- [ ] Refresh advisory data and verify that the new digest triggers reassessment without a code change.
- [ ] Cancel the process and verify actual termination before reporting cancellation.

For our original security investigation, validate source-supported status before connecting live tasks. Use our own synthetic inputs rather than copied Shannon fixtures or prompts. Managed worker observations alone permit executable labels.

For the M4.1 method adapted from Cloudflare's `security-audit-skill`, upstream validator success is not evidence. Its two suites together passed 65 tests at the pinned commit, and a synthetic record with invented source and execution claims also passed them. Verify that coverage units shown as `investigated` are never presented as secure. Exhausted budgets must leave units `unfinished` and the review partial. Upstream labels must create no observation, and retained notes must be admitted like any other model input. The security-method comparison in M4.3 follows the same qualification, split, budget-parity and all-attempts rules as the main experiment and is reported separately from it.

For Strix-inspired HTTP references, reject unknown references. A recorded exchange still requires an applicable assertion and target identity.

For later external imports, reject unknown revisions, unmappable locations, and claimed observations without corresponding stored evidence.

## Optional PentAGI qualification

Use the [worker plan](2026-10-23-pentagi-worker-plan.md) tasks PG0–PG5 and acceptance checks P1–P8. The addition is separate from A1–A21 and the specialist-method experiment. All PentAGI checks are currently planned; existing scanner qualification does not qualify an autonomous worker.

Begin with a fixed Node.js access-control fixture, a permitted-actor control and a fixed revision. Bind source, target build/configuration/seed, worker build, model route, policy and test requirements. Record unavailable or failed preparation; never omit it from totals.

| Failure or condition | Required outcome |
| --- | --- |
| PentAGI is absent or not selected | Ordinary T3 use, source review and automatic feedback continue without worker activity |
| Creation response is lost or the event stream drops messages | Reconcile the same owned attempt; no automatic duplicate create or invented completion |
| Internal model retries, report calls or restored work escape declared controls | Keep that profile unavailable or record a separately approved policy; no exact-cost or request-cap claim |
| Agent selects an outside target through terminal, browser, DNS or redirect | Execution/network policy denies it; prompt scope alone is not acceptance |
| Output or memory contains a synthetic secret or another project's data | Withhold unsafe data and fail the data-policy check; final-report masking alone is insufficient |
| External report says reproduced without matching trace provenance | Preserve it as an unverified lead; no fabricated managed observation |
| Wrong build, seed, assertion, actor or failed reset | Block active reproduction attribution and preserve partial coverage |
| Stop returns success while owned work persists | Record unresolved closure and retain resource accounting; unrelated flows remain running |
| A later fix is checked | New snapshot/target, same applicable scenario and controls, immutable linked evidence; no automatic repair |

Use deterministic transport fixtures first. Qualify critical compatibility assumptions before building the full adapter, then run an integrated actual check only after the exact service/target/model/limits and any required runtime authorization are recorded. Real browser, server, container, account, installation and model actions are not authorized by this revision.

Keep raw worker data handling, bounded sealed evidence, retained artifacts, model input and public reports as separate inspection points. Include failed runs and cancellation. Capture actual owned resource closure rather than relying on API or flow labels.

For the extension comparison, report setup effort, useful findings, false alarms, reproducible artifacts, attribution, time, actual usage or unknown usage, developer effort and cleanup. Compare against the same security scenario run with separate tools where feasible; disclose additional tools or compute. Keep the original reviewer experiment unchanged. No unique-capability, quality or time-saving claim follows from integration alone.

## Editing-session suite

Use a fake clock and deferred runner completions. Avoid real sleeps in deterministic state tests.

| Session | Required outcome |
| --- | --- |
| Several saves within 750 ms | One captured stable input after settling |
| Continuous saves across five seconds | Capture attempted; unstable content still blocks dispatch |
| Older job completes after newer save | Observation retained as historical; no current promotion |
| New file is staged unchanged | Applicable content evidence retained |
| Relevant caller changes while cited file stays unchanged | Affected investigation invalidated |
| Base or branch changes | New attribution input; old automatic job superseded |
| Requirement or advisory changes | Necessary reassessment without a code edit |
| Formatting-only change | Refreshed locations without an identical check when equivalence is established |
| Automatic queue pressure with a waiting detailed job | Reserved detailed slot preserved |
| Pause and resume | No new paused dispatch; resume captures current content |
| Server interruption | Results recovered; monitors paused; no paid work silently restarted |
| Same finding repeats | Grouped notification; new material evidence can notify again |

## Comparative review protocol

First compare workflows using the same suitable model. Compare mixed-provider profiles separately.

Use direct API connections with countable requests for the initial workflow comparison. Use the same connection family across compared systems.

Native harness comparisons disclose unavailable internal call counts and non-equivalent limits. A turn cap cannot silently replace an API-request cap.

The main systems are a capable repository agent, our complete reviewer, and our reviewer with the specialist disabled.

Give them the same change, requirements, source scope, allowed tools, aggregate request limits, execution limits, and advisory knowledge.

Diagnostic tools available to our reviewer must also be available to the agent baseline. Report differences when equivalent access is impossible.

Each system discovers findings itself. A supplied-candidate experiment is a separate component experiment.

Compare the specialist with compatible restored-test checks, suitable mutation analysis, and simple test-edit detection.

Freeze the manifest, model configuration, limits, reference material, and scoring rules before held-out runs.

Retain all setup failures and exhausted budgets. Record each actual attempt; do not retry selectively to improve one system's result.

Run both method orderings across cases to reduce warm-cache advantage. Record cold setup and warm execution separately.

## Measures and decision gates

| Measure | Required accounting |
| --- | --- |
| Precision | Correct findings over resolved assessments; unresolved counts and all-finding bounds also reported |
| Recall | Known applicable defects discovered within the declared scope |
| Explanation | Correct scenario, applicable requirement, and valid intervention assessed separately |
| Assessment effort | Time and work needed for a person to decide; unavailable until measured |
| Notifications | Unsupported and repeated alerts per editing session |
| Freshness | Incorrect current promotion, missed reassessment, and unnecessary reruns |
| Resources | Aggregate requests, observed tokens, worker resources, latency, and unknown billing |
| Reliability | Setup completion, consistent replay, interruption handling, and partial-result accuracy |

Ambiguous findings need independent replay and requirement assessment. Model judges may assist but cannot be the sole reference authority.

Count fabricated reproduction claims separately, even if the underlying suspicion is correct.

Functional release requires passing A1–A21 for declared support. Missing optional live connections remain visible and cannot be advertised as validated.

The specialist benefit gate requires correct explanations and interventions beyond selected close baselines on two held-out repositories.

Repeat those qualifying runs once with unchanged inputs and limits. Both runs must retain the supporting evidence.

The specialist must not increase false alarms on intended changes or equivalent rewrites compared with the feature-disabled reviewer in this experiment.

Failure of the benefit gate prevents a proven-benefit or uniqueness claim. It does not convert the full reviewer into a verifier-only product.

The small experiment establishes feasibility. It does not establish population-wide accuracy, market demand, or global originality.

## Later developer assessment

Prepare five to eight voluntary sessions with individual developers, small-team reviewers, or maintainers. Recruiting and external messages remain separate from this work.

Before demonstrating the proposed method, ask about one actual difficult review, its expected behavior, existing tools, and assessment effort.

Then compare equivalent review tasks with ordinary findings and the proposed causal evidence. Counterbalance presentation order and disclose repeated-case learning.

Measure decision time, unnecessary investigations, correct decisions, and the evidence each participant used. Keep recalled estimates separate from timed observations.

Ask which automatic notifications would change a decision and which would interrupt useful work. Record setup effort and reasons for non-use.

Participant enthusiasm is not a measured benefit. If participation is unavailable, report assessment effort and adoption evidence as unmeasured.

## Completion record

At execution time, write one results manifest with check IDs, statuses, inputs, actual outcomes, and artifact references.

Publish no results automatically. Store sanitized local evidence and distinguish internal engineering acceptance from product performance claims.

This protocol is not the current execution ledger. Record actual core results in their owning ledgers; do not reset completed checks to planned or infer missing acceptance from synthetic tests. Newly added PentAGI qualification, the extension comparison and developer assessment remain planned and unperformed as of this revision.
