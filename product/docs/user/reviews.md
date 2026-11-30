# Reviews

Use **Reviews** to inspect a committed Node change or saved files in the selected connected environment. A review records its submitted content, profile version, producing routes, limits, findings and evidence. Zero findings do not certify safety. Failed, partial, cancelled and interrupted reviews remain available in history.

## Set up an environment

Open **Settings → Providers → Review setup** for the environment you intend to review. Owner access is required. Web and Electron desktop share this setup for the selected environment.

1. Choose an existing T3 provider instance or save a direct Responses, Anthropic Messages or Chat Completions connection. T3 connections reuse the selected environment's provider setup and sign-in; no provider key is entered in Review setup. Acknowledge the trusted host, save the connection, then use the shared model picker for each profile role. The picker stays tied to that connection's exact instance and model; a missing, disabled or changed selection requires explicit attention. Saving configures the selection but does not qualify it to run. Direct connections use your HTTPS endpoint and provider key. The endpoint must end in `/responses`, `/messages` or `/chat/completions` for the selected protocol. Enter each role's exact model for direct routes. Messages requires structured JSON output and strict custom tools. The `openai-strict` Chat selection requires streamed strict function tools, strict JSON-schema output, Bearer authentication and `max_completion_tokens`. An endpoint advertising OpenAI compatibility may still be unsupported; select the separate DeepSeek or OpenRouter declaration for those protocols. Unsupported models fail without changing protocol or request parameters. Direct connections remain configured and unverified until live support is established. The separate native Claude selection and retained Fixed policy v1 connections remain available to inspect as described below.
2. Save an execution configuration. Leaving the runtime fields empty creates a source-only configuration: source review can be useful, while requested executable checks are recorded as unavailable. A configured runtime requires a supported immutable managed image and environment-local Docker configuration. Lifecycle scripts remain disabled and preparation commands default empty. The preparation bridge does not guarantee an egress firewall.
3. Save a four-role profile with explicit connection IDs, exact models, an execution ID and limits. New routes default to no fallback; revising a profile retains its saved fallback unless you explicitly remove it. Read each primary and fallback contract/model before selecting a new version. A key replacement returns a **new connection ID**; choose it in an explicit new profile version. Existing jobs and profiles retain their original choices. Retirement removes future choices, while removing an old credential can limit jobs that still reference it.
4. Select an active environment-local project and register its repository. Authorize any untracked relative paths explicitly. Activate retained source storage and grant this current session the required repository operations. Registration retains the canonical repository binding; a changed project path requires a new registration and new grants.

Capture uses 750 ms settling, a 5000 ms coalescing bound and three retries. Saved symlinks are unsupported. Status explains unavailable source storage and unsupported retained capture settings; it does not silently move old evidence or upgrade old registrations. Pathname and Git containment retain limits, and configuration is not a support certificate.

Provider-key inputs are temporary and are never loaded from status. Restricted **application review tokens** are separate from provider keys: choose exact repository/operation grants and a lifetime, copy the one-time returned token to private storage outside the browser, then hide it. Revocation removes the token's review grants and application session. Tokens cannot administer the environment or delegate terminal credentials. Grants belong to the exact verified session; reconnecting as a different session does not inherit them.

DeepSeek can be selected for any review role in Reviews settings as **DeepSeek · nonthinking JSON**. It uses the fixed official beta endpoint, disables thinking and requires the exact model you save in the profile. This declaration is unverified for live model compatibility. JSON output and strict tool declarations still require local schema and evidence validation; empty or incomplete output cannot complete a review. The existing shared request, time and output limits apply.

OpenRouter is available as **OpenRouter · strict routed Chat** in Reviews settings, using its fixed HTTPS endpoint. Save an exact `namespace/model` identifier and choose router-selected service or one exact requested provider slug, including a region or variant in that slug if needed. Model presets (`@`), model suffix variants (`:`), router models and additional model path segments are unsupported. The declaration requests strict parameters and disables provider fallback; live model and serving-endpoint compatibility remains unverified. Original local tool, schema and evidence validation remains authoritative. Saved requested routing is distinct from safe reported provider/model/finish metadata in usage and exports; missing or unsafe observations remain unknown. These fields do not establish internal requests, retention or billing.

## Existing T3 providers on the selected host

Save **Existing T3 provider · Trusted host v1** using the instance already configured in **Settings → Providers** for that environment. Use **Open selected provider setup** to configure or sign in there. Each profile role chooses an exact model from that instance's catalog, including its full `provider/model` identifier. No model variant options are supported. Saved connection IDs and profile versions remain fixed; a change to the instance's saved binding requires a new connection revision. The displayed service reason explains unavailable, unsupported, external or unqualified selections. An available chat model is not evidence of automated review support.

Local OpenCode is the initial supported binding under development. Exact runtime generation, version, model and role behavior must be qualified before execution becomes available. Other drivers and external OpenCode servers remain unavailable for automated review. Saving an unqualified local selection lets you prepare a profile; it does not enable a run.

Trusted host v1 trusts the installed provider, host and administrator settings. It provides no hard host, filesystem or network sandbox. Local configuration and helpers can run. The review engine validates its tools, source authorization, evidence and final output, while native internal requests, cost, remote work and detached-process stop remain unknown.

## Native Claude on the selected host

Trusted host v1 selects an existing environment-local Claude instance and an expected runtime declaration. Sign in through that Claude installation on the selected environment, using its native account mechanism. No API key, account token, executable path or credential copy is required in the review form. Saving creates an immutable, unverified connection revision; select its ID in a new four-role profile version. Configuration, native credential status (unknown), historical compatibility and managed check execution are separate states. Status does not run a sign-in or runtime probe.

This mode trusts the installed harness, host and administrator settings. The CLI can load local configuration or helpers. The engine still checks its four review tools, source authorization, evidence and final output. Internal requests, billing, host access and detached-process stop remain outside its guarantees. Exact-runtime compatibility is required: no runtime is currently qualified, including a declared 2.1.295. A saved connection or a historical compatible attempt cannot enable a new run. Retained Fixed policy v1 records keep their original contract and remain unavailable.

macOS Claude is the intended native qualification target. Web, Electron desktop and the application API share the selected environment's server-side workflow; actual native runtime and real-client qualification remain deferred. Remote web, relay and tunnel clients use that same selected server installation and sign-in. iOS/Android automated review setup, run and history remain unavailable; ordinary mobile diff review and coding features are unchanged. Other drivers are available only through an explicitly supported and qualified T3 review binding.

## Submit a review

Choose the connected environment in Reviews. Copy the registered repository ID and saved profile ID/version from setup. Use **Load saved profile** to display that exact saved version, its per-role primary/fallback contracts and material native limits before starting trusted work. The GUI setup list exposes current profile versions only. An unavailable historical ID/version is not loaded or substituted; select a listed version explicitly. An already loaded exact version and an original Create retry retain their selection. Authorized API callers can deliberately select a retained historical version with its matching contract intent; recorded jobs always retain their original profile. Enter the base and submitted refs for a committed change, or select saved files with a base ref. Detailed reviews are capped at 20 minutes and 24 controllable model requests; automatic reviews at 90 seconds and six. Saved-content reviews cannot establish historical requirement continuity.

Model tasks are capped at seven minutes and preparation at five minutes within remaining job time; checks at one minute. Request limits count controllable dispatches; native internal request totals remain unknown. Executable checks run in managed workers without provider keys, harness files, application tokens or a Docker socket. Time, capacity, preparation and output limits can leave missing work visible in a partial report.

Optional exclusions are exact relative paths, one per line. A manual expectation is retained literally and is not treated as a historically published specification. To use a registered normative document, save an opaque source ID mapped to its exact safe relative path, then select that source ID for a committed review. The complete UTF-8 document must be at most 64 KiB, contain only these fields, and have distinct safe relative scope paths:

```json
{
  "version": 1,
  "id": "sorted-results",
  "scopePaths": ["src/results.ts"],
  "expectation": "Results are returned in ascending order."
}
```

Document IDs and expectations must be nonempty and trimmed; duplicate JSON keys and extra fields are rejected. Manual and registered expectations are separate submission choices. Committed preparation retains the whole raw document and exact resolved base/submitted commits. Preparation alone does not establish applicability or continuity: the review independently records those facts and their limits.

If Create loses its acknowledgement, keep the page open and use **Retry original Create**. The page retains the exact prepared body and idempotency key; moved refs or edited mappings do not replace them during retry. Discarding that request explicitly lets you prepare a new submission. API callers must likewise keep the complete Create input and key unchanged until acknowledged.

## Inspect current capability evidence

In the selected environment's review Settings, choose an exact connection and model for a profile role and use **Inspect capability**. Inspection reads retained declarations and evidence without using credentials or running the provider. It shows implementation declarations separately from observed capabilities, along with each retained source, outcome, time and known limitations. Changing the selection clears the inspection; save a new profile version to use a revised connection.

Documentation and synthetic development results do not validate live support. With no qualifying retained live evidence, the status remains unverified and no check time is shown. Live checks and live-evidence imports are unavailable here. Native execution remains disabled, and remote stopping, provider retention, billing and native internal request counts remain unknown as applicable. This inspection describes the current selection. Reports retain the snapshot captured for each original planned attempt.

## Read progress, evidence and reports

History opens recorded jobs. Reconnect progress resumes after the last delivered sequence and recovers missed events in order. Check the accepted routes/limits and the report's actual producing connection/model facts, unavailable checks, truncation, contrary results and missing planned work. Cancellation records its reason; remote stop can remain uncertain. Trusted native completion requires validated output and confirmed closure of the captured immediate process, endpoint, streams and owned tools. Remote computation, billing and detached descendants remain unknown. An unresolved owned stop retains an uncertain outcome and prevents replacement work. Later disposal is shown as a later fact and never rewrites the original uncertain attempt.

JSON and Markdown exports include each attempt’s original capability snapshot, capture time and attempt state. Capture time records planning; it does not prove a request completed or live support was checked. Later evidence, connection replacement or retirement does not relabel earlier attempts. Older attempts without a saved snapshot say `unverified: capability evidence not recorded`, with no invented check time. Existing saved report artifacts remain unchanged.

T3 provider reports show the saved instance, driver, exact requested and observed model, review configuration, bridge version, native dispatch count and provider-reported input/output tokens. The provider reports token counts when available. Internal request counts and cost are unknown. The app records closure of its owned session and tools. Remote work and detached processes may continue. A scanner lead still needs investigation and validated evidence before it can support a finding.

Historical native Claude reports distinguish declared runtime/digest, measured digest and runtime-reported version/model, contract/inventory/launch versions, dispatch reservations and unknown internal request/cost totals. They preserve original producing attempts and limitations; historical records without these fields say that facts were not recorded. Private installation and account paths stay on the server.

The report preserves the backend's evidence labels:

| Label                            | Meaning                                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Supported by source evidence     | Recorded source supports the claim; execution is not established.                                                    |
| Reproduced regression            | Relevant managed results and baseline/submitted bindings support a regression.                                       |
| Reproduced requirement violation | Managed results and applicable requirements support a current violation, with required controls and recorded limits. |
| Observed loss of test protection | A recorded test-protection finding; distinct from a production defect.                                               |
| Contradicted                     | Relevant evidence and a bound interpretation support specific disproof.                                              |
| Not reproduced                   | An attempted witness did not reproduce the claim; a passing attempt alone is not disproof.                           |
| Inconclusive                     | Evidence is incomplete, unavailable, contrary or insufficient.                                                       |

Managed completion is separate from the model's interpretation of assertions, control inputs and oracle meaning. Model agreement does not prove a claim. Severity/impact estimates are also separate from evidence strength; missing assessments remain unknown. Read the recorded limitations before relying on any result.

### Protection evidence

A specialist finding can include a protection comparison. The kind is a bounded observation, not a global claim:

- **Current defect**: a recorded test-only intervention exposed the same defect in the submitted production code.
- **Protection-only loss**: the submitted production code is correct under the recorded scenario, but the changed checks no longer detect an independently established violating variant.
- **Inconclusive**: no bounded intervention established either a current defect or a loss of test protection. This is not evidence that protection was retained.

One recorded comparison is not a global minimality proof. Read its scenario, linked observations and limitations before relying on it.

Use a recorded artifact ID to read evidence when this session has both **read** and **evidence** grants for that review's repository. JSON and Markdown exports require **read** and contain the same recorded sanitized report facts shown in the GUI. Source/model Markdown is rendered with raw HTML and unsafe links removed. Exporting or inspecting a report does not rerun models or checks.

The HTTP API uses the same authenticated jobs and reports under `/api/v1/reviews`. Progress uses authenticated Server-Sent Events at `/:reviewId/events`; reconnect with the last accepted event ID in `Last-Event-ID` or the matching `afterSequence` cursor. A finite recorded replay is available at `/:reviewId/events/replay`. Restricted bearer tokens can call review endpoints with their explicit grants. A trusted primary or fallback requires `nativeContractIntent: "native-trusted-host-v1"` with the exact saved profile ID/version in Create. Tokens cannot administer native settings or supply host paths, launch options or runtime descriptors. Cookie mutations require an explicit same-origin or configured trusted development Origin; missing, invalid, null or unrelated origins are rejected, including requests that also carry an Authorization header. Review and one-time token responses are not HTTP cached. A disconnected or missing selected environment cannot fall back to another server.

## Automatic review monitors

Open **Settings → Review Monitors** to create a monitor for one registered repository, base ref and saved profile version. A monitor records later saved-file work; saving it does not start a review. Pause a monitor to stop its watcher and cancel pending work; paused monitors stay listed and can be resumed. Resuming captures the current inputs before considering new work. Remove deletes the monitor and its queued work. After a server restart, monitors return paused until you resume them.

Automatic attempts appear in review history with their own evidence and limits. A monitor can miss work while it is paused or while the server is stopped; it is not a continuous guarantee.

## Security coverage in adapted reviews

An adapted review shows a **Security coverage** section grouped by recorded state: pending, in progress, investigated, blocked, unfinished and not applicable. It also lists blockers, remaining work and attack classes the method leaves unexamined. **Investigated** means only that an investigation was recorded for the unit. It does not mean the code is secure. Blocked and unfinished units stay visible and are never reported as covered.

## Deep security testing (preview)

Deep security testing is an optional extra stage that explores an authorization boundary on a disposable copy of your app. It is off by default. Nothing runs unless an operator turns it on and points it at a deep security worker, and ordinary reviews work the same without it.

What it does and does not do:

- **It finds leads, not findings.** Whatever the worker reports (a written summary, a "success" status, a log of its own commands) is kept as context with its limits. A lead is something to investigate, never a verdict.
- **A finding needs a replay.** A claim counts as reproduced only after Vibe-sec replays it itself against a fresh copy of the target, with a permitted-actor control. Until that happens the stage can show only "Inconclusive" or "Not reproduced".
- **A quiet run is not a clean bill of health.** "Not reproduced" means the worker found nothing it could point to, within its limits. It never means the app is secure.
- **A wrong target, a failed reset or a build mismatch makes the result inconclusive.**
- **No keys go to the worker.** Your checkout, provider keys and sign-in tokens are never sent. Anything that looks like a secret in the worker's output is masked before it is stored.
- **Stopping is confirmed, not assumed.** After you cancel, capacity is released only when a read-back shows the attempt has ended. Otherwise the attempt is shown as uncertain or quarantined and keeps its slot until it is cleaned up. A start whose reply was lost is looked up by its marker, never repeated.
- **Usage is not fully visible.** The worker makes model calls Vibe-sec cannot count, so the stage reports usage and cost as unknown.

This preview ships the worker side only. The disposable target, replay check and review screens are not part of it yet, so there is nothing to turn on from the app today.
