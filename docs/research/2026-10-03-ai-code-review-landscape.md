# AI code review: research and product options

Research date: 3 October 2026.

Audience: small software teams, individual developers, and open-source maintainers.

Status: research report and product hypotheses. This report is not an approved product specification.

Scope correction: the user wants an automated AI code reviewer. Verification is a component of that reviewer.

Overlap with existing products is acceptable. The product must also include a meaningful, original contribution. The earlier standalone-verifier recommendation is superseded.

The user requires a GUI, API capabilities, and model provider keys supplied through the product. Different tasks can use different providers and models.

The earlier CLI-first proposal is superseded. See the [T3 Code integration research](2026-10-03-t3code-gui-provider-integration.md) for source evidence and proposed reuse options.

## 1. Main finding

The general concept has substantial competition. Repository context, review agents, rules, test generation, and evidence checks already exist in other products.

Even execution on the old and new code has direct competitors. Existing capabilities can form the review foundation.

The revised product question is:

> Can an automated reviewer find useful defects and add a distinct method for examining behaviour and the checks that protect it?

The reviewer would accept a repository change, discover candidate problems, investigate them, and produce useful review findings.

The proposed distinct feature examines behaviour changes together with changed tests and expected-result evidence. Its originality and benefit still need evaluation.

The research does not establish commercial demand. This limit does not change the user's product goal.

## 2. Research method and limits

Your pasted note supplied starting questions. It did not supply verified facts or an agreed design.

I inspected public repositories, selected source files, official documentation, product pages, and research papers. I also searched for close matches to proposed differences.

The research includes three evidence types:

| Evidence type | What it establishes | What it does not establish |
| --- | --- | --- |
| Public source code | A visible implementation at the inspected revision | Reliability across all repositories |
| Official product documentation | A documented or advertised feature | Independent accuracy or user benefit |
| Research study | Results within its method and sample | Results for every current tool or team |

Product recommendations below are my inferences from these sources.

I did not install the products or run comparative reviews. Thus, this report is a source-based comparison, not a performance test.

Repository links use moving branches. Product pages can change. An evaluation must record exact tool versions, model versions, settings, and repository commits.

I interpreted “Alibaba opencode” as Alibaba OpenCodeReview, at `alibaba/open-code-review`. That interpretation fits the review project in your note.

The local project directory contained no visible project files from the file inventory. It was not a Git repository when inspected.

### Language

The report uses short sentences, direct statements, and consistent technical names. These follow the selected STE writing rules.

STE descriptive writing permits up to 25 words per sentence. It also separates related information into short paragraphs. Full dictionary conformity was not audited. [ASD-STE100, Issue 9](https://www.asd-ste100.org/assets/files/ASD-STE100_ISSUE9.pdf)

### Technical names

| Name | Meaning in this report |
| --- | --- |
| Pull request, or PR | A proposed code change submitted for review |
| Finding | A reported problem in a code change |
| Candidate finding | A possible problem that still needs checks |
| False positive | A reported defect that is not a real defect |
| Regression | A change that breaks required existing behaviour |
| Base | The selected code revision before the change |
| Head | The selected code revision after the change |
| Test oracle | The rule that determines the expected test result |
| Assertion | A test statement that checks an expected result |
| Fixture | Test data or test setup |
| Differential test | The same test executed on two code revisions |
| Mutation test | A test that changes code deliberately to check whether tests detect the change |
| Precision | The fraction of reported defects that are real defects |
| Recall | The fraction of known defects that the system finds |
| Abstention | A result that states that the evidence is insufficient |
| MCP | A protocol through which AI tools can use other tools and services |

## 3. The current product landscape

The table describes source evidence. It does not rank product accuracy.

| Project or product | Documented function | Consequence for your project |
| --- | --- | --- |
| [Alibaba OpenCodeReview](https://github.com/alibaba/open-code-review) | Configurable AI review, repository tools, structured comments, and a CLI | Model choice and local review are established features |
| [TesterArmy e2e](https://github.com/tester-army/e2e) | Web and mobile tests with agent actions and explicit assertions | A possible execution component, rather than a direct substitute for code review |
| [CodeRabbit](https://www.coderabbit.ai/blog/context-engineering-ai-code-reviews) | Code graphs, issue context, static tools, and generated verification scripts | Context and post-generation checks are already direct competition |
| [GitHub Copilot review](https://docs.github.com/en/copilot/concepts/agents/code-review) | Project context, instructions, skills, and MCP context | External requirements and repository rules are established capabilities |
| [Claude Code Review](https://claude.com/blog/code-review) | Multiple review agents and checks that filter suspected defects | Multiple agents and a second review pass are established approaches |
| [Cursor Bugbot](https://cursor.com/docs/bugbot) | PR review, previous-comment context, local review, and optional automatic repairs | Incremental review and repair loops are established functions |
| [Qodo](https://www.qodo.ai/) | Full codebase context, requirements gaps, rules, and independent review | The broad verification and governance position is occupied |
| [Greptile](https://www.greptile.com/blog/greptile-v3-agentic-code-review) | Agentic review with repository exploration | Repository search is a standard review component |
| [Greptile TREX](https://www.greptile.com/trex) | Sandbox setup, targeted execution, and evidence on review findings | Runtime verification has a direct commercial competitor |
| [PR-AF](https://github.com/Agent-Field/pr-af) | A review plan for each PR, focused agents, evidence, and challenges to findings | Planning, specialist agents, and critics also exist in open-source tools |
| [edgeverdict](https://github.com/anp0429/edgeverdict) | Generated tests, execution results, CLI, GitHub reporting, and MCP | Executable findings already have a close open-source competitor |
| [ShipCheck](https://useshipcheck.dev/) | Behaviour contracts, history, evidence policy, and base/head execution | Persistent behaviour rules and differential verification are already advertised |
| [PRoove prototype](https://lablab.ai/ai-hackathons/ibm-bob-2-hackathon/brute/proove) | Base/head regression tests and a checked repair in a controlled project | Even a small TypeScript proof workflow has a close prototype |
| [TestSprite](https://www.testsprite.com/) | App exploration, tests, PR checks, and failure evidence | General agent testing is another crowded adjacent category |
| [Momentic](https://momentic.ai/blog/how-agentic-testing-works) | Agent testing and failure classification | Test failure diagnosis is also an existing product function |
| [StrykerJS](https://stryker-mutator.io/docs/stryker-js/incremental/) | Incremental mutation testing of changed code and tests | Test strength has an established deterministic tool |
| [Mutahunter](https://github.com/codeintegrity-ai/mutahunter) | Model-assisted mutation testing | AI-assisted test strength checks are also established |
| [Backcheck](https://github.com/VectorInstitute/backcheck) | Checks agent completion claims and test changes from session evidence | Checking whether an agent actually tested its work also has direct competition |

The original [PR Agent repository](https://github.com/The-PR-Agent/pr-agent) is another relevant open-source baseline. Its README distinguishes it from Qodo's current commercial product.

### Alibaba OpenCodeReview: the useful engineering details

The architecture combines fixed selection rules with model reasoning. It loads a diff, selects files, resolves review rules, and dispatches review work.

File grouping uses a model call. Fixed guards limit group size and recover omitted files. Thus, every pipeline step is not deterministic.

The documented default filters exclude some test files. An include rule can override those filters. The selected review scope needs inspection. [Architecture](https://github.com/alibaba/open-code-review/blob/main/pages/src/content/docs/en/architecture.md)

I also inspected the [selection source](https://github.com/alibaba/open-code-review/blob/main/internal/agent/selection.go). It records a selection decision for each input file.

The default tool registry exposes six tools. They search or read code, emit comments, or end the task. It contains no built-in test execution tool.

That is a statement about the inspected default registry. Extensions and host agents can add capabilities. [Tool registry](https://github.com/alibaba/open-code-review/blob/main/internal/config/toolsconfig/tools.json), [tool documentation](https://github.com/alibaba/open-code-review/blob/main/pages/src/content/docs/en/tools.md)

Alibaba publishes a review benchmark and reports a precision/recall trade-off. This is a useful baseline, but its reported ranking needs independent reproduction. [OpenCodeReview paper](https://arxiv.org/abs/2608.09290)

**Inference:** Alibaba is a plausible source of candidate findings. A separate verifier could use its output without rebuilding its review pipeline.

### TesterArmy e2e: actions and assertions have different roles

The framework drives web and mobile apps. A test can combine natural-language goals with explicit checks. The repository describes verified action replay and configurable models.

It also states that the project is still approaching version 1.0. API stability needs consideration if it becomes a dependency. [Repository](https://github.com/tester-army/e2e)

The documentation makes an important distinction. Verified `agent.act` steps can replay without model calls. `agent.assert`, `agent.waitFor`, and `agent.extract` still call a model. [Introduction](https://e2e.tester.army/docs)

The framework also supplies explicit `expect` assertions. These can check observable values with standard test conditions. [Assertion reference](https://e2e.tester.army/docs/reference/expect)

**Inference:** Agent actions can help reach a difficult app state. An explicit assertion should determine a critical expected result when practical.

Replay can reduce model calls. It does not establish that a test requirement is correct. A reusable action and a correct test oracle solve different problems.

TesterArmy may become useful for browser-level findings. It adds app setup and interface variation, so I would assess it after a unit-test prototype.

### The closest matches to the pasted concept

CodeRabbit describes graphs, issue requirements, feedback memory, static tools, and sandbox verification scripts. Its description overlaps several central parts of your note. [CodeRabbit context engineering](https://www.coderabbit.ai/blog/context-engineering-ai-code-reviews)

Qodo describes rule discovery, rule management, and rule use during review. Rule memory alone is therefore a weak difference. [Qodo rule system](https://www.qodo.ai/blog/introducing-qodo-rule-system/)

Qodo announced version 3.0 on 1 October 2026. It includes local review loops through its Agentic Toolbox and a map of repository dependencies.

This announcement further weakens agent integration and change-impact mapping as exclusive product claims. [Qodo 3.0 announcement](https://www.qodo.ai/blog/introducing-qodo-3-0/)

Greptile TREX advertises targeted execution after dependency installation and service startup. It attaches logs, traces, and other observed evidence to PR findings.

The site labels TREX as beta. Its reported bug detection improvement is a vendor claim, rather than an independently reproduced result. [TREX](https://www.greptile.com/trex)

A public Axios PR contains a TREX report of the same reproduction on the parent revision and PR tip. It also records focused suite results.

This is concrete public workflow evidence. I did not independently execute its reproduction. It further weakens differential execution as an exclusive feature. [Axios PR 11121](https://github.com/axios/axios/pull/11121)

edgeverdict reports failing generated tests with observed output. Its README describes Vitest and pytest support, an auditor, and explicit execution failures.

It is a close technical baseline. Its benchmark and repository claims are author-reported results, not an independent evaluation. [edgeverdict README](https://github.com/anp0429/edgeverdict)

ShipCheck advertises versioned behaviour contracts, ownership, approvals, history, and differential execution. Its site labels the product as beta.

The site does not independently establish execution reliability across the repositories that you want to support. Its feature overlap still matters. [ShipCheck](https://useshipcheck.dev/)

PRoove describes the same test on actual base and head commits. It also tests a proposed repair before offering a suggestion.

The creator describes a controlled TypeScript/Vitest prototype. This is narrower evidence than a general-purpose production system. [Creator's project description](https://lablab.ai/ai-hackathons/ibm-bob-2-hackathon/brute/proove)

These projects prevent a defensible claim that executable AI review is new. They do not establish that the user problem is fully solved.

## 4. Evidence of current user problems

### 4.1 Developers reject substantial review feedback

A July 2026 study examined 31,073 CodeRabbit comment and feedback pairs across 239 repositories. It reported 36.4% accepted and 56.3% rejected.

Rejections included incorrect advice, repeated advice, scope problems, and disagreement with project practices. These reasons suggest work for developers who check the comments.

The rejection rate is not a false-positive rate. Correct advice can be rejected for other reasons. The study uses explicit feedback and partly automated labels.

It studies one product and open-source repositories. Its rate must not become a claim about every current reviewer. [CodeRabbit feedback study](https://arxiv.org/html/2607.03316v2)

**Product implication:** Human time spent checking findings is a better user metric than the number of comments produced.

### 4.2 Intended behaviour causes review disagreements

Another July study analysed 54,791 comments from five agents across 342 Python repositories. Incorrect suggestions and intentional design decisions were frequent unresolved discussion patterns.

Long, complex comments were less likely to produce action. This is an association in that sample, not proof that short comments fix correctness. [Developer response study](https://arxiv.org/abs/2607.21997)

**Product implication:** A finding needs a clear expected result and a source for that expectation.

### 4.3 Another model is an imperfect judge

CRJudgeBench was submitted on 29 September 2026. It tests whether a model can identify plausible but incorrect review comments.

Its Sentinel agent collects repository evidence. It reports 76.60% accuracy on a 359-item test set. The benchmark includes expert-checked comment perturbations.

This recent preprint remains under review. It supports further investigation, rather than a production accuracy guarantee. [CRJudgeBench](https://arxiv.org/abs/2609.37216)

**Product implication:** A critic can improve investigation, but model agreement should not determine the final evidence status.

### 4.4 Requirement checks can produce incorrect defects

A February 2026 preprint found that models can reject correct implementations against natural-language requirements. More elaborate review prompts sometimes increased this error.

The paper tests an execution-based filter. It also describes limits from incomplete tests and ambiguous requirements.

Its experiments use programming benchmarks. The results do not directly measure whole-repository PR review. [Requirement conformance study](https://arxiv.org/html/2603.00539v1)

**Product implication:** More instructions and more reasoning are not sufficient evidence of a better reviewer.

### 4.5 Test execution is insufficient without a useful assertion

A September 2026 preprint examines more than 6,000 faulty generated programs. It tests coverage and mutation criteria across five models and four benchmarks.

The authors identify weak test oracles as a major detection limit. Test execution can reach faulty behaviour without an assertion that detects it.

The study concerns generated programs under its benchmark conditions. It does not establish that mutation testing is ineffective for all real projects. [Test criteria study](https://arxiv.org/abs/2609.09315)

Test oracle generation is also established research. TOGLL evaluates oracle correctness and strength on Java projects, with an ICSE 2025 publication. [TOGLL](https://arxiv.org/abs/2405.03786)

**Product implication:** The product must check why an assertion is valid, as well as whether its test runs.

## 5. The unsolved question within the concept

The most useful question is about the validity of the evidence:

> Does this finding describe a required behaviour, and do these results support that exact finding?

A failing test can have several causes:

- The code violates a valid requirement.
- The expected result is wrong.
- The input is outside the supported domain.
- A mock does not represent the real dependency.
- The test environment is broken.
- The result varies between runs.

A model-written test can encode a model-written mistake. Removing the model from result classification does not remove that mistake from the assertion.

Similarly, a passing test only establishes the checked result for the tested scenario. It does not establish that the entire change is safe.

This is a reasoning conclusion supported by the test-oracle studies. It is not a claim that no competitor handles these causes.

### Differential results need careful interpretation

This table assumes the same valid test and comparable setup on both revisions.

| Base result | Head result | Permitted interpretation |
| --- | --- | --- |
| Pass | Fail | A behaviour changed; requirement evidence must determine whether this is a regression |
| Fail | Fail | The test does not establish a newly introduced defect |
| Fail | Pass | The changed code satisfies this check where the base did not |
| Pass | Pass | This test did not reproduce the suspected failure |
| Setup error | Any result | The comparison is incomplete |
| Variable result | Variable result | The evidence needs further investigation |

An intentional behaviour change can produce pass/fail results. Thus, pass/fail results alone must not become a “proven bug” label.

A new feature may have no comparable base implementation. It needs a requirement-conformance check rather than a regression verdict.

SWE-bench already uses before/after test results for repair evaluation. That supports the method, but it does not establish novelty for a review product. [SWE-bench method](https://www.swebench.com/original.html)

## 6. Revised product structure

The product remains an automated AI code reviewer. The following features support that product; they are not separate replacement products.

| Part | Responsibility | Relationship to existing work |
| --- | --- | --- |
| Review foundation | Read the change, relevant repository code, tests, rules, and stated intent; discover candidate defects | Overlap is accepted |
| Investigation | Check code paths, requirements, contradictory evidence, and selected executable scenarios | Existing agents and verifiers provide useful baselines |
| Reporting | Explain useful findings, affected behaviour, evidence, limits, and review scope | Standard product capability |
| GUI and provider routing | Configure model connections and task assignments; inspect progress, findings, and evidence | The accepted foundation combines T3 Code harnesses and custom model API connections |
| Proposed distinct feature | Examine behaviour changes and loss of test protection together, with a concrete witness where possible | A research candidate requiring close comparison |

### Proposed distinct feature: behaviour and test protection

A PR can change production code and the tests that check it. A passing updated suite can conceal a required behaviour change.

The proposed feature would connect four things: the required behaviour, production change, changed check, and a concrete input showing the effect.

It would investigate whether the changed check can still detect a violation of the requirement. Test deletion alone does not establish a defect.

The method could compare compatible old and new checks, restore a relevant assertion, or introduce a targeted violation in a disposable checkout.

These techniques already have prior work. Their inclusion does not by itself establish originality.

The research must identify a specific method or supported failure class that the closest tools do not already cover equivalently.

For an intended behaviour change, the reviewer must identify the changed requirement. It must not treat every difference from old behaviour as a regression.

### Close matches for further inspection

Backcheck, StrykerJS, and Mutahunter remain relevant. Two additional projects have direct overlap.

[Proof-of-Work](https://github.com/Rajveerx11/proof-of-work) describes test weakening checks, execution, and optional mutation testing. These are documented capabilities, not independently reproduced performance.

[Swarm Verify](https://github.com/moonrunnerkc/swarm-orchestrator) describes requirement contracts and checks challenged with mechanical mutations and known violations.

Its current README distinguishes ordinary regression results from optional challenge results. Older indexed descriptions must not substitute for its current implementation.

A later [source comparison](2026-10-03-review-method-source-comparison.md) confirms that Swarm Verify also restores old tests over changed source.

That comparison narrows our candidate contribution. Old-test restoration and requirement challenges cannot establish originality by themselves.

Neither an evidence report nor challenged tests can be claimed as an exclusive feature on this evidence.

Access checks and requirement-conflict detection remain possible later specialist features. They do not change the identity of the product.

## 7. Proposed first reviewer concept

The audience remains small software teams, individual developers, and open-source maintainers.

The proposed promise is:

> Review a code change, find useful problems, investigate the evidence, and explain required behaviour that may have lost protection.

The proposed first scope is TypeScript and JavaScript repositories with working Vitest tests. The reviewer discovers findings without requiring a supplied review comment.

The GUI is part of the requested product. A shared engine should serve the GUI and application API.

Provider and model assignments belong to a recorded review configuration. They must not require changes to the core review workflow.

### Proposed review sequence

1. Record the repository, exact base/head commits, and stated change intent.
2. Read the diff, related code, tests, and repository rules.
3. Identify affected behaviour and candidate defects.
4. Inspect changed checks for possible loss of required protection.
5. Find expected-result sources and search for contradictory evidence.
6. Investigate selected candidates within the execution and model budgets.
7. Validate generated assertions and relevant test setup where practical.
8. Compare revisions or test protection when the comparison is valid.
9. Publish useful findings with evidence status, affected behaviour, and limits.
10. Export suitable regression tests and check later repairs against retained evidence.

A finding can have useful source evidence without executable reproduction. The report must distinguish those evidence types.

Setup errors must remain visible. An unresolved execution check must not become an assertion that no defect exists.

The proposed distinct feature supplements general defect discovery. It must not restrict the reviewer to PRs that edit tests.

### Example evidence report

This is an illustrative scenario, not an executed result.

| Field | Example |
| --- | --- |
| Claim | A user can read another user's unpublished document |
| Expected behaviour | Only the owner can read an unpublished document |
| Requirement source | Maintainer-approved API requirement, at a recorded revision |
| Fixture | User A, user B, and a document owned by user B |
| Test action | User A requests user B's unpublished document |
| Base observation | Access denied |
| Head observation | Document returned |
| Control | User B can still read the same document |
| Finding status | Reproduced regression under the stated requirement and fixture |
| Evidence | Exact commits, test source, request results, environment, and run logs |

For the proposed distinct feature, the report would also identify a changed check that no longer detects this violation, when applicable.

The requirement must remain valid for the new revision. An old test alone cannot establish that requirement.

### Result states

| State | Meaning |
| --- | --- |
| Supported by source evidence | Repository evidence supports the finding; executable reproduction was not obtained |
| Reproduced regression | A valid comparison reproduces a violation of required existing behaviour |
| Reproduced requirement violation | The changed code fails a valid requirement check; base comparison is not applicable |
| Contradicted | Specific counter-evidence disproves the original claim under its stated conditions |
| Not reproduced | The attempted test did not reproduce the claim |
| Inconclusive | The requirement, setup, test, or available budget was insufficient |

“Not reproduced” must remain distinct from “contradicted.” An unsuccessful reproduction attempt is not proof that a defect cannot occur.

### Small scope

The first concept includes:

- TypeScript and JavaScript repositories with Vitest.
- A repository diff or PR as the review input.
- A GUI for provider setup, task assignments, progress, findings, and evidence.
- User-supplied provider keys with separate secret storage.
- A shared review engine and proposed application API for automation.
- Automated finding discovery and repository investigation.
- A bounded implementation of the proposed distinct feature, after its design is agreed.
- Existing test setup and fixtures.
- A recorded test and evidence report.
- User-defined time and model budgets.
- A clear scope and incomplete-result summary.

The proposed first concept defers automatic code repairs, mobile execution, and multiple language support.

The user subsequently accepted a local GUI and server. Team-managed and hosted deployments remain possible later work.

Those features do not need to be rejected permanently. They should follow evidence that the first workflow is useful.

### Execution boundary

Source checkouts separate revisions. They do not by themselves isolate code execution.

Untrusted PR execution needs an unprivileged environment. Model credentials and repository write credentials must remain outside that environment.

GitHub documents real attacks caused by privileged workflows executing untrusted PR code. Generated reports also remain untrusted inputs for a publisher. [GitHub Security Lab](https://securitylab.github.com/resources/github-actions-preventing-pwn-requests/)

A hosted publisher would be a separate later component. The first research prototype does not need to publish comments automatically.

## 8. How to evaluate the automated reviewer

### Stage 1: Confirm the user problem

A useful interview sample would include small teams and active open-source maintainers. It should include people who already use automated review.

The interview should use recent concrete cases across ordinary review and the proposed distinct feature:

- A review comment that took time to disprove.
- A real defect that needed a reproduction before the author accepted it.
- A test whose expected result caused disagreement.
- A repository setup that prevented automated execution.
- A defect missed during review.
- A passing suite whose changes removed a required check.
- An intended behaviour change that produced an incorrect review warning.

The useful measurements are time, repeated steps, existing tools, and the final decision.

Positive reactions to an idea are weaker evidence than access to a real review workflow and repeated use.

No interviews or external messages were performed for this report.

### Stage 2: Compare complete review on the same PRs

Every primary baseline must discover findings from the same repository change. A manually supplied finding is not the product's required input.

Compare a capable repository agent, a reproducible reviewer such as Alibaba, and the proposed reviewer.

Include the team's current commercial tool when access permits. Record actual versions, settings, tools, and execution budgets.

Measure overall discovery and reporting. Also report performance on the specific failure class targeted by the proposed distinct feature.

### Stage 3: Isolate the verification component

Use the same candidate findings for every verification approach. Include valid findings, incorrect findings, and ambiguous requirements.

Compare:

- A capable repository agent with code search and test execution.
- That agent with a focused investigation protocol.
- The proposed verifier with requirement checks and differential results.

This experiment isolates the value of verification. It should not compare a capable pipeline only against a weak diff-only prompt.

This is a component experiment. It cannot replace the complete-review comparison or establish the reviewer's discovery recall.

### Stage 4: Compare developer workflows

Compare developer review effort with and without the automated reviewer. Include edgeverdict and specialist tools for the relevant component comparisons.

Include the team's current commercial reviewer if access permits. TREX is a particularly relevant execution baseline. Actual configuration matters more than a marketing comparison.

CodeRabbit currently offers free reviews for public repositories. Price alone is therefore a weak position for open-source maintainers. [CodeRabbit pricing](https://www.coderabbit.ai/pricing)

### Dataset design

Start with a small feasibility set from several real repositories. It should expose environment failures before a large evaluation starts.

Then use a larger held-out set and a prospective pilot. Separate repositories between development and evaluation where practical.

The evaluation should include:

- Confirmed regression cases with valid base/head pairs.
- Correct changes with tempting but incorrect findings.
- Intentional behaviour changes.
- Defects that existed before the PR.
- New features with no valid base comparison.
- Tests with invalid assertions or unrealistic mocks.
- Joint code and test changes that remove required protection.
- Legitimate test rewrites with equivalent protection.
- Repository setup failures and variable test results.

Do not expose a later fix, issue answer, or reference test to the candidate generator. That would leak the answer into the evaluation.

Historical bug-fix parents are not automatically bug-introducing PRs. Their labels must reflect the actual evaluation question.

Public benchmarks can help, but their limitations matter. Martian documents judge limits, static data, contamination risks, and incomplete reference findings. [Code Review Bench methodology](https://github.com/withmartian/code-review-benchmark/blob/main/methodology/full.md)

### Measurements

| Measurement | Definition | Why it matters |
| --- | --- | --- |
| Human review time | Time to reach a correct decision about the finding | Direct user benefit |
| Published precision | Real defects divided by all published defect claims | Cost of false alarms |
| Valid-finding retention | Retained true findings divided by true candidate findings | Component cost of suppressing useful advice |
| Discovery recall | Found known defects divided by all known defects | Primary complete-review measure |
| Oracle error rate | Invalid expected results divided by generated test proposals | Whether tests manufacture defects |
| Replay success | Evidence tests that another developer can reproduce | Practical trust |
| Setup completion | Supported repositories reaching usable execution results | Real integration quality |
| Abstention rate | Inconclusive cases divided by all investigated cases | Scope that remains unresolved |
| Cost per useful finding | Model and execution cost divided by useful confirmed findings | Economic feasibility |
| Latency | Median and slow-run investigation time | Workflow delay |

Setup errors must remain in the reported denominator. Removing them would overstate support.

Test execution success must not be labelled perfect precision. Human checks still need to validate the expected result.

Two reviewers should judge a blinded sample. They should record disagreements and resolve them against the requirement and repository evidence.

An AI judge can assist with evaluation. It should not be the only source of correctness labels.

### Decision rule

The next build should follow evidence of useful automated discovery, acceptable false alarms, and a distinct contribution with measured benefit.

The users should also accept the exported tests and use the workflow again.

If a proposed distinct feature matches existing work, revise that feature or its method. Keep the automated reviewer as the product goal.

## 9. What could become difficult to copy

Models, prompts, critics, and test generation are available to competitors. They are useful components, but weak lasting advantages.

Possible accumulated advantages include:

- A public corpus of valid and invalid review findings.
- Maintainer-checked expected results and requirement sources.
- Reliable test adapters for specific repository patterns.
- Small reproducible tests with environment records.
- Measured results on unseen repositories.
- A simple workflow that existing review tools can use.

These advantages require real use and evaluation. They do not exist merely because an architecture includes them.

## 10. Revised next steps

The automated review foundation and the distinct contribution should be developed as related research tracks.

Define the minimum useful reviewer first: repository input, finding discovery, investigation, evidence status, and actionable reporting.

Include the requested GUI, provider settings, task routing, and API boundary. Assess T3 reuse alongside the review engine design.

Then inspect the closest implementations for behaviour and test-protection review. Compare their exact methods and limitations with concrete PR cases.

Select a specific original contribution after this comparison. Do not claim novelty from an unfamiliar product name or a new interface.

Evaluate complete review and the distinct component separately. Useful ordinary findings remain part of the product even when test changes are absent.

After conversational design agreement, write and review the specification. Then prepare the implementation plan and build the agreed experiment.
