# Source reuse and automatic review

Research date: 6 October 2026.

Status: research proposal. This document does not change the product specification or start implementation.

Current direction, 10 October: the user selected original implementation when source terms do not fit. The Shannon extraction proposal below is historical research. The [licensing pass](2026-10-10-quick-licensing-pass.md) and revised specification govern execution; no Shannon implementation or prompt import is planned. Suitable permissive source reuse remains available.

Subsequent research: [detailed decisions and evaluation protocol, 7 October](2026-10-07-research-decisions-and-evaluation-protocol.md).

## User intent

The product remains an automated AI code reviewer for TypeScript and JavaScript projects using Node.js.

The user wants automatic correctness and security feedback when a meaningful change requires a check.

The user also wants a detailed review with investigation and evidence, comparable in depth to Shannon.

The user prefers adapting selected Shannon source inside our engine. A separate Shannon application is not the preferred integration.

Existing capabilities can overlap. The product must also provide a useful original contribution.

Keep the accepted GUI, application API, T3 harness connections, and custom model API connections. Users can assign different connections to different tasks.

For this proposal, automatic review observes saved files. Unsaved editor buffers would require an editor connection and remain a separate extension.

## Recommendation

Use one review engine with two scheduling modes. Both modes share findings, evidence, provider routing, and progress events.

Automatic mode selects bounded checks from meaningful changes. Detailed mode investigates a fixed code snapshot across a broader scope.

Adapt smaller Shannon components before considering its entire worker. Retain our engine's task control and evidence rules.

The product should explain four things: why a check started, what failed, which code change caused it, and what evidence supports the result.

This is a proposed contribution to test. It is not a claim that no existing product provides similar behavior.

## Research method

I inspected public source without installing dependencies or running the applications.

Shannon revision: `f6a770d1199934e1e0b8af25e47f4faed96f3723`.

T3 Code revision: `fed41fa88bb27cb4325cb208d571393850bc63c2`.

I also read current official documentation for CodeRabbit, SonarQube for IDE, TypeScript, Vitest, and Chokidar.

The source map below identifies concrete adaptation candidates. It does not establish that those candidates work as independent libraries.

The accompanying [import map](2026-10-06-shannon-static-import-map.json) records 19 sampled entry files and their local static import paths.

The map includes type-only imports. It excludes package internals and dynamic imports. It is not a runtime bundle measurement or effort estimate.

[Shannon source](https://github.com/KeygraphHQ/shannon/tree/f6a770d1199934e1e0b8af25e47f4faed96f3723), [T3 source](https://github.com/pingdotgg/t3code/tree/fed41fa88bb27cb4325cb208d571393850bc63c2).

## Automatic feedback: what starts a check

A file event is a signal to inspect a change. It is not sufficient reason to run a full AI review.

Compare the current snapshot with the previous observed snapshot. Use the selected Git base separately when evaluating whether a defect was introduced.

The first comparison selects work. The second comparison helps establish change attribution.

| Observed change | Selected investigation | Useful feedback |
| --- | --- | --- |
| An ownership check is removed | Trace affected routes and roles. Check the relevant access requirement. | Identify a supported access-control concern. Reproduce it when the required test environment exists. |
| Input validation or escaping changes | Trace the input to a sensitive operation. | Explain the affected input path and the missing or changed control. |
| A route, public function, or response format changes | Inspect callers, contracts, and related tests. | Show an incompatible call or changed behavior. |
| A lockfile, dependency, or build setting changes | Refresh relevant dependency and execution assumptions. | Identify affected checks or supported dependency findings. |
| A new advisory matches an installed dependency | Check the exact package version and advisory conditions. Inspect application use when relevant. | Separate an affected dependency from a demonstrated application failure. |
| An assertion, mock, or test case changes | Examine the behavior that the test previously checked. | Explain lost test protection when evidence supports it. |
| Asynchronous state handling changes | Inspect ordering, cancellation, and shared state. | Show a concrete failing sequence when possible. |
| A secret-like value is introduced | Run a local pattern check and mask the value. | Report a possible exposed secret. Do not claim that the credential works. |
| Formatting changes without relevant behavior changes | Update locations and preserve applicable results. | Usually no new notification. |

These are examples of selection rules, not a complete detector specification.

Change selection must consider callers, configuration, and security boundaries. A rule based only on the changed filename would miss relevant effects.

Unknown dynamic imports or framework behavior require broader checks or an explicit coverage limit. They must not produce an unsupported clean result.

### Meaningful new information without a code edit

A new security advisory can require feedback even when source files have not changed.

OSV supports queries for specific package versions. Its batch response includes advisory identifiers and modification times; full records require a further lookup.

This supplies a possible information source. It does not prove that the application reaches the vulnerable behavior.

Use a configured refresh interval and resource budget. Identify package versions from the reviewed dependency inputs and retain the advisory source and revision.

Reassess findings when an advisory changes or is withdrawn. An unavailable advisory service must leave an explicit freshness limit.

New or changed project requirements can also justify a check. Record who supplied the requirement and which reviewed behavior it applies to.

These are proposed product triggers. No background monitor or dependency query was started during this research.

[OSV API](https://google.github.io/osv.dev/api/), [Batch query response](https://google.github.io/osv.dev/post-v1-querybatch/).

## Automatic feedback: execution sequence

1. Observe saved changes, deletions, renames, and branch changes in an enabled repository.
2. Combine related file events. Wait for stable content and capture a fixed snapshot.
3. Run suitable deterministic checks and update the affected code map.
4. Select a bounded investigation when the change or a diagnostic supplies a useful reason.
5. Use the configured provider and model for that task.
6. Run a focused reproduction when supported. Record missing prerequisites separately.
7. Update the finding and its evidence state. Notify the user when the result needs action.

TypeScript's documented builder APIs can reuse analysis of unchanged code. Compiler integration must match the project's installed TypeScript version.

The current compiler API guide explicitly separates TypeScript 6 and earlier from the different TypeScript 7.1 API.

[TypeScript compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API).

Vitest can select tests related to changed sources. Its documented selection depends on statically discoverable imports and does not cover every computed import.

Use a bounded one-shot test run within our execution worker. The outer review scheduler should own change observation and cancellation.

The project's Vitest version and configuration determine available commands. Watch behavior alone does not establish that all affected tests were selected.

[Vitest CLI](https://vitest.dev/guide/cli), [Watching additional files](https://vitest.dev/guide/recipes/watch-templates).

Chokidar supports handling atomic writes and waiting for writes to finish. These options help file observation; they do not determine review relevance.

Large repositories also require exclusions, resource limits, and recovery after missed events. Recheck actual content before reusing evidence.

[Chokidar source and documentation](https://github.com/paulmillr/chokidar).

Project tools and test configurations can execute repository code. Run them in the planned restricted worker, rather than the GUI server.

## Fixed snapshots and current evidence

Saved edits can change while a model or test runs. Every task must identify the exact content it inspected.

Create a snapshot manifest for included source, configuration, tests, and dependency inputs. Record exclusions and verify capture consistency.

Keep provider secrets and excluded private files outside that snapshot. Include relevant new files according to the repository's review scope.

A content hash identifies bytes. Storage and execution controls must also prevent those bytes from changing during the check.

Use separate identifiers for the Git base, reviewed snapshot, and current workspace generation.

If the user makes another edit, an earlier result remains valid evidence about its earlier snapshot. Its applicability to current code needs a new check.

Cancel superseded automatic tasks where practical. A cancellation request does not guarantee that an external provider stopped billing.

Let a detailed review finish on its fixed snapshot. Show later edits separately and mark affected findings as needing another check.

### Required Shannon cache adaptation

Shannon's `repositoryIdentity` reads `git rev-parse --verify HEAD`. It identifies a commit, rather than the contents of uncommitted edits.

Its `buildRunInputFingerprint` also includes model, format, prompt version, path scope, and testing mode.

Stage fingerprints add rendered prompts and stage inputs. Completed stages can be reused when their fingerprints match.

This is a commit-oriented contract. It cannot be adopted unchanged as the identity of our automatic saved-file review.

Our adaptation must include snapshot contents and all relevant check assumptions. Otherwise, different saved edits could share the same code identity.

This is an inference from the inspected source, not a reproduced Shannon defect.

[Fingerprint inputs](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/artifacts.ts), [Stage reuse](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/stages/shared.ts).

A reused check also needs compatible requirements, scope, tool versions, model selection, and execution conditions.

For dynamic security tests, include the deployed build, target settings, account roles, and relevant fixture state.

Record the actual provider and model reported by the connection. Mark unavailable model revision information explicitly.

## Finding lifecycle and notification rules

Use one finding record across both review modes. Keep each observation and evidence artifact attached to its origin.

Do not identify findings by line number alone. Lines move, and one function can contain multiple failures with different requirements.

Match findings using the failure condition, affected behavior, requirement, and evidence. Keep uncertain matches separate.

| State | Meaning |
| --- | --- |
| Investigating | A selected check is still running. |
| Suspected | Analysis identifies a concern, but required confirmation is missing. |
| Reproduced | A controlled check demonstrates the recorded failure under stated conditions. |
| Needs another check | Relevant inputs changed after the last evidence was recorded. |
| Resolved | A suitable current check no longer reproduces the previously established condition. |
| Not checked | Required context, tools, target access, or budget was unavailable. |

Keep severity separate from evidence strength. Multiple models agreeing does not constitute a reproduction.

Notify for a new actionable finding, a material increase in impact, or an unresolved condition that affects a configured important requirement.

Avoid repeated alerts for unchanged findings. Group related findings and explain the change that started the check.

Keep suspected concerns clearly labeled. A strong deterministic secret pattern can justify immediate feedback without claiming a verified credential leak.

Dismissing a finding changes presentation. It does not establish resolution.

The GUI should expose pause, review scope, provider routing, and resource budgets. The API should use the same controls and finding states.

Streaming progress helps users understand work. The first useful finding is a better speed measure than the first streamed token.

## Detailed review: requested depth

Detailed mode starts from a fixed snapshot or selected base/head commits. It can run on demand or at configured review milestones.

It maps relevant architecture, identifies requirements, discovers candidates, challenges them, runs supported checks, and records findings and limits.

The review covers general correctness as well as security. It can include compatibility, asynchronous behavior, and lost test protection.

Shannon's security analysis can contribute architecture mapping, threat modeling, research, and structured finding collection.

A prepared disposable application can add active security checks. Source-only operation must report that active checks were not performed.

Automatic source analysis must not silently launch a full penetration test against a live application.

The execution contract must specify allowed targets, accounts, state resets, and scope. Prompt instructions alone are insufficient enforcement.

[Shannon safety guidance](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/safety.md).

For a change-related finding, compare the same scenario on the base and reviewed version under documented, comparable conditions.

Record changed dependencies and fixtures. Reject attribution when setup differences or unstable tests explain the result.

A current defect can still be useful when it predates the change. Label it separately from a defect introduced by the reviewed change.

The detailed report should include:

- Reviewed inputs, snapshot identity, scope, and review mode.
- Finding, expected behavior, observed behavior, impact, and supporting code.
- Requirement references and their source. Unknown intent remains unknown.
- Reproduction steps, controls, environment, and sanitized evidence references.
- Base/head comparison and any limits on change attribution.
- Related test changes and evidence of lost protection, when established.
- Checks completed, checks omitted, incomplete investigations, and unresolved concerns.
- Actual task connections, model information, usage records, and budget limits where available.

Render factual sections from recorded data. A report writer must not invent commands, test results, or proof.

Use JSON and Markdown as the main evidence exports. SARIF is useful for finding exchange, but it is not the complete evidence archive.

PDF is a later presentation option. Shannon's PDF path requires a Typst compiler and templates, rather than only a TypeScript function.

[Report renderer](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/report-renderer.ts), [SARIF renderer](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/sarif-renderer.ts), [PDF renderer](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/pdf-renderer.ts).

## Exact Shannon reuse map

Priorities describe the recommended assessment order. They do not estimate implementation time.

Every Shannon file below is assessed at the pinned revision. Treat its applicable AGPL terms and third-party notices as part of adaptation.

### Assess first: validation, evidence, and reporting

| Source and symbol | Existing value | Important dependencies | Required adaptation |
| --- | --- | --- | --- |
| [exploit-collector.ts][s1]: `buildSchemas`, `createExploitCollector` | Separate exploited and blocked submissions. Validate identifiers and evidence paths. | Pi tool registration, TypeBox, local reference helpers. | Separate validation from harness tools. Require recorded execution evidence beyond model-authored text. |
| [finding-collector.ts][s2]: `buildAddFindingSchema`, `createFindingCollector` | Different schemas for analysis and exploitation reports. | Pi tool registration and TypeBox. | Add general defect and requirement types. Preserve the distinction between analysis and reproduction. |
| [vuln-collector.ts][s3]: `createVulnCollector` | Collect security findings, observations, and blind spots. | Pi tools, TypeBox, security-class schemas. | Normalize candidates to our contracts. Do not interpret reported safe vectors as universal safety proof. |
| [contracts.ts][s4]: `ReconciliationObservation`, `ArtifactRef` | Preserve producer origins and exact artifact inputs. | Security queue types and reconciliation classes. | Add review snapshot and requirement identities. Retain separate scenarios and origins. |
| [task-formation-schema.ts][s5]: `findTaskFormationProblems`, `acceptTaskGroups` | Reject unknown, duplicate, or reused grouping labels. | Label helpers from a module that also imports Pi. | Separate generic validation helpers. Define grouping rules for different requirements and roles. |
| [materialize-core.ts][s6]: `buildFixedTasks` | Deterministic task formation and retained merged observations. | Contracts, reference helpers, error class from artifact storage. | Separate the error dependency. Replace security-only preference and confidence rules. |
| [artifact-store.ts][s7]: `writeArtifact`, `readArtifact`, `artifactInputsMatch` | Validate artifact digests, lineage, paths, and publication conflicts. | Node filesystem and crypto; Shannon workspace and stage contracts. | Use our storage policy, schema versions, and snapshot identity. Assess filesystem behavior in our environment. |
| [artifacts.ts][s8]: `buildRunInputFingerprint`, `publishStageArtifact` | Fingerprinted stage outputs, atomic publication, usage and failure records. | Node filesystem, crypto, Git identity, stage validators. | Replace commit-only source identity for saved changes. Add per-task routing and relevant execution assumptions. |
| [report-renderer.ts][s9]: `buildReportCoverage`, `renderReport` | Deterministic Markdown and explicit incomplete coverage. | Finding types, ordering, run-state rules, branding. | Map our report schema and all task models. Change presentation while preserving required notices. |
| [sarif-renderer.ts][s10]: `renderSarif` | Standard analysis export with source locations. | Report types and finding ordering. | Preserve stable identifiers and snapshot references. Keep full evidence outside SARIF. |

These components offer more focused reuse than the complete workflow. They still need adaptation and meaningful integration checks.

### Assess next: bounded security investigation

| Source and symbol | Existing value | Important dependencies | Required adaptation |
| --- | --- | --- | --- |
| [architecture.ts][s11]: `runArchitectureStage`, `runThreatModelStage`, `runPlanStage` | Build a source knowledge base, threat model, and investigation plan. | Executor interface, TypeBox, Handlebars prompts, filesystem artifacts. | Use Node.js context and selected scope. Preserve broader context when the change crosses boundaries. |
| [research.ts][s12]: `runResearchStage`, `computeTriageCoverage`, `runSettledPool` | Bounded task pools, checkpoints, and explicit research omissions. | Executor, collectors, stage artifacts, prompts, path utilities. | Select affected investigations and apply our budgets. Record unknown impact paths and partial coverage. |
| [verdicts.ts][s13]: `runReviewStage`, `runCriticStage`, `runConfirmStage`, `runCalibrateStage` | Review and challenge candidates before final reporting. | Executor, structured collectors, prompts, prior stage artifacts. | Define evidence criteria for each stage. A stage called confirm must not imply a controlled reproduction. |
| [capella-agent-types.ts][s14]: `CapellaAgentExecutor`, `CapellaAgentRequest` | Explicit bounded executor contract with cancellation and usage. | Pi tool types, TypeBox schemas, trace contracts, model roles. | Replace harness-specific tool types with our runner contract. Keep task-local provider selection. |

The stage runtime already accepts an executor and repository tools. This gives a useful adaptation boundary.

It does not make the entire source-analysis pipeline harness-independent. Prompts, tool semantics, artifact contracts, and execution policies still require assessment.

[Stage runtime contract](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/types.ts).

### Defer or replace: coupled infrastructure

| Source | Reason |
| --- | --- |
| [temporal/workflows.ts][s15] | Owns Temporal replay, activity proxies, child workflows, and pipeline policy. A complete fork is a separate architecture choice. |
| [models.ts][s16] and [model-host.ts][s17] | Current role resolution selects one scan model. It does not meet our per-task connection design unchanged. |
| [structured-generation.ts][s18] | Pi-specific model execution overlaps our harness and direct API adapters. Assess validation behavior separately from runtime adoption. |
| [exact-output-commit.ts][s19]: `writeAndCommitExactFiles` | Publishes exact files through Git. Our evidence store need not commit artifacts into the user's repository. |
| [observations.ts][s20] | A small aggregation helper imports storage errors. Its limited value may not justify source extraction. |
| [status-json.ts][s21] | Useful status vocabulary, but its implementation derives state from the CLI's Temporal pipeline. Use our engine as state authority. |
| [pdf-renderer.ts][s22] and [report.typ][s23] | Add compiler, template, font, and output validation requirements. Detailed evidence can precede PDF delivery. |

In the sampled static map, the whole workflow reaches 111 local files. The report renderer reaches 11, including type-only edges.

These counts show source coupling to inspect. They do not prove that every reached file executes or must be copied.

## T3 Code reuse boundaries

Retain T3 as the GUI and supported harness foundation. The review engine should own automatic scheduling and finding semantics.

| Inspected T3 area | Contribution | Additional review work |
| --- | --- | --- |
| [Provider adapter registry][t1] | Existing provider-instance lookup and capabilities. | Map review roles and custom direct API connections to a normalized task contract. |
| [Application event store][t2] | Durable event append, replay, and live streaming contracts. | Add review events and projections. Verify reconnect, cancellation, and stale-result handling. |
| [Workspace file service][t3] | Root-relative write handling and filesystem access. | Restrict review capture to registered scope. The inspected service also supports absolute host reads. |
| [Settings watcher][t4] | Existing debounced filesystem observation pattern. | Build repository-wide content observation and missed-event recovery. A settings watcher is not a review scheduler. |

Automatic review must observe saves from external editors. Watching only files written through T3's GUI would miss those changes.

The inspected surfaces support a plausible integration direction. They do not establish that T3 already implements our automatic reviewer.

Keep model credentials in the control environment. Repository execution workers should not receive them.

Reuse a T3 harness only when its available tools and execution policy satisfy the review task's requirements.

[Earlier GUI and provider assessment](2026-10-03-t3code-gui-provider-integration.md).

## Existing overlap and the proposed original contribution

Automatic review and security feedback are useful requirements. They are not sufficient uniqueness claims.

SonarQube for IDE provides local quality and security feedback. Some injection and dataflow findings require connected project analysis.

[Sonar IDE features](https://www.sonarsource.com/products/sonarqube/ide/features/), [VS Code analysis rules](https://docs.sonarsource.com/sonarqube-for-vs-code/using/rules).

CodeRabbit documents reviews of uncommitted code. Its security architecture assessment runs when a reviewed change contains sufficient relevant evidence.

It also documents security impact maps and verification evidence that becomes stale when mapped code changes.

These are especially close overlaps. Generic risk-based selection, dependency maps, and current evidence cannot be presented as unique to our product.

[CodeRabbit IDE](https://docs.coderabbit.ai/ide), [Architecture review](https://docs.coderabbit.ai/security/architecture-review), [Security impact map](https://docs.coderabbit.ai/security/blast-radius), [Continuous security posture](https://docs.coderabbit.ai/security/attack-surface).

Shannon already combines security investigation, evidence-oriented publication, and detailed reports. Google Mantis also supplies staged security analysis.

Multiple stages, critics, and report exports are existing methods. Provider choice and a GUI add convenience, rather than proving originality.

[Shannon](https://github.com/KeygraphHQ/shannon), [Google Mantis](https://github.com/google/mantis).

The recommended hypothesis combines automatic feedback with a recorded causal investigation:

1. A meaningful change starts a specific check.
2. The check names the relevant requirement and failure scenario.
3. Comparable base/head execution establishes whether the failure was introduced.
4. Related test analysis shows whether a changed test lost protection.
5. Later edits invalidate only evidence whose assumptions no longer apply.

The contribution must be demonstrated through useful outcomes. A new name for this combination is not sufficient.

An ordinary agent can perform parts of this work when prompted and equipped with tools.

Our proposed product supplies the repeated workflow, change selection, fixed inputs, check controls, evidence records, and finding lifecycle automatically.

Its value depends on better supported findings, fewer interruptions, and manageable costs. These remain unmeasured hypotheses.

## License and source strategy

T3's root license is MIT. Shannon's inspected source carries AGPL version 3 terms, with commercial terms also offered by its publisher.

Direct adaptation requires a compatible distribution decision. No decision to publish an AGPL product has been made.

AGPL permits commercial activity under its conditions. It is not accurately summarized as a ban on commercial use.

Covered derivative distribution and modified network use can create source obligations. A folder or separate TypeScript interface does not remove those obligations.

[T3 license](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/LICENSE), [Shannon license](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/LICENSE), [Shannon licensing information](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/README.md#license).

Shannon's notices identify MIT-licensed Pi and Apache-licensed Mantis material. Assess their original upstream sources independently if those terms suit the product better.

Shannon-specific modifications cannot simply be relabeled with the upstream license. Keep exact provenance, notices, modifications, and dependency records for any adapted source.

[Third-party notices](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/THIRD_PARTY_NOTICES.md), [Pi source](https://github.com/earendil-works/pi), [Mantis source](https://github.com/google/mantis).

## Research conclusions and next decisions

The clarified automatic mode is technically plausible. It requires new snapshot capture, scheduling, and evidence freshness behavior beyond the earlier committed-input proposal.

The detailed mode can share the same engine. Security source analysis can operate without active testing, with that limitation clearly recorded.

Selective Shannon adaptation is plausible but unproven. Start with schemas, artifact contracts, and deterministic reporting when compatible terms are selected.

Assess source-analysis stages next. Defer copying the complete Temporal worker or its global model selection.

Before implementation, update the product specification to include saved-file snapshots, selective automatic feedback, and detailed security investigation.

Set the license and distribution direction before copying covered source. Assess runtime boundaries before selecting extraction over a complete fork.

### Later feasibility evaluation

No evaluation was run in this research phase. A later approved evaluation should use edit sequences as well as complete pull requests.

Use known cases, realistic held-out changes, and comparable ordinary-agent baselines. Give baselines equivalent context, tools, and budgets.

Include irrelevant edits, rapid consecutive saves, changed requirements, altered test assertions, computed imports, setup failures, and interrupted reviews.

Measure time to the first actionable finding, false notifications per editing session, unnecessary model calls, cost, and defect recall.

Measure incorrect promotion of stale results, unsupported change attribution, and false claims of resolution.

Also measure the additional supported findings from detailed mode and the work required to prepare active security tests.

Report partial coverage and missed cases. Do not replace these measures with vendor benchmark claims or token-streaming speed.

[Earlier feasibility design](2026-10-03-execution-validation-design-input.md), [Shannon assessment and benchmark limits](2026-10-06-shannon-security-engine-assessment.md).

[s1]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/collectors/exploit-collector.ts
[s2]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/collectors/finding-collector.ts
[s3]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/collectors/vuln-collector.ts
[s4]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/reconciliation/contracts.ts
[s5]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/reconciliation/task-formation-schema.ts
[s6]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/reconciliation/materialize-core.ts
[s7]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/reconciliation/artifact-store.ts
[s8]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/artifacts.ts
[s9]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/report-renderer.ts
[s10]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/sarif-renderer.ts
[s11]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/stages/architecture.ts
[s12]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/stages/research.ts
[s13]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/sast/capella/stages/verdicts.ts
[s14]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/pi/capella-agent-types.ts
[s15]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/temporal/workflows.ts
[s16]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/models.ts
[s17]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/model-host.ts
[s18]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/pi/structured-generation.ts
[s19]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/exact-output-commit.ts
[s20]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/reconciliation/observations.ts
[s21]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/cli/src/scan/status-json.ts
[s22]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/pdf-renderer.ts
[s23]: https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/templates/typst/report.typ
[t1]: https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts
[t2]: https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/persistence/Services/OrchestrationEventStore.ts
[t3]: https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/workspace/WorkspaceFileSystem.ts
[t4]: https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/serverSettings.ts
