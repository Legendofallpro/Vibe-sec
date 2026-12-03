# Quick licensing pass before implementation

Date: 10 October 2026, Asia/Calcutta.

Scope: proposed source reuse, diagnostic tools, and native model connections. This is an engineering license screen, not a legal opinion or a complete dependency audit. No software was imported, installed, or run.

## Result

No root-license barrier was found for the planned T3 fork. Preserve its MIT notice and inspect the actual dependency artifacts before packaging.

The user selected independent implementation on 10 October for material whose license terms do not fit. Shannon is a functional research reference; no Shannon implementation or prompt import is planned. Semgrep requires separate checks for its engine and its rules. CodeQL execution requires separate rights. Claude Code and the Claude Agent SDK require compliance with Anthropic's service terms.

These findings qualify the previous technical plan. They do not select our product license or approve every upstream file and dependency.

## Source and tool register

T3 and Shannon were checked at the assessment revisions below. Other links use upstream branches inspected on this date; they are screening evidence, not immutable build pins.

| Component | Inspected license or terms | Effect on the plan | Primary source |
| --- | --- | --- | --- |
| T3 Code, `fed41fa88bb27cb4325cb208d571393850bc63c2` | MIT | Fork and modify; retain copyright and license text. | [Pinned license](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/LICENSE) |
| Shannon, `f6a770d1199934e1e0b8af25e47f4faed96f3723` | AGPL version 3 | Use functional ideas as research; implement our own code and prompts without importing its material. | [Pinned license](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/LICENSE) |
| Strix | Apache-2.0 | Selected source adaptation is feasible subject to notices and file checks. | [License](https://raw.githubusercontent.com/usestrix/strix/main/LICENSE) |
| PentAGI | MIT | Selected source adaptation is feasible subject to notice and file checks. | [License](https://raw.githubusercontent.com/vxcontrol/pentagi/master/LICENSE) |
| Semgrep CE | LGPL-2.1 | Prefer a separate, unmodified CLI; fulfill distribution duties if bundled. | [Copyright](https://github.com/semgrep/semgrep/blob/develop/COPYRIGHT), [licensing](https://docs.semgrep.dev/licensing) |
| Semgrep-maintained rules | Semgrep Rules License 1.0 | Do not bundle them or offer their use as a service under this license. | [Rule license](https://semgrep.dev/legal/rules-license/) |
| OSV-Scanner | Apache-2.0 | CLI adapter remains feasible; assess advisory-data terms separately. | [License](https://raw.githubusercontent.com/google/osv-scanner/main/LICENSE) |
| Gitleaks | MIT | CLI adapter remains feasible subject to artifact notices. | [License](https://raw.githubusercontent.com/gitleaks/gitleaks/master/LICENSE) |
| Nuclei and nuclei-templates | MIT at both roots | Later adapter remains feasible; check selected templates and bundled dependencies. | [Engine](https://raw.githubusercontent.com/projectdiscovery/nuclei/main/LICENSE.md), [templates](https://raw.githubusercontent.com/projectdiscovery/nuclei-templates/main/LICENSE.md) |
| CodeQL queries and libraries | MIT | This does not license the separate CLI engine. | [Query repository license](https://raw.githubusercontent.com/github/codeql/main/LICENSE) |
| CodeQL CLI | GitHub CodeQL Terms and Conditions | Keep execution outside the default bundle; require suitable usage and redistribution rights. | [CLI terms](https://raw.githubusercontent.com/github/codeql-cli-binaries/main/LICENSE.md) |
| StrykerJS | Apache-2.0 | Optional specialist tool and evaluation baseline remain feasible. | [License](https://raw.githubusercontent.com/stryker-mutator/stryker-js/master/LICENSE) |
| fast-check | MIT | Generated-check support remains feasible. | [License](https://raw.githubusercontent.com/dubzzz/fast-check/main/LICENSE) |
| tester-army/e2e | Apache-2.0 | Later browser adapter remains feasible subject to component checks. | [License](https://raw.githubusercontent.com/tester-army/e2e/main/LICENSE) |
| Codex CLI | Apache-2.0 | Harness code is permissive; model-service access has separate terms. | [License](https://raw.githubusercontent.com/openai/codex/main/LICENSE) |
| OpenCode, anomalyco/opencode | MIT | Harness code is permissive; each connected provider has separate terms. | [License](https://raw.githubusercontent.com/anomalyco/opencode/dev/LICENSE) |
| Claude Code and Claude Agent SDK | Anthropic terms; the SDK is not MIT or Apache licensed | Keep native binary use and SDK/API authentication paths distinct. | [SDK license](https://raw.githubusercontent.com/anthropics/claude-agent-sdk-typescript/main/LICENSE.md), [embedding and authentication terms](https://code.claude.com/docs/en/legal-and-compliance) |

The OpenCode row refers to the harness in the current plan. It does not assess Alibaba OpenCode or every project with that name.

## Shannon: selected independent implementation

The selected route is option 3 below. The other routes remain background information, not pending implementation choices.

AGPL permits commercial use. For distribution of a covered combined work, section 5 requires the work as a whole to use the applicable terms. Section 6 covers corresponding source for object-code distribution. Section 13 requires a modified network version to offer corresponding source to its remote users. [Pinned terms](https://github.com/KeygraphHQ/shannon/blob/f6a770d1199934e1e0b8af25e47f4faed96f3723/LICENSE).

Inference for our plan: copying Shannon-specific implementation or prompts into our engine can make the combined work subject to AGPL. A separate process or renamed files do not by themselves settle that question.

The publisher offers commercial licensing. Its scope, price, and permission for our exact adaptations were not verified. No contact was made. [Publisher's license section](https://github.com/KeygraphHQ/shannon#license).

The possible routes assessed were:

1. Accept the applicable AGPL obligations and design distribution and source access accordingly.
2. Obtain written commercial rights for the selected material and intended deployment.
3. Implement the required functions independently, using suitable original upstream sources where useful.

Google Mantis has an Apache-2.0 root license; Pi has an MIT root license. Check their original files directly. These licenses do not relicense Shannon-specific changes. [Mantis](https://raw.githubusercontent.com/google/mantis/main/LICENSE), [Pi](https://raw.githubusercontent.com/badlogic/pi-mono/main/LICENSE).

Do not copy or translate Shannon code and call the result an independent implementation. The previous extraction map remains technical research, not import permission.

Copyright protects a work's expression, while ideas and methods are treated separately. For this plan, define functional requirements and write our own code, prompts, report text, and tests. Changing names or syntax is not our independent implementation method. [WIPO explanation](https://www.wipo.int/en/web/copyright/protection).

We have already inspected upstream source. Do not claim a clean-room process or established legal clearance from the decision to write new code. This screen does not assess patent clearance. Service access and any reused components retain their own terms.

## Semgrep: engine and rules are separate inputs

Semgrep documents an LGPL-2.1 CE engine. Its maintained rules use a different license restricted to internal business use; that license prohibits rule distribution and providing them as a service. Registry entries from other authors retain their own licenses. [Licensing summary](https://docs.semgrep.dev/licensing), [rule terms](https://semgrep.dev/legal/rules-license/).

Use rules we author or rules whose exact licenses permit the planned distribution and service use. Do not select the registry's default packs blindly.

Keep CE as a separate executable. If we distribute its binary or container, include its license, applicable notices, and the required corresponding source or permitted source arrangement. Reassess any engine modifications or linking. [CE license](https://raw.githubusercontent.com/semgrep/semgrep/develop/LICENSE).

Record the engine, every rule, and every dependency as separate license inventory entries. Isolation is an execution control; it does not remove distribution duties.

## Claude: native use and product API use

Anthropic's current terms permit embedded use of an unmodified Claude Code binary under stated conditions. End users authenticate through its own flow; authentication methods must remain available. Usage must be billed directly to the user, without resale or intermediation by us. [Embedding terms](https://code.claude.com/docs/en/legal-and-compliance).

The same page directs developers building SDK/API products to API-key or supported cloud authentication. It prohibits our app from offering its own Claude.ai login or collecting subscription session tokens. It expressly distinguishes users signing into the unmodified binary themselves. [Authentication terms](https://code.claude.com/docs/en/legal-and-compliance).

The Agent SDK is governed by Anthropic's Commercial Terms. T3's MIT license does not override that dependency's terms. [SDK license](https://raw.githubusercontent.com/anthropics/claude-agent-sdk-typescript/main/LICENSE.md).

M1.3 must record which route it actually uses. Preserve the unmodified binary and native sign-in for a native route; use the permitted API/cloud route for a custom SDK integration. Review the actual SDK package's included components before redistributing it.

Bring-your-own-key support does not remove a provider's service terms. Other providers' current agreements, model-weight licenses, and paid access entitlements were not comprehensively audited here.

## CodeQL: keep the engine out of the default distribution

The query repository's MIT license does not cover the CLI. The inspected CLI terms limit eligible use and prohibit distributing the engine or offering it as a hosted solution without applicable permission. A paid entitlement for private-code analysis does not itself establish our redistribution rights. [Query license](https://raw.githubusercontent.com/github/codeql/main/LICENSE), [CLI terms](https://raw.githubusercontent.com/github/codeql-cli-binaries/main/LICENSE.md).

Retain the planned SARIF import path. Importing a report does not require bundling or invoking the CodeQL engine. Reassess customer-installed execution under the customer's actual entitlement before adding it.

## Notices and remaining checks

For MIT material, preserve copyright and permission text. For Apache-2.0 material, provide the license, preserve applicable attribution and NOTICE content, and mark modified files. Brand names and logos need separate review. [T3 MIT terms](https://github.com/pingdotgg/t3code/blob/fed41fa88bb27cb4325cb208d571393850bc63c2/LICENSE), [Strix Apache terms](https://raw.githubusercontent.com/usestrix/strix/main/LICENSE).

At import time, record each copied file, upstream revision, applicable license, notices, modifications, and intended packaging. Keep upstream license files; do not replace them with only our future root license.

Before distribution, inventory the actual lockfile packages, SDK payloads, worker images, browser assets, rules, templates, fonts, and advisory data. License metadata is a lead; inspect conflicting or missing terms. Preserve relevant source offers and notices with each shipped artifact.

This pass did not retrieve Shannon's pinned third-party notice file or T3's pinned server manifest successfully. It did not inspect the complete transitive dependency graph. Check those files in the eventual verified source import; do not treat the root-license table as complete clearance.

## Effect on milestones

- M1: retain the T3 foundation; preserve notices and verify the actual Claude integration terms before live support or packaging.
- M2: document permitted authentication and service use for each enabled connection.
- M3: include a rule-license inventory; use own or separately suitable Semgrep rules.
- M4: implement the security feature requirements with original code, prompts, reports, and synthetic tests. Do not import Shannon implementation or prompts. Reuse suitable permissive components only with their actual terms and notices.

No implementation has started. The initial milestone does not require Shannon source or CodeQL execution. The product's own license remains undecided.
