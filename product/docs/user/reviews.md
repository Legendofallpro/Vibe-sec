# Reviews

Use **Reviews** to inspect a committed Node change or saved files in the selected connected environment. A review records its submitted content, profile version, producing routes, limits, findings and evidence. Zero findings do not certify safety. Failed, partial, cancelled and interrupted reviews remain available in history.

## Set up an environment

Open **Settings → Providers → Review setup** for the environment you intend to review. Owner access is required. Ordinary provider settings remain separate from review connections.

1. Save a direct Responses, Anthropic Messages or Chat Completions connection with your HTTPS endpoint and provider key. The endpoint must end in `/responses`, `/messages` or `/chat/completions` for the selected protocol. Enter the exact model for each role when saving a profile. Messages requires structured JSON output and strict custom tools. Chat uses the fixed `openai-strict` dialect: streamed strict function tools, strict JSON-schema output, Bearer authentication and `max_completion_tokens`. An endpoint advertising OpenAI compatibility may still be unsupported; DeepSeek and OpenRouter dialects are not supported by this selection. Unsupported models fail without changing protocol or request parameters. Direct connections remain configured and unverified until live support is established. Native work refuses to run while its startup policy is unverified.
2. Save an execution configuration. Leaving the runtime fields empty creates a source-only configuration: source review can be useful, while requested executable checks are recorded as unavailable. A configured runtime requires a supported immutable managed image and environment-local Docker configuration. Lifecycle scripts remain disabled and preparation commands default empty. The preparation bridge does not guarantee an egress firewall.
3. Save a four-role profile with explicit connection IDs, exact models, an execution ID and limits. Fallback is disabled. A key replacement returns a **new connection ID**; choose it in an explicit new profile version. Existing jobs and profiles retain their original choices. Retirement removes future choices, while removing an old credential can limit jobs that still reference it.
4. Select an active environment-local project and register its repository. Authorize any untracked relative paths explicitly. Activate retained source storage and grant this current session the required repository operations. Registration retains the canonical repository binding; a changed project path requires a new registration and new grants.

Capture uses 750 ms settling, a 5000 ms coalescing bound and three retries. Saved symlinks are unsupported. Status explains unavailable source storage and unsupported retained capture settings; it does not silently move old evidence or upgrade old registrations. Pathname and Git containment retain limits, and configuration is not a support certificate.

Provider-key inputs are temporary and are never loaded from status. Restricted **application review tokens** are separate from provider keys: choose exact repository/operation grants and a lifetime, copy the one-time returned token to private storage outside the browser, then hide it. Revocation removes the token's review grants and application session. Tokens cannot administer the environment or delegate terminal credentials. Grants belong to the exact verified session; reconnecting as a different session does not inherit them.

## Submit a review

Choose the connected environment in Reviews. Copy the registered repository ID and saved profile ID/version from setup. Enter the base and submitted refs for a committed change, or select saved files with a base ref. Detailed reviews are capped at 15 minutes and 24 controllable model requests; automatic reviews at 90 seconds and six. Saved-content reviews cannot establish historical requirement continuity.

Model tasks and preparation are capped at five minutes within remaining job time; checks at one minute. Request limits count controllable dispatches; native internal request totals remain unknown. Executable checks run in managed workers without provider keys, harness files, application tokens or a Docker socket. Time, capacity, preparation and output limits can leave missing work visible in a partial report.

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

## Read progress, evidence and reports

History opens recorded jobs. Reconnect progress resumes after the last delivered sequence and recovers missed events in order. Check the accepted routes/limits and the report's actual producing connection/model facts, unavailable checks, truncation, contrary results and missing planned work. Cancellation records its reason; remote stop can remain uncertain.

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

Use a recorded artifact ID to read evidence when this session has both **read** and **evidence** grants for that review's repository. JSON and Markdown exports require **read** and contain the same recorded sanitized report facts shown in the GUI. Source/model Markdown is rendered with raw HTML and unsafe links removed. Exporting or inspecting a report does not rerun models or checks.

The HTTP API uses the same authenticated jobs and reports under `/api/v1/reviews`. Progress uses authenticated Server-Sent Events at `/:reviewId/events`; reconnect with the last accepted event ID in `Last-Event-ID` or the matching `afterSequence` cursor. A finite recorded replay is available at `/:reviewId/events/replay`. Restricted bearer tokens can call review endpoints with their explicit grants. Cookie mutations require an explicit same-origin or configured trusted development Origin; missing, invalid, null or unrelated origins are rejected, including requests that also carry an Authorization header. Review and one-time token responses are not HTTP cached. A disconnected or missing selected environment cannot fall back to another server.
