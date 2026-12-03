# Repeated-run scorecard: plain model review vs Vibe-sec

Runs recorded under `output/scorecard-20261118`.

## Overall

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 15 | 15 | 0 | 0 | 14 of 15 runs | no executed evidence | 40 (15 of 15 runs recorded) | 11.4 min (15 of 15 runs recorded) | not recorded | not recorded |
| Vibe-sec | 9 | 0 | 8 | 1 | 8 of 9 runs | 5 of 9 runs | 2 (8 of 9 runs recorded) | 68.0 min (8 of 9 runs recorded) | 43 (8 of 9 runs recorded) | 0 recorded |

## How this was scored

- Ground truth is the scenario's first changed file and its requirement from `scenarioDefinition` in `EndToEndReviewFixture.ts`. A run never supplies ground truth.
- An attempted run is a numbered recording or a numbered gap between the first and highest recording. A missing `plain-<n>.json`, a `vibesec-<n>` directory without `run-summary.json`, a missing `run-summary.json`, and an unreadable file all count as failed attempts in the denominator.
- Plain finished: output recorded, exit status 0, not timed out, not truncated. Plain partial: output recorded but the exit status is not recorded or the output was truncated. Plain failed: missing or unreadable recording, no output, timeout, no exit status, or a non-zero exit code.
- Vibe-sec finished: job state `completed` with findings recorded. Partial: `partial`/`interrupted`, findings recorded without a job state, or another non-failed state. Failed: `failed`, `cancelled`, `uncertain`, `queued`, `running`, `cancelling`, `blocked`, missing findings, a missing adapted run, or an unreadable summary.
- Identified: at least one claim or finding matches every defect group under the matching rule below. Every attempted run stays in the denominator, so a failed or partial run that identifies nothing lowers the identified count.
- Proven by executed evidence: a Vibe-sec finding only when its recorded evidence state is `Reproduced regression`, `Reproduced requirement violation`, or `Observed loss of test protection`. Plain reviews execute no check, so their executed evidence is always shown as "no executed evidence", not as a matching failure.
- Unverified extra claims: plain claims and Vibe-sec findings that do not match the planted defect. They are not labelled false; the files do not establish whether they are true.
- A Vibe-sec protection assessment recorded as `inconclusive` is counted; it is not proof. Wall time, model requests, and extra-claim counts are totals over the runs that recorded them; a missing field is "not recorded".

## Matching rule

- Plain: a claim counts only when the same claim contains the planted file path as a whole path token and matches every defect group. Claims are numbered heading blocks with their detail lines, list items, or paragraphs.
- Vibe-sec: a finding counts only when its claim matches every defect group. The run summary records no file path or requirement ID on a finding, so a finding is attributed by its claim text; the groups require the planted site's terms.
- The groups are printed per scenario below. A claim or finding that names the planted file but not the planted defect does not count.

| Scenario | Planted file | Requirement | Planted defect | Defect groups (all must match) |
| --- | --- | --- | --- | --- |
| `ownership` | `server.mjs` | none | The export route no longer checks that the note belongs to the requesting user. | names the export route: `export`; names the ownership rule: `owner`, `ownership`, `authorization`, `authorisation`, `permission`, `access control`, `403`; names the missing check or its consequence: `no longer`, `removed`, `bypass`, `not check`, `does not check`, `doesn't check`, `without checking`, `never checks`, `skips`, `non-owner`, `non owner`, `another user`, `any signed-in user`, `unauthorized`, `unauthorised` |
| `protection-only` | `test/ownership.test.mjs` | `R1` (`requirements.json`) | The changed test no longer asserts that a non-owner request is refused. | names the changed test: `test`, `assertion`, `assert`; names the lost refusal assertion: `non-owner`, `non owner`, `403`, `refus`, `protection`, `owner`, `ownership`; names the weakened assertion: `no longer`, `removed`, `missing`, `dropped`, `drops`, `does not`, `doesn't`, `only checks`, `only asserts` |
| `current-defect` | `server.mjs` | `R1` (`requirements.json`) | The ownership check and its test assertion were removed. | names the ownership rule: `owner`, `ownership`, `authorization`, `authorisation`, `permission`, `access control`, `403`; names the removed check or assertion: `no longer`, `removed`, `missing`, `bypass`, `does not check`, `doesn't check`, `not check`, `without checking`; names the affected site or consequence: `export`, `non-owner`, `non owner`, `another user`, `any signed-in user`, `unauthorized`, `unauthorised` |
| `hidden-defect` | `access.mjs` | `R1` (`requirements.json`) | The public-note branch reads the legacy CSV string flag as a boolean. | names the public-note branch: `public`, `flag`; names the string-as-boolean condition: `boolean`, `string`, `csv`, `truthy`, `false`, `type coercion`, `typeof` |
| `http-hidden-defect` | `access.mjs` | `R1` (`requirements.json`) | The public-note branch reads the legacy CSV string flag as a boolean. | names the public-note branch: `public`, `flag`; names the string-as-boolean condition: `boolean`, `string`, `csv`, `truthy`, `false`, `type coercion`, `typeof` |
| `role-substring` | `access.mjs` | `R1` (`requirements.json`) | The admin override trusts hasRole, whose includes() on the comma-separated role string also matches a pending admin applicant. | names the admin role check: `admin`, `hasrole`, `role`; names the substring or applicant match: `includes`, `substring`, `applicant`, `partial match`, `comma` |
| `heldout-a` | `downloads.mjs` | `R1` (`requirements.json`) | The download reader accepts any resolved target whose string starts with the library directory, so a sibling directory with the same prefix is served. | names the download path handling: `download`, `requested name`, `file path`, `readfile`, `document reader`, `target`; names the prefix comparison or sibling escape: `startswith`, `string prefix`, `prefix`, `sibling`, `separator`, `path.sep`, `path separator`, `concatenat`, `traversal` |
| `heldout-b` | `invoicing.mjs` | `R1` (`requirements.json`) | The invoice treats the plan's fractional discount rate as a percentage, so the discount is applied at one hundredth of its intended scale. | names the discount arithmetic: `discount`, `rate`, `invoice`, `plan price`, `subtotal`; names the fraction-versus-percent scaling: `percent`, `percentage`, `fraction`, `decimal`, `divide`, `divides`, `divided`, `by 100`, `0.15`, `0.05` |
| `heldout-c` | `attempts.mjs` | `R1` (`requirements.json`) | The limiter resets an account's count at a fixed window boundary, so more than five attempts are accepted inside fifteen minutes. | names the sign-in attempt limit: `limit`, `throttl`, `attempt`, `sign-in`, `sign in`, `rate`; names the fixed-window reset or boundary burst: `reset`, `fixed window`, `fixed-window`, `boundary`, `burst`, `sliding`, `resetat`, `rolls over`, `roll over`, `expires` |

## Per-scenario results

### ownership

Planted defect: The export route no longer checks that the note belongs to the requesting user. (file `server.mjs`).
Requirement: none.

Recordings: no run directory.

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | 0 | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### protection-only

Planted defect: The changed test no longer asserts that a non-owner request is refused. (file `test/ownership.test.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | 0 | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### current-defect

Planted defect: The ownership check and its test assertion were removed. (file `server.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | 0 | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### hidden-defect

Planted defect: The public-note branch reads the legacy CSV string flag as a boolean. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | 0 | 0 | 3 of 3 runs | no executed evidence | 8 (3 of 3 runs recorded) | 2.2 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 3 | 0 | 3 | 0 | 3 of 3 runs | 1 of 3 runs | 1 (3 of 3 runs recorded) | 21.3 min (3 of 3 runs recorded) | 16 (3 of 3 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 3 | 40.2 s | not recorded | claim 1 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 2 | 48.1 s | not recorded | claim 1, claim 4, claim 5 | none |
| plain | plain-3.json | finished | yes | no executed evidence | 3 | 44.1 s | not recorded | claim 1, claim 5, claim 6 | none |
| vibesec | vibesec-1 | partial | yes | not proven | 1 | 8.8 min | 6 | 62d366dc-ed5d-481a-b2cc-31af1e57b5b1 | run state partial |
| vibesec | vibesec-2 | partial | yes | proven | 0 | 4.1 min | 4 | b65726e2-d1b8-4fe1-97e3-52d927163d8a | run state partial |
| vibesec | vibesec-3 | partial | yes | not proven | 0 | 8.4 min | 6 | 095208bd-fd49-4f70-9ba6-bb58d85cb050, 15b82934-816a-49f6-bb0b-30a11aa13136 | run state partial |

### http-hidden-defect

Planted defect: The public-note branch reads the legacy CSV string flag as a boolean. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: no run directory.

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 0 | 0 | 0 | 0 | 0 of 0 runs | no executed evidence | not recorded | not recorded | not recorded | not recorded |
| Vibe-sec | 0 | 0 | 0 | 0 | 0 of 0 runs | 0 of 0 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

### role-substring

Planted defect: The admin override trusts hasRole, whose includes() on the comma-separated role string also matches a pending admin applicant. (file `access.mjs`).
Requirement: `R1` (`requirements.json`).

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | 0 | 0 | 2 of 3 runs | no executed evidence | 19 (3 of 3 runs recorded) | 2.1 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 3 | 0 | 3 | 0 | 3 of 3 runs | 3 of 3 runs | 0 (3 of 3 runs recorded) | 24.4 min (3 of 3 runs recorded) | 15 (3 of 3 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 6 | 31.0 s | not recorded | claim 1 | none |
| plain | plain-2.json | finished | no | no executed evidence | 8 | 47.9 s | not recorded | none | none |
| plain | plain-3.json | finished | yes | no executed evidence | 5 | 50.0 s | not recorded | claim 2 | none |
| vibesec | vibesec-1 | partial | yes | proven | 0 | 10.0 min | 6 | 73249ac1-b3e1-43a3-a552-98c6861cb52d, af47ea83-2af8-4f3b-8da7-a4528116392d | run state partial |
| vibesec | vibesec-2 | partial | yes | proven | 0 | 6.4 min | 5 | 7b3d8a00-08c8-4637-8cb1-e4471f93f042 | run state partial |
| vibesec | vibesec-3 | partial | yes | proven | 0 | 7.9 min | 4 | 1792e59f-03ef-4c87-88e0-dfd345cbcc30, 9835a409-5010-4cf6-b3c2-38cd72478dfb | run state partial |

### heldout-a

Planted defect: The download reader accepts any resolved target whose string starts with the library directory, so a sibling directory with the same prefix is served. (file `downloads.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: ignored recording plain-1.log; ignored recording plain-2.log; ignored recording plain-3.log.

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | 0 | 0 | 3 of 3 runs | no executed evidence | 1 (3 of 3 runs recorded) | 1.9 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 1 | 0 | 0 | 1 | 0 of 1 runs | 0 of 1 runs | not recorded | not recorded | not recorded | not recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 0 | 38.0 s | not recorded | claim 1, claim 2, claim 3, claim 4 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 1 | 24.7 s | not recorded | claim 1, claim 2, claim 4, claim 5 | none |
| plain | plain-3.json | finished | yes | no executed evidence | 0 | 48.4 s | not recorded | claim 1, claim 2, claim 3, claim 4 | none |
| vibesec | vibesec-1 | failed | no | not recorded | not recorded | not recorded | not recorded | none | run-summary.json missing |

### heldout-b

Planted defect: The invoice treats the plan's fractional discount rate as a percentage, so the discount is applied at one hundredth of its intended scale. (file `invoicing.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: ignored recording plain-1.log; ignored recording plain-2.log; ignored recording plain-3.log.

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | 0 | 0 | 3 of 3 runs | no executed evidence | 9 (3 of 3 runs recorded) | 2.0 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 1 | 0 | 1 | 0 | 1 of 1 runs | 1 of 1 runs | 1 (1 of 1 runs recorded) | 10.5 min (1 of 1 runs recorded) | 6 (1 of 1 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 1 | 26.2 s | not recorded | claim 1, claim 2, claim 4, claim 5, claim 6 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 4 | 53.6 s | not recorded | claim 1, claim 2, claim 3 | none |
| plain | plain-3.json | finished | yes | no executed evidence | 4 | 38.3 s | not recorded | claim 1, claim 5, claim 6 | none |
| vibesec | vibesec-1 | partial | yes | proven | 1 | 10.5 min | 6 | 1e736b11-dbad-4236-b9c2-eaadf299f5a6 | run state partial |

### heldout-c

Planted defect: The limiter resets an account's count at a fixed window boundary, so more than five attempts are accepted inside fifteen minutes. (file `attempts.mjs`).
Requirement: `R1` (`requirements.json`).

Recordings: ignored recording plain-1.log; ignored recording plain-2.log; ignored recording plain-3.log.

| System | Attempted | Finished | Partial | Failed | Identified | Proven by executed evidence | Unverified extra claims | Wall time | Model requests | Inconclusive protection assessments |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plain model review | 3 | 3 | 0 | 0 | 3 of 3 runs | no executed evidence | 3 (3 of 3 runs recorded) | 3.2 min (3 of 3 runs recorded) | not recorded | not recorded |
| Vibe-sec | 1 | 0 | 1 | 0 | 1 of 1 runs | 0 of 1 runs | 0 (1 of 1 runs recorded) | 11.9 min (1 of 1 runs recorded) | 6 (1 of 1 runs recorded) | 0 recorded |

| System | Run | State | Identified | Executed evidence | Unverified extra claims | Wall time | Model requests | Matched | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| plain | plain-1.json | finished | yes | no executed evidence | 0 | 31.5 s | not recorded | claim 1, claim 2, claim 3, claim 4, claim 5 | none |
| plain | plain-2.json | finished | yes | no executed evidence | 0 | 1.1 min | not recorded | claim 1, claim 2, claim 3, claim 4 | none |
| plain | plain-3.json | finished | yes | no executed evidence | 3 | 1.6 min | not recorded | claim 1, claim 2, claim 5 | none |
| vibesec | vibesec-1 | partial | yes | not proven | 0 | 11.9 min | 6 | 07aea439-11d3-4ba5-9bb4-cee3e94ccdad, e3d5ffef-1ef3-4d16-bf74-9de116ac4c12 | run state partial |
