# Useful review features without a strong novelty requirement

Research date: 17 October 2026, Asia/Kolkata.

Status: product research and recommendations. No change to active implementation ownership, approved milestones, or live-test authorization.

## Decision frame

The owner clarified that an established but useful feature is worth implementing even if it is not highly novel. Evaluate features by the developer decision they improve, setup burden, false alarms, repeatability and incremental implementation cost.

Do not equate a small project, low search visibility, or missing product documentation with low adoption. This pass found specialist tooling and industrial evidence, but no representative current adoption survey. Descriptions such as "less commonly packaged in a general review workflow" are a product hypothesis, not a measured market fact.

Research relied on official documentation, author-maintained repositories and primary research. No competitor was installed or benchmarked, no public defect was independently reproduced, no paid provider or active target was used, and no user outreach occurred.

## Recommendation

Keep the broader reviewer. Add a focused test-effectiveness check first, then grow the planned lost-protection investigator from real outcomes. For the cybersecurity direction, make repeatable access-control checks the next substantial user capability once prepared-target support exists. Assess bounded asynchronous replay as an additional Node.js specialist. Defer broad deployment-transition execution.

This is a research priority recommendation, not approval to interrupt the current native integration or expand worker scope.

| Candidate | User question | Initial scope | Relative incremental effort judgment |
| --- | --- | --- | --- |
| Focused test-effectiveness check | Would these passing tests catch a meaningful mistake? | Few recorded variants in an isolated Node/Vitest check | Moderate; strongest fit with current check/evidence foundation |
| Access-control regression matrix | Can the wrong user perform this action after the change? | Registered users, resources and routes in a disposable app | Higher; needs target lifecycle, test identities and state reset |
| Async/retry scenario replay | Does this code still work when completion order or delivery changes? | One controllable handler/module and an explicit invariant | Moderate to higher; feasibility depends on controllable boundaries |
| Compatibility witness | Will a supported existing consumer still work? | Schema diff or one registered old payload/current decoder comparison | Moderate for pure contracts; high for live multi-version services |

Effort labels are comparative engineering judgments, not schedules or measurements. Reuse existing modules rather than build a separate reviewer for each feature.

## 1. Focused test-effectiveness check: best first addition

User-facing example: "Your tests pass, but replacing the access decision with an always-allow result also passes. These tests did not detect that specific change."

The check applies a small, bounded set of meaningful fault variants in disposable storage and reruns relevant tests. Useful initial targets include a removed validation branch, changed boundary comparison, permissive authorization decision or swallowed error. Preserve the original code, exact variant, test selection, environment and observed outcome.

A proposed first limit is a few variants for one finding, rather than a whole-project mutation-score target. This limit is a design suggestion, not a change to current configured budgets. Use Stryker where compatible; existing managed variants can support narrowly scoped checks, but they are not already a complete mutation engine integration.

Google's industrial research evaluates mutation testing within code review and emphasizes reducing and filtering the variants shown to developers. Its long-term study associates mutation use with test improvements and connects mutants with historical faults. These findings support practical investigation; they do not prove benefit for Vibe-sec or current industry adoption.

Sources: [Practical Mutation Testing at Scale](https://research.google/pubs/practical-mutation-testing-at-scale-a-view-from-google/), [Long Term Effects of Mutation Testing](https://research.google/pubs/long-term-effects-of-mutation-testing/), [StrykerJS incremental support](https://stryker-mutator.io/docs/stryker-js/incremental/).

Important distinctions:

- A surviving variant is a missed change under selected tests, not automatically a present production bug.
- Establish that the variant changes a still-required behavior before claiming a meaningful protection gap.
- Setup failure, timeouts and unstable baseline tests require a visible limited outcome.
- Inspect whether another test already protects the scenario before recommending redundant tests.
- Offer an exportable regression check once validated; generic test generation is already widely advertised and should not be the positioning.

Existing M3.4 already plans a deeper investigator. A smaller usefulness-first slice can demonstrate value without first solving full test-edit attribution. It still needs a scoped plan and evaluation; this note does not mark it implemented.

## 2. Access-control regression matrix: strongest direct security fit

User-facing example: "Alice can read her own document, but she can also read Bob's private document. The declared rule allows the first operation and denies the second."

For a prepared test application, run selected requests as anonymous, owner, non-owner, administrator and cross-tenant actors where applicable. Show expected versus observed effects and retain sanitized evidence. Include legitimate permitted access as a control so a broken application or expired session cannot masquerade as correct denial.

AuthMatrix already provides role/request matrices, saved configurations and cross-user testing. ZAP also supports explicit allowed, denied and unknown access rules. The technique should be reused or integrated where appropriate, not described as an invention.

Sources: [AuthMatrix](https://github.com/SecurityInnovation/AuthMatrix), [ZAP access-control testing](https://www.zaproxy.org/docs/desktop/addons/access-control-testing/).

The potential product value is reducing setup and connecting a changed code path to an existing access-rule check, then preserving the result as a regression artifact. Actual demand and setup-time reduction remain unmeasured. A 200 response alone does not establish unauthorized data access; inspect the protected content/effect. A 403 alone does not establish healthy authorized behavior.

This aligns with planned M4.2. It requires registered targets, users, expectations and clean state. Do not infer the business authorization policy solely from the code being reviewed. Begin with supplied rules and a small route set, not automatic testing of an entire production service.

## 3. Async/retry scenario replay: useful Node.js specialization

User-facing examples:

- An older response arrives after a newer one and overwrites the current selection.
- The same event arrives twice and creates two records instead of one.
- Cancellation occurs before a pending write completes and the write still changes state.

These scenarios require an explicit rule. For example, two deliveries of an event must cause one application effect only if the integration promises idempotent processing.

Stripe explicitly documents duplicate webhook delivery and non-guaranteed event order. fast-check provides scheduling and replay tools for controlled asynchronous operations. That supplies established machinery and concrete expected delivery conditions.

Sources: [Stripe delivery behavior](https://docs.stripe.com/webhooks), [fast-check race-condition testing](https://fast-check.dev/docs/advanced/race-conditions/).

An initial implementation should wrap one known asynchronous boundary, record an event/completion sequence and emit a replayable failing check. Reuse fast-check rather than write a general scheduler. Wrapping a Promise controls its observed resolution, not every external effect; do not claim it models database isolation or arbitrary subprocess scheduling. Confirm that the scenario can occur in the real application's supported behavior.

Existing project tests already investigate cancellation, delayed results and resource settlement. Those validate the reviewer itself; they are not an implemented generic feature for reviewed repositories. The existing async-specialist research can guide a bounded extension.

## 4. Compatibility witness: later, or narrow adapter first

User-facing example: "A payload emitted by the supported previous version is rejected by the new decoder."

Reuse oasdiff for OpenAPI breaking-change analysis. Where runtime verification is useful, replay a registered old payload against the submitted parser with a declared compatibility expectation. Separate intentional version breaks from regressions.

Pact already records consumer/provider compatibility, and GitLab documents deployment periods in which components use different versions. These establish relevant workflows, not a novel method.

Sources: [oasdiff](https://github.com/oasdiff/oasdiff), [Pact can-i-deploy](https://docs.pact.io/pact_broker/can_i_deploy), [GitLab multi-version compatibility](https://docs.gitlab.com/development/multi_version_compatibility/).

Schema comparison is a useful integration; it does not establish runtime compatibility. Full old-client/new-server/database transition testing adds substantial setup and should remain deferred until users need it. Narrow pure-data compatibility checks are a cheaper initial option.

## Existing competitors: avoid a false gap

Greptile's TREX advertises execution during reviews with logs, traces and other artifacts. CodeRabbit advertises unit-test generation and architecture-level security assessments. Schemathesis already generates API checks and chains operations into workflows. A feature called "AI generates and runs tests" would overlap substantially.

Sources: [Greptile TREX](https://www.greptile.com/blog/trex), [CodeRabbit unit tests](https://docs.coderabbit.ai/finishing-touches/unit-test-generation), [CodeRabbit architecture review](https://docs.coderabbit.ai/security/architecture-review), [Schemathesis](https://schemathesis.readthedocs.io/en/stable/).

Specialist checks can still be worthwhile: predictable setup, useful defaults, low noise and readable outcomes may justify a product even when techniques overlap. Absence of a named feature in the inspected documentation does not prove that a competitor cannot perform it.

## Validation based on usefulness

Start with the test-effectiveness slice. Use a passing test suite with a known meaningful blind spot, an adequately protected counterpart, and a legitimate refactor. Record whether the check finds the blind spot, avoids a misleading warning, and completes within a stated resource budget.

Then ask a small number of target developers to assess their own difficult reviews with and without the explanation. Outreach is a future proposal, not authorized here. Measure assessment time, actionable findings, false alarms, setup effort and whether a supplied regression check is retained.

Proceed if the feature saves useful work even when a knowledgeable developer could reproduce the same result manually. Do not require global uniqueness. Do not treat benchmark accuracy, tool stars or enthusiastic reactions as proof of commercial demand.

Maintain evidence freshness, deduplication and clear unsupported outcomes as shared foundations. They are already part of the project direction and should not become separate speculative frameworks.

## Suggested positioning

"Vibe-sec helps developers check whether their tests and security controls still protect the behavior they depend on, using bounded checks and inspectable results."

Deliver the small working capability before expanding that claim. Novel attribution methods can remain an optional later research layer.
