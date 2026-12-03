# PentAGI in Vibe-sec: custom integration design

Date: 29 October 2026. Status: **design proposal for presentation. Nothing here is built, installed, run or validated.** No PentAGI service, Docker container, target or model call was used to write it. It builds on the [PentAGI worker plan](../superpowers/plans/2026-10-23-pentagi-worker-plan.md) (tasks PG0–PG5, checks P1–P8) and does not replace it. Where this document adds a concrete choice that the plan leaves open, it says so and marks the choice as a proposal for PG0/PG1 review.

Inputs: [project overview](../PROJECT_PLAN.md), [specification §5.2, §7.7, §9, §10](../superpowers/specs/2026-10-03-automated-ai-code-reviewer-design.md), [M4 plan](../superpowers/plans/2026-10-09-m4-security-evaluation-plan.md), [coordinator](../superpowers/plans/2026-10-09-reviewer-implementation-plan.md), [licensing pass](2026-10-10-quick-licensing-pass.md), [tool assessment](2026-10-09-additional-tool-integration-assessment.md), [Cloudflare skill assessment](2026-10-25-cloudflare-security-audit-skill-assessment.md), the 23 October local PentAGI source analysis (`.worktrees/vibe-sec-diagnostics/product/.logs/pentagi-fit-research-20261023/`), current review contracts in `product/packages/contracts/src/review/contracts.ts`, and new web research done on 29 October (sources inline and in §10).

---

## 1. Pitch

Vibe-sec already reviews a captured code change: it reads the source, runs checks in sealed containers, and labels each finding with the evidence that supports it. What it cannot do on its own is **try to break the running application** the way an attacker would. PentAGI is an open-source, self-hosted, multi-agent penetration-testing system. It has a planner, specialist agents, a Kali tool sandbox and an API. The proposal is to let a developer opt in to a **deep security check**. Vibe-sec builds a disposable copy of the app from the reviewed snapshot (M4.2), and a pinned PentAGI service explores it inside a closed network. PentAGI's output comes back only as **leads**. Vibe-sec then replays any concrete claim with its own managed access check against the same target, with a positive and a negative control, before any "reproduced" label can appear. The check is **optional** for three reasons. It adds a heavy separate service stack. Its model usage cannot yet be capped as precisely as the core review's. And the core source review must stay complete and trustworthy without it. If PentAGI is absent, fails or is cancelled, the user's review loses nothing it would otherwise have had.

## 2. What PentAGI is (facts as of 29 October 2026)

| Topic | Fact | Source |
| --- | --- | --- |
| What | Self-hosted autonomous penetration-testing platform built from AI agents; a "flow" is one run with a goal, made of tasks and subtasks | [README](https://github.com/vxcontrol/pentagi), [architecture docs](https://pentagi.com/docs/concepts/architecture/) |
| Latest release | **v2.2.0, 5 October** (year not printed on the page; context says 2026). Earlier releases: v2.1.0 (29 May), v2.0.0 (11 Apr), v1.2.0 (25 Feb, REST API access added) | [Releases](https://github.com/vxcontrol/pentagi/releases), [v2.2.0](https://github.com/vxcontrol/pentagi/releases/tag/v2.2.0) |
| Reference source pin | `cffed9485aa1cca70762cd08a57ac62a80406258` (main, 22 Oct 2026). Used in our 23 October source analysis. Not rechecked today against newer commits | [Pinned tree](https://github.com/vxcontrol/pentagi/tree/cffed9485aa1cca70762cd08a57ac62a80406258) |
| Backend / UI | Go backend with REST and GraphQL under `/api/v1`, Bearer API tokens created in the UI; React/TypeScript UI on port 8443 | [README](https://github.com/vxcontrol/pentagi) |
| Core services | `pentagi` (API + UI), `pgvector` (PostgreSQL + pgvector: stores every command, output and embedding), `pgexporter`, `scraper` (isolated browser) | [Architecture](https://pentagi.com/docs/concepts/architecture/) |
| Optional services | Graphiti + Neo4j knowledge graph (beta, off by default; Graphiti API has no built-in auth). Langfuse (with ClickHouse, Redis, MinIO) for LLM traces. OpenTelemetry + Grafana + VictoriaMetrics + Jaeger + Loki for telemetry | [README](https://github.com/vxcontrol/pentagi) |
| Agents | primary_agent, assistant, generator, refiner, adviser, reflector, searcher, enricher, coder, installer, pentester, plus memorist and reporter | [Agents docs](https://pentagi.com/docs/concepts/agents/) |
| Built-in limits | `MAX_GENERAL_AGENT_TOOL_CALLS` 100 and `MAX_LIMITED_AGENT_TOOL_CALLS` 20 **per agent chain**. Repeat detection on the third identical call; reflector stop after three rounds. Execution monitor is beta and off by default | [Agents docs](https://pentagi.com/docs/concepts/agents/) |
| Sandbox | One Docker container per flow. Default pentest image `vxcontrol/kali-linux`. `DOCKER_IMAGE_SELECTION_MODE` (`llm` by default, or `fixed`) and `DOCKER_ALLOWED_IMAGES` | [README](https://github.com/vxcontrol/pentagi) |
| Tools | Terminal, file read/write/edit, browser/scraper, unified `web_search` (v2.2.0), memory, delegation; "20+ professional security tools" such as nmap, Metasploit and sqlmap | [README](https://github.com/vxcontrol/pentagi), [v2.2.0](https://github.com/vxcontrol/pentagi/releases/tag/v2.2.0) |
| Models | 13 provider types in v2.2.0, including OpenAI, Anthropic, Gemini, Bedrock, DeepSeek, Mistral and xAI. Also custom OpenAI-compatible endpoints (OpenRouter, vLLM, Azure, OpenCode Go plan) and Ollama. `LLM_FALLBACK_PROVIDER` retries failed calls on a second provider | [README](https://github.com/vxcontrol/pentagi), [v2.2.0](https://github.com/vxcontrol/pentagi/releases/tag/v2.2.0) |
| Minimum footprint | 2 vCPU, 4 GB RAM, 20 GB disk, Docker Compose. This is the base stack only. Neo4j's suggested defaults alone are 4 CPU / 4 GB | [README](https://github.com/vxcontrol/pentagi) |
| Recent security fix | **CVE-2026-14784**: up to v2.1.0, `DOCKER_INSIDE=true` (the shipped example setting) mounted the host Docker socket into every sandbox, so a prompt-injected agent could take over the host. v2.2.0 drops capabilities to an allow-list, adds a process cap, defaults `DOCKER_INSIDE=false`, and adds `DOCKER_INSIDE_HOST` plus optional startup policy tests | [v2.2.0](https://github.com/vxcontrol/pentagi/releases/tag/v2.2.0) |
| Network exposure | Each flow publishes two sandbox ports from 28000 upward on `DOCKER_PUBLIC_IP` (default `0.0.0.0`). Docker-published ports bypass ufw/firewalld. `PROXY_URL` does **not** cover sandboxes, scraper or Graphiti; their egress must be restricted at the network level. Update check to `update.pentagi.com` unless `UPDATE_CHECK_INTERVAL=0` | [Security docs](https://pentagi.com/docs/configuration/security/) |
| Control-plane privilege | The `pentagi` container runs as root to use the Docker socket. A separate worker node is recommended for production | [Security docs](https://pentagi.com/docs/configuration/security/) |

### API surface we would drive (source-read at the pinned revision, not runtime-tested)

From our [23 October source analysis](../../.worktrees/vibe-sec-diagnostics/product/.logs/pentagi-fit-research-20261023/upstream-source-analysis.md):

- **Create:** `POST /api/v1/flows/` with `input`, `provider`, optional `functions` and `resource_ids`; GraphQL `createFlow`. Creation returns an ID **before** the sandbox is prepared. Preparation runs asynchronously, with up to 30 minutes, and can fail later. **No client idempotency key.**
- **Control:** `PUT /flows/{id}` with `stop`, `finish`, `input`, `rename`, `report`. `stop` cancels task work but keeps the sandbox. `finish` removes containers on a best-effort basis, and individual failures are logged and skipped. `DELETE` calls finish and then removes records.
- **Progress:** GraphQL subscriptions (`graphql-transport-ws`). The hub is in-memory with a buffer of 50 and **drops events** after a 5-second send timeout, and there is no replay cursor. Queries are needed for correctness.
- **Traces:** tool calls (id, name, args, result, status, duration, flow/task/subtask ids), terminal logs, screenshots and files. Tool results above 16 KiB may be summarised. A tool call can be `finished` while its result text describes an error.
- **Result:** `TaskResult { success, result, message }`, where `result` is free prose. There is no structured finding or evidence schema.
- **Gaps that matter to us:** no flow-wide request, token, cost or time limit. Retries happen at several internal layers (3× agent, up to 10× on rate limits, plus optional fallback provider). Running flows **resume automatically** after a PentAGI restart. The `functions` allow-list fields had no consumer found in 207 inspected files. The MCP client is an RFC only, and custom MCP and plugins are listed as Enterprise features.
- v2.2.0 also states that API tokens can no longer manage users or tokens over REST, which helps with least privilege.

### License and what it means for us

- `LICENSE` is **MIT**, copyright "PentAGI Development Team" ([LICENSE](https://raw.githubusercontent.com/vxcontrol/pentagi/master/LICENSE)).
- `NOTICE` says the integrated **VXControl Cloud SDK** is "AGPL-3.0 with a special exception for this official PentAGI project" ([NOTICE](https://raw.githubusercontent.com/vxcontrol/pentagi/master/NOTICE)).
- An **EULA** limits use to authorised testing. The grant is revocable and non-transferable, and the EULA can be changed by the developers. It names UK law. It states that MIT governs the source code where the two conflict ([EULA](https://raw.githubusercontent.com/vxcontrol/pentagi/master/EULA.md)).
- **Implication:** we run the official image as a separate service and call its API. We do not copy its source. That keeps our obligations narrow: follow the EULA's authorised-use terms, keep notices if we ever redistribute an image, and avoid shipping the Cloud SDK inside our product. If we later copy any Go source, the plan's per-file notice decision applies (PG0). The EULA's revocability and its unclear position on internal commercial use need a short legal read before anything is advertised. **This is not legal advice.**

## 3. The custom integration design

### 3.1 Principle

PentAGI is a **lead generator and explorer**, not an authority. Vibe-sec keeps everything that decides truth or spends shared resources: review and finding IDs, snapshot and target identity, admission, budgets, evidence states, challenge, reporting and cleanup accounting. This repeats the plan's responsibilities table; the design below makes it concrete.

### 3.2 Architecture

```mermaid
flowchart LR
  subgraph T3["T3 Code GUI / Vibe-sec API"]
    UI["Review view: 'Deep security check' opt-in<br/>scope, limits, model route shown first"]
  end

  subgraph Engine["Vibe-sec review engine (server)"]
    RS["ReviewService / AutomatedReviewService<br/>snapshot, roles, limits"]
    SI["M4.1 SecurityInvestigation<br/>security context + coverage ledger<br/>(authorization units)"]
    ADM["DeepSecurityAdmission<br/>intent persisted, ExecutionCapacity (2 slots),<br/>remaining deadline"]
    TS["M4.2 TargetService<br/>start/reset/stop, build/config/seed digests,<br/>test actors"]
    AD["PentagiAdapter (new, security/pentagi/)<br/>create, reconcile, stream+readback,<br/>stop/finish, closure read-back"]
    ING["ObservationIngest<br/>bound, digest, mask learned secrets,<br/>reject unsafe paths"]
    ARC["M4.2 AccessRuleCheck<br/>managed replay: positive + negative control"]
    EP["EvidencePolicy + challenge role<br/>only path to an evidence state"]
    RR["ReportRenderer<br/>source review vs. active stage shown separately"]
  end

  subgraph Owned["Owned isolated execution host (separate Docker daemon)"]
    subgraph JobNet["Internal job network (no default route)"]
      TGT["Disposable Express target<br/>built from snapshot"]
      GW["Vibe-sec egress gateway<br/>allow: target only; records exchanges"]
      SBX["PentAGI flow sandbox<br/>pinned kali image digest"]
    end
  end

  subgraph PG["PentAGI control plane (pinned v2.2.x, separate resource plan)"]
    API["pentagi API /api/v1<br/>REST + GraphQL"]
    DB[("pgvector<br/>per-deployment memory")]
  end

  LLM["Model provider<br/>(PentAGI route, via PROXY_URL allow-list)"]

  UI --> RS --> SI --> ADM
  ADM --> TS --> TGT
  ADM --> AD --> API
  API --> SBX
  API --> DB
  API --> LLM
  SBX --> GW --> TGT
  AD -- "traces, files, task results" --> ING
  GW -- "recorded exchanges" --> ING
  ING -- "ExternalObservation + ExternalLead" --> SI
  SI -- "proposed AccessRule" --> ARC --> TGT
  ARC -- "CheckObservation (http-access)" --> EP
  ING --> EP
  EP --> RR --> UI
```

The diagram makes three design choices that go beyond the plan's wording. All three are proposals for PG0.

1. **Owned execution host.** Run the PentAGI control plane with `DOCKER_INSIDE_HOST` or a worker node pointed at a **separate Docker daemon** that hosts only the target and the sandbox. Vibe-sec's own host daemon is never handed to PentAGI. This applies the v2.2.0 worker-node kit to our rule that reviewed code never runs on the host.
2. **Vibe-sec egress gateway.** The sandbox's only route goes through a small Vibe-sec-owned HTTP(S) gateway on the job network. The gateway allows only the target's registered endpoint, rejects redirects or alternate address spellings that leave scope, and **records every exchange** (method, path, status, sanitised headers and body digests). The recording is useful because it is not text the agent wrote. It closes the "terminal can reach anything" gap from the source analysis at the network layer rather than in a prompt (plan: "Enforce allowed target traffic outside model prompts").
3. **Replay before reproduce.** No PentAGI artefact, including a gateway recording, can on its own move a finding to a "reproduced" state in the first profile. A concrete claim becomes a proposed `AccessRule`, and M4.2's `AccessRuleCheck` re-runs it with registered test actors after a reset. Gateway recordings may be accepted as a qualified capture path later, once P6 shows they cannot be forged or mis-attributed.

### 3.3 How PentAGI output maps to our evidence states

Existing evidence states (`EvidenceState` in `contracts.ts`): Supported by source evidence, Reproduced regression, Reproduced requirement violation, Observed loss of test protection, Contradicted, Not reproduced, Inconclusive. Attempt status and evidence state are separate fields (spec §9.1).

| What comes back | Classified as | Effect on a finding |
| --- | --- | --- |
| Flow or task status `finished` / `success=true` | Attempt status only | None. Status is not evidence ([source: forced finish marks unexecuted tasks finished](https://github.com/vxcontrol/pentagi/blob/cffed9485aa1cca70762cd08a57ac62a80406258/backend/pkg/controller/flow_finish.go#L173-L225)) |
| Reporter prose ("IDOR found on /notes/:id") | `ExternalObservation{kind:"model-claim"}` → `ExternalLead` | Becomes a **candidate** for discovery or investigation. Pending until investigated. Never "reproduced" |
| Tool-call trace or terminal log showing an HTTP request | `ExternalObservation{kind:"tool-trace", captureOrigin:"worker-reported"}` | Context for investigation and challenge. Agent-authored, so it cannot prove execution |
| Gateway recording of the exchange | `ExternalObservation{kind:"http-exchange", captureOrigin:"gateway-recorded"}` | Strong lead, and it supplies the exact rule to replay. Not accepted as reproduction in v1 |
| Managed replay: unauthorised actor gets the forbidden result, permitted-actor control passes, reset OK, build digest matches the head snapshot | `CheckObservation{request.profile:"http-access"}` | Can support **Reproduced requirement violation** (the rule is the requirement) |
| Same replay, **plus** a base-snapshot target that denies the same request under the same rule and controls | Two `CheckObservation`s | Can support **Reproduced regression** (continuing requirement, base passes, head fails) |
| Replay where the unauthorised actor is denied and controls are valid | `CheckObservation` | **Not reproduced**. Not "Contradicted" unless challenge shows the exact claimed conditions were tested |
| Reset failed, build or config digest mismatch, target unready, gateway rejected scope, replay timed out | `CheckObservation{outcome:"setup_failed"/"timeout"}` | **Inconclusive** for the active part. Source evidence state is kept. Review is `partial` |
| PentAGI unavailable, cancelled, uncertain create or unresolved closure | Attempt status | No change to findings. Active coverage is shown as not examined. Review is `partial` only if the stage was selected |
| PentAGI reports nothing | Attempt status + coverage | **No clean claim.** "No vulnerability found" is never shown as "secure" |

One code fact constrains this. Today `ManagedEvidence.verifyObservation` rejects any observation whose `request.profile !== "vitest"` or `request.targetId !== null`. The `http-access` branch must be added by **M4.2**, with target-identity checks. The PentAGI work must not add it. This keeps the plan's rule that PentAGI traces are never encoded as Vitest observations.

### 3.4 Budgets and limits

All figures are **existing** defaults unless marked *proposal*.

| Limit | Value | How it applies to PentAGI |
| --- | --- | --- |
| Detailed review wall clock | 15 min | The PentAGI attempt receives a deadline taken from the review's remaining time. *Proposal:* reserve at least 4 min for replay, challenge and report, and give PentAGI the rest, capped by profile. No fresh deadline |
| Model requests | 24 observable per review | PentAGI's internal calls (nested agents, retries, fallback, reporter) are **not observable** through its API. Shown as "unknown internal requests and cost". The plan has **not** approved this exception. See the open decision in §7 |
| Execution containers | 2 globally, 2 CPU / 2 GiB / 128 processes each | Phase A: target (slot 1) + flow sandbox (slot 2). Phase B: finish the flow, **read back** that its containers are gone, release slot 2, reset the target, then run the managed replay in slot 2. A base-snapshot comparison runs as a second, sequential target. Footprint that does not fit is queued or refused |
| Check limit | 60 s per check | Applies to each managed replay, not to PentAGI exploration |
| Output | 1 MiB per stream, explicit artifact limits | Ingested traces are bounded and digested; truncation is recorded. Missing required material blocks "reproduced" |
| PentAGI internal knobs (*proposal*) | `MAX_GENERAL_AGENT_TOOL_CALLS` lowered (e.g. 30), `EXECUTION_MONITOR_ENABLED=true`, `LLM_FALLBACK_PROVIDER` unset, `DOCKER_IMAGE_SELECTION_MODE=fixed` with a digest-pinned allowed image | These reduce spend and variance. They are **not** a hard aggregate cap, and the UI must not present them as one |
| Control plane | Separate documented resource plan | It does not count against the 2 execution slots, and it never receives repository code to run |

### 3.5 Secret and egress isolation

- **Never sent to PentAGI:** the owner's checkout, `.env` files, provider keys from Vibe-sec's keychain, T3 harness sessions or subscription tokens, the Docker socket of the Vibe-sec host, or the target's backend endpoint as a public DTO.
- **Sent:** a natural-language scenario with an exact scope ("target is `http://target:3000`; actors alice, bob and anon; the question: can a non-owner read or delete another user's note?"), plus **synthetic, seeded test-actor tokens** created per target instance. These tokens are canaries. Seeing them in PentAGI memory, Langfuse or exports after cleanup counts as a P5 failure.
- **Model credentials for PentAGI** live in PentAGI's own provider configuration. Vibe-sec stores only the PentAGI API token in its existing `CredentialStore` and resolves it in the backend. We do not copy subscription tokens or expose the T3 bridge as a general LLM proxy (plan PG0).
- **Egress:** the sandbox and scraper sit on an internal network whose only way out is the gateway, which allows the target only. There is no DNS resolution beyond the target name. The control plane reaches only the chosen model host through `PROXY_URL`, with outbound firewall rules on the host. `UPDATE_CHECK_INTERVAL=0`. Search engine keys are not configured, so `web_search` has no working backend; PG0 must confirm it then fails closed. `DOCKER_PUBLIC_IP=127.0.0.1`. The image is pre-pulled, with no internet installs during a run.
- **Data at rest:** Langfuse, OpenTelemetry and Graphiti are **off** in the first profile. PentAGI's pgvector keeps every command and output. *Proposal:* use one PentAGI deployment (or one `TENANT_ID` schema, if PG0 shows that isolates memory) per project. Export what we need, then `DELETE` the flow. A deleted flow does not prove deleted memory, so retention is tested with canaries (P5).
- **Inbound sealing:** every incoming string passes the review's learned-secret and credential-spelling masks before storage or model input. Secret-bearing paths are withheld rather than rewritten. Remote filenames and URLs are untrusted (plan PG3).

### 3.6 Cancellation and uncertain stop

```mermaid
stateDiagram-v2
  [*] --> IntentPersisted: user opt-in + admission + slot reserved
  IntentPersisted --> CreateSent: POST /flows (input carries attempt marker)
  CreateSent --> Accepted: flow id recorded
  CreateSent --> CreateUncertain: timeout / lost response
  CreateUncertain --> Accepted: reconcile finds exactly one flow with marker
  CreateUncertain --> Uncertain: cannot prove 0 or 1 flows
  Accepted --> Preparing
  Preparing --> Running: sandbox ready (read back)
  Preparing --> Failed: async preparation failed
  Running --> Collecting: task done / deadline near / cancel
  Collecting --> Stopping: export bounded traces + files first
  Stopping --> Finishing: PUT stop acknowledged
  Finishing --> ClosureCheck: PUT finish acknowledged
  ClosureCheck --> Closed: owned containers read back as gone, slot released
  ClosureCheck --> ClosureUncertain: containers remain / unknown
  ClosureUncertain --> Quarantined: slot kept, owned env isolated, user told
  Failed --> ClosureCheck
  Uncertain --> Quarantined
  Closed --> [*]
```

Rules:

- **Persist intent before side effects.** The attempt ID is written inside the flow `input` as a marker (for example `vibesec-attempt:<uuid>`). After a lost create response, the adapter lists flows and matches that marker. It **never** sends a second create. If it cannot prove whether zero or one flows exist, the attempt stays `uncertain` and holds its slot. The marker approach assumes a flow list or query that returns `input` or a title; PG0 must confirm this.
- **Stream for speed, read back for truth.** Subscriptions can drop events, so the adapter periodically queries flow, tasks and tool calls and deduplicates by upstream IDs. A gap in the stream never implies completion.
- **Cancel = close admission → export → stop → finish → read back.** Do not call `report` during cancellation, because it starts new model work with its own 30-minute allowance and three retries. An acknowledgement is not closure. Capacity is released only after the owned containers are confirmed gone. Never stop the shared PentAGI service or touch another flow's containers.
- **Restarts.** PentAGI automatically resumes running flows after it restarts. When Vibe-sec restarts, or when it detects a PentAGI restart (health epoch change), every non-terminal attempt is driven to stop → finish and marked `interrupted`, never resumed. A short uncontrolled resumption window may remain. That is an upstream gap and blocks P3/P7 until it is shown to be bounded, or until an upstream setting or patch removes it.

## 4. Contract sketches (proposal; for this document only, not the codebase)

These follow the existing style in `packages/contracts/src/review/contracts.ts` (`Schema.Struct`, `Schema.Literals`, branded IDs, bounded strings, `onExcessProperty: "error"` at decode). They implement PG1's bullets. Exact files are confirmed against current source before a writer is assigned.

```ts
import * as Schema from "effect/Schema";
import {
  ReviewId, SnapshotId, TargetId, ObservationId, ArtifactId, FindingId, TaskId,
} from "./contracts.ts";

const bounded = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));
const digest = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/));

export const ExternalAttemptId = bounded(128).pipe(Schema.brand("ExternalAttemptId"));
export const DeepSecurityProfileId = bounded(128).pipe(Schema.brand("DeepSecurityProfileId"));

/** Backend-only. Never part of a public DTO. */
export const PentagiWorkerIdentity = Schema.Struct({
  kind: Schema.Literal("pentagi"),
  edition: Schema.Literal("oss"),
  sourceRevision: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)),
  imageDigests: Schema.Struct({ control: digest, sandbox: digest, scraper: Schema.NullOr(digest) }),
  policyVersion: bounded(64),
  credentialRef: bounded(256), // CredentialStore reference, not the token
});

/** Reuses M4.2's planned AccessRule shape. */
export const AccessRule = Schema.Struct({
  actorId: bounded(128),
  resourceId: bounded(256),
  method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: bounded(2048),
  expectedStatus: Schema.Int,
  bodyCondition: Schema.NullOr(bounded(1024)),
});

export const TargetIdentity = Schema.Struct({
  targetId: TargetId,
  snapshotId: SnapshotId,
  buildDigest: digest,
  configDigest: digest,
  seedDigest: digest,
  scopePolicyDigest: digest,
});

/** What the engine admits. API callers cannot supply endpoints, tokens or bindings. */
export const DeepSecurityRequest = Schema.Struct({
  attemptId: ExternalAttemptId,
  reviewId: ReviewId,
  snapshotId: SnapshotId,
  baseSnapshotId: Schema.NullOr(SnapshotId),
  profile: Schema.Struct({ id: DeepSecurityProfileId, version: Schema.Int }),
  target: TargetIdentity,
  scenario: Schema.Struct({
    coverageUnitIds: Schema.Array(bounded(128)).check(Schema.isMaxLength(16)), // M4.1 units
    question: bounded(4096),
    actorIds: Schema.Array(bounded(128)).check(Schema.isMinLength(2), Schema.isMaxLength(8)),
    seedRules: Schema.Array(AccessRule).check(Schema.isMaxLength(32)),
    leadFindingIds: Schema.Array(FindingId).check(Schema.isMaxLength(16)),
  }),
  limits: Schema.Struct({
    deadlineAt: Schema.DateTimeUtc,          // derived from remaining review time
    modelRequests: Schema.Union([
      Schema.Struct({ mode: Schema.Literal("enforced"), max: Schema.Int }),
      Schema.Struct({ mode: Schema.Literal("unknown-internal"), acceptedPolicyId: bounded(128) }),
    ]),
    executionSlots: Schema.Literal(2),      // target + sandbox, from existing capacity
  }),
});

export const ExternalOwnership = Schema.Literals([
  "intent", "create-sent", "accepted", "create-uncertain", "uncertain", "reconciled",
]);

export const PentagiFlowHandle = Schema.Struct({
  attemptId: ExternalAttemptId,
  marker: bounded(128),                       // embedded in flow input for reconciliation
  ownership: ExternalOwnership,
  flowId: Schema.NullOr(Schema.Int),          // upstream ID; null until proven
  taskIds: Schema.Array(Schema.Int).check(Schema.isMaxLength(256)),
  worker: PentagiWorkerIdentity,
});

export const ExternalAttemptStatus = Schema.Struct({
  attemptId: ExternalAttemptId,
  phase: Schema.Literals([
    "queued", "preparing", "running", "collecting", "stopping", "finishing",
    "completed", "failed", "cancelled", "timed-out", "interrupted", "uncertain",
  ]),
  closure: Schema.Literals(["not-started", "closed-verified", "closure-uncertain", "quarantined"]),
  usage: Schema.Struct({
    observableRequests: Schema.NullOr(Schema.Int),
    internalRequests: Schema.Literal("unknown"),
    cost: Schema.Literal("unknown"),
  }),
});

/** Bounded, sealed, never an evidence state by itself. */
export const ExternalObservation = Schema.Struct({
  id: ObservationId,
  attemptId: ExternalAttemptId,
  reviewId: ReviewId,
  target: TargetIdentity,
  kind: Schema.Literals(["model-claim", "tool-trace", "terminal-log", "http-exchange", "artifact"]),
  captureOrigin: Schema.Literals(["worker-reported", "gateway-recorded"]),
  upstream: Schema.Struct({
    flowId: Schema.Int,
    taskId: Schema.NullOr(Schema.Int),
    subtaskId: Schema.NullOr(Schema.Int),
    toolCallId: Schema.NullOr(bounded(128)),
    toolName: Schema.NullOr(bounded(128)),
  }),
  artifactId: ArtifactId,
  contentDigest: digest,
  truncated: Schema.Boolean,
  masked: Schema.Boolean,
  capturedAt: Schema.DateTimeUtc,
});

/** Handed to investigation like a DiagnosticLead. Not a finding; cannot be reported as one. */
export const ExternalLead = Schema.Struct({
  kind: Schema.Literal("external-security-lead"),
  observationIds: Schema.Array(ObservationId).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  claim: bounded(4096),
  proposedRule: Schema.NullOr(AccessRule),   // replay candidate; still validated against registered actors
  sourceAttribution: Schema.Literals(["unknown", "proposed"]), // source location comes from our investigation
});
```

**Mapping to existing shapes (no new evidence labels):**

- The replay uses the existing `CheckRequest` with `profile: "http-access"`, `targetId` set, and `assertionRequirementIds` pointing at the access rule. The result is the existing `CheckObservation`. M4.2 adds the target-aware branch to `verifyObservation`.
- `EvidencePolicy.decide(candidate, observationIds, requirementIds)` is unchanged in signature. *Proposal:* when any id refers to an `ExternalObservation`, `decide` treats it as context only. It may contribute limitations text, but an `evidenceState` other than "Supported by source evidence" or "Inconclusive" requires at least one verified `http-access` `CheckObservation` on a matching `TargetIdentity`.
- `FindingDecision.limitations` carries text such as "Active stage: PentAGI attempt timed out; 2 of 3 authorization units not examined."

## 5. Demo scenario for tomorrow

**Be explicit on stage: this is a storyboard of the designed flow. Nothing in it has run.**

### Fixture: `notes-api` (disposable Express app)

- Routes: `GET /notes/:id`, `DELETE /notes/:id`, both behind `requireAuth` and `requireOwner(note)`.
- Seed: users `alice` (owner of `n-alice-1`), `bob` (ordinary user), `anon`. Tokens are generated per target instance.
- **The change under review:** a refactor moves `DELETE /notes/:id` into a new router and drops `requireOwner`. The same commit edits the test so the delete case runs as `alice`. The old "bob gets 403" test is removed, so the tests still pass. This matches M4.1's authorization-first scope and the lost-test-protection story.

### Step by step

```mermaid
sequenceDiagram
  actor Dev as Developer (T3 GUI)
  participant VS as Vibe-sec engine
  participant TS as TargetService (M4.2)
  participant PA as PentagiAdapter
  participant PG as PentAGI flow
  participant GW as Egress gateway
  participant AR as AccessRuleCheck

  Dev->>VS: Review change base..head (detailed)
  VS-->>Dev: Source finding: DELETE /notes/:id missing ownership check<br/>state = Supported by source evidence<br/>lead: test protection lost
  Dev->>VS: Tick "Deep security check", target profile notes-api
  VS-->>Dev: Shows scope, slots 2/2, deadline, model route, "internal usage: unknown"
  VS->>TS: start(head snapshot) -> build/config/seed digests
  VS->>PA: DeepSecurityRequest (attempt persisted first)
  PA->>PG: POST /flows (scenario + marker)
  PG->>GW: requests as bob/anon against target
  GW-->>PA: recorded exchanges
  PG-->>PA: traces + "IDOR on DELETE" prose
  PA->>PA: export, stop, finish, read back containers gone
  PA-->>VS: ExternalObservations + ExternalLead (proposed rule)
  VS->>TS: reset(target)
  VS->>AR: bob DELETE /notes/n-alice-1 expect 403 + control alice expect 204
  AR-->>VS: bob got 204, control OK -> CheckObservation
  VS->>TS: start(base snapshot) and run same rule
  AR-->>VS: base: bob got 403
  VS-->>Dev: Finding -> Reproduced regression<br/>evidence: two managed observations; PentAGI trace linked as lead
```

1. **Click 1:** the developer selects the change in T3 and starts a detailed review. Source review finds the missing `requireOwner` and notices the test switched to the owner. State: *Supported by source evidence*.
2. **Click 2:** the developer opts in to a deep security check. The panel shows the target profile, both execution slots, the remaining time, the PentAGI model route, and "internal model requests and cost: unknown".
3. **PentAGI explores.** Its pentester enumerates routes and tries `bob` and `anon` against `alice`'s note. It is confined to the job network, and the gateway records each exchange. Its reporter claims an IDOR on `DELETE`, and possibly on other routes.
4. **Vibe-sec ingests and closes.** Traces are exported, masked and digested. The flow is stopped and finished, and the containers are confirmed gone before slot 2 is released.
5. **Vibe-sec replays.** It resets the target, then runs the managed rule `bob DELETE /notes/n-alice-1 → expect 403`, with the control `alice → 204`. Head returns 204 for bob. It repeats the rule on a base-snapshot target, which returns 403. Challenge argues against the finding using these observations. Final state: **Reproduced regression**. The PentAGI trace is attached as supporting context, not as proof.
6. **Any extra PentAGI claim** (for example "also GET is vulnerable") that does not reproduce is shown as *Not reproduced*, with the lead kept visible. It is not hidden and not counted as a finding.
7. **Fix and recheck (P8):** the developer restores `requireOwner` and asks to recheck. A **new** snapshot and target run the same rule. Bob gets 403 and the control passes. The report links the original finding to the recheck and states exactly what this proves: the rule holds on the new build. It does not claim the app is secure. The original evidence is not rewritten. Rerunning PentAGI is optional; a quiet PentAGI run on the fix is not proof of the fix.

## 6. Phased delivery

**Prerequisites (unchanged from the plan):** finish the shared T3 bridge (Task 2 extraction plus two failing retained checks, then Tasks 3–6). Pass the real M1 gate with live provider checks. Then deliver M4.1 (security context, authorization coverage units) and **M4.2** (TargetService, AccessRuleCheck, `http-access` observations). PentAGI work starts only after those.

Estimates are judgment for one experienced engineer and are not measured. They are consistent with the 23 October assessment's package ranges. Unresolved upstream gaps can invalidate them.

| Task | Content (this design) | Acceptance checks advanced | Rough effort |
| --- | --- | --- | --- |
| **PG0** Compatibility | Confirm against the pinned v2.2.x source: flow list/marker reconciliation, network attachment of sandboxes to a custom internal network, `TENANT_ID` memory isolation, `web_search` failing closed, `functions` still inert, restart resume settings, request-accounting options. Produce the decision record and synthetic API fixtures. One smallest runtime probe, **only if authorised** | Inputs for all P-checks | 3–5 days |
| **PG1** Contracts + ownership | §4 schemas, persistence of intent and handle, history and malformed-input tests | P2 (identity), groundwork for P6 | 3–5 days |
| **PG2** Lifecycle | Adapter create, reconcile, stream plus readback, stop/finish/closure state machine, capacity integration (phase A/B slots), deadline | P2, P3 (time/slots), P7 | 5–8 days |
| **PG3** Evidence | Ingest, masking, bounds, gateway recordings, lead → proposed rule → managed replay, canaries, fabricated-evidence tests | P5, P6 | 5–8 days |
| **PG4** GUI/API | Opt-in panel, separate stage status, unknown-usage display, linked recheck, same service for GUI and API | P1, P8 (workflow) | 4–7 days |
| **PG5** Qualification | Owned deployment (separate daemon, gateway, firewall), fixed fixture set (§5 plus negative control, cancel with live sibling, restart), P1–P8 records, separate measurement from the 24-case experiment | P1–P8 recorded | 4–8 days plus authorisation waits |
| **Total** | | | **~24–41 engineer-days (about 5–8 weeks)** after prerequisites |

Deployment and egress-gateway hardening is spread across PG0, PG3 and PG5. It is the item most likely to exceed its estimate.

**P1–P8 recap**, mapped to this design: P1 opt-in and absence-safe (§1, §5 click 2). P2 identities and no duplicate flow (§3.6 marker). P3 resources, time and route, with honest unknown usage (§3.4). P4 network confinement and no credentials in the sandbox (§3.5 gateway and separate daemon). P5 secret and memory policy with canaries (§3.5). P6 no fabricated evidence; replay-before-reproduce (§3.3). P7 cancel, restart and closure (§3.6). P8 fixed-revision recheck (§5 step 7).

## 7. Risks, open questions, and what is NOT claimed

### Risks

| Risk | Why it matters | Mitigation in this design |
| --- | --- | --- |
| Unbounded internal model usage | Retries, nested agents and reporter calls are invisible to our 24-request counter | Show "unknown"; lower PentAGI knobs; disable fallback. **Open decision** below |
| Escape or egress from the sandbox | Arbitrary terminal commands; a recent host-takeover CVE (CVE-2026-14784) | Pin ≥ v2.2.0; separate daemon; internal network plus gateway; capabilities allow-list; P4 tests |
| Automatic resume after restart | Conflicts with "no automatic retry after uncertain work" | Drive to stop/finish on detection; P3/P7 block enablement if the window cannot be bounded |
| Memory and trace retention | pgvector stores every command and output | Per-project deployment or tenant, observability off, canaries, delete after export |
| Heavy stack on a laptop | Control plane plus target plus sandbox on macOS Docker | Separate resource plan; optional feature only |
| Nondeterminism | Agent runs vary between executions | Only managed replay counts; findings are reproducible by our own check |
| Upstream churn | Fast release cadence with breaking changes (e.g. v2.2.0 re-login, logout API) | Pin by digest; an upgrade is a re-qualification candidate |
| License and EULA | NOTICE describes an AGPL Cloud SDK with an exception; EULA is revocable | Run the official image as a service; no source copy; legal read before advertising |

### Open questions (for the owner / PG0)

1. **Model accounting.** Options include (a) accept a documented "unknown internal usage" policy for this optional profile, (b) use a provider-side spending limit on a dedicated key (e.g. OpenRouter key limits; not verified for this purpose), or (c) a narrow metering relay. Option (c) risks becoming the "general provider gateway" the plan forbids. The plan approves none of these yet.
2. Can sandboxes be attached to a custom internal network through PentAGI configuration alone, or does that need an upstream patch?
3. Does `TENANT_ID` give real memory isolation per project, or is one deployment per project needed?
4. Can the flow list be queried by input or title for marker-based reconciliation?
5. Should gateway-recorded exchanges ever count as a qualified capture path (skipping replay), and what P6 evidence would justify that?
6. Should we keep PentAGI, given that Strix (Apache-2.0, HTTP-proxy-centred evidence) may fit our evidence model at least as well? PG0 could compare the two on the §5 fixture before committing.

### Explicitly NOT claimed

- Nothing is built, installed, run, measured or validated. No P-check has passed.
- No claim that PentAGI finds real vulnerabilities in our cases, finds them faster, or saves time overall.
- No claim that the sandbox or network isolation is perfect. These are designed boundaries to be tested.
- No claim that Vibe-sec or this combination is unique.
- No exact model-request or cost cap for PentAGI's internal work.
- A quiet PentAGI run does not mean an app is secure.
- Facts about PentAGI come from its docs and a source read at a pinned revision, not from a running instance.

## 8. Why PentAGI rather than an alternative (brief)

| Option | License | Fit for "optional external worker against a prepared target" | Why not first choice now |
| --- | --- | --- | --- |
| **PentAGI** | MIT (+ AGPL-with-exception Cloud SDK, EULA) | Self-hosted service with REST/GraphQL, per-flow sandbox, stop/finish lifecycle, trace records with IDs, wide model support | Chosen by the owner on 23 Oct. Heavy stack; accounting and restart gaps |
| [Strix](https://github.com/usestrix/strix) | Apache-2.0 ([licensing pass](2026-10-10-quick-licensing-pass.md)) | CLI agents with browser, HTTP proxy, terminal and Python in Docker; validates HTTP exchange references ([tool assessment](2026-10-09-additional-tool-integration-assessment.md), [AppSecSanta profile](https://appsecsanta.com/strix)) | A CLI rather than a long-running API service, so it would need its own lifecycle wrapper. A credible PG0 comparison candidate |
| [Shannon](https://github.com/KeygraphHQ/shannon) | AGPL-3.0 (commercial terms offered) | White-box web app testing that uses source | 10 Oct decision: research reference only, no code or prompt import ([licensing pass](2026-10-10-quick-licensing-pass.md)) |
| [PentestGPT](https://github.com/GreyDGL/PentestGPT) | MIT (README badge) | Agentic pentest assistant | Current architecture and API not assessed for this design. Less evidence of a service API |
| [CAI](https://github.com/aliasrobotics/cai) | Mixed: MIT parts plus proprietary research-only additions (per its README) | Agent framework for security | Research-only parts are unsuitable for a product feature without separate terms |
| XBOW-style hosted services | Commercial, hosted | Autonomous offensive testing as a service | Not self-hostable as far as we know (unverified). It would send our snapshot off the machine, which conflicts with the local-first design |

## 9. Talking points

- "Vibe-sec reviews the code. PentAGI optionally attacks a throwaway copy of the app built from that exact code, inside a closed network."
- "PentAGI only gives us leads. Before anything is labelled reproduced, our own check replays it with a control on the same build."
- "If PentAGI is off, broken or cancelled, the normal review is unchanged. It is opt-in and separate."
- "It shares our existing limits: the 15-minute review, two containers, and no fresh budget. Its internal model usage is shown honestly as unknown until we can enforce it."
- "Secrets and the real checkout never go to PentAGI. It gets synthetic test users, and we check for leaks with canary tokens."
- "After a fix we recheck the same rule on a new build and link the two results. We do not say 'secure'; we say exactly which rule now holds."
- "This is a design. Nothing has been run yet. Prerequisites are the T3 bridge, the M1 gate and M4.2 targets, and the plan is about five to eight engineer-weeks after that."
- "We picked PentAGI for its self-hosted API and lifecycle. We will still compare it against Strix before committing."

## 10. Sources

PentAGI:
- Repository and README: https://github.com/vxcontrol/pentagi
- Releases, v2.2.0 notes (CVE-2026-14784, sandbox changes): https://github.com/vxcontrol/pentagi/releases , https://github.com/vxcontrol/pentagi/releases/tag/v2.2.0
- LICENSE / NOTICE / EULA: https://raw.githubusercontent.com/vxcontrol/pentagi/master/LICENSE , https://raw.githubusercontent.com/vxcontrol/pentagi/master/NOTICE , https://raw.githubusercontent.com/vxcontrol/pentagi/master/EULA.md
- Docs, architecture / agents / security: https://pentagi.com/docs/concepts/architecture/ , https://pentagi.com/docs/concepts/agents/ , https://pentagi.com/docs/configuration/security/
- Pinned source analysis (API, retries, stop/finish, subscriptions, `functions`): local `.worktrees/vibe-sec-diagnostics/product/.logs/pentagi-fit-research-20261023/upstream-source-analysis.md`, with line-level links to https://github.com/vxcontrol/pentagi/tree/cffed9485aa1cca70762cd08a57ac62a80406258

Alternatives:
- Strix: https://github.com/usestrix/strix , https://appsecsanta.com/strix
- Shannon: https://github.com/KeygraphHQ/shannon
- PentestGPT: https://github.com/GreyDGL/PentestGPT
- CAI: https://github.com/aliasrobotics/cai

### What could not be verified

- The year on the v2.2.0 release (inferred as 2026 from context), and whether pinned `cffed94` includes all v2.2.0 changes (likely, since it is dated later, but not checked).
- Changes to PentAGI main after 22 October 2026.
- Sandbox attachment to a custom internal network, `TENANT_ID` isolation, flow-list reconciliation by marker, and `web_search` behaviour with no keys configured. All are PG0 items.
- Strix, PentestGPT and CAI details beyond their license statements and third-party summaries. XBOW's deployment model.
- Any runtime behaviour at all. Nothing was run.
