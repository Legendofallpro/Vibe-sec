# Review method: focused source comparison

Date: 3 October 2026.

Status: research and design input. This document is not an approved product specification.

## Product direction

Build an automated AI code reviewer for small teams, individual developers, and open-source maintainers.

The product includes a local GUI, an application API, and model selection for each task. The user supplies provider keys.

Provider support combines T3 Code harness integrations with custom model API connections. Examples include Claude, Codex, OpenCode, DeepSeek, and OpenRouter.

The user selected TypeScript and JavaScript projects using Node.js for the first release.

Verification remains part of the reviewer. The reviewer must discover findings from a code change without supplied findings.

## Result of the comparison

Checking test weakening is established work. Restoring old tests against changed code is also implemented in a close comparison project.

Generating a requirement-based test and comparing two revisions is already present in a review prototype.

These functions can form our foundation. Their inclusion does not establish the required original contribution.

The narrower candidate is an automated explanation of lost scenario protection, supported by controlled execution and requirement evidence.

Its contribution and developer benefit remain hypotheses. This inspection does not establish global uniqueness or comparative performance.

## Inspection method

I downloaded public source into temporary directories. I read relevant implementation paths without installing dependencies or executing project code.

The inspection covers the paths listed below. It is not a complete audit of each project.

| Project | Inspected revision | Relevant source |
| --- | --- | --- |
| Backcheck | `9d796e4f0e6b9a2bc7ce1aca48ab46aa27366f17` | [Test integrity scanner](https://github.com/VectorInstitute/backcheck/blob/9d796e4f0e6b9a2bc7ce1aca48ab46aa27366f17/src/tamper.rs) |
| Proof-of-Work | `befcfdd7d6d323c4c11b76e82b80f174abfca1eb` | [Assertion detector](https://github.com/Rajveerx11/proof-of-work/blob/befcfdd7d6d323c4c11b76e82b80f174abfca1eb/proofofwork/core/detector/asserts.py), [mock detector](https://github.com/Rajveerx11/proof-of-work/blob/befcfdd7d6d323c4c11b76e82b80f174abfca1eb/proofofwork/core/detector/mocks.py) |
| Oracle Gate | `b09206ca3dfb0f2a0c3ca2813139ed791d533bf5` | [Conformance checker](https://github.com/Jott2121/oracle-gate/blob/b09206ca3dfb0f2a0c3ca2813139ed791d533bf5/tool/oracle_gate/conformance.py), [survivor triage](https://github.com/Jott2121/oracle-gate/blob/b09206ca3dfb0f2a0c3ca2813139ed791d533bf5/tool/oracle_gate/survivors.py) |
| Swarm Verify | `7d8f018e5774325b658018c151cfa4c09f78341d` | [Independent verification](https://github.com/moonrunnerkc/swarm-orchestrator/blob/7d8f018e5774325b658018c151cfa4c09f78341d/src/gates/independent-verification.ts), [requirement challenges](https://github.com/moonrunnerkc/swarm-orchestrator/blob/7d8f018e5774325b658018c151cfa4c09f78341d/src/gates/goal-challenges.ts) |
| PRoove | `a183a2deadebcd1e8231176e1dea556f1224001b` | [Review flow](https://github.com/yiaany/PRoove/blob/a183a2deadebcd1e8231176e1dea556f1224001b/bot/review.ts), [execution engine](https://github.com/yiaany/PRoove/blob/a183a2deadebcd1e8231176e1dea556f1224001b/bot/proof.ts) |

## Implemented overlap

### Backcheck

The inspected scanner reads recorded test edits. It detects added skip markers, removed cases, reduced assertion counts, and selected weaker assertion forms.

It includes exceptions for formatting and possible renames. These reduce false alarms from simple text patterns.

This scanner does not execute a suspected lost scenario. That observation concerns this module, rather than every possible external integration.

### Proof-of-Work

The assertion detector checks known tautologies and net assertion removal. The mock detector flags overlap between mock targets and changed source modules.

The mock detector explicitly describes its result as a heuristic. Mocking a collaborator can be legitimate.

The inspected mutation wrapper calls available mutation tools under a time limit. It does not implement targeted, incremental mutation selection itself.

These functions already cover important parts of the broad test-protection idea.

### Oracle Gate

The conformance checker verifies evidence completeness, declared metric floors, revision ancestry, and artifact hashes.

It explicitly separates these checks from the truth of declared values and software correctness.

Its survivor triage supports changed-file scope and explanations bound to exact mutant identifiers and source hashes.

Thus, revision-bound evidence and explicit handling of surviving mutations are established mechanisms.

### Swarm Verify

The inspected verification flow restores base versions of changed or deleted test files over the submitted source.

It compares resulting failures with base failures. It can identify tests whose edits prevented a newly failing result.

The source explicitly distinguishes intended behavior changes from weakened checks. It requires requirement evidence to resolve that distinction.

Its requirement challenges compare controls and candidates. They also test mechanical mutations and declared violating fixtures.

The test-integrity logic checks counts, skips, and coverage. Separate controls handle some new specifications and legitimate assertion changes.

This is a direct overlap. We must not claim that restoring old tests or challenging requirement checks is our invention.

### PRoove

The review flow reads a requirement document and a production diff. A model proposes a finding and a test.

The engine executes that test against two revisions. It retains the test for later repair checks.

The surrounding workflow limits inputs to a known checkout demonstration. Its execution path recognizes required fixture files.

Therefore, the source demonstrates the method. This inspection does not establish general repository support or measured review quality.

## Relevant research and tooling

StrykerJS tracks changes to code and tests for incremental mutation testing. We should reuse or compare this capability when appropriate.

[StrykerJS documentation](https://stryker-mutator.io/docs/stryker-js/incremental/).

Delta debugging already reduces failure-inducing inputs and changes. A smaller explanatory patch would use this established principle.

[Original research overview](https://st.cispa.saarland/dd/).

TestEvo-Bench evaluates test generation and test updates as code evolves. Its published snapshot concerns Java projects.

It can inform case design. It is not a ready evaluation set for our selected Node.js scope.

[TestEvo-Bench paper](https://arxiv.org/abs/2607.02469).

## Candidate distinct contribution

The candidate should explain a specific scenario that a test change stopped checking. A generic weakening warning is insufficient.

The proposed process is:

1. Discover a candidate defect from the repository change.
2. Identify an expected result and cite its source. Record conflicting intent evidence.
3. Identify relevant changed tests, input data, mocks, fixtures, or expected values.
4. Execute a focused witness against the submitted code. A witness is a concrete check of the claimed failure.
5. Compare compatible revisions or test variants in disposable environments.
6. Find a small test-only intervention that exposes the same violation. Keep submitted production code fixed during this comparison.
7. Record the intervention, requirement evidence, outcomes, and limitations with the finding.

The expected difference is a complete explanation of the concealed scenario. The underlying execution, mutation, and reduction methods have prior work.

This proposed flow is an engineering contribution to test. It is not a claim of a new fundamental algorithm.

### Illustrative case

A documented rule requires permission checks for ordinary users. A change removes the check and changes a test fixture to use an administrator.

The assertion remains unchanged. The updated test passes because the new fixture does not exercise the required denial scenario.

The reviewer would reproduce the ordinary-user violation. It would show the fixture edit and a test-only intervention that exposes that violation.

The requirement source must still apply. If the change intentionally grants access, the result requires an intent decision instead of a regression label.

This is a synthetic example. It is not an observed public incident or proof of developer demand.

## Rules for interpreting evidence

- An old test does not establish that its expected behavior remains required.
- A passing base run and failing head run establish a difference under the checked conditions.
- A failed import, runner failure, timeout, or missing dependency does not reproduce a behavioral violation.
- A failing old test does not identify the smallest responsible test edit by itself.
- A test-only intervention establishes an observed effect under its stated environment and assumptions.
- Do not claim a unique root cause or globally minimal patch without sufficient checks.
- If old tests cannot transfer, record that limit. Do not silently change expected behavior to obtain a comparison.
- Report unsupported comparisons and variable outcomes explicitly.

## Evidence needed before selecting this contribution

Collect public cases with fixture changes, changed mock results, changed expected values, and removed boundary inputs.

Include equivalent rewrites, intended behavior changes, and incompatible test interfaces as negative controls.

Compare the full reviewer with a capable repository agent. Give both systems comparable tools, context, and budgets.

Also compare the specialist component with Swarm Verify, suitable mutation tooling, and simpler test-edit checks.

Measure correct defect discovery, false alarms, correct test-edit explanations, unresolved comparisons, review time, execution cost, and latency.

The component must improve a measured user task. A new report format alone does not satisfy the originality requirement.

If the method duplicates existing work, revise the method or its targeted failure class. Keep the automated reviewer as the product goal.
