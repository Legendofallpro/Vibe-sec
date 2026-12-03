# Execution isolation and validation

Date: 3 October 2026.

Status: accepted conversational design input. Scope, architecture, workflow, GUI behavior, application API, execution, and validation are accepted.

The written specification and implementation plan remain separate review stages.

## Execution design

### Test worker

Use Docker-compatible Linux containers for dependency preparation and executable checks. A managed worker controls their creation and termination.

The GUI and source investigation can operate when the container runtime is unavailable. Report that executable verification is unavailable.

Do not fall back to executing repository code on the user's host.

Copy the exact repository snapshot into disposable job storage. Do not mount the active developer checkout as writable storage.

Test variants use separate disposable copies. Preserve the submitted production snapshot for comparisons that only change test conditions.

Reject snapshot paths and symbolic links that escape the assigned workspace. Do not execute repository Git hooks during snapshot preparation.

The test container receives no provider keys, harness account files, application tokens, unrelated host directories, or Docker control socket.

Run with an unprivileged user, restricted capabilities, bounded process count, and a read-only root filesystem.

Use explicit writable locations for the disposable workspace, temporary files, and test output.

Apply CPU, memory, execution-time, and output-size limits. The controller terminates timed-out work and records the outcome.

These are required configuration controls, rather than a claim that containers provide perfect isolation.

Docker documents relevant isolation mechanisms and configuration limits. Its resource documentation states that limits are not imposed by default.

[Docker security](https://docs.docker.com/engine/security/), [resource limits](https://docs.docker.com/engine/containers/resource_constraints/), [runtime configuration](https://docs.docker.com/engine/containers/run/).

### Dependencies and network

Record the container image digest, Node.js version, package-manager version, and repository lockfile digest.

Prepare dependencies in a separate container without credentials. Restrict dependency download access to configured package sources.

Use the repository lockfile for supported package-manager installation. Unsupported dependency arrangements produce an explicit setup limit.

Disable dependency lifecycle scripts by default. Project profiles can declare required preparation commands, which run inside the same bounded environment.

The check phase has no external network by default. Local test services can run inside the assigned job environment.

Tests requiring external systems are outside the initial executable support profile. Source review can still investigate their relevant code.

Dependency preparation and check execution produce separate observations. A successful installation does not count as a successful test.

### Harness integration boundary

T3 Code permission modes vary by provider. Projects are organizational boundaries, rather than filesystem sandboxes.

[Permission modes](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/docs/user/permission-modes.md), [environment boundaries](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/docs/internals/environment-auth.md).

Each review adapter must restrict repository access to its assigned snapshots. It must route repository execution through the managed worker.

Do not inherit unrestricted terminal access from a normal T3 conversation into an automated review job.

Use harness-specific tool controls, approval handling, and scoped runtime environments to enforce this policy.

If a harness cannot enforce a required boundary, reject that task configuration. Do not substitute a permission label for a tested boundary.

The adapter contract records supported tools, output handling, cancellation behavior, and enforceable limits.

Test Claude Code, Codex, and OpenCode as the primary harness integrations. Other T3 integrations remain visible with explicit validation status.

Support status describes the tested review integration. It does not remove the underlying T3 harness functionality.

Native account management remains with its integration. Test workers cannot read those account files or receive their credentials.

The first implementation milestone must demonstrate the boundary for a T3 harness and a direct API runner.

If that boundary fails, revise the adapter before expanding review functionality. This is a feasibility gate, not a completed integration result.

### Credential storage and local authority

Use the macOS credential store for direct provider keys on the initial validated host platform.

Keep a storage interface for later platform support. Do not introduce an automatic plaintext fallback.

Harness account storage follows the respective integration's existing authentication mechanism. The product must describe that distinction accurately.

Keep provider credentials outside repository snapshots, exported profiles, prompts, diagnostic events, and test artifacts.

Validate application tokens and browser session origins. The local application API does not expose general terminal or arbitrary filesystem operations.

The initial validated host is macOS. Container execution uses Linux; other host platforms require their own acceptance checks before being advertised.

## Functional validation

Use deterministic adapter doubles for state, routing, and error checks. Live integration checks establish actual runtime compatibility.

| Area | Required evidence |
| --- | --- |
| Complete review | A repository change produces discovered candidates, investigation records, and a report |
| Mixed routing | One job uses a T3 harness and a custom model API connection for different tasks |
| Native integrations | Claude Code, Codex, and OpenCode demonstrate declared review capabilities |
| API integrations | Supported protocols demonstrate authentication, model selection, output handling, and required tool behavior |
| Custom endpoints | Endpoint and custom model configuration work within declared protocol limits |
| Credentials | Canary secrets do not appear in settings responses, logs, prompts, exports, or execution environments |
| Execution boundary | Checks cannot access host canaries, account files, control sockets, or unauthorized paths |
| State recovery | Reconnect and repeated create requests preserve one job and its recorded results |
| Cancellation | Stop requests reach active work; pending or uncertain stop status remains visible |
| Failure handling | Setup errors, invalid model results, exhausted budgets, and interruption retain honest partial results |
| Evidence semantics | Runner crashes, invalid assertions, intended changes, and missing controls do not receive reproduced-defect labels |

Test symlink and path traversal attempts against snapshot access and evidence downloads.

Verify that model instructions embedded in repository material cannot expand tool permissions or select unauthorized secrets.

Malformed model output cannot create a fabricated execution result. Only worker observations can support execution states.

These checks establish specific tested controls. They do not constitute a general security certification.

## Review quality experiment

### Initial cases

Target 24 cases for the first feasibility experiment. Use public repository changes where suitable, with explicit synthetic cases for missing failure types.

Record case provenance. Synthetic cases must not be presented as observed developer incidents.

Include six case groups:

1. Ordinary production defects, including changes with no test edits.
2. Joint production and test edits that conceal a required behavior violation.
3. Lost test protection while submitted production behavior remains correct.
4. Intended requirement changes and new features without a valid base comparison.
5. Equivalent test rewrites that retain protection.
6. Invalid assertions, pre-existing defects, setup failures, and variable test outcomes.

Separate development and held-out cases by repository where possible. Record and freeze the split before comparing results.

Keep later fixes, reference findings, and case labels out of system inputs. Provide only requirements available at the reviewed revision.

Human review must establish applicable requirements and reference outcomes. Model judgments can assist, but cannot supply the sole reference labels.

No developer outreach is authorized by this design. Preparing cases and interview materials does not authorize sending messages.

### Comparisons

The main comparison lets each system discover its own findings from the same changes.

Use a capable repository agent with comparable context, tools, and total limits as the primary baseline.

Compare the full reviewer with its specialist feature disabled. This isolates whether the specialist method adds useful results.

For the specialist component, compare suitable Swarm Verify paths, mutation tooling, and simpler test-edit detectors.

Supplied findings can support component experiments. They cannot establish the full reviewer's defect-discovery performance.

First hold the model selection constant to assess the workflow. Evaluate mixed-provider assignments as a separate configuration experiment.

Record actual provider, model, harness, tool availability, usage, wall time, and failures. Declare unequal tool access instead of hiding it.

### Measures

Measure supported-finding precision, defect-discovery recall, valid finding retention, and developer time needed to assess reports.

For test protection, measure correct lost-scenario detection, false alarms on legitimate edits, and correct attribution to the recorded test intervention.

Also measure setup completion, unresolved results, repeatability, execution cost, and latency.

Report case counts and denominators. Do not drop setup failures or unresolved cases to make results look stronger.

The initial case set is too small for broad accuracy or superiority claims. Publish its scope and limitations with any results.

## Release decisions

Functional acceptance requires the declared interfaces and tested integration boundaries to work.

An internal alpha can test usefulness while originality remains under evaluation. Do not describe its candidate method as proven unique.

The distinct contribution must show a repeatable benefit on its targeted cases beyond the selected close baselines.

Extra correct findings must not be obtained merely by publishing many unsupported claims. Developer assessment time and false alarms also matter.

If the specialist method duplicates existing work or fails to help, revise it. The automated reviewer remains the fixed product goal.

## Next stage

After approval, assemble the accepted sections into the written specification and perform its self-review.

The user then reviews the specification before implementation planning. Product code and dependency installation remain outside this design stage.
