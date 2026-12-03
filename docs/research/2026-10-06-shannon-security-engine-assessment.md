# Shannon as a security engine for the AI code reviewer

Research date: 6 October 2026.

Status: research recommendation. This report does not change the product specification or authorize implementation.

Current direction, 10 October: the user selected original implementation when source terms do not fit. The source-extraction discussion below is historical research. The [licensing pass](2026-10-10-quick-licensing-pass.md) and revised specification govern execution; no Shannon implementation or prompt import is planned.

## Subsequent clarification and source map

The user clarified that real time means automatic correctness and security feedback when a meaningful change requires a check.

The user also requested a detailed review comparable in depth to Shannon.

The [source reuse and automatic review report](2026-10-06-source-reuse-and-continuous-review.md) assesses exact module boundaries and both review modes.

It identifies required changes to saved-file snapshot identity, model routing, finding freshness, and execution policy.

## Recommendation

The user prefers direct source reuse inside our review engine. This supersedes the initial recommendation to prioritize an external Shannon connection.

Investigate selective adaptation of Shannon modules. The product remains the complete automated AI code reviewer, with security capabilities inside its workflow.

Direct reuse depends on compatible license terms. The user has not selected an open-source or proprietary distribution model.

Report import remains a possible evaluation aid. It is no longer the preferred product integration.

A graphical interface around Shannon would have useful value. It would not establish the original contribution that this product requires.

The stronger research direction combines defect discovery, controlled comparison of code versions, requirement checks, and explanations of lost test protection.

Shannon can supply security observations within that workflow. It does not establish that a pull request caused a reported failure.

## What I inspected

I read current documentation and inspected a public source checkout at revision `f6a770d1199934e1e0b8af25e47f4faed96f3723`.

The README identifies this line as Shannon 3.0. The checked-in package versions are placeholders, so they do not identify a published release.

I inspected model selection, container launch, CLI controls, findings collection, report rendering, scan status, and external findings interfaces.

Source inspection establishes the inspected behavior. It does not establish runtime reliability or integration success.

No dependency installation, model request, application scan, or product implementation formed part of this research.

[Inspected source revision](https://github.com/KeygraphHQ/shannon/tree/f6a770d1199934e1e0b8af25e47f4faed96f3723), [CLI package manifest](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/cli/package.json).

## What Shannon does

Shannon is an automated penetration tester for web applications and APIs. A penetration test attempts to demonstrate a security failure.

It receives source code and the address of a running application. It can also receive test account credentials and scope rules.

Its workflow examines the application, identifies suspected vulnerabilities, reconciles candidates, attempts exploitation, and produces reports.

Optional agent-driven source analysis adds candidates. Its documented core coverage includes authentication, authorization, injection, cross-site scripting, and server-side request forgery.

It outputs PDF, Markdown, JSON, and SARIF. SARIF is a standard format for analysis findings.

These capabilities can complement general code review. They do not cover every correctness, compatibility, concurrency, or test-quality problem.

[Shannon workflow](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/README.md#how-shannon-works), [Documented coverage](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/coverage-roadmap.md).

## What the source shows about evidence

### Confirmed findings and blocked attempts have different paths

The exploit collector requires impact, steps, and evidence text for an `exploited` result. It has separate fields for a blocked attempt.

The publication stage retains exploited candidates and excludes blocked candidates from the renumbered exploitation output.

This is stronger than an instruction to omit speculation. There are schema checks and an explicit publication filter.

However, those checks do not independently prove that the submitted evidence establishes a security defect. Application intent still matters.

[Exploit collector](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/collectors/exploit-collector.ts), [Publication filter](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/renumber-core.ts).

### Analysis mode must retain a different meaning

Shannon also supports an analysis mode without exploitation. Its findings describe assessed impact, rather than demonstrated impact.

Our importer must preserve the scan mode. It must not give an analysis finding the same evidence status as a reproduced failure.

The analysis mode still uses the broader reconnaissance workflow. It should not be described as a completely passive source reader.

[Finding schemas](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/collectors/finding-collector.ts), [Mode configuration](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/configuration.md).

### SARIF is insufficient for the complete evidence record

The SARIF renderer deliberately omits exploitation steps and proof of impact. It points readers to the full assessment report.

Locations can come from analyzed source or an HTTP entry point. A location does not establish that the selected change introduced the defect.

Therefore, preserve the original JSON, full report, and relevant supporting records. Do not import only a title, severity, and line number.

[SARIF renderer](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/sarif-renderer.ts).

### An incomplete scan must remain incomplete

The CLI exposes complete, partial, failed, stopped, cancelled, and timed-out states. Report coverage also records omitted checks.

Our GUI and API must preserve those distinctions. An empty report from a failed scan cannot mean that the application passed.

[Machine-readable status](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/cli/src/scan/status-json.ts), [Report coverage](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/report-renderer.ts).

## How it fits our GUI, API, and provider design

These components have different responsibilities:

| Component | Proposed responsibility |
| --- | --- |
| T3 Code foundation | GUI, repository access, and supported agent harness connections. |
| Direct model adapters | Connections to custom providers and supported API protocols. |
| Our review engine | Discover findings, select checks, compare versions, manage evidence, and prepare the review. |
| Planned execution worker | Run supported Node.js and Vitest checks under the agreed restrictions. |
| Adapted security modules | Contribute security candidates and observations within our engine. Dynamic checks use a registered test application. |

A harness manages a model's tools and work sessions. Shannon is a complete specialist workflow with its own harness and execution infrastructure.

Reused Shannon code needs an explicit connection to our runner contracts. Its present Pi wiring does not automatically support all T3 harnesses.

Our application API could manage that contract. Shannon's internal pipeline exports require its workflow context; they are not evidence of a simple supported HTTP API.

[Internal pipeline entry point](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/temporal/pipeline.ts), [Earlier T3 integration research](2026-10-03-t3code-gui-provider-integration.md).

### Provider support

Current Shannon uses the Pi harness and one model throughout a scan. It supports multiple providers, custom endpoints, and custom model definitions.

OpenRouter and local model servers have documented connection paths. An endpoint URL must match a supported API protocol.

Its documentation describes Codex account authentication through Pi. It explicitly assigns Claude Code subscription support to the older Shannon branch.

An unmodified Shannon scan uses one model. Adapted modules would need explicit per-task routing to satisfy our accepted provider design.

Custom provider support is already present in Shannon. It cannot serve as a uniqueness claim for our product.

[Provider documentation](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/ai-providers.md), [Model selection source](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/models.ts).

## Integration choices

| Choice | Benefit | Limit | Research recommendation |
| --- | --- | --- | --- |
| Adapt selected source modules | Gives our engine direct control of relevant capabilities. | Requires dependency separation, license compliance, and new integration checks. | User-preferred research direction. |
| Import an existing report | Tests finding mapping and evidence handling with little runtime complexity. | Cannot independently confirm the reported deployment or result. | Evaluation aid. |
| Control the external CLI | Reuses scan launch, progress, stopping, and reports. | Requires environment preparation, lifecycle control, credentials, and version checks. | Alternative if selective reuse proves unsuitable. |
| Fork the entire worker | Retains more of the existing security workflow. | Adds substantial workflow and runtime coupling. | Consider only if extraction loses necessary behavior. |

The CLI supports named workspaces, JSON status, JSON scan listings, and stopping a selected scan. These are useful adapter surfaces.

It can resume a workspace and rejects a different target URL. Our product would also need to bind the deployed application to exact review inputs.

[CLI command contract](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/cli/src/help.ts), [Workspace behavior](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/workspaces.md).

## Direct source reuse: proposed module boundaries

This is an architectural extension to the proposed product. No source has been copied into product modules.

Keep one review engine in control of task routing, budgets, evidence status, and GUI/API events.

Adapt selected security capabilities to that engine. A directory boundary organizes code; it does not remove license obligations.

| Source area | Useful existing behavior | Required adaptation |
| --- | --- | --- |
| Exploit and finding collectors | Structured submissions, valid identifiers, and different evidence modes. | Separate validation from Pi tool registration. Add general review evidence types. |
| Reconciliation | Group observations, preserve origins, and validate references. | Replace security-only classes and assumptions. Preserve distinct reproduction conditions. |
| Artifact records | Content hashes and links to the inputs used by each stage. | Bind our immutable snapshots, deployment identity, and storage policy. |
| Report renderers | Render recorded findings and expose incomplete coverage. | Map our schemas and presentation. Keep raw evidence references. |
| Source-analysis stages and prompts | Architecture mapping, threat modeling, and security research. | Route through supported runners. Use Node.js context, selected changes, and bounded tasks. |

These are candidates for reuse. They are not proven standalone libraries.

The collector imports Pi's tool API. Task formation also imports a Pi executor, prompt management, and workspace paths.

Artifact preparation uses Git-backed publication helpers. Copying one visible function can therefore bring a larger dependency chain.

The Temporal workflow directly uses replay, activity proxies, and child workflows. Extracting it would require a deliberate workflow decision.

I recommend retaining our engine's control model while adapting smaller capabilities. A complete workflow fork is a separate alternative.

[Collector dependencies](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/collectors/exploit-collector.ts), [Task formation](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/reconciliation/form.ts), [Artifact preparation](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/ai/reconciliation/prepare.ts), [Temporal workflow](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/temporal/workflows.ts).

Preserve the difference between an observation and a verdict. A valid evidence schema proves format compliance, rather than factual correctness.

Do not apply the security publication rule to every review finding. Some useful non-security findings cannot be demonstrated through exploitation.

Our general review should retain investigated findings, unresolved requirements, unavailable checks, and lost test protection with their appropriate evidence states.

Reconciliation must not merge two findings solely because they name the same function. Different requirements or user roles can require separate checks.

For provider routing, supply a connection and model with each task. Replace dependence on a process-wide model setting in adapted stages.

For execution, keep model credentials in the control environment. Run repository code in the restricted worker defined by our design.

Dynamic security checks require separately assessed target access. Source reuse does not remove the need for a running application for those checks.

Keep the copied source revision, attribution, dependency list, modifications, and relevant upstream fixes. Reuse transfers maintenance obligations as well as functionality.

### Original upstream components are another option

Shannon's notices identify Pi as MIT-licensed. They identify some security prompts as adaptations of Apache-licensed Google Mantis material.

Shannon's modified implementation remains subject to its applicable license. The original upstream projects can be assessed independently under their own terms.

This gives two source strategies: adapt Shannon under suitable terms, or compose an independent engine from suitable original upstream components.

It does not permit treating Shannon-specific changes as MIT or Apache code.

[Third-party notices](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/THIRD_PARTY_NOTICES.md), [Pi](https://github.com/earendil-works/pi), [Google Mantis](https://github.com/google/mantis).

### Can we send our suspected finding to Shannon?

The source defines an external findings interface and a corresponding activity. The default implementation supplies no findings.

I found no call to that activity in the inspected workflow. The documented CLI has no candidate-input option.

Thus, targeted verification is not an established CLI capability. Direct source adaptation could wire our candidates into suitable stages, with new validation.

The current configuration runs the five core classes. Focus rules do not establish a scan restricted to one selected candidate.

[External findings interface](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/interfaces/findings-provider.ts), [Activity implementation](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/temporal/activities.ts), [Configuration limits](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/configuration.md).

## Runtime, data, and license limits

The unmodified runner needs Docker, supporting infrastructure, source code, and a running application. Its documentation lists Node.js 18 or later for the CLI workflow.

It actively changes application state during tests. Its safety documentation requires authorized targets and advises against production use.

It also warns about adversarial repositories, prompt injection, model variability, and incorrect report details.

This matters for public pull requests. We cannot assume that Shannon safely processes every untrusted contribution.

[CLI prerequisites](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/cli/README.md), [Safety documentation](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/safety.md).

The launcher mounts source read-only and forwards the selected provider credential into the worker. It also uses `seccomp=unconfined` for browser support.

That setting removes Docker's syscall filtering for the whole worker. A read-only repository mount does not establish the full isolation our design requires.

Our restricted Vitest worker excludes provider keys. Adapted security execution must satisfy our credential boundary or use a separately assessed execution design.

Free-text engagement rules become agent instructions. Network containment and request limits must have separately assessed enforcement.

Model requests can contain source and application context. Local operation does not by itself keep that information away from the selected model provider.

[Container launch source](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/cli/src/docker.ts), [Engagement-rule processing](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/worker/src/services/prompt-manager.ts).

The package declares AGPL-3.0-only. Commercial terms are also offered.

AGPL permits commercial use, subject to its conditions. Copying, modification, distribution, and network use need review for our chosen integration.

A separate process is an architectural choice. It does not automatically settle whether combined software has license obligations.

For a distributed derivative, AGPL requires licensing the covered work as a whole under its terms and supplying corresponding source.

Section 13 adds a source-offer requirement for modified versions that support remote network interaction.

Copying copyrighted implementation into our own module does not remove these terms. We must assess the actual combined work.

[Shannon license](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/LICENSE), [Package terms](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/cli/package.json), [Commercial terms notice](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/apps/cli/README.md#license).

## What the benchmark establishes

Keygraph publishes a Photoview comparison with three models. The reported runs took approximately 2.4 to 5.4 hours.

Its highest-coverage run reported 24 findings, with 23 judged correct and one judged incorrect. Keygraph performed that validation.

The incorrect finding treated an intended administrator function as a security defect. This supports checking application requirements separately from execution success.

The comparison uses one application and partial ground truth from later fixes. Token cost excludes our environment preparation and review work.

It does not establish performance on Node.js repositories, ordinary code review, or our target users.

The separate Doyensec study assessed Aikido and XBOW. Its validation should not be attributed to Shannon's later vendor comparison.

[Keygraph benchmark](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/shannon-xbow-aikido-benchmark.md), [Doyensec research announcement](https://www.doyensec.com/research.html).

## Useful functions this could support

These are proposals for later scope selection.

| Proposed function | User problem addressed | Additional work our product must supply |
| --- | --- | --- |
| Security findings in the review | Developers must inspect results across tools. | Preserve origin, mode, coverage, and supporting evidence. |
| Security regression comparison | A scan finds an issue but does not show whether the PR introduced it. | Test the same behavior against controlled base and head deployments. |
| Permission-scenario checks | A successful request can still be forbidden for the selected user. | Bind expectations to declared roles and requirements. |
| Lost security test protection | A weakened test can hide an access-control regression. | Explain which scenario stopped being checked and demonstrate the loss. |
| Evidence freshness | A report can refer to an older deployed application. | Bind code, deployment, data, configuration, and accounts to the observation. |
| Follow-up confirmation | A changed file alone does not prove a fix. | Recheck the relevant behavior in a reset environment. |
| Scan preparation diagnosis | An unavailable service or bad login can stop useful tests. | Explain setup failure separately from defect findings. |

### Example of the proposed combined workflow

A PR changes an order endpoint and its permission test. The declared requirement limits each customer to their own orders.

Our reviewer discovers a suspected permission failure. Shannon reports successful access in a disposable test application.

That observation is a candidate, with Shannon recorded as its source.

Our controlled check compares the same scenario against base and head. Each environment starts with equivalent accounts and reset data.

The reviewer then examines the test edit. It checks whether the old assertion detected the failure and the new assertion misses it.

The proposed result links the violated requirement, the changed behavior, the relevant code, and the lost test protection.

This example has not been implemented or demonstrated.

A missing base endpoint, changed fixture, bad login, or mismatched deployment would prevent a simple regression conclusion.

## Effect on uniqueness

We must remove live exploitation, evidence reports, provider choice, and CI support from any claim of original functionality.

Keygraph also advertises business-rule tests, combined scanner findings, fix generation, and exploit replay in its enterprise platform.

Those are vendor descriptions, not evidence that the open-source package includes every function. They still establish close competing product directions.

[Keygraph platform comparison](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/docs/keygraph-platform.md).

Our more specific research candidate is an explanation that connects required behavior, a controlled failure, the responsible change, and lost test protection.

This remains an unproven contribution. We must compare the method with existing reviewers, security platforms, and test-quality research.

A general AI agent can also invoke Shannon and other tools. The distinction must be repeatable control and measurable results, rather than tool access.

[Earlier feature research](2026-10-03-feature-opportunities-deep-research.md), [Earlier method comparison](2026-10-03-review-method-source-comparison.md).

## Proposed next research checks

These checks require a later decision to begin experiments. No experiments were run in this pass.

1. Inventory candidate source modules, transitive dependencies, licenses, and expected benefit. Decide which capabilities justify adaptation.
2. Define common findings and evidence contracts. Assess existing report files as examples, rather than making report import the product foundation.
3. Select small Node.js applications with understood requirements and disposable environments.
4. Include a real new defect, an existing defect, an intended behavior, a blocked scan, and mismatched deployment evidence.
5. Compare source review, Shannon alone, a general agent with the same tools, and the proposed combined workflow.
6. Match available context, tool access, budgets, and human assistance across comparisons.
7. Measure correct findings, unsupported claims, missed defects, correct change attribution, repeatability, time, cost, and human review effort.
8. Assess containment, credentials, cancellation, and license obligations before managed scans enter the product.

Keep exploit evidence as untrusted input. Importing report commands must not execute them automatically.

Convert a useful witness into a separately reviewed, structured check before proposing controlled replay.

The current first-release specification remains unchanged. Selective source adaptation is the preferred research direction, subject to license and feasibility decisions.
