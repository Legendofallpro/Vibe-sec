# Vibe-sec — project plan at a glance

Last updated: 7 November 2026. Audience: collaborators who are new to the project.

This is a short overview. It explains what we are building, how it works, where things stand, and how to help. The detailed specification and task plans stay with the owner; ask when you need more depth.

## 1. What we are building

Vibe-sec is a **T3 Code fork with a built-in automated AI code reviewer**. Developers write code with their usual coding agents in T3 Code, then run a review in the same app.

The reviewer:

- **finds defects on its own** in a selected change, without being handed a list of suspected bugs;
- **checks its own claims** by running tests in disposable containers where it can;
- **keeps evidence** for every finding (source references, test runs, tool output);
- **states its limits** honestly: what it did not check, what failed, what is uncertain.

It covers **TypeScript and JavaScript Node.js projects**, runs locally (browser GUI + local server, validated on macOS), and offers the same features through an **application API**.

**Who it is for:** small teams, individual developers and open-source maintainers.

**What success looks like:** developers get useful, trustworthy findings with fewer false alarms and less time spent checking them, compared with plain T3 Code plus separate review tools. Overlap with existing tools is fine; a useful combined workflow is the goal. We never claim the product is unique.

## 2. The rules everything follows

1. **Model agreement is not proof.** Two models agreeing is not evidence.
2. **A passing test does not disprove a defect.** The test may not cover the scenario.
3. **A failed setup is not a completed check.** A tool that did not run is never a clean result.
4. **Only real executed checks support "reproduced" labels.** A model cannot claim it ran something.
5. **Secrets never reach models, logs or reports.** Inputs are scanned and masked first.
6. **Reviewed code never runs on the user's machine directly.** It runs only in sealed containers with no credentials.

## 3. How a review works

```
 Select a change        Capture          Discover         Investigate        Challenge         Report
 (base -> head)   -->   snapshot   -->   candidates  -->  with evidence -->  try to refute -->  findings + limits
                        (immutable)      (model)          (model + tests     (model)           (GUI / API /
                                                           in containers)                       JSON / Markdown)
```

1. **Capture.** The user picks a change (two commits, or saved working files). The app takes an immutable snapshot and strips or masks secrets.
2. **Discover.** A model reads the change and the requirements and proposes *candidates*: suspected problems.
3. **Investigate.** A model gathers evidence for each candidate and may request checks (for example, a Vitest test). The managed worker runs those checks in a disposable Linux container.
4. **Challenge.** A model tries to argue against each finding using the recorded evidence.
5. **Report.** The app shows findings with their evidence, what was reviewed and skipped, what failed, and which models actually ran.

Each of the four roles (**discovery, investigation, challenge, reporting**) can use a different model or provider. For example, Claude Code could handle discovery while a direct OpenAI or DeepSeek API call handles challenge.

### Two modes

- **Detailed review:** user-started, thorough. Up to 20 minutes and 24 model requests.
- **Automatic feedback:** optional per repository. Short focused checks after saves. Up to 90 seconds and 6 model requests.

### How findings are labelled

| Finding type | Meaning |
| --- | --- |
| Production defect | The submitted code is wrong |
| Loss of test protection | The changed tests no longer catch a problem the old tests caught |
| Requirement conflict | The requirements disagree or are unclear |

| Evidence state | Meaning |
| --- | --- |
| Supported by source evidence | The code supports the claim; no test reproduced it yet |
| Reproduced regression | A test shows it worked before the change and fails after it |
| Reproduced requirement violation | A test shows the new code breaks a requirement |
| Observed loss of test protection | A real violation passes the new tests but fails the old ones |
| Contradicted | Evidence disproves the claim |
| Not reproduced | A check did not reproduce it (not the same as disproved) |
| Inconclusive | Not enough to decide |

## 4. Main parts of the system

| Part | Job |
| --- | --- |
| **T3 Code (base)** | Editor GUI, provider sessions (Claude Code, Codex, OpenCode), repository services. We keep its normal features intact. |
| **Review engine** | Runs the workflow, enforces limits, decides evidence states, builds reports. One engine serves GUI and API. |
| **Runner adapters** | Connect a review role to a T3 harness (Claude Code, Codex, OpenCode) or a direct model API (OpenAI, Anthropic, DeepSeek, OpenRouter, compatible endpoints). |
| **Managed worker** | Runs tests and tools in disposable containers with CPU, memory, time and output limits. |
| **Diagnostics** | Semgrep CE (our own rules), OSV-Scanner (vulnerable dependencies) and Gitleaks (secrets). Their alerts are *leads*, not findings. |
| **Evidence store** | Keeps observations, artifacts and history so every finding can be traced and replayed. |
| **GUI and API** | Connection setup, role assignments, start/cancel reviews, findings and evidence views, exports. |

Code layout in the Vibe-sec repository: the whole app is under `product/`. Review code lives in `product/apps/server/src/review/`, shared types in `product/packages/contracts/src/review/`, and review screens in `product/apps/web/src/review/`.

## 5. Research idea we are testing

**Lost test protection.** Sometimes one change both breaks the code *and* edits the tests so they still pass. For example, an access check is removed and the test is switched to use an admin user. We want the reviewer to explain exactly which scenario the tests stopped checking, and prove it with a small test-only change that brings the failure back.

This is a **hypothesis**. Close prior work exists (mutation-testing approaches, StrykerJS, ClaimCheck, Swarm Verify). We will measure whether it helps; the rest of the product does not depend on it.

## 6. Milestones and status

| Milestone | Delivers | Status |
| --- | --- | --- |
| **M1 — Core review** | Full GUI/API review path, one harness runner, one direct API runner, container checks, evidence, reports | Built and merged (PRs #1–#16, #24, #27). **Final gate open:** needs recorded live provider checks. This is the next main step. |
| **Shared T3 bridge** | Use Codex and OpenCode through existing T3 sessions, reuse T3's model picker | Merged in #27 (30 October), with the OpenCode tool-registration fix. Not yet live-qualified. |
| **M2 — Connections** | All provider types, credentials in the macOS keychain, capability records | Direct routes for OpenAI, Anthropic, DeepSeek, OpenRouter done. Live qualification pending. |
| **M3 — Automatic feedback** | Diagnostics, saved-file feedback, freshness tracking, lost-protection investigation | Diagnostics (#17) and input preparation (#18) merged through #27. Saved-file feedback, freshness and lost-protection not started. |
| **M4 — Security and evaluation** | Detailed security review with a security context and coverage record (methods adapted from Cloudflare's MIT-licensed security-audit-skill, starting with authorization), access-rule tests on a disposable HTTP app, evaluation cases and comparisons | Security engine work not started. Evaluation: 12 development cases and the security-method suite SM01–SM08 merged (#20, #22), 19 of 20 ready (SM05 waits for M4.1b); baselines in open PR #23. The adapted method is unproven until compared. |
| **M4 extension — PentAGI** | Optional deep security testing worker against a prepared target | Adapter, durable attempts, shared capacity, evidence hand-off, read API, a stage runner (`DeepSecurityStage`) and an owner settings form are merged and tested against an in-process service double, **off by default**. Not yet done: compatibility check against the real service (PG0), live target replay (M4.2) and live qualification (PG5), which needs the owner's API key. |

Nothing has been validated against real provider accounts yet. Synthetic tests pass (the 30 October integration ran 1,867 focused review tests); "supported" claims wait for live checks.

**Next steps:** owner review of #23; record the M1 live gate; then a bounded, off-by-default M4.1 security experiment, compared on SM01–SM08.

## 7. How we measure usefulness

We plan 24 small evaluation cases:

- **8 ordinary defects** (for example, removed access guard, broken boundary value);
- **8 lost-protection cases** (4 hidden defects, 4 where code is fine but tests got weaker);
- **8 controls and evidence limits** (intended requirement changes, equivalent test rewrites, missing dependencies, flaky results).

Half are for development and half are held out, so whoever tunes the reviewer never sees the held-out cases. Humans set the expected answers. We compare the reviewer against a capable coding agent with the same budget, and against itself with the lost-protection feature turned off. We count precision, recall, false alarms, setup failures, time, and cost when known. Failed setups always stay in the totals.

A separate security-method suite (SM01–SM08) compares the current reviewer, the adapted security method and a capable agent on authorization cases. It includes vulnerable and fixed code, legitimate access, missed routes, stale evidence, fabricated claims, hostile notes and budget exhaustion. It is reported apart from the 24-case results.

## 8. What is out of scope for the first release

Hosted or team deployment, automatic fixes, automatic GitHub comments, languages other than JS/TS, mobile testing, scanning production systems, and publishing or outreach.

## 9. How to contribute

- **Work on your own branch** from `main` (for example `contrib/<topic>`). Push it to GitHub.
- **Stay in your assigned folder.** The owner is changing the core engine files; your brief lists what you own.
- **Open a draft pull request into `main`** when asked. The owner reviews and merges. Never push to `main` or `codex/*` branches, and never force-push.
- **Write tests first**, run focused tests, and report the exact commands and results, including failures and skipped checks.
- **Read `product/AGENTS.md`** before coding; it has the house rules.
- **Honesty over polish:** an "unavailable" or "inconclusive" result reported truthfully is better than a faked pass.

Requirements: Node.js `^24.13.1`, pnpm `11.10.0`, and Docker for container checks.

## 10. Glossary

| Term | Meaning |
| --- | --- |
| Base / Head | The commit before / after the change being reviewed |
| Snapshot | Frozen copy of the reviewed files and settings |
| Candidate | A suspected problem not yet investigated |
| Witness | A concrete test that shows the claimed failure |
| Harness | An agent runtime such as Claude Code, Codex or OpenCode |
| Provider | A service that supplies model responses |
| Diagnostic | A tool alert (Semgrep, OSV, Gitleaks) — a lead, not proof |
| Managed worker | The container runner for tests and tools |
