# GUI, application API, and failure handling

Date: 3 October 2026.

Status: accepted conversational design input. Scope, architecture, workflow, GUI behavior, and the application API are accepted.

This document defines agreed interface behavior. The written specification and implementation plan still require review.

## GUI areas

### Connections

Show two connection types: agent harness and model API.

Harness connections reuse T3 Code integrations for Claude Code, Codex, OpenCode, and other supported harnesses.

Show installed runtime status, authentication status, available models, and applicable task capabilities. Existing harness accounts can use their supported sign-in paths.

Model API connections contain a name, provider or protocol, endpoint, credential reference, and optional model identifiers.

Provide connection forms for OpenAI, Anthropic, DeepSeek, OpenRouter, and supported compatible endpoints.

A provider can appear through a harness connection or a direct API connection. Keep these connection identities distinct.

Allow custom model identifiers when the selected connection supports them. Validate task requirements before scheduling work.

Explain unsupported combinations using the affected capability. A successful connection check does not establish every task capability.

Credentials are write-only in settings. Existing credentials display a configured indicator, rather than their saved values.

The backend stores credentials through the selected secret-storage mechanism. It redacts secrets before recording diagnostics and returning settings.

Native harness account data remains under the harness integration's account-management rules. Review records contain account references, rather than exported account data.

### Task assignments

Provide assignments for defect discovery, evidence investigation, evidence challenge, and report preparation.

Each assignment selects a connection and model. Advanced settings provide supported model options, time limits, and tool policies.

One suitable connection can serve every model task. Users can also choose a different connection for each task.

Test execution displays as a software worker. It is not another model assignment.

Save reusable assignment profiles. Record the selected profile version when a review starts.

Profile edits affect later reviews. Running jobs retain their recorded configuration.

### Review setup

Select a registered local repository and base/head revisions. Show the resolved commits and changed files before starting.

Provide optional change requirements and path exclusions. Show excluded paths in the final scope summary.

Select an assignment profile and review time limit. Advanced controls set task and execution limits.

Before dispatch, validate repository access, revisions, required connections, task capabilities, and the configured execution environment.

Unavailable test execution can permit source review with a visible execution limit. Missing required model connections prevent a normal review start.

### Review progress and history

Show review phases, active tasks, selected connections, completed tasks, and execution attempts.

Use observed counts and phases. Do not invent a percentage for work whose total is unknown.

Show available usage data. Mark estimated costs as estimates and unavailable costs as unavailable.

A cost estimate is not a provider billing guarantee. Native harnesses can expose different usage information.

Time, turn, request, and execution limits apply where the runner can enforce them. Show any unsupported limit before the review starts.

Provide cancellation and access to retained partial results. Reconnecting the GUI must not start another review.

History records completed, partial, cancelled, failed, and interrupted jobs.

### Findings and evidence

The default view shows supported findings. Filters expose candidates, contradicted claims, unresolved findings, and unsuccessful execution attempts.

Keep severity, finding type, and evidence state visible as separate fields.

Opening a finding shows affected code, failure conditions, expected behavior, requirement sources, execution observations, and limitations.

Test-protection findings also show the changed test conditions and the recorded intervention or comparison.

Provide evidence downloads and report exports in JSON and Markdown. Include unfinished scope and execution limits in exported reports.

## Application API

The application API calls the same engine as the GUI. It does not create a second review implementation.

The local server listens on loopback by default. API callers use separate application access tokens.

Restrict callers to registered repositories and permitted review operations. Creating a review does not grant general terminal or filesystem access.

The API uses versioned JSON resources. Proposed operations are:

| Operation | Proposed endpoint | Result |
| --- | --- | --- |
| Start review | `POST /api/v1/reviews` | Accepted job identifier and recorded input |
| List reviews | `GET /api/v1/reviews` | Paginated job summaries |
| Read review | `GET /api/v1/reviews/{id}` | State, input, scope, progress, and limits |
| Stream progress | `GET /api/v1/reviews/{id}/events` | Ordered events through server-sent events |
| Read findings | `GET /api/v1/reviews/{id}/findings` | Findings with evidence references |
| Read evidence | `GET /api/v1/reviews/{id}/evidence/{evidenceId}` | Authorized evidence metadata or artifact |
| Cancel review | `POST /api/v1/reviews/{id}/cancel` | Cancellation state |
| Export report | `GET /api/v1/reviews/{id}/export?format=json` | JSON report; Markdown is another supported format |

Create requests identify registered repositories, revisions, assignment profiles, requirements, and limits. They contain no raw provider keys.

Use an idempotency key for review creation. Repeating an identical request with the same key returns the existing job.

Reusing a key for different request content returns a conflict. Creating a new review requires a new key.

Events carry increasing identifiers. Clients can reconnect after their last identifier and recover missing events or request a current snapshot.

Only authorized review artifacts are accessible through evidence routes. Artifact identifiers cannot select arbitrary local file paths.

Provider and account setup belongs to authenticated settings. It is separate from the narrow review-automation API.

## Failure behavior

| Condition | Proposed behavior |
| --- | --- |
| Invalid input or unavailable required connection | Reject before dispatch and identify the affected field or task |
| Authentication failure | Identify the connection needing attention; preserve completed work |
| Temporary provider error | Apply bounded retries within remaining limits and record attempts |
| Invalid model result | Attempt bounded correction; otherwise mark the affected task unresolved |
| Failed test setup or unsupported framework | Continue useful source review and record the execution limit |
| Budget exhausted | Stop scheduling further work and retain partial results |
| Cancellation requested | Stop new dispatch, request active work to stop, and report stop acknowledgements |
| Server interruption | Restore recorded results and mark unfinished work interrupted; do not silently restart paid work |

Changing providers requires a configured fallback policy. Without one, a failed connection cannot silently switch to another provider.

Record fallback connections and model identifiers when fallback occurs. Results retain the configuration of their actual producing attempt.

Distinguish a completed response from an uncertain request outcome. Do not retry uncertain paid work as if it never ran.

Cancellation has a pending state. A task is not stopped merely because the GUI stopped waiting for it.

If a runner cannot confirm that active work stopped, report that limit. Do not claim a confirmed cancellation.

Retrying an interrupted review creates a linked job with its own recorded configuration and limits.

## Job states

| State | Meaning |
| --- | --- |
| Queued | Recorded and waiting for execution |
| Running | Review work is active |
| Cancelling | Stop was requested; active work has not all acknowledged stopping |
| Completed | Planned work reached its expected end; this does not certify correctness |
| Partial | Some planned work remained unresolved or could not run |
| Cancelled | Active work stopped following cancellation; retained results remain available |
| Failed | A job-level error prevented useful completion |
| Interrupted | The controller lost execution continuity and did not confirm normal completion |

A complete job can still contain inconclusive findings. Job state and finding evidence state answer different questions.

## Acceptance examples for this section

1. A user assigns a T3 harness to discovery and a custom API connection to investigation within one review.
2. A single compatible connection can serve every model task.
3. Unsupported model capabilities produce a useful validation message before dispatch.
4. Saved settings and exported reports do not reveal provider keys.
5. Duplicate create requests with one idempotency key do not start duplicate jobs.
6. Reconnecting a client restores progress and findings without creating another review.
7. An API job and GUI job use the same workflow and evidence rules.
8. Setup failure, budget exhaustion, and interrupted work appear in the report.
9. Cancellation remains pending until active work stops or its uncertain status is recorded.
10. A caller cannot read arbitrary host files through evidence identifiers.

## Next design section

Define execution isolation, integration checks, and evaluation of review quality and the candidate distinct contribution.

Then assemble and review the written specification. Implementation planning follows written-spec approval.
