# Automated AI code reviewer: revised research and decision plan

Date: 3 October 2026.

Status: proposed research plan. This is not an approved product specification or permission to start implementation.

## Fixed product goal

The initial users are small software teams, individual developers, and open-source maintainers.

Build an automated AI code reviewer. It must discover problems from repository changes without requiring a finding from another tool.

Verification is a component of the reviewer. The earlier recommendation to make a standalone finding verifier the product is superseded.

Overlap with existing work is acceptable. The final product must also have a meaningful, original contribution.

The user also requires a GUI, API capabilities, and user-supplied model provider keys.

Users must be able to assign different providers and models to different review tasks. The earlier CLI-first proposal is superseded.

The user accepted a local GUI and server with a controlled T3 Code fork and a separate review engine.

Provider support has two required paths:

- Reuse T3 Code integrations for Claude, Codex, OpenCode, and other supported agent harnesses.
- Add custom model API connections, including DeepSeek, OpenRouter, and additional compatible endpoints.

Users can assign either path to a review task. An agent harness and a model provider are separate configuration choices.

The provider scope is not limited to direct OpenAI and Anthropic API connections. Runtime support and capability validation need detailed design.

See the [T3 Code source inspection](2026-10-03-t3code-gui-provider-integration.md) for evidence and integration options.

The pasted concept remains a starting point. It does not define the final product.

## Review foundation

The proposed foundation includes:

- Repository diffs and PR information as inputs.
- A GUI for setup, review progress, findings, and evidence.
- Provider connections and model selection for each task.
- A shared engine callable from the GUI and an application API.
- Related code, tests, repository rules, and available requirement sources.
- Automated discovery of candidate defects.
- Investigation using source analysis, existing tools, and selected executable checks.
- Useful findings with affected behaviour, evidence, and limits.
- A report of reviewed scope and unresolved checks.

These capabilities can overlap existing reviewers. Their presence does not establish the product's distinct contribution.

The first version can support one language and test framework while retaining this complete review sequence.

## Working definition of a meaningful contribution

The product must improve an important user task in a way that developers can observe and measure.

Candidate contributions include an original investigation method, useful specialist coverage, or a better process for reviewing related changes.

A different interface, another model, and more agents are insufficient evidence of a meaningful difference.

## Candidate features inside the reviewer

These are hypotheses. No candidate has established uniqueness or demand.

| Feature | User problem | Proposed contribution | Known overlap |
| --- | --- | --- | --- |
| Review behaviour and test protection together | Joint code and test edits can conceal a required behaviour change | Connect the requirement, changed behaviour, changed check, and a concrete witness; assess retained defect detection | Backcheck, StrykerJS, Proof-of-Work, and Swarm Verify |
| Challenge verification evidence | A plausible failing test supports an incorrect defect claim | Check the requirement, assertion, setup, and cause before reporting the claim | edgeverdict, Oracle Gate, and TREX |
| Explain requirement conflicts | Code, tests, and written requirements imply different expected results | Identify the conflicting sources and concrete outcomes; make the unresolved decision clear | Requirement-aware reviewers and ShipCheck |

The recommended first research candidate is reviewing behaviour and test protection together. It is a proposed feature within the automated reviewer.

Its exact original contribution is not yet established. Research must identify a specific method or failure class beyond existing equivalent implementations.

The [focused source comparison](2026-10-03-review-method-source-comparison.md) confirms direct overlap with restoring old tests and challenging requirement checks.

The narrower candidate explains the specific lost scenario and the test edit that concealed it, using requirement evidence and controlled execution.

The user selected TypeScript and JavaScript projects using Node.js as the first supported repositories.

Changing tests is legitimate. An old assertion does not establish that its expected behaviour must remain valid.

The reviewer must distinguish intended changes, equivalent test rewrites, broken setups, and genuine loss of required protection.

The reviewer must still find ordinary defects in PRs that do not change tests.

Passing extra checks does not prove an assertion is correct. A second model does not establish independence or correctness.

## Current source evidence

- [edgeverdict](https://github.com/anp0429/edgeverdict) describes an advisory audit of wrong assertions. Its audit does not change execution verdicts.
- [Oracle Gate](https://github.com/Jott2121/oracle-gate) requires independent expected results and evidence traceability. Its reference checker distinguishes evidence completeness from substantive correctness.
- [ShipCheck](https://useshipcheck.dev/) advertises persistent behaviour contracts and differential checks.
- [Backcheck](https://github.com/VectorInstitute/backcheck) checks coding-agent completion claims and changed tests against session evidence.
- [Proof-of-Work](https://github.com/Rajveerx11/proof-of-work) describes changed-test detectors, execution, and optional mutation testing.
- [Swarm Verify](https://github.com/moonrunnerkc/swarm-orchestrator) describes requirement contracts and challenges using mutations and known violations.

These sources establish overlap. They do not establish comparative performance. Source links use moving revisions and must be pinned before an evaluation.

## Proposed next steps

1. Define the minimum useful automated reviewer with a GUI. Specify repository input, discovery, investigation, reporting, and supported test environment.
2. Decide the deployment and T3 reuse boundary. Define provider credentials, task routing, runner interfaces, and the shared application API.
3. Inspect the closest implementations for the proposed distinct feature. Record equivalent methods, limitations, and remaining unknowns.
4. Collect an initial set of 20 to 30 public PR cases. Include ordinary defects, joint code/test changes, intentional changes, and correct rewrites.
5. Check developer demand. Prepare interviews about recent review work for both initial user groups. Contact requires separate authorization.
6. Design the original contribution using the comparison and real cases. Adding standard features alone does not satisfy the uniqueness constraint.
7. Define a complete-review evaluation and separate component comparisons before implementation.
8. Agree the first-release design. Write and review the specification, then prepare the implementation plan and build the experiment.

The initial case set tests feasibility and reveals failure types. It is too small for broad accuracy claims.

Use separate development and held-out cases. Conceal later repairs and final review decisions from systems during the evaluation.

The primary comparison must let every reviewer discover findings from the same PRs. Compare capable agents and existing automated reviewers.

Use supplied findings only for separate verification experiments. They cannot establish the complete reviewer's ability to find defects.

The execution budget, repository access, and requirement evidence must be comparable across systems.

Measure discovery recall, published precision, developer review time, repeatability, unresolved cases, setup completion, cost, and latency.

Also measure detection and false alarms for the specific failure class targeted by the original contribution.

An improvement must retain useful findings. Suppressing every finding is not a successful verifier.

If a candidate feature matches existing work, revise that feature or its method. Keep the automated reviewer as the product goal.

## Immediate decision

Discuss the minimum reviewer and proposed distinct feature as separate design decisions. Both belong to one automated code reviewer.

The user accepted the first-release scope and the shared-engine architecture, including both runner adapters and a separate execution worker.

The user also accepted the [workflow and evidence rules](2026-10-03-review-workflow-design-input.md).

The user accepted the [GUI, application API, and failure handling](2026-10-03-gui-api-design-input.md).

The user accepted the [execution isolation and validation design](2026-10-03-execution-validation-design-input.md).

All conversational design sections are accepted. The [written specification](../superpowers/specs/2026-10-03-automated-ai-code-reviewer-design.md) awaits review.

The implementation plan has not been written. Product implementation has not started.
