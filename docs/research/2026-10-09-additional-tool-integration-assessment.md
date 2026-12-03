# Additional tool integration assessment

Date: 9 October 2026, using the user's local date.

Status: primary-document and selected-source inspection. No installation, scan, model call, or runtime compatibility test was performed.

Licensing choices are excluded, as requested. This assessment addresses technical fit and proposed integration.

The later [10 October licensing pass](2026-10-10-quick-licensing-pass.md) qualifies these technical recommendations. The user selected original implementation for restricted source reuse. Shannon supplies functional research ideas; no code or prompt import is planned. Semgrep's engine and rules need separate treatment; CodeQL engine rights and Claude service terms require separate checks.

## Decision

Retain T3 as the GUI and harness foundation. Retain our engine as the authority for scheduling, requirements, observations, and finding states.

Implement our own security investigation, challenge, and reporting stages from the specification. Shannon is a functional research reference. Add bounded adapters for Semgrep Community Edition, OSV-Scanner, and Gitleaks to the planned first release.

Use Strix and PentAGI as additional design references. Their complete security workflows overlap our engine and are not required dependencies.

Keep Nuclei, CodeQL execution, and browser automation as later extensions. Preserve an import boundary for external findings without trusting their verdicts automatically.

These recommendations are proposed design decisions. Their benefit, compatibility, and resource use require later validation.

## Integration choices

| Tool | Useful role | Proposed connection | Initial decision |
| --- | --- | --- | --- |
| Shannon | Source investigation, challenge, structured findings, reporting | Independently implement useful behavior through our runner and evidence ports | Functional research reference; no source or prompt import |
| Strix | Security investigation and linked HTTP evidence | Adapt validation patterns; assess a contained runner only later | Reference and selected patterns |
| PentAGI | Tool orchestration, task traceability, contextual memory | Assess interface patterns; avoid importing its entire service stack | Reference |
| Semgrep CE | Repeatable source-rule checks | Pinned CLI and local rules in a managed diagnostic container | First-release adapter |
| OSV-Scanner | Known dependency advisories | Pinned CLI with recorded advisory data | First-release adapter |
| Gitleaks | Possible secrets in included content | Directory scan with sanitization before persistence | First-release adapter |
| Nuclei | Repeatable application checks from templates | Later scoped runner with reviewed templates | Later extension |
| CodeQL | Query-based source investigation | Imported SARIF first; managed database creation later | Later extension |
| StrykerJS | Mutation comparison for test protection | Optional managed specialist check and evaluation baseline | Retain the earlier assessment |
| fast-check | Properties and valid asynchronous schedules | Generated bounded checks within Vitest | Retain the earlier assessment |
| tester-army/e2e | Browser actions and checks | Later browser profile | Retain the earlier assessment |

## 1. Strix: useful evidence patterns, substantial overlap

Its documentation describes local Docker-based security agents, browser and proxy tools, headless operation, and live findings.

I inspected `strix/tools/reporting/tool.py`. It validates relative locations and HTTP exchange references against the current proxy project.

Unknown exchange identifiers are rejected. A proxy outage causes those references to be omitted with a warning, rather than accepted without verification.

[Strix repository](https://github.com/usestrix/strix), [inspected reporting source](https://raw.githubusercontent.com/usestrix/strix/main/strix/tools/reporting/tool.py).

Adapt the reference-validation pattern to our immutable observation store. Preserve the rejected reference and reason in task diagnostics.

For active verification, bind an exchange to the review, target instance, application build, and test identity.

An existing HTTP exchange proves that an exchange was recorded. It does not alone prove an authorization violation or the author's claimed impact.

Required proof-of-concept text is also different from an executed check. Our engine must retain this distinction when importing results.

Do not embed the full agent graph initially. It would duplicate routing, progress, budgets, and target control while adding another runtime.

Later adoption requires a recorded local fixture, cancellation checks, scope enforcement, and an adapter that preserves actual producing configuration.

This is selective source inspection. It does not establish all Strix behavior, accuracy, or sandbox properties.

## 2. PentAGI: orchestration reference, rather than a second platform

Its primary documentation describes autonomous and guided security workflows, API access, provider configuration, and persistent memory.

The optional Graphiti integration is documented as beta and asynchronous. The documentation distinguishes it from the primary memory store.

Its OpenAI integration is documented as Chat Completions based. Do not copy that choice into every model connection.

[PentAGI documentation](https://raw.githubusercontent.com/vxcontrol/pentagi/master/README.md), [inspected provider configuration](https://raw.githubusercontent.com/vxcontrol/pentagi/master/backend/pkg/providers/openai/config.yml).

Our first engine should use recorded relationships in SQLite. Add semantic retrieval only after measuring a repeated investigation that needs it.

Retrieved memory supplies a lead. It cannot replace evidence tied to the current code and execution conditions.

Preserve task identity, tool request, result, and attempt history. Those patterns are useful without adopting its GUI, database stack, or agent orchestration.

OpenAI's official documentation specifies Responses for tool calling with GPT-6.1 Sol. The connection must preserve the selected model's protocol requirements.

[Official function-calling documentation](https://developers.openai.com/api/docs/guides/function-calling).

Structured results also require refusal and incomplete-response handling. Local validation remains necessary for references and evidence relationships.

[Official structured-output documentation](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses).

The PentAGI inspection covered documentation and one configuration file. It was not a full source extraction audit.

## 3. Semgrep CE: a focused source signal

The official CLI supports JSON output, local configurations, resource controls, and disabled metrics. Its documentation identifies scan errors and skipped inputs.

The current language table describes CE JavaScript and TypeScript analysis as limited to a single function. Do not promise cross-file analysis from CE.

[CLI reference](https://docs.semgrep.dev/cli-reference), [language support](https://docs.semgrep.dev/semgrep-ce-languages), [JSON and SARIF fields](https://docs.semgrep.dev/semgrep-appsec-platform/json-and-sarif).

Run a small reviewed rule set inside the managed diagnostic environment. Pin the executable, image, rules, and rule configuration.

Disable network access and metrics during the scan. Refresh trusted rules separately; repository content cannot select arbitrary remote rules or output URLs.

Normalize locations against the captured snapshot. Keep parser errors, timeouts, suppressions, and skipped files in coverage records.

Use alerts to select investigation. A match does not automatically establish input reachability, a continuing requirement, or an introduced regression.

Evaluate the value added beyond the same reviewer without Semgrep. A large rule set can increase workload without improving useful findings.

## 4. OSV-Scanner: dependency facts with honest applicability

OSV-Scanner documents lockfile scanning and machine-readable output. It can match against cached advisory databases in offline mode.

The inspected call-analysis documentation describes Go and Rust support. It does not establish JavaScript or TypeScript reachability analysis.

[Source scanning](https://github.com/google/osv-scanner/blob/main/docs/scan-source.md), [output](https://github.com/google/osv-scanner/blob/main/docs/output.md), [offline option](https://google.github.io/osv-scanner/usage/).

Use exact installed versions from supported lockfiles. Record advisory identifiers, aliases, database digest, refresh time, and matching conditions.

Refresh advisory data in a separate service with controlled network access. The scan itself receives a fixed database and no provider credentials.

A database refresh produces an input event. Reassess affected repositories without requiring a code edit.

Default enabled refreshes to once per 24 hours. An unavailable refresh keeps the earlier data with a visible age and failure status.

Offline data has coverage and age limits. Missing data must produce an unavailable assessment, rather than an empty clean result.

For Node.js, application applicability remains a separate investigation. An affected package is not equivalent to an observed application exploit.

Evaluate duplicate advisories, development-only dependencies, protected deployment conditions, and unsupported lockfiles.

## 5. Gitleaks: useful secret detection with controlled outputs

Its CLI documents directory, Git, and standard-input modes. It supports structured reports and redaction of logs and standard output.

The documented redaction scope does not justify assuming that every stored report field is safe.

[Gitleaks repository and CLI documentation](https://github.com/gitleaks/gitleaks).

Scan the included snapshot with a pinned local configuration. Avoid a history-wide scan for every save.

Sanitize report content before logging, persistence, model input, or export. Use synthetic canaries to test raw output and stored artifacts separately.

Keep enough location and detector information for a developer to inspect the source locally. Display masked values.

Report a possible exposed secret. Do not contact the issuer or claim that the value is a working credential.

Repository exclusions remain visible. This scan cannot establish that every secret has been detected.

## 6. Nuclei: later active checks with reviewed templates

Nuclei documents JSONL output, template filters, rate limits, and separate code, browser, and interaction options.

Its interaction feature can use external observation services. These options do not fit our default isolated application profile.

[Nuclei runtime documentation](https://docs.projectdiscovery.io/opensource/nuclei/running).

Later support should accept registered template identifiers, rather than arbitrary paths, URLs, or commands from a model.

Bind the runner to the prepared application target. Disable external interaction, template updates, code execution, and unrelated protocols.

Enforce network scope outside the template engine. A template signature or valid syntax does not establish safe behavior within our target contract.

A template match becomes an observation. The finding still needs an applicable expectation, captured conditions, and meaningful controls.

The first active profile remains direct HTTP access-control checks. It does not require a Nuclei integration to function.

## 7. CodeQL: useful later, with a separate preparation cost

The official CLI workflow creates a source database, executes queries, and emits SARIF results.

[CodeQL CLI workflow](https://docs.github.com/en/code-security/concepts/code-scanning/codeql/codeql-cli).

Start with a validated import contract if a user already has results. Bind them to known source and query inputs.

Reject unmappable source locations and unknown revisions. Keep external findings as external observations until our investigation establishes their meaning.

Later managed execution needs a pinned extractor, query packs, database preparation profile, and resource measurements.

Do not add database creation to the automatic path before measuring its cost. This pass makes no licensing recommendation.

## Shared adapter contract

Every selected diagnostic accepts a snapshot identifier, trusted tool configuration, remaining limits, and cancellation signal.

Every result records tool version, image digest, configuration digest, input identity, termination, sanitized artifacts, diagnostics, and scope.

Tool execution and result interpretation are separate stages. Findings retain the producing tool and model identities.

Deduplication links compatible claims without deleting their separate observations. Matching titles, CWE values, or locations alone are insufficient.

A valid JSON or SARIF file establishes readable structure. It cannot establish truth, freshness, complete coverage, or application impact.

Tool flags supplement worker controls. They cannot replace container limits, target boundaries, or output sanitization.

## Extraction and integration gates

For a diagnostic adapter, replay one positive case, one negative case, a malformed report, a partial report, and cancellation.

For imported security findings, test missing HTTP references, unknown snapshots, conflicting observations, and missing runtime evidence.

For source adaptation, first separate validation from provider-specific tool registration. Verify status meaning before connecting live model output.

Pin selected source revisions and executable image digests during implementation. Floating branches inspected here are not approved build inputs.

These gates are included in the revised specification, validation plan, and implementation plans. They have not been run.

## Effect on the distinct contribution

Strix and PentAGI reinforce existing overlap in automated investigation, orchestration, evidence, and provider flexibility.

Those features are useful product capabilities. They cannot alone support a uniqueness claim.

Keep the lost-scenario explanation as the specific contribution to evaluate. Include selected tool signals in comparisons under equivalent aggregate budgets.

If tools improve detection but increase unsupported claims or assessment effort, narrow their rules or remove them from the default path.
