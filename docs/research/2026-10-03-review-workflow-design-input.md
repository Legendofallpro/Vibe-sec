# Review workflow and evidence rules

Date: 3 October 2026.

Status: accepted conversational design input. The user accepted scope, architecture, workflow, and evidence rules.

The final written specification and implementation plan require separate review before implementation.

## Accepted architecture

One review engine serves the local GUI and application API. Two runner adapters support T3 Code harnesses and custom model API connections.

The engine owns review state, task assignments, budgets, findings, and evidence. A separate worker executes checks in an isolated environment.

Users can mix connection paths across review tasks. Provider selection does not alter the meaning of evidence states.

## 1. Record the review input

Resolve the selected base and head revisions to exact Git commit identifiers. Record the selected repository and reviewed paths.

Capture the task-to-model assignments, connection references, tool permissions, and time limits. Record model usage and costs where the connection reports them.

Provider keys remain in backend credential storage. Review records contain connection references, rather than keys.

Record supplied change requirements separately from requirements inferred from repository material. Preserve source paths, revision identifiers, and relevant excerpts.

A branch can move after a review starts. The running review continues against its recorded commits.

## 2. Discover candidate findings

Read the change and related implementation, callers, tests, configuration, and applicable requirements.

Discover correctness defects and concrete violations of required behavior. General defect discovery runs whether or not the change edits tests.

Group related changes into review tasks. The engine assigns each task through the selected runner adapter.

Each candidate identifies the affected behavior, failure conditions, code location, expected result, and supporting sources.

The engine combines duplicate candidates. It preserves their original task references and evidence.

A discovery result is a candidate. The discovery model cannot declare that software execution confirmed it.

## 3. Investigate the candidate

Check the relevant code path, expected result, realistic setup, and evidence that could contradict the claim.

Expected results can come from supplied requirements, documented interfaces, applicable project rules, and other repository evidence.

Assess whether each source applies to the submitted revision. An old assertion alone does not establish a continuing requirement.

When applicable sources conflict, record the conflict. A requirement decision must not be hidden inside a model confidence score.

For suitable candidates, propose a focused executable check. Define its inputs, assertion, setup, expected outcome, and source for that expectation.

The execution worker records what actually ran. It supplies commands, revisions, environment identifiers, execution status, outputs, and relevant artifacts.

Use the same check on compatible base and head revisions when this comparison can test a regression claim.

A new feature can lack a comparable base implementation. Evaluate its applicable requirement without claiming a before-and-after regression.

Vitest is the first supported execution framework. Source investigation can continue when executable checks are unsupported or unavailable.

A source-supported finding must state whether execution was attempted and why reproduction was not obtained.

Unsupported execution does not establish that the change is correct.

## 4. Examine loss of test protection

For relevant changed tests, compare assertions, inputs, mocks, fixtures, expected values, and test selection.

Identify a concrete scenario that may have stopped testing a required behavior.

First investigate the actual submitted production code. An artificial mutation cannot establish that this code already contains a defect.

A test change can also remove protection while submitted production code remains correct.

For this case, a constructed violation can test lost protection. It must violate an applicable requirement and exercise a realistic scenario.

Compare old and new checks against the same violating production variant where compatible. Record how the violation was established independently of those checks.

Report demonstrated loss of protection as a test-protection finding. Do not label it as an existing production defect.

When practical, compare test variants while keeping submitted production code fixed. Record the test-only intervention that exposes the same claimed violation.

Restore only evidence-backed conditions. Do not silently replace an intended new requirement with old behavior.

Reduce the intervention within a defined execution budget. Describe it as a small observed intervention unless stronger minimality checks justify another claim.

Record incompatible interfaces, variable outcomes, and unsuccessful comparisons. A broken old test is not a reproduced behavior violation.

This specialist method remains a candidate contribution. Its originality and measured benefit require the comparison defined in the source research.

## 5. Challenge and report

The evidence challenge task checks assumptions, requirement conflicts, setup errors, and alternative explanations.

It returns objections with source or execution references. Agreement between models does not confirm the finding.

The engine validates required fields and evidence references. Software rules determine which execution states the available artifacts can support.

Models still interpret behavior and requirements. Recording evidence does not make those interpretations automatically correct.

The report groups useful findings by severity. Severity describes impact and is separate from evidence strength.

Each finding also identifies its type: production defect, loss of test protection, or unresolved requirement conflict.

The default findings view contains supported findings. Candidate, contradicted, and inconclusive results remain available in review details.

Each supported finding states the problem, affected conditions, expected behavior, evidence, code location, and limitations.

The review summary records reviewed scope, unsuccessful setup, unsupported checks, budget stops, and cancelled work.

Zero supported findings means no supported findings were found within that recorded scope. It does not certify that the change is safe.

## Evidence states

| State | Required interpretation |
| --- | --- |
| Supported by source evidence | Specific source evidence supports the claim; executable reproduction was not obtained |
| Reproduced regression | A valid comparison reproduces a violation of a continuing requirement |
| Reproduced requirement violation | The submitted code violates an applicable requirement; a base comparison is inapplicable |
| Observed loss of test protection | A controlled comparison shows a changed check no longer detects a specific applicable violation that the previous check detected |
| Contradicted | Specific evidence disproves the claim under its stated conditions |
| Not reproduced | An attempted check did not reproduce the claim; this does not disprove it |
| Inconclusive | Requirements, setup, available evidence, or budget do not support a decision |

An execution attempt separately records whether it completed, failed to set up, timed out, was cancelled, or was not attempted.

Attempt outcomes cannot be substituted for finding decisions. A runner crash does not count as a reproduced defect.

## Evidence records

Each finding references immutable evidence records for the specific investigated commits and artifacts.

Store model configuration, task identity, relevant source references, candidate revisions, check source, test-only interventions, and execution observations.

Store raw execution output separately from model summaries. A summary must reference the observations it describes.

Evidence exports include enough environment information to attempt the same check again. Repeatability remains subject to dependencies and external services.

Hashes identify recorded artifacts. They do not prove the correctness of a requirement or test assertion.

## Checkpoint

After this section is agreed, define the GUI and application API behavior, failure handling, and release acceptance checks.

The final written specification and implementation plan follow those design decisions. Product implementation has not started.
