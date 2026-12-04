# Vibe-sec

**An AI code reviewer that proves its findings.** Plain AI review gives you opinions. Vibe-sec writes a test for a suspected bug, runs it in a sealed container on the code before and after the change, and hands you the test.

Vibe-sec is a fork of [T3 Code](https://github.com/pingdotgg/t3code) (MIT) with a review engine built into it. You write code with your usual coding agents, then run a review in the same app. It targets Node.js TypeScript/JavaScript projects and runs locally (browser GUI plus a local server, validated on macOS).

> **Status: research prototype.** Built and tested end to end over roughly two months. It is not a product release, a benchmark or a security certificate. See [Honest limits](#honest-limits).

## What it does

A detailed review takes a change (two commits, or saved working files) and runs:

```
Capture  ->  Discover  ->  Investigate  ->  Challenge  ->  Report
snapshot     candidates     tests run in      a second       findings, evidence,
(secrets     (model)        containers        agent argues   and what it could
 masked)                    (model + tests)   against each   not check
```

- **Evidence, not opinions.** A finding is labelled *Reproduced regression* only when a test the reviewer actually executed passes on the base and fails on the change. The review page and the JSON/Markdown exports carry that test, both outcomes, and a copy button.
- **Stated limits.** Every report lists what was reviewed, skipped, failed or uncertain. A tool that did not run is never reported as a clean result.
- **Sealed execution.** Reviewed code runs only in disposable containers with CPU, memory, time and output limits and no credentials. Inputs are scanned (Gitleaks) and secrets masked before any model sees them.
- **Bring your own models.** Discovery, investigation, challenge and reporting can each use a different harness (Claude Code, Codex, OpenCode) or direct API (OpenAI, Anthropic, DeepSeek, OpenRouter, compatible endpoints).
- **Side-by-side with a plain review.** One click runs an ordinary one-shot model review of the same change next to Vibe-sec's.
- **One engine, several surfaces.** GUI, application API, and JSON/Markdown exports.

### Deep Security (optional, experimental)

A second layer that attacks the *running* app instead of reading the diff. An autonomous penetration-testing agent explores a throwaway copy of the app on a private, internet-less Docker network. Its notes are collected as **unverified leads**; Vibe-sec then replays each lead on a fresh copy with an allowed user and a blocked user. Only a reproduced rule break is reported. The attacker's word is never the finding.

The attack agent is [PentAGI](https://github.com/vxcontrol/pentagi), a separate open-source project that you run yourself; it is not bundled here. See its repository for its license and setup. In a live run against a small notes app with two planted authorization bugs, the agent surfaced both and Vibe-sec reproduced 2 of 2. The write-up and replay table: [`demo/results/deep-security/run3/REPORT.md`](demo/results/deep-security/run3/REPORT.md).

## Measured results

Development measurements on small synthetic apps (a notes app with an access rule and four planted variants), run with DeepSeek V4.1 Flash. Counts with their denominators, not rates:

| | Plain model review | Vibe-sec |
| --- | --- | --- |
| Runs | 8 | 4 |
| Identified the planted bug | 8 of 8 | 4 of 4 |
| Proved by an executed test | 0 of 8 | **4 of 4** |
| Unverified extra claims | 6 | 0 |
| Typical time | ~23 s | ~10 min |

On this data the difference is **proof and less noise, not detection**: a plain review usually spots these bugs too. Details and scoring rules: [`demo/results/scorecards/`](demo/results/scorecards/). Other batches are there as well.

## Honest limits

- Small, planted-bug cases; development measurements, not a controlled benchmark.
- Vibe-sec is slower because it really runs tests, and some runs end Partial or Inconclusive (a provider stall, or the model writing different base and head tests). It reports that rather than faking a pass.
- Deep Security is experimental. Runs are slow (capped at 15 minutes), the agent does not reach every route, and lead pickup from the agent's terminal notes is noisy; the replay is what filters it.
- JavaScript/TypeScript on Node.js only. Out of scope: hosted or team deployment, automatic fixes, automatic GitHub comments, scanning production systems.

## Quick start

Requirements: Node.js `^24.13.1`, pnpm `11.10.0`, Docker (for container checks), and at least one model provider set up as in T3 Code.

```bash
cd product
vp i
vp run dev
```

Then open the printed URL, go to Settings and Review setup, connect a provider and a profile, and start a review from the Reviews page. The full guide is [`product/docs/user/reviews.md`](product/docs/user/reviews.md); the end-to-end demo path is [`product/docs/operations/demo-runbook.md`](product/docs/operations/demo-runbook.md).

## Repository layout

| Path | What is there |
| --- | --- |
| `product/` | The application monorepo (T3 Code base plus the review feature) |
| `product/apps/server/src/review/` | Review engine, managed worker, evidence, evaluation, deep security |
| `product/packages/contracts/src/review/` | Shared review types |
| `product/apps/web/src/review/` | Review screens, comparison view |
| `docs/` | [Project plan](docs/PROJECT_PLAN.md), [research notes](docs/research/), [implementation plans](docs/plans/), [collaborator briefs](docs/collaboration/) |
| `demo/` | The showcase: [explainer page](demo/explainer/index.html), demo control page and scripts, Deep Security live harness, scorecards. See [`demo/README.md`](demo/README.md) |

## Pending work

What is not done yet, roughly in priority order. Details live in [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md) and [`product/docs/operations/`](product/docs/operations/).

**1. Sync with upstream T3 Code.** The base is pinned to T3 Code commit `fed41fa8` ([`product/source-lock.json`](product/source-lock.json)). Upstream has released several versions since (v0.1.7 to v0.1.13 at last count), and the merge has not been done.
- A trial merge of v0.1.7 touched 28 files with 66 conflict blocks. Expect about 1 to 2 days of work per jump.
- Our review database migrations 057 to 067 collide with upstream's numbers (upstream now uses 057 to 078). Renumber ours, then re-check the "additive history" tests.
- The files we changed in upstream are listed in [`upstream-modifications.md`](product/docs/operations/upstream-modifications.md); start there.
- The [Upstream T3 Code sync](.github/workflows/upstream-sync.yml) workflow can propose a release as a draft PR. Its daily schedule is switched off; run it by hand, or restore the cron line.
- Tag a known-good baseline before merging.

**2. Deep Security.**
- Pick up leads from the agent's step reports. In the head-to-head run the agent found the bug, but Vibe-sec's collector read only terminal lines (which carry no HTTP method) and ignored the step report, so no usable lead came out.
- The agent's own final report was never written in any run (cut off at the deadline). Leads come from its notes.
- The design diagram shows a recording gateway; the live runs used an internal-only Docker network instead. Make the two match.
- Qualify it for activation (it is `protocol-unqualified` today), then widen beyond the small notes app to more apps and bug types.

**3. Live qualification.** Most tests use fakes. Record live checks per provider (Claude Code, Codex, OpenCode, and the direct OpenAI, Anthropic, DeepSeek and OpenRouter routes) and produce the production model-approval manifest the real app needs.

**4. Reliability.** In the final batches the adapted method proved the planted bug in about 20 of 25 runs. Failures were provider stalls at the challenge stage, different base and head tests written by the model (correctly reported as inconclusive), and network drops. Needed: smarter retries and more provider-failure handling.

**5. Speed.**
- Batch the Gitleaks scans (about 36 s of a review is spent on repeated scans).
- Parallel candidate chains are off: overlap caused a read-view race (fixed) and then a SQLite "database is locked" error.

**6. Product milestones not built.** Saved-file automatic feedback, freshness tracking, the lost-test-protection investigation, and the 24-case evaluation with held-out cases (see the plan, sections 6 and 7).

**7. Setup gotchas to remove.**
- Review access is granted per paired browser session (Settings, Review setup, Grant current review session).
- Opening Settings first can fail; navigate to it from inside the app.
- `node_modules` can vanish from worktrees; reinstall offline and start the app without `vp run dev`'s reinstall.
- Chrome needs an owner pairing link; command-line pairing links lack the needed scope.

**8. Other.** Linux and Windows are unvalidated, and the demo scripts in [`demo/`](demo/) contain machine-specific paths.

## Contributing

Issues and pull requests are welcome. Branch from `main` and open a pull request; read [`product/AGENTS.md`](product/AGENTS.md) and [`product/CONTRIBUTING.md`](product/CONTRIBUTING.md) first. Tests before code, and report results honestly, including failures and skipped checks.

## Credits and license

- Built on [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools Inc. (MIT). The base was imported at a pinned upstream version; changes to upstream files are listed in [`product/docs/operations/upstream-modifications.md`](product/docs/operations/upstream-modifications.md).
- Security-review methods adapted from Cloudflare's MIT-licensed security-audit skill. Deep Security uses [PentAGI](https://github.com/vxcontrol/pentagi) as an external agent. Third-party notices: [`product/docs/user/open-source-licenses.md`](product/docs/user/open-source-licenses.md).
- Vibe-sec contributors: Shripadh Harish ([@Legendofallpro](https://github.com/Legendofallpro)) and Muhammed Rahil ([@muhammedrahil416](https://github.com/muhammedrahil416)).

Released under the [MIT License](LICENSE).
