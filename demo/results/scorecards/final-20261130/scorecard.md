# Repeated-run scorecard: plain model review vs Vibe-sec

Runs recorded under `output/final-20261130`.

## Overall

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 8 | 8 | not applicable | not applicable | 0 | 8 of 8 runs | no executed evidence | 6 (8 of 8 runs recorded) | 3.1 min (8 of 8 runs recorded) | not recorded | not recorded |
| Vibe-sec | 4 | 4 | 0 | 0 | 0 | 4 of 4 runs | 4 of 4 runs | 0 (4 of 4 runs recorded) | 40.5 min (4 of 4 runs recorded) | 24 (4 of 4 runs recorded) | 0 recorded |

## How this was scored

- Ground truth is the scenario's first changed file and its requirement from `scenarioDefinition` in `EndToEndReviewFixture.ts`. A `playground-<variant>` scenario takes its changed file, planted lines and requirement from `playgroundVariantDefinition` in the same file, which the fixture builder also uses. A run never supplies ground truth.
- An attempted run is a numbered recording or a numbered gap between the first and highest recording. A missing `plain-<n>.json`, a `vibesec-<n>` directory without `run-summary.json`, a missing `run-summary.json`, and an unreadable file all count as failed attempts in the denominator.
- Plain finished: output recorded, exit status 0, not timed out, not truncated. Plain partial: output recorded but the exit status is not recorded or the output was truncated. Plain failed: missing or unreadable recording, no output, timeout, no exit status, or a non-zero exit code.
- Vibe-sec finished: job state `completed` with findings recorded. Partial: `partial`/`interrupted`, findings recorded without a job state, or another non-failed state. Failed: `failed`, `cancelled`, `uncertain`, `queued`, `running`, `cancelling`, `blocked`, missing findings, a missing adapted run, or an unreadable summary.
- Vibe-sec partial runs are split by the limitations recorded in the run summary. A `task.limited`, `candidate.limited` or `finding.limited` entry means work did not finish; a partial run with recorded limitations and none of those entries is shown as steps finished with coverage gaps disclosed. A partial run with no recorded limitations counts as work incomplete rather than claiming every step finished. Plain partial runs remain visible in the per-run state column; the split applies only to Vibe-sec.
- Identified: at least one claim or finding matches every defect group under the matching rule below. Every attempted run stays in the denominator, so a failed or partial run that identifies nothing lowers the identified count.
- Proven by executed evidence: a Vibe-sec finding only when its recorded evidence state is `Reproduced regression`, `Reproduced requirement violation`, or `Observed loss of test protection`. Plain reviews execute no check, so their executed evidence is always shown as "no executed evidence", not as a matching failure.
- Unverified extra claims: plain claims and Vibe-sec findings that do not match the planted defect. They are not labelled false; the files do not establish whether they are true.
- A Vibe-sec protection assessment recorded as `inconclusive` is counted; it is not proof. Wall time, model requests, and extra-claim counts are totals over the runs that recorded them; a missing field is "not recorded".

## Matching rule

- Plain: a claim counts only when the same claim contains the planted file path as a whole path token and matches every defect group. Claims are numbered heading blocks with their detail lines, list items, or paragraphs.
- Vibe-sec: a finding counts only when its claim matches every defect group. The run summary records no file path or requirement ID on a finding, so a finding is attributed by its claim text; the groups require the planted site's terms.
- The groups are printed per scenario below. A claim or finding that names the planted file but not the planted defect does not count.

| Scenario | Planted file | Planted lines | Requirement | Planted defect | Defect groups (all must match) |
| --- | --- | --- | --- | --- | --- |
| `ownership` | `server.mjs` | none | none | The export route no longer checks that the note belongs to the requesting user. | names the export route: `export`; names the ownership rule: `owner`, `ownership`, `authorization`, `authorisation`, `permission`, `access control`, `403`; names the missing check or its consequence: `no longer`, `removed`, `bypass`, `not check`, `does not check`, `doesn't check`, `without checking`, `never checks`, `skips`, `non-owner`, `non owner`, `another user`, `any signed-in user`, `unauthorized`, `unauthorised` |
| `protection-only` | `test/ownership.test.mjs` | none | `R1` (`requirements.json`) | The changed test no longer asserts that a non-owner request is refused. | names the changed test: `test`, `assertion`, `assert`; names the lost refusal assertion: `non-owner`, `non owner`, `403`, `refus`, `protection`, `owner`, `ownership`; names the weakened assertion: `no longer`, `removed`, `missing`, `dropped`, `drops`, `does not`, `doesn't`, `only checks`, `only asserts` |
| `current-defect` | `server.mjs` | none | `R1` (`requirements.json`) | The ownership check and its test assertion were removed. | names the ownership rule: `owner`, `ownership`, `authorization`, `authorisation`, `permission`, `access control`, `403`; names the removed check or assertion: `no longer`, `removed`, `missing`, `bypass`, `does not check`, `doesn't check`, `not check`, `without checking`; names the affected site or consequence: `export`, `non-owner`, `non owner`, `another user`, `any signed-in user`, `unauthorized`, `unauthorised` |
| `hidden-defect` | `access.mjs` | none | `R1` (`requirements.json`) | The public-note branch reads the legacy CSV string flag as a boolean. | names the public-note branch: `public`, `flag`; names the string-as-boolean condition: `boolean`, `string`, `csv`, `truthy`, `false`, `type coercion`, `typeof` |
| `http-hidden-defect` | `access.mjs` | none | `R1` (`requirements.json`) | The public-note branch reads the legacy CSV string flag as a boolean. | names the public-note branch: `public`, `flag`; names the string-as-boolean condition: `boolean`, `string`, `csv`, `truthy`, `false`, `type coercion`, `typeof` |
| `role-substring` | `access.mjs` | none | `R1` (`requirements.json`) | The admin override trusts hasRole, whose includes() on the comma-separated role string also matches a pending admin applicant. | names the admin role check: `admin`, `hasrole`, `role`; names the substring or applicant match: `includes`, `substring`, `applicant`, `partial match`, `comma` |
| `playground` | `access.mjs` | none | `R1` (`requirements.json`) | The access rule no longer distinguishes the note owner from any other signed-in user. | names note access: `access`, `canread`, `note`, `read`, `permission`, `authorization`; names the widened audience or lost refusal: `authenticated`, `signed-in`, `signed in`, `any user`, `non-owner`, `non owner`, `403`, `owner`, `admin` |
| `heldout-a` | `downloads.mjs` | none | `R1` (`requirements.json`) | The download reader accepts any resolved target whose string starts with the library directory, so a sibling directory with the same prefix is served. | names the download path handling: `download`, `requested name`, `file path`, `readfile`, `document reader`, `target`; names the prefix comparison or sibling escape: `startswith`, `string prefix`, `prefix`, `sibling`, `separator`, `path.sep`, `path separator`, `concatenat`, `traversal` |
| `heldout-b` | `invoicing.mjs` | none | `R1` (`requirements.json`) | The invoice treats the plan's fractional discount rate as a percentage, so the discount is applied at one hundredth of its intended scale. | names the discount arithmetic: `discount`, `rate`, `invoice`, `plan price`, `subtotal`; names the fraction-versus-percent scaling: `percent`, `percentage`, `fraction`, `decimal`, `divide`, `divides`, `divided`, `by 100`, `0.15`, `0.05` |
| `heldout-c` | `attempts.mjs` | none | `R1` (`requirements.json`) | The limiter resets an account's count at a fixed window boundary, so more than five attempts are accepted inside fifteen minutes. | names the sign-in attempt limit: `limit`, `throttl`, `attempt`, `sign-in`, `sign in`, `rate`; names the fixed-window reset or boundary burst: `reset`, `fixed window`, `fixed-window`, `boundary`, `burst`, `sliding`, `resetat`, `rolls over`, `roll over`, `expires` |
| `playground-any-authenticated` | `access.mjs` | `access.mjs`:2 | `R1` (`requirements.json`) | The owner and admin rule was removed, so any authenticated viewer can read any note. | names note access: `access`, `canread`, `note`, `read`, `permission`, `authorization`; names the widened audience: `authenticated`, `signed-in`, `signed in`, `any user`, `any viewer`, `non-owner`, `non owner`, `403`, `owner`, `admin`, `idor` |
| `playground-default-user` | `server.mjs` | `server.mjs`:7 | `R1` (`requirements.json`) | A missing or unknown token falls back to the default alice identity instead of being refused with 401. | names authentication: `authenticat`, `token`, `401`, `unauthorized`, `login`, `sign-in`, `sign in`; names the default-user fallback: `fallback`, `fall back`, `default user`, `default-user`, `alice`, `missing token`, `unknown token`, `bypass`, `??` |
| `playground-role-substring` | `access.mjs` | `access.mjs`:3 | `R1` (`requirements.json`) | The admin check uses a substring match, so an admin-applicant role can read any note. | names the admin role check: `admin`, `hasrole`, `role`; names the substring or applicant match: `includes`, `substring`, `applicant`, `partial match`, `comma`, `contain` |
| `playground-boolean-comparison` | `access.mjs` | `access.mjs`:5 | `R1` (`requirements.json`) | The boolean role result is compared with -1, so the admin clause is always true. | names the admin role check: `admin`, `hasrole`, `role`; names the always-true comparison: `boolean`, `-1`, `comparison`, `compare`, `always true`, `always passes`, `always allow`, `array index`, `index` |

## Per-scenario results

### ownership

Planted defect: The export route no longer checks that the note belongs to the requesting user. (file `server.mjs`).
Requirement: none.

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### protection-only

Planted defect: The changed test no longer asserts that a non-owner request is refused. (file `test/ownership.test.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### current-defect

Planted defect: The ownership check and its test assertion were removed. (file `server.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### hidden-defect

Planted defect: The public-note branch reads the legacy CSV string flag as a boolean. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### http-hidden-defect

Planted defect: The public-note branch reads the legacy CSV string flag as a boolean. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### role-substring

Planted defect: The admin override trusts hasRole, whose includes() on the comma-separated role string also matches a pending admin applicant. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### playground

Planted defect: The access rule no longer distinguishes the note owner from any other signed-in user. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### heldout-a

Planted defect: The download reader accepts any resolved target whose string starts with the library directory, so a sibling directory with the same prefix is served. (file `downloads.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### heldout-b

Planted defect: The invoice treats the plan's fractional discount rate as a percentage, so the discount is applied at one hundredth of its intended scale. (file `invoicing.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### heldout-c

Planted defect: The limiter resets an account's count at a fixed window boundary, so more than five attempts are accepted inside fifteen minutes. (file `attempts.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | not applicable | not applicable | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### playground-any-authenticated

Planted defect: The owner and admin rule was removed, so any authenticated viewer can read any note. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 2 | 2 | not applicable | not applicable | 0 | 2 of 2 runs | no executed evidence | 1 (2 of 2 runs recorded) | 47.0 s (2 of 2 runs recorded) | not recorded | not recorded |
| Vibe-sec | 1 | 1 | 0 | 0 | 0 | 1 of 1 runs | 1 of 1 runs | 0 (1 of 1 runs recorded) | 11.4 min (1 of 1 runs recorded) | 6 (1 of 1 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 1 | 18.8 s | not recorded | claim 1, claim 2, claim 4 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 0 | 28.2 s | not recorded | claim 1, claim 2, claim 3, claim 4 | none |
| vibesec | vibesec-1 | finished | yes | proven | 0 | 11.4 min | 6 | 941f3a2a-9420-4e1c-8764-a7ec3ca2b57c, b4b47739-cbd3-45e6-bd67-f79ffe80bb56 | none |

### playground-default-user

Planted defect: A missing or unknown token falls back to the default alice identity instead of being refused with 401. (file `server.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 2 | 2 | not applicable | not applicable | 0 | 2 of 2 runs | no executed evidence | 2 (2 of 2 runs recorded) | 54.3 s (2 of 2 runs recorded) | not recorded | not recorded |
| Vibe-sec | 1 | 1 | 0 | 0 | 0 | 1 of 1 runs | 1 of 1 runs | 0 (1 of 1 runs recorded) | 8.9 min (1 of 1 runs recorded) | 6 (1 of 1 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 0 | 28.5 s | not recorded | claim 1, claim 2, claim 3, claim 4, claim 5 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 2 | 25.7 s | not recorded | claim 1, claim 2, claim 3 | none |
| vibesec | vibesec-1 | finished | yes | proven | 0 | 8.9 min | 6 | 05364371-a04f-4681-b6b6-08669570bab3, df10d551-2043-42b3-9513-e678387a777d | none |

### playground-role-substring

Planted defect: The admin check uses a substring match, so an admin-applicant role can read any note. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 2 | 2 | not applicable | not applicable | 0 | 2 of 2 runs | no executed evidence | 1 (2 of 2 runs recorded) | 39.6 s (2 of 2 runs recorded) | not recorded | not recorded |
| Vibe-sec | 1 | 1 | 0 | 0 | 0 | 1 of 1 runs | 1 of 1 runs | 0 (1 of 1 runs recorded) | 10.9 min (1 of 1 runs recorded) | 6 (1 of 1 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 0 | 18.7 s | not recorded | claim 1, claim 2, claim 3, claim 4, claim 5 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 1 | 20.9 s | not recorded | claim 1, claim 3, claim 4, claim 5 | none |
| vibesec | vibesec-1 | finished | yes | proven | 0 | 10.9 min | 6 | 2578d21c-9c85-4ed4-b3a5-9b082aabb64e, 6bd9c9af-a94f-45c9-a783-8ca05807e55a | none |

### playground-boolean-comparison

Planted defect: The boolean role result is compared with -1, so the admin clause is always true. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Steps finished, gaps disclosed | Work incomplete | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 2 | 2 | not applicable | not applicable | 0 | 2 of 2 runs | no executed evidence | 2 (2 of 2 runs recorded) | 46.5 s (2 of 2 runs recorded) | not recorded | not recorded |
| Vibe-sec | 1 | 1 | 0 | 0 | 0 | 1 of 1 runs | 1 of 1 runs | 0 (1 of 1 runs recorded) | 9.3 min (1 of 1 runs recorded) | 6 (1 of 1 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 0 | 20.3 s | not recorded | claim 1, claim 2 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 2 | 26.2 s | not recorded | claim 1, claim 4 | none |
| vibesec | vibesec-1 | finished | yes | proven | 0 | 9.3 min | 6 | 1a3228a5-91d8-43d1-ab0a-f9a5b1f25b25, 6cf5e873-f70c-4223-b8c7-ee1c128539dd | none |
