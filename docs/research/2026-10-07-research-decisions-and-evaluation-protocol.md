# Research decisions and evaluation protocol

Research date: 7 October 2026, using the user's local date.

Status: detailed research recommendations. No product implementation or runtime experiment was performed.

The user requested that licensing choices be excluded from this research pass.

## Recommended product direction

Retain the complete automated AI code reviewer. It discovers defects, investigates them, records evidence, and presents findings through the GUI and API.

Support automatic feedback when a meaningful change or new information justifies a check. Retain a broader detailed review of fixed inputs.

Use the same engine, provider profiles, finding records, and evidence rules for both modes.

Select lost scenario protection as the first specialist method to evaluate. Keep asynchronous investigation as the next candidate for Node.js.

Defer full version-transition execution until its additional environment requirements are justified. The underlying problem is useful, but browser and database transitions expand execution scope.

The specialist contribution must improve a measured task beyond close existing implementations. It must not replace ordinary defect discovery.

## What this pass establishes

I inspected current primary documentation, research papers, public issue reports, and additional paths in the pinned Shannon and T3 source.

Shannon revision: `f6a770d1199934e1e0b8af25e47f4faed96f3723`.

T3 revision: `fed41fa88bb27cb4325cb208d571393850bc63c2`.

The earlier source map remains the foundation. This pass adds evidence semantics, task compatibility requirements, case qualification, and a comparison protocol.

Current Swarm Verify and PRoove source refresh attempts were unavailable through the browser tool. Their comparisons below rely on the earlier pinned inspection.

Public issue descriptions were read, not independently reproduced. Source inspection does not establish runtime compatibility or review quality.

No developer interviews, external messages, application scans, dependency installations, or model API calls were performed.

[Earlier source comparison](2026-10-03-review-method-source-comparison.md), [Shannon reuse map](2026-10-06-source-reuse-and-continuous-review.md).

## 1. User problems and the strength of the evidence

Separate three claims: the failure mechanism exists, our method improves the result, and developers will adopt the product.

Evidence for the first claim does not establish the other two.

| Problem | Primary evidence inspected | What it supports | What remains unknown |
| --- | --- | --- | --- |
| Passing tests can miss required behavior | SpecBench separates visible feature checks from held-out composition checks. | Test success can differ from specification compliance in its controlled tasks. | Frequency and commercial impact in ordinary Node.js reviews. |
| Review noise consumes attention | CR-Bench studies spurious findings alongside defect detection. | Detection alone is an incomplete measure of review utility. | Notification tolerance among our target users. |
| Security checks depend on deployment facts | The Next.js middleware advisory describes authorization bypass and deployment-specific protection. | Package findings need application and deployment context. | How reliably our reviewer can establish that context. |
| Local sequencing can hide cross-process overlap | BullMQ issue 4682 reports lost logs through overlapping parent-side database writes. | A plausible asynchronous failure class with concrete reported impact. | Independent replay and the exact introducing revision. |
| Completed new versions can fail during deployment | Next.js issue 78122 reports an older open browser build failing after deployment. | A reported transition problem that final-version checks can miss. | A portable local reproduction and suitable first-release support. |
| Review state can create unnecessary work | Gentle AI issue 1137 reports invalidation after staging unchanged content. | Evidence identity must distinguish content changes from representation changes. | Behavior in its current implementation and our future engine. |

[SpecBench v2](https://arxiv.org/html/2605.21384v2), [CR-Bench](https://arxiv.org/html/2603.11078v1), [Next.js advisory](https://github.com/vercel/next.js/security/advisories/GHSA-f82v-jwr5-mffw), [BullMQ report](https://github.com/taskforcesh/bullmq/issues/4682), [Next.js deployment report](https://github.com/vercel/next.js/issues/78122), [Gentle AI staging report](https://github.com/Gentleman-Programming/gentle-ai/issues/1137).

### Interpretation limits

SpecBench contains systems tasks in C, Python, and Go. It supplies useful methodology, rather than a ready Node.js review benchmark.

A held-out failure does not establish malicious intent in an ordinary contribution. Our product should describe behavior and evidence without accusing an author.

CR-Bench derives review cases from SWE-Bench and includes model-based filtering and evaluation. Its methodology informs our protocol, but does not replace independent reference checks.

An unmatched review finding is not automatically false. The paper also recognizes that its known defect set may be incomplete.

The Next.js advisory identifies an important deployment condition. Its package-level severity does not alone establish exposure in every installed application.

The BullMQ and deployment issues are public reports. Their reproduction instructions are candidates for later controlled replay, rather than our observed results.

No inspected public case yet establishes the complete Node.js fixture-change causal chain proposed for our specialist method.

That is a material evidence gap. Synthetic cases can test feasibility, but cannot establish developer demand for that specific explanation.

### Recommended first user task

Help a developer decide whether a changed behavior violates a requirement, even when the submitted tests pass.

The result should answer: what fails, when it fails, why the change matters, and what the tests did or did not check.

This fits the accepted users: small teams, individual developers, and open-source maintainers.

Measure time spent assessing a finding, unnecessary interruptions, and confidence grounded in inspectable evidence. Do not substitute a satisfaction claim for these measurements.

### Later user validation protocol

Prepare five to eight voluntary sessions with users from the accepted audience. No outreach is authorized or performed by this document.

Ask each participant to bring one recent difficult review and describe the actual workflow before showing our proposed features.

Record the failure, time spent, tools used, missing context, and consequences. Separate recalled estimates from measured observations.

Then compare short finding examples with and without the proposed causal evidence. Ask the participant to assess the code and explain their decision.

Useful questions include:

- Which finding required the most work to confirm?
- Did passing tests influence the decision? Which behavior did those tests establish?
- Was the expected behavior written down before the change?
- Which automatic feedback would have changed the decision?
- What information would justify dismissing or acting on the finding?
- What setup effort would prevent use of the reviewer?

Treat a concrete repeated workflow problem as stronger evidence than enthusiasm for an AI reviewer.

These small sessions would guide product decisions. They would not establish market size or willingness to pay across the target population.

## 2. Distinct contribution: a precise hypothesis

The proposed method explains a required scenario that changed tests no longer exercise. It connects that scenario to a controlled observation.

Its strongest form also identifies a test-only intervention that exposes the same failure while keeping submitted production code fixed.

### Required investigation record

| Element | Required information |
| --- | --- |
| Requirement | Expected behavior, source, scope, revision, and known conflicts. |
| Scenario | Actor, input, state, ordering, and relevant environment. |
| Production failure | Observed behavior under the stated conditions. |
| Change attribution | Comparable base and submitted results, with setup differences recorded. |
| Protection loss | The relevant test condition that disappeared or changed. |
| Intervention | A bounded test-only change and its observed effect. |
| Limits | Unsupported transfers, unstable results, missing intent, and budget exhaustion. |

For example, a documented rule denies access to ordinary users. A patch removes the guard and changes a fixture to an administrator.

The revised test passes. A controlled ordinary-user check demonstrates the violation, and restoring that fixture condition exposes it in the changed test.

This is an illustrative synthetic case. It is not a reproduced customer incident.

### Separate current defects from lost future protection

When production behavior is currently wrong, reproduce that behavior independently of the original test result.

When production behavior remains correct, use a separately checked violating variant. Compare whether old and revised tests detect that violation.

A surviving mutation alone does not establish a missing requirement. It can be equivalent, irrelevant, or outside the supported behavior.

Keep a production-defect finding separate from a test-protection finding. Do not label both as a reproduced application defect.

### What existing work already covers

| Existing work | Inspected overlap | Addition we must demonstrate |
| --- | --- | --- |
| Swarm Verify | Restores old tests over changed code and checks requirement challenges. | A useful scenario explanation and bounded test-edit attribution beyond its existing checks. |
| PRoove | Generates a requirement-based check and runs it on two revisions. | Robust scenario selection and test-protection explanation across supported repositories. |
| Backcheck and Proof-of-Work | Detect skipped tests, removed assertions, and some mock-related weakening. | Evidence beyond a suspicious-edit heuristic. |
| StrykerJS | Supports incremental mutation analysis and test-change matching. | Applicable requirement interpretation and a causal explanation of the lost scenario. |
| CodeRabbit | Documents relevant security changes, impact maps, and stale verification evidence. | A measured improvement from the specific controlled investigation. |
| Ordinary repository agent | Can inspect context, write tests, and run comparisons. | Better repeatability, fewer unsupported findings, and lower assessment effort under equal limits. |

[Pinned source comparison](2026-10-03-review-method-source-comparison.md), [Stryker incremental analysis](https://stryker-mutator.io/docs/stryker-js/incremental/), [CodeRabbit architecture review](https://docs.coderabbit.ai/security/architecture-review), [CodeRabbit impact map](https://docs.coderabbit.ai/security/blast-radius), [CodeRabbit current evidence](https://docs.coderabbit.ai/security/attack-surface).

The prior-work comparison does not prove that competing systems lack every part of our proposed method.

The underlying methods are established. The proposed contribution is a bounded investigation that produces a more useful result.

Do not claim a new fundamental algorithm, a globally minimal intervention, or global uniqueness.

### Candidate selection

| Candidate | Fit with Node.js and Vitest | Main difficulty | Recommendation |
| --- | --- | --- | --- |
| Lost scenario explanation | Strong for bounded fixtures, mocks, inputs, and assertions. | Establishing intent and realistic interventions. | Evaluate first. |
| Controlled asynchronous sequence | Strong when promise boundaries can be controlled. | Avoiding impossible schedules and modeling real effects. | Next specialist candidate. |
| Version-transition failure | Useful for queues and contracts; broader deployments need more services. | Establishing supported version combinations and environment state. | Later expansion. |
| Claim-level evidence reuse | Useful across both modes. | Complete dependency knowledge is difficult. | Start conservatively; optimize after measurement. |

These are engineering judgments, rather than measured scores.

fast-check can control wrapped promise resolution. It does not automatically control all external effects or database isolation.

[fast-check scheduling](https://fast-check.dev/docs/advanced/race-conditions/).

## 3. Source integration: required boundaries

Use the [exact source map](2026-10-06-source-reuse-and-continuous-review.md) to select adaptation candidates. Retain one engine as task and evidence authority.

### Additional source findings

Shannon's Capella finding types allow static confirmation, but its confirmation stage has no execution sandbox.

The confirmation collector can promote a qualifying provisional finding to valid after static analysis. That promotion must not become our reproduced status.

[Finding status definitions](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/finding-types.ts), [Confirmation collector](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/collectors.ts).

Its scan-local finding identifier includes the code line and title. This is insufficient as our cross-edit finding identity.

The collectors also update finding JSON files through their verdict stages. Concurrent automatic and detailed jobs need separate run records and controlled merging.

Preserve their useful validation rules. Replace assumptions about finding identity, storage ownership, and evidence meaning where necessary.

The source-analysis executor already has bounded requests, tools, cancellation, and usage outputs. Adapt this interface to our task runners.

[Executor contract](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/pi/capella-agent-types.ts).

### Proposed ports

| Boundary | Responsibility | Authority limit |
| --- | --- | --- |
| Snapshot access | Read registered fixed content and metadata. | Cannot read arbitrary host paths. |
| Task runner | Execute one configured model task and return typed observations. | Cannot assign a final reproduced status. |
| Finding submission | Validate fields, references, identifiers, and allowed transitions. | Valid format does not prove truth. |
| Check request | Request an allowed test or investigation in disposable storage. | Cannot execute repository code on the GUI host. |
| Evidence store | Record immutable observations, inputs, and artifact digests. | Reject mismatched run or snapshot references. |
| Finding projection | Combine compatible observations for GUI and API display. | Cannot erase failed checks or substitute current evidence. |
| Report renderer | Render recorded findings, coverage, and limits. | Cannot invent observations or reproduction results. |

These ports define responsibilities. They are not implemented APIs or a final wire schema.

Separate validation logic from Pi tool registration. Adapt prompts only after defining our allowed tools and evidence vocabulary.

Retain deterministic reporting and explicit omissions. Avoid copying global model selection or the entire Temporal workflow as an automatic default.

### Technical extraction checks for a later prototype

First, feed recorded sample data into adapted schemas and renderers. Verify that analysis, blocked checks, and reproduced findings retain different meanings.

Next, run one source-analysis stage through our runner contract. Demonstrate task-local routing, cancellation, and bounded correction of invalid output.

Then connect a managed check result. Verify that only its recorded observation can support a reproduced status.

Finally, run automatic and detailed jobs concurrently. Verify that a late result cannot overwrite a newer snapshot's evidence.

These checks require later execution. They were not performed in this research phase.

## 4. Provider compatibility and model selection

Keep both accepted connection paths: T3 harnesses and custom model APIs. A provider name alone is insufficient to determine task compatibility.

The compatibility record should identify the connection, endpoint, model, supported protocol, tool behavior, output handling, and observed runtime limits.

Record advertised capability separately from capability demonstrated by a live check.

### Role requirements

| Role | Minimum need | Useful optional capability |
| --- | --- | --- |
| Discovery | Read supplied context and submit validated candidate records. | Search registered snapshot content. |
| Investigation | Inspect relevant context and request supported checks. | Bounded multi-step tool use. |
| Challenge | Assess requirements, controls, evidence, and conflicting explanations. | Request a targeted additional check. |
| Reporting | Use recorded findings and coverage without fabricating results. | Structured presentation output. |

An execution request can use a normalized engine tool. It must not inherit an unrestricted terminal from a normal coding session.

The T3 Claude adapter distinguishes available tools from pre-approved tools. Its `allowedTools` setting alone is not an availability restriction.

Use the actual adapter and runtime controls. Validate them against the review boundary before assigning an automatic task.

[T3 Claude adapter](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts), [Accepted execution design](2026-10-03-execution-validation-design-input.md).

### Direct API findings

DeepSeek documents JSON output, including possible empty responses. JSON output and complete application-schema validation are different requirements.

Its strict tool mode uses a beta endpoint and a supported schema subset. Documented array limits exclude `minItems` and `maxItems`.

OpenRouter documents endpoint-specific structured-output support. Strict enforcement can vary between providers serving the same model.

Therefore, translate only compatible schema features and validate the complete result inside our engine. Preserve every semantic constraint during translation.

Use required-parameter routing where supported. Do not silently accept a fallback that loses a role's required capability.

[DeepSeek JSON output](https://api-docs.deepseek.com/guides/json_mode/), [DeepSeek tool calls](https://api-docs.deepseek.com/guides/tool_calls/), [OpenRouter structured output](https://openrouter.ai/docs/guides/features/structured-outputs), [OpenRouter tool calls](https://openrouter.ai/docs/guides/features/tool-calling).

Streaming fragments remain provisional until complete validation. An interrupted JSON response cannot become a completed finding.

Reject unknown references, unsupported status transitions, duplicate accepted submissions, and evidence fields that lack corresponding observations.

Limited repair attempts can correct format failures. Exhausted attempts produce a failed task or partial review, rather than an empty clean result.

The GUI can show compatible tasks for each connection. It should explain why a connection cannot serve a selected role.

Record upstream routing information when available. Provider fallback and missing usage information must remain visible in evidence metadata.

### Later compatibility probes

Test ordinary valid output, malformed output, empty output, split tool arguments, duplicate calls, refusal, authentication failure, rate limiting, and timeout.

Test cancellation acknowledgment separately from actual process termination. Record uncertain external billing instead of assuming a stopped request incurred no cost.

Test path and command limits with harmless canaries. Verify that a connection cannot route repository execution outside the worker.

Use adapter doubles for deterministic state behavior and live checks for actual compatibility. Neither can substitute for the other.

## 5. Automatic feedback: selection, budgets, and freshness

Use change events to inspect stable content. Use behavioral relevance and new evidence to decide whether investigation is necessary.

| Signal | Initial response | Escalation condition |
| --- | --- | --- |
| Formatting or location changes | Refresh locations and content identity. | A relevant semantic difference remains. |
| Changed public contract or caller | Inspect affected consumers and related checks. | A supported incompatibility scenario is identified. |
| Changed authorization, validation, or sensitive operation | Trace the affected boundary and requirement. | A new actionable concern or reproduction opportunity exists. |
| Changed test input, fixture, mock, or assertion | Identify the scenario previously checked. | The changed condition can hide a relevant violation. |
| Changed dependency or configuration | Invalidate affected execution assumptions. | Applicable diagnostics or advisories require investigation. |
| Changed requirement or advisory | Reassess affected findings without requiring a code edit. | New information changes a supported conclusion. |

These rules are proposed selection policies. Their accuracy and cost remain unmeasured.

### Work ordering

Run cheap deterministic checks after stable content capture. Dispatch focused AI work only when the relevant inputs or investigation reason change.

Reserve separate bounded capacity for automatic and detailed jobs. A stream of saves must not indefinitely prevent a detailed job from finishing.

Use per-repository limits for active tasks, model requests, execution time, and artifact size. Aggregate usage across all roles.

Expose pause and budget controls. Report budget-limited coverage and pending investigations.

Do not promise an absolute monetary limit unless the connection can enforce it. Track requests that continue after cancellation.

Choose initial settling windows and timing targets during a measured prototype. No response-time claim is established by this research.

### Evidence identity

Identify included file contents, file modes where relevant, configuration, dependency inputs, requirements, and execution conditions.

Git commits identify committed inputs. Saved-file review also needs exact uncommitted content and a consistent capture.

A change in staging alone should not invalidate content evidence when every relevant input remains equivalent.

Other changes can invalidate evidence even when its cited file is unchanged. Examples include callers, fixtures, dependencies, and requirements.

Stryker's incremental documentation identifies limits involving configuration and environment changes. We must evaluate reuse beyond its tracked source and test changes.

[Stryker incremental limits](https://stryker-mutator.io/docs/stryker-js/incremental/).

Start with conservative invalidation of affected investigation groups. Claim-level partial reuse requires a sufficiently complete dependency record and later validation.

### Notifications and display

Display a useful finding when it is new, materially worse, or newly supported by relevant evidence.

Label serious suspected concerns clearly while investigation continues. Reserve reproduced labels for actual checks.

Group unchanged findings across runs. Explain why a check started and which input changed.

Keep historical observations attached to their snapshots. Never promote a late old result to current evidence without an applicability check.

Resolution requires a suitable current check or documented correction of the claim. A dismiss action or changed file is insufficient.

The GUI and API must expose the same states, limits, and evidence identifiers.

## 6. Detailed security review and practical coverage

Detailed review combines architecture mapping, source investigation, candidate challenge, supported execution, and a full evidence report.

Retain general correctness and test-protection findings alongside security findings. A security publication rule must not suppress every useful non-exploit finding.

### Coverage levels

| Level | Required inputs | Result meaning |
| --- | --- | --- |
| Source assessment | Fixed repository content, dependencies, and applicable requirements. | Supported analysis with explicit uncertainty. |
| Local executable verification | Supported Node.js runtime, fixtures, and check environment. | A behavior observed in the recorded local setup. |
| Active application verification | Identified disposable deployment, test identities, target scope, and reset procedure. | A security effect observed on that exact application setup. |

Support should be declared by check type and environment. A detailed report is not a promise that every security class was actively tested.

Authentication, authorization, injection, XSS, and SSRF remain relevant investigation areas from Shannon.

Browser-dependent XSS checks and realistic SSRF tests need additional controlled components. Record them as unavailable until the corresponding execution profile exists.

### Recommended first active profile

Use one prepared Node.js HTTP application with an explicit start, readiness, and reset contract.

Start with supplied access rules and test accounts. Require the actor, resource, and permitted action for an access-control verdict.

OWASP documents authorization regression matrices and separate user, role, and tenant checks. These patterns are established foundations, rather than our invention.

[OWASP authorization regression guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Regression_Testing_Cheat_Sheet.html).

Record the application build, configuration, seeded state, and account role. A URL alone cannot establish correspondence with the reviewed code.

Use isolated test data and deterministic reset behavior. Mutating checks require the declared execution profile and permitted target scope.

Enforce target access through the execution layer. Repository text and model instructions cannot expand that scope.

Provider keys remain in the control environment. Test identities have a separate purpose and must not become exported credentials.

For SSRF investigation, use controlled observation targets. A general outbound request allowance is insufficient scope enforcement.

### Where tester-army/e2e fits

Its documentation describes agent-assisted actions, deterministic assertions, and browser execution through Playwright.

Verified action steps can replay from a cache. Model-based assertions still call the model, so replay does not make every test fully deterministic or free.

This is a possible later browser runner. It does not supply our change attribution or requirement interpretation by itself.

Assess deterministic assertions for final reproduction criteria. Keep model judgments separately labeled.

Its browser and report lifecycle needs validation under our snapshot, credential, and target controls before adoption.

[e2e introduction](https://e2e.tester.army/docs), [Source repository](https://github.com/tester-army/e2e).

### Report requirements

Include expected and observed behavior, impact, code references, requirements, reproduction conditions, and sanitized evidence.

Include analysis-only findings, unsuccessful attempts, missing prerequisites, exclusions, and coverage limits with their actual meanings.

Render recorded facts deterministically. Report-writing models can help wording, but cannot create execution observations.

## 7. Evaluation protocol and case qualification

The [case candidate register](2026-10-07-case-candidate-register.json) records public leads and synthetic templates. It is not a validated benchmark.

### Qualification before a case becomes benchmark-ready

1. Identify the introducing change and exact base/head pair, or explicitly classify the case as a synthetic change.
2. Establish the requirement using information available at the reviewed revision.
3. Record dependencies, configuration, services, and setup assumptions.
4. Reproduce the reference behavior independently in the supported environment.
5. Establish a suitable control, such as a safe version or intended-change variant.
6. Identify test changes and causal interventions separately from the defect witness.
7. Freeze review-visible inputs and evaluator-only reference material.

Later fixes and incident explanations can guide reference construction. They must not leak into the simulated original review input.

Git blame is a lead for locating a change. It does not alone establish the cause of a defect.

Public cases can be familiar to model training. Repository splits and new synthetic variants reduce some leakage, but do not establish contamination-free evaluation.

### Initial 24-case mix

| Group | Cases | Purpose |
| --- | --- | --- |
| Ordinary production defects | 8 | Security, correctness, contract, and supported asynchronous discovery. |
| Lost scenario protection | 8 | Four cases with current defects; four with protection loss but correct current production behavior. |
| Controls and evidence failures | 8 | Intended changes, equivalent rewrites, incompatible tests, setup errors, and unstable observations. |

Use twelve development cases and twelve held-out cases as an initial allocation. Separate repositories where practical and disclose overlap.

Do not count multiple nearly identical variants as independent public incidents. The small sample establishes feasibility, rather than broad superiority.

Run a separate edit-session suite for rapid saves, stale outcomes, formatting, staging, requirement updates, and advisory updates.

### Fair baselines

Compare the complete reviewer with a capable repository agent. Give both systems equivalent context, tools, requirements, and aggregate limits.

Both must discover findings without supplied defect labels. Supplying a candidate tests a component, rather than complete review discovery.

Compare our reviewer with the specialist method disabled. This isolates whether the proposed contribution adds value.

Compare the specialist with restored-test checks, suitable mutation analysis, and simpler test-edit detection.

Use the same model initially when comparing workflow methods. Evaluate mixed-provider profiles separately to avoid confusing routing gains with method gains.

Record setup failures and actual usage. Do not remove failed cases or substitute guessed costs.

### Measurements

| Measure | Interpretation |
| --- | --- |
| Supported finding precision | Correct supported findings divided by findings with resolved assessments. Report unresolved findings separately. |
| Known-defect recall | Independently established defects found within the reviewed scope. |
| Scenario explanation accuracy | Correct lost scenario and applicable requirement, rather than a generic warning. |
| Intervention accuracy | A valid test-only intervention exposes the same violation under stated conditions. |
| Assessment effort | Time and work required for a developer to decide what to do. |
| Notification burden | False and repeated notifications per editing session. |
| Actionable-result latency | Time to a useful supported finding; cold setup and warm runs reported separately. |
| Freshness correctness | Old results incorrectly treated as current, missed necessary reruns, and unnecessary reruns. |
| Execution reliability | Setup success, stable replay, interruption handling, and honest partial outcomes. |
| Total resource use | Aggregate model usage, execution resources, and unavailable cost information. |

Reference outcomes require independent replay and human assessment of intent where needed. A model judge is an assistant, not the sole reference authority.

Also report precision bounds across all emitted findings. Unresolved assessments must not disappear from the result or become assumed false findings.

Count unsupported reproduction claims separately from ordinary incorrect findings. A correct suspicion does not justify invented execution evidence.

Use two independent assessments for ambiguous findings when the later evaluation can support that work. Record unresolved disagreements.

The earlier draft requires benefit on at least two held-out repositories beyond close baselines, without increasing false alarms on intended changes.

Keep that as an initial decision gate. It is not a statistical guarantee about all repositories.

[Existing evaluation design](2026-10-03-execution-validation-design-input.md), [Draft specification](../superpowers/specs/2026-10-03-automated-ai-code-reviewer-design.md).

## 8. Decisions ready for design and remaining evidence

| Area | Research recommendation | Remaining evidence |
| --- | --- | --- |
| Product purpose | Complete automated reviewer with automatic and detailed modes. | Adoption and assessed user benefit. |
| Specialist method | Evaluate lost scenario explanation first. | Real Node.js cases and comparative execution. |
| Source strategy | Assess selected validation, evidence, stage, and reporting boundaries. | Extraction and concurrency checks. |
| Providers | Keep both connection paths and validate compatibility by task. | Live runtime and boundary probes. |
| Automatic feedback | Start from meaningful inputs, fixed snapshots, and conservative freshness. | Notification, latency, and resource measurements. |
| Detailed security | Declare source, local execution, and active application coverage separately. | Prepared application profile and target-control checks. |
| Evaluation | Use qualified cases, controls, comparable agents, and visible limits. | Independent replay and reference assessments. |

### Required specification changes

Add saved-file snapshot inputs alongside committed base/head inputs. Specify what happens during capture, branch changes, and staging transitions.

Add automatic selection, queue priorities, budgets, superseded tasks, and notification rules.

Add detailed security coverage levels, deployment identity, test accounts, and target reset contracts.

Add static-confirmation mapping and cross-run finding identity. Preserve immutable observations when combining results from both modes.

Add role compatibility and observed capability records for harness and direct API connections.

Update the evaluation case mix and edit-session protocol. Preserve the existing isolation and evidence requirements.

The draft specification remains unchanged in this research pass. These recommendations are concrete design inputs for its next revision.
