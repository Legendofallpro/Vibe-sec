# T3 Code, GUI, and model provider integration

Research date: 3 October 2026.

Status: source inspection and proposed architecture. This is not an approved product specification.

## Subsequent user decisions

The user accepted a local GUI and server, a controlled T3 Code fork, and TypeScript/JavaScript repositories using Node.js.

The provider layer must reuse T3 Code integrations for Claude, Codex, OpenCode, and other supported harnesses.

It must also provide custom model API connections, including DeepSeek, OpenRouter, and additional compatible endpoints.

Users can assign either connection path to individual review tasks. Detailed runner behavior and compatibility checks remain design work.

The two-provider wording in the initial scope proposal was too narrow. OpenAI and Anthropic are examples, rather than the full provider boundary.

## 1. Recommendation

T3 Code is a plausible foundation for the requested GUI and agent runtime integration.

My recommendation is a controlled fork with a separate review engine. The GUI and application API should call that same engine.

The user accepted an initial GUI connected to a server on the user's machine.

A shared server or hosted service needs a separate assessment of workspace isolation, credentials, authorization, and runtime ownership.

The product remains an automated AI code reviewer. A repository change is its input. It discovers findings without requiring another reviewer.

Using T3 Code supplies infrastructure. The original contribution must remain in the review method and its measured benefit.

## 2. What the user requested

- A GUI as part of the product.
- API capabilities.
- User-supplied model provider keys.
- Different providers and models for different review tasks.
- Investigation of T3 Code as an open-source foundation.
- A useful original contribution alongside acceptable overlap with existing work.

The accepted first-release scope includes provider API access and a separate application API for review automation.

The earlier CLI-first proposal is superseded. A CLI can remain an optional client of the engine.

## 3. Research method

I inspected official documentation and a temporary checkout of the public T3 Code repository.

Inspected commit: `fed41fa88bb27cb4325cb208d571393850bc63c2`.

The inspected server and GUI package versions are `0.0.45`. This does not establish that the commit is a released or tested build.

I did not install dependencies, run T3 Code, call model APIs, or modify its source.

The findings below describe visible source and documentation. Runtime compatibility and performance remain untested.

## 4. What T3 Code actually provides

T3 Code describes itself as an agent harness control surface. Its clients control agents running on the machine that owns the workspace.

It integrates other agent runtimes. It is not simply a generic HTTP client for arbitrary model APIs. [README](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/README.md)

The server owns provider processes, terminals, Git, and files. Shared client state belongs in a common runtime package.

Its orchestration records commands and events. Side effects run after durable intent is stored. [Architecture](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/docs/internals/overview.md)

| Existing part | Useful contribution to our product | Additional work |
| --- | --- | --- |
| React GUI and Electron shell | Projects, settings, streaming task views, and desktop delivery | A review workspace with findings and evidence |
| Git and diff services | Revisions, changed files, old/new content, and worktree operations | Review-specific scope and attribution rules |
| Provider instances | Separate configurations for agent integrations | Simple provider connection forms for our supported routes |
| Model catalogs and custom models | Selection of reported or manually entered model IDs | Capability validation for each review task |
| Provider adapters | Normalized events across agent runtimes | A review runner interface and supported execution policies |
| Child task delegation | Selection of different providers and models for child tasks | Fixed role routing, budgets, and review artifacts |
| Event persistence and subscriptions | Durable progress and client reconnect support | Review job state, findings, and evidence records |
| Authenticated RPC and HTTP | Existing client/server communication | A versioned application API for review automation |

### Existing integrations

The inspected built-in registry contains Codex, Claude, Cursor, Grok, OpenCode, Antigravity, Pi, and ACP Registry drivers.

The README's shorter list does not enumerate every integration in this source revision. [Built-in registry](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/provider/builtInDrivers.ts)

A provider instance identifies a configuration and account lifecycle. Threads route by instance, so one driver can have several configured instances.

The contract accepts unknown driver names. A missing implementation becomes unavailable; naming a driver does not create support for it. [Instance contract](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/packages/contracts/src/providerInstance.ts)

New built-in integrations require a driver implementation and registration in the build. This is a source extension point.

ACP Registry offers a runtime route to compatible coding agents. Those agents bring their own models, sign-in, and tools.

ACP does not provide a universal account-isolation guarantee. Custom model IDs also depend on support from the selected agent. [ACP documentation](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/docs/user/providers-acp.md)

I did not find a documented general GUI plugin interface for adding an entire review product without source changes.

### Cross-provider work already exists

The `delegate_task` tool accepts target provider and model overrides. It starts a child with the supplied task prompt.

Task status and cancellation are exposed separately. A wait timeout does not automatically cancel a child task.

This supports a possible foundation for separate review stages. It does not define those stages or their evidence requirements. [Delegation tools](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/mcp/toolkits/orchestrator/tools.ts)

Provider switching can retain native conversations and transfer summaries. That is useful infrastructure, but summaries can lose important review evidence.

Our stages should exchange typed findings, requirement references, and execution artifacts. They should not depend on transferring provider-specific reasoning state.

### Review-related source is not our complete engine

The inspected review contract provides diff preview and old/new file contents. These are useful GUI functions.

The RPC comment describes future persisted review sessions. That comment is not evidence of a completed automated review pipeline.

[Review contract](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/packages/contracts/src/review.ts), [RPC contract](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/packages/contracts/src/rpc.ts)

## 5. License and maintenance

T3 Code's root license is MIT. It permits modification and distribution while requiring preservation of the stated copyright and permission notice.

This supports the proposed reuse of its source. The distribution must also retain relevant dependency notices. [License](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/LICENSE)

The README describes the project as early. It also says that large contributions are generally not accepted at present.

Our plan should therefore work without upstream accepting the reviewer feature. A maintained fork has real update and compatibility costs.

Pin the starting revision. Keep review-specific changes in distinct modules and routes. Test the integration boundary before adopting later upstream changes.

Remote access, mobile clients, and additional desktop platforms need not enter the first release merely because T3 supports them.

## 6. How user-supplied keys fit

T3 already supports environment variables for provider instances. Sensitive variables are redacted when settings return to clients.

Its settings service stores those sensitive values separately. Non-sensitive variables do not receive the same treatment automatically. [Settings service](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/serverSettings.ts)

Claude documentation describes separate instances for different keys or endpoints. It also documents custom model IDs and an OpenRouter connection.

These routes still use Claude Code. Adding a custom ID does not bypass the runtime's protocol or capability limits. [Claude provider setup](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/docs/user/providers-claude.md)

The inspected default server secret store writes raw bytes into files with restricted directory and file permissions. This implementation does not encrypt those bytes.

Redaction and restricted permissions are useful controls. They are different from encryption at rest. [Secret store](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/apps/server/src/auth/ServerSecretStore.ts)

For our GUI, use explicit key fields with secret handling enabled by default. Store references to keys in routing profiles, rather than the keys themselves.

The storage decision should use an operating-system credential store or a separately encrypted store, according to deployment.

The backend should hold keys and make provider requests. Reports, prompts, browser storage, exported profiles, and test workers should not contain provider keys.

Application API credentials have a separate purpose. They authorize callers to use our reviewer; model provider keys authorize model requests.

## 7. Model selection for each task

The user's two example models are documented API models:

- Anthropic: `claude-opus-5-5`. [Official model documentation](https://platform.claude.com/docs/en/models/opus-5-5/overview)
- OpenAI: `gpt-6.1-sol`. [Official model documentation](https://developers.openai.com/api/docs/models/gpt-6.1-sol)

These documents establish identifiers and capabilities. They do not establish access for a particular account or superiority at our review tasks.

| Proposed task | Example selection | Required result |
| --- | --- | --- |
| Defect discovery | Anthropic / Opus 5.5 | Structured candidate findings and relevant code references |
| Evidence investigation | OpenAI / GPT-6.1 Sol | Checked code paths, expected-result sources, and proposed checks |
| Evidence challenge | User-selected supported model | Contradictory evidence and unresolved assumptions |
| Report preparation | User-selected supported model | A concise report preserving the recorded evidence status |
| Execute tests and record results | Software worker | Actual outputs, exit status, environment, and tested revisions |

The last task is not a model judgment. Model agreement does not establish that an expected result is correct.

A route should record provider connection, model ID, model options, time limit, output limit, and allowed tools.

Default routes can serve ordinary users. Advanced settings can assign separate models to each task.

Reject unsupported combinations before starting a job. Any fallback to another provider should follow an explicit configured policy and appear in the report.

### Arbitrary model names are not arbitrary compatibility

GPT-6.1 Sol uses the Responses API for tool calling. Its Chat Completions support does not include tool calling.

Claude Opus 5.5 has always-on adaptive thinking and rejects forced tool selection. These differences need provider-specific handling.

The provider layer should support declared protocols and capabilities. A connection test alone cannot establish reliable tool use or structured findings.

A proposed direct API support set includes Anthropic, OpenAI, DeepSeek, OpenRouter, and defined compatible-endpoint routes.

This path supplements the existing T3 Code harness integrations. It does not replace them or define the entire provider support set.

That proposal preserves broad configurability. It does not promise support for every model or every endpoint without validation.

## 8. Integration options

| Approach | Benefit | Cost | Assessment |
| --- | --- | --- | --- |
| Controlled T3 fork with a separate reviewer engine | Reuse GUI, repository services, runtime integration, and progress views | Upstream maintenance and adaptation to its domain model | Recommended for a local GUI with agent runtimes |
| Independent GUI and engine with selected source reuse | Greater control over a small review-specific product | Less immediate reuse; internal modules can be difficult to extract | Strong alternative if direct APIs dominate |
| External integration with unmodified T3 | Minimal fork maintenance; reviewer can be an external service or MCP tool | Limited review-specific GUI and dependence on existing interfaces | Useful integration, insufficient as the sole requested GUI |

The fork recommendation is an engineering inference. It is not a tested integration result.

The reviewer engine should depend on a small runner interface. T3 harness runners and direct model API runners can implement that interface.

Existing harnesses may reduce implementation effort. Direct API runners offer more control over tools, structured outputs, and execution budgets.

Their relative benefit needs a small integration test after the design is agreed. No new runtime or direct API implementation was built during this research.

## 9. Proposed product boundary

The GUI should provide provider connections, task routing, repository selection, review progress, findings, and evidence inspection.

The engine should own review state, candidate discovery, verification policy, original review methods, and final evidence status.

The GUI must not implement a separate review workflow. The application API should call the same engine.

Example application operations include creating a review, reading its status and findings, streaming progress, cancelling it, and downloading evidence.

T3 already has authenticated RPC, HTTP snapshots, and MCP tools. These are foundations, rather than a ready-made versioned review API.

Expose a narrow review API. Its callers should not receive unrestricted T3 terminal or filesystem authority. [HTTP contract](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/packages/contracts/src/environmentHttp.ts)

### Execution isolation

T3 documents that projects are organizational boundaries, not filesystem sandboxes. Its read scope can access files outside a project.

Provider permission modes also depend on the underlying agent. They are not a universal execution boundary. [Environment authentication](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/docs/internals/environment-auth.md)

Our test execution worker needs explicit isolation. It should receive the repository revision and test artifacts without provider keys or unrelated host files.

Concurrent review stages should use immutable source revisions or separate disposable checkouts. They must not edit a shared active developer workspace.

## 10. Next decisions and checks

1. Refine the accepted local deployment and its execution boundary.
2. Detail the accepted GUI scope with review pages and provider/task settings.
3. Define the required combination of T3 harness integration and custom model API runners.
4. Define the shared engine, evidence records, and application API boundary.
5. Continue the originality research inside this automated reviewer.
6. Review the architectural design and written specification before implementation planning.

The later integration checks should cover two configured providers, task routing, unavailable models, cancellation, reconnect, key redaction, and execution isolation.

Compare findings using the same supported tools and budgets. A new provider selector does not establish improved review quality or uniqueness.
