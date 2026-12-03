# Review Connections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users configure harness and API connections, assign models by task, and inspect their actual compatibility.

**Architecture:** Extend the M1 runner contract without moving evidence authority into adapters. Store credential references, versioned task profiles, and separate advertised and observed capabilities.

**Tech Stack:** Effect services, shared schemas, React settings, macOS keyring, native T3 adapters, Responses, Messages, and compatible Chat Completions.

**Spec:** [Revised specification](../specs/2026-10-03-automated-ai-code-reviewer-design.md).

## Global constraints

- Read the [coordinator](2026-10-09-reviewer-implementation-plan.md) and complete M1 before this milestone.
- Development uses Node.js `^24.13.1` and pnpm `11.10.0`.
- Detailed reviews have a 15-minute limit and 24 aggregate model requests; automatic jobs have 90 seconds and six requests.
- One format repair is permitted within those totals. Fallback is disabled by default.
- Provider secrets never enter task profiles, review artifacts, worker environments, or displayed settings.
- A connection that cannot enforce required review boundaries cannot serve that role.

## Review focus

- Complete JSON with an unknown evidence reference is rejected: M2.1.
- Endpoint routing loses required tools or schema support: M2.1.
- A native permission label leaves terminal tools available: M2.2.
- Custom options override engine-owned tools or limits: M2.3.
- Authentication succeeds while task capability remains unverified: M2.3.

### M2.1: Direct protocol adapters and recorded capability probes

**Files:** Create `product/apps/server/src/review/runners/AnthropicMessagesRunner.ts`, `product/apps/server/src/review/runners/ChatCompletionsRunner.ts`, `product/apps/server/src/review/runners/ProtocolTranslation.ts`, `product/apps/server/src/review/runners/ProtocolTranslation.test.ts`, `product/apps/server/src/review/runners/DirectRunners.test.ts`, `product/apps/server/src/review/runners/DirectRunners.live.test.ts`, and `product/packages/contracts/src/review/connections.ts`. Extend `product/apps/server/src/review/runners/OpenAIResponsesRunner.ts` and `product/apps/server/src/review/runners/ReviewRunner.ts`.

**Interfaces:** All adapters implement M1 `ReviewRunner.run`. Define `ConnectionDescriptor` with `{ id, kind: 'harness' | 'api', protocol, endpoint, credentialRef, adapterVersion, allowedOptionNames }`. Define `CapabilityRecord` with `{ connectionId, model, endpointDigest, adapterVersion, role, advertised: string[], observed: string[], checkedAt: string | null, status: 'unverified' | 'validated' | 'unsupported' | 'failed', limitations: string[] }`.

- [ ] Write `messages_and_responses_normalize_equivalent_tools`, `chat_schema_subset_preserves_engine_constraints`, `empty_and_refused_output_is_not_clean`, and `endpoint_fallback_without_required_tools_is_rejected`. Assert equivalent registered calls, complete engine validation, correct failed/partial outcomes, and actual route metadata.

```ts
const result = await rig.check('empty_and_refused_output_is_not_clean');
expect(result.emptyTaskState).toBe('failed');
expect(result.completedCleanReview).toBe(false);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/runners/ProtocolTranslation.test.ts apps/server/src/review/runners/DirectRunners.test.ts`. Verify intended failure.
- [ ] Implement protocol-specific request and stream decoding with no silent parameter loss. Apply DeepSeek schema translation and OpenRouter required-capability routing when supported. Preserve required constraints locally. Keep Responses-specific models on the required protocol.
- [ ] Run focused tests and changed-package type checks. Select `DirectRunners.live.test.ts` separately for configured OpenAI, Anthropic, DeepSeek, OpenRouter, and one declared compatible endpoint. Record unavailable prerequisites as unverified.
- [ ] Commit listed files with `feat(review): normalize direct model protocols and capability evidence`.

### M2.2: Additional native bridges with fail-closed review policy

**Files:** Create `product/apps/server/src/review/runners/CodexReviewRunner.ts`, `product/apps/server/src/review/runners/OpenCodeReviewRunner.ts`, `product/apps/server/src/review/runners/NativeCapabilityProbe.ts`, `product/apps/server/src/review/runners/ReviewRunnerRegistry.ts`, `product/apps/server/src/review/runners/NativeRunners.test.ts`, and `product/apps/server/src/review/runners/NativeRunners.live.test.ts`.

**Interfaces:** Implement M1 `ReviewRunner.run`. Produce `NativeCapabilityProbe.check(connectionId: ConnectionId, model: string, role: ReviewRole)` returning `CapabilityRecord`. Use scoped sessions tied to review tasks, not a user's ordinary coding conversation.

Consume native connection identity through the inspected T3 `ProviderAdapterRegistry.ts` and `ProviderAdapter.ts` interfaces. Produce `ReviewRunnerRegistry.resolve(connectionId: ConnectionId)` returning the configured `ReviewRunner` or an unsupported-capability error.

Keep review-specific policy in the new bridges. If the inspected native interface cannot express the required restriction, fail the capability gate and revise that integration before implementation expands.

- [ ] Write `native_review_cannot_spawn_unrestricted_terminal`, `other_mcp_tools_are_unavailable`, `termination_acknowledgment_is_separate_from_request`, `hidden_internal_calls_remain_unknown`, and `failed_boundary_disables_role`. Assert denied canary operations, no session reuse from ordinary threads, accurate stop state, disclosed unavailable request controls, and unsupported dispatch.

```ts
const result = await rig.check('failed_boundary_disables_role');
expect(result.capabilityStatus).toBe('unsupported');
expect(result.dispatchedTaskCount).toBe(0);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/runners/NativeRunners.test.ts`. Verify intended failure.
- [ ] Translate each native adapter's actual tools, permissions, sandbox, events, and cancellation controls. Normalize final results without accepting fabricated worker observations.
- [ ] Run focused tests and server type check. Run recorded harmless live probes for Claude Code, Codex, and OpenCode separately. Do not replace a failed boundary with source text asserting safety.
- [ ] Commit listed files with `feat(review): add validated Codex and OpenCode review bridges`.

### M2.3: Connection administration and role profiles

**Files:** Create `product/apps/server/src/review/ConnectionService.ts`, `product/apps/server/src/review/ConnectionService.test.ts`, `product/apps/web/src/review/ConnectionSettings.tsx`, `product/apps/web/src/review/ConnectionSettings.test.tsx`, `product/apps/web/src/review/TaskProfileSettings.tsx`, `product/apps/web/src/routes/settings.review-connections.tsx`, and `product/apps/web/src/routes/settings.review-profiles.tsx`. Extend `product/apps/server/src/review/CredentialStore.ts`, shared connection schemas, and user guidance.

Use an additive migration `product/apps/server/src/persistence/Migrations/058_ReviewConnections.ts`; do not rewrite an already applied M1 migration.

**Interfaces:** Produce `ConnectionService.save(descriptor: ConnectionDescriptor, secret: string | null)`, `remove(connectionId: ConnectionId)`, `capabilities(connectionId: ConnectionId, model: string)`, and `saveProfile(profile: ReviewProfile)`. Save a new profile version; running jobs retain their original configuration.

- [ ] Write `one_connection_serves_all_compatible_roles`, `mixed_profile_preserves_actual_routes`, `unknown_options_cannot_override_tools`, `saved_settings_omit_secrets`, and `changed_endpoint_invalidates_observed_capability`. Assert correct routing, immutable profile versions, rejected reserved options, masked responses, and unverified affected roles.

```ts
const result = await rig.check('changed_endpoint_invalidates_observed_capability');
expect(result.capabilityStatus).toBe('unverified');
expect(result.runningProfileVersion).toBe(result.originalProfileVersion);
```
- [ ] Run `pnpm exec vp test run apps/server/src/review/ConnectionService.test.ts apps/web/src/review/ConnectionSettings.test.tsx`. Verify intended failure.
- [ ] Implement owner-authenticated connection settings and profile forms. Keep native authentication with T3. Custom endpoints declare their protocol and support; a URL is not a protocol adapter. Display task compatibility and remaining validation limits.
- [ ] Run focused tests, migration checks, and changed-package type checks. Demonstrate a mixed profile and a single-connection profile through the same M1 service.
- [ ] Commit listed files with `feat(review): configure connection capabilities and task profiles`.

## Milestone gate

All required connection families have implemented adapters and honest capability records. Only passing live configurations are labeled validated.

Preserve native T3 functionality outside review sessions. Do not force ordinary coding sessions into review tool restrictions.

The first-release validated-support claim requires the declared primary connections to pass their applicable live matrix. Missing evidence remains visible.
