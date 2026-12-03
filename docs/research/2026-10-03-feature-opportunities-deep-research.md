# Further research: useful features and distinct review methods

Research date: 3 October 2026.

Status: research proposals. This report does not change the product specification or authorize implementation.

## Recommendation

Keep the complete automated AI code reviewer as the product. It must discover defects, investigate them, and explain the result.

Add useful standard functions where they reduce setup work, repeated review work, or uncertainty.

Research two possible specialist methods first:

1. Explain which required scenario lost test protection, and which test edit caused that loss.
2. Discover and reproduce failures during a change between software versions.

Asynchronous failure checks are a strong additional option for the selected Node.js scope.

Evidence freshness should support all these functions. It has practical value, but weak novelty as a separate feature.

These recommendations concern research priority. They do not expand the accepted first-release scope.

## Product constraints

The initial users are small teams, individual developers, and open-source maintainers.

The first supported code is TypeScript and JavaScript using Node.js. Vitest remains the proposed first execution framework.

The product has a GUI and an application API. Users choose a provider and model for each review task.

Connections include T3 Code agent harnesses and custom model APIs. Both paths remain required.

A harness is software that gives a model tools and manages its work. A model API is a direct model connection.

Examples include Claude Code, Codex, OpenCode, DeepSeek, and OpenRouter. Available capabilities must be checked for each connection.

The pasted concept remains a starting point. The current written specification still awaits approval.

## Research method and limits

This pass examined current product documentation, public issues, research papers, and two additional pinned source files.

The research extends the [earlier landscape](2026-10-03-ai-code-review-landscape.md) and [method comparison](2026-10-03-review-method-source-comparison.md).

Product documents establish advertised capability. They do not establish measured accuracy, reliability, or availability for every account.

Source inspection establishes behavior in the inspected file. It does not establish complete product behavior.

Public bug reports establish reported problems. I did not reproduce these reports or execute the downloaded projects.

Research examples below are proposed checks. They are not results from our product.

No model calls, dependency installations, product implementation, or developer outreach formed part of this research.

No proposed function has established global uniqueness. A useful combination can still overlap earlier work substantially.

## Problems supported by the research

### Review effort and uncertain intent

A recent discourse study examines arguments about review load, lost rationale, and apparently correct AI output.

Its authors explicitly distinguish practitioner arguments from verified practice. They present a theory for further testing, rather than validated causal effects.

This supports research questions about developer effort. It does not prove demand for our product or a specific defect rate.

[Practitioner discourse study](https://arxiv.org/pdf/2607.07980).

### Temporary version combinations

GitLab documents compatibility problems between software components during updates. Its examples include browser code, APIs, background jobs, and database migrations.

Some temporary states can last for hours. The documented deployment order determines which combinations are relevant.

This supports a review question beyond the final code state: does the application work during the update?

[GitLab update compatibility](https://docs.gitlab.com/development/multi_version_compatibility/).

### Event timing and repeated delivery

Stripe documents unordered webhook delivery and possible duplicate events. Application checks must respect those service behaviors.

This gives concrete sources for expected behavior. A reviewer need not invent an arbitrary failure schedule.

[Stripe webhook behavior](https://docs.stripe.com/webhooks).

### Evidence attached to the wrong state

CodeRabbit saves review snapshots against specific head commits and distinguishes the displayed snapshot from the live pull request.

Its documentation also describes stale snapshot handling. Thus, version-bound reviews are already a documented product capability.

[CodeRabbit snapshots and freshness](https://docs.coderabbit.ai/change-stack/snapshots).

Our opportunity must exceed a timestamp or commit badge. It would need reliable handling of individual claims and their dependencies.

## Existing capabilities that constrain uniqueness

| Existing work | Relevant capability | Consequence for our proposal |
| --- | --- | --- |
| [ARCTIC paper](https://arxiv.org/html/2607.29516v1) | Infers intent from agent conversations and metadata. Compares intent with changes. Ranks code regions for human review. | Intent drift and review focus are established research directions. |
| [Qodo cross-repository review](https://docs.qodo.ai/governance/cross-repo-code-review) | Traces impact across connected repositories. Can target a linked branch or PR. | Cross-repository context alone is insufficient differentiation. |
| [Qodo 3.0](https://www.qodo.ai/blog/introducing-qodo-3-0/) | Describes related PR work packages, system impact, and standards for agents. Some functions are research previews. | Grouping related changes and reviewing agent rules already have close matches. |
| [Greptile changelog](https://www.greptile.com/changelog) | Describes memory, model inversion, targeted execution, related repositories, and persistent unresolved findings. | More models, another critic, memory, and executed tests are insufficient novelty claims. |
| [CodeRabbit review commands](https://docs.coderabbit.ai/guides/commands) | Supports incremental review and full review. | Reviewing only new commits is established functionality. |
| [CodeRabbit learnings](https://docs.coderabbit.ai/knowledge-base/learnings) | Stores scoped preferences with management and optional approval. | Editable review memory is useful, but already implemented elsewhere. |
| [Pact deployment matrix](https://docs.pact.io/pact_broker/can_i_deploy) | Checks version compatibility using contract verification and recorded deployments. | A compatibility matrix is not our invention. |
| [Specmatic agent tools](https://docs.specmatic.io/features/specmatic_mcp) | Gives agents contract tests, resilience checks, mocks, and compatibility checks. | A capable general agent can already invoke specialist execution tools. |
| [oasdiff](https://github.com/oasdiff/oasdiff) | Compares OpenAPI specifications and identifies breaking changes. | Reimplementing schema comparison would add little distinct value. |
| [Buf breaking checks](https://buf.build/docs/breaking/) | Checks compatibility at generated-code and wire-format levels. | Compatibility must specify which consumer behavior is protected. |
| [Keploy](https://github.com/keploy/keploy) | Describes captured API flows and dependency mocks for replay. | Recording and replaying behavior are established techniques. |
| [ShipGuard](https://github.com/kapilsharma432001/ShipGuard) | Produces advisory release reviews for migrations, configuration, APIs, and rollback concerns. | A release-risk checklist is already an open-source product direction. |

ARCTIC reports internal evaluations and a progressive rollout. Its results do not establish performance for our users or repositories.

Its drift checks also show why intent should be considered separately from the changed code.

Qodo cross-repository review is documented as beta. Its published description does not establish execution of every relevant deployment state.

Greptile's authoring-model inversion is relevant to our provider design. A different reviewer model does not itself establish independent evidence.

### Additional pinned source inspection

| Project | Revision | Inspected file |
| --- | --- | --- |
| Filip Procházka's Claude Code plugins | `f78fc0008d5004aa9f2abb42425b78e7bdbfeefd` | [Release reviewer](https://github.com/fprochazka/claude-code-plugins/blob/f78fc0008d5004aa9f2abb42425b78e7bdbfeefd/plugins/code-review/agents/review-release.md) |
| Gentle AI | `f4d3f3e817e864f853fe1ac5f4fa54ce07b37e87` | [Review integration contract](https://github.com/Gentleman-Programming/gentle-ai/blob/f4d3f3e817e864f853fe1ac5f4fa54ce07b37e87/docs/review-integration.md) |

The release reviewer covers old consumers, message formats, deployment order, cached data, and rollback. It requires specific affected consumers and explicit uncertainty.

The inspected file defines read-only release assessment. It does not establish a controlled execution method for each reported failure.

Gentle AI documents immutable candidates, bound reviewer inputs, native workflow transitions, refutation, and targeted validation.

Its main-branch documentation can include unreleased behavior. It still establishes close prior design for review state and evidence binding.

These sources substantially weaken any claim that workflow control or release awareness is unique by itself.

## Useful standard functions

These functions make the reviewer easier to use. Each remains subject to scope selection and design review.

Effort estimates are relative engineering judgments. They are not schedules or cost estimates.

| Function | User benefit | Suggested priority | Relative effort |
| --- | --- | --- | --- |
| Repository setup diagnosis | Explains missing runtime, lockfile, test command, services, and unsupported checks. | Early | Medium |
| Relevant code context | Follows callers, changed types, configuration, and tests. Shows source links. | Core | High |
| Clear findings | States the trigger, effect, severity, evidence, and practical limit. Groups duplicate root causes. | Core | Medium |
| Base comparison | Separates newly introduced failures from existing failures and unrelated setup faults. | Core | High |
| Static tool results | Includes selected type, lint, dependency, and security checks without repeating their warnings. | Early, bounded tools | Medium |
| Requirement sources | Records supplied intent and rules. Shows conflicts and source dates. | Core, limited inputs | Medium |
| Review profiles | Saves provider, model, tools, limits, and exclusions for each task. | Core | High |
| Connection diagnosis | Checks tool use, output format, cancellation, credentials, and known connection limits. | Early | Medium |
| Evidence export and replay | Exports the check, inputs, revisions, environment, and result for inspection. | Core, supported checks | Medium |
| Evidence freshness | Shows which code state supports a claim. Requires fresh checks after relevant changes. | Early, conservative rules | High |
| Follow-up review | Compares review runs and avoids repeated unchanged comments. | Later, after local review | High |
| Scoped review memory | Stores accepted rules with source, scope, editing, and removal. | Later | Medium |
| Version-aware API checks | Compares declared contracts. Uses documentation applicable to installed dependency versions. | Later, specialist module | Medium to high |
| Git provider and CI integration | Fits existing PR workflows and build checks. | Later | High |

CodeRabbit already integrates static tools into review. We should select useful Node.js checks rather than reproduce a large tool catalog.

[CodeRabbit tool integration](https://docs.coderabbit.ai/tools).

Several details matter more than another feature name:

- A failed setup must appear as a failed setup, rather than a clean review.
- An unchanged file can participate in a new defect through changed callers, configuration, or data.
- A dismiss button records a user decision. It does not prove that the claim was false or the defect was fixed.
- Review memory must distinguish a team preference from a required behavior.
- A scan of selected paths must show excluded paths and checks that did not run.
- The GUI should show behavior and evidence first. It should make deeper technical detail available when needed.

For provider profiles, expose supported capability and observed limits. Do not assume identical tools across native harnesses and direct API connections.

Record the chosen connection and actual reported model. Expose unavailable cost information instead of supplying a false estimate.

## Candidate A: reproduce failures during version transitions

### User problem

Developers can update a client and server together in one PR. Their new versions can work together while older clients fail.

Queued messages and stored data can also outlive the code that created them.

Thus, a review of the final new version can miss a relevant temporary state.

### Proposed function

Find changed boundaries between components. Examples include API payloads, queue messages, persisted objects, and database queries.

Establish which old versions and states must remain supported. Use repository release information or an explicit user declaration.

Select relevant version combinations. Construct a focused executable check and attach a failure witness.

A witness is the exact input and result that demonstrate the reported failure.

For one client and service, possible combinations include:

| Client | Service | Purpose |
| --- | --- | --- |
| Old | Old | Control for previously working behavior |
| Old | New | Check clients that remain active after the service changes |
| New | Old | Check the opposite deployment order, when that order is supported |
| New | New | Check the completed update |

These combinations are selected from deployment facts. Some applications do not support every combination.

The base commit is not necessarily the deployed version. A support window can include several older releases.

Missing deployment facts must remain explicit. An inferred rollout is insufficient for a definite production-defect claim.

### Illustrative scenario

An API replaces a stored status value with a new value. The updated client and service both recognize it.

An older queued job still contains the previous value. The new worker rejects that job before completing it.

The reviewer would report the old payload, new consumer, applicable requirement, and controlled failure.

It would also show the completed-version check. This explains why an ordinary new-version test missed the problem.

### Prior work and remaining opportunity

Pact already checks compatible versions. Specmatic supplies executable contract and resilience tools. Release-review prompts already describe old/new interleavings.

The narrower opportunity is automatic discovery of a relevant transition from a PR, followed by a requirement-grounded witness and cause explanation.

The method must distinguish a supported transition from an arbitrary combination that the application never permits.

Useful targets include behavior that schema checks alone do not settle, such as stored states, retries, and changed default semantics.

This is a proposed integration and investigation contribution. It is not a new compatibility principle.

### Scope and feasibility

Start research with one Node.js boundary, such as a queue message or JSON API. Full distributed deployment simulation is much larger.

Database transitions need additional services and state fixtures. Browser build transitions need production builds and browser execution.

Both exceed the current minimal Vitest execution scope and require separate design decisions.

### Evaluation

Compare a capable repository agent, a release-review prompt, and applicable contract tools with equal information and execution budgets.

Include intended breaking changes, safe staged changes, unsupported version combinations, and failures only present during transitions.

Measure valid transition failures found, false alarms, witness replay, setup effort, review time, and investigation cost.

Novelty confidence: low to medium. Problem evidence: strong. First-release expansion cost: high beyond one bounded boundary.

## Candidate B: explain lost test protection

### User problem

A source change introduces incorrect behavior. A simultaneous fixture or mock change stops the test from exercising that behavior.

Test counts and assertion text can remain unchanged.

### Proposed function

Keep the previously selected investigation method. Connect the required scenario, source change, test edit, and observed failure.

Find a small test-only intervention that exposes the same problem. Keep the submitted production code fixed during that comparison.

Also distinguish protection loss from an existing production defect. A weaker test can reduce future defect detection without breaking the current code.

For that case, use a separately established violating variant. Show that the old check detects it while the revised check does not.

### Prior work and remaining opportunity

Swarm Verify already restores old tests and challenges requirements. Backcheck and Proof-of-Work already inspect test weakening.

StrykerJS provides incremental mutation testing. PRoove already demonstrates requirement-based checks across revisions.

The candidate contribution remains a complete causal explanation of the specific lost scenario and responsible test edit.

The [pinned source comparison](2026-10-03-review-method-source-comparison.md) contains the supporting implementation links and limitations.

### Evaluation

Compare the proposed explanation with existing detectors, targeted mutation checks, restored-test checks, and a capable agent.

Include fixture-only weakening, mocks that hide behavior, correct test rewrites, and intentionally changed requirements.

Measure correct scenario explanation and intervention, alongside detection and false alarms.

Novelty confidence: low to medium. Product fit: strong. This remains a research candidate already present in the draft design.

## Candidate C: reproduce asynchronous failure sequences

### User problem

The same function can succeed in one execution order and fail in another.

Examples include duplicate writes, stale responses, cancellation after a side effect, and overlapping updates.

An immediate mock response can hide the relevant order. Repeating a test many times can still miss it.

### Proposed function

Identify changed asynchronous boundaries and relevant behavior rules. Generate a bounded sequence of events and controlled completion order.

Examples include repeated delivery, reversed responses, timeout followed by success, and two requests that both observe the same initial state.

Retain the event sequence, inputs, state, and execution result with each finding.

Use an applicable rule for the expected result. For example, a documented duplicate-delivery contract can justify checking repeated events.

### Illustrative scenario

Two requests check whether an operation exists. Both receive an empty result before either creates it.

Both then create the operation. A sequential test passes, but the controlled overlap produces two operations.

The reviewer must establish the required uniqueness rule before reporting the duplicate as a defect.

### Prior work and remaining opportunity

fast-check already provides property tests and controlled scheduling for asynchronous JavaScript.

Its scheduler controls wrapped promise resolution. It does not automatically control all external systems or every effect in the original operation.

[fast-check race condition tools](https://fast-check.dev/docs/advanced/race-conditions/).

The possible contribution is selecting an appropriate schedule from a PR, grounding the expected result, and producing a realistic witness.

The scheduler itself is established work. A model can also write these tests through a general agent.

### Scope and feasibility

This fits Node.js and Vitest better than full deployment simulation. However, realistic boundaries and fixtures still require substantial engineering.

Changing a test clock is insufficient to reproduce every concurrency defect. External database isolation may require a real local database.

Node.js also documents event-loop blocking risks. BullMQ documents stalled work when a worker cannot maintain its progress signal.

These are useful investigation triggers. A small test machine cannot establish production latency without workload and environment evidence.

[Node.js event-loop guidance](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop), [BullMQ stalled jobs](https://docs.bullmq.io/guide/jobs/stalled).

### Evaluation

Compare against existing tests, an agent with fast-check access, and a simple schedule-search baseline.

Include valid duplicate handling, correct locking, cancellation rules, and intentional completion-order differences.

Measure meaningful failure discovery, replay success, unrealistic schedules, and false assertions.

Novelty confidence: low to medium. Node.js fit: strong. Relative effort: medium to high.

## Candidate D: maintain valid evidence across review runs

### User problem

A finding was checked against one revision. A later edit changes its caller, dependency, configuration, or requirement.

The old result can still look persuasive even when its assumptions no longer apply.

### Proposed function

Store each claim with its supporting code, requirement, check, input, environment, and result.

When the review input changes, show which evidence is historical and which requires another check.

Explain the invalidation cause. Examples include a changed lockfile, deleted fixture, revised requirement, or different execution command.

Only transfer a current evidence status when the recorded dependencies are sufficient for that transfer.

Otherwise, rerun the check or retain uncertainty. Files read by the model do not form a complete runtime dependency list.

### Prior work and remaining opportunity

CodeRabbit already has frozen snapshots and incremental review. Gentle AI already binds review transactions and inputs to immutable candidates.

Oracle Gate also binds evidence to artifacts and revisions. This is close prior work.

The narrower candidate is claim-level invalidation with an explanation and safe partial reuse.

That candidate must outperform a simpler rule that reruns all evidence after every change.

### Design concerns

Do not mark a defect fixed because a file changed or a thread was resolved.

A corrected claim can also result from new requirement evidence, without a code change.

Preserve both outcomes: the earlier observation and the current disposition.

Gentle AI has public reports about review state rejecting equivalent staged content and corrections of causal classification.

These reports illustrate usability risks in strict state machinery. They are not our reproduced results or a full assessment of that project.

[Equivalent staged content report](https://github.com/Gentleman-Programming/gentle-ai/issues/1137), [Causal reclassification report](https://github.com/Gentleman-Programming/gentle-ai/issues/1333).

Unchanged bytes alone do not prove a finding was pre-existing. Other changed components can make that code fail for the first time.

### Evaluation

Use edit sequences affecting callers, test inputs, configuration, dependencies, and requirements.

Count stale claims carried forward, necessary reruns missed, unnecessary reruns, and developer effort.

Novelty confidence: low. Practical value: high. Conservative freshness should precede sophisticated reuse.

## Candidate E: check defects caused by combined PRs

### User problem

Two PRs can each pass their checks but fail when combined. They can interact without a textual merge conflict.

### Proposed function

Use declared related changes or shared behavior boundaries to select combinations for investigation.

Compare the base, each individual change, and the combined state. Require valid expectations for each supported state.

Report which combination introduces the problem and the smallest relevant set of changes found within the budget.

### Prior work and remaining opportunity

GitHub merge queues already run required checks against combinations of queued changes and the latest base.

Qodo describes work packages and cross-repository review. Semantic conflict detection also has substantial research history.

[GitHub merge queues](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue), [Semantic merge research](https://pauloborba.cin.ufpe.br/project/semantic-merge/).

The possible addition is generating a missing behavior check for a selected interaction. Combining branches alone is established functionality.

### Scope and evaluation

This needs branch selection, combination rules, execution, and careful attribution. The number of possible combinations grows quickly.

Compare with a merge queue running the same checks and an agent reviewing the same combined state.

Separate intended joint changes, textual conflicts, setup faults, and actual behavior conflicts.

Novelty confidence: low. Potential team value: medium to high. Initial product fit: lower than the bounded Node.js methods.

## Further useful functions for later research

### Ask only questions that affect a finding

If expected behavior is uncertain, identify the deciding fact. Explain the result under each plausible answer.

For example, identify whether an older client remains supported. Do not ask the developer to restate the whole project.

Record the answer as a scoped decision with a source. Do not convert an inferred answer into a permanent requirement.

This can reduce wrong defect claims. It is a usability method, with overlap in requirement-aware review and intent research.

### Test important configuration states

Check relevant current, planned, and fallback configuration states when they affect changed behavior.

Avoid an unrestricted search across every flag combination. LaunchDarkly documents the growth of combinations and recommends selected important scenarios.

[LaunchDarkly flag testing guidance](https://launchdarkly.com/docs/guides/flags/testing-code).

### Show review gaps

Show inspected behavior, executed checks, unavailable services, and unresolved assumptions.

Do not convert inspected files or passing tests into a percentage of proven correctness.

### Hand findings to the user's coding agent

Provide a copyable finding packet through the GUI and application API. Include the trigger, expected result, check, and revision.

This reduces repeated explanation. Generated repairs remain outside the accepted first-release scope.

### Review agent configuration changes

Changes to agent rules, tools, or permissions can affect future generated work.

Qodo 3.0 already describes agent skill governance. This is a useful later module, with direct commercial overlap.

## Public cases worth studying next

These cases are research leads. They are not a validated benchmark or proof that our reviewer would detect the issue.

| Case | Research value | Important limit |
| --- | --- | --- |
| [Next.js issue 78122](https://github.com/vercel/next.js/issues/78122) | Reports failure when an old browser build remains open after a deployment. Links a reproduction repository. | Closed as a duplicate. Requires production-build and browser behavior, beyond the initial Vitest worker. |
| [BullMQ issue 4682](https://github.com/taskforcesh/bullmq/issues/4682) | Reports overlapping log writes through IPC and a database. Sequential awaiting in one component did not prevent overlap elsewhere. | Requires PostgreSQL and cross-process behavior. The report needs independent reproduction. |
| [Agent Orchestrator issue 3716](https://github.com/Untrivial-ai/agent-orchestrator/issues/3716) | Reports an old daemon failing after another daemon changes a shared SQLite schema. | Backend is Go. Useful for the failure class, rather than the selected Node.js benchmark. |
| [Gentle AI issue 1137](https://github.com/Gentleman-Programming/gentle-ai/issues/1137) | Reports a review receipt becoming unusable when equivalent content is staged. | Historical lifecycle bug. Useful for evidence-state usability, rather than reviewer defect recall. |

Prisma also documents staged schema changes using an expand-and-contract process. It provides another source for constructing realistic migration controls.

[Prisma migration guide](https://www.prisma.io/docs/guides/database/data-migration).

A public failure report does not show that an available PR reviewer could have predicted it.

Each evaluation case needs the change that introduced it, available pre-change information, valid requirements, and independent replay.

## What this provides beyond an LLM or general agent

A model can read code, reason about changes, and propose tests. A capable agent can also invoke the tools discussed here.

Our product must therefore improve a repeatable review task under fair comparison.

The proposed value is a managed process that selects relevant checks, preserves applicable requirements, executes controls, and reports defensible findings.

It also maintains provider profiles, review state, artifacts, cancellation, and a common GUI/API workflow.

These engineering functions have value even where earlier products offer similar capabilities.

The distinct contribution must come from a specific investigation method and measurable benefit. Another agent role or prompt is insufficient evidence.

Do not compare against an LLM with only a pasted diff. Give the comparison agent repository context, applicable tools, and the same budget.

For transition checks, include an agent with contract tools. For asynchronous checks, include an agent with scheduling tools.

For test protection, compare the close implementations already inspected.

## Recommended research order

1. Keep ordinary defect discovery, evidence challenge, and useful reporting as the complete product foundation.
2. Study setup diagnosis, provider capability checks, and conservative evidence freshness as practical additions.
3. Continue the lost-test-scenario study already in the draft design.
4. Define one bounded version-transition investigation as the strongest new candidate.
5. Compare asynchronous investigation as an alternative with closer Node.js and Vitest fit.
6. Keep combined-PR and full cross-repository execution as later candidates.

The research should select one additional specialist method before expanding the release scope.

### Evidence required before that selection

For each finalist, collect several public Node.js cases and correct-change controls.

Record actual user inconvenience, required inputs, setup needs, existing solutions, and what our method would add.

Inspect the closest equivalent implementations at fixed revisions. Include contract tools and capable agents in the comparison design.

Prepare a case protocol without running the product experiment yet. Identify cases whose requirements cannot be established.

Later, measure complete-review discovery as well as specialist checks. Supplying the right finding in advance does not test an automated reviewer.

Use held-out repositories, equal budgets, and no future repair information. Keep developer time separate from model accuracy.

Retain the earlier 24-case feasibility proposal as a small initial experiment. Revise its case mix only after selecting and approving scope.

That sample cannot establish broad superiority. Expand evaluation only when the initial results justify it.

Commercial demand, global uniqueness, execution feasibility, and comparative quality remain open questions.

The next deliverable should be a research decision on the method and scope. Implementation planning remains a later step.
